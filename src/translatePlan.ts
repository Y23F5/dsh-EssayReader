import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Translation } from './document.ts'
import { sourceOf, sentences, type Sentence } from './sentences.ts'

export type Model = { provider: string; model: string; reasoningEffort?: string }
export type Job = {
  items: Sentence[]
  reuse: Translation[]
  route: Model
  auxiliary: boolean
  label: (model: Model) => string
}

export const batchSize = 16

// Look up the whole page even when the reading pane currently shows only a selection.
export async function collectPages(doc: PDFDocumentProxy, start: number, end: number, signal: AbortSignal) {
  const result = new Map<string, Sentence>()
  for (let page = start; page <= end; page++) {
    signal.throwIfAborted()
    const rows = await sentences(doc, page)
    signal.throwIfAborted()
    for (const row of rows) {
      if (row.kind === 'formula') continue
      const prior = result.get(row.key)
      if (!prior || (row.other && !prior.other)) result.set(row.key, row)
    }
  }
  return [...result.values()]
}

export function planTranslation(
  rows: Sentence[],
  records: Map<string, Translation>,
  skip: boolean,
  protect: boolean,
) {
  const items: Sentence[] = []
  let personal = 0
  let translated = 0
  for (const row of rows) {
    if (row.kind === 'formula') continue
    const old = records.get(row.key)
    const matches = old?.source.text === row.text
    if (old?.personal && (protect || skip || !matches)) personal++
    else if (matches && skip && old?.text.trim()) translated++
    else items.push(row)
  }
  return { items, personal, translated }
}

export type Reusable = { source: string; model: string; text: string }
export function matchPrevious(rows: Sentence[], pool: Reusable[], records: Map<string, Translation>) {
  const sources = new Map(pool.map((t) => [t.source, t]))
  const seen = new Set<string>(),
    repeats = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.text)) repeats.add(row.text)
    seen.add(row.text)
  }
  return rows.flatMap((row) => {
    const match = sources.get(row.text)
    if (!match || records.has(row.key) || repeats.has(row.text)) return []
    return [{ key: row.key, source: sourceOf(row), model: match.model, text: match.text }]
  })
}
