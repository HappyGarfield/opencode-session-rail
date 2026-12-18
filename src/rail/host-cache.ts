// T1.5 探针：宿主缓存逐页预热（030 §4.4 / K-8）
// 逐页 loadMore 到目标即止，不使用 {all:true}（避免全量载入）。
import { railLog, errorInfo } from "./debug-log"

export type MessageStore = {
  get(sessionID: string, messageID: string): unknown | undefined
  sync(sessionID: string): Promise<void>
  more(sessionID: string): boolean
  loadMore(sessionID: string, options: { signal: AbortSignal; all?: boolean }): Promise<unknown>
  /** 2.4.3 宿主 store 的实际快照方法；类型上声明为可选，避免各处 `(store as any).list` 强转 */
  list?(sessionID: string): readonly unknown[]
}

export type WarmResult = {
  found: boolean
  loadMoreCalls: number
  aborted: boolean
  error?: string
}

/**
 * 逐页预热直到目标消息出现在宿主缓存。返回调用次数供 T1.5 探针判定"到目标即止"。
 */
export async function revealInHostCache(
  store: MessageStore,
  sessionID: string,
  messageID: string,
  signal: AbortSignal,
): Promise<WarmResult> {
  const started = Date.now()
  const base = { sessionID, messageID }
  let loadMoreCalls = 0
  // 复用原有的一次 get 判断结果作为日志数据，不额外调用 store 方法
  const hit0 = !!store.get(sessionID, messageID)
  railLog("L10a", { ...base, event: "warm start", getHit: hit0, signalAborted: signal.aborted, elapsedMs: 0 })
  try {
    if (hit0) {
      railLog("L10b", { ...base, event: "warm hit cache directly", loadMoreCalls, elapsedMs: Date.now() - started })
      return { found: true, loadMoreCalls, aborted: false }
    }
    await store.sync(sessionID)
    const hitAfterSync = !!store.get(sessionID, messageID)
    railLog("L10c", {
      ...base, event: "warm sync done", getHit: hitAfterSync, signalAborted: signal.aborted,
      loadMoreCalls, elapsedMs: Date.now() - started,
    })
    if (signal.aborted) {
      railLog("L10d", { ...base, event: "warm aborted after sync", loadMoreCalls, elapsedMs: Date.now() - started })
      return { found: false, loadMoreCalls, aborted: true }
    }
    let hit = hitAfterSync
    while (!hit) {
      const more = store.more(sessionID)
      if (!more) {
        railLog("L10e", {
          ...base, event: "warm exhausted no more pages", more, loadMoreCalls,
          elapsedMs: Date.now() - started, willReport: "Message unavailable",
        })
        return { found: false, loadMoreCalls, aborted: false, error: "Message unavailable" }
      }
      await store.loadMore(sessionID, { signal })
      loadMoreCalls += 1
      hit = !!store.get(sessionID, messageID)
      railLog("L10f", {
        ...base, event: "warm loadMore step", call: loadMoreCalls, moreBeforeStep: more,
        getHit: hit, signalAborted: signal.aborted, elapsedMs: Date.now() - started,
      })
      if (signal.aborted) {
        railLog("L10g", { ...base, event: "warm aborted after loadMore", loadMoreCalls, elapsedMs: Date.now() - started })
        return { found: false, loadMoreCalls, aborted: true }
      }
      // 安全上限，防止异常无限循环
      if (loadMoreCalls > 10_000) {
        railLog("L10h", { ...base, event: "warm loadMore limit exceeded", loadMoreCalls, elapsedMs: Date.now() - started })
        return { found: false, loadMoreCalls, aborted: false, error: "loadMore limit exceeded" }
      }
    }
    railLog("L10i", { ...base, event: "warm found", loadMoreCalls, elapsedMs: Date.now() - started })
    return { found: true, loadMoreCalls, aborted: false }
  } catch (error) {
    railLog("L10j", { ...base, event: "warm threw", loadMoreCalls, elapsedMs: Date.now() - started, ...errorInfo(error) })
    return { found: false, loadMoreCalls, aborted: signal.aborted, error: String(error) }
  }
}

/**
 * T2.6：请求复用 warmer（030 §4.4）
 * 同一 session+message 的并发预热共享同一 Promise，避免重复 loadMore；
 * 20–30s 超时可重试；cancel 中止在途 controller。
 */
/** legacy/probe-only：仅单测使用，生产链路直接调用 revealInHostCache */
export function createWarmer(
  store: MessageStore,
  opts?: { timeoutMs?: number; retries?: number },
) {
  const inflight = new Map<string, Promise<WarmResult>>()
  const controllers = new Map<string, AbortController>()
  const timeoutMs = opts?.timeoutMs ?? 30_000
  const retries = opts?.retries ?? 2
  const keyOf = (sessionID: string, messageID: string) => `${sessionID}::${messageID}`

  async function run(sessionID: string, messageID: string, signal: AbortSignal): Promise<WarmResult> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    let attempt = 0
    while (attempt <= retries) {
      const result = await revealInHostCache(store, sessionID, messageID, bounded)
      if (result.found || result.aborted) return result
      // 可重试错误（如 Message unavailable / 超时）且未取消
      if (attempt < retries && !signal.aborted) {
        attempt += 1
        continue
      }
      return result
    }
    return { found: false, loadMoreCalls: 0, aborted: signal.aborted }
  }

  return {
    reveal(sessionID: string, messageID: string, signal: AbortSignal): Promise<WarmResult> {
      const key = keyOf(sessionID, messageID)
      const shared = inflight.get(key)
      if (shared) return shared // 请求复用
      const controller = new AbortController()
      const relay = () => controller.abort()
      if (signal.aborted) relay()
      else signal.addEventListener("abort", relay, { once: true })
      controllers.set(key, controller)
      const promise = run(sessionID, messageID, controller.signal).finally(() => {
        signal.removeEventListener("abort", relay)
        inflight.delete(key)
        controllers.delete(key)
      })
      inflight.set(key, promise)
      return promise
    },
    cancel(sessionID?: string): void {
      for (const [key, controller] of controllers) {
        if (!sessionID || key.startsWith(`${sessionID}::`)) controller.abort()
      }
    },
    inflightCount(): number {
      return inflight.size
    },
  }
}
