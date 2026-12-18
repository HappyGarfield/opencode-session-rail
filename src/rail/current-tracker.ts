// T1.7 辅助：当前轮次检测算法（030 §4.6 / K-9）
// 复刻官方 promptInView：视口顶部 +100px 处最靠上的用户消息行。

export type MessageRow = {
  id: string
  rect: { top: number }
}

export function computeCurrentFromRows(
  rows: MessageRow[],
  scrollerBox: { top: number },
  offset = 100,
): string | undefined {
  const line = scrollerBox.top + offset
  let current: string | undefined
  for (const row of rows) {
    if (row.rect.top <= line) current = row.id
    else break
  }
  return current
}

/**
 * T2.7：从起始元素向上查找可滚动容器（030 §4.6 / §5.3，非 shadow DOM）。
 * 判定顺序：overflowY 为 auto/scroll/overlay 优先；否则 scrollHeight > clientHeight。
 */
export function findScrollContainer(start: Element | null | undefined): HTMLElement | undefined {
  let el = start as HTMLElement | null
  while (el) {
    if (typeof getComputedStyle === "function") {
      const overflowY = getComputedStyle(el).overflowY
      if (/(auto|scroll|overlay)/.test(overflowY)) return el
    }
    if (el.scrollHeight > el.clientHeight + 1) return el
    el = el.parentElement
  }
  return undefined
}

/** T2.7：后台窗口（隐藏/未聚焦）跳过计算，零开销（030 §4.6） */
export function isBackground(doc: {
  hidden?: boolean
  visibilityState?: string
  hasFocus?: () => boolean
}): boolean {
  if (doc.hidden === true) return true
  if (doc.visibilityState === "hidden") return true
  if (typeof doc.hasFocus === "function" && !doc.hasFocus()) return true
  return false
}

/** T2.7：从 DOM 行元素集合读取 [data-message-id] + rect（供 computeCurrentFromRows 消费） */
export function readRowsFromDOM(
  scroller: { querySelectorAll(sel: string): ArrayLike<Element> },
): MessageRow[] {
  const rows: MessageRow[] = []
  const nodes = scroller.querySelectorAll("[data-message-id]")
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i] as HTMLElement
    const id = el.getAttribute("data-message-id")
    if (!id) continue
    rows.push({ id, rect: { top: el.getBoundingClientRect().top } })
  }
  return rows
}
