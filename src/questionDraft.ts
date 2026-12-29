import type { Anchor, Mark, Source } from './document.ts'

type Pending = { id: string; note: string; sources: string[] }
type Draft = { text: string; items: Source[]; pending: Map<string, Pending> }
const empty: Draft = { text: '', items: [], pending: new Map() }

// Only unfinished questions live for the lifetime of this plugin instance.
// Keep source coordinates, never PDF documents, rendered images or sessions.
export class QuestionDrafts {
  private drafts = new Map<string, Draft>()
  private listeners = new Set<() => void>()

  forPaper(root: string, id: string) {
    const key = JSON.stringify([root, id])
    const snapshot = () => this.drafts.get(key) ?? empty
    const publish = (next: Draft) => {
      if (next.text || next.items.length) this.drafts.set(key, next)
      else this.drafts.delete(key)
      for (const notify of this.listeners) notify()
    }
    return {
      snapshot,
      subscribe: (notify: () => void) => {
        this.listeners.add(notify)
        return () => { this.listeners.delete(notify) }
      },
      edit: (text: string) => publish({ ...snapshot(), text }),
      add: (saved: Source[], anchors: Anchor[], mark?: Mark) => {
        const current = snapshot()
        const items = [...current.items]
        const pending = new Map(current.pending)
        let serial = Math.max(0, ...saved.concat(items).map((s) => Number(s.id.slice(1))))
        const sources: string[] = []
        for (const { page, text, boxes, image } of anchors) {
          const same = (s: Source) =>
            s.page === page && s.text === text && JSON.stringify(s.boxes) === JSON.stringify(boxes)
          const item = items.find(same) ?? saved.find(same) ?? { id: 'R' + ++serial, page, text, boxes, image }
          if (!items.includes(item)) items.push(item)
          sources.push(item.id)
        }
        if (mark?.question) pending.set(mark.id, { id: mark.id, note: mark.note, sources })
        const note = mark?.note ?? ''
        const text = current.text.trim() && note ? current.text + '\n' + note : current.text || note
        publish({ items, pending, text })
      },
      drop: (id: string) => {
        const { items, pending, text } = snapshot()
        publish({
          items: items.filter(s => s.id !== id),
          pending: new Map([...pending].filter(([, m]) => !m.sources.includes(id))),
          text,
        })
      },
      sent: (submitted: Draft) => {
        // A response can arrive after navigating away and editing again.
        const { items, pending, text } = snapshot()
        publish({
          text: text === submitted.text ? '' : text,
          items: items.filter(s => !submitted.items.includes(s)),
          pending: new Map([...pending].filter(([id, m]) => submitted.pending.get(id) !== m)),
        })
      },
    }
  }
}
export type QuestionDraft = ReturnType<QuestionDrafts['forPaper']>
