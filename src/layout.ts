import type { Box } from './document.ts'
import type { Sentence } from './sentences.ts'

export const full = { x: 0, y: 0, w: 1, h: 1 }
export const right = (b: Box) => b.x + b.w
export const bottom = (b: Box) => b.y + b.h
export function bounds(boxes: Box[]): Box {
  let x = 1,
    y = 1,
    r = 0,
    d = 0
  for (const b of boxes) {
    x = Math.min(x, b.x)
    y = Math.min(y, b.y)
    r = Math.max(r, right(b))
    d = Math.max(d, bottom(b))
  }
  return { x, y, w: r - x, h: d - y }
}
export function contains(b: Box, item: Box) {
  const x = item.x + item.w / 2,
    y = item.y + item.h / 2
  return x >= b.x && x <= right(b) && y >= b.y && y <= bottom(b)
}
const table = /^(?:table\s|表\s*\d)/i
const label = /^(?:(?:fig(?:ure)?\.?|table)\s+(?:[A-Z]?\d+|[IVX]+)[.:]|[图表]\s*\d+[.：\s])/i
export const isCaption = (text: string) => label.test(text)
export const isTable = (text: string) => table.test(text)
const number = /\(\d+[a-z]?\)$/
const prose = (r: Sentence) =>
  !!r.role ||
  r.kind === 'heading' ||
  (r.kind === 'body' &&
    (r.text.length > 68 || (/[a-z]{3,}\s+[a-z]{2,}\s+[a-z]+/i.test(r.text) && /[.!?:]$/.test(r.text))))

function gutterOf(rows: Sentence[]) {
  const boxes = rows.filter(prose).flatMap((r) => r.boxes)
  if (boxes.some((b) => b.w > 0.53)) return 0
  const l = boxes.filter((b) => b.w > 0.29 && right(b) < 0.53).map(right)
  const r = boxes.filter((b) => b.w > 0.29 && b.x > 0.46).map((b) => b.x)
  if (!l.length || !r.length) return 0
  return (Math.max(...l) + Math.min(...r)) / 2
}

// Caption boundaries are computed before translation, so labels inside the plot
// and individual numeric cells stay in the illustration in every reading mode.
export function arrange(input: Sentence[]) {
  if (!input.some((r) => r.kind === 'caption' || r.kind === 'formula')) return input
  const gutter = gutterOf(input)
  const boxes = new Map(input.map((r) => [r, bounds(r.boxes)]))
  function column(b: Box) {
    if (!gutter) return { x: 0, w: 1 }
    if (right(b) < gutter + 0.002 && b.x < 0.42) return { x: 0, w: gutter }
    if (b.x >= gutter - 0.002 && right(b) > 0.56) return { x: gutter, w: 1 - gutter }
    return { x: 0, w: 1 }
  }
  const captions = new Map<string, Sentence[]>()
  for (const row of input)
    if (row.kind === 'caption') {
      const group = captions.get(row.group) ?? []
      group.push(row)
      captions.set(row.group, group)
    }
  const covered = new Set<Sentence>()
  for (const group of captions.values()) {
    const first = group[0]!
    const caption = bounds(group.flatMap((r) => r.boxes))
    const below = isTable(first.text)
    const lane = column(caption)
    let y = below ? bottom(caption) + 0.001 : 0.04,
      end = below ? 0.956 : caption.y - 0.001
    for (const r of input) {
      if (
        r.group === first.group ||
        (r.kind !== 'caption' && !prose(r) && !number.test(r.text) && (below || !/[.?!。]$/.test(r.text)))
      )
        continue
      for (const b of r.boxes) {
        if (right(b) <= lane.x || b.x >= lane.x + lane.w) continue
        if (!below && bottom(b) <= caption.y) y = Math.max(y, bottom(b) + 0.002)
        if (below && b.y >= bottom(caption)) end = Math.min(end, b.y - 0.002)
      }
    }
    const area = { ...lane, y, h: end - y }
    if (area.h < 0.012) continue
    const inside = input.filter((r) => r.kind !== 'caption' && r.boxes.every((b) => contains(area, b)))
    // A heading below a table can be separated by a large blank band.
    if (below) {
      const cells = inside.slice().sort((a, b) => boxes.get(a)!.y - boxes.get(b)!.y)
      let last = y
      for (const cell of cells) {
        const b = boxes.get(cell)!
        if (b.y - last > 0.036) break
        last = Math.max(last, bottom(b))
      }
      if (last > y) area.h = Math.min(area.h, last + 0.009 - y)
    }
    if (!below)
      for (const prior of captions.values()) {
        const region = prior[0]?.illustration
        if (
          region &&
          isTable(prior[0]!.text) &&
          bottom(region) < end &&
          region.x < lane.x + lane.w &&
          right(region) > lane.x
        ) {
          area.y = Math.max(area.y, bottom(region))
          area.h = end - area.y
        }
      }
    if (area.h < 0.012) continue
    first.illustration = area
    const tabular = below && inside.some((r) => /[0-9]+[.,]?[0-9]*|[✓✕]/.test(r.text))
    for (const r of inside) {
      if (prose(r) || !r.boxes.every((b) => contains(area, b))) continue
      // A short contact line can otherwise be mistaken for a plot label.
      if (!below && first.page === 1 && r.text.length < 54 && /@[^\s]+\./.test(r.text)) {
        const b = boxes.get(r)!
        if (b.y < 0.4 && b.y - area.y < 0.025 && bottom(b) < end - 0.02) {
          area.y = bottom(b) + 0.003
          area.h = end - area.y
          covered.add(r)
          continue
        }
      }
      if (below ? tabular && !/[!?。]$/.test(r.text) : !/[.?!。]$/.test(r.text) && r.text.length < 54)
        covered.add(r)
    }
  }
  const rows = input.filter((r) => !covered.has(r))
  // A multi-line equation can have its sub/superscripts emitted as separate
  // text runs. Fold the adjacent pieces into the numbered equation.
  const output: Sentence[] = []
  for (const row of rows) {
    if (row.kind !== 'formula' || !number.test(row.text)) {
      output.push(row)
      continue
    }
    const parts = [row]
    let b = boxes.get(row)!
    for (let p = output.at(-1); p; p = output.at(-1)) {
      const prev = boxes.get(p)!
      if (
        prose(p) ||
        p.kind === 'caption' ||
        number.test(p.text) ||
        p.other ||
        prev.y > bottom(b) + 0.002 ||
        b.y - bottom(prev) > 0.007 ||
        (right(prev) < gutter && b.x >= gutter) ||
        (prev.x >= gutter && right(b) < gutter) ||
        /^[A-Za-z]{3,}[,:.]?$/.test(p.text) ||
        /[.:]$/.test(p.text)
      )
        break
      output.pop()
      parts.unshift(p)
      b = bounds([b, prev])
    }
    if (parts.length > 1) {
      row.boxes = parts.flatMap((p) => p.boxes)
      row.runs = parts.flatMap((p) => p.runs)
      row.text = parts.map((p) => p.text).join(' ')
    }
    output.push(row)
  }
  for (const row of output) {
    if (row.kind !== 'formula') continue
    const b = bounds(row.boxes)
    if (!number.test(row.text) && b.w > 0.05) continue
    const lane = column(b)
    let y = Math.max(0, b.y - 0.016),
      end = Math.min(1, bottom(b) + 0.016)
    for (const r of output)
      if (r !== row)
        for (const item of r.boxes) {
          if (right(item) <= lane.x || item.x >= lane.x + lane.w) continue
          if (bottom(item) <= b.y) y = Math.max(y, (b.y + bottom(item)) / 2)
          if (item.y >= bottom(b)) end = Math.min(end, (bottom(b) + item.y) / 2)
        }
    const id = row.boxes.at(-1)!
    if (number.test(row.text)) y = Math.max(y, Math.min(b.y, id.y - 0.012))
    row.illustration = { ...lane, y, h: end - y }
  }
  return output
}
