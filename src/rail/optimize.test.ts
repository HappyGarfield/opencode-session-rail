// @vitest-environment jsdom
// 优化回归测试：P0 日志分级 / 幂等 reducer / 扫描硬超时 / 估值校准，
// P1 宿主适配层 / hash 回退 / 回弹重解除 / observe 节流，P2 清理与源码契约。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  getRailLogLevel, setRailLogLevel, nextRailLogLevel, refreshRailLogLevel,
  railLog, railLogForce, anchorSnapshot, isVerbose, RAIL_LOG_KEY, ESSENTIAL_STEPS,
} from "./debug-log"
import {
  estimateScrollTop, reduceLocate, initialLocateState, revealByScroll, observeMountedByID,
} from "./jump"
import {
  probeHostCapabilities, RAIL_TIMINGS, ALIGN_LEAD_GAP, anchorElID, HOST_VERSION, VIEWPORT_SELECTOR,
} from "./host-adapter"

const srcOf = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8")

beforeEach(() => {
  localStorage.clear()
  refreshRailLogLevel()
  vi.restoreAllMocks()
})
afterEach(() => {
  setRailLogLevel("essential")
  localStorage.clear()
  refreshRailLogLevel()
})

describe("P0-1 日志分级开关", () => {
  it("默认 essential，循环切换 off → essential → verbose → off", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(getRailLogLevel()).toBe("essential")
    expect(nextRailLogLevel()).toBe("verbose")
    expect(nextRailLogLevel()).toBe("off")
    expect(nextRailLogLevel()).toBe("essential")
  })

  it("localStorage 值可直接设置，兼容别名 on/full/debug", () => {
    localStorage.setItem(RAIL_LOG_KEY, "on")
    expect(refreshRailLogLevel()).toBe("verbose")
    localStorage.setItem(RAIL_LOG_KEY, "full")
    expect(refreshRailLogLevel()).toBe("verbose")
    localStorage.setItem(RAIL_LOG_KEY, "debug")
    expect(refreshRailLogLevel()).toBe("verbose")
    localStorage.setItem(RAIL_LOG_KEY, "essential")
    expect(refreshRailLogLevel()).toBe("essential")
  })

  it("essential 只输出关键链路，off 全静默，verbose 全输出", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    setRailLogLevel("essential")
    warn.mockClear() // setRailLogLevel 自身会强制输出一条 L00cfg
    railLog("L14b", { n: 1 })
    railLog("L15", { n: 2 })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0][0])).toContain("[session-rail][L15]")

    warn.mockClear()
    setRailLogLevel("off")
    railLog("L15", { n: 3 })
    railLogForce("L00cfg", { n: 4 })
    expect(warn).not.toHaveBeenCalled()

    warn.mockClear()
    setRailLogLevel("verbose")
    warn.mockClear() // 级别切换本身会强制输出一条 L00cfg
    railLog("L14b", { n: 5 })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(ESSENTIAL_STEPS.has("L15")).toBe(true)
    expect(ESSENTIAL_STEPS.has("L14b")).toBe(false)
  })

  it("railLogForce 在 essential 下仍输出配置变更", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    setRailLogLevel("essential")
    warn.mockClear()
    railLogForce("L00cap", { event: "probe" })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("anchorSnapshot 惰性化：非 verbose 不查询 DOM，verbose 才用限定作用域 selector", () => {
    const calls: string[] = []
    const doc = { querySelectorAll: (sel: string) => { calls.push(sel); return [] as { id?: string }[] } }
    setRailLogLevel("essential")
    expect(anchorSnapshot(doc, "m1")).toEqual({})
    expect(calls).toHaveLength(0)
    expect(isVerbose()).toBe(false)

    setRailLogLevel("verbose")
    const snapshot = anchorSnapshot(doc, "m1")
    expect(snapshot.anchorCount).toBe(0)
    expect(calls[0]).toContain('[data-slot="session-timeline-scroll"]')
  })
})

describe("P0-2 reduceLocate 幂等", () => {
  it("字段无变化返回 state 原引用", () => {
    const s = reduceLocate(initialLocateState, "warming", { messageID: "m1" })
    expect(reduceLocate(s, "warming", { messageID: "m1" })).toBe(s)
    expect(reduceLocate(s, "locating", { messageID: "m1" })).not.toBe(s)
  })

  it("active 由 phase 推导，done/cancelled 不残留 active", () => {
    expect(reduceLocate(initialLocateState, "done").active).toBe(false)
    expect(reduceLocate(initialLocateState, "flash").active).toBe(true)
  })
})

describe("P0-3 扫描硬超时", () => {
  it("总时长到上限即停止，不空跑满 maxSteps，且复位视图", async () => {
    let clock = 0
    const scroller = { scrollTop: 3000, scrollHeight: 20000, clientHeight: 500 }
    const r = await revealByScroll("never", {
      document: { getElementById: () => undefined },
      getScroller: () => scroller,
      nextFrame: async () => { clock += 100 },
      now: () => clock,
      direction: "up",
      maxSteps: 120,
      maxDurationMs: 500,
    })
    expect(r.found).toBe(false)
    expect(r.steps).toBeLessThan(10)
    expect(scroller.scrollTop).toBe(3000)
  })

  it("超时上限与浮层锁定兜底联动", () => {
    expect(RAIL_TIMINGS.revealTimeoutMs).toBeLessThan(RAIL_TIMINGS.lockTimeoutMs)
    expect(RAIL_TIMINGS.lockTimeoutMs).toBe(2500)
  })
})

describe("P0-4 estimateScrollTop 估值校准", () => {
  const ids = ["a", "b", "c", "d", "e"]

  it("无校准点时退回全局线性比例", () => {
    const r = estimateScrollTop({ orderedIds: ids, targetID: "d", maxScroll: 10000 })
    expect(r).toEqual({ top: 7500, method: "linear", knownUsed: 0 })
  })

  it("两个已知落点之间按索引线性插值", () => {
    const known = new Map([["b", 1000], ["e", 9000]])
    const r = estimateScrollTop({ orderedIds: ids, targetID: "d", maxScroll: 10000, known })
    // b(index1,1000) → e(index4,9000)，d(index3) = 1000 + 3/4? 实际 (3-1)/(4-1)=2/3 → 6333
    expect(r?.method).toBe("calibrated")
    expect(r?.knownUsed).toBe(2)
    expect(r?.top).toBe(6333)
  })

  it("只有一侧锚点时用目录端点补齐，且不越界", () => {
    const known = new Map([["e", 9000]])
    const r = estimateScrollTop({ orderedIds: ids, targetID: "b", maxScroll: 10000, known })
    expect(r?.method).toBe("calibrated")
    expect(r?.top).toBe(2250) // (0,0) → (4,9000)，index1 = 2250
    expect(estimateScrollTop({ orderedIds: ids, targetID: "e", maxScroll: 10000, known })?.top).toBe(9000)
  })

  it("currentIndex/currentTop 可参与但不标为 calibrated", () => {
    const r = estimateScrollTop({
      orderedIds: ids, targetID: "d", maxScroll: 10000,
      currentIndex: 1, currentTop: 1000,
    })
    expect(r?.method).toBe("linear")
    expect(r?.knownUsed).toBe(0)
    // (index1,1000) → 端点 (index4,maxScroll=10000)，target index3 = 1000 + 2/3*9000 = 7000
    expect(r?.top).toBe(7000)
  })

  it("目标不存在 / 单条 / 无可滚动范围返回 undefined", () => {
    expect(estimateScrollTop({ orderedIds: ids, targetID: "zzz", maxScroll: 10000 })).toBeUndefined()
    expect(estimateScrollTop({ orderedIds: ["a"], targetID: "a", maxScroll: 10000 })).toBeUndefined()
    expect(estimateScrollTop({ orderedIds: ids, targetID: "c", maxScroll: 0 })).toBeUndefined()
  })
})

describe("P1-10 宿主适配层与能力探测", () => {
  const buildHost = (withViewport = true, withTitle = true) => {
    document.body.innerHTML = `
      <div data-slot="session-timeline-scroll">
        ${withViewport ? `<div class="scroll-view__viewport">${withTitle ? '<div data-session-title></div>' : ""}</div>` : ""}
      </div>`
  }

  it("契约齐全时 ok=true", () => {
    buildHost()
    const caps = probeHostCapabilities(document)
    expect(caps.ok).toBe(true)
    expect(caps.missing).toEqual([])
    expect(caps.version).toBe(HOST_VERSION)
    expect(caps.selector).toBe(VIEWPORT_SELECTOR)
  })

  it("缺 viewport 时 ok=false 并列出 viewport（硬契约，上层据此禁用跳转）", () => {
    buildHost(false)
    const caps = probeHostCapabilities(document)
    expect(caps.ok).toBe(false)
    expect(caps.missing).toContain("viewport")
  })

  it("缺 session-title 时仍 ok=true：软契约只记 titleFound，不禁用跳转", () => {
    // 实测回归：宿主 virtualizer.tsx 仅在 showHeader() 时渲染 [data-session-title]，
    // 把它当硬契约会让窄屏/非 showHeader 视图下全部点击被 L07cap 拒绝。
    buildHost(true, false)
    const caps = probeHostCapabilities(document)
    expect(caps.ok).toBe(true)
    expect(caps.missing).toEqual([])
    expect(caps.missing).not.toContain("session-title")
    expect(caps.titleFound).toBe(false)
    expect(caps.timelineSlotFound).toBe(true)
    expect(caps.viewportFound).toBe(true)
  })

  it("常量集中且锚点 id 规则不变", () => {
    expect(ALIGN_LEAD_GAP).toBe(16)
    expect(anchorElID("m1")).toBe("message-m1")
    expect(VIEWPORT_SELECTOR).toContain("scroll-view__viewport")
  })
})

describe("P1-6 回弹后重解除 following", () => {
  it("snap 时调用 reDetachFollow 并复位到 snap 前位置继续扫", async () => {
    const raw = { scrollTop: 8000, scrollHeight: 10000, clientHeight: 500 }
    const max = raw.scrollHeight - raw.clientHeight
    let snapOnce = true
    const scroller = new Proxy(raw, {
      set(target, key, value) {
        if (key === "scrollTop") {
          const v = Number(value)
          // 第一次写入较小值时模拟宿主拉回末尾，之后行为正常
          if (snapOnce && v < max - 500) {
            snapOnce = false
            target.scrollTop = max
            return true
          }
        }
        ;(target as Record<string, unknown>)[String(key)] = value
        return true
      },
    })
    let reDetachCalls = 0
    const r = await revealByScroll("msg_re", {
      document: {
        getElementById: (id) => id === "message-msg_re" && raw.scrollTop <= 6000 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => {},
      direction: "up",
      estimatedTop: 6000,
      maxSteps: 20,
      reDetachFollow: () => { reDetachCalls += 1; return true },
    })
    expect(reDetachCalls).toBeGreaterThan(0)
    expect(r.found).toBe(true)
  })
})

describe("组合时序：估值偏大 + 反向兜底 + 回弹重解除", () => {
  it("主方向越过目标、反向兜底命中，中途回弹后重解除并继续扫描", async () => {
    const raw = { scrollTop: 1000, scrollHeight: 10000, clientHeight: 500 }
    const max = raw.scrollHeight - raw.clientHeight
    let snapOnce = true
    const scroller = new Proxy(raw, {
      set(target, key, value) {
        if (key === "scrollTop") {
          const v = Number(value)
          // 接近目标区（<4500）时模拟一次宿主 scrollToEnd() 回弹
          if (snapOnce && v < max - 5000) {
            snapOnce = false
            target.scrollTop = max
            return true
          }
        }
        ;(target as Record<string, unknown>)[String(key)] = value
        return true
      },
    })
    let reDetachCalls = 0
    const r = await revealByScroll("msg_combo", {
      document: {
        getElementById: (id) =>
          id === "message-msg_combo" && raw.scrollTop >= 2500 && raw.scrollTop <= 3000 ? {} : undefined,
      },
      getScroller: () => scroller,
      nextFrame: async () => {},
      // 估值 8000 明显偏大，目标实际在 3000 附近；主方向 down 只会越走越远
      direction: "down",
      estimatedTop: 8000,
      maxSteps: 120,
      reDetachFollow: () => { reDetachCalls += 1; return true },
    })
    expect(r.found).toBe(true)
    expect(reDetachCalls).toBeGreaterThan(0)
    expect(raw.scrollTop).toBeGreaterThanOrEqual(2500)
  })
})

describe("P1-7 observe 观察范围与节流", () => {
  it("observeRoot 传给 observe，throttle 合并回调后仍能命中", async () => {
    const root = { fake: "viewport" }
    let observedTarget: unknown
    let present = false
    let triggered = 0
    const result = await observeMountedByID("m1", 1000, {
      document: { getElementById: () => (present ? {} : undefined) },
      makeObserver: () => ({ observe: (t?: unknown) => { observedTarget = t }, disconnect: () => {} }),
      observeRoot: () => root,
      throttle: (fn) => { triggered += 1; fn() },
      // 立即触发超时让 Promise 收敛，同时验证观察根节点已传给 observe
      setTimeout: (fn) => { fn(); return 0 },
      clearTimeout: () => {},
    })
    expect(observedTarget).toBe(root)
    expect(result.found).toBe(false)
    expect(result.timedOut).toBe(true)
    expect(triggered).toBe(0)
  })

  it("throttle 合并后的回调在锚点挂载时命中", async () => {
    let cb: () => void = () => {}
    let present = false
    const pending = observeMountedByID("m2", 1000, {
      document: { getElementById: () => (present ? {} : undefined) },
      makeObserver: (fn) => { cb = fn; return { observe: () => {}, disconnect: () => {} } },
      throttle: (fn) => fn(),
      setTimeout: () => 0,
      clearTimeout: () => {},
    })
    present = true
    cb()
    const r = await pending
    expect(r.found).toBe(true)
    expect(r.timedOut).toBe(false)
  })
})

describe("源码契约：优化项落地", () => {
  it("/rail-debug 命令与分级开关已接入入口", () => {
    const src = srcOf("../gui.tsx")
    expect(src).toContain('slash: { name: "rail-debug" }')
    expect(src).toContain("nextRailLogLevel()")
    expect(src).toContain('command.debug')
  })

  it("RailAnchor 接入能力探测 / hash 回退 / 校准 / 硬超时 / memo", () => {
    const src = srcOf("./RailAnchor.tsx")
    expect(src).toContain("probeHostCapabilities(document)")
    expect(src).toContain('railLog("L07cap"')
    expect(src).toContain("restoreHashTo(hashBeforeJump, messageID)")
    expect(src).toContain('railLog("L19hash"')
    expect(src).toContain("estimateScrollTop(")
    expect(src).toContain("const hitCache = new Map<string, number>()")
    expect(src).toContain("maxDurationMs: RAIL_TIMINGS.revealTimeoutMs")
    expect(src).toContain("reDetachFollow: detachFollow")
    expect(src).toContain("createMemo(() => turns().slice().reverse())")
    expect(src).toContain("observeRoot: () => viewportEl() ?? document.body")
    expect(src).not.toContain("mergedCountOf")
    expect(src).not.toContain("as any")
  })

  it("能力探测只把硬契约缺失计入 missing，title 为软契约诊断字段", () => {
    const adapter = srcOf("./host-adapter.ts")
    expect(adapter).not.toContain('missing.push("session-title")')
    expect(adapter).toContain('if (!vp) missing.push("viewport")')
    expect(adapter).toContain("titleFound: !!title")
    const anchor = srcOf("./RailAnchor.tsx")
    expect(anchor).toContain("if (!caps.ok)")
    expect(anchor).toContain('railLog("L07cap"')
  })

  it("jump.ts 具备硬超时 / 重解除 / 观察根节点 / 幂等 reducer", () => {
    const src = srcOf("./jump.ts")
    expect(src).toContain('railLog("L14timeout"')
    expect(src).toContain('railLog("L14redet"')
    expect(src).toContain("maxDurationMs")
    expect(src).toContain("observer.observe(deps.observeRoot?.())")
    expect(src).toContain("if (deps.throttle) deps.throttle(check)")
    expect(src).toContain("return state")
  })

  it("P2 死 CSS 已删除且 legacy/probe-only 标注存在", () => {
    expect(srcOf("./styles.css")).not.toContain(".rail-probe-panel")
    expect(srcOf("./turn-catalog.ts")).toContain("legacy/probe-only")
    expect(srcOf("./host-cache.ts")).toContain("legacy/probe-only")
    expect(srcOf("./jump.ts")).toContain("legacy/probe-only")
    expect(srcOf("./RailOverlay.tsx")).toContain("legacy/probe-only")
  })
})
