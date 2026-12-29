import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { Anchor, Change, Paper, Source } from './document.ts'
import { getPaper, openPDF, save } from './pdf.ts'
import { renderClip } from './RegionPreview.tsx'
import type { Destination } from './return.tsx'
import { MaterialEntry, type MaterialProps } from './MaterialButton.tsx'

const key = 'essay-reader'
type Material = {
  provider: string
  version: string
  source: string
  title: string
  label: string
  page: number
  image: boolean
  note?: string
}
type Location = { session: string; turn: number }
type Adapter = {
  resolve(ref: Material, size: 'preview' | 'original'): Promise<{ text: string; url?: string }>
  locate(ref: Material): Promise<void>
  pin(refs: Material[], at: Location, text: string): Promise<void>
}
type CanvasAPI = {
  register(source: { key: string; materials: Adapter }): () => void
  destinations(): { id: string; title: string; workspace?: string; collected: boolean }[]
  addMaterials(refs: Material[], destination?: string): Promise<string>
  open(at: Location): void
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    adhdCanvas: CanvasAPI
  }
}

function toAnchor({ page, text, boxes, image }: Anchor): Anchor {
  const normalized = { page, text, boxes: boxes.map(({ x, y, w, h }) => ({ x, y, w, h })) }
  return image ? { ...normalized, image: true } : normalized
}
function identity(a: Anchor) {
  return JSON.stringify(toAnchor(a))
}
async function fingerprint(a: Anchor) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity(a)))
  return Array.from(new Uint8Array(data), (n) => n.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 24)
}
async function reference(paper: Paper, ref: Material) {
  const [id, hash] = ref.source.split('.')
  const item = paper.sources.find((s) => s.id === id)
  if (!item || ref.version !== paper.id || hash !== (await fingerprint(item)))
    throw Error('请切换回添加这份材料时的资料目录')
  return item
}

export function installCanvas(ctx: Context, open: (destination: Destination) => void) {
  const readers = new Map<string, { doc: ReturnType<typeof openPDF>; users: number }>()
  const source: Adapter = {
    async resolve(ref, size) {
      const paper = await getPaper(ref.version)
      const item = await reference(paper, ref)
      if (!item.image) return { text: item.text }
      // One PDF per batch of simultaneous thumbnails. Release it once the last crop finishes.
      const job = readers.get(ref.version) ?? { doc: openPDF(ref.version), users: 0 }
      readers.set(ref.version, job)
      job.users++
      try {
        return {
          text: item.text,
          url: await renderClip(await job.doc, item, size === 'preview' ? 520 : 1800),
        }
      } finally {
        if (--job.users === 0) {
          readers.delete(ref.version)
          void job.doc.then((doc) => doc.destroy()).catch(() => {})
        }
      }
    },
    async locate(ref) {
      const item = await reference(await getPaper(ref.version), ref)
      open({ id: ref.version, source: item.id, kind: 'region' })
    },
    async pin(refs, at, text) {
      const paper = await getPaper(refs[0]!.version)
      const items = await Promise.all(refs.map((ref) => reference(paper, ref)))
      const ids = items.map((s) => s.id)
      const saved = paper.pins.find(
        (p) =>
          p.session === at.session && p.turn === at.turn && p.text === text && p.refs.join() === ids.join(),
      )
      const pin = saved ?? { ...at, id: crypto.randomUUID(), text, refs: ids }
      if (!saved) {
        const regions = items.filter((item) => item.image)
        const images: string[] = []
        if (regions.length) {
          const doc = await openPDF(paper.id)
          try {
            for (const region of regions) {
              const url = await renderClip(doc, region)
              images.push(url.slice(url.indexOf(',') + 1))
            }
          } finally {
            await doc.destroy()
          }
        }
        await save(paper.id, { kind: 'pin', pin, images })
      }
      open({ id: paper.id, source: ids[0], kind: 'notes', pin: pin.id })
    },
  }
  ctx.inject(['adhdCanvas'], (scope) => {
    const api = scope.adhdCanvas
    if (typeof api.addMaterials === 'function')
      scope.effect(() => api.register({ key, materials: source }), '画布论文材料')
  })
}

type Target = ReturnType<CanvasAPI['destinations']>[number]
function ChooseBoard({
  api,
  items,
  note,
  paper,
  edit,
  pending,
  close,
}: MaterialProps & {
  api: CanvasAPI
  pending: Source[]
  paper: Paper
  edit: (change: Change) => Promise<void>
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [targets] = useState(() =>
    api.destinations().sort((a, b) => Number(b.collected) - Number(a.collected)),
  )
  const [query, search] = useState('')
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  async function send(target?: Target) {
    if (busy) return
    wait(true)
    report('')
    try {
      const existing = new Map(paper.sources.map((s) => [identity(s), s]))
      let serial = Math.max(0, ...paper.sources.concat(pending).map((s) => Number(s.id.slice(1))))
      const additions: Source[] = []
      const refs: Material[] = []
      for (const item of items) {
        const sig = identity(item)
        let entry = existing.get(sig)
        if (!entry) {
          entry = { ...toAnchor(item), id: 'R' + ++serial }
          existing.set(sig, entry)
          additions.push(entry)
        }
        refs.push({
          provider: key,
          version: paper.id,
          source: entry.id + '.' + (await fingerprint(entry)),
          page: item.page,
          title: paper.title,
          image: !!item.image,
          note: note?.trim() || undefined,
          label: item.image ? item.text : item.text.replace(/\s+/g, ' ').slice(0, 40),
        })
      }
      if (additions.length) await edit({ kind: 'sources', items: additions })
      await api.addMaterials(refs, target?.id)
      close()
    } catch (e) {
      report(e instanceof Error ? e.message : String(e))
      wait(false)
    }
  }
  const matches = targets.filter((t) =>
    (t.title + ' ' + (t.workspace ?? '')).toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <dialog
      className="er-choose-board"
      ref={ref}
      aria-label="加入画布"
      onCancel={(e) => (busy ? e.preventDefault() : close())}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget && !busy) close()
      }}
    >
      <section>
        <header>
          <strong>加入画布</strong>
          <button type="button" aria-label="关闭画布选择" disabled={busy} onClick={close}>
            ×
          </button>
        </header>
        <p>
          {items.length} 项 ·{' '}
          {items.map((a) => '第 ' + a.page + ' 页 ' + (a.image ? a.text : '原文')).join('、')}
        </p>
        <input
          type="search"
          autoFocus
          aria-label="搜索画布"
          placeholder="搜索会话或工作区"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <button type="button" disabled={busy} onClick={() => void send()}>
          ＋　新建画布
        </button>
        <div>
          {matches.map((t) => (
            <button type="button" key={t.id} disabled={busy} title={t.title} onClick={() => void send(t)}>
              <span>{t.title}</span>
              <small>{[t.collected ? '已有材料' : '', t.workspace].filter(Boolean).join(' · ')}</small>
            </button>
          ))}
        </div>
        {busy && <p role="status">正在加入画布…</p>}
        {error && <p role="alert">{error}</p>}
      </section>
    </dialog>
  )
}

type ReaderState = { ctx: Context; pending: Source[]; paper: Paper; edit: (change: Change) => Promise<void> }
const Current = createContext<((props: MaterialProps) => void) | null>(null)
function Add(props: MaterialProps) {
  const choose = useContext(Current)!
  return (
    <button
      type="button"
      title="加入画布"
      onClick={(e) => {
        e.stopPropagation()
        choose(props)
      }}
    >
      加入画布
    </button>
  )
}
export function Materials({ children, ctx, paper, edit, pending }: ReaderState & { children: ReactNode }) {
  const [choice, choose] = useState<MaterialProps>()
  const api = ctx.get('adhdCanvas') as CanvasAPI | undefined
  return (
    <Current.Provider value={choose}>
      <MaterialEntry.Provider value={api?.addMaterials ? Add : undefined}>{children}</MaterialEntry.Provider>
      {api && choice && (
        <ChooseBoard
          api={api}
          pending={pending}
          {...choice}
          paper={paper}
          edit={edit}
          close={() => choose(undefined)}
        />
      )}
    </Current.Provider>
  )
}

export function PinLink({ ctx, session, turn }: Location & { ctx: Context }) {
  const canvas = ctx.get('adhdCanvas') as CanvasAPI | undefined
  const list = ctx.sessions.list
  const state = useSyncExternalStore(list.subscribe, list.getSnapshot)
  if (!canvas?.open || !state.ids.some((id) => id === session)) return null
  return <button onClick={() => canvas.open({ session, turn })}>在画布查看 ↗</button>
}
