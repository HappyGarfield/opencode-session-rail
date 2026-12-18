// @vitest-environment jsdom
// P3 单元测试（等效验证）：覆盖 T4.1 性能边界、T4.2 请求复用/取消/重试、
// T4.5 错误态与取消复位、T4.6 搜索导航/时间戳默认隐藏、T4.3 i18n 完整性。
// 对应 GATE-4 的 A4.8/A4.11/A4.13/A4.14/A4.15 自动可验证部分。
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  classifyJumpError,
  isRetryable,
  cancelLocate,
  isLocateReset,
  reduceLocate,
  initialLocateState,
  type LocateState,
} from "./jump"
import { errorI18nKey, shouldShowRetry, resolveNavTarget } from "./RailOverlay"
import { shouldShowTimestamp, needsSearch, filterTurns } from "./TurnList"
import { CatalogLRU, type Turn } from "./turn-catalog"
import { createWarmer, type MessageStore } from "./host-cache"

const f = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8")

describe("T4.5 错误态与取消复位（NFR-5）", () => {
  it("错误分类：cancelled/unavailable/timeout/unknown", () => {
    expect(classifyJumpError("cancelled")).toBe("cancelled")
    expect(classifyJumpError("Message unavailable")).toBe("unavailable")
    expect(classifyJumpError("Loading timed out")).toBe("timeout")
    expect(classifyJumpError(undefined)).toBe("unknown")
  })
  it("可重试：主动取消不可重试，其余可重试", () => {
    expect(isRetryable("cancelled")).toBe(false)
    expect(isRetryable("unavailable")).toBe(true)
    expect(isRetryable("timeout")).toBe(true)
    expect(shouldShowRetry("unavailable")).toBe(true)
    expect(shouldShowRetry("cancelled")).toBe(false)
  })
  it("错误 i18n key 映射正确", () => {
    expect(errorI18nKey("cancelled")).toBe("error.cancelled")
    expect(errorI18nKey("Message unavailable")).toBe("error.unavailable")
    expect(errorI18nKey("timeout")).toBe("error.timeout")
    // 未知错误（如 RangeError 栈溢出）不得误标为"消息不可用"
    expect(errorI18nKey("RangeError: Maximum call stack size exceeded")).toBe("error.generic")
    expect(errorI18nKey(undefined)).toBe("error.generic")
  })
  it("取消后状态复位：无 active、非定位中 phase", () => {
    let s: LocateState = reduceLocate(initialLocateState, "warming", { messageID: "m1" })
    expect(isLocateReset(s)).toBe(false)
    s = cancelLocate(s)
    expect(s.phase).toBe("cancelled")
    expect(s.active).toBe(false)
    expect(isLocateReset(s)).toBe(true)
  })
  it("UI 层有 Esc 取消与错误态重试/关闭入口（源码契约）", () => {
    const overlay = f("./RailOverlay.tsx")
    expect(overlay).toContain('event.key === "Escape"')
    expect(overlay).toContain("props.onCancel?.()")
    expect(overlay).toContain('class="rail-error"')
    expect(overlay).toContain("props.onRetry?.()")
    const anchor = f("./RailAnchor.tsx")
    expect(anchor).toContain('reduceLocate(s, "cancelled"')
  })
})

describe("T4.6 搜索导航与可选增强（Q3）", () => {
  const turns: Turn[] = [1, 2, 3].map((n) => ({ id: `u${n}`, created: n, preview: `第${n}条` }))
  it("Enter 目标解析：基于过滤后可见列表取 index", () => {
    const visible = filterTurns(turns, "第2")
    expect(visible).toHaveLength(1)
    expect(resolveNavTarget(visible, 0)?.id).toBe("u2")
    expect(resolveNavTarget(visible, 1)).toBeUndefined()
    expect(resolveNavTarget(visible, -1)).toBeUndefined()
  })
  it("时间戳默认隐藏，仅 showTimestamp=true 显示", () => {
    expect(shouldShowTimestamp()).toBe(false)
    expect(shouldShowTimestamp({})).toBe(false)
    expect(shouldShowTimestamp({ showTimestamp: true })).toBe(true)
  })
  it("≥8 轮搜索框阈值不变（P1 回归）", () => {
    expect(needsSearch(7)).toBe(false)
    expect(needsSearch(8)).toBe(true)
  })
  it("键盘导航使用过滤后列表（源码契约）", () => {
    const overlay = f("./RailOverlay.tsx")
    expect(overlay).toContain("const visible = visibleTurns()")
    expect(overlay).toContain("resolveNavTarget(visible, focusIndex())")
  })
})

describe("T4.3 i18n 完整性（NFR-3）", () => {
  const i18n = JSON.parse(f("../i18n.json"))
  const requiredKeys = [
    "rail.title", "command.toggle", "command.description", "command.keywords",
    "command.pin", "search.placeholder", "error.cancelled", "error.unavailable",
    "error.retry", "error.timeout", "error.generic", "action.cancel",
  ]
  it("en/zh 键集合一致且覆盖全部必需 key", () => {
    expect(Object.keys(i18n.en).sort()).toEqual(Object.keys(i18n.zh).sort())
    for (const k of requiredKeys) {
      expect(i18n.en[k]).toBeTruthy()
      expect(i18n.zh[k]).toBeTruthy()
    }
  })
  it("入口 i18n 内联块与 i18n.json 键一致", () => {
    const gui = f("../gui.tsx")
    for (const k of requiredKeys) expect(gui).toContain(`"${k}"`)
  })
})

describe("T4.1 / T4.2 性能与请求复用（NFR-1 / NFR-5）", () => {
  it("LRU 边界：8 会话 / 16000 条预览容量", () => {
    const lru = new CatalogLRU()
    // 填充 9 个会话，最旧应被淘汰（容量 8）
    for (let i = 0; i < 9; i++) lru.set(`s${i}`, [{ id: `u${i}`, created: i, preview: `p${i}` }])
    expect(lru.size).toBeLessThanOrEqual(8)
    expect(lru.has("s0")).toBe(false)
    expect(lru.has("s8")).toBe(true)
  })
  it("1000 条目录预览总占用受控（≤16000 且淘汰生效）", () => {
    const lru = new CatalogLRU()
    const rows: Turn[] = Array.from({ length: 1000 }, (_, i) => ({ id: `u${i}`, created: i, preview: "x".repeat(24) }))
    lru.set("big", rows)
    expect(lru.get("big")).toHaveLength(1000)
    expect(lru.totalCount).toBeLessThanOrEqual(16000)
  })
  it("并发预热复用同一请求（inflight=1，loadMore 不重复推进）", async () => {
    let pages = 0
    const loaded = new Set<string>()
    const store: MessageStore = {
      get: (_s, id) => (loaded.has(id) ? {} : undefined),
      sync: async () => {},
      more: () => pages < 100,
      loadMore: async () => { pages++; loaded.add(`m${pages}`) },
    }
    const warmer = createWarmer(store)
    const signal = new AbortController().signal
    const p1 = warmer.reveal("s", "m3", signal)
    const p2 = warmer.reveal("s", "m3", signal)
    expect(warmer.inflightCount()).toBe(1)
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.found && r2.found).toBe(true)
    expect(pages).toBe(3) // 到目标即止，未因并发重复加载
  })
  it("cancel 中止指定会话在途预热", async () => {
    let loadMoreCalls = 0
    const store: MessageStore = {
      get: () => undefined,
      sync: async () => { await new Promise((r) => setTimeout(r, 5)) }, // 确保 cancel 发生在 sync 期间
      more: () => true,
      loadMore: async () => { loadMoreCalls++ },
    }
    const warmer = createWarmer(store, { timeoutMs: 5000, retries: 0 })
    const p = warmer.reveal("sessA", "m1", new AbortController().signal)
    warmer.cancel("sessA") // 在 sync 未完成时取消
    const r = await p
    expect(r.aborted).toBe(true)
    expect(loadMoreCalls).toBe(0) // 取消后不再推进分页
  })
})

describe("T4.7 命令与低侵入（NFR-2，源码契约）", () => {
  it("/rail 与 /turns-pin 命令注册正确，section=session，默认不绑全局键", () => {
    const gui = f("../gui.tsx")
    expect(gui).toContain('slash: { name: "rail" }')
    expect(gui).toContain('slash: { name: "turns-pin" }')
    expect(gui).toContain('section: "session" as const')
    expect(gui).toContain("enabled: !!ctx.sessions.current()")
    // 未设置 bind 字段 → 默认无全局键位
    expect(gui).not.toMatch(/\bbind:\s*["']/)
  })
  it("可见性 signal 控制浮层，不卸载会话状态（低侵入开关）", () => {
    const anchor = f("./RailAnchor.tsx")
    const gui = f("../gui.tsx")
    expect(anchor).toContain("props.visible") // RailAnchor 接收 visible prop
    expect(anchor).toContain("props.visible ? props.visible() : true") // Show when 控制
    expect(gui).toContain("visible={visible}") // setup 注入 signal
    expect(gui).toContain("const [visible, setVisible] = createSignal(true)")
  })
})
