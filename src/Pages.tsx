import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import { Crop } from './Crop.tsx'
import { Paint, selection } from './Notes.tsx'
import type { Anchor, Mark, Paper, Place } from './document.ts'
import { openPDF } from './pdf.ts'

type Size = { width: number; height: number }
function Sheet({
  pdf,
  page,
  width,
  measure,
}: {
  pdf: PDFDocumentProxy
  page: number
  width: number
  measure: (s: Size) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [error, report] = useState('')
  useEffect(() => {
    let stopped = false,
      job: RenderTask | undefined,
      text: TextLayer | undefined
    const container = layer.current!
    const surface = canvas.current!
    async function render() {
      const p = await pdf.getPage(page)
      if (stopped) return
      const size = p.getViewport({ scale: 1 })
      measure({ width: size.width, height: size.height })
      const scale = width / size.width
      const view = p.getViewport({ scale })
      const ratio = Math.min(devicePixelRatio, Math.sqrt(14000000 / (view.width * view.height)))
      surface.width = Math.floor(view.width * ratio)
      surface.height = Math.floor(view.height * ratio)
      job = p.render({ canvas: surface, viewport: view, transform: [ratio, 0, 0, ratio, 0, 0] })
      container.style.setProperty('--total-scale-factor', String(scale * p.userUnit))
      // Match PDF.js's measuring canvas language even when DSH uses a CJK locale.
      await Promise.all([
        job.promise,
        p.getTextContent().then((content) => {
          if (stopped) return
          container.lang = content.lang || 'und'
          text = new TextLayer({ textContentSource: content, container, viewport: view })
          return text.render()
        }),
      ])
    }
    render().catch((e) => {
      if (!stopped) report(String(e))
    })
    return () => {
      stopped = true
      job?.cancel()
      text?.cancel()
      container.replaceChildren()
      surface.width = surface.height = 0
    }
  }, [pdf, page, width])
  return (
    <>
      <canvas ref={canvas} />
      <div className="er-text" ref={layer} />
      {error && <div role="alert">{error}</div>}
    </>
  )
}

export type Jump = { page: number; offset?: number; focus?: Anchor }
export function Pages({
  paper,
  savePlace,
  jump,
  onPage,
  zoom,
  select,
  edit,
  capture,
  onLoad,
}: {
  capture?: (a: Anchor) => void
  onLoad: (pdf: PDFDocumentProxy) => void
  select: (a: Anchor[], x: number, y: number) => void
  edit: (m: Mark) => void
  paper: Paper
  savePlace: (place: Place) => void
  jump?: Jump
  onPage: (page: number) => void
  zoom: number
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const [pdf, load] = useState<PDFDocumentProxy>()
  const [error, report] = useState('')
  const [width, resize] = useState(0)
  const [visible, show] = useState(new Set([paper.place.page]))
  const [sizes, setSizes] = useState<Record<number, Size>>({})
  const pos = useRef({ ...paper.place })
  const save = useRef(savePlace)
  save.current = savePlace
  const timer = useRef<number>(undefined)

  useEffect(() => {
    let active = true,
      loaded: PDFDocumentProxy | undefined
    const observer = new ResizeObserver(([entry]) => resize(Math.floor(entry!.contentRect.width)))
    observer.observe(scroll.current!)
    async function start() {
      const instance = await openPDF(paper.id)
      if (!active) {
        await instance.destroy()
        return
      }
      loaded = instance
      const first = (await instance.getPage(1)).getViewport({ scale: 1 })
      if (!active) return
      setSizes({ 1: { width: first.width, height: first.height } })
      load(instance)
      onLoad(instance)
    }
    start().catch((e) => {
      if (active) report(String(e))
    })
    return () => {
      active = false
      observer.disconnect()
      void loaded?.destroy()
      if (timer.current !== undefined) {
        clearTimeout(timer.current)
        save.current(pos.current)
      }
    }
  }, [paper.id])

  useEffect(() => {
    const root = scroll.current!
    if (!pdf || !width) return
    const observer = new IntersectionObserver(
      (entries) => {
        show((old) => {
          const next = new Set(old)
          for (const e of entries) {
            const n = Number((e.target as HTMLElement).dataset.page)
            if (e.isIntersecting) next.add(n)
            else next.delete(n)
          }
          return next
        })
      },
      { root, rootMargin: '700px 0px' },
    )
    root.querySelectorAll('.er-page').forEach((p) => observer.observe(p))
    return () => observer.disconnect()
  }, [pdf, !!width])

  useLayoutEffect(() => {
    if (!pdf || !width) return
    const root = scroll.current!
    const focus = pos.current
    focus.zoom = zoom
    const el = root.children[focus.page - 1] as HTMLElement
    if (el) root.scrollTop = el.offsetTop - 12 + el.offsetHeight * focus.offset
  }, [width, zoom, pdf])
  useLayoutEffect(() => {
    if (!pdf || !width || !jump) return
    const elem = scroll.current!.children[jump.page - 1] as HTMLElement
    if (elem) scroll.current!.scrollTop = elem.offsetTop - 12 + elem.offsetHeight * (jump.offset ?? 0)
  }, [jump, pdf, !!width])
  function scrolled() {
    const root = scroll.current!
    if (!pdf || !root.firstElementChild) return
    const top = root.scrollTop + 14
    let lo = 0,
      hi = root.childElementCount
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if ((root.children[mid] as HTMLElement).offsetTop <= top) lo = mid
      else hi = mid
    }
    const el = root.children[lo] as HTMLElement
    const page = lo + 1
    const offset = Math.max(0, Math.min(1, (top - 2 - el.offsetTop) / el.offsetHeight))
    pos.current = { page, offset, zoom }
    onPage(page)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      save.current(pos.current)
    }, 350)
  }
  return (
    <div
      className="er-pages"
      ref={scroll}
      onScroll={(e) => {
        if (e.target === scroll.current) {
          scrolled()
          select([], 0, 0)
        }
      }}
      tabIndex={0}
      onPointerDown={() => select([], 0, 0)}
      onPointerUp={(e) => {
        if (e.button !== 0) return
        const root = e.currentTarget
        const bounds = root.parentElement!.getBoundingClientRect()
        const items = selection(root)
        if (items.length) {
          select(items, e.clientX - bounds.left, e.clientY - bounds.top)
          return
        }
        const elem = (e.target as HTMLElement).closest<HTMLElement>('.er-page')
        if (!elem) return
        const r = elem.getBoundingClientRect(),
          x = (e.clientX - r.x) / r.width,
          y = (e.clientY - r.y) / r.height
        const mark = paper.marks.find(
          (m) =>
            m.page === Number(elem.dataset.page) &&
            m.boxes.some((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h),
        )
        if (mark) edit(mark)
      }}
    >
      {error ? (
        <div role="alert">{error}</div>
      ) : !pdf || !width ? (
        <p>正在打开论文…</p>
      ) : (
        Array.from({ length: pdf.numPages }, (_, i) => {
          const page = i + 1
          const size = sizes[page] ?? sizes[1]!
          const w = zoom ? size.width * zoom : Math.max(180, Math.min(width - 36, 1040))
          return (
            <div
              key={page}
              className="er-page"
              data-page={page}
              style={{ width: w, height: (w * size.height) / size.width }}
            >
              {visible.has(page) && capture && <Crop page={page} capture={capture} />}
              {visible.has(page) && (
                <Paint
                  marks={paper.marks.filter((m) => m.page === page)}
                  focus={jump?.focus?.page === page ? jump.focus : undefined}
                />
              )}
              {visible.has(page) && (
                <Sheet
                  pdf={pdf}
                  page={page}
                  width={w}
                  measure={(s) => setSizes((old) => (old[page] ? old : { ...old, [page]: s }))}
                />
              )}
            </div>
          )
        })
      )}
    </div>
  )
}
