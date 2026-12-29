export const route = '/api/essay-reader/'
export type Place = { page: number; offset: number; zoom: number }
export type Box = { x: number; y: number; w: number; h: number }
export type Anchor = { page: number; text: string; boxes: Box[]; image?: boolean }
export type Mark = Anchor & {
  id: string
  color: 'gold' | 'mint' | 'rose' | 'blue'
  note: string
  question: boolean
  extra?: Anchor[]
  assets?: string[]
}
export function markParts(mark: Mark): Anchor[] {
  return [mark, ...(mark.extra ?? [])].map(({ page, text, boxes, image }) =>
    image ? { page, text, boxes, image } : { page, text, boxes },
  )
}
export type Source = Anchor & { id: string }
export type Pin = {
  id: string
  session: string
  turn: number
  text: string
  refs: string[]
  assets?: string[]
}
export type Translation = { key: string; source: Anchor; model: string; text: string; personal?: string }
export type Clip = { page: number; key: string; box: Box }
export type Paper = {
  clips?: Clip[]
  id: string
  title: string
  author: string
  pages: number
  touched: number
  place: Place
  marks: Mark[]
  sources: Source[]
  sessions: string[]
  pins: Pin[]
  translations: Translation[]
}
export type Change =
  | { kind: 'clip'; page: number; key: string; box?: Box }
  | { kind: 'asked'; items: { id: string; note: string }[] }
  | { kind: 'translations'; values: Translation[] }
  | { kind: 'thread'; session: string }
  | { kind: 'sources'; items: Source[] }
  | { kind: 'pin'; pin: Pin; images?: string[] }
  | { kind: 'unpin'; id: string }
  | { kind: 'mark'; value: Mark; images?: string[] }
  | { kind: 'unmark'; id: string }
  | { kind: 'position'; place: Place }
  | { kind: 'title'; title: string }

export function update(paper: Paper, change: Change): Paper {
  switch (change.kind) {
    case 'clip': {
      const { page, key, box } = change
      const clips = (paper.clips ?? []).filter((c) => c.page !== page || c.key !== key)
      if (box) clips.push({ page, key, box })
      return { ...paper, clips }
    }
    case 'asked': {
      const asked = new Map(change.items.map((m) => [m.id, m.note]))
      return {
        ...paper,
        marks: paper.marks.map((m) =>
          m.question && asked.get(m.id) === m.note ? { ...m, question: false } : m,
        ),
      }
    }
    case 'translations': {
      const replacements = new Set(change.values.map((v) => v.key))
      return {
        ...paper,
        translations: paper.translations.filter((t) => !replacements.has(t.key)).concat(change.values),
      }
    }
    case 'thread':
      return { ...paper, sessions: [change.session, ...paper.sessions.filter((s) => s !== change.session)] }
    case 'sources':
      return {
        ...paper,
        sources: [...paper.sources, ...change.items.filter((s) => !paper.sources.some((o) => o.id === s.id))],
      }
    case 'pin':
      return { ...paper, pins: [...paper.pins, change.pin] }
    case 'unpin':
      return { ...paper, pins: paper.pins.filter((p) => p.id !== change.id) }
    case 'mark':
      return { ...paper, marks: [...paper.marks.filter((m) => m.id !== change.value.id), change.value] }
    case 'unmark':
      return { ...paper, marks: paper.marks.filter((m) => m.id !== change.id) }
    case 'position':
      return { ...paper, place: change.place }
    case 'title':
      return { ...paper, title: change.title }
  }
}
