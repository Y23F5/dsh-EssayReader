import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Anchor, Box } from './document.ts'

// Preserve PDF text order. Split on changes of column, baseline spacing and indentation.
export async function paragraphs(doc: PDFDocumentProxy, page: number) {
  const pdfPage = await doc.getPage(page)
  const { items } = await pdfPage.getTextContent()
  const view = pdfPage.getViewport({ scale: 1 })
  const rows: Array<Box & { text: string }> = []
  for (const item of items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [a, b] = view.convertToViewportPoint(item.transform[4], item.transform[5])
    if (a === undefined || b === undefined) continue
    const x = Math.max(0, a / view.width),
      h = (item.height || 10) / view.height
    const y = Math.max(0, b / view.height - h * 0.85),
      w = Math.min(1 - x, item.width / view.width)
    if (x >= 1 || y >= 1 || w <= 0 || h <= 0 || h > 1) continue
    const last = rows.at(-1)
    const gap = last ? x - last.x - last.w : 0
    if (last && Math.abs(y - last.y) < h * 0.45 && gap < 0.033 && gap > -0.015) {
      last.text += (gap > 0.002 ? ' ' : '') + item.str
      last.w = Math.max(last.w, x + w - last.x)
    } else rows.push({ x, y, w, h, text: item.str })
  }
  const groups: Anchor[] = []
  for (const { text, ...box } of rows) {
    const current = groups.at(-1),
      last = current?.boxes.at(-1)
    if (
      current &&
      last &&
      Math.abs(last.x - box.x) < 0.065 &&
      box.y > last.y &&
      box.y - last.y < 1.72 * last.h &&
      Math.abs(last.h - box.h) < last.h * 0.25 &&
      !(box.x - last.x > 0.012 && /[.?!]$/.test(current.text)) &&
      current.text.length < 1400
    ) {
      current.text =
        current.text.endsWith('-') && /^[a-z]/.test(text)
          ? current.text.slice(0, -1) + text
          : current.text + ' ' + text
      current.boxes.push(box)
    } else groups.push({ text, boxes: [box], page })
  }
  return groups
}
