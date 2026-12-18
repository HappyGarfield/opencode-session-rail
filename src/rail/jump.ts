// T1.6 / T1.7 探针：hash+popstate 跳转与 DOM 锚点闪烁（030 §4.5 / K-9/K-10/K-11）
// 关键：只改 hash、保留合法 pathname+search；派发 popstate 命中 BasePathRouter.init 监听点。
import { railLog } from "./debug-log"
import { RAIL_TIMINGS } from "./host-adapter"

/** legacy/probe-only：仅单测读取，生产链路不使用返回值 */
export type RouteHashResult = {
  pathname: string
  search: string
  hash: string
  eventDispatched: boolean
}

/**
 * 仅修改 URL 的 hash，保留当前 pathname+search（含 basePath），派发 popstate。
 * 纯函数化的核心逻辑，注入 location/history/window 便于单元测试。
 */
export function setRouteHash(
  messageID: string,
  deps: {
    location: { pathname: string; search: string; hash: string }
    history: { state: unknown; pushState(state: unknown, unused: string, url: string): void }
    dispatch: (event: unknown) => void
    makePopState: () => unknown
  },
): RouteHashResult {
  const base = deps.location.pathname + deps.location.search
  const nextHash = `#message-${messageID}`
  const stateBefore = deps.history.state
  const hashBefore = deps.location.hash
  railLog("L16a", {
    messageID, event: "setRouteHash begin", pathname: deps.location.pathname,
    search: deps.location.search, base, hashBefore, nextHash, url: base + nextHash,
    hasState: !!stateBefore,
    stateDepth: (stateBefore as { _depth?: number } | null)?._depth ?? null,
    stateKeys: stateBefore && typeof stateBefore === "object" ? Object.keys(stateBefore as object).slice(0, 12) : null,
  })
  // 关键：必须沿用当前 history.state（含 _depth）。
  // Solid Router 的 notifyIfNotBlocked 依赖 history.state._depth 计算 delta：
  //   delta = depth - prevDepth
  // 若传 null，_depth 丢失 → saveCurrentDepth() 重新生成 depth → delta≠0 →
  // 走 beforeLeave.confirm(delta) → 被拦截则 history.go(-delta) 回滚，notify() 不执行，
  // location.hash signal 不更新 → 宿主 cursor 状态机停滞 → 目标行永不挂载。
  // 保留 state 使 delta=0，走 notify() 主路径（设计文档 030 §4.5 原文即保留 state）。
  deps.history.pushState(stateBefore, "", `${base}${nextHash}`)
  railLog("L16b", {
    messageID, event: "pushState done", url: base + nextHash,
    locationHashAfter: deps.location.hash, hashBefore,
    hasState: !!deps.history.state,
    stateDepth: (deps.history.state as { _depth?: number } | null)?._depth ?? null,
  })
  const popEvent = deps.makePopState()
  deps.dispatch(popEvent)
  railLog("L16c", { messageID, event: "popstate dispatched by setRouteHash", eventType: String((popEvent as { type?: string })?.type ?? "popstate") })
  return {
    pathname: deps.location.pathname,
    search: deps.location.search,
    hash: nextHash,
    eventDispatched: true,
  }
}

/** 运行中锚点 id 规则（K-9：id="message-<id>"）。 */
export function anchorID(messageID: string): string {
  return `message-${messageID}`
}

export type ObserveResult = { found: boolean; timedOut: boolean; elapsedMs: number }

/**
 * 观察目标锚点挂载。注入 document + MutationObserver 工厂便于单元测试。
 */
export function observeMountedByID(
  messageID: string,
  timeoutMs: number,
  deps: {
    document: { getElementById(id: string): unknown }
    makeObserver: (cb: () => void) => { observe(target?: unknown): void; disconnect(): void }
    setTimeout: (fn: () => void, ms: number) => unknown
    clearTimeout: (handle: unknown) => void
    /** P1-7：观察根节点由调用方限定为消息 viewport，缺省 document.body */
    observeRoot?: () => unknown
    /** P1-7：rAF 节流合并高频 mutation 回调；不传则同步检查（单测兼容） */
    throttle?: (fn: () => void) => void
    snapshot?: () => Record<string, unknown>
    /** 注入时钟便于单测 */
    now?: () => number
  },
): Promise<ObserveResult> {
  const now = deps.now ?? Date.now
  const started = now()
  const id = anchorID(messageID)
  const snap = () => deps.snapshot?.() ?? { snapshotUnavailable: true }
  const alreadyPresent = !!deps.document.getElementById(id)
  railLog("L18a", {
    messageID, event: "observeMountedByID begin", anchorID: id, timeoutMs,
    alreadyPresent, throttled: !!deps.throttle, elapsedMs: 0, ...snap(),
  })
  if (alreadyPresent) {
    railLog("L18b", { messageID, event: "observe immediate hit", anchorID: id, elapsedMs: now() - started })
    return Promise.resolve({ found: true, timedOut: false, elapsedMs: 0 })
  }
  return new Promise((resolve) => {
    let done = false
    let mutationCount = 0
    // 先声明句柄再注册定时器：注入的 setTimeout 实现可能同步触发回调（单测/兼容环境），
    // 否则 finish() 会在 `const timer` 初始化前访问它而抛 ReferenceError。
    let timerHandle: unknown
    let observer: { observe(target?: unknown): void; disconnect(): void } | undefined
    const finish = (found: boolean, timedOut: boolean, reason: string) => {
      if (done) return
      done = true
      deps.clearTimeout(timerHandle)
      observer?.disconnect()
      const elapsedMs = now() - started
      railLog("L18d", { messageID, event: "observe finish", reason, found, timedOut, mutationCount, elapsedMs, anchorID: id, ...snap() })
      resolve({ found, timedOut, elapsedMs })
    }
    timerHandle = deps.setTimeout(() => {
      railLog("L18e", { messageID, event: "observe timeout fired", timeoutMs, mutationCount, elapsedMs: now() - started, ...snap() })
      finish(false, true, "timeout")
    }, timeoutMs)
    const check = () => {
      const present = !!deps.document.getElementById(id)
      // 首轮与每 10 次回调打一条，命中时必打，避免 DOM 高频变化刷屏
      if (mutationCount === 1 || mutationCount % 10 === 0 || present) {
        railLog("L18c", { messageID, event: "observe mutation", mutationCount, present, elapsedMs: now() - started, ...snap() })
      }
      if (present) finish(true, false, "mutation-hit")
    }
    observer = deps.makeObserver(() => {
      mutationCount += 1
      if (deps.throttle) deps.throttle(check)
      else check()
    })
    observer.observe(deps.observeRoot?.())
    railLog("L18f", {
      messageID, event: "observer attached", anchorID: id, timeoutMs,
      throttleEnabled: !!deps.throttle,
      rootLimited: !!deps.observeRoot,
      elapsedMs: now() - started,
    })
  })
}

export type RevealByScrollResult = { found: boolean; steps: number }
export type ScanDirection = "up" | "down"

/**
 * 由轮次目录顺序推断扫描方向。
 * 目录自上而下 = 消息由旧到新 = timeline 由上到下；目标索引比当前轮次小 → 目标在上方
 * （历史方向 "up"），大 → 在下方（"down"）。任一侧缺失返回 undefined，走两轮兜底。
 * 抽成纯函数便于单测，也避免 revealByScroll 依赖宿主数据结构。
 */
export function scanDirection(
  turns: { id: string }[],
  currentID: string | undefined,
  targetID: string,
): ScanDirection | undefined {
  if (!currentID) return undefined
  const current = turns.findIndex((t) => t.id === currentID)
  const target = turns.findIndex((t) => t.id === targetID)
  if (current < 0 || target < 0 || current === target) return undefined
  return target < current ? "up" : "down"
}

export type AlignedTopResult = { inset: number; rawTop: number; alignedTop: number }

/**
 * 对齐落点计算（宿主 cursor.ts:124 scrollToElement 公式 + 顶部安全区补偿）。
 *   rawTop = element.rect.top - viewport.rect.top + viewport.scrollTop - inset
 *   inset  = max(sticky.offsetHeight, scroll-padding-block-start) + leadGap
 *
 * 宿主只减去 sticky.offsetHeight，但真实 viewport 的 CSS 是
 *   scroll-padding-block-start: calc(var(--sticky-accordion-top, 0px) + 16px)
 * （app/src/index.css:272，--sticky-accordion-top = --session-header-height = 48px，见
 * virtualizer.tsx:1236），即顶部安全区约 64px > 48px。目标行被对齐到 48px 处时，用户输入行
 * 的开头会被 sticky 区域切掉一小段，需要再向前滚一点才看得见。故取两者较大值并追加 leadGap，
 * 把行顶部进一步下移，露出该轮次开始的输入。leadGap=0 / padding=0 时与宿主公式完全一致。
 *
 * 抽成纯函数便于单测，也避免 alignToInset 依赖 DOM (getComputedStyle 由调用方取值注入)。
 */
export function computeAlignedTop(input: {
  elementTop: number
  viewportTop: number
  scrollTop: number
  stickyOffsetHeight: number
  scrollPaddingBlockStart: number
  leadGap?: number
}): AlignedTopResult {
  const nonNegative = (value: number | undefined): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0
  const sticky = nonNegative(input.stickyOffsetHeight)
  const padding = nonNegative(input.scrollPaddingBlockStart)
  const lead = nonNegative(input.leadGap)
  const inset = Math.max(sticky, padding) + lead
  const base = (Number.isFinite(input.elementTop) ? input.elementTop : 0)
    - (Number.isFinite(input.viewportTop) ? input.viewportTop : 0)
    + (Number.isFinite(input.scrollTop) ? input.scrollTop : 0)
  const rawTop = base - inset
  return { inset, rawTop, alignedTop: Math.max(0, rawTop) }
}

export type EstimateResult = {
  top: number
  /** linear = 全局按目录索引线性比例；calibrated = 用已命中锚点的实际 scrollTop 局部插值 */
  method: "linear" | "calibrated"
  knownUsed: number
}

/**
 * P0-4 估算校准：原实现把目录索引按比例线性映射到整个可滚动范围，
 * 但各轮次内容高度差异很大（实测估值 18595/25470，目标实际在 1 万以内），偏差数千 px，
 * 是扫描步数多、偶发失败的根因。
 *
 * 这里优先用「已命中过的 id → 实际 scrollTop」缓存做局部插值：取目标前/后最近的已知锚点，
 * 两点间按索引线性插值；只有一侧时用端点 (0,0) / (len-1,maxScroll) 补齐。
 * 无任何校准点时退回原全局线性公式，保证行为不劣化。纯函数便于单测。
 */
export function estimateScrollTop(input: {
  orderedIds: string[]
  targetID: string
  maxScroll: number
  currentTop?: number
  currentIndex?: number
  known?: ReadonlyMap<string, number>
}): EstimateResult | undefined {
  const ids = input.orderedIds
  const len = ids.length
  const target = ids.indexOf(input.targetID)
  const max = Number.isFinite(input.maxScroll) && input.maxScroll > 0 ? input.maxScroll : 0
  if (target < 0 || len <= 1 || max <= 0) return undefined
  const linear = Math.max(0, Math.min(max, Math.round((target / (len - 1)) * max)))

  type Anchor = { index: number; top: number; calibrated: boolean }
  const anchors: Anchor[] = []
  const known = input.known
  if (known) {
    for (const [id, top] of known) {
      const index = ids.indexOf(id)
      if (index >= 0 && Number.isFinite(top)) {
        anchors.push({ index, top: Math.max(0, Math.min(max, top)), calibrated: true })
      }
    }
  }
  if (input.currentIndex !== undefined && Number.isFinite(input.currentIndex) && Number.isFinite(input.currentTop)) {
    anchors.push({
      index: Math.max(0, Math.min(len - 1, input.currentIndex)),
      top: Math.max(0, Math.min(max, input.currentTop ?? 0)),
      calibrated: false,
    })
  }
  const calibratedCount = anchors.filter((a) => a.calibrated).length
  if (!anchors.length) return { top: linear, method: "linear", knownUsed: 0 }

  let before: Anchor | undefined
  let after: Anchor | undefined
  for (const a of anchors) {
    if (a.index <= target && (!before || a.index > before.index)) before = a
    if (a.index >= target && (!after || a.index < after.index)) after = a
  }
  // 缺一侧时用目录端点补齐，避免外推造成越界
  const lo = before ?? { index: 0, top: 0, calibrated: false }
  const hi = after ?? { index: len - 1, top: max, calibrated: false }
  if (hi.index === lo.index) {
    return { top: Math.max(0, Math.min(max, lo.top)), method: calibratedCount ? "calibrated" : "linear", knownUsed: calibratedCount }
  }
  const ratio = (target - lo.index) / (hi.index - lo.index)
  const top = Math.max(0, Math.min(max, Math.round(lo.top + ratio * (hi.top - lo.top))))
  return {
    top,
    method: calibratedCount ? "calibrated" : "linear",
    knownUsed: calibratedCount,
  }
}

/**
 * 主动滚动宿主的消息虚拟列表，把目标行滚进视口使其挂载 DOM 锚点。
 *
 * 背景：2.4.x 的消息是虚拟渲染的，`id="message-<id>"` 只挂在已挂载的行上。
 * 窗口内的目标行本就挂载，`probe()` 用 getElementById 当场命中；但窗口外的历史行
 * 必须先滚进视口，宿主 `revealMessage → scrollToIndex` 的 12 帧探测在远距离跳转时
 * 来不及测量中间各行，导致锚点始终不出现、hash 状态机判 missing 回末尾。
 *
 * 这里在改 hash 之前先做滚动：
 * 0) 先解除宿主 following（detachFollow）——否则 virtualizer.scrollToEnd() 会把每一步写入
 *    拉回末尾，且 rangeExtractor 只挂载尾部行，扫描必然空转；
 * 1) 有 estimatedTop 时一步直达目录索引线性估算的位置（远距离跳转逐屏扫覆盖不到 55k px timeline）；
 * 2) 以该估值为基准朝 direction 单方向细扫（direction 未确定才 up→down 两轮兜底），
 *    每步让出帧给虚拟列表挂载新行并检查锚点。命中后再改 hash，宿主 probe 当场命中；
 *    连续检测到「写入被拉回末尾」即提前中止，不再空跑满 maxSteps；
 * 3) 全部未命中则把 scrollTop 复位到 restoreTop ?? startTop，避免视图被留在末尾。
 *
 * 只操作 scroller.scrollTop（纯 DOM），不依赖任何宿主内部 API。
 */
export async function revealByScroll(
  messageID: string,
  deps: {
    document: { getElementById(id: string): unknown }
    getScroller: () => { scrollTop: number; scrollHeight: number; clientHeight: number } | undefined
    nextFrame: () => Promise<void>
    maxSteps?: number
    /** 由目录顺序推断的目标方向：确定时只扫该方向（单方向）；不传才两轮兜底 up→down */
    direction?: ScanDirection
    /** 按目录索引线性估算的目标 scrollTop，用于远距离一步直达，避免逐屏扫描半径不足 */
    estimatedTop?: number
    /** 解除宿主 timeline 的 following 状态；须在「任何」程序化滚动之前调用一次。
     * following=true 时宿主 virtualizer 只挂载尾部行且把每次 scrollTop 写入拉回末尾。 */
    detachFollow?: () => boolean
    /** 扫描失败时复位到的 scrollTop；缺省为 startTop。传入 estimatedTop 可让失败停在目标附近 */
    restoreTop?: number
    /** 每步让出的帧数，默认 2（虚拟列表 measureElement/投影可能晚于 1 帧） */
    framesPerStep?: number
    /** 命中后的精确对齐回调（宿主同款 inset 公式），由调用方注入以便纯函数单测 */
    align?: (messageID: string, el: unknown) => { alignedTop?: number } | void
    /** P0-3 扫描总时长上限（默认 RAIL_TIMINGS.revealTimeoutMs，略小于浮层锁定兜底） */
    maxDurationMs?: number
    /** P1-6 检测到回弹时再次解除 following 的回调（与 detachFollow 同源） */
    reDetachFollow?: () => boolean
    snapshot?: () => Record<string, unknown>
    /** 注入时钟便于单测验证硬超时 */
    now?: () => number
  },
): Promise<RevealByScrollResult> {
  const now = deps.now ?? Date.now
  const started = now()
  const id = anchorID(messageID)
  const { document, getScroller, nextFrame } = deps
  const snap = () => deps.snapshot?.() ?? { snapshotUnavailable: true }
  const alreadyPresent = !!document.getElementById(id)
  railLog("L14h", { messageID, event: "revealByScroll already mounted", anchorID: id, alreadyPresent, ...snap() })
  if (alreadyPresent) return { found: true, steps: 0 }

  const scroller = getScroller()
  if (!scroller) {
    railLog("L14d", { messageID, event: "revealByScroll no scroller", anchorID: id, alreadyPresent, ...snap() })
    return { found: false, steps: 0 }
  }

  const maxSteps = deps.maxSteps ?? RAIL_TIMINGS.maxScanSteps
  const framesPerStep = Math.max(1, deps.framesPerStep ?? RAIL_TIMINGS.framesPerStep)
  const step = Math.max(RAIL_TIMINGS.minStepPx, Math.floor(scroller.clientHeight * RAIL_TIMINGS.directStepFactor))
  const startTop = scroller.scrollTop
  const initialMaxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  // P0-3 硬超时：主方向 + 反向兜底最多 480 帧（≈8s）会超过浮层 2.5s 锁定兜底，
  // 面板可能在扫描中途被强收、期间新点击又被 locate.active 拦截。统一按总时长封顶。
  const maxDurationMs = deps.maxDurationMs ?? RAIL_TIMINGS.revealTimeoutMs
  let timedOut = false
  const expired = () => now() - started >= maxDurationMs
  // 远距离跳转：以目录索引线性估算的目标位置作为扫描基准（而非当前 scrollTop），
  // 否则 60~120 步逐屏滚动覆盖不了 55k px 的 timeline，且反向兜底会把视图甩到末尾。
  const scanBase = deps.estimatedTop === undefined
    ? startTop
    : Math.max(0, Math.min(initialMaxScroll, deps.estimatedTop))
  let steps = 0
  const waitFrames = async (n: number) => {
    for (let k = 0; k < n; k += 1) {
      await nextFrame()
      if (expired()) break
    }
  }
  const noteTimeout = (where: string) => {
    if (timedOut) return
    timedOut = true
    railLog("L14timeout", {
      messageID, event: "revealByScroll hard timeout", where,
      maxDurationMs, steps, elapsedMs: now() - started,
      direction: deps.direction ?? null, ...snap(),
    })
  }
  // direction 确定时主方向优先扫描（用户确认）；仅在无方向信息时保留 up→down 两轮兜底。
  const passes: ScanDirection[] = deps.direction ? [deps.direction] : ["up", "down"]
  // 主方向未命中时的受控反向兜底：线性估算可能明显偏大（实机 down 案例估值 18595、
  // 目标实际在 1 万以内），单方向扫描只会越过目标且无法回找，一路扫到末尾。
  // 与旧版「固定 up→down 两轮」不同：反向轮只在未命中后执行、每轮独立复位到 scanBase、
  // 失败统一 restore，不会把视图留在末尾。
  const reversePass: ScanDirection | undefined = deps.direction
    ? deps.direction === "up" ? "down" : "up"
    : undefined
  railLog("L14a", {
    messageID, event: "revealByScroll begin", anchorID: id, maxSteps, stepSize: step,
    framesPerStep, direction: deps.direction ?? null, passes,
    reversePass: reversePass ?? null,
    estimatedTop: deps.estimatedTop ?? null, scanBase, startTop,
    scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight,
    maxScroll: initialMaxScroll, elapsedMs: 0, ...snap(),
  })

  // following 状态下宿主会强制 scrollToEnd() 且只挂载尾部行；必须在任何滚动写入之前解除一次。
  // 解除后等 framesPerStep 帧，让 follow signal 与 rangeExtractor 重新投影为全量范围。
  let detachFollowResult: boolean | null = null
  let snapCount = 0
  let abortedBySnap = false
  const noteSnap = (where: string, intended: number, after: number, max: number) => {
    snapCount += 1
    railLog("L14snap", {
      messageID, event: "scroll write snapped back to end", where,
      direction: deps.direction ?? null, scrollTopIntended: intended,
      scrollTopAfter: after, maxScroll: max, snapCount, steps,
      elapsedMs: now() - started, ...snap(),
    })
    // P1-6：一旦检测到回弹就再次解除 following，避免整轮扫描在「末尾↔几步」之间空转
    const reDetached = deps.reDetachFollow?.() ?? false
    railLog("L14redet", {
      messageID, event: "snap -> re-detach follow", where,
      reDetached, snapCount, steps, elapsedMs: now() - started,
    })
  }
  if (deps.detachFollow) {
    detachFollowResult = deps.detachFollow()
    await waitFrames(framesPerStep)
    railLog("L14det", {
      messageID, event: "detachFollow done before any scroll",
      detachFollowResult, framesWaited: framesPerStep, steps,
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      maxScroll: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
      elapsedMs: now() - started, ...snap(),
    })
  }

  /**
   * 命中后不立即返回：按宿主 cursor.ts:124 scrollToElement 同款公式把目标行对齐到
   * viewport.top + stickyInset，再多等 1 帧。否则命中时目标行处于视口上/下边缘（方向不同
   * 边缘不同），随后宿主 scrollToIndex(align:"start") 与 scrollToElement 并发覆盖，落点漂移。
   */
  const alignAndFinish = async (pass: ScanDirection) => {
    const el = document.getElementById(id)
    let alignedTop: number | null = null
    if (el && deps.align) {
      const info = deps.align(messageID, el)
      alignedTop = info && typeof info.alignedTop === "number" ? info.alignedTop : null
    }
    railLog("L14align", {
      messageID, event: "revealByScroll aligned", direction: deps.direction ?? null,
      pass, alignedTop, elementFound: !!el, steps, elapsedMs: now() - started, ...snap(),
    })
    await nextFrame()
    railLog(pass === "up" ? "L14e" : "L14f", {
      messageID, event: pass === "up" ? "revealByScroll found up" : "revealByScroll found down",
      direction: deps.direction ?? null, pass, alignedTop, steps,
      elapsedMs: now() - started, ...snap(),
    })
    return { found: true, steps }
  }

  // 一步直达估算位置：远距离目标（如 top≈1万，当前 top≈4.5万）逐屏扫永远够不到，
  // 直接把虚拟列表滚到估值附近，让目标行进入视口投影后再细扫。
  if (deps.estimatedTop !== undefined) {
    scroller.scrollTop = scanBase
    steps += 1
    await waitFrames(framesPerStep)
    const directHit = !!document.getElementById(id)
    const maxAfterDirect = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    railLog("L14est", {
      messageID, event: "estimated direct jump", estimatedTop: deps.estimatedTop,
      scanBase, scrollTopAfter: scroller.scrollTop, maxScrollAfter: maxAfterDirect,
      directHit, steps, snapCount,
      direction: deps.direction ?? null, elapsedMs: now() - started, ...snap(),
    })
    // 写入估值却被拉回末尾 = following 仍未解除（或宿主重新跟随），记一次回弹
    if (scroller.scrollTop > scanBase + step && scroller.scrollTop >= maxAfterDirect - 2) {
      noteSnap("direct", scanBase, scroller.scrollTop, maxAfterDirect)
    }
    if (directHit) return alignAndFinish(deps.direction ?? passes[0])
  }

  /**
   * 单轮扫描：每轮独立从 scanBase 出发（显式复位 + 等 framesPerStep 帧让虚拟列表重新投影），
   * 避免上一轮滚到边界触发的 history.seek 改变 scrollHeight/锚定后污染下一轮起点。
   * 命中返回 alignAndFinish 的结果；未命中返回 null。
   */
  const runPass = async (pass: ScanDirection, reverse: boolean): Promise<RevealByScrollResult | null> => {
    scroller.scrollTop = scanBase
    await waitFrames(framesPerStep)
    railLog("L14a2", {
      messageID, event: "scan reset to base", pass, direction: deps.direction ?? null,
      reversePass: reverse,
      scanBase, estimatedTop: deps.estimatedTop ?? null, startTop,
      scrollTopAfterReset: scroller.scrollTop, steps, framesPerStep,
      elapsedMs: now() - started, ...snap(),
    })
    if (expired()) { noteTimeout("before-pass"); return null }
    for (let i = 0; i < maxSteps; i++) {
      if (expired()) { noteTimeout("scan-loop"); break }
      const before = scroller.scrollTop
      const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      const next = pass === "up" ? Math.max(0, before - step) : Math.min(max, before + step)
      scroller.scrollTop = next
      steps += 1
      await waitFrames(framesPerStep)
      const found = !!document.getElementById(id)
      const maxAfter = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      // 回弹特征：向上写 next 却被宿主拉到「新的末尾」（after 远大于 next 且贴近 maxAfter）。
      // 内容前置导致的 scrollHeight 增长不会满足 after >= maxAfter-2 且 after > next+step 同时成立。
      const snapped = pass === "up" &&
        scroller.scrollTop > next + step &&
        scroller.scrollTop >= maxAfter - 2
      railLog(pass === "up" ? "L14b" : "L14c", {
        messageID, event: pass === "up" ? "scroll step up" : "scroll step down",
        loopIndex: i, steps, stepSize: step, direction: deps.direction ?? null, pass,
        reversePass: reverse,
        scrollTopBefore: before, scrollTopIntended: next, scrollTopAfter: scroller.scrollTop,
        maxScroll: max, maxScrollAfter: maxAfter, framesPerStep, found,
        snapped, snapCount, elapsedMs: now() - started, ...snap(),
      })
      if (found) return alignAndFinish(pass)
      if (snapped) {
        noteSnap("scan", next, scroller.scrollTop, maxAfter)
        // P1-6：noteSnap 已重解除 following；这里复位到 snap 前位置继续扫，不再直接放弃整轮。
        // 连续 2 次回弹才提前中止，避免空跑。
        scroller.scrollTop = before
        await waitFrames(framesPerStep)
        if (snapCount >= 2) { abortedBySnap = true; break }
      }
      if (expired()) { noteTimeout("scan-step"); break }
      if (pass === "up" ? scroller.scrollTop <= 0 : next >= max) break
    }
    railLog("L14b-break", {
      messageID, event: "scan ended at boundary", pass, direction: deps.direction ?? null,
      reversePass: reverse,
      steps, scrollTop: scroller.scrollTop, snapCount, abortedBySnap, timedOut,
      elapsedMs: now() - started,
    })
    return null
  }

  for (const pass of passes) {
    if (timedOut) { noteTimeout("before-next-pass"); break }
    const hit = await runPass(pass, false)
    if (hit) return hit
    if (abortedBySnap) break
  }

  // 主方向（或 up→down 兜底）未命中且非回弹中止 → 朝反方向做一轮受控兜底，
  // 覆盖「估值偏大/偏小导致单方向越过目标」的情形；命中则同样走 alignAndFinish。
  if (!abortedBySnap && !timedOut && reversePass) {
    railLog("L14rev", {
      messageID, event: "reverse pass begin", phase: "begin",
      direction: deps.direction ?? null, reversePass, scanBase, steps,
      estimatedTop: deps.estimatedTop ?? null, maxSteps,
      elapsedMs: now() - started, ...snap(),
    })
    const hit = await runPass(reversePass, true)
    if (hit) return hit
    railLog("L14rev", {
      messageID, event: "reverse pass end", phase: "end",
      direction: deps.direction ?? null, reversePass, scanBase, steps,
      abortedBySnap, snapCount, elapsedMs: now() - started, ...snap(),
    })
  }

  // 失败时复位：默认回到点击前起点 startTop；可选项传入 restoreTop（估值）让视图停在目标附近，
  // 而不是末尾 —— 拖到最底时 startTop 本身即 maxScroll，复位回起点看起来就是「停在最下面」。
  const finalScrollTop = scroller.scrollTop
  const finalMaxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const restoreMode = deps.restoreTop !== undefined ? "estimated" : "startTop"
  const restoreTarget = deps.restoreTop !== undefined
    ? Math.max(0, Math.min(finalMaxScroll, deps.restoreTop))
    : startTop
  scroller.scrollTop = restoreTarget
  railLog("L14g", {
    messageID, event: "revealByScroll exhausted", steps, startTop,
    direction: deps.direction ?? null, passes,
    estimatedTop: deps.estimatedTop ?? null, scanBase,
    detachFollowResult, snapCount, abortedBySnap, timedOut, maxDurationMs,
    restoreMode, restoreTarget,
    finalScrollTop, restoredTop: scroller.scrollTop,
    scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight,
    maxScroll: finalMaxScroll,
    elapsedMs: now() - started, ...snap(),
  })
  return { found: false, steps }
}

/** 气泡描边闪烁（T1.7）：加 class，1s 后移除。 */
export function flashBubble(
  el: { classList: { add(c: string): void; remove(c: string): void } },
  deps: { setTimeout: (fn: () => void, ms: number) => unknown },
): void {
  el.classList.add("rail-flash")
  deps.setTimeout(() => el.classList.remove("rail-flash"), RAIL_TIMINGS.flashMs)
}

/** T2.6：跳转定位状态机（030 §3.4 数据流 / Q4 点击当前无动作） */
export type LocatePhase = "idle" | "warming" | "locating" | "flash" | "done" | "cancelled"
export type LocateState = {
  phase: LocatePhase
  active: boolean
  messageID?: string
  error?: string
}
export const initialLocateState: LocateState = { phase: "idle", active: false }

/**
 * P0-2 幂等化：与 overlayReducer 的栈溢出修复同理。
 * 原实现每次 transition 都返回新对象 → RailOverlay 的 createEffect 看到 locate signal 引用变化
 * 就重跑一次（日志里出现 32 次 unlock）。字段无实际变化时返回 state 原引用，
 * Solid 判定值未变就不再触发下游 effect。
 */
export function reduceLocate(
  state: LocateState,
  phase: LocatePhase,
  extra?: Partial<LocateState>,
): LocateState {
  const active = phase === "warming" || phase === "locating" || phase === "flash"
  const next: LocateState = { ...state, phase, active, ...extra }
  if (
    next.phase === state.phase &&
    next.active === state.active &&
    next.messageID === state.messageID &&
    next.error === state.error
  ) return state
  return next
}

/** Q4：点击当前条目返回 false，不触发跳转状态机 */
export function shouldJump(targetID: string, currentID: string | undefined): boolean {
  return !!targetID && targetID !== currentID
}

/** T4.5：错误态分类（NFR-5）——用于 UI 文案与是否可重试的判定 */
export type JumpErrorKind = "cancelled" | "unavailable" | "timeout" | "unknown"

export function classifyJumpError(error: string | undefined): JumpErrorKind {
  if (!error) return "unknown"
  const e = error.toLowerCase()
  if (e.includes("cancel")) return "cancelled"
  if (e.includes("unavailable")) return "unavailable"
  if (e.includes("timeout") || e.includes("timed out")) return "timeout"
  return "unknown"
}

/** 可重试错误：unavailable / timeout / unknown 可重试；用户主动取消不可重试 */
export function isRetryable(error: string | undefined): boolean {
  return classifyJumpError(error) !== "cancelled"
}

/** legacy/probe-only：仅单测使用，生产链路的取消走 RailAnchor.onCancel + reduceLocate */
export function cancelLocate(state: LocateState): LocateState {
  return reduceLocate(state, "cancelled", { messageID: undefined, error: "cancelled" })
}

/** legacy/probe-only：仅单测使用的复位判定 */
export function isLocateReset(state: LocateState): boolean {
  return !state.active && state.phase !== "warming" && state.phase !== "locating" && state.phase !== "flash"
}
