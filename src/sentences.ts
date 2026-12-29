import type { PDFDocumentProxy } from 'pdfjs-dist'
import { arrange, bottom, isCaption } from './layout.ts'
import type { Anchor, Box } from './document.ts'

// Offsets use the same UTF-16 indices as the PDF.js text layer and DOM Range.
export type Run = { item: number; start: number; end: number }
export type Sentence = Anchor & {
  illustration?: Box
  role?: 'title' | 'authors' | 'affiliation'
  raised?: [number, number][]
  key: string
  group: string
  runs: Run[]
  other?: { anchor: Anchor; runs: Run[] }
  kind: 'body' | 'heading' | 'caption' | 'formula' | 'selection'
}
type Piece = Box & { item: number; text: string }
type Line = Box & { parts: Piece[]; baseline: number }
type Block = { lines: Line[]; kind: Sentence['kind']; role?: Sentence['role'] }

const terminal = /[。！？]+[”’」』）】]*|[.!?]+["”’')\]]*(?=\s|$)/gu
const abbreviation =
  /(?:\b(?:figs?|eqs?|secs?|refs?|vol|vs|no|dr|mr|ms|mrs|prof|approx|cf|resp|incl|dept|chap|pp|tab|alg|supp|e\.g|i\.e|et\s+al))\.$/i

export function boundaries(text: string) {
  const result: Array<[number, number]> = []
  let start = 0
  function add(end: number) {
    const part = text.slice(start, end)
    const left = start + part.length - part.trimStart().length
    const right = start + part.trimEnd().length
    if (right > left) result.push([left, right])
    start = end
  }
  for (const mark of text.matchAll(terminal)) {
    const end = mark.index + mark[0].length
    const prefix = text.slice(start, end)
    if (mark[0] === '.' && end < text.length) {
      if (
        abbreviation.test(prefix) ||
        (/(?:\b[A-Z]\.\s*){1,3}$/.test(prefix) && /^\s+[A-Z][a-z]/.test(text.slice(end))) ||
        /^\s*(?:\d+\.)+\s*$/.test(prefix)
      )
        continue
      if (/\b(?:Fig(?:ure)?|Table|Algorithm)\s+\d+\.$/i.test(prefix)) continue
    }
    add(end)
  }
  add(text.length)
  return result
}

function makeLines(parts: Piece[]) {
  const lines: Line[] = []
  for (const p of parts) {
    const last = lines.at(-1)
    const baseline = p.y + 0.85 * p.h
    const gap = last ? p.x - last.x - last.w : 0
    if (
      last &&
      Math.abs(baseline - last.baseline) < 0.49 * Math.max(last.h, p.h) &&
      gap > -0.018 &&
      gap < 0.034
    ) {
      last.parts.push(p)
      const bottom = Math.max(last.y + last.h, p.y + p.h)
      last.y = Math.min(last.y, p.y)
      last.h = bottom - last.y
      last.w = Math.max(last.w, p.x + p.w - last.x)
    } else lines.push({ ...p, baseline, parts: [p] })
  }
  return lines
}

function blocksOf(lines: Line[]) {
  const blocks: Block[] = []
  for (const line of lines) {
    const raw = line.parts
      .map((p) => p.text)
      .join(' ')
      .trim()
    if ((line.y > 0.94 || line.y < 0.035) && /^\d{1,6}$/.test(raw)) continue
    const previous = blocks.at(-1)
    const prev = previous?.lines.at(-1)
    const formula =
      /^(?:\$\$[^$]+\$\$|\\\[.+\\\])$/.test(raw) ||
      (line.parts.length > 3 && raw.includes('=') && !/[A-Za-z]{6}/.test(raw)) ||
      (!/[A-Za-z]{4,}|[\p{Script=Han}]{2}/u.test(raw) &&
        (/[=∫∑∏⊙∇≤≥]/.test(raw) || line.parts.length > 3 || /^(?:\(\d+\)|[A-Za-z])$/.test(raw)))
    const heading = /^\d+(?:\.\d+)*\.?\s+[A-Z][^.!?]{1,85}$/.test(raw)
    const caption = isCaption(raw)
    if (
      formula &&
      previous?.kind === 'formula' &&
      prev &&
      Math.abs(prev.baseline - line.baseline) < 0.04 &&
      Math.abs(prev.x - line.x) < 0.36 &&
      !/\(\d+\)$/.test(prev.parts.at(-1)!.text)
    ) {
      previous.lines.push(line)
    } else if (
      previous &&
      prev &&
      !heading &&
      !caption &&
      previous.kind !== 'heading' &&
      Math.abs(prev.x - line.x) < 0.06 &&
      line.baseline > prev.baseline &&
      line.baseline - prev.baseline < Math.max(line.h, prev.h) * 1.62 &&
      Math.abs(line.h - prev.h) < prev.h * 0.39 &&
      !(line.x - prev.x > 0.014 && /[.?!。]$/.test(prev.parts.at(-1)!.text)) &&
      formula === (previous.kind === 'formula')
    ) {
      previous.lines.push(line)
    } else
      blocks.push({
        lines: [line],
        kind: formula ? 'formula' : heading ? 'heading' : caption ? 'caption' : 'body',
      })
  }
  // A caption at the top of the next column may interrupt a running sentence.
  for (let i = 1; i < blocks.length; i++) {
    const before = blocks[i - 1]!
    if (before.kind !== 'body') continue
    let j = i
    while (blocks[j]?.kind === 'caption') j++
    const after = blocks[j]
    if (after?.kind !== 'body') continue
    const end = before.lines.at(-1)!,
      begin = after.lines[0]!
    if (
      begin.x - end.x > 0.22 &&
      end.y > 0.68 &&
      !/[.?!:。]$/.test(end.parts.at(-1)!.text) &&
      /^[a-z]/.test(begin.parts[0]!.text)
    ) {
      before.lines.push(...after.lines)
      blocks.splice(j, 1)
    }
  }
  return blocks
}

function raised(part: Piece, line: Line) {
  return (
    part.h < line.h * 0.83 && part.y + part.h < line.y + line.h * 0.86 && /^[\d,*†‡§‖✉\s]+$/u.test(part.text)
  )
}

// Identify the title by contrast with the main text. Finish at the first
// non-byline block so numbered sections keep their normal heading style.
function frontMatter(blocks: Block[], lines: Line[]) {
  const sizes = lines
    .filter((l) => l.w > 0.22 && l.y > 0.3)
    .map((l) => l.h)
    .sort((a, b) => a - b)
  const body = sizes[Math.floor(sizes.length / 2)]
  if (!body) return
  const start = blocks.findIndex(
    ({ kind, lines: [line] }) =>
      kind === 'body' && line && line.y < 0.27 && line.h >= body * 1.23 && line.w > 0.24,
  )
  if (start < 0) return
  const title = blocks[start]!
  const size = title.lines[0]!.h
  title.role = 'title'
  let last = title
  for (const block of blocks.slice(start + 1)) {
    const line = block.lines[0]!
    const gap = line.y - bottom(last.lines.at(-1)!)
    if (line.y > 0.42 || gap > 0.048 || gap < -0.018 || block.kind === 'caption' || block.kind === 'formula')
      break
    const text = line.parts
      .map((p) => p.text)
      .join('')
      .trim()
    if (/^(?:abstract\b|keywords\b|introduction\b|摘要|关键词)/i.test(text) || text.includes('@')) break
    const marker = line.parts.find((p) => raised(p, line))
    if (
      marker === line.parts[0] ||
      /\b(?:university|institute|department|laboratory|school of)\b/i.test(text)
    ) {
      block.role = 'affiliation'
      block.kind = 'body'
    } else if (block.kind === 'heading' || last.role === 'affiliation') break
    else if (marker || (line.h >= body && /,|\band\b/i.test(text) && !/[.!?]$/.test(text)))
      block.role = 'authors'
    else if (last.role === 'title' && line.h >= size * 0.94) block.role = 'title'
    else break
    last = block
  }
}

function split(block: Block, page: number) {
  let text = ''
  const spans: Array<{ part: Piece; pos: number; end: number }> = []
  const markers: [number, number][] = []
  for (const line of block.lines) {
    let prev: Piece | undefined
    for (const part of line.parts) {
      const gap = prev ? part.x - prev.x - prev.w : Infinity
      if (!prev && /[a-z][-\u00ad]$/i.test(text) && /^[a-z]/.test(part.text)) {
        text = text.slice(0, -1)
        spans.at(-1)!.end--
      } else if (
        text &&
        gap > 0.0012 &&
        !/\s$/.test(text) &&
        !/^[\s,.;:!?)，。]/.test(part.text) &&
        !(/[\p{Script=Han}]$/u.test(text) && /^\p{Script=Han}/u.test(part.text))
      )
        text += ' '
      if (block.role && raised(part, line)) markers.push([text.length, text.length + part.text.length])
      spans.push({ part, pos: text.length, end: text.length + part.text.length })
      text += part.text
      prev = part
    }
  }
  const group = 'p' + page + 'b' + spans[0]!.part.item
  const cuts =
    block.kind === 'body' || block.kind === 'caption' ? boundaries(text) : [[0, text.length] as const]
  return cuts.map(([left, right]): Sentence => {
    const boxes: Box[] = []
    const runs: Run[] = []
    for (const { part, pos, end } of spans) {
      if (pos >= right || end <= left) continue
      const start = Math.max(0, left - pos)
      const stop = right >= end ? part.text.length : right - pos
      runs.push({ item: part.item, start, end: stop })
      boxes.push({
        x: part.x + (part.w * start) / part.text.length,
        y: part.y,
        w: (part.w * (stop - start)) / part.text.length,
        h: part.h,
      })
    }
    const head = runs[0]!
    return {
      key: 'p' + page + 'i' + head.item + 'c' + head.start,
      group,
      kind: block.kind,
      role: block.role,
      raised: markers.length
        ? markers.filter(([a, b]) => a >= left && b <= right).map(([a, b]) => [a - left, b - left])
        : undefined,
      page,
      runs,
      boxes,
      text: text.slice(left, right),
    }
  })
}

const cache = new WeakMap<PDFDocumentProxy, Map<number, Promise<Sentence[]>>>()
function single(doc: PDFDocumentProxy, page: number) {
  let pages = cache.get(doc)
  if (!pages) cache.set(doc, (pages = new Map()))
  const prior = pages.get(page)
  if (prior) return prior
  const pending = extract(doc, page).catch((error) => {
    pages.delete(page)
    throw error
  })
  pages.set(page, pending)
  return pending
}

async function extract(doc: PDFDocumentProxy, page: number) {
  const pdf = await doc.getPage(page)
  const { items } = await pdf.getTextContent()
  const view = pdf.getViewport({ scale: 1 })
  const parts: Piece[] = []
  let item = -1
  for (const t of items) {
    if (!('str' in t)) continue
    item++
    if (!t.str.trim()) continue
    const [a, b] = view.convertToViewportPoint(t.transform[4], t.transform[5])
    const x = Math.max(0, a! / view.width),
      h = (t.height || 10) / view.height
    const y = Math.max(0, b! / view.height - h * 0.85),
      w = Math.min(1 - x, t.width / view.width)
    if (x < 1 && y < 1 && w > 0 && h > 0 && h <= 1) parts.push({ text: t.str, item, x, y, w, h })
  }
  const lines = makeLines(parts)
  const blocks = blocksOf(lines)
  if (page === 1) frontMatter(blocks, lines)
  return arrange(blocks.flatMap((block) => split(block, page)))
}

// Both pages of a continued sentence resolve to the same translation key.
function joinPages(left: Sentence, right: Sentence, here: Sentence) {
  if (
    left.kind !== 'body' ||
    right.kind !== 'body' ||
    left.boxes.at(-1)!.y < 0.68 ||
    right.boxes[0]!.y > 0.32 ||
    /[.!?。！？:]["”’)]?$/.test(left.text) ||
    !/^[a-z]/.test(right.text)
  )
    return here
  const text = left.text.endsWith('-') ? left.text.slice(0, -1) + right.text : left.text + ' ' + right.text
  const peer = here === left ? right : left
  return { ...here, key: left.key, text, other: { anchor: sourceOf(peer), runs: peer.runs } }
}
export async function sentences(doc: PDFDocumentProxy, page: number) {
  const rows = (await single(doc, page)).slice()
  const first = rows[0],
    last = rows.at(-1)
  if (first && page > 1 && /^[a-z]/.test(first.text)) {
    const left = (await single(doc, page - 1)).at(-1)
    if (left) rows[0] = joinPages(left, first, first)
  }
  if (last && !rows.at(-1)?.other && page < doc.numPages && !/[.!?。！？:]$/.test(last.text)) {
    const next = (await single(doc, page + 1))[0]
    if (next) rows[rows.length - 1] = joinPages(last, next, last)
  }
  return rows
}

export function sourceOf({ page, text, boxes }: Anchor): Anchor {
  return { page, text, boxes }
}
