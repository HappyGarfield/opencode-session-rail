// P2 视觉规格对齐测试（等效验证）：环境无桌面 GUI 自动化能力，
// 以「CSS 规则静态解析 + DOM 契约仿真」严格核验效果图《样式-1/2》与 030 §1.5/§3.5/§4.7 的视觉规格。
// 对应用 GATE-3：A3.1（当前 14px/横杠加长）、A3.2（悬停 13px）、A3.3（面板 260px/150ms/对齐）、
// A3.4（主题变量纯净）、A3.5（效果图还原：字号层级/右对齐/横杠列/当前项位置）。
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const cssPath = fileURLToPath(new URL("./styles.css", import.meta.url))
const css = readFileSync(cssPath, "utf8")

/** 提取某选择器的声明块（含嵌套子选择器的规则单独匹配） */
function block(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "m")
  const m = css.match(re)
  return m ? m[1] : ""
}

const decl = (b: string, prop: string): string | undefined => {
  const m = b.match(new RegExp(`${prop}\\s*:\\s*([^;]+);`))
  return m ? m[1].trim() : undefined
}

describe("A3.1 / T3.2 当前条目与当前横杠（FR-4）", () => {
  it("当前条目 14px + 加粗 + 强调色", () => {
    const b = block(".rail-turn.current")
    expect(decl(b, "font-size")).toBe("14px")
    expect(decl(b, "font-weight")).toBe("var(--font-weight-medium)")
    expect(decl(b, "color")).toBe("var(--v2-icon-icon-accent)")
  })
  it("收起态当前横杠 22px×3px + 强调色", () => {
    const b = block(".rail-dash.current")
    expect(decl(b, "width")).toBe("22px")
    expect(decl(b, "height")).toBe("3px")
    expect(decl(b, "background")).toBe("var(--v2-icon-icon-accent)")
  })
  it("展开态当前条目横杠同步 22px×3px", () => {
    const b = block(".rail-turn.current .rail-turn-dash")
    expect(decl(b, "width")).toBe("22px")
    expect(decl(b, "height")).toBe("3px")
  })
  it("当前项优先级高于悬停（current:hover 仍 14px）", () => {
    expect(decl(block(".rail-turn.current:hover"), "font-size")).toBe("14px")
  })
})

describe("A3.2 / T3.3 悬停条目（FR-5）", () => {
  it("悬停条目 13px（大一号）+ 加粗", () => {
    const b = block(".rail-turn:hover")
    expect(decl(b, "font-size")).toBe("13px")
    expect(decl(b, "font-weight")).toBe("var(--font-weight-medium)")
  })
  it("悬停条目右端横杠加长加黑（效果图2第2条独有特征）", () => {
    const b = block(".rail-turn:hover .rail-turn-dash")
    expect(decl(b, "width")).toBe("22px")
    expect(decl(b, "height")).toBe("3px")
    expect(decl(b, "background")).toBe("var(--v2-icon-icon-accent)")
  })
})

describe("A3.3 / T3.4 展开面板规格与动画", () => {
  it("基准条目 12px 常规；展开面板 260px", () => {
    expect(decl(block(".rail-turn"), "font-size")).toBe("12px")
    expect(decl(block('.rail-overlay[data-expanded="true"] .rail-turn-list'), "width")).toBe("260px")
  })
  it("面板默认 width:0/opacity:0；DOM 常驻（由 data-expanded 驱动过渡）", () => {
    const b = block(".rail-turn-list")
    expect(decl(b, "width")).toBe("0")
    expect(decl(b, "opacity")).toBe("0")
    expect(css).toContain('.rail-overlay[data-expanded="true"] .rail-turn-list')
  })
  it("150ms width+opacity 过渡仅在 no-preference 媒体查询内", () => {
    const mq = css.match(/@media\s*\(prefers-reduced-motion:\s*no-preference\)\s*\{([\s\S]*?)\n\}/)
    expect(mq).not.toBeNull()
    expect(mq![1]).toContain("transition: width 150ms")
    expect(mq![1]).toContain("opacity 150ms")
  })
  it("reduced-motion 下无动画（过渡声明不出现在媒体查询外的基础规则）", () => {
    // 基础 .rail-turn-list / .rail-dash-rail 块不含 transition
    expect(decl(block(".rail-turn-list"), "transition")).toBeUndefined()
    expect(decl(block(".rail-dash-rail"), "transition")).toBeUndefined()
  })
  it("横杠列与收起态对齐：展开时收起轨宽度归零 + flex row 自右向左展开", () => {
    expect(decl(block(".rail-overlay"), "flex-direction")).toBe("row")
    expect(decl(block('.rail-overlay[data-expanded="true"] .rail-dash-rail'), "width")).toBe("0")
  })
  it("DOM 常驻：RailOverlay 无条件渲染 TurnList+DashRail（源码契约，非条件卸载）", () => {
    const src = readFileSync(fileURLToPath(new URL("./RailOverlay.tsx", import.meta.url)), "utf8")
    // 旧 P1 结构为三元条件渲染（? <TurnList/> : <DashRail/>），P2 必须移除
    expect(src).not.toMatch(/\?\s*\(\s*<TurnList/)
    expect(src).toContain("<TurnList")
    expect(src).toContain("<DashRail")
    expect(src).toContain('data-expanded={expanded()}')
    expect(src).toContain('aria-expanded={expanded()}')
  })
  it("隐藏列表设 inert：收起态 TurnList / 展开态 DashRail 不成为键盘陷阱", () => {
    const overlay = readFileSync(fileURLToPath(new URL("./RailOverlay.tsx", import.meta.url)), "utf8")
    expect(overlay).toContain("collapsed={!expanded()}")
    expect(overlay).toContain("collapsed={expanded()}")
    const list = readFileSync(fileURLToPath(new URL("./TurnList.tsx", import.meta.url)), "utf8")
    const dash = readFileSync(fileURLToPath(new URL("./DashRail.tsx", import.meta.url)), "utf8")
    expect(list).toContain("inert={props.collapsed ?? false}")
    expect(dash).toContain("inert={props.collapsed ?? false}")
  })
})

describe("A3.4 / T3.5 主题变量纯净（NFR-3）", () => {
  it("无禁用变量 --accent / --theme-*（注意排除注释，仅查声明使用）", () => {
    const decls = css.split("\n").filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("/*"))
    const body = decls.join("\n")
    expect(body).not.toMatch(/--accent\b/)
    expect(body).not.toMatch(/--theme-/)
  })
  it("颜色全部取宿主真实变量（--v2-* / --text-weak）", () => {
    expect(css).toContain("var(--v2-background-bg-layer-01)")
    expect(css).toContain("var(--text-weak)")
    expect(css).toContain("var(--v2-icon-icon-accent)")
    expect(css).toContain("var(--font-weight-medium)")
  })
  it("强调着色采用 color-mix 惯例（030 §3.5）", () => {
    expect(css).toContain("color-mix(in srgb, var(--v2-icon-icon-accent) 28%, transparent)")
  })
})

describe("A3.5 效果图还原度", () => {
  it("文字右对齐（效果图2：短摘要靠右紧贴横杠）", () => {
    expect(decl(block(".rail-turn"), "text-align")).toBe("right")
    expect(decl(block(".rail-turn-label"), "text-align")).toBe("right")
  })
  it("三级字号层级完整且递增 12<13<14", () => {
    const base = parseInt(decl(block(".rail-turn"), "font-size")!, 10)
    const hover = parseInt(decl(block(".rail-turn:hover"), "font-size")!, 10)
    const current = parseInt(decl(block(".rail-turn.current"), "font-size")!, 10)
    expect(base).toBe(12)
    expect(hover).toBe(13)
    expect(current).toBe(14)
    expect(base).toBeLessThan(hover)
    expect(hover).toBeLessThan(current)
  })
  it("收起态普通横杠 12px×2px 浅灰、右对齐（效果图1）", () => {
    const b = block(".rail-dash")
    expect(decl(b, "width")).toBe("12px")
    expect(decl(b, "height")).toBe("2px")
    expect(decl(b, "right")).toBe("2px")
    expect(decl(b, "background")).toBe("var(--text-weak)")
  })
  it("每条展开条目右端带横杠（效果图2：摘要 + 横杠列）", () => {
    const b = block(".rail-turn-dash")
    expect(decl(b, "width")).toBe("12px")
    expect(decl(b, "height")).toBe("2px")
  })
})
