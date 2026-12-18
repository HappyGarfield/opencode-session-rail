// T2.1 / T2.8：session.header Slot 锚点 + Portal 浮层；会话切换重建、在途取消（030 §4.2 / §3.4 / K-15）。
// 集成 TurnCatalog / Warmer / JumpController / CurrentTracker / RailOverlay。
// createKeyed(() => session().id, ...) 每会话一个 owner；onCleanup 取消在途请求与观察器。
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js"
import { createKeyed } from "@opencode/plugin/gui"
import { Portal } from "solid-js/web"
import { listAllUserTurns, CatalogLRU, toTurn, insertFreshTurns, type Turn, type MessageListClient, type RawMessage } from "./turn-catalog"
import { type MessageStore, revealInHostCache } from "./host-cache"
import {
  setRouteHash,
  observeMountedByID,
  revealByScroll,
  scanDirection,
  flashBubble,
  reduceLocate,
  shouldJump,
  initialLocateState,
  computeAlignedTop,
  estimateScrollTop,
  type LocateState,
} from "./jump"
import { findScrollContainer, isBackground, readRowsFromDOM, computeCurrentFromRows } from "./current-tracker"
import { RailOverlay } from "./RailOverlay"
import { railLog, anchorSnapshot, scrollerInfo, errorInfo, isVerbose } from "./debug-log"
import {
  ALIGN_LEAD_GAP,
  RAIL_TIMINGS,
  VIEWPORT_SELECTOR,
  TITLE_SELECTOR,
  viewportEl,
  stickyEl,
  scrollPaddingBlockStart,
  probeHostCapabilities,
  logHostCapabilities,
} from "./host-adapter"

export type AnySession = {
  id: string
  server: {
    client: MessageListClient
    data: { session: { message: MessageStore } }
  }
}

/** 全会话共享的轻量目录 LRU（8 会话 / 约 16000 条预览） */
const catalogLRU = new CatalogLRU()

export function RailAnchor(props: {
  session: AnySession
  active: boolean
  visible?: () => boolean
  pinned?: () => boolean
  t?: (key: string) => string
}) {
  // active=false（缓存时间线）不渲染浮层，避免叠加（030 §4.2 / K-13）
  // visible=false（/rail 命令切换）隐藏浮层但不卸载会话状态（NFR-2 低侵入开关）
  const shown = () => props.active && (props.visible ? props.visible() : true)
  return (
    <Show when={shown()}>
      <Portal mount={document.body}>
        <SessionRail session={props.session} t={props.t} pinned={props.pinned} />
      </Portal>
    </Show>
  )
}

/**
 * 单会话状态机。turns/currentID/locate 是 exported-able 的 signal；
 * onJump 在下方组件作用域定义，由 createKeyed 的 run 持有会话代号与取消标记。
 * 关键：createKeyed 仅负责「会话切换时的重建 + 清理」，响应式数据用组件级 signal 承载，
 * 这样 onJump 与 turns 同处一个作用域，避免跨 owner 桥接。
 */
function SessionRail(props: { session: AnySession; t?: (key: string) => string; pinned?: () => boolean }) {
  const [turns, setTurns] = createSignal<Turn[]>([])
  const [currentID, setCurrentID] = createSignal<string | undefined>(undefined)
  const [locate, setLocate] = createSignal<LocateState>(initialLocateState)
  // jumpHandler 与下面的 turns/currentID/locate 同处 SessionRail 作用域，供 RailOverlay 调用。
  // 必须在 createKeyed 之前定义：createKeyed 内部 createRenderEffect 会同步首次执行并在 run 内写入它。
  const [jumpHandler, setJumpHandler] = createSignal<(id: string, isCurrent: boolean) => void>(() => {})
  // 会话切换时递增的代号：createKeyed run 内捕获，用于忽略过期会话的异步回调
  let sessionRunToken = 0
  // 当前在途跳转的中止句柄：onCancel / 会话切换时调用，中止预热与观察（T2.8 在途取消）
  let cancelCurrent: (() => void) | undefined

  // 宿主 DOM 契约（viewport selector / title / 锚点前缀 / 对齐余量 / 时长）统一在 host-adapter.ts。
  // findScrollContainer 从 [data-session-title] 向上找会误命中 MAIN：该元素因 overflow-x:hidden 使
  // computed overflowY 变 auto，但 scrollHeight==clientHeight，实际不可滚动，导致 revealByScroll 空转。
  const scrollSnapshot = () => {
    const vp = viewportEl()
    return {
      selector: VIEWPORT_SELECTOR,
      viewportFound: !!vp,
      viewportScrollHeight: vp?.scrollHeight ?? null,
      viewportClientHeight: vp?.clientHeight ?? null,
      viewportScrollTop: vp?.scrollTop ?? null,
      viewportMaxScroll: vp ? Math.max(0, vp.scrollHeight - vp.clientHeight) : null,
    }
  }
  /** P0-1 snap 惰性化：仅 verbose 才执行 DOM 扫描，essential/off 直接返回空对象。
   * 这样 38 处 `...snap()` 在默认模式下不再触发全文档 querySelectorAll + 强制同步布局。 */
  const snap = () =>
    isVerbose() ? ({ ...anchorSnapshot(document), ...scrollSnapshot() }) : ({})

  /** 显示顺序：老→新，新的会话在下面；与 timeline 上下方向一致。
   * 目录 API 为 desc（新→老，实测 firstRow.created > lastRow.created、cursor.order="desc"），
   * 故需倒序展示。数据层 turns() 保持原顺序，不影响 LRU / 增量补齐。
   * P1-9：改 createMemo，避免单次跳转内重复 5~6 次 slice().reverse()。 */
  const displayTurns = createMemo(() => turns().slice().reverse())

  /** P0-4：已命中轮次 id → 实际对齐后 scrollTop，供 estimateScrollTop 做局部插值校准 */
  const hitCache = new Map<string, number>()

  /** P1-10：挂载时做一次宿主能力探测并强制输出 L00cap，升级后契约失效可第一时间发现 */
  onMount(() => logHostCapabilities(probeHostCapabilities(document)))

  /** P1-5：把 hash 回退到点击前的值（仍保留 history.state，并派发 popstate 让路由同步） */
  const restoreHashTo = (hash: string, messageID: string) => {
    try {
      const before = window.location.hash
      window.history.pushState(
        window.history.state, "", window.location.pathname + window.location.search + hash,
      )
      const event = new PopStateEvent("popstate")
      window.dispatchEvent(event)
      railLog("L19hash", {
        sessionID: props.session.id, event: "observe failed -> restored original hash",
        messageID, hashBeforeRestore: before, hashTarget: hash,
        locationHashAfter: window.location.hash,
        stateDepth: (window.history.state as { _depth?: number } | null)?._depth ?? null,
      })
    } catch (error) {
      railLog("L19hash-err", { sessionID: props.session.id, event: "restore hash threw", messageID, hash, ...errorInfo(error) })
    }
  }

  /** 当前轮次检测所用的滚动容器：优先真实 viewport，findScrollContainer 仅作回退。
   * 官方 interaction.ts:promptInView 用的就是 virtualizer 注册的这个 viewport；
   * 从 title 向上找会误命中不可滚动的 MAIN（overflow-x:hidden 使 computed overflowY=auto）。 */
  const currentScroller = () => {
    const vp = viewportEl()
    if (vp) return vp
    const title = document.querySelector(TITLE_SELECTOR)
    return title ? findScrollContainer(title) : undefined
  }

  /**
   * 宿主 cursor.ts:124 scrollToElement 同款对齐公式 + 顶部安全区补偿（见 jump.ts computeAlignedTop）：
   *   top = element.rect.top - viewport.rect.top + viewport.scrollTop - inset
   *   inset = max(sticky.offsetHeight, scroll-padding-block-start) + ALIGN_LEAD_GAP
   * 把目标行对齐到 viewport.top + inset，消除命中时目标停在视口上/下边缘造成的方向性漂移；
   * 额外余量让该轮次「开始的输入」完整露出，不再需要手动向前滚一点。
   * 公式基于绝对位置计算，多次调用幂等；宿主 scrollTo / virtualizer 的后续覆盖由 L19align 再收一次。
   */
  const alignToInset = (el: unknown, messageID?: string): { alignedTop?: number } => {
    const vp = viewportEl()
    if (!vp || !(el instanceof HTMLElement)) return {}
    const stickyOffsetHeight = stickyEl(vp)?.offsetHeight ?? 0
    const padding = scrollPaddingBlockStart(vp)
    const elRectTop = el.getBoundingClientRect().top
    const vpRectTop = vp.getBoundingClientRect().top
    const scrollTopBefore = vp.scrollTop
    const { inset, rawTop, alignedTop } = computeAlignedTop({
      elementTop: elRectTop,
      viewportTop: vpRectTop,
      scrollTop: scrollTopBefore,
      stickyOffsetHeight,
      scrollPaddingBlockStart: padding,
      leadGap: ALIGN_LEAD_GAP,
    })
    vp.scrollTop = alignedTop
    // P0-4：记录该轮次真实落点，后续跳转用它做局部插值校准
    if (messageID) hitCache.set(messageID, alignedTop)
    railLog("L13align", {
      event: "alignToInset detail",
      stickyOffsetHeight, scrollPaddingBlockStart: padding, leadGap: ALIGN_LEAD_GAP,
      inset, elRectTop, vpRectTop, scrollTopBefore, rawTop, alignedTop,
      scrollTopAfter: vp.scrollTop, messageID: messageID ?? null,
      knownCount: hitCache.size,
      viewportClientHeight: vp.clientHeight, viewportScrollHeight: vp.scrollHeight,
      ...snap(),
    })
    return { alignedTop }
  }

  /**
   * 解除宿主 timeline 的 following 状态（用户拖到最底后宿主会进入 following）。
   * 只要 following=true，virtualizer.tsx:222 的 initialTail 会只挂载尾部行（anchorCount=1），
   * 且 :353/:683 的 virtualizer.scrollToEnd() 会覆盖任何 scrollTop 写入 —— 扫描恒被拉回末尾。
   * machine.ts scrolled() 明确不允许「无 gesture 的纯程序化向上滚动」detach；DOM 可达的唯一入口是
   * virtualizer.tsx:1227 onWheel → handleListWheel → dispatchIntent(true) →
   * follow.dispatch({type:"scroll.intent", upward:true, overflow:true}) → detached。
   * 合成 WheelEvent 命中 passive 监听，不触发原生滚动、不改 DOM，无副作用。
   * 注意：不能按「视口是否在末尾」判断要不要派发 —— 插件会用 estimatedTop 程序化写 scrollTop，
   * 使 DOM 位置与 following 状态脱节（实机 20:19:20：scrollTop=29730 / maxScroll=48311 仍在 following），
   * nearEnd 判断会漏派发，扫描被 virtualizer.tsx:507 的 scrollToEnd() 周期性拉回末尾。
   * machine.ts:108 对已 detached 状态的 scroll.intent 是幂等的，无条件派发安全。
   */
  const detachFollow = (): boolean => {
    const vp = viewportEl()
    if (!vp) {
      railLog("L13f-skip", { event: "detachFollow skipped", reason: "no viewport", ...snap() })
      return false
    }
    const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight)
    const nearEnd = maxScroll <= 1 || vp.scrollTop >= maxScroll - 2
    try {
      const ev = new WheelEvent("wheel", { deltaY: -1, bubbles: true, cancelable: false })
      const dispatched = vp.dispatchEvent(ev)
      railLog("L13f", {
        event: "detachFollow wheel dispatched", deltaY: -1, dispatched,
        scrollTop: vp.scrollTop, maxScroll, nearEnd, ...snap(),
      })
      return true
    } catch (error) {
      railLog("L13f-err", { event: "detachFollow threw", ...errorInfo(error), ...snap() })
      return false
    }
  }

  /** 可选项：失败时把视图停在估值位置（目标附近），而非末尾的 startTop。 */
  const restoreTo = (top: number | undefined) => {
    if (top === undefined) return null
    const vp = viewportEl()
    if (!vp) return null
    const max = Math.max(0, vp.scrollHeight - vp.clientHeight)
    vp.scrollTop = Math.max(0, Math.min(max, top))
    return vp.scrollTop
  }

  createKeyed(
    () => props.session.id,
    (id: string) => {
      const token = ++sessionRunToken
      const controller = new AbortController()
      const store: MessageStore = props.session.server.data.session.message
      const alive = () => !controller.signal.aborted && token === sessionRunToken
      // 会话切换时清空落点校准缓存，避免把旧会话的 scrollTop 用到新会话
      hitCache.clear()

      // 带日志的定位状态迁移（仅加日志，不改变 reduceLocate 语义）
      const transition = (step: string, phase: Parameters<typeof reduceLocate>[1], extra?: Partial<LocateState>) => {
        railLog("L08", {
          step, sessionID: id, event: "locate transition", phase,
          prevPhase: locate().phase, prevActive: locate().active,
          prevMessageID: locate().messageID ?? null, prevError: locate().error ?? null,
          extraMessageID: extra?.messageID ?? null, extraError: extra?.error ?? null,
          alive: alive(),
        })
        setLocate((s) => reduceLocate(s, phase, extra))
      }

      railLog("L01", {
        sessionID: id, event: "createKeyed run begin", token,
        sessionActive: props.session.id === id,
        storePresent: !!store,
        hasGet: typeof store?.get, hasSync: typeof store?.sync,
        hasMore: typeof store?.more, hasLoadMore: typeof store?.loadMore,
        hasList: typeof store?.list,
        storeKeys: store ? Object.keys(store as object).slice(0, 20) : null,
        moreNow: typeof store?.more === "function" ? store.more(id) : null,
        alive: alive(), ...snap(),
      })

      // 复位状态（收起态复位 + 清空高亮）
      setTurns([])
      setCurrentID(undefined)
      setLocate(initialLocateState)
      railLog("L01b", { sessionID: id, event: "signals reset", token, turns: 0, currentID: null, locatePhase: "idle" })

      // 增量轮询句柄：在同步 owner 上注册清理，避免 async 回调内的 onCleanup 脱离 owner
      let supplementPoll: number | undefined
      onCleanup(() => {
        if (supplementPoll !== undefined) window.clearInterval(supplementPoll)
      })

      /**
       * T2.2 增量补齐：2.4.3 无事件订阅 API，走「响应式轮询 store.list」分支（030 §4.3 允许二选一）。
       * SDK 分页加载与 LRU 命中后都必须启动：命中 LRU 时旧代码直接 return，该会话没有轮询，
       * 切回已缓存会话后再有新对话，右侧列表永远不会更新。
       */
      const startSupplement = (initialTurns: Turn[], source: "sdk" | "lru") => {
        const known = new Set(initialTurns.map((r) => r.id))
        // P1-8 短路：记录上一次 store 快照的长度与最新 id，无变化直接跳过，
        // 避免每 3 秒全量 flatMap(toTurn) + insertFreshTurns(slice) + catalogLRU.set 全量写回。
        let lastCount = -1
        let lastFirstId: string | undefined
        railLog("L03start", {
          sessionID: id, event: "catalog supplement poll started", source,
          rows: initialTurns.length, knownCount: known.size,
          intervalMs: RAIL_TIMINGS.supplementIntervalMs,
          backgroundSkip: RAIL_TIMINGS.supplementBackgroundSkip,
          alive: alive(),
        })
        const supplement = () => {
          if (!alive()) return
          // 后台窗口降频：直接跳过本轮，等效于多倍间隔
          if (RAIL_TIMINGS.supplementBackgroundSkip && isBackground(document)) return
          const loaded = (store.list?.(id) ?? []) as RawMessage[]
          const firstId = (loaded[0] as { id?: string; info?: { id?: string } } | undefined)
          const first = firstId?.id ?? firstId?.info?.id
          if (loaded.length === lastCount && first === lastFirstId) return
          lastCount = loaded.length
          lastFirstId = first
          const fresh: Turn[] = loaded.flatMap((m) => {
            const turn = toTurn(m)
            if (!turn || known.has(turn.id)) return []
            known.add(turn.id)
            return [turn]
          })
          if (fresh.length) {
            // 目录是新→旧，新轮次必须按 created 插入正确位置，否则 displayTurns() 反转后
            // 新对话会出现在列表最上面（旧的 merge 一律 append 到最旧端）。
            const merged = insertFreshTurns(turns(), fresh)
            setTurns(merged)
            catalogLRU.set(id, merged)
          }
          railLog("L03", {
            sessionID: id, event: "catalog supplement poll", source,
            hasList: typeof store.list,
            storeListCount: loaded.length, freshCount: fresh.length,
            freshIds: fresh.slice(0, 8).map((t) => t.id),
            mergedCount: turns().length,
            knownCount: known.size,
          })
        }
        if (supplementPoll !== undefined) window.clearInterval(supplementPoll)
        supplementPoll = window.setInterval(supplement, RAIL_TIMINGS.supplementIntervalMs)
      }

      // T2.2：加载目录；命中 LRU 直接用，否则 SDK 分页拉取
      void (async () => {
        try {
          railLog("L02a", {
            sessionID: id, event: "catalog begin", cacheHas: catalogLRU.has(id),
            cacheSize: catalogLRU.size, cacheTotal: catalogLRU.totalCount, alive: alive(),
          })
          const cached = catalogLRU.get(id)
          if (cached) {
            railLog("L02b", { sessionID: id, event: "catalog hit LRU", rows: cached.length, firstId: cached[0]?.id ?? null, lastId: cached[cached.length - 1]?.id ?? null, alive: alive() })
            if (alive()) setTurns(cached)
            startSupplement(cached, "lru")
            return
          }
          const result = await listAllUserTurns(props.session.server.client, id, controller.signal)
          if (!alive()) {
            railLog("L02x", { sessionID: id, event: "catalog skipped (stale/aborted)", token, rows: result.rows.length })
            return
          }
          railLog("L02c", {
            sessionID: id, event: "catalog loaded", rows: result.rows.length,
            pages: result.pages.length, elapsedMs: result.elapsedMs,
            pageLog: result.pages.slice(0, 10),
            firstRow: result.rows[0] ?? null, lastRow: result.rows[result.rows.length - 1] ?? null,
            alive: alive(), ...snap(),
          })
          catalogLRU.set(id, result.rows)
          setTurns(result.rows)
          startSupplement(result.rows, "sdk")
        } catch (error) {
          railLog("L02d", { sessionID: id, event: "catalog failed", alive: alive(), ...errorInfo(error) })
          // 目录失败保持空列表（错误态细化在 P3）
        }
      })()

      // T2.7：当前轮次检测：scroll/rAF，后台窗口跳过（030 §4.6 / §5.3）
      const computeCurrent = () => {
        if (isBackground(document)) return
        const scroller = currentScroller()
        if (!scroller) return
        const rows = readRowsFromDOM(scroller)
        if (!rows.length) return
        const box = scroller.getBoundingClientRect()
        const current = computeCurrentFromRows(rows, { top: box.top })
        if (current) setCurrentID(current)
      }
      let raf = 0
      const onScroll = () => {
        if (raf) return
        raf = window.requestAnimationFrame(() => {
          computeCurrent()
          raf = 0
        })
      }
      window.addEventListener("scroll", onScroll, true)
      const io = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver(onScroll) : undefined
      onMount(() => {
        if (!io) return
        const scroller = currentScroller()
        if (scroller) io.observe(scroller)
      })

      // T2.6：点击跳转（逐页预热到目标 → 等投影更新 → hash+popstate → 宿主 revealMessage 滚动 → 观察挂载 → 闪烁）
      // 复刻官方 dialog-jump-to-message.tsx 的 reveal()：await sync + 逐页 loadMore 直到目标进入宿主 store。
      // 关键：不能用 loadMore({all:true})——它在一个 batch 内灌入全部并把 messageCursor 置空，
      // 使 history 变 exhausted；此时 hash 路径的 target.synced 若读到 loaded=false 会直接判 missing
      // 清 hash 回末尾（窗口外历史消息跳转失败的根因）。逐页 await 让响应式投影逐帧跟上。
      // 参考 2.4.2/2.4.3 cursor-machine.ts targetSynced + history-machine.ts canSeekHistory。
      const makeJump = () => {
        return (messageID: string, isCurrent: boolean) => {
          const jumpStarted = Date.now()
          // P1-10：宿主 DOM 契约失效（升级到 2.4.4+ 等）时禁用跳转，而不是带错误假设滚动导致乱跳
          const caps = probeHostCapabilities(document)
          if (!caps.ok) {
            railLog("L07cap", {
              sessionID: id, event: "jump disabled: host contract mismatch", messageID,
              ...caps, elapsedMs: 0,
            })
            return
          }
          const decision = shouldJump(messageID, currentID())
          railLog("L07", {
            sessionID: id, event: "onJump invoked", messageID: String(messageID),
            messageIDType: typeof messageID, messageIDLength: String(messageID).length,
            isCurrent: String(isCurrent), currentID: String(currentID()),
            shouldJump: decision, locateActive: locate().active, locatePhase: locate().phase,
            locateMessageID: locate().messageID ?? null, alive: alive(), ...snap(),
          })
          if (!decision || locate().active) {
            railLog("L07b", {
              sessionID: id, event: "jump rejected", messageID: String(messageID),
              reason: !decision ? (!messageID ? "empty target" : "target is current turn") : "locate active (another jump in flight)",
              currentID: String(currentID()), locateActive: locate().active,
            })
            return
          }
          const jumpController = new AbortController()
          cancelCurrent = () => jumpController.abort()
          railLog("L07c", { sessionID: id, event: "jump accepted, controller created", messageID, elapsedMs: 0 })
          void (async () => {
            try {
              // 阶段 1：逐页预热到目标（官方 reveal 同款）——先 sync 再逐页 loadMore，命中即止。
              transition("L08-warming", "warming", { messageID })
              const storeListLen = store.list ? store.list(id).length : null
              railLog("L09", {
                sessionID: id, event: "warm begin", messageID,
                getHit: !!store.get(id, messageID), more: store.more(id),
                storeListCount: storeListLen,
                inList: store.list ? store.list(id).some((m) => {
                  const raw = m as RawMessage | undefined
                  return raw?.id === messageID || raw?.info?.id === messageID
                }) : null,
                signalAborted: jumpController.signal.aborted, elapsedMs: Date.now() - jumpStarted,
              })
              const warm = await revealInHostCache(store, id, messageID, jumpController.signal)
              if (!alive() || jumpController.signal.aborted) {
                railLog("L09x", { sessionID: id, event: "warm result discarded (stale/aborted)", messageID, found: warm.found, alive: alive(), aborted: jumpController.signal.aborted, elapsedMs: Date.now() - jumpStarted })
                return
              }
              railLog("L11", {
                sessionID: id, event: "warmed", messageID,
                inStore: !!store.get(id, messageID), found: warm.found,
                loadMoreCalls: warm.loadMoreCalls, aborted: warm.aborted,
                warmError: warm.error ?? null, more: store.more(id),
                inList: store.list ? store.list(id).some((m) => {
                  const raw = m as RawMessage | undefined
                  return raw?.id === messageID || raw?.info?.id === messageID
                }) : null,
                elapsedMs: Date.now() - jumpStarted, ...snap(),
              })
              if (!warm.found) {
                transition("L08-warm-fail", "done", { error: warm.error ?? "unavailable" })
                railLog("L11b", { sessionID: id, event: "warm not found, abort jump", messageID, error: warm.error ?? "unavailable", elapsedMs: Date.now() - jumpStarted })
                return
              }

              // 阶段 1.5：等两帧——让宿主 visibleUserMessages / 投影 messageRowIndex 在预热后更新到位，
              // 否则 hash 变更当帧 target.synced 读到 loaded=false 会走 missing 清 hash。
              railLog("L12a", { sessionID: id, event: "two-frame wait begin", messageID, elapsedMs: Date.now() - jumpStarted, ...snap() })
              await new Promise<void>((resolve) => {
                window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
              })
              if (!alive() || jumpController.signal.aborted) {
                railLog("L12x", { sessionID: id, event: "two-frame wait discarded", messageID, alive: alive(), aborted: jumpController.signal.aborted })
                return
              }
              railLog("L12b", { sessionID: id, event: "two-frame wait done", messageID, elapsedMs: Date.now() - jumpStarted, ...snap() })

              // 阶段 1.6：主动滚动——窗口外的历史行默认未挂载，宿主 scrollToIndex 的 12 帧探测
              // 在远距离跳转时来不及测量中间行，导致锚点始终不出现。这里先扫描式滚动把目标行
              // 滚进视口挂载 DOM，后续 hash 链路的 probe 当帧 getElementById 即可命中。
              // P1-9：单次跳转内复用 ordered（displayTurns 已是 createMemo）
              const ordered = displayTurns()
              const direction = scanDirection(ordered, currentID(), messageID)
              railLog("L13d", {
                sessionID: id, event: "scan direction inferred", messageID,
                direction: direction ?? null, currentID: currentID() ?? null,
                order: "old-to-new", turnsCount: ordered.length,
                firstId: ordered[0]?.id ?? null,
                lastId: ordered[ordered.length - 1]?.id ?? null,
                elapsedMs: Date.now() - jumpStarted,
              })
              // P0-4 估算校准：原实现按目标在「老→新」目录的索引把可滚动范围线性映射，
              // 但各轮次高度差异大，实测偏差数千 px。优先用 hitCache 中已命中轮次的真实落点做
              // 局部插值；无校准点时退回原线性公式（见 jump.ts estimateScrollTop）。
              const targetIndex = ordered.findIndex((t) => t.id === messageID)
              const vp = viewportEl()
              const vpMax = vp ? Math.max(0, vp.scrollHeight - vp.clientHeight) : null
              const currentIndex = ordered.findIndex((t) => t.id === currentID())
              const estimate = vpMax !== null
                ? estimateScrollTop({
                  orderedIds: ordered.map((t) => t.id),
                  targetID: messageID,
                  maxScroll: vpMax,
                  currentTop: vp?.scrollTop ?? 0,
                  currentIndex: currentIndex >= 0 ? currentIndex : undefined,
                  known: hitCache,
                })
                : undefined
              const estimatedTop = estimate?.top
              railLog("L13e", {
                sessionID: id, event: "estimated offset inferred", messageID,
                targetIndex, turnsCount: ordered.length,
                viewportScrollHeight: vp?.scrollHeight ?? null,
                viewportClientHeight: vp?.clientHeight ?? null,
                maxScroll: vpMax, estimatedTop: estimatedTop ?? null,
                estimateMethod: estimate?.method ?? null,
                knownUsed: estimate?.knownUsed ?? 0, knownCount: hitCache.size,
                currentIndex: currentIndex >= 0 ? currentIndex : null,
                direction: direction ?? null, elapsedMs: Date.now() - jumpStarted,
              })
              const revealed = await revealByScroll(messageID, {
                document,
                direction: direction ?? undefined,
                estimatedTop,
                // 拖到最底时宿主 following=true，必须先解除，否则所有滚动被 scrollToEnd() 拉回末尾
                detachFollow,
                // P1-6：回弹时再解除一次 following，复位到 snap 前位置继续扫
                reDetachFollow: detachFollow,
                // P0-3：扫描总时长略小于浮层锁定兜底，避免中途被强收
                maxDurationMs: RAIL_TIMINGS.revealTimeoutMs,
                // 可选项：失败时停在估值附近而非末尾
                restoreTop: estimatedTop,
                align: (mid, el) => alignToInset(el, mid),
                getScroller: () => {
                  const title = document.querySelector(TITLE_SELECTOR)
                  // 优先宿主虚拟列表的真实 viewport；未命中才回退到从 title 向上查找
                  const viewport = viewportEl()
                  const fallback = title ? findScrollContainer(title) : undefined
                  const found = viewport ?? fallback
                  // P0-1：仅在 verbose 下构造含 DOM 测量的诊断日志
                  if (isVerbose()) railLog("L13", {
                    sessionID: id, event: "getScroller probe", messageID,
                    titleFound: !!title, titleTag: title ? (title as HTMLElement).tagName : null,
                    selector: VIEWPORT_SELECTOR, selectorHit: !!viewport,
                    usedFallback: !viewport && !!fallback,
                    fallbackTag: fallback ? (fallback as HTMLElement).tagName : null,
                    ...scrollerInfo(found), ...snap(),
                  })
                  return found as
                    | { scrollTop: number; scrollHeight: number; clientHeight: number }
                    | undefined
                },
                nextFrame: () =>
                  new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())),
                snapshot: snap,
              })
              if (!alive() || jumpController.signal.aborted) {
                railLog("L15x", { sessionID: id, event: "revealByScroll discarded", messageID, alive: alive(), aborted: jumpController.signal.aborted })
                return
              }
              railLog("L15", {
                sessionID: id, event: "revealByScroll done", messageID,
                direction: direction ?? null,
                found: revealed.found, steps: revealed.steps,
                elapsedMs: Date.now() - jumpStarted, ...snap(),
              })

              // 主动滚动未命中时不得改 hash：宿主 cursor 的 seek 在 4s 内找不到锚点会判 missing
              // 清 hash → toEnd()（或恢复 following），把视图甩到末尾、current 高亮成最后一条
              // （实机 19:30:39 的 down 案例）。直接停在估值附近并结束，不让宿主介入。
              if (!revealed.found) {
                const restoredAt = restoreTo(estimatedTop)
                railLog("L15skip", {
                  sessionID: id, event: "reveal failed -> skip hash/observe, stay near estimate",
                  messageID, direction: direction ?? null,
                  found: revealed.found, steps: revealed.steps,
                  estimatedTop: estimatedTop ?? null, restoredAt,
                  restoreMode: restoredAt !== null ? "estimated" : "none",
                  locationHash: window.location.hash,
                  elapsedMs: Date.now() - jumpStarted, ...snap(),
                })
                transition("L08-reveal-fail", "done")
                return
              }

              // 阶段 2：hash+popstate 触发宿主 cursor 状态机（pushState 保留 history.state 以守住 _depth，
              // 让 Solid Router 走 notify 主路径；见 jump.ts setRouteHash）。
              transition("L08-locating", "locating", { messageID })
              // P1-5：记录点击前的 hash，observe 软失败时回退，阻止宿主 cursor 继续 seek / 判 missing
              const hashBeforeJump = window.location.hash
              railLog("L17a", {
                sessionID: id, event: "before setRouteHash", messageID,
                locationHash: window.location.hash, pathname: window.location.pathname,
                search: window.location.search,
                stateDepth: (window.history.state as { _depth?: number } | null)?._depth ?? null,
                elapsedMs: Date.now() - jumpStarted, ...snap(),
              })
              setRouteHash(messageID, {
                location: window.location,
                history: window.history,
                dispatch: (ev) => window.dispatchEvent(ev as Event),
                makePopState: () => new PopStateEvent("popstate"),
              })
              railLog("L17b", {
                sessionID: id, event: "popstate dispatched", messageID,
                locationHash: window.location.hash,
                stateDepth: (window.history.state as { _depth?: number } | null)?._depth ?? null,
                elapsedMs: Date.now() - jumpStarted, ...snap(),
              })
              const observed = await observeMountedByID(messageID, RAIL_TIMINGS.observeTimeoutMs, {
                document,
                makeObserver: (cb) => {
                  const mo = new MutationObserver(cb)
                  return {
                    // P1-7：观察范围限定到消息 viewport，不再观察整个 document.body subtree
                    observe: (target?: unknown) =>
                      mo.observe((target as Node | undefined) ?? document.body, { childList: true, subtree: true }),
                    disconnect: () => mo.disconnect(),
                  }
                },
                observeRoot: () => viewportEl() ?? document.body,
                // P1-7：rAF 节流合并高频 mutation 回调
                throttle: (fn) => { window.requestAnimationFrame(fn) },
                setTimeout: (fn, ms) => window.setTimeout(fn, ms),
                clearTimeout: (h) => window.clearTimeout(h as number),
                snapshot: snap,
              })
              if (!alive()) {
                railLog("L19x", { sessionID: id, event: "observe result discarded (stale session)", messageID, found: observed.found })
                return
              }
              if (!observed.found) {
                // 软失败：revealed.found=true 已证明目标行曾挂载，hash 链路只是让宿主 cursor 同步 current。
                // 宿主 probe 竞态导致 4s 未观察到锚点时，不再弹「加载超时/重试」——错误态会经
                // L23b→L24a onCancel 复位状态，且宿主 cursor 判 missing 清 hash → toEnd() 把视图甩到
                // 末尾（实机 19:30:44）。这里优先对准仍挂载的锚点，否则回估值附近，静默结束。
                // P1-5：先把 hash 回退到点击前的值，彻底阻止宿主 cursor 继续 seek / 判 missing → toEnd()
                restoreHashTo(hashBeforeJump, messageID)
                const el = document.getElementById(`message-${messageID}`)
                const aligned = el ? alignToInset(el) : {}
                const restoredAt = aligned.alignedTop === undefined ? restoreTo(estimatedTop) : aligned.alignedTop
                railLog("L19soft", {
                  sessionID: id, event: "anchor not observed -> soft realign (no timeout error)", messageID,
                  timedOut: observed.timedOut, elapsedMs: observed.elapsedMs,
                  jumpElapsedMs: Date.now() - jumpStarted,
                  locationHash: window.location.hash,
                  hashBeforeJump, hashRestored: true,
                  stateDepth: (window.history.state as { _depth?: number } | null)?._depth ?? null,
                  revealedFound: revealed.found, estimatedTop: estimatedTop ?? null,
                  elementFound: !!el, alignedTop: aligned.alignedTop ?? null,
                  restoredAt, restoreMode: el ? "aligned" : "estimated",
                  ...snap(),
                })
                transition("L08-observe-fail", "done")
                return
              }
              railLog("L19ok", {
                sessionID: id, event: "anchor observed", messageID,
                timedOut: observed.timedOut, elapsedMs: observed.elapsedMs,
                jumpElapsedMs: Date.now() - jumpStarted, ...snap(),
              })
              // 宿主 probe 会并发执行 scrollToIndex(align:"start") 与 scrollToElement(inset)，
              // 前者是 TanStack Virtual 的多帧迭代（CURSOR_SEEK_LIMIT=12）。等两帧让它收敛后
              // 再按同一公式对齐一次并闪烁，消除方向相关的落点残留。
              await new Promise<void>((resolve) => {
                window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
              })
              if (!alive() || jumpController.signal.aborted) {
                railLog("L19align-x", { sessionID: id, event: "post-probe realign skipped (stale/aborted)", messageID, alive: alive(), aborted: jumpController.signal.aborted })
                return
              }
              transition("L08-flash", "flash")
              const el = document.getElementById(`message-${messageID}`)
              const aligned = alignToInset(el, messageID)
              railLog("L19align", {
                sessionID: id, event: "post-probe realign", messageID,
                direction: direction ?? null,
                elementFound: !!el, alignedTop: aligned.alignedTop ?? null,
                elapsedMs: Date.now() - jumpStarted, ...snap(),
              })
              railLog("L20a", {
                sessionID: id, event: "flash begin", messageID,
                elementFound: !!el, elementTag: el ? (el as HTMLElement).tagName : null,
                elementId: el ? (el as HTMLElement).id : null,
                elapsedMs: Date.now() - jumpStarted,
              })
              if (el) flashBubble(el as HTMLElement, { setTimeout: (fn, ms) => window.setTimeout(fn, ms) })
              transition("L08-done", "done")
              railLog("L20b", { sessionID: id, event: "jump success done", messageID, elapsedMs: Date.now() - jumpStarted, ...snap() })
            } catch (error) {
              if (jumpController.signal.aborted) {
                railLog("L21x", { sessionID: id, event: "jump threw but already aborted", messageID, elapsedMs: Date.now() - jumpStarted })
                return
              }
              railLog("L21", { sessionID: id, event: "jump error", messageID, elapsedMs: Date.now() - jumpStarted, ...errorInfo(error), ...snap() })
              transition("L08-error", "done", { error: String(error) })
            }
          })()
        }
      }
      // 把当前会话的 jump handler 写到组件级 signal（与 turns 同作用域，无跨 owner 问题）
      // 关键：Solid setter 收到函数会当作 updater 立即执行，必须柯里化一层存函数本身，
      // 否则跳转函数在初始化时就被误调用（参数是旧值 noop），导致误跳转 + "加载超时"。
      setJumpHandler(() => makeJump())
      railLog("L06", { sessionID: id, event: "jumpHandler installed", token, handlerType: typeof jumpHandler(), alive: alive() })

      // onCleanup：中止目录请求、scroll/IO、观察器（T2.8 在途取消）
      onCleanup(() => {
        railLog("L01c", { sessionID: id, event: "createKeyed cleanup", token, controllerAborted: controller.signal.aborted })
        controller.abort()
        cancelCurrent?.()
        window.removeEventListener("scroll", onScroll, true)
        if (raf) window.cancelAnimationFrame(raf)
        io?.disconnect()
        setJumpHandler(() => () => {})
      })
    },
  )

  // T4.5：取消跳转——复位定位状态并中止在途预热；重试——用当前目标重新触发跳转
  const onCancel = () => {
    railLog("L24a", { event: "onCancel called", phase: locate().phase, active: locate().active, messageID: locate().messageID ?? null, error: locate().error ?? null })
    cancelCurrent?.()
    setLocate((s) => reduceLocate(s, "cancelled", { messageID: undefined, error: undefined }))
  }
  const onRetry = () => {
    const target = locate().messageID
    railLog("L24b", { event: "onRetry called", target, currentID: currentID(), phase: locate().phase, active: locate().active, error: locate().error ?? null })
    if (target) {
      setLocate(initialLocateState)
      jumpHandler()(target, target === currentID())
    }
  }

  return (
    <div class="rail-root" data-session-id={props.session.id}>
      <RailOverlay
        turns={displayTurns()}
        currentID={currentID()}
        locating={locate()}
        onJump={(id, isCurrent) => {
          railLog("L06b", { event: "jumpHandler invoked", messageID: id, isCurrent, sessionID: props.session.id, handlerType: typeof jumpHandler() })
          jumpHandler()(id, isCurrent)
        }}
        onCancel={onCancel}
        onRetry={onRetry}
        t={props.t}
        pinned={props.pinned}
      />
    </div>
  )
}
