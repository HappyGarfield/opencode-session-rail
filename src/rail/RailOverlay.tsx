// T2.5：收起/展开状态机（030 §3.3 / §4.7 / Q6 / NFR-4 基础）
// mouseenter 展开、mouseleave 300ms 延迟收起、跳转中锁定展开、键盘 ↑/↓/Enter。
// P3：T4.4 过滤感知键盘导航、T4.5 Esc 取消 + 错误态重试入口、T4.6 搜索框过滤导航。
// 状态机与焦点移动抽成纯函数，便于 vitest 验证。
import { createSignal, createEffect, onCleanup, Show } from "solid-js"
import { DashRail } from "./DashRail"
import { TurnList, filterTurns } from "./TurnList"
import type { Turn } from "./turn-catalog"
import { classifyJumpError, isRetryable, type LocateState } from "./jump"
import { railLog } from "./debug-log"
import { RAIL_TIMINGS } from "./host-adapter"

export const COLLAPSE_DELAY_MS = RAIL_TIMINGS.collapseDelayMs // Q6：移出 300ms 延迟收起
export const ERROR_DISMISS_MS = RAIL_TIMINGS.errorDismissMs // 错误提示条自动消失，避免误触/Reload 后残留
// 跳转锁定的兜底时长：locating.active 可能因为宿主 reveal 失败而迟迟不复位（实测卡 12s），
// 导致浮层一直强制展开、忽略 mouseleave、点击其它轮次被 active 拦截。超时后强制解锁收起。
// revealByScroll 的硬上限 RAIL_TIMINGS.revealTimeoutMs 略小于此值，保证扫描在兜底强收前收尾。
export const LOCK_TIMEOUT_MS = RAIL_TIMINGS.lockTimeoutMs

export type OverlayAction =
  | { type: "enter" }
  | { type: "leave" }
  | { type: "lock" }
  | { type: "unlock" }
  | { type: "collapse" }
  // legacy/probe-only：无生产 dispatch，仅 reducer 单测覆盖
  | { type: "reset" }

export type OverlayState = {
  expanded: boolean
  locked: boolean
}

export function initialOverlayState(): OverlayState {
  return { expanded: false, locked: false }
}

/**
 * 纯状态机：locked（跳转中）时忽略 leave，保持展开；
 * enter 立即可见；unlock 后若未展开则回落到收起。
 *
 * 关键（栈溢出修复）：每个分支在「状态无实际变化」时必须返回 `state` 原引用，
 * 而不是每次都构造新对象。下方的 createEffect 读取 state().locked 又 dispatch({type:"lock"})
 * 写回 state：若 reducer 每次都返回新对象，signal 引用永变 → effect 同步递归重入 →
 * `RangeError: Maximum call stack size exceeded`（实测点击跳转时抛此错，并被 errorI18nKey
 * 误显示为"消息不可用"）。引用相等时 Solid 判定值未变，effect 不再重跑，循环在 2 次内收敛。
 */
export function overlayReducer(state: OverlayState, action: OverlayAction): OverlayState {
  switch (action.type) {
    case "enter":
      return state.expanded ? state : { ...state, expanded: true }
    case "leave":
      return state.locked || !state.expanded ? state : { ...state, expanded: false }
    case "lock":
      return state.locked && state.expanded ? state : { expanded: true, locked: true }
    case "unlock":
      return !state.locked ? state : { expanded: state.expanded, locked: false }
    case "collapse":
      // 兜底强制收起：即使仍在锁定，也解除锁定并收起
      return !state.locked && !state.expanded ? state : { expanded: false, locked: false }
    case "reset":
      return !state.expanded && !state.locked ? state : initialOverlayState()
  }
}

/** 键盘焦点移动：↑/↓ 在 [0,count-1] 内循环，无条目返回 -1 */
export function moveFocus(current: number, delta: number, count: number): number {
  if (count <= 0) return -1
  const next = current + delta
  if (next < 0) return count - 1
  if (next >= count) return 0
  return next
}

/** T4.6：解析 Enter 目标——对过滤后的可见列表取 focusIndex，越界返回 undefined */
export function resolveNavTarget(visible: Turn[], index: number): Turn | undefined {
  return index >= 0 && index < visible.length ? visible[index] : undefined
}

/** T4.5：错误提示 i18n key 映射（classifyJumpError → i18n key） */
export function errorI18nKey(error: string | undefined): string {
  switch (classifyJumpError(error)) {
    case "cancelled": return "error.cancelled"
    case "unavailable": return "error.unavailable"
    case "timeout": return "error.timeout"
    // 未知错误（如 RangeError 栈溢出）不能再误标为"消息不可用"，否则掩盖真实故障
    default: return "error.generic"
  }
}

/** T4.5：错误态是否展示重试按钮 */
export function shouldShowRetry(error: string | undefined): boolean {
  return isRetryable(error)
}

export function RailOverlay(props: {
  turns: Turn[]
  currentID?: string
  locating: LocateState
  onJump: (id: string, isCurrent: boolean) => void
  onCancel?: () => void
  onRetry?: () => void
  t?: (key: string) => string
  pinned?: () => boolean
}) {
  const [state, setState] = createSignal<OverlayState>(initialOverlayState())
  const [query, setQuery] = createSignal("")
  const [focusIndex, setFocusIndex] = createSignal(-1)
  // 锁定是否已超时：超时后不再让 locating.active 强制展开，允许 mouseleave 收起
  const [lockExpired, setLockExpired] = createSignal(false)
  let collapseTimer: ReturnType<typeof setTimeout> | undefined
  let lockTimer: ReturnType<typeof setTimeout> | undefined

  const clearTimer = () => {
    if (collapseTimer !== undefined) clearTimeout(collapseTimer)
    collapseTimer = undefined
  }
  const clearLockTimer = () => {
    if (lockTimer !== undefined) clearTimeout(lockTimer)
    lockTimer = undefined
  }

  const dispatch = (action: OverlayAction) => {
    railLog("L22a", {
      event: "overlay dispatch", action: action.type,
      prevExpanded: state().expanded, prevLocked: state().locked,
      locatingActive: props.locating.active, locatingPhase: props.locating.phase,
      lockExpired: lockExpired(),
    })
    setState((prev) => overlayReducer(prev, action))
  }

  const onEnter = () => {
    railLog("L22e", { event: "overlay mouseenter/focus", expanded: state().expanded, locked: state().locked })
    clearTimer()
    dispatch({ type: "enter" })
  }
  const onLeave = () => {
    railLog("L22f", { event: "overlay mouseleave", expanded: state().expanded, locked: state().locked, collapseDelayMs: COLLAPSE_DELAY_MS })
    clearTimer()
    collapseTimer = setTimeout(() => {
      // 延迟后重新读取状态：仅在未锁定时收起（锁定超时后 lockExpired 会解除强制展开）
      railLog("L22g", { event: "collapse timer fired", locked: state().locked, lockExpired: lockExpired(), expanded: state().expanded })
      if (!state().locked || lockExpired()) dispatch({ type: "leave" })
      collapseTimer = undefined
    }, COLLAPSE_DELAY_MS)
  }

  // 跳转期间锁定展开（locating.active 由 JumpController 驱动）。
  // 加兜底：active 持续超过 LOCK_TIMEOUT_MS 仍未复位时，强制解除锁定并收起，
  // 避免宿主 reveal 失败时浮层卡住、鼠标移出/外部点击都不生效。
  createEffect(() => {
    railLog("L22b", {
      event: "lock effect", locatingActive: props.locating.active,
      locatingPhase: props.locating.phase, messageID: props.locating.messageID ?? null,
      locatingError: props.locating.error ?? null,
      overlayLocked: state().locked, overlayExpanded: state().expanded,
      lockExpired: lockExpired(), lockTimeoutMs: LOCK_TIMEOUT_MS,
    })
    if (props.locating.active) {
      // 同一轮跳转只启动一次锁定计时：active 从 false→true 时重置
      if (!state().locked) {
        setLockExpired(false)
        clearLockTimer()
        railLog("L22c", { event: "lock timer started", lockTimeoutMs: LOCK_TIMEOUT_MS, phase: props.locating.phase })
        lockTimer = setTimeout(() => {
          lockTimer = undefined
          setLockExpired(true)
          railLog("L22d", { event: "lock timer expired -> force collapse", lockTimeoutMs: LOCK_TIMEOUT_MS, locatingActive: props.locating.active, phase: props.locating.phase })
          dispatch({ type: "collapse" })
        }, LOCK_TIMEOUT_MS)
      }
      dispatch({ type: "lock" })
    } else {
      clearLockTimer()
      setLockExpired(false)
      dispatch({ type: "unlock" })
    }
  })

  // T4.6：键盘导航基于「过滤后的可见列表」而非全量，保证搜索框输入后 ↑/↓/Enter 命中过滤结果
  const visibleTurns = () => filterTurns(props.turns, query())

  const onKeyDown = (event: KeyboardEvent) => {
    // T4.5：跳转中按 Esc 取消，状态复位由上层 onCancel 完成
    if (event.key === "Escape" && props.locating.active) {
      event.preventDefault()
      props.onCancel?.()
      return
    }
    const visible = visibleTurns()
    const count = visible.length
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      dispatch({ type: "enter" })
      setFocusIndex((prev) => moveFocus(prev, event.key === "ArrowDown" ? 1 : -1, count))
    } else if (event.key === "Enter") {
      const target = resolveNavTarget(visible, focusIndex())
      railLog("L05k", {
        event: "keyboard Enter", focusIndex: focusIndex(), visibleCount: count,
        targetID: target?.id ?? null, isCurrent: target ? target.id === props.currentID : null,
        locatingActive: props.locating.active,
      })
      if (target) props.onJump(target.id, target.id === props.currentID)
    }
  }

  // 错误提示 5 秒后自动复位，避免误触或 Reload 后残留一个无人清除的错误态
  let errorTimer: ReturnType<typeof setTimeout> | undefined
  createEffect(() => {
    const error = props.locating.error
    if (errorTimer !== undefined) {
      clearTimeout(errorTimer)
      errorTimer = undefined
    }
    const willShow = !!error && !props.locating.active
    railLog("L23a", {
      event: "error effect", error: error ?? null, locatingActive: props.locating.active,
      phase: props.locating.phase, errorKind: classifyJumpError(error),
      i18nKey: willShow ? errorI18nKey(error) : null,
      retryable: willShow ? shouldShowRetry(error) : null,
      willShow, dismissMs: ERROR_DISMISS_MS,
    })
    if (error && !props.locating.active) {
      errorTimer = setTimeout(() => {
        errorTimer = undefined
        railLog("L23b", { event: "error auto-dismiss -> onCancel", error, dismissMs: ERROR_DISMISS_MS })
        props.onCancel?.()
      }, ERROR_DISMISS_MS)
    }
  })

  onCleanup(() => {
    clearTimer()
    clearLockTimer()
    if (errorTimer !== undefined) clearTimeout(errorTimer)
  })

  // T3.4：DOM 常驻（不再条件卸载），由 data-expanded 驱动 CSS width/opacity 过渡，
  // 否则组件瞬时挂载/卸载无法产生 150ms 动画。aria-hidden 同步可访问性状态。
  // pinned（/turns-pin，T4.6）固定展开：忽略 300ms 收起，始终展开
  const expanded = () =>
    (props.pinned?.() ?? false) || state().expanded || (props.locating.active && !lockExpired())
  const t = (key: string) => props.t?.(key) ?? key
  const hasError = () => !!props.locating.error && !props.locating.active

  return (
    <div
      class="rail-overlay"
      data-expanded={expanded()}
      aria-expanded={expanded()}
      data-error={hasError() ? errorI18nKey(props.locating.error) : undefined}
      tabIndex={0}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onKeyDown={onKeyDown}
      onFocus={onEnter}
    >
      <TurnList
        turns={props.turns}
        currentID={props.currentID}
        query={query()}
        onQuery={setQuery}
        onJump={(id, isCurrent) => {
          railLog("L05", {
            event: "overlay onJump forward", source: "turn-list", messageID: id,
            isCurrent, currentID: props.currentID ?? null,
            locatingActive: props.locating.active, locatingPhase: props.locating.phase,
            overlayExpanded: expanded(), overlayLocked: state().locked,
            turnsCount: props.turns.length, query: query(),
          })
          props.onJump(id, isCurrent)
        }}
        collapsed={!expanded()}
        t={props.t}
      />
      {/* collapsed 语义：展开时横杠列 inert（隐藏），与 TurnList 的 collapsed={!expanded()} 互补 */}
      <DashRail
        turns={props.turns}
        currentID={props.currentID}
        onJump={(id, isCurrent) => {
          railLog("L05", {
            event: "overlay onJump forward", source: "dash-rail", messageID: id,
            isCurrent,
            currentID: props.currentID ?? null,
            locatingActive: props.locating.active, locatingPhase: props.locating.phase,
            overlayExpanded: expanded(), overlayLocked: state().locked,
            turnsCount: props.turns.length,
          })
          props.onJump(id, isCurrent)
        }}
        collapsed={expanded()}
      />
      {/* T4.5：错误态提示条——失败文案 + 重试（可重试时）+ 关闭；Esc 取消由 onKeyDown 处理 */}
      <Show when={hasError()}>
        <div class="rail-error" role="alert">
          <span class="rail-error-msg">{t(errorI18nKey(props.locating.error))}</span>
          <Show when={shouldShowRetry(props.locating.error)}>
            <button type="button" class="rail-error-retry" onClick={() => {
              railLog("L23c", { event: "retry button clicked", error: props.locating.error ?? null, messageID: props.locating.messageID ?? null })
              props.onRetry?.()
            }}>
              {t("error.retry")}
            </button>
          </Show>
          <button type="button" class="rail-error-close" onClick={() => {
            railLog("L23d", { event: "error close button clicked", error: props.locating.error ?? null })
            props.onCancel?.()
          }} aria-label={t("action.cancel")}>
            ×
          </button>
        </div>
      </Show>
    </div>
  )
}
