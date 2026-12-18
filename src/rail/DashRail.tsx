// T2.3：收起态横杠（030 §3.5 / §4.7 / Q1 方案 A 位置映射）
// 每轮一横杠，按时间序号等比分布；当前横杠加长加粗（视觉规格在 P2 精修）。
import { For } from "solid-js"
import type { Turn } from "./turn-catalog"
import { railLog } from "./debug-log"
import { RAIL_DASH_LAYOUT } from "./host-adapter"

/** 等比位置映射：total<=1 时居中，否则第 index 条映射到 [0,100]%（日志/单测契约，勿改语义） */
export function dashTopPercent(index: number, total: number): number {
  if (total <= 1) return 50
  return (index / (total - 1)) * 100
}

/**
 * 收起态面板高度按轮次数自适应：相邻横杠保持固定行距 dashStepPx，
 * 上下各留 dashInsetPx；轮次多到超过上限时截断，由 CSS 与 70vh 再取 min。
 */
export function dashRailHeightPx(count: number): number {
  const { dashStepPx, dashInsetPx, dashMinHeightPx, dashMaxHeightPx } = RAIL_DASH_LAYOUT
  const n = Math.max(1, Math.floor(Number.isFinite(count) ? count : 0))
  return Math.min(dashMaxHeightPx, Math.max(dashMinHeightPx, (n - 1) * dashStepPx + 2 * dashInsetPx))
}

/** 横杠实际定位：把等比比例落进 [inset, 100%-inset]，短面板时首尾不贴边、不溢出 */
export function dashTopStyle(index: number, total: number): string {
  const { dashInsetPx } = RAIL_DASH_LAYOUT
  const ratio = total <= 1 ? 0.5 : index / (total - 1)
  const r = Number(ratio.toFixed(6))
  return `calc(${dashInsetPx}px + (100% - ${2 * dashInsetPx}px) * ${r})`
}

export function dashClass(id: string, currentID: string | undefined): string {
  return id === currentID ? "rail-dash current" : "rail-dash"
}

export function DashRail(props: {
  turns: Turn[]
  currentID?: string
  onJump: (id: string, isCurrent: boolean) => void
  collapsed?: boolean
}) {
  return (
    <div
      class="rail-dash-rail"
      style={{ "--rail-dash-height": `${dashRailHeightPx(props.turns.length)}px` }}
      data-dash-count={props.turns.length}
      inert={props.collapsed ?? false}
      aria-hidden={props.collapsed ?? false}
    >
      <For each={props.turns}>
        {(turn, index) => (
          <button
            type="button"
            class={dashClass(turn.id, props.currentID)}
            style={{ top: dashTopStyle(index(), props.turns.length) }}
            title={turn.preview}
            data-turn-id={turn.id}
            onClick={() => {
              railLog("L04", {
                event: "dash clicked", source: "DashRail",
                messageID: turn.id, preview: turn.preview, created: turn.created,
                isCurrent: turn.id === props.currentID, currentID: props.currentID ?? null,
                index: index(), totalCount: props.turns.length,
                topPercent: dashTopPercent(index(), props.turns.length),
              })
              props.onJump(turn.id, turn.id === props.currentID)
            }}
          />
        )}
      </For>
    </div>
  )
}
