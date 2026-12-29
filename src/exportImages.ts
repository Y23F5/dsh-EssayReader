import type { PDFDocumentProxy, OPS } from 'pdfjs-dist'
import { bounds, contains, full, isTable, isCaption } from './layout.ts'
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
export function crop(page: HTMLCanvasElement, boxes: Box[], create: CanvasFactory) {
  const out = create()
  const { x: left, y: top, w, h } = bounds(boxes)
  const x = Math.floor(left * page.width),
    y = Math.floor(top * page.height)
  const width = Math.min(page.width, Math.ceil((left + w) * page.width)) - x
  const height = Math.min(page.height, Math.ceil((top + h) * page.height)) - y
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

export type Visual = {
  key: string
  kind: 'visual' | 'formula'
  box: Box
  label: string
  data: string
  after: boolean
  page: number
}

const factory = () => document.createElement('canvas')
function pad(b: Box, delta = 0.005) {
  const x = Math.max(0, b.x - delta),
    y = Math.max(0, b.y - delta)
  return { x, y, w: Math.min(1, b.x + b.w + delta) - x, h: Math.min(1, b.y + b.h + delta) - y }
}

// Trim the actual painted content, including vector strokes and glyphs omitted
// from the text layer. The search area is bounded by the column and adjacent text.
function ink(canvas: HTMLCanvasElement, area: Box, formula: boolean) {
  const x = Math.ceil(canvas.width * area.x)
  let y = Math.ceil(canvas.height * area.y)
  const w = Math.floor((area.x + area.w) * canvas.width) - x,
    h = Math.floor((area.y + area.h) * canvas.height) - y
  if (w <= 0 || h <= 0) return
  const ctx = canvas.getContext('2d')!
  let end = y + h
  if (formula) {
    // Font metrics can cut through an integral or a descender. Snap the two
    // boundaries to the nearest whitespace between actually painted lines.
    function gap(edge: number) {
      const span = Math.round(canvas.height * 0.012)
      const from = Math.max(0, edge - span),
        to = Math.min(canvas.height, edge + span)
      const pixels = ctx.getImageData(x, from, w, to - from).data
      for (let d = 0; d <= span; d++)
        for (const line of [edge - d, edge + d]) {
          if (line < from || line >= to) continue
          let blank = true
          for (let i = (line - from) * w * 4; i < (line - from + 1) * w * 4; i += 4)
            if (pixels[i]! < 230) {
              blank = false
              break
            }
          if (blank) return line
        }
      return edge
    }
    y = gap(y)
    end = gap(end)
    if (end <= y) return
  }
  const { data } = ctx.getImageData(x, y, w, end - y)
  let left = w,
    top = h,
    right = -1,
    bottom = -1
  for (let j = 0; j < end - y; j++)
    for (let i = 0; i < w; i++) {
      const k = (j * w + i) * 4
      if (data[k + 3]! < 32 || (data[k]! > 230 && data[k + 1]! > 230 && data[k + 2]! > 230)) continue
      left = Math.min(left, i)
      right = Math.max(right, i)
      top = Math.min(top, j)
      bottom = j
    }
  if (right < left) return
  const b = {
    x: (x + left) / canvas.width,
    y: (y + top) / canvas.height,
    w: (right - left + 1) / canvas.width,
    h: (bottom - top + 1) / canvas.height,
  }
  return pad(b, formula ? 0.0014 : 0.004)
}

export async function renderSheet(
  doc: PDFDocumentProxy,
  page: number,
  signal: AbortSignal,
  create: CanvasFactory = factory,
) {
  const pdf = await doc.getPage(page)
  signal.throwIfAborted()
  const canvas = create()
  const view = pdf.getViewport({ scale: 1 })
  const viewport = pdf.getViewport({ scale: Math.min(3, 2304 / Math.max(view.width, view.height)) })
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const task = pdf.render({ canvas, viewport, annotationMode: 0, recordImages: true })
  const cancel = () => task.cancel()
  signal.addEventListener('abort', cancel)
  try {
    await task.promise
    signal.throwIfAborted()
    return { canvas, areas: regions(pdf.imageCoordinates) }
  } catch (error) {
    canvas.width = canvas.height = 0
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

export async function illustrations(
  doc: PDFDocumentProxy,
  number: number,
  rows: Sentence[],
  paper: Pick<Paper, 'clips'>,
  ops: typeof OPS,
  signal: AbortSignal,
  create: CanvasFactory = factory,
  options = { visuals: true, formulas: true },
  captures: Paper['marks'] = [],
) {
  signal.throwIfAborted()
  const figures = rows.filter(
    (r, i) => r.kind === 'caption' && isCaption(r.text) && rows[i - 1]?.group !== r.group,
  )
  const equations = options.formulas ? rows.filter((r) => r.kind === 'formula') : []
  const clips = paper.clips?.filter((c) => c.page === number) ?? []
  let graphics = false
  if (options.visuals && rows.length && !figures.length) {
    const list = await (await doc.getPage(number)).getOperatorList({ annotationMode: 0 })
    const images = new Set<number>([
      ops.paintImageXObject,
      ops.paintInlineImageXObject,
      ops.paintImageMaskXObject,
      ops.paintImageXObjectRepeat,
      ops.paintInlineImageXObjectGroup,
      ops.paintImageMaskXObjectGroup,
      ops.paintImageMaskXObjectRepeat,
    ])
    let paths = 0
    graphics = list.fnArray.some((n: number) => images.has(n) || (n === ops.constructPath && ++paths >= 15))
  }
  const visuals: Visual[] = []
  const marks: ExportPage['images'] = []
  if (
    !captures.length &&
    !equations.length &&
    !(options.visuals && (!rows.length || graphics || figures.length || clips.length))
  )
    return { visuals, marks }
  const { canvas, areas } = await renderSheet(doc, number, signal, create)
  try {
    const add = (kind: Visual['kind'], key: string, initial: Box, label: string, after = false) => {
      const box = clips.find((c) => c.key === key)?.box ?? initial
      visuals.push({ kind, key, page: number, label, after, box, data: crop(canvas, [box], create) })
    }
    if (options.visuals) {
      if (figures.some((r) => !r.boxes?.length)) {
        add('visual', 'visual', full, '原页')
      } else
        for (const row of figures) {
          const caption =
            row.text.match(/^(?:(?:fig(?:ure)?\.?|table)\s+[A-Z0-9]+|[图表]\s*\d+)/i)?.[0] ?? '图表'
          const area = row.illustration
          const inside = area ? areas.filter((b) => contains(area, b)) : []
          let box = area && ink(canvas, area, false)
          if (
            inside.length === 1 &&
            !isTable(row.text) &&
            (!box || box.w * box.h < inside[0]!.w * inside[0]!.h * 1.08)
          )
            box = pad(inside[0]!)
          if (!box || box.h < 0.01) box = inside.length ? pad(bounds(inside)) : full
          add('visual', row.key, box, caption, isTable(row.text))
        }
      if (!figures.length && (graphics || !rows.length)) {
        if (areas.length && rows.length) {
          const grouped = pad(bounds(areas))
          add('visual', 'visual', grouped, '插图')
        } else add('visual', 'visual', full, '原页')
      }
      for (const clip of clips)
        if (clip.key.startsWith('manual-')) add('visual', clip.key, clip.box, '手动裁图')
    }
    for (const row of equations) {
      const area = row.illustration
      const b = (area && ink(canvas, area, true)) ?? pad(bounds(row.boxes))
      const label = '公式' + (row.text.match(/\(\d+[a-z]?\)$/)?.[0] ?? '')
      add('formula', row.key, b, label)
    }
    for (const m of captures) marks.push({ kind: 'mark', key: m.id, data: crop(canvas, m.boxes, create) })
    return { visuals, marks }
  } finally {
    canvas.width = canvas.height = 0
  }
}

export async function exportPages(
  doc: PDFDocumentProxy,
  paper: Paper,
  sheets: Sheet<Sentence>[],
  options: Options,
  ops: typeof OPS,
  signal: AbortSignal,
  progress: (n: number) => void,
  create: CanvasFactory = factory,
) {
  const result: ExportPage[] = []
  let size = 0
  for (const sheet of plan(paper, sheets, options).sheets) {
    const { number, rows, marks } = sheet
    signal.throwIfAborted()
    progress(number)
    const source = sheets[number - 1]!
    const { visuals, marks: images } = await illustrations(
      doc,
      number,
      rows.filter((r) => !r.reference && !isMath(r.text)),
      paper,
      ops,
      signal,
      create,
      {
        visuals:
          options.visuals &&
          !sheet.hiddenReferences &&
          (sheet.unreadable ||
            rows.some((r) => !r.reference) ||
            !!paper.clips?.some((c) => c.page === number)),
        formulas: options.formulas,
      },
      marks.filter((m) => m.image && m.boxes.length),
    )
    const all = [...visuals.map(({ key, kind, data }) => ({ key, kind, data })), ...images]
    for (const img of all) size += img.data.length
    if (size > 128 * 1024 * 1024) throw Error('图片总量过大，请减少导出图片后重试')
    result.push({
      rows: source.rows.map(({ key, group, kind, text }) => ({ key, group, kind, text })),
      unreadable: source.unreadable,
      images: all,
    })
  }
  return result
}
