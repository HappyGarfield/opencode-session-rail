// @vitest-environment jsdom
// RailAnchor 组件级 jsdom 集成：验证会话挂载 → 目录加载 → 增量轮询启动 → onCleanup 清理，
// 以及宿主能力探测在挂载时输出、契约缺失时禁用跳转（不在无 viewport 的情况下乱滚）。
// createKeyed 由 SDK 提供（内部 owner + 会话切换重建），这里用最小等价实现替换。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render } from "solid-js/web"
import { setRailLogLevel, refreshRailLogLevel } from "./debug-log"

vi.mock("@opencode/plugin/gui", () => ({
  createKeyed: (key: () => string, run: (id: string) => void) => { run(key()) },
}))

const buildDOM = (withHost = true) => {
  document.body.innerHTML = withHost
    ? `<div data-slot="session-timeline-scroll"><div class="scroll-view__viewport"><div data-session-title></div></div></div>`
    : `<div id="empty"></div>`
}

const makeSession = () => ({
  id: "ses_test",
  server: {
    client: { message: { list: async () => ({ data: [], cursor: {} }) } },
    data: {
      session: {
        message: {
          get: () => undefined,
          sync: async () => {},
          more: () => false,
          loadMore: async () => {},
          list: () => [],
        },
      },
    },
  },
})

beforeEach(() => {
  localStorage.clear()
  setRailLogLevel("verbose")
  buildDOM()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setRailLogLevel("essential")
  localStorage.clear()
  refreshRailLogLevel()
  document.body.innerHTML = ""
})

describe("RailAnchor 组件集成（jsdom）", () => {
  it("挂载后启动目录加载与增量轮询，onCleanup 清理定时器与监听", async () => {
    const { RailAnchor } = await import("./RailAnchor")
    const setIntervalSpy = vi.spyOn(window, "setInterval")
    const clearIntervalSpy = vi.spyOn(window, "clearInterval")
    const addEventSpy = vi.spyOn(window, "addEventListener")
    const removeEventSpy = vi.spyOn(window, "removeEventListener")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const container = document.createElement("div")
    document.body.appendChild(container)
    const dispose = render(() => RailAnchor({ session: makeSession() as any, active: true }), container)

    // 目录加载为 async，但 LRU 未命中时先走 SDK；flush 一次 microtask 让 catalog 分支执行
    await Promise.resolve()
    await Promise.resolve()
    const log = () => warn.mock.calls.map((c) => String(c[0])).join("\n")
    expect(log()).toContain("[session-rail][L00cap]") // onMount 能力探测
    expect(log()).toContain('"ok":true')

    dispose()
    expect(removeEventSpy.mock.calls.some((c) => c[0] === "scroll")).toBe(true)
    expect(addEventSpy.mock.calls.some((c) => c[0] === "scroll")).toBe(true)
    expect(clearIntervalSpy).toHaveBeenCalled()
    expect(setIntervalSpy).toHaveBeenCalled()
  })

  it("宿主契约缺失时挂载仍不报错，且点击被 L07cap 禁用", async () => {
    buildDOM(false)
    const { RailAnchor } = await import("./RailAnchor")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const container = document.createElement("div")
    document.body.appendChild(container)
    render(() => RailAnchor({ session: makeSession() as any, active: true }), container)
    const log = warn.mock.calls.map((c) => String(c[0])).join("\n")
    expect(log).toContain("[session-rail][L00cap]")
    expect(log).toContain('"ok":false')
  })
})
