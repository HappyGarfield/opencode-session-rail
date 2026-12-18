// T2.4：展开态列表（030 §3.5 / §4.7）：条目 = 摘要 + 右端横杠；≥8 轮搜索框（Q3）；点击当前无动作（Q4）。
// 210：悬停条目满 1 秒弹出前 150 字详情，弹窗左上角对齐「列表横坐标 + 鼠标纵坐标」，pointer-events:none 不干扰 hover/点击。
import { For, Show, createSignal, onCleanup } from "solid-js"
import type { Turn } from "./turn-catalog"
import { railLog } from "./debug-log"
import { RAIL_TIMINGS } from "./host-adapter"

export const SEARCH_THRESHOLD = 8 // Q3：≥8 轮显示搜索框
export const MAX_LABEL = 24 // legacy/probe-only：Q2 摘要截断字符数（实现见 turn-catalog.previewOf）

export function needsSearch(turnCount: number): boolean {
  return turnCount >= SEARCH_THRESHOLD
}

/** 搜索过滤：对 preview 与 id 做不区分大小写子串匹配（Q3 增强基础） */
export function filterTurns(turns: Turn[], query: string): Turn[] {
  const q = query.trim().toLowerCase()
  if (!q) return turns
  return turns.filter((turn) => turn.preview.toLowerCase().includes(q) || turn.id.toLowerCase().includes(q))
}

/** legacy/probe-only：时间戳显示策略预留，当前 UI 未渲染时间戳 */
export function shouldShowTimestamp(opts?: { showTimestamp?: boolean }): boolean {
  return opts?.showTimestamp === true
}

export function TurnList(props: {
  turns: Turn[]
  currentID?: string
  query: string
  onQuery: (value: string) => void
  onJump: (id: string, isCurrent: boolean) => void
  collapsed?: boolean
  t?: (key: string) => string
  showTimestamp?: boolean
}) {
  const visible = () => filterTurns(props.turns, props.query)
  const placeholder = () => props.t?.("search.placeholder") ?? "搜索对话…"

  // 210：单个悬停定时器 + hoverId；进入启动、离开清除、卸载清理，沿用 collapseTimer 模式。
  const [hoverId, setHoverId] = createSignal<string | undefined>(undefined)
  // 210：弹窗左上角坐标 signal，相对 .rail-overlay；x=列表横坐标，y=进入时的鼠标纵坐标。
  const [tipPos, setTipPos] = createSignal<{ x: number; y: number }>({ x: 0, y: 0 })
  let listEl: HTMLDivElement | undefined
  let tipTimer: ReturnType<typeof setTimeout> | undefined
  const clearTip = () => {
    if (tipTimer !== undefined) clearTimeout(tipTimer)
    tipTimer = undefined
    setHoverId(undefined)
  }
  const onItemEnter = (id: string, clientY: number) => {
    clearTip()
    // 列表横坐标与鼠标纵坐标均为视口坐标；弹窗绝对定位相对 .rail-overlay，需减去其偏移。
    const listRect = listEl?.getBoundingClientRect()
    const overlayRect = listEl?.parentElement?.getBoundingClientRect()
    const x = listRect && overlayRect ? listRect.left - overlayRect.left : 0
    const y = overlayRect ? clientY - overlayRect.top : clientY
    tipTimer = setTimeout(() => {
      tipTimer = undefined
      setTipPos({ x, y })
      setHoverId(id)
      railLog("L25", { event: "hover tip shown", messageID: id, delayMs: RAIL_TIMINGS.hoverTipDelayMs, x, y })
    }, RAIL_TIMINGS.hoverTipDelayMs)
  }
  onCleanup(clearTip)

  const tipTurn = () => props.turns.find((t) => t.id === hoverId())
  // 兼容：旧 LRU 条目无 excerpt 时回退到 preview（方案 §四）
  const tipText = () => {
    const turn = tipTurn()
    return turn ? (turn.excerpt || turn.preview) : ""
  }

  return (
    <>
    <div
      class="rail-turn-list"
      ref={listEl}
      inert={props.collapsed ?? false}
      aria-hidden={props.collapsed ?? false}
    >
      <Show when={needsSearch(props.turns.length)}>
        <input
          class="rail-search"
          type="search"
          placeholder={placeholder()}
          value={props.query}
          onInput={(event) => props.onQuery(event.currentTarget.value)}
        />
      </Show>
      <div class="rail-turn-items">
        <For each={visible()}>
          {(turn, index) => {
            const isCurrent = () => turn.id === props.currentID
            return (
              <button
                type="button"
                class="rail-turn"
                classList={{ current: isCurrent() }}
                data-turn-id={turn.id}
                onMouseEnter={(event) => onItemEnter(turn.id, event.clientY)}
                onMouseLeave={clearTip}
                onClick={() => {
                  clearTip()
                  railLog("L04", {
                    event: "turn item clicked", source: "TurnList",
                    messageID: turn.id, preview: turn.preview, created: turn.created,
                    isCurrent: isCurrent(), currentID: props.currentID ?? null,
                    index: index(), visibleCount: visible().length, totalCount: props.turns.length,
                    query: props.query,
                  })
                  props.onJump(turn.id, isCurrent())
                }}
              >
                <span class="rail-turn-label">{turn.preview}</span>
                <span class="rail-turn-dash" />
              </button>
            )
          }}
        </For>
      </div>
    </div>
    {/* 210：悬停详情弹出层，绝对定位相对 .rail-overlay，左上角=列表横坐标/鼠标纵坐标；pointer-events:none 不干扰交互 */}
    <Show when={hoverId() && tipText()}>
      <div
        class="rail-tip"
        role="tooltip"
        style={{ left: `${tipPos().x}px`, top: `${tipPos().y}px` }}
      >
        <span class="rail-tip-text">{tipText()}</span>
      </div>
    </Show>
    </>
  )
}
