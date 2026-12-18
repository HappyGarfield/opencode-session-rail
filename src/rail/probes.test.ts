// P0 探针单元测试：覆盖 T1.4 目录分页、T1.5 逐页预热、T1.6 hash+popstate、T1.7 锚点/当前轮次。
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { previewOf, excerptOf, listAllUserTurns, toTurn, insertFreshTurns, type Turn, type MessageListClient } from "./turn-catalog"
import { revealInHostCache, type MessageStore } from "./host-cache"
import { setRouteHash, anchorID, observeMountedByID, flashBubble, revealByScroll, scanDirection, computeAlignedTop } from "./jump"
import { computeCurrentFromRows } from "./current-tracker"

describe("T1.4 目录分页", () => {
  it("previewOf 折叠空白并截断到 24 字符", () => {
    expect(previewOf({ text: "  hello   world\nagain " })).toBe("hello world again")
    expect(previewOf({ text: "x".repeat(50) })).toBe("x".repeat(24))
    expect(previewOf({ parts: [{ type: "text", text: "A B" }, { type: "tool" }] })).toBe("A B")
  })

  it("excerptOf 折叠空白并截断到 150 字符（210 悬停详情）", () => {
    expect(excerptOf({ text: "  hello   world\nagain " })).toBe("hello world again")
    expect(excerptOf({ text: "x".repeat(200) })).toBe("x".repeat(150))
    expect(excerptOf({ parts: [{ type: "text", text: "A B" }, { type: "tool" }] })).toBe("A B")
  })

  it("toTurn 兼容 info 包装结构：id 在 info、正文在 parts", () => {
    const packed = toTurn({
      info: { id: "msg_wrapped", role: "user", time: { created: 123 } },
      parts: [{ type: "text", text: "  wrapped   text  " }],
    } as any)
    expect(packed).toEqual({ id: "msg_wrapped", created: 123, preview: "wrapped text", excerpt: "wrapped text" })
  })

  it("toTurn 兼容扁平结构并拒绝非 user / 无 id", () => {
    expect(toTurn({ id: "msg_flat", type: "user", text: "flat", time: { created: 7 } })).toEqual({
      id: "msg_flat", created: 7, preview: "flat", excerpt: "flat",
    })
    expect(toTurn({ id: "a1", type: "assistant", text: "skip" })).toBeUndefined()
    expect(toTurn({ type: "user", text: "no id" })).toBeUndefined()
  })

  it("多页 cursor 拼接、去重、仅 user、记录逐页日志", async () => {
    const pages = [
      { data: [{ id: "u1", type: "user", time: { created: 1 }, text: "first" }, { id: "a1", type: "assistant", text: "skip" }], cursor: { next: "c1" } },
      { data: [{ id: "u2", type: "user", time: { created: 2 }, text: "second" }, { id: "u1", type: "user", text: "dup" }], cursor: { next: undefined } },
    ]
    let i = 0
    const client: MessageListClient = {
      message: { list: async () => pages[i++] as any },
    }
    const result = await listAllUserTurns(client, "s1", new AbortController().signal)
    expect(result.pages.length).toBe(2)
    expect(result.rows.map((r) => r.id)).toEqual(["u1", "u2"])
    expect(result.rows.every((r) => r.preview.length <= 24)).toBe(true)
    expect(result.pages[0].count).toBe(1)
    expect(result.pages[0].cursor).toBe("c1")
  })

  it("AbortSignal.timeout 组合信号可中止", async () => {
    const controller = new AbortController()
    controller.abort()
    const client: MessageListClient = {
      message: { list: async (_in, opts) => { if (opts.signal.aborted) throw new Error("aborted"); return {} as any } },
    }
    await expect(listAllUserTurns(client, "s1", controller.signal)).rejects.toThrow("aborted")
  })
})

describe("T1.5 逐页预热", () => {
  function makeStore(total: number, target: string): MessageStore {
    const loaded = new Set<string>()
    let pages = 0
    return {
      get: (_sid, mid) => (loaded.has(mid) ? {} : undefined),
      sync: async () => {},
      more: () => pages < total,
      loadMore: async () => {
        pages++
        // 每页推进加载一条（模拟目标在第 target 页）
        for (let k = 0; k < 1; k++) loaded.add(`m${pages}`)
        loaded.add(target)
      },
    }
  }

  it("已在缓存则直接命中，0 次 loadMore", async () => {
    const store: MessageStore = { get: () => ({}), sync: async () => {}, more: () => true, loadMore: async () => {} }
    const r = await revealInHostCache(store, "s", "m1", new AbortController().signal)
    expect(r.found).toBe(true)
    expect(r.loadMoreCalls).toBe(0)
  })

  it("未命中则逐页推进到目标即止", async () => {
    const store = makeStore(5, "m3")
    const r = await revealInHostCache(store, "s", "m3", new AbortController().signal)
    expect(r.found).toBe(true)
    expect(r.loadMoreCalls).toBe(1)
  })

  it("无更多页且未命中则报 Message unavailable", async () => {
    const store: MessageStore = { get: () => undefined, sync: async () => {}, more: () => false, loadMore: async () => {} }
    const r = await revealInHostCache(store, "s", "missing", new AbortController().signal)
    expect(r.found).toBe(false)
    expect(r.error).toBe("Message unavailable")
  })
})

describe("T1.6 hash+popstate 跳转", () => {
  it("只改 hash，保留合法 pathname+search，派发一次 popstate", () => {
    const location = { pathname: "/server/s1/session/s2", search: "?tab=timeline", hash: "" }
    let pushedUrl = ""
    let dispatched = 0
    class FakePopState { constructor(public type: string) {} }
    const result = setRouteHash("m1", {
      location,
      history: { state: {}, pushState: (_s, _u, url) => { pushedUrl = url } },
      dispatch: () => { dispatched++ },
      makePopState: () => new FakePopState("popstate"),
    })
    expect(pushedUrl).toBe("/server/s1/session/s2?tab=timeline#message-m1")
    expect(result.pathname).toBe("/server/s1/session/s2")
    expect(result.search).toBe("?tab=timeline")
    expect(result.hash).toBe("#message-m1")
    expect(dispatched).toBe(1)
  })

  it("anchorID 规则为 message-<id>", () => {
    expect(anchorID("abc")).toBe("message-abc")
  })

  it("MutationObserver 观察挂载成功（首次即命中）", async () => {
    const r = await observeMountedByID("m9", 1000, {
      document: { getElementById: () => ({}) },
      makeObserver: () => ({ observe() {}, disconnect() {} }),
      setTimeout: () => 0,
      clearTimeout: () => {},
    })
    expect(r.found).toBe(true)
    expect(r.timedOut).toBe(false)
  })

  it("MutationObserver 回调后挂载成功", async () => {
    let present = false
    let observerCb: () => void = () => {}
    const promise = observeMountedByID("m9", 1000, {
      document: { getElementById: () => (present ? {} : null) },
      makeObserver: (cb) => { observerCb = cb; return { observe() {}, disconnect() {} } },
      setTimeout: () => 0,
      clearTimeout: () => {},
    })
    // 在下一 tick 模拟目标被挂载并触发观察回调
    await Promise.resolve()
    present = true
    observerCb()
    const r = await promise
    expect(r.found).toBe(true)
    expect(r.timedOut).toBe(false)
  })

  it("超时返回 timedOut", async () => {
    const promise = observeMountedByID("m9", 50, {
      document: { getElementById: () => null },
      makeObserver: () => ({ observe() {}, disconnect() {} }),
      setTimeout: (fn) => { queueMicrotask(fn as () => void); return 0 },
      clearTimeout: () => {},
    })
    const r = await promise
    expect(r.found).toBe(false)
    expect(r.timedOut).toBe(true)
  })
})

describe("revealByScroll 主动滚动定位", () => {
  it("目标已挂载时零步命中", async () => {
    const r = await revealByScroll("msg_x", {
      document: { getElementById: () => ({}) },
      getScroller: () => ({ scrollTop: 0, scrollHeight: 1000, clientHeight: 500 }),
      nextFrame: async () => {},
    })
    expect(r).toEqual({ found: true, steps: 0 })
  })

  it("向上滚动若干步后命中", async () => {
    const scroller = { scrollTop: 3000, scrollHeight: 4000, clientHeight: 500 }
    const r = await revealByScroll("msg_hist", {
      document: { getElementById: (id) => (id === "message-msg_hist" && scroller.scrollTop <= 2000 ? {} : undefined) },
      getScroller: () => scroller,
      nextFrame: async () => {},
    })
    expect(r.found).toBe(true)
    expect(r.steps).toBeGreaterThan(0)
  })

  it("无 scroller 时不命中", async () => {
    const r = await revealByScroll("msg_x", {
      document: { getElementById: () => undefined },
      getScroller: () => undefined,
      nextFrame: async () => {},
    })
    expect(r.found).toBe(false)
  })
})

describe("T1.7 锚点/当前轮次", () => {
  it("闪烁：加 rail-flash 后 1s 移除", () => {
    let cls = ""
    let removeFn: () => void = () => {}
    const el = { classList: { add: (c: string) => { cls = c }, remove: () => { cls = "" } } }
    flashBubble(el as any, { setTimeout: (fn) => { removeFn = fn as () => void; return 0 } })
    expect(cls).toBe("rail-flash")
    removeFn()
    expect(cls).toBe("")
  })

  it("computeCurrent：视口顶部+100 处最靠上的行", () => {
    const rows = [
      { id: "a", rect: { top: 10 } },
      { id: "b", rect: { top: 80 } },
      { id: "c", rect: { top: 150 } },
      { id: "d", rect: { top: 220 } },
    ]
    expect(computeCurrentFromRows(rows as any, { top: 20 })).toBe("b")
  })
})

// 方向性跳转修复回归：目录顺序推断方向、按方向优先扫描、命中后对齐、每步多帧收敛
describe("revealByScroll 方向性与对齐", () => {
  const turns = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]

  it("scanDirection：目标更靠前=up、更靠后=down，缺失/相同返回 undefined", () => {
    expect(scanDirection(turns, "c", "a")).toBe("up")
    expect(scanDirection(turns, "b", "d")).toBe("down")
    expect(scanDirection(turns, undefined, "a")).toBeUndefined()
    expect(scanDirection(turns, "zzz", "a")).toBeUndefined()
    expect(scanDirection(turns, "b", "zzz")).toBeUndefined()
    expect(scanDirection(turns, "b", "b")).toBeUndefined()
  })

  it("direction=down 时只朝下扫，不再先向上滚到顶", async () => {
    const raw = { scrollTop: 1000, scrollHeight: 4000, clientHeight: 500 }
    const tops: number[] = []
    const scroller = new Proxy(raw, {
      set(target, key, value) {
        if (key === "scrollTop") tops.push(Number(value))
        ;(target as Record<string, unknown>)[String(key)] = value
        return true
      },
    })
    const r = await revealByScroll("msg_down", {
      document: {
        getElementById: (id) =>
          id === "message-msg_down" && raw.scrollTop >= 1500 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "down",
    })
    expect(r.found).toBe(true)
    expect(r.steps).toBeGreaterThan(0)
    // 所有滚动位置都不低于起点：证明没有发生第一轮无条件向上的空跑
    expect(tops.every((t) => t >= 1000)).toBe(true)
    expect(tops).toContain(1500)
  })

  it("主方向优先：up 命中时不做反向轮，不出现大于起点的写入", async () => {
    const raw = { scrollTop: 1000, scrollHeight: 4000, clientHeight: 500 }
    const tops: number[] = []
    const scroller = new Proxy(raw, {
      set(target, key, value) {
        if (key === "scrollTop") tops.push(Number(value))
        ;(target as Record<string, unknown>)[String(key)] = value
        return true
      },
    })
    const r = await revealByScroll("msg_up", {
      document: {
        getElementById: (id) => id === "message-msg_up" && raw.scrollTop <= 500 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
    })
    expect(r.found).toBe(true)
    expect(tops.every((t) => t <= 1000)).toBe(true)
    expect(tops).toContain(500)
  })

  it("估值偏大导致主方向越过目标时，反向兜底一轮命中", async () => {
    const scroller = { scrollTop: 1000, scrollHeight: 4000, clientHeight: 500 }
    const r = await revealByScroll("msg_far_down", {
      document: {
        getElementById: (id) =>
          id === "message-msg_far_down" && scroller.scrollTop >= 1500 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
      maxSteps: 5,
    })
    expect(r.found).toBe(true)
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(1500)
  })

  it("主方向与反向兜底都未命中，仍复位到 startTop 不留在边界", async () => {
    const scroller = { scrollTop: 1000, scrollHeight: 4000, clientHeight: 500 }
    const r = await revealByScroll("never", {
      document: { getElementById: () => undefined },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
      maxSteps: 3,
    })
    expect(r.found).toBe(false)
    expect(scroller.scrollTop).toBe(1000)
  })

  it("direction 未确定时保留 up→down 两轮兜底", async () => {
    const scroller = { scrollTop: 1000, scrollHeight: 4000, clientHeight: 500 }
    const r = await revealByScroll("msg_far_down", {
      document: {
        getElementById: (id) =>
          id === "message-msg_far_down" && scroller.scrollTop >= 1500 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => {},
    })
    expect(r.found).toBe(true)
    expect(r.steps).toBeGreaterThan(4)
  })

  it("estimatedTop 一步直达远距离目标", async () => {
    const raw = { scrollTop: 45820, scrollHeight: 55021, clientHeight: 728 }
    const tops: number[] = []
    const scroller = new Proxy(raw, {
      set(target, key, value) {
        if (key === "scrollTop") tops.push(Number(value))
        ;(target as Record<string, unknown>)[String(key)] = value
        return true
      },
    })
    const r = await revealByScroll("msg_far", {
      document: {
        getElementById: (id) =>
          id === "message-msg_far" && Math.abs(raw.scrollTop - 10000) <= 400 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
      estimatedTop: 10000,
      align: () => ({ alignedTop: 10000 }),
    })
    expect(r.found).toBe(true)
    // 第一次滚动就是直达估值，而不是从上万 px 的起点逐屏走
    expect(tops[0]).toBe(10000)
  })

  it("estimatedTop 有偏差时以估值为基准单方向细扫命中", async () => {
    const scroller = { scrollTop: 45820, scrollHeight: 55021, clientHeight: 728 }
    const r = await revealByScroll("msg_far", {
      document: {
        getElementById: (id) =>
          id === "message-msg_far" && scroller.scrollTop <= 9000 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
      estimatedTop: 10000,
    })
    expect(r.found).toBe(true)
    expect(r.steps).toBeLessThan(10)
  })

  it("未命中时复位 scrollTop 到 startTop，不留在扫描终点", async () => {
    const scroller = { scrollTop: 45820, scrollHeight: 55021, clientHeight: 728 }
    const startTop = scroller.scrollTop
    const r = await revealByScroll("never", {
      document: { getElementById: () => undefined },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
      estimatedTop: 10000,
      maxSteps: 5,
    })
    expect(r.found).toBe(false)
    expect(scroller.scrollTop).toBe(startTop)
  })

  it("命中后调用 align 并多等一帧，返回结构仍为 {found,steps}", async () => {
    const scroller = { scrollTop: 3000, scrollHeight: 4000, clientHeight: 500 }
    let alignCalls = 0
    let frames = 0
    const r = await revealByScroll("msg_hist", {
      document: {
        getElementById: (id) =>
          id === "message-msg_hist" && scroller.scrollTop <= 2000 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => { frames += 1 },
      direction: "up",
      align: () => { alignCalls += 1; return { alignedTop: 1800 } },
    })
    expect(r.found).toBe(true)
    expect(r).toEqual({ found: true, steps: r.steps })
    expect(alignCalls).toBe(1)
    // 复位 2 帧 + 每步 2 帧 + 对齐后 1 帧
    expect(frames).toBeGreaterThanOrEqual(2 * (r.steps + 1))
  })

  it("framesPerStep 可配置，每步与复位都按该帧数等待", async () => {
    const scroller = { scrollTop: 1000, scrollHeight: 4000, clientHeight: 500 }
    let frames = 0
    const r = await revealByScroll("msg_down", {
      document: {
        getElementById: (id) =>
          id === "message-msg_down" && scroller.scrollTop >= 1500 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => { frames += 1 },
      direction: "down",
      framesPerStep: 3,
    })
    expect(r.found).toBe(true)
    // 复位 3 帧 + 每步 3 帧 + 对齐后 1 帧
    expect(frames).toBeGreaterThanOrEqual(3 * (r.steps + 1))
  })

  // following 解除 / 回弹中止 / 失败停留在估值位置
  it("detachFollow 在任何滚动写入之前调用，且只调用一次", async () => {
    const raw = { scrollTop: 11374, scrollHeight: 12102, clientHeight: 728 }
    const events: string[] = []
    let frames = 0
    const scroller = new Proxy(raw, {
      set(target, key, value) {
        if (key === "scrollTop") events.push("scroll:" + Number(value))
        ;(target as Record<string, unknown>)[String(key)] = value
        return true
      },
    })
    const r = await revealByScroll("msg_far", {
      document: { getElementById: () => undefined },
      getScroller: () => scroller,
      nextFrame: async () => { frames += 1 },
      direction: "up",
      estimatedTop: 9187,
      maxSteps: 3,
      detachFollow: () => { events.push("detach"); return true },
    })
    expect(r.found).toBe(false)
    expect(events[0]).toBe("detach")
    expect(events.filter((e) => e === "detach")).toHaveLength(1)
    // detach 之后先等帧让 rangeExtractor 恢复全量投影，再进行任何滚动
    expect(frames).toBeGreaterThanOrEqual(2)
  })

  it("连续回弹到末尾时提前中止，不空跑满 maxSteps", async () => {
    const raw = { scrollTop: 11374, scrollHeight: 12102, clientHeight: 728 }
    const scroller = new Proxy(raw, {
      set(target, key, value) {
        if (key === "scrollTop") {
          const v = Number(value)
          const max = target.scrollHeight - target.clientHeight
          // 模拟宿主 following：离开末尾约 3 步即被 virtualizer.scrollToEnd() 拉回末尾
          target.scrollTop = v < max - 364 * 3 ? max : v
          return true
        }
        ;(target as Record<string, unknown>)[String(key)] = value
        return true
      },
    })
    const r = await revealByScroll("never", {
      document: { getElementById: () => undefined },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
      estimatedTop: 2448,
      maxSteps: 120,
    })
    expect(r.found).toBe(false)
    expect(r.steps).toBeLessThan(10)
  })

  it("可选项 restoreTop：失败时停在估值位置而非末尾 startTop", async () => {
    const scroller = { scrollTop: 11374, scrollHeight: 12102, clientHeight: 728 }
    const r = await revealByScroll("never", {
      document: { getElementById: () => undefined },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
      estimatedTop: 9187,
      restoreTop: 9187,
      maxSteps: 3,
    })
    expect(r.found).toBe(false)
    expect(scroller.scrollTop).toBe(9187)
  })

  it("源码契约：反向兜底与失败跳过 hash 链路", () => {
    const jump = readFileSync(fileURLToPath(new URL("./jump.ts", import.meta.url)), "utf8")
    const anchor = readFileSync(fileURLToPath(new URL("./RailAnchor.tsx", import.meta.url)), "utf8")
    expect(jump).toContain("reversePass")
    expect(jump).toContain('railLog("L14rev"')
    expect(jump).toContain("const runPass = async")
    // 失败跳过 hash 的分支必须位于 setRouteHash 调用之前
    expect(anchor).toContain("if (!revealed.found)")
    expect(anchor).toContain('railLog("L15skip"')
    expect(anchor.indexOf('railLog("L15skip"')).toBeLessThan(anchor.indexOf("setRouteHash(messageID,"))
  })
})

describe("computeAlignedTop 顶部安全区补偿（落点露出输入开头）", () => {
  // 宿主 baseline: cursor.ts:124 top = el.top - vp.top + vp.scrollTop - sticky.offsetHeight
  const base = { elementTop: 820, viewportTop: 100, scrollTop: 44912, stickyOffsetHeight: 48 }
  it("leadGap=0 / padding=0 时与宿主公式完全一致", () => {
    const r = computeAlignedTop({ ...base, scrollPaddingBlockStart: 0 })
    expect(r.inset).toBe(48)
    expect(r.alignedTop).toBe(820 - 100 + 44912 - 48)
    expect(r.rawTop).toBe(r.alignedTop)
  })
  it("真实 CSS 场景：max(48,64)+16=80，alignedTop 比宿主基线小 32px", () => {
    const host = computeAlignedTop({ ...base, scrollPaddingBlockStart: 0 }).alignedTop
    const r = computeAlignedTop({ ...base, scrollPaddingBlockStart: 64, leadGap: 16 })
    expect(r.inset).toBe(80)
    expect(r.alignedTop).toBe(host - 32)
  })
  it("sticky 高于 padding 时取 sticky，leadGap 仍生效", () => {
    const r = computeAlignedTop({
      ...base, stickyOffsetHeight: 120, scrollPaddingBlockStart: 64, leadGap: 16,
    })
    expect(r.inset).toBe(136)
    expect(r.alignedTop).toBe(820 - 100 + 44912 - 136)
  })
  it("rawTop 为负时 clamp 到 0（不出现负 scrollTop）", () => {
    const r = computeAlignedTop({
      ...base, elementTop: 100, viewportTop: 100, scrollTop: 0,
      scrollPaddingBlockStart: 64, leadGap: 16,
    })
    expect(r.rawTop).toBe(-80)
    expect(r.alignedTop).toBe(0)
  })
  it("非数值 / 负数 / Infinity 输入按 0 兜底，不产生 NaN", () => {
    const r = computeAlignedTop({
      ...base,
      stickyOffsetHeight: Number.NaN,
      scrollPaddingBlockStart: Number.POSITIVE_INFINITY,
      leadGap: -8,
      elementTop: Number.NaN,
    })
    expect(r.inset).toBe(0)
    expect(Number.isFinite(r.alignedTop)).toBe(true)
    expect(r.alignedTop).toBe(0 - 100 + 44912)
  })
  it("源码契约：RailAnchor 使用补偿公式并打 L13align 诊断日志", () => {
    const src = readFileSync(fileURLToPath(new URL("./RailAnchor.tsx", import.meta.url)), "utf8")
    // 常量已集中到 host-adapter.ts（P1-10），这里核对引用与纯函数调用
    expect(src).toContain("ALIGN_LEAD_GAP")
    expect(src).toContain('from "./host-adapter"')
    expect(src).toContain("computeAlignedTop(")
    expect(src).toContain('railLog("L13align"')
    expect(src).toContain("scrollPaddingBlockStart")
  })
})

describe("源码契约：无条件解除 following 与 observe 超时软失败", () => {
  it("detachFollow 不再有 nearEnd 门槛，无条件派发 wheel 并记录 nearEnd", () => {
    const src = readFileSync(fileURLToPath(new URL("./RailAnchor.tsx", import.meta.url)), "utf8")
    expect(src).not.toContain('reason: "not at end"')
    expect(src).toContain('railLog("L13f"')
    expect(src).toContain("nearEnd, ...snap()")
    // 仅保留无 viewport 的跳过分支
    expect(src).toContain('reason: "no viewport"')
    const skipCount = (src.match(/event: "detachFollow skipped"/g) ?? []).length
    expect(skipCount).toBe(1)
  })
  it("observe 未命中时软失败：无 timeout 错误、有 L19soft 复位与对齐", () => {
    const src = readFileSync(fileURLToPath(new URL("./RailAnchor.tsx", import.meta.url)), "utf8")
    expect(src).toContain('railLog("L19soft"')
    expect(src).toContain('alignToInset(el)')
    expect(src).toContain('restoreTo(estimatedTop)')
    expect(src).toContain('transition("L08-observe-fail", "done")')
    expect(src).not.toContain('transition("L08-timeout"')
    expect(src).not.toContain('error: "Loading timed out"')
    // 软失败分支必须在 L15skip（失败跳过 hash）之后、成功闪烁之前
    expect(src.indexOf('railLog("L19soft"')).toBeGreaterThan(src.indexOf('railLog("L15skip"'))
    expect(src.indexOf('railLog("L19soft"')).toBeLessThan(src.indexOf('transition("L08-done"'))
  })
})

describe("insertFreshTurns 新轮次按 created 插入新→旧目录", () => {
  const t = (id: string, created: number): Turn => ({ id, created, preview: id })
  const ids = (rows: Turn[]) => rows.map((r) => r.id)
  const base = () => [t("u5", 500), t("u3", 300), t("u1", 100)]

  it("created 最大时插到开头（displayTurns 反转后在底部）", () => {
    expect(ids(insertFreshTurns(base(), [t("u6", 600)]))).toEqual(["u6", "u5", "u3", "u1"])
  })
  it("created 居中时插入到正确位置，保持 existing 相对顺序", () => {
    expect(ids(insertFreshTurns(base(), [t("u4", 400)]))).toEqual(["u5", "u4", "u3", "u1"])
  })
  it("多条 fresh 按 created 降序落位", () => {
    expect(ids(insertFreshTurns(base(), [t("u2", 200), t("u7", 700), t("u4", 400)])))
      .toEqual(["u7", "u5", "u4", "u3", "u2", "u1"])
  })
  it("按 id 去重：已存在或 fresh 内部重复都不重复插入", () => {
    expect(ids(insertFreshTurns(base(), [t("u3", 300), t("u9", 900), t("u9", 900)])))
      .toEqual(["u9", "u5", "u3", "u1"])
  })
  it("created=0 视为最新，空 fresh 返回副本且不改原数组", () => {
    expect(ids(insertFreshTurns(base(), [t("u0", 0)]))).toEqual(["u0", "u5", "u3", "u1"])
    const existing = base()
    const r = insertFreshTurns(existing, [])
    expect(r).toEqual(existing)
    expect(r).not.toBe(existing)
  })
})

describe("源码契约：LRU 命中也启动增量轮询", () => {
  it("startSupplement 在 sdk 与 lru 两条加载路径都被调用", () => {
    const src = readFileSync(fileURLToPath(new URL("./RailAnchor.tsx", import.meta.url)), "utf8")
    expect(src).toContain('startSupplement(result.rows, "sdk")')
    expect(src).toContain('startSupplement(cached, "lru")')
    expect(src).toContain('railLog("L03start"')
    expect(src).toContain("insertFreshTurns(turns(), fresh)")
    expect(src).not.toContain("CatalogLRU.merge(turns(), fresh)")
    // lru 分支必须在命中日志之后才启动轮询
    expect(src.indexOf('startSupplement(cached, "lru")')).toBeGreaterThan(src.indexOf('event: "catalog hit LRU"'))
  })
})
