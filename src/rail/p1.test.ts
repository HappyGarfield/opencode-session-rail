// @vitest-environment jsdom
// P1 单元测试：覆盖 T2.2（目录 LRU / 增量补齐）、T2.3（位置映射）、
// T2.4（搜索过滤 / 阈值）、T2.5（状态机 / 键盘焦点）、T2.6（请求复用 / 状态机）、
// T2.7（滚动容器 / 后台跳过 / 当前轮次）。对应 GATE-2 A2.9。
import { describe, it, expect } from "vitest"
import { CatalogLRU, listAllUserTurns, previewOf, type Turn, type MessageListClient } from "./turn-catalog"
import { createWarmer, revealInHostCache, type MessageStore } from "./host-cache"
import { reduceLocate, shouldJump, initialLocateState, setRouteHash, anchorID } from "./jump"
import { dashTopPercent, dashClass } from "./DashRail"
import { needsSearch, filterTurns, SEARCH_THRESHOLD } from "./TurnList"
import { overlayReducer, initialOverlayState, moveFocus, COLLAPSE_DELAY_MS } from "./RailOverlay"
import { findScrollContainer, isBackground, readRowsFromDOM, computeCurrentFromRows } from "./current-tracker"

const turn = (id: string): Turn => ({ id, created: Number(id.replace(/\D/g, "")) || 0, preview: id })

describe("T2.2 目录 LRU + 增量补齐", () => {
  it("LRU 命中移到末尾（touch）", () => {
    const lru = new CatalogLRU(3)
    lru.set("a", [turn("1")])
    lru.set("b", [turn("2")])
    lru.set("c", [turn("3")])
    expect(lru.get("a")).toHaveLength(1) // touch a
    lru.set("d", [turn("4")]) // 淘汰最旧 b
    expect(lru.has("b")).toBe(false)
    expect(lru.has("a")).toBe(true)
    expect(lru.size).toBe(3)
  })

  it("合计超过 maxTotal 时淘汰最旧会话", () => {
    const lru = new CatalogLRU(5, 3)
    lru.set("a", [turn("1"), turn("2")])
    lru.set("b", [turn("3")])
    lru.set("c", [turn("4")])
    expect(lru.has("a")).toBe(false) // 总数 4 > 3
    expect(lru.totalCount).toBeLessThanOrEqual(3)
  })

  it("merge 增量补齐按 id 去重、保持顺序", () => {
    const merged = CatalogLRU.merge([turn("u1"), turn("u2")], [turn("u2"), turn("u3")])
    expect(merged.map((t) => t.id)).toEqual(["u1", "u2", "u3"])
  })

  it("目录分页仅 user、去重、拼接（复用 P0 结论）", async () => {
    const pages = [
      { data: [{ id: "u1", type: "user", text: "a" }, { id: "x1", type: "assistant", text: "b" }], cursor: { next: "c1" } },
      { data: [{ id: "u2", type: "user", text: "c" }, { id: "u1", type: "user", text: "dup" }], cursor: {} },
    ]
    let i = 0
    const client: MessageListClient = { message: { list: async () => pages[i++] as any } }
    const r = await listAllUserTurns(client, "s", new AbortController().signal)
    expect(r.rows.map((t) => t.id)).toEqual(["u1", "u2"])
  })

  it("previewOf 折叠空白 + 24 字符截断", () => {
    expect(previewOf({ text: "  hi   there  " })).toBe("hi there")
    expect(previewOf({ text: "x".repeat(40) })).toHaveLength(24)
  })
})

describe("T2.3 位置映射", () => {
  it("等比分布 0/50/100，单条居中", () => {
    expect(dashTopPercent(0, 5)).toBe(0)
    expect(dashTopPercent(2, 5)).toBe(50)
    expect(dashTopPercent(4, 5)).toBe(100)
    expect(dashTopPercent(0, 1)).toBe(50)
  })
  it("当前横杠 class 加 current", () => {
    expect(dashClass("u1", "u1")).toContain("current")
    expect(dashClass("u1", "u2")).not.toContain("current")
  })
})

describe("T2.4 展开列表", () => {
  it("≥8 轮才显示搜索框", () => {
    expect(needsSearch(7)).toBe(false)
    expect(needsSearch(SEARCH_THRESHOLD)).toBe(true)
    expect(needsSearch(20)).toBe(true)
  })
  it("搜索过滤不区分大小写，匹配 preview 与 id", () => {
    const turns = [turn("u1"), { id: "u2", created: 2, preview: "Hello World" }]
    expect(filterTurns(turns, "hello").map((t) => t.id)).toEqual(["u2"])
    expect(filterTurns(turns, "").map((t) => t.id)).toEqual(["u1", "u2"])
    expect(filterTurns(turns, "U1").map((t) => t.id)).toEqual(["u1"])
  })
})

describe("T2.5 状态机 + 键盘", () => {
  it("enter 展开；leave 收起", () => {
    let s = initialOverlayState()
    s = overlayReducer(s, { type: "enter" })
    expect(s.expanded).toBe(true)
    s = overlayReducer(s, { type: "leave" })
    expect(s.expanded).toBe(false)
  })
  it("跳转中 lock 忽略 leave，unlock 后恢复", () => {
    let s = overlayReducer(initialOverlayState(), { type: "enter" })
    s = overlayReducer(s, { type: "lock" })
    expect(s.locked).toBe(true)
    s = overlayReducer(s, { type: "leave" }) // 被忽略
    expect(s.expanded).toBe(true)
    s = overlayReducer(s, { type: "unlock" })
    s = overlayReducer(s, { type: "leave" })
    expect(s.expanded).toBe(false)
  })
  it("collapse 兜底强制解锁收起（即使仍在 lock）", () => {
    let s = overlayReducer(initialOverlayState(), { type: "lock" })
    s = overlayReducer(s, { type: "collapse" })
    expect(s).toEqual({ expanded: false, locked: false })
  })
  it("reset 复位收起态；延迟常量为 300ms", () => {
    const s = overlayReducer({ expanded: true, locked: true }, { type: "reset" })
    expect(s).toEqual(initialOverlayState())
    expect(COLLAPSE_DELAY_MS).toBe(300)
  })
  it("幂等：无状态变化时返回同一引用（栈溢出根因防护）", () => {
    // 根因：createEffect 读 state().locked 又 dispatch({type:"lock"}) 写回 state；
    // 若 reducer 每次返回新对象 → signal 引用永变 → effect 同步递归 → RangeError。
    const locked = overlayReducer(initialOverlayState(), { type: "lock" })
    expect(overlayReducer(locked, { type: "lock" })).toBe(locked)
    const entered = overlayReducer(initialOverlayState(), { type: "enter" })
    expect(overlayReducer(entered, { type: "enter" })).toBe(entered)
    const idle = initialOverlayState()
    expect(overlayReducer(idle, { type: "unlock" })).toBe(idle)
    expect(overlayReducer(idle, { type: "leave" })).toBe(idle)
    expect(overlayReducer(idle, { type: "collapse" })).toBe(idle)
    expect(overlayReducer(idle, { type: "reset" })).toBe(idle)
  })
  it("↑/↓ 循环移动焦点", () => {
    expect(moveFocus(-1, 1, 5)).toBe(0)
    expect(moveFocus(0, -1, 5)).toBe(4)
    expect(moveFocus(4, 1, 5)).toBe(0)
    expect(moveFocus(0, 1, 0)).toBe(-1)
  })
})

describe("T2.6 请求复用 + 定位状态机", () => {
  function makeStore(): MessageStore {
    let pages = 0
    const loaded = new Set<string>()
    let loadMoreCalls = 0
    return {
      get: (_sid, mid) => (loaded.has(mid) ? {} : undefined),
      sync: async () => {},
      more: () => pages < 100,
      loadMore: async () => {
        pages++
        loadMoreCalls++
        loaded.add(`m${pages}`)
        await new Promise((r) => setTimeout(r, 5))
        ;(globalThis as any).__lastLoadCalls = loadMoreCalls
      },
    }
  }

  it("并发同一目标共享 replace 请求（inflight 复用）", async () => {
    const store = makeStore()
    const warmer = createWarmer(store, { timeoutMs: 2000 })
    const signal = new AbortController().signal
    // 目标 m2 在第 2 页；两次并发调用应复用同一 Promise，loadMore 只推进到目标
    const p1 = warmer.reveal("s", "m2", signal)
    const p2 = warmer.reveal("s", "m2", signal)
    expect(warmer.inflightCount()).toBe(1)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.found).toBe(true)
    expect(r2.found).toBe(true)
    expect((globalThis as any).__lastLoadCalls).toBe(2) // 未重复推进
  })

  it("cancel 中止在途预热", async () => {
    const store = makeStore()
    const warmer = createWarmer(store, { timeoutMs: 5000 })
    const controller = new AbortController()
    const p = warmer.reveal("s", "m50", controller.signal)
    controller.abort()
    const r = await p
    expect(r.aborted).toBe(true)
  })

  it("定位状态机：warming/locating/flash 均 active，done/cancelled 不 active", () => {
    let s = reduceLocate(initialLocateState, "warming", { messageID: "m1" })
    expect(s.active).toBe(true)
    s = reduceLocate(s, "locating")
    expect(s.active).toBe(true)
    s = reduceLocate(s, "flash")
    expect(s.active).toBe(true)
    s = reduceLocate(s, "done")
    expect(s.active).toBe(false)
  })

  it("Q4：点击当前条目不跳转", () => {
    expect(shouldJump("m1", "m1")).toBe(false)
    expect(shouldJump("m1", "m2")).toBe(true)
    expect(shouldJump("", "m2")).toBe(false)
  })

  it("hash 只改 hash 保留 pathname（回归 P0）", () => {
    const location = { pathname: "/server/s/session/x", search: "", hash: "" }
    let pushed = ""
    setRouteHash("m1", {
      location,
      history: { state: {}, pushState: (_s, _u, url) => { pushed = url } },
      dispatch: () => {},
      makePopState: () => ({}),
    })
    expect(pushed).toBe("/server/s/session/x#message-m1")
    expect(anchorID("m1")).toBe("message-m1")
  })
})

describe("T2.7 当前轮次检测", () => {
  it("后台窗口判定：hidden / 未聚焦", () => {
    expect(isBackground({ hidden: true })).toBe(true)
    expect(isBackground({ visibilityState: "hidden" })).toBe(true)
    expect(isBackground({ hasFocus: () => false })).toBe(true)
    expect(isBackground({ hidden: false, visibilityState: "visible", hasFocus: () => true })).toBe(false)
  })

  it("视口顶部 +100 处最靠上的行（算法回归）", () => {
    const rows = [
      { id: "a", rect: { top: 10 } },
      { id: "b", rect: { top: 80 } },
      { id: "c", rect: { top: 150 } },
    ]
    expect(computeCurrentFromRows(rows, { top: 20 })).toBe("b")
  })
})
