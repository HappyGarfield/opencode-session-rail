// T1.4 / T1.7 探针：全量用户轮次目录
// 依据 030 §4.3、K-6/K-7：全量目录走 SDK 分页 client.message.list({type:"user",...})，
// 不使用 data.session.message.list(id) 做全量/类型过滤。
import { railLog, errorInfo } from "./debug-log"

export type Turn = { id: string; created: number; preview: string; excerpt?: string }

type TextMessage = { text?: string; parts?: Array<{ type?: string; text?: string }> }

/** 提取并折叠正文空白（preview / excerpt 共用，避免重复解析 parts）。 */
function rawTextOf(message: TextMessage): string {
  let raw = message.text ?? ""
  if (!raw && message.parts) {
    raw = message.parts
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text as string)
      .join(" ")
  }
  return raw.replace(/\s+/g, " ").trim()
}

/** 轻量摘要：正文折叠空白后截断到 24 字符（030 §4.3 / Q2）。 */
export function previewOf(message: TextMessage): string {
  return rawTextOf(message).slice(0, 24)
}

/** 悬停详情：正文折叠空白后截断到 150 字符（210 设计方案）。 */
export function excerptOf(message: TextMessage): string {
  return rawTextOf(message).slice(0, 150)
}

/**
 * 单条消息的宽松形状：2.4.3 的 message.list 既可能返回扁平结构（id/text/time 在顶层），
 * 也可能返回带 `info` 包装的结构（id/text/time 在 info 内、正文在 parts 内）。两种都要兼容，
 * 否则会抽出 undefined 的 id —— 表现为右侧横杠点击时 messageID 丢失、跳转拼出 `message-undefined`。
 */
export type RawMessage = {
  id?: string
  type?: string
  text?: string
  time?: { created?: number }
  parts?: Array<{ type?: string; text?: string }>
  info?: {
    id?: string
    role?: string
    type?: string
    text?: string
    time?: { created?: number }
  }
}

// 2.4.3 的 OpenCodeClient（make() 返回值）顶层直接暴露 message/session 等分组，
// 没有 api 这一层；调用方传入的 client 里 message.list 本身就是 API。
export type MessageListClient = {
  message: {
    list(
      input: { sessionID: string; type: "user"; limit: number; cursor?: string },
      options: { signal: AbortSignal },
    ): Promise<{ data: RawMessage[]; cursor: { next?: string } }>
  }
}

/** 把一条原始消息规范化为轮次；不是 user 或无有效 id 时返回 undefined。 */
export function toTurn(message: RawMessage): Turn | undefined {
  const info = message.info ?? {}
  const id = message.id ?? info.id
  const type = message.type ?? info.type ?? info.role
  if (type && type !== "user") return undefined
  if (!id) return undefined
  const created = message.time?.created ?? info.time?.created ?? 0
  const text = message.text ?? info.text
  const body = { text, parts: message.parts }
  const preview = previewOf(body)
  const excerpt = excerptOf(body)
  return { id, created, preview, excerpt }
}

export type PageLog = { page: number; count: number; cursor: string | undefined }

/**
 * 分页拉取全部用户轮次目录。返回 rows 与逐页日志（供 T1.4 探针记录）。
 * 纯函数式，注入 client 便于单元测试。
 */
export async function listAllUserTurns(
  client: MessageListClient,
  sessionID: string,
  signal: AbortSignal,
): Promise<{ rows: Turn[]; pages: PageLog[]; elapsedMs: number }> {
  const started = Date.now()
  const rows: Turn[] = []
  const pages: PageLog[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  let page = 0
  railLog("L02p-start", { sessionID, event: "listAllUserTurns begin", limit: 200, signalAborted: signal.aborted })
  try {
    do {
      const pageStarted = Date.now()
      railLog("L02p-req", { sessionID, event: "catalog page request", page: page + 1, cursor: cursor ?? null, signalAborted: signal.aborted })
      const response = await client.message.list(
        { sessionID, type: "user", limit: 200, cursor },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) },
      )
      page += 1
      let added = 0
      let skippedNoTurn = 0
      let skippedDup = 0
      for (const message of response.data) {
        const turn = toTurn(message)
        if (!turn) { skippedNoTurn += 1; continue }
        if (seen.has(turn.id)) { skippedDup += 1; continue }
        seen.add(turn.id)
        rows.push(turn)
        added += 1
      }
      cursor = response.cursor.next ?? undefined
      pages.push({ page, count: added, cursor })
      railLog("L02p", {
        sessionID, event: "catalog page done", page,
        rawCount: response.data?.length ?? null, added, skippedNoTurn, skippedDup,
        totalRows: rows.length, nextCursor: cursor ?? null,
        firstRawKeys: response.data?.[0] && typeof response.data[0] === "object" ? Object.keys(response.data[0] as object).slice(0, 16) : null,
        firstTurnId: rows[0]?.id ?? null,
        pageElapsedMs: Date.now() - pageStarted, elapsedMs: Date.now() - started,
      })
    } while (cursor)
    railLog("L02p-end", { sessionID, event: "listAllUserTurns done", pages: pages.length, rows: rows.length, elapsedMs: Date.now() - started })
    return { rows, pages, elapsedMs: Date.now() - started }
  } catch (error) {
    railLog("L02p-err", { sessionID, event: "listAllUserTurns threw", page, rows: rows.length, elapsedMs: Date.now() - started, ...errorInfo(error) })
    throw error
  }
}

/**
 * T2.2：目录 LRU 缓存（030 §4.3 / §3.3）
 * - 最多 maxSessions 个会话，合计最多 maxTotal 条轻量预览；
 * - Map 插入顺序即 LRU 顺序：命中移到末尾，超限淘汰最旧会话；
 * - merge 做增量补齐（按 id 去重，保持时间/顺序）。
 */
export class CatalogLRU {
  private map = new Map<string, Turn[]>()
  constructor(
    private readonly maxSessions = 8,
    private readonly maxTotal = 16000,
  ) {}

  has(id: string): boolean {
    return this.map.has(id)
  }

  get(id: string): Turn[] | undefined {
    const value = this.map.get(id)
    if (value) {
      this.map.delete(id)
      this.map.set(id, value) // touch：命中即移到末尾（最新）
    }
    return value
  }

  set(id: string, turns: Turn[]): void {
    if (this.map.has(id)) this.map.delete(id)
    this.map.set(id, turns)
    this.evict()
  }

  private evict(): void {
    while (this.map.size > this.maxSessions || this.totalCount > this.maxTotal) {
      const oldest = this.map.keys().next().value
      if (oldest === undefined) break
      this.map.delete(oldest)
    }
  }

  get size(): number {
    return this.map.size
  }

  get totalCount(): number {
    let n = 0
    for (const value of this.map.values()) n += value.length
    return n
  }

  clear(): void {
    this.map.clear()
  }

  /** legacy/probe-only：仅单测使用；生产增量补齐走 insertFreshTurns（按 created 插入正确位置） */
  static merge(existing: Turn[], incoming: Turn[]): Turn[] {
    const seen = new Set(existing.map((t) => t.id))
    const out = existing.slice()
    for (const turn of incoming) {
      if (seen.has(turn.id)) continue
      seen.add(turn.id)
      out.push(turn)
    }
    return out
  }
}

/**
 * 把增量发现的新轮次插入目录的正确位置。
 * 目录 turns() 保持 SDK 返回顺序（created 降序：新→旧），displayTurns() 反转后「新的在下面」。
 * CatalogLRU.merge 一律 append 到末尾（最旧端），会把新对话显示到列表最上面；这里按 created
 * 降序定位插入点，保证新对话在反转后出现在底部。created=0（toTurn 兜底）视为最新。
 * 按 id 去重；existing 的相对顺序不变；纯函数便于单测。
 */
export function insertFreshTurns(existing: Turn[], fresh: Turn[]): Turn[] {
  if (!fresh.length) return existing.slice()
  const seen = new Set(existing.map((t) => t.id))
  const unique = fresh.filter((t) => {
    if (seen.has(t.id)) return false
    seen.add(t.id)
    return true
  })
  if (!unique.length) return existing.slice()
  // 新→旧排列 fresh（created=0 视为最新），逐条按 created 找到第一个更小的位置插入
  const key = (t: Turn) => t.created || Number.MAX_SAFE_INTEGER
  const ordered = unique.slice().sort((a, b) => key(b) - key(a))
  const out = existing.slice()
  for (const turn of ordered) {
    let at = turn.created ? out.length : 0
    if (turn.created) {
      for (let i = 0; i < out.length; i++) {
        if (out[i].created < turn.created) { at = i; break }
      }
    }
    out.splice(at, 0, turn)
  }
  return out
}
