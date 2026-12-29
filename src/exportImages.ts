import type { PDFDocumentProxy, OPS } from 'pdfjs-dist'
import type { Box, Paper } from './document.ts'
import { sentences, type Sentence } from './sentences.ts'
import { isMath, plan, type ExportPage, type Options, type Sheet } from './exportMarkdown.ts'

export async function inspectPages(
  doc: PDFDocumentProxy,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const pages: Sheet<Sentence>[] = []
  const prior = new Map<string, Sentence>()
  for (let i = 1; i <= doc.numPages; i++) {
    signal.throwIfAborted()
    progress(i)
    // A corrupted text layer may still render correctly. Keep its page and link in the export.
    const rows = await sentences(doc, i).catch(() => [])
    signal.throwIfAborted()
    pages.push({ rows, unreadable: rows.length === 0 })
    for (const row of rows) {
      const prev = prior.get(row.key)
      if (!prev || (row.other && !prev.other)) prior.set(row.key, row)
    }
  }
  // A single-row page may only acquire its full sentence when the next page is inspected.
  for (const page of pages)
    page.rows = page.rows.map((r) => {
      const complete = prior.get(r.key)!
      return r.text === complete.text ? r : { ...r, text: complete.text }
    })
  return pages
}

type CanvasFactory = () => HTMLCanvasElement
const full = { x: 0, y: 0, w: 1, h: 1 }
function crop(page: HTMLCanvasElement, boxes: Box[], create: CanvasFactory) {
  const out = create()
  let left = 1,
    top = 1,
    right = 0,
    bottom = 0
  for (const b of boxes) {
    left = Math.min(left, b.x)
    top = Math.min(top, b.y)
    right = Math.max(right, b.x + b.w)
    bottom = Math.max(bottom, b.y + b.h)
  }
  const x = Math.max(0, Math.floor((left - 0.008) * page.width))
  const y = Math.max(0, Math.floor((top - 0.008) * page.height))
  const width = Math.min(page.width, Math.ceil((right + 0.008) * page.width)) - x
  const height = Math.min(page.height, Math.ceil((bottom + 0.008) * page.height)) - y
  if (!(width > 0 && height > 0)) throw Error('无法提取 PDF 选区')
  out.width = width
  out.height = height
  try {
    out.getContext('2d')!.drawImage(page, -x, -y)
    const png = out.toDataURL('image/png')
    if (!png.startsWith('data:image/png;base64,')) throw Error('无法生成 PNG 图片')
    return png.slice('data:image/png;base64,'.length)
  } finally {
    out.width = out.height = 0
  }
}

// PDF.js records three corners of each painted image in normalized viewport coordinates.
function regions(points?: ArrayLike<number> | null) {
  const result: Box[] = []
  if (!points) return result
  for (let i = 0; i + 5 < points.length; i += 6) {
    const a = points[i]!,
      b = points[i + 1]!,
      c = points[i + 2]!,
      d = points[i + 3]!
    const e = points[i + 4]!,
      f = points[i + 5]!
    const x = Math.max(0, Math.min(a, c, e, c + e - a))
    const y = Math.max(0, Math.min(b, d, f, d + f - b))
    const w = Math.min(1, Math.max(a, c, e, c + e - a)) - x
    const h = Math.min(1, Math.max(b, d, f, d + f - b)) - y
    if (w * h > 0.002 && w > 0 && h > 0) result.push({ x, y, w, h })
  }
  return result
}

export async function exportPages(
  doc: PDFDocumentProxy,
  paper: Paper,
  sheets: Sheet<Sentence>[],
  options: Options,
  ops: typeof OPS,
  signal: AbortSignal,
  progress: (n: number) => void,
  create: CanvasFactory = () => document.createElement('canvas'),
) {
  const result: ExportPage[] = []
  const imageOps = new Set([
    ops.paintImageXObject,
    ops.paintInlineImageXObject,
    ops.paintImageMaskXObject,
    ops.paintImageXObjectRepeat,
    ops.paintInlineImageXObjectGroup,
    ops.paintImageMaskXObjectGroup,
    ops.paintImageMaskXObjectRepeat,
  ])
  let size = 0
  for (const sheet of plan(paper, sheets, options).sheets) {
    const { number, rows, marks } = sheet
    signal.throwIfAborted()
    progress(number)
    const source = sheets[number - 1]!
    const page: ExportPage = {
      rows: source.rows.map(({ key, group, kind, text }) => ({ key, group, kind, text })),
      unreadable: source.unreadable,
      images: [],
    }
    result.push(page)
    const equations = rows.filter((r) => r.formula && !isMath(r.text))
    const captures = marks.filter((m) => m.image && m.boxes.length)
    const visuals = options.visuals && !sheet.hiddenReferences
    if (!visuals && !equations.length && !captures.length) continue
    const pdf = await doc.getPage(number)
    let hasImage = false,
      complex = false
    if (visuals) {
      const { fnArray } = await pdf.getOperatorList({ annotationMode: 0 })
      hasImage = fnArray.some((op: number) => imageOps.has(op))
      // Vector plots and tables can consist of paths and text with no embedded bitmap.
      const paths = fnArray.reduce((n: number, op: number) => n + Number(op === ops.constructPath), 0)
      complex = sheet.unreadable || paths >= 15 || rows.some((r) => /^(?:table\b|表\s*\d)/i.test(r.text))
    }
    const captions = rows.filter((r) => r.figure)
    if (!hasImage && !complex && !captions.length && !equations.length && !captures.length) continue
    const canvas = create()
    const view = pdf.getViewport({ scale: 1 })
    const viewport = pdf.getViewport({ scale: Math.min(3, 2304 / Math.max(view.width, view.height)) })
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    signal.throwIfAborted()
    const task = pdf.render({ canvas, viewport, annotationMode: 0, recordImages: hasImage })
    const cancel = () => task.cancel()
    signal.addEventListener('abort', cancel)
    try {
      await task.promise
      if (visuals && (hasImage || complex || captions.length)) {
        const areas = regions(pdf.imageCoordinates)
        // Use the original page when a multi-panel figure, vector labels or table would be split.
        const boxes = !complex && areas.length === 1 && captions.length <= 1 ? areas : [full]
        page.images.push({ kind: 'visual', key: 'visual', data: crop(canvas, boxes, create) })
      }
      for (const r of equations)
        page.images.push({ kind: 'formula', key: r.key, data: crop(canvas, r.boxes, create) })
      for (const m of captures)
        page.images.push({ kind: 'mark', key: m.id, data: crop(canvas, m.boxes, create) })
      for (const img of page.images) size += img.data.length
      if (size > 128 * 1024 * 1024) throw Error('图片总量过大，请减少导出图片后重试')
    } finally {
      signal.removeEventListener('abort', cancel)
      canvas.width = canvas.height = 0
    }
  }
  return result
}
