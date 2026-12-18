// 宿主内部实现适配层（P1-10）：把与 OpenCode Desktop 2.4.3 强耦合的选择器 / 公式 / 时机
// 集中到一个文件并标注版本依赖，便于宿主升级时只改这里，而不是散落在跳转链路各处。
//
// 依赖的宿主内部实现（均为 2.4.3 源码位置，升级到 2.4.4+ 需重新核对）：
//   - packages/app/src/session/timeline/virtualizer.tsx:1236  --sticky-accordion-top = --session-header-height
//   - packages/app/src/index.css:272                          scroll-padding-block-start
//   - packages/app/src/session/timeline/cursor.ts:124          scrollToElement 的 inset 公式
//   - packages/session-ui/src/timeline/session-timeline-row.tsx:804  id="message-<id>" 锚点
//   - packages/app/src/session/timeline/machine.ts:108         scroll.intent 对 detached 幂等
// 能力探测失败（硬契约缺失）时上层应「禁用跳转」而不是带错误假设继续滚动（否则会乱跳到末尾）。
// 注意 [data-session-title] 是软契约：宿主 virtualizer.tsx:1237 仅在 showHeader() 时渲染，
// cursor.ts:128 自身也容忍其不存在；titleFound 仅作诊断，不参与 ok 判定。

import { getRailLogLevel, railLogForce } from "./debug-log"

export const HOST_VERSION = "2.4.3"

export const TIMELINE_SLOT_SELECTOR = '[data-slot="session-timeline-scroll"]'
export const VIEWPORT_SELECTOR = `${TIMELINE_SLOT_SELECTOR} .scroll-view__viewport`
export const TITLE_SELECTOR = "[data-session-title]"
export const ANCHOR_PREFIX = "message-"

/** 对齐时追加的顶部余量：让该轮次「开始的输入」完整露出，见 jump.ts computeAlignedTop */
export const ALIGN_LEAD_GAP = 16

/**
 * 收起态横杠列布局常量（与宿主版本无关，仅插件自身视觉规格）。
 * 轮次少时按固定行距收缩面板高度，轮次多时回到 70vh 上限并恢复等比分布。
 */
export const RAIL_DASH_LAYOUT = {
  /** 相邻横杠的基准间距（短面板时使用） */
  dashStepPx: 16,
  /** 面板上下留白，避免首尾横杠贴边（配合 translateY(-50%)） */
  dashInsetPx: 10,
  /** 最小高度：0/1 轮时仍保留可见的短竖条 */
  dashMinHeightPx: 24,
  /** 高度上限（CSS 中再与 70vh 取 min） */
  dashMaxHeightPx: 620,
  /** 与 styles.css 的 70vh 上限对应（CSS 无法读 TS 常量，调整时需同步两处） */
  dashMaxVh: 70,
} as const

/** 所有分散的时长 / 步数 / 尺寸常量统一在此，便于与 LOCK_TIMEOUT_MS 联动调参 */
export const RAIL_TIMINGS = {
  collapseDelayMs: 300,
  hoverTipDelayMs: 1000,
  errorDismissMs: 5000,
  lockTimeoutMs: 2500,
  /** 扫描硬上限：略小于 lockTimeoutMs，保证在浮层兜底强收之前收尾 */
  revealTimeoutMs: 2400,
  observeTimeoutMs: 4000,
  supplementIntervalMs: 3000,
  /** 后台窗口降频：轮询回调直接跳过，等效于多倍间隔 */
  supplementBackgroundSkip: true,
  warmTimeoutMs: 30_000,
  catalogPageLimit: 200,
  catalogPageTimeoutMs: 30_000,
  warmLoadMoreLimit: 10_000,
  flashMs: 1000,
  directStepFactor: 0.5,
  minStepPx: 240,
  maxScanSteps: 120,
  framesPerStep: 2,
} as const

export function anchorElID(messageID: string): string {
  return `${ANCHOR_PREFIX}${messageID}`
}

export function viewportEl(
  doc: { querySelector?: (sel: string) => unknown } = typeof document !== "undefined" ? document : {},
): HTMLElement | undefined {
  const el = doc.querySelector?.(VIEWPORT_SELECTOR)
  return el && typeof el === "object" && "scrollTop" in el ? (el as HTMLElement) : undefined
}

export function stickyEl(vp: Element | undefined): HTMLElement | undefined {
  const el = vp?.querySelector?.(TITLE_SELECTOR)
  return el instanceof HTMLElement ? el : undefined
}

export function scrollPaddingBlockStart(vp: Element): number {
  try {
    if (typeof getComputedStyle !== "function") return 0
    return parseFloat(getComputedStyle(vp).scrollPaddingBlockStart) || 0
  } catch {
    return 0
  }
}

export type HostCapabilities = {
  /** 仅由硬契约决定：timeline-slot / viewport / getElementById */
  ok: boolean
  version: string
  selector: string
  timelineSlotFound: boolean
  viewportFound: boolean
  /** 软契约：仅诊断用，不参与 ok（宿主在窄屏/非 showHeader 视图下本就不渲染标题） */
  titleFound: boolean
  /** 硬契约缺失项，上层据此禁用跳转并打 L07cap */
  missing: string[]
}

/**
 * 运行期能力探测：确认宿主 DOM 契约仍成立。
 * 注入 doc 便于 jsdom 单测；missing 只列硬契约缺失项，上层据此禁用跳转并打 L07cap。
 */
export function probeHostCapabilities(
  doc: {
    querySelector?: (sel: string) => unknown
    getElementById?: (id: string) => unknown
  } = typeof document !== "undefined" ? document : {},
): HostCapabilities {
  const missing: string[] = []
  const slot = doc.querySelector?.(TIMELINE_SLOT_SELECTOR)
  const vp = doc.querySelector?.(VIEWPORT_SELECTOR)
  const title = vp && typeof vp === "object" && "querySelector" in vp
    ? (vp as Element).querySelector(TITLE_SELECTOR)
    : doc.querySelector?.(TITLE_SELECTOR)
  if (!slot) missing.push("timeline-slot")
  if (!vp) missing.push("viewport")
  // 不把 session-title 计入 missing：宿主 cursor.ts:128 用 `sticky instanceof HTMLElement ? sticky.offsetHeight : 0`
  // 兜底，alignToInset 也用 `stickyEl(vp)?.offsetHeight ?? 0`，标题不存在不影响跳转正确性。
  // 把它当硬契约会让窄屏/非 showHeader 视图下所有点击被 L07cap 直接拒绝（实测回归）。
  if (typeof doc.getElementById !== "function") missing.push("getElementById")
  return {
    ok: missing.length === 0,
    version: HOST_VERSION,
    selector: VIEWPORT_SELECTOR,
    timelineSlotFound: !!slot,
    viewportFound: !!vp,
    titleFound: !!title,
    missing,
  }
}

/** 开关变化时输出一条强制日志（不受分级影响），便于确认配置生效 */
export function logHostCapabilities(caps: HostCapabilities): void {
  railLogForce("L00cap", {
    event: "host capability probe", logLevel: getRailLogLevel(), ...caps,
  })
}
