import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Context } from '@deepseek-ai/cordis'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { useState, useEffect, useRef, type ReactNode } from 'react'
import { installReturn, type Destination } from './return.tsx'
import { useReading } from './reading.ts'
import { Parallel } from './Parallel.tsx'
import { Discussion, useReferences } from './Discussion.tsx'
import { MarkEditor, Notes } from './Notes.tsx'
import type { Anchor, Mark } from './document.ts'
import { type Change, type Paper, update } from './document.ts'
import { getPaper, save, release } from './pdf.ts'
import { Pages, type Jump } from './Pages.tsx'
import { LibraryHome } from './LibraryHome.tsx'
import { act, type Catalog } from './libraryApi.ts'
import libraryStyle from './library.css'
import { Export } from './Export.tsx'
import exportStyle from './export.css'
import css from './reader.css'
import translationStyle from './translate.css'

export const name = 'essayReader'
export const inject = [
  'slots',
  'layout',
  'sessions',
  'uiConversation',
  'modelDirectories',
  'workspaces',
  'uiSession',
  'uiWorkspace',
]
const panel = 'essay-reader' as MainPanelId
function Book({ size = 18 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinejoin="round"
    >
      <path d="M12 6Q8 3 2 5v14q5-2 10 1 5-3 10-1V5q-6-2-10 1v14" />
    </svg>
  )
}
export function apply(ctx: Context) {
  let current = ''
  let target: Destination | undefined
  const connect = installReturn(ctx, (to) => {
    target = to
    current = to.id
    ctx.layout.selectPanel(panel)
  })
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css + translationStyle + libraryStyle + exportStyle
    document.head.append(style)
    return () => {
      style.remove()
      release()
    }
  }, 'Reader styles')
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({ name: 'sidebar.panellist', id: panel, label: '论文阅读', order: 6 }, ({ size }) => (
      <Book size={size} />
    )),
  )
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: panel }, () => (
      <Library
        ctx={ctx}
        initial={current}
        destination={target}
        connect={connect}
        remember={(id) => {
          current = id
          target = undefined
        }}
      />
    )),
  )
}

type Edit = (op: Change) => Promise<void>
function Library({
  initial,
  remember,
  ctx,
  destination,
  connect,
}: {
  ctx: Context
  initial: string
  remember: (id: string) => void
  destination?: Destination
  connect: ReturnType<typeof installReturn>
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [paper, setPaper] = useState<Paper>()
  const [error, report] = useState('')
  const [opening, wait] = useState(false)
  const queue = useRef(Promise.resolve())
  const prior = useRef('')
  const records = useRef(new Set<string>())
  function indexCatalog(next: Catalog) {
    records.current = new Set(next.works.flatMap((w) => w.versions.map((v) => v.id)))
    setCatalog(next)
  }
  function back() {
    remember('')
    setPaper(undefined)
  }
  function updateCatalog(next: Catalog) {
    indexCatalog(next)
    if (paper) {
      const work = next.works.find((w) => w.versions.some((v) => v.id === paper.id))
      if (!work) back()
      else if (work.title !== paper.title)
        setPaper((old) => (old?.id === paper.id ? { ...old, title: work.title } : old))
    }
    void connect.refresh().catch((e) => report(String(e)))
  }
  useEffect(() => {
    let active = true
    async function restore() {
      const index = await act({ kind: 'status' })
      if (!active) return
      indexCatalog(index)
      if (initial && index.works.some((w) => w.versions.some((v) => v.id === initial)))
        await openPaper(initial, () => active)
      else if (initial) remember('')
    }
    void restore().catch((e) => {
      if (active) report(String(e))
    })
    return () => {
      active = false
    }
  }, [])
  useEffect(() => {
    if (prior.current && !paper) {
      let active = true
      void queue.current
        .then(() => act({ kind: 'status' }))
        .then((next) => {
          if (active) updateCatalog(next)
        })
        .catch((e) => report(String(e)))
      prior.current = ''
      return () => {
        active = false
      }
    }
    prior.current = paper?.id ?? ''
  }, [paper?.id])
  async function openPaper(id: string, active = () => true) {
    if (opening || paper?.id === id) return
    wait(true)
    report('')
    try {
      await queue.current
      const next = await act({ kind: 'version', version: id })
      const doc = await getPaper(id)
      if (active()) {
        indexCatalog(next)
        setPaper(doc)
        remember(id)
      }
    } catch (e) {
      if (active()) report(String(e))
    } finally {
      if (active()) wait(false)
    }
  }
  function edit(change: Change) {
    if (!paper) return Promise.resolve()
    const { id } = paper
    const result = queue.current.then(async () => {
      if (!records.current.has(id)) return
      await save(id, change)
      if (change.kind === 'thread') connect(change.session, paper)
      if (change.kind === 'title')
        paper.sessions.forEach((session) => connect(session, { ...paper, title: change.title }))
      const next = update(paper, change)
      setPaper((old) => (old?.id === id ? { ...update(old, change), touched: Date.now() } : old))
      setCatalog(
        (index) =>
          index && {
            ...index,
            works: index.works.map((w) => {
              if (!w.versions.some((v) => v.id === id)) return w
              return {
                ...w,
                title: change.kind === 'title' ? change.title : w.title,
                versions: w.versions.map((v) => {
                  if (v.id !== id) return v
                  switch (change.kind) {
                    case 'position':
                      return { ...v, page: change.place.page }
                    case 'thread':
                      return { ...v, sessions: next.sessions.length }
                    case 'mark':
                    case 'unmark':
                      return { ...v, marks: next.marks.length }
                    case 'translations':
                      return { ...v, translated: next.translations.length }
                    default:
                      return v
                  }
                }),
              }
            }),
          },
      )
    })
    queue.current = result.catch((e) => report(String(e)))
    return result
  }
  return (
    <section className="er-root">
      {error && (
        <div className="er-error" role="alert">
          {error}
          <button onClick={() => report('')}>关闭</button>
        </div>
      )}
      {catalog && (
        <LibraryHome
          key={catalog.root}
          catalog={catalog}
          setCatalog={updateCatalog}
          opening={opening}
          openPaper={(id) => void openPaper(id)}
          current={paper?.id}
          back={back}
          reader={
            paper
              ? (navigation) => (
                  <Reader
                    ctx={ctx}
                    key={paper.id}
                    destination={destination}
                    paper={paper}
                    edit={edit}
                    navigation={navigation}
                  />
                )
              : undefined
          }
        />
      )}
    </section>
  )
}

function Reader({
  paper,
  edit,
  navigation,
  ctx,
  destination,
}: {
  destination?: Destination
  ctx: Context
  paper: Paper
  edit: Edit
  navigation: ReactNode
}) {
  const [doc, load] = useState<PDFDocumentProxy>()
  const [crop, frame] = useState(false)
  const [page, turn] = useState(paper.place.page)
  const [jump, go] = useState<Jump>()
  const [zoom, scale] = useState(paper.place.zoom)
  const [title, rename] = useState<string>()
  const [side, panel] = useState<'notes' | 'chat' | 'parallel' | undefined>('parallel')
  const [segment, target] = useState<Anchor[]>()
  const reading = useReading(doc, side === 'parallel' && !crop, page, segment)
  const refs = useReferences(
    paper,
    () => {
      panel('chat')
      clear()
    },
    edit,
  )
  const [editor, editing] = useState<Mark>()
  const [picked, pick] = useState<{ items: Anchor[]; x: number; y: number }>()
  const [removed, undo] = useState<Mark>()
  useEffect(() => {
    if (!destination || destination.id !== paper.id) return
    if (paper.sessions[0] !== destination.session) void edit({ kind: 'thread', session: destination.session })
    panel('chat')
    refs.jump(destination)
    const source = paper.sources.find((s) => s.id === destination.source)
    if (source) locate(source)
  }, [destination])
  function clear() {
    window.getSelection()?.removeAllRanges()
    pick(undefined)
  }
  function locate(m: Anchor) {
    go({ page: m.page, offset: Math.max(0, (m.boxes[0]?.y ?? 0) - 0.11), focus: m })
  }
  function note(m: Mark) {
    panel('notes')
    editing(m)
    clear()
  }
  function mark(item: Anchor, question = false): Mark {
    return { ...item, id: crypto.randomUUID(), color: 'gold', note: '', question }
  }
  function move(n: number) {
    reading.clear()
    target(undefined)
    go({ page: Math.min(Math.max(1, n), paper.pages) })
  }
  function changeZoom(n: number) {
    scale(n)
    edit({ kind: 'position', place: { ...paper.place, zoom: n } })
  }
  return (
    <>
      <header className="er-bar">
        {navigation}
        {title === undefined ? (
          <button
            className="er-title"
            title={paper.title + ' · 点击改名'}
            onClick={() => rename(paper.title)}
          >
            {paper.title}
          </button>
        ) : (
          <input
            className="er-title"
            aria-label="论文标题"
            autoFocus
            value={title}
            maxLength={512}
            onChange={(e) => rename(e.target.value)}
            onBlur={() => {
              if (title.trim()) edit({ kind: 'title', title: title.trim() })
              rename(undefined)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') rename(undefined)
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
          />
        )}
        <button title="上一页" disabled={page === 1} onClick={() => move(page - 1)}>
          ‹
        </button>
        <input
          key={page}
          className="er-page-input"
          type="number"
          min={1}
          max={paper.pages}
          defaultValue={page}
          aria-label="页码"
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
          onBlur={(e) => {
            const v = Number(e.target.value)
            if (Number.isInteger(v) && v !== page) move(v)
          }}
        />
        <span>/ {paper.pages}</span>
        <button title="下一页" disabled={page === paper.pages} onClick={() => move(page + 1)}>
          ›
        </button>
        <select aria-label="缩放" value={zoom} onChange={(e) => changeZoom(Number(e.target.value))}>
          <option value="0">适合宽度</option>
          {[0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3].map((v) => (
            <option key={v} value={v}>
              {v * 100}%
            </option>
          ))}
        </select>
        <button
          disabled={!doc}
          aria-pressed={side === 'parallel'}
          onClick={() => {
            target(undefined)
            panel(side === 'parallel' && !segment ? undefined : 'parallel')
          }}
        >
          双语对照
        </button>
        <button
          aria-pressed={crop}
          disabled={!doc}
          title="在 PDF 上拖动，框选公式、插图或扫描内容"
          onClick={() => {
            clear()
            frame(!crop)
          }}
        >
          {crop ? '取消框选' : '框选'}
        </button>
        <button aria-pressed={side === 'notes'} onClick={() => panel(side === 'notes' ? undefined : 'notes')}>
          批注 {paper.marks.length + paper.pins.length || ''}
        </button>
        <button aria-pressed={side === 'chat'} onClick={() => panel(side === 'chat' ? undefined : 'chat')}>
          问 AI
        </button>
        {doc && <Export doc={doc} paper={paper} />}
      </header>
      <div className="er-body">
        <Pages
          reading={reading}
          onLoad={load}
          capture={
            crop
              ? (a) => {
                  frame(false)
                  refs.add([a])
                }
              : undefined
          }
          select={(items, x, y) => pick(items.length ? { items, x, y } : undefined)}
          edit={note}
          paper={paper}
          jump={jump}
          onPage={turn}
          zoom={zoom}
          savePlace={(place) => edit({ kind: 'position', place })}
        />
        {picked && (
          <div
            className="er-tools"
            style={{
              left: 'clamp(150px,' + picked.x + 'px,100% - 150px)',
              top: 'min(' + picked.y + 'px, 100% - 57px)',
            }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <button onClick={() => refs.add(picked.items)}>提问</button>
            <button
              onClick={() => {
                target(picked.items)
                panel('parallel')
                clear()
              }}
            >
              翻译
            </button>
            <button
              onClick={() => {
                for (const m of picked.items) edit({ kind: 'mark', value: mark(m) })
                clear()
              }}
            >
              划线
            </button>
            <button onClick={() => note(mark(picked.items[0]!))}>备注</button>
            <button onClick={() => note(mark(picked.items[0]!, true))}>待问</button>
          </div>
        )}
        {side === 'parallel' && doc && (
          <Parallel
            ctx={ctx}
            reading={reading}
            markSentence={(a) => edit({ kind: 'mark', value: mark(a) })}
            openMark={note}
            paper={paper}
            page={reading.displayPage}
            doc={doc}
            locate={locate}
            ask={refs.add}
            edit={edit}
            selected={segment}
            whole={() => {
              target(undefined)
              reading.clear()
            }}
          />
        )}
        <Discussion
          page={page}
          doc={doc}
          ctx={ctx}
          paper={paper}
          refs={refs}
          edit={edit}
          locate={locate}
          side={side}
          panel={panel}
        />
        {side === 'notes' && (
          <aside className="er-aside">
            {editor && (
              <MarkEditor
                key={editor.id}
                mark={editor}
                close={() => editing(undefined)}
                onSave={(value) => {
                  edit({ kind: 'mark', value })
                  editing(undefined)
                }}
              />
            )}
            {removed && (
              <div className="er-row">
                已取消划线
                <button
                  onClick={() => {
                    edit({ kind: 'mark', value: removed })
                    undo(undefined)
                  }}
                >
                  撤销
                </button>
              </div>
            )}
            <Notes
              ask={(m) => refs.add([m], m)}
              paper={paper}
              locate={locate}
              edit={note}
              remove={(m) => {
                edit({ kind: 'unmark', id: m.id })
                undo(m)
                editing(undefined)
              }}
            />
            {paper.pins.map((pin) => (
              <article key={pin.id} className="er-mark" data-color="blue">
                <button
                  className="er-locate"
                  onClick={() => {
                    edit({ kind: 'thread', session: pin.session })
                    refs.jump({ session: pin.session, turn: pin.turn })
                    panel('chat')
                  }}
                >
                  进入第 {pin.turn} 轮问答 ↗
                </button>
                <p>{pin.text}</p>
                <div className="er-row">
                  {pin.refs.map((id) => (
                    <button
                      key={id}
                      onClick={() => {
                        const source = paper.sources.find((s) => s.id === id)
                        if (source) locate(source)
                      }}
                    >
                      [{id}]
                    </button>
                  ))}
                  <button onClick={() => edit({ kind: 'unpin', id: pin.id })}>移出页边</button>
                </div>
              </article>
            ))}
          </aside>
        )}
      </div>
    </>
  )
}
