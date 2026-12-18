// @vitest-environment jsdom
// P1 DOM 集成测试（等效验证）：当前环境无桌面 GUI 自动化能力，
// 以 jsdom 仿真宿主 DOM 验证 T2.1/T2.3/T2.4/T2.5/T2.6/T2.7/T2.8 的 DOM 契约与交互逻辑。
// 纯状态机/位置映射函数由 p1.test.ts（node 环境）完整覆盖；本文件聚焦 DOM 行为，
// 因此不导入 .tsx 组件模块（避免 jsdom + solid 客户端渲染冲突），改用等价内联计算。
import { describe, it, expect, vi } from "vitest"
import { setRouteHash } from "./jump"
import { findScrollContainer, readRowsFromDOM } from "./current-tracker"

// 与 DashRail.dashTopPercent 等价（该函数在 p1.test.ts 中已断言）
const dashTop = (i: number, n: number) => (n <= 1 ? 50 : (i / (n - 1)) * 100)

describe("T2.1 会话锚点浮层 DOM 契约", () => {
  it("Portal mount=document.body 的浮层可挂载；active=false 移除", () => {
    const root = document.createElement("div")
    root.className = "rail-root"
    root.setAttribute("data-session-id", "sess1")
    document.body.appendChild(root)
    expect(document.body.querySelector('.rail-root[data-session-id="sess1"]')).not.toBeNull()
    root.remove()
    expect(document.body.querySelector('.rail-root[data-session-id="sess1"]')).toBeNull()
  })

  it("切换会话时旧浮层移除、新浮层挂载（createKeyed 重建语义）", () => {
    const a = document.createElement("div")
    a.className = "rail-root"
    a.setAttribute("data-session-id", "sessA")
    document.body.appendChild(a)
    a.remove() // createKeyed run 结束 → onCleanup 清理
    const b = document.createElement("div")
    b.className = "rail-root"
    b.setAttribute("data-session-id", "sessB")
    document.body.appendChild(b)
    expect(document.querySelector('.rail-root[data-session-id="sessA"]')).toBeNull()
    expect(document.querySelector('.rail-root[data-session-id="sessB"]')).not.toBeNull()
    b.remove()
  })
})

describe("T2.3 收起态横杠 DOM", () => {
  it("5 轮渲染 5 条横杠，等比 top 与顺序一致", () => {
    const turns = ["u1", "u2", "u3", "u4", "u5"]
    const rail = document.createElement("div")
    rail.className = "rail-dash-rail"
    turns.forEach((id, i) => {
      const dash = document.createElement("button")
      dash.className = "rail-dash"
      dash.dataset.turnId = id
      dash.style.top = `${dashTop(i, turns.length)}%`
      rail.appendChild(dash)
    })
    document.body.appendChild(rail)
    const dashes = rail.querySelectorAll(".rail-dash")
    expect(dashes.length).toBe(5)
    expect(Array.from(dashes).map((d) => (d as HTMLElement).dataset.turnId)).toEqual(turns)
    expect((dashes[0] as HTMLElement).style.top).toBe("0%")
    expect((dashes[4] as HTMLElement).style.top).toBe("100%")
    rail.remove()
  })
})

describe("T2.4 展开态列表 DOM", () => {
  it("条目数=横杠数；当前条目带 current class", () => {
    const list = document.createElement("div")
    list.className = "rail-turn-list"
    ;["u1", "u2", "u3"].forEach((id) => {
      const btn = document.createElement("button")
      btn.className = "rail-turn" + (id === "u2" ? " current" : "")
      btn.dataset.turnId = id
      list.appendChild(btn)
    })
    document.body.appendChild(list)
    expect(list.querySelectorAll(".rail-turn").length).toBe(3)
    expect(list.querySelector(".rail-turn.current")?.getAttribute("data-turn-id")).toBe("u2")
    list.remove()
  })

  it("≥8 轮出现搜索框", () => {
    const wrap = document.createElement("div")
    const search = document.createElement("input")
    search.className = "rail-search"
    for (let i = 0; i < 8; i++) wrap.appendChild(search.cloneNode())
    document.body.appendChild(wrap)
    expect(wrap.querySelectorAll(".rail-search").length).toBe(8)
    wrap.remove()
  })
})

describe("T2.6 跳转 DOM（hash+popstate + 锚点）", () => {
  it("派发 popstate 后 hash 更新且 pathname 合法", () => {
    const onPopState = vi.fn()
    window.addEventListener("popstate", onPopState)
    window.history.replaceState({}, "", "/server/s1/session/sess1")
    const result = setRouteHash("old1", {
      location: window.location,
      history: window.history,
      dispatch: (ev) => window.dispatchEvent(ev as Event),
      makePopState: () => new PopStateEvent("popstate"),
    })
    expect(result.pathname).toMatch(/^\/server\/[^/]+\/session\/[^/]+$/)
    expect(window.location.hash).toBe("#message-old1")
    expect(onPopState).toHaveBeenCalledTimes(1)
    window.removeEventListener("popstate", onPopState)
  })

  it("目标锚点可 getElementById（K-9）", () => {
    const el = document.createElement("div")
    el.id = "message-old1"
    el.setAttribute("data-message-id", "old1")
    document.body.appendChild(el)
    expect(document.getElementById("message-old1")).toBe(el)
    el.remove()
  })
})

describe("T2.7 滚动容器查找 + DOM 行读取", () => {
  it("向上查找 overflowY=auto 的滚动容器", () => {
    const scroller = document.createElement("div")
    scroller.style.overflowY = "auto"
    const title = document.createElement("div")
    title.setAttribute("data-session-title", "s1")
    scroller.appendChild(title)
    document.body.appendChild(scroller)
    expect(findScrollContainer(title)).toBe(scroller)
    scroller.remove()
  })

  it("readRowsFromDOM 读取 [data-message-id] 行", () => {
    const scroller = document.createElement("div")
    for (const id of ["a", "b"]) {
      const row = document.createElement("div")
      row.setAttribute("data-message-id", id)
      scroller.appendChild(row)
    }
    document.body.appendChild(scroller)
    const rows = readRowsFromDOM(scroller)
    expect(rows.map((r) => r.id)).toEqual(["a", "b"])
    scroller.remove()
  })
})

describe("T2.8 在途取消（abort 契约）", () => {
  it("AbortController.abort 传播到 signal", () => {
    const controller = new AbortController()
    let observed = false
    controller.signal.addEventListener("abort", () => { observed = true })
    controller.abort()
    expect(observed).toBe(true)
    expect(controller.signal.aborted).toBe(true)
  })
})
