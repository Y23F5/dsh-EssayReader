import type { PDFDocumentProxy } from 'pdfjs-dist'
import { paragraphs } from './paragraphs.ts'
import { useState, useRef } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { Paper, Source, Anchor, Change, Mark } from './document.ts'
import { ReaderChat } from './dsh/index.tsx'

export function useReferences(paper: Paper, show: () => void, edit: (change: Change) => Promise<void>) {
  const [items, set] = useState<Source[]>([])
  const [pending, setPending] = useState(new Map<string, { id: string; note: string; source: string }>())
  const [reveal, jump] = useState<{ session: string; turn: number }>()
  const [draft, fill] = useState<{ key: string; text: string }>()
  function add(anchors: Anchor[], mark?: Mark) {
    const next = [...items]
    let serial = Math.max(0, ...paper.sources.concat(items).map((s) => Number(s.id.slice(1))))
    for (const { page, text, boxes, image } of anchors) {
      const same = (s: Source) =>
        s.page === page && s.text === text && JSON.stringify(s.boxes) === JSON.stringify(boxes)
      if (!next.some(same))
        next.push(paper.sources.find(same) ?? { id: 'R' + ++serial, page, text, boxes, image })
    }
    set(next)
    if (mark?.question) {
      const source = next.find(
        (s) =>
          s.page === mark.page &&
          s.text === mark.text &&
          JSON.stringify(s.boxes) === JSON.stringify(mark.boxes),
      )!
      setPending((old) => new Map(old).set(mark.id, { id: mark.id, note: mark.note, source: source.id }))
    }
    fill({ key: crypto.randomUUID(), text: mark?.note ?? '' })
    show()
  }
  function drop(id: string) {
    set((list) => list.filter((s) => s.id !== id))
    setPending((old) => new Map([...old].filter(([, m]) => m.source !== id)))
  }
  function sent() {
    if (pending.size) {
      void edit({ kind: 'asked', items: [...pending.values()].map(({ id, note }) => ({ id, note })) })
      setPending((old) => new Map([...old].filter(([id, m]) => pending.get(id) !== m)))
    }
    set((list) => list.filter((s) => !items.includes(s)))
    fill(undefined)
  }
  return { items, add, draft, reveal, jump, drop, sent }
}

// Resolve crops only for this submission. Stored citations retain PDF coordinates.
async function renderClip(doc: PDFDocumentProxy, source: Anchor) {
  const page = await doc.getPage(source.page)
  const b = source.boxes[0]!
  const size = page.getViewport({ scale: 1 })
  const scale = Math.min(3, 1800 / Math.max(size.width * b.w, size.height * b.h))
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width * b.w)
  canvas.height = Math.ceil(viewport.height * b.h)
  await page.render({
    canvas,
    viewport,
    transform: [1, 0, 0, 1, -viewport.width * b.x, -viewport.height * b.y],
  }).promise
  return canvas.toDataURL('image/png')
}

function CitePages({
  doc,
  page,
  refs,
}: {
  doc: PDFDocumentProxy
  page: number
  refs: ReturnType<typeof useReferences>
}) {
  const [busy, start] = useState(false)
  const [notice, report] = useState('')
  const latest = useRef(refs)
  latest.current = refs
  const box = useRef<HTMLDetailsElement>(null)
  async function extract(from: number, to: number) {
    if (from > to) {
      report('结束页应在起始页之后')
      return
    }
    start(true)
    report('')
    try {
      const anchors: Anchor[] = []
      const empty: number[] = []
      for (let n = from; n <= to; n++) {
        if (!box.current) return
        const text = (await paragraphs(doc, n)).map((a) => a.text).join('\n\n')
        if (text) anchors.push({ page: n, text, boxes: [] })
        else empty.push(n)
      }
      if (!box.current) return
      if (anchors.length) latest.current.add(anchors)
      if (empty.length) report('第 ' + empty.join('、') + ' 页缺少文字，可框选后提问。')
      else box.current.open = false
    } catch (e) {
      report(String(e))
    } finally {
      start(false)
    }
  }
  return (
    <details className="er-cite-pages" ref={box}>
      <summary>
        按页引用
        {refs.items.length > 0 && (
          <span>
            {refs.items.length} 条 ·{' '}
            {refs.items.reduce((n, s) => n + (s.image ? 0 : s.text.length), 0).toLocaleString()} 字
          </span>
        )}
      </summary>
      <form
        key={page}
        className="er-range"
        onSubmit={(e) => {
          e.preventDefault()
          const fields = new FormData(e.currentTarget)
          if (!busy) void extract(Number(fields.get('from')), Number(fields.get('to')))
        }}
      >
        <input
          name="from"
          type="number"
          aria-label="引用起始页"
          required
          min={1}
          max={doc.numPages}
          defaultValue={page}
        />
        至{' '}
        <input
          name="to"
          type="number"
          aria-label="引用结束页"
          required
          min={1}
          max={doc.numPages}
          defaultValue={page}
        />{' '}
        页<button disabled={busy}>{busy ? '提取中…' : '添加引文'}</button>
      </form>
      {notice && (
        <div className="er-hint" role="status">
          {notice}
        </div>
      )}
    </details>
  )
}
export function Discussion({
  doc,
  ctx,
  paper,
  refs,
  edit,
  locate,
  side,
  panel,
  page,
}: {
  page: number
  doc?: PDFDocumentProxy
  ctx: Context
  paper: Paper
  refs: ReturnType<typeof useReferences>
  edit: (change: Change) => Promise<void>
  locate: (source: Source) => void
  side?: string
  panel: (side: 'notes' | 'chat') => void
}) {
  const [opened, ready] = useState(false)
  if (!opened && side !== 'chat') return null
  if (!opened) ready(true)
  return (
    <aside className="er-aside er-discussion" hidden={side !== 'chat'}>
      {doc && <CitePages doc={doc} page={page} refs={refs} />}
      {refs.items.length > 0 && (
        <div className="er-material">
          {refs.items.some((s) => s.image) && <small>发送时将附上框选区域，请选用支持图片的模型。</small>}
          {refs.items.map((s) => (
            <div key={s.id}>
              <button onClick={() => locate(s)} title={s.text}>
                [{s.id}] 第 {s.page} 页　{s.text}
              </button>
              <button aria-label={'移除引文 ' + s.id} onClick={() => refs.drop(s.id)}>
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <ReaderChat
        ctx={ctx}
        reveal={refs.reveal}
        title={paper.title}
        sessionId={paper.sessions[0]}
        sessionIds={paper.sessions}
        onSession={(session) => edit({ kind: 'thread', session })}
        references={refs.items.map(({ id, text, page }) => ({ id, label: '第 ' + page + ' 页', text }))}
        draft={refs.draft}
        prepare={async () => {
          const images = []
          for (const item of refs.items)
            if (item.image) {
              if (!doc) throw Error('原页正在载入')
              images.push({ name: item.id + '.png', url: await renderClip(doc, item) })
            }
          if (refs.items.length) await edit({ kind: 'sources', items: refs.items })
          return images
        }}
        onSent={refs.sent}
        onCite={(id) => {
          const item = paper.sources.find((s) => s.id === id)
          if (item) locate(item)
        }}
        onPin={(session, turn, text, ids) => {
          if (!paper.pins.some((pin) => pin.session === session && pin.turn === turn && pin.text === text))
            edit({ kind: 'pin', pin: { id: crypto.randomUUID(), session, turn, text, refs: ids } })
          panel('notes')
        }}
      />
    </aside>
  )
}
