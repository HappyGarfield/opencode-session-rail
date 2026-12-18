// 诊断日志工具：统一格式 `[session-rail][STEP] {ts, step, ...payload}`。
// 每个 STEP 标签全局唯一，便于在 renderer.log 中按标签还原完整执行链路、定位卡在哪一步。
// 约束：payload 只放可 JSON 序列化的原始值，绝不塞 DOM 节点 / Solid Signal（会循环引用）。
// 与既有日志保持一致使用 console.warn，OpenCode 的 renderer.log 能捕获 warn。
//
// P0-1：运行期日志分级（默认 essential，只输出关键链路）。开关见 setRailLogLevel / nextRailLogLevel，
// 由 /rail-debug 命令或 localStorage 控制；verbose 才做 DOM 快照（snap 惰性化）。

export type RailLogLevel = "off" | "essential" | "verbose"

/** localStorage 键：值支持 off / essential / verbose，兼容别名 on、full、debug */
export const RAIL_LOG_KEY = "opencode.session-rail.logLevel"

/**
 * 默认保留的关键链路标签：启动、点击、扫描异常、成功/失败收尾、错误与取消。
 * 其余 97 个诊断标签只在 verbose 下输出；essential 下在 JSON.stringify 之前就返回。
 */
export const ESSENTIAL_STEPS = new Set<string>([
  "L00s", "L00", "L00cfg", "L00cap",
  "L02c", "L02d", "L02x", "L03start",
  "L07", "L07b", "L07cap",
  "L11b", "L13e", "L13f-err",
  "L14det", "L14rev", "L14snap", "L14timeout", "L14g",
  "L15", "L15skip", "L15x",
  "L19soft", "L19ok", "L19hash",
  "L20b", "L21", "L21x", "L24a", "L24b",
])

/** 锚点快照限定在消息 timeline 容器内，避免全文档扫描（与 host-adapter 常量一致，避免循环依赖） */
const ANCHOR_SCOPE_SELECTOR = '[data-slot="session-timeline-scroll"] [id^="message-"]'

let cachedLevel: RailLogLevel | undefined

function normalize(value: string | null | undefined): RailLogLevel {
  switch (value?.trim().toLowerCase()) {
    case "off": case "none": case "silent": return "off"
    case "verbose": case "on": case "full": case "debug": case "all": return "verbose"
    default: return "essential"
  }
}

/** 读取当前日志级别：首次读 localStorage 后缓存，避免每条日志都同步读存储 */
export function getRailLogLevel(): RailLogLevel {
  if (cachedLevel !== undefined) return cachedLevel
  try {
    cachedLevel = normalize(
      typeof localStorage !== "undefined" ? localStorage.getItem(RAIL_LOG_KEY) : null,
    )
  } catch {
    cachedLevel = "essential"
  }
  return cachedLevel
}

/** 设置日志级别并写回 localStorage；切换结果用强制日志输出，便于确认配置生效 */
export function setRailLogLevel(level: RailLogLevel): RailLogLevel {
  cachedLevel = level
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(RAIL_LOG_KEY, level)
  } catch {
    // 存储不可用时仍以内存缓存生效
  }
  railLogForce("L00cfg", { event: "rail log level changed", level, key: RAIL_LOG_KEY })
  return level
}

/** 循环切换：off → essential → verbose → off */
export function nextRailLogLevel(): RailLogLevel {
  const current = getRailLogLevel()
  return setRailLogLevel(current === "off" ? "essential" : current === "essential" ? "verbose" : "off")
}

/** 外部（如另一个标签页）修改 localStorage 时重新读取 */
export function refreshRailLogLevel(): RailLogLevel {
  cachedLevel = undefined
  return getRailLogLevel()
}

export function isVerbose(): boolean {
  return getRailLogLevel() === "verbose"
}

export function isEssentialStep(step: string): boolean {
  return ESSENTIAL_STEPS.has(step)
}

function emit(step: string, payload?: Record<string, unknown>): void {
  let body: string
  try {
    body = JSON.stringify({ ts: Date.now(), step, ...(payload ?? {}) })
  } catch (error) {
    body = JSON.stringify({ ts: Date.now(), step, serializeError: String(error) })
  }
  console.warn(`[session-rail][${step}] ${body}`)
}

/** 常规诊断日志：受分级开关控制 */
export function railLog(step: string, payload?: Record<string, unknown>): void {
  const level = getRailLogLevel()
  if (level === "off") return
  if (level === "essential" && !ESSENTIAL_STEPS.has(step)) return
  emit(step, payload)
}

/** 强制日志：不受分级影响，仅用于开关变更 / 能力探测等必须可见的配置信息 */
export function railLogForce(step: string, payload?: Record<string, unknown>): void {
  if (getRailLogLevel() === "off") return
  emit(step, payload)
}

/**
 * DOM 锚点快照：当前实际挂载的 `message-*` 元素 id。
 * 用于核对目标 id 是否真的挂在 DOM 上、id 格式是否与 `message-<messageID>` 一致、
 * 以及虚拟列表当前投影了哪些行。
 *
 * P0-1 惰性化：仅 verbose 时才执行；且优先把 querySelectorAll 限定在 timeline 容器内。
 * essential/off 直接返回空对象，避免每次日志都做全文档扫描（原实现强制同步布局）。
 */
export function anchorSnapshot(
  doc: { querySelectorAll?: (sel: string) => ArrayLike<{ id?: string }> },
  targetID?: string,
): Record<string, unknown> {
  if (!isVerbose()) return {}
  try {
    let nodes = doc.querySelectorAll?.(ANCHOR_SCOPE_SELECTOR) ?? []
    if (!nodes.length) nodes = doc.querySelectorAll?.('[id^="message-"]') ?? []
    const ids: string[] = []
    for (let i = 0; i < nodes.length; i += 1) {
      const id = nodes[i]?.id
      if (id) ids.push(id)
    }
    return {
      anchorCount: ids.length,
      anchorFirst: ids.slice(0, 8),
      anchorLast: ids.slice(-8),
      targetAnchor: targetID ? `message-${targetID}` : null,
      hasTarget: targetID ? ids.includes(`message-${targetID}`) : null,
    }
  } catch (error) {
    return { anchorSnapshotError: String(error) }
  }
}

/** 滚动容器详情：tag/class/尺寸/滚动位置，用于判断 revealByScroll 是否操作到了正确的容器。 */
export function scrollerInfo(el: unknown): Record<string, unknown> {
  if (!el) return { scrollerFound: false }
  try {
    const node = el as {
      tagName?: string
      className?: string
      id?: string
      scrollTop?: number
      scrollHeight?: number
      clientHeight?: number
    }
    const scrollTop = Number(node.scrollTop) || 0
    const scrollHeight = Number(node.scrollHeight) || 0
    const clientHeight = Number(node.clientHeight) || 0
    return {
      scrollerFound: true,
      tag: node.tagName ?? null,
      className: String(node.className ?? "").slice(0, 120),
      id: node.id ?? null,
      scrollTop,
      scrollHeight,
      clientHeight,
      maxScroll: Math.max(0, scrollHeight - clientHeight),
      overflowY: typeof getComputedStyle === "function" ? getComputedStyle(el as Element).overflowY : null,
    }
  } catch (error) {
    return { scrollerFound: true, scrollerInfoError: String(error) }
  }
}

/** 错误对象展开：name / message / stack 前 600 字符，便于区分 RangeError 等真实异常。 */
export function errorInfo(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return {
      errorName: error.name,
      errorMessage: error.message,
      errorStack: String(error.stack ?? "").slice(0, 600),
      errorString: String(error),
    }
  }
  return { errorString: String(error) }
}
