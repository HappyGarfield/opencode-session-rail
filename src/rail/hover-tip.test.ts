// @vitest-environment jsdom
// 210 悬停详情交互验证：直接渲染 TurnList，验证 1 秒显示 / 不足 1 秒移开不显示 /
// 弹窗左上角=列表横坐标+鼠标纵坐标 / excerpt 优先 + 缺字段回退 preview / 切换与卸载清除定时器。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render } from "solid-js/web"
import type { Turn } from "./turn-catalog"

const turns: Turn[] = [
  { id: "u1", created: 1, preview: "短摘要", excerpt: "这是 u1 的前 150 字详情" },
  { id: "u2", created: 2, preview: "旧缓存无 excerpt" }, // 兼容回退
]

const fire = (el: Element, type: string, clientY = 0) =>
  el.dispatchEvent(new MouseEvent(type, { bubbles: false, clientY }))

describe("210 悬停条目满 1 秒弹出详情", () => {
  let container: HTMLDivElement
  let dispose: () => void

  beforeEach(async () => {
    vi.useFakeTimers()
    const { TurnList } = await import("./TurnList")
    container = document.createElement("div")
    document.body.appendChild(container)
    dispose = render(
      () => TurnList({ turns, currentID: "u1", query: "", onQuery: () => {}, onJump: () => {} }),
      container,
    )
    // jsdom 默认 rect 全 0：render 后 mock 真实列表元素与其父容器（overlay）的 rect。
    // 期望 x = listRect.left - overlayRect.left = 50 - 10 = 40；y = clientY - overlayRect.top。
    const listEl = container.querySelector(".rail-turn-list") as HTMLElement
    Object.defineProperty(listEl, "getBoundingClientRect", {
      value: () => ({ left: 50, top: 0 }), configurable: true,
    })
    Object.defineProperty(container, "getBoundingClientRect", {
      value: () => ({ left: 10, top: 100 }), configurable: true,
    })
  })
  afterEach(() => {
    dispose()
    container.remove()
    vi.useRealTimers()
  })

  it("满 1 秒显示 excerpt；不足 1 秒移开不显示", () => {
    const item1 = container.querySelector('[data-turn-id="u1"]')!
    expect(container.querySelector(".rail-tip")).toBeNull()

    fire(item1, "mouseenter", 350)
    vi.advanceTimersByTime(999)
    expect(container.querySelector(".rail-tip")).toBeNull() // 不足 1 秒不弹出
    vi.advanceTimersByTime(1)
    expect(container.querySelector(".rail-tip-text")!.textContent).toBe("这是 u1 的前 150 字详情")

    fire(item1, "mouseleave")
    expect(container.querySelector(".rail-tip")).toBeNull() // 移开即消失
  })

  it("弹窗左上角 = 列表横坐标(x=40) + 鼠标纵坐标(y=clientY-100)", () => {
    const item1 = container.querySelector('[data-turn-id="u1"]')!
    fire(item1, "mouseenter", 350) // y = 350 - 100 = 250
    vi.advanceTimersByTime(1000)
    const tip = container.querySelector(".rail-tip") as HTMLElement
    expect(tip.style.left).toBe("40px")
    expect(tip.style.top).toBe("250px")
  })

  it("切换条目：旧 timer 被清除，只显示停留满 1 秒的那条", () => {
    const item1 = container.querySelector('[data-turn-id="u1"]')!
    const item2 = container.querySelector('[data-turn-id="u2"]')!
    fire(item1, "mouseenter", 100)
    vi.advanceTimersByTime(700)
    fire(item1, "mouseleave")
    fire(item2, "mouseenter", 200)
    vi.advanceTimersByTime(999)
    expect(container.querySelector(".rail-tip")).toBeNull() // u1 的旧 timer 未触发
    vi.advanceTimersByTime(1)
    expect(container.querySelector(".rail-tip-text")!.textContent).toBe("旧缓存无 excerpt") // 回退 preview
  })

  it("点击条目清除弹出层；卸载时清理定时器不残留", () => {
    const item1 = container.querySelector('[data-turn-id="u1"]')!
    fire(item1, "mouseenter", 150)
    vi.advanceTimersByTime(1000)
    expect(container.querySelector(".rail-tip")).not.toBeNull()
    item1.dispatchEvent(new MouseEvent("click", { bubbles: true })) // Solid click 走事件委托，需冒泡
    expect(container.querySelector(".rail-tip")).toBeNull()

    fire(item1, "mouseenter", 150)
    dispose() // 卸载
    vi.advanceTimersByTime(3000)
    expect(container.innerHTML).toBe("")
  })
})
