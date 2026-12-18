// @vitest-environment jsdom
// 收起态横杠列布局回归：按轮次数自适应高度、inset 等比定位、CSS 契约、组件真实 DOM 输出。
// 对应需求：轮次少时面板不再固定 min(70vh, 620px) 把横杠拉得过疏。
import { describe, it, expect, afterEach } from "vitest"
import { render } from "solid-js/web"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { DashRail, dashRailHeightPx, dashTopPercent, dashTopStyle } from "./DashRail"
import { RAIL_DASH_LAYOUT } from "./host-adapter"
import type { Turn } from "./turn-catalog"

// 用变量传相对路径：Vite 会对字面量 new URL("./x", import.meta.url) 做静态资源替换，
// 在 jsdom 环境下得到 http://localhost:3000/... 而非 file:，fileURLToPath 会抛 ERR_INVALID_URL_SCHEME。
const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8")
const css = read("./styles.css")
const src = read("./DashRail.tsx")
const turns = (n: number): Turn[] =>
  Array.from({ length: n }, (_, i) => ({ id: `m${i}`, preview: `turn ${i}`, created: i }))

const decl = (selector: string, prop: string): string | undefined => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const block = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "m"))?.[1] ?? ""
  return block.match(new RegExp(`${prop}\\s*:\\s*([^;]+);`))?.[1].trim()
}

afterEach(() => {
  document.body.innerHTML = ""
})

describe("dashRailHeightPx：按轮次数自适应并截断到上限", () => {
  it("0/1 轮取最小高度，2 轮起按固定行距增长", () => {
    const { dashStepPx, dashInsetPx, dashMinHeightPx } = RAIL_DASH_LAYOUT
    expect(dashRailHeightPx(0)).toBe(dashMinHeightPx)
    expect(dashRailHeightPx(1)).toBe(dashMinHeightPx)
    expect(dashRailHeightPx(2)).toBe(dashStepPx + 2 * dashInsetPx)
    expect(dashRailHeightPx(7)).toBe(116)
    expect(dashRailHeightPx(8)).toBe(132)
  })

  it("轮次多时截断到 dashMaxHeightPx，不超过上限", () => {
    expect(dashRailHeightPx(40)).toBe(RAIL_DASH_LAYOUT.dashMaxHeightPx)
    expect(dashRailHeightPx(1000)).toBe(RAIL_DASH_LAYOUT.dashMaxHeightPx)
  })

  it("异常输入不产生 NaN/负值，单调不减", () => {
    expect(dashRailHeightPx(NaN)).toBe(RAIL_DASH_LAYOUT.dashMinHeightPx)
    expect(dashRailHeightPx(-3)).toBe(RAIL_DASH_LAYOUT.dashMinHeightPx)
    expect(dashRailHeightPx(2.7)).toBe(36) // 向下取整
    let prev = 0
    for (let n = 0; n <= 45; n++) {
      const h = dashRailHeightPx(n)
      expect(Number.isFinite(h)).toBe(true)
      expect(h).toBeGreaterThanOrEqual(prev)
      prev = h
    }
  })
})

describe("dashTopStyle：在 [inset, 100%-inset] 内等比分布", () => {
  it("单轮居中；多轮首尾不贴边", () => {
    expect(dashTopStyle(0, 1)).toBe("calc(10px + (100% - 20px) * 0.5)")
    expect(dashTopStyle(0, 5)).toBe("calc(10px + (100% - 20px) * 0)")
    expect(dashTopStyle(2, 5)).toBe("calc(10px + (100% - 20px) * 0.5)")
    expect(dashTopStyle(4, 5)).toBe("calc(10px + (100% - 20px) * 1)")
  })

  it("比例与 dashTopPercent 契约一致，且不出现 NaN/Infinity", () => {
    for (const total of [1, 2, 5, 7, 40]) {
      for (let i = 0; i < total; i++) {
        const style = dashTopStyle(i, total)
        expect(style).not.toMatch(/NaN|Infinity/)
        const ratio = Number(style.match(/\*\s*([0-9.]+)\)$/)?.[1])
        expect(ratio).toBeCloseTo(dashTopPercent(i, total) / 100, 5)
      }
    }
    expect(dashTopPercent(0, 5)).toBe(0)
    expect(dashTopPercent(2, 5)).toBe(50)
    expect(dashTopPercent(4, 5)).toBe(100)
    expect(dashTopPercent(0, 1)).toBe(50)
  })
})

describe("CSS / 源码契约", () => {
  it("高度取 --rail-dash-height 与 70vh / 620px 的 min", () => {
    expect(decl(".rail-dash-rail", "height")).toBe("min(var(--rail-dash-height, 620px), 70vh, 620px)")
  })
  it("height 150ms 过渡仅在 no-preference 媒体查询内，基础块无 transition", () => {
    expect(decl(".rail-dash-rail", "transition")).toBeUndefined()
    const mq = css.match(/@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{([\s\S]*?)\n\}/)
    expect(mq).not.toBeNull()
    expect(mq![1]).toContain("height 150ms ease")
    expect(mq![1]).toContain("transition: width 150ms")
  })
  it("横杠仍为 translateY(-50%) 居中，且定位来源为 dashTopStyle", () => {
    expect(decl(".rail-dash", "transform")).toBe("translateY(-50%)")
    expect(src).toContain("style={{ top: dashTopStyle(index(), props.turns.length) }}")
    expect(src).toContain('"--rail-dash-height"')
    expect(src).toContain("topPercent: dashTopPercent(index(), props.turns.length)")
  })
})

describe("DashRail 组件 DOM 输出（jsdom）", () => {
  it("7 轮写入 116px 高度变量，横杠数与定位正确", () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(() => DashRail({ turns: turns(7), onJump: () => {} }), container)
    const rail = container.querySelector(".rail-dash-rail") as HTMLElement
    expect(rail.style.getPropertyValue("--rail-dash-height")).toBe("116px")
    expect(rail.getAttribute("data-dash-count")).toBe("7")
    const dashes = Array.from(rail.querySelectorAll(".rail-dash")) as HTMLElement[]
    expect(dashes.length).toBe(7)
    // jsdom 的 CSS 解析器会化简 calc（如 calc(10px + (100% - 20px) * 0) → calc(0% + 10px)），
    // 因此 DOM 层只校验定位已写入且为合法 calc；精确字符串由上方 dashTopStyle 纯函数用例保证。
    for (const dash of dashes) {
      expect(dash.style.top).toMatch(/^calc\(/)
      expect(dash.style.top).not.toMatch(/NaN|Infinity/)
    }
    dispose()
  })

  it("轮次少时高度显著小于旧的固定 70vh（3 轮 → 52px）", () => {
    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(() => DashRail({ turns: turns(3), onJump: () => {} }), container)
    const rail = container.querySelector(".rail-dash-rail") as HTMLElement
    expect(rail.style.getPropertyValue("--rail-dash-height")).toBe("52px")
    expect(dashRailHeightPx(3)).toBeLessThan(620)
    dispose()
  })
})
