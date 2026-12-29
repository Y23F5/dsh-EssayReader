import { useEffect, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { markParts, type Anchor, type Box, type Mark } from './document.ts'
import { sentences, sourceOf, type Sentence } from './sentences.ts'

export type Match = { row: Sentence; from: 'pdf' | 'translation' | 'step' }
export type Reading = ReturnType<typeof useReading>

function overlaps(area: Box, b: Box) {
  return (
    Math.min(b.x + b.w, area.x + area.w) - Math.max(b.x, area.x) > Math.min(b.w, area.w) * 0.12 &&
    Math.min(b.y + b.h, area.y + area.h) - Math.max(b.y, area.y) > Math.min(b.h, area.h) * 0.45
  )
}

// Resolve clipped lines at the actual PDF.js glyph widths, including partial lines.
export function measureRows(rows: Sentence[], container: HTMLElement, divs: HTMLElement[]) {
  const bounds = container.closest<HTMLElement>('.er-page')!.getBoundingClientRect()
  const range = document.createRange()
  return rows.map((row) => {
    const boxes: Box[] = []
    for (const { item, start, end } of row.runs) {
      const leaf = divs[item]?.firstChild
      if (!leaf || leaf.nodeType !== Node.TEXT_NODE || end > (leaf.textContent?.length ?? 0)) return row
      range.setStart(leaf, start)
      range.setEnd(leaf, end)
      for (const r of range.getClientRects()) {
        const left = Math.max(bounds.left, r.left),
          top = Math.max(bounds.top, r.top)
        const w = Math.min(r.right, bounds.right) - left,
          h = Math.min(r.bottom, bounds.bottom) - top
        if (w <= 0 || h <= 0) continue
        const box = {
          x: (left - bounds.left) / bounds.width,
          y: (top - bounds.top) / bounds.height,
          w: w / bounds.width,
          h: h / bounds.height,
        }
        const last = boxes.at(-1)
        if (
          last &&
          Math.abs(last.y - box.y) < 0.45 * last.h &&
          box.x >= last.x &&
          box.x - last.x - last.w < 0.025
        ) {
          last.w = Math.max(last.w, box.x + box.w - last.x)
          const bottom = Math.max(last.y + last.h, box.y + box.h)
          last.y = Math.min(last.y, box.y)
          last.h = bottom - last.y
        } else boxes.push(box)
      }
    }
    return boxes.length ? { ...row, boxes } : row
  })
}

export function useReading(
  doc: PDFDocumentProxy | undefined,
  enabled: boolean,
  page: number,
  selected?: Anchor[],
) {
  const [hover, setHover] = useState<Match>()
  const [lock, pin] = useState<Match>()
  const [rows, show] = useState<Sentence[]>([])
  const [error, report] = useState('')
  const [loading, load] = useState(false)
  const [visible, setVisible] = useState(new Map<number, Sentence[]>())
  const focus = enabled ? (lock ?? hover) : undefined
  const current = focus?.row.page ?? page
  const displayPage = selected ? selected[0]!.page : current
  useEffect(() => {
    setHover(undefined)
    pin(undefined)
  }, [enabled, selected, doc])
  useEffect(() => {
    if (!enabled || !doc) return
    let disposed = false
    report('')
    load(true)
    async function read() {
      if (!selected) return sentences(doc!, displayPage)
      const groups = await Promise.all(
        selected.map(async (a) => {
          const all = visible.get(a.page) ?? (await sentences(doc!, a.page))
          return all.filter((s) => s.boxes.some((b) => a.boxes.some((m) => overlaps(m, b))))
        }),
      )
      return Array.from(new Map(groups.flat().map((s) => [s.key, s])).values())
    }
    void read()
      .then((value) => {
        if (!disposed) show(value)
      })
      .catch((e) => {
        if (!disposed) report(String(e))
      })
      .finally(() => {
        if (!disposed) load(false)
      })
    return () => {
      disposed = true
    }
  }, [doc, enabled, displayPage, selected])
  function measure(n: number, value: Sentence[] | undefined) {
    setVisible((old) => {
      if (!value && !old.has(n)) return old
      const next = new Map(old)
      if (value) next.set(n, value)
      else next.delete(n)
      return next
    })
  }
  function hit(n: number, x: number, y: number) {
    return visible
      .get(n)
      ?.find(
        (s) =>
          (!selected || rows.some((item) => item.key === s.key)) &&
          s.boxes.some((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h),
      )
  }
  function exact(row: Sentence) {
    return visible.get(row.page)?.find((s) => s.key === row.key) ?? row
  }
  function anchor(row: Sentence) {
    return sourceOf(exact(row))
  }
  function markFor(row: Sentence, marks: Mark[]) {
    const local = exact(row)
    return marks.find((m) =>
      markParts(m).some((part) => {
        if (part.image && row.kind !== 'formula') return false
        const area =
          part.page === row.page ? local : row.other?.anchor.page === part.page ? row.other.anchor : undefined
        return area && part.boxes.some((box) => area.boxes.some((b) => overlaps(box, b)))
      }),
    )
  }
  function point(row: Sentence | undefined, from: Match['from']) {
    if (!enabled || lock) return
    setHover((old) =>
      row
        ? old?.row === row && old.from === from
          ? old
          : { row, from }
        : old?.from === from
          ? undefined
          : old,
    )
  }
  function click(row: Sentence, from: Match['from']) {
    setHover(undefined)
    pin((old) => (old?.row.key === row.key ? undefined : { row, from }))
  }
  function clear() {
    setHover(undefined)
    pin(undefined)
  }
  useEffect(() => {
    if (!enabled || !lock) return
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !(e.target instanceof HTMLTextAreaElement)) clear()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [lock, enabled])
  return {
    displayPage,
    rows,
    visible,
    focus,
    lock,
    loading,
    error,
    enabled,
    measure,
    hit,
    anchor,
    markFor,
    point,
    click,
    clear,
  }
}
