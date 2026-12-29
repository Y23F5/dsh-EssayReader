import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { TextLayer, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist'
import { markParts } from './document.ts'
import { Crop } from './Crop.tsx'
import { Paint, selection } from './Notes.tsx'
import type { Anchor, Mark, Paper, Place } from './document.ts'
import { measureRows, type Reading } from './reading.ts'
import { sentences } from './sentences.ts'
import { openPDF } from './pdf.ts'

type Size = { width: number; height: number }
function Sheet({
  pdf,
  page,
  width,
  measure,
  reading,
}: {
  reading: Reading
  pdf: PDFDocumentProxy
  page: number
  width: number
  measure: (s: Size) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [error, report] = useState('')
  const [textLayer, ready] = useState<TextLayer>()
  useEffect(() => {
    if (!textLayer || !reading.enabled) return
    let stopped = false
    void sentences(pdf, page)
      .then((rows) => {
        if (!stopped && layer.current)
          reading.measure(page, measureRows(rows, layer.current, textLayer.textDivs))
      })
      .catch((e) => {
        if (!stopped) report(String(e))
      })
    return () => {
      stopped = true
      reading.measure(page, undefined)
    }
  }, [pdf, page, textLayer, reading.enabled])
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
          const mounted = text
          return mounted.render().then(() => {
            if (!stopped) ready(mounted)
          })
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
  reading,
  jump,
  onPage,
  zoom,
  select,
  edit,
  capture,
  onLoad,
}: {
  reading: Reading
  capture?: (a: Anchor, x: number, y: number) => void
  onLoad: (pdf: PDFDocumentProxy) => void
  select: (a: Anchor[], x: number, y: number) => void
  edit: (m: Mark) => void
  paper: Paper
  savePlace: (place: Place) => void
  jump?: Jump
  onPage: (page: number) => void
  zoom: number
}) {
  const regions = useMemo(() => {
    const byPage = new Map<number, { mark: Mark; part: Anchor }[]>()
    for (const mark of paper.marks) {
      for (const part of markParts(mark)) {
        const list = byPage.get(part.page) ?? []
        list.push({ mark, part })
        byPage.set(part.page, list)
      }
    }
    return byPage
  }, [paper.marks])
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
    if (elem) {
      const root = scroll.current!
      root.scrollTop = elem.offsetTop - 12 + elem.offsetHeight * (jump.offset ?? 0)
      const point = jump.focus?.boxes[0]
      if (point) {
        const x = elem.offsetLeft + point.x * elem.offsetWidth
        const w = point.w * elem.offsetWidth
        root.scrollLeft = x - Math.max(8, (root.clientWidth - w) / 2)
      }
    }
  }, [jump, pdf, !!width])
  const match = reading.focus
  useLayoutEffect(() => {
    if (!match || (match.from === 'pdf' && !reading.lock)) return
    const root = scroll.current!
    const row = match.row
    const elem = root.children[row.page - 1] as HTMLElement
    if (!elem) return
    const boxes = reading.anchor(row).boxes
    const first = boxes[0]
    if (!first) return
    const frame = { top: Infinity, left: Infinity, bottom: -Infinity, right: -Infinity }
    for (const box of boxes) {
      frame.top = Math.min(frame.top, elem.offsetTop + box.y * elem.offsetHeight)
      frame.bottom = Math.max(frame.bottom, elem.offsetTop + (box.y + box.h) * elem.offsetHeight)
      frame.left = Math.min(frame.left, elem.offsetLeft + box.x * elem.offsetWidth)
      frame.right = Math.max(frame.right, elem.offsetLeft + (box.x + box.w) * elem.offsetWidth)
    }
    if (frame.top < root.scrollTop + 8 || frame.bottom > root.scrollTop + root.clientHeight - 8) {
      const room = root.clientHeight - (frame.bottom - frame.top)
      root.scrollTop =
        room > 0
          ? frame.top - room * 0.33
          : elem.offsetTop + first.y * elem.offsetHeight - root.clientHeight * 0.25
    }
    if (frame.left < root.scrollLeft + 4 || frame.right > root.scrollLeft + root.clientWidth - 4) {
      const room = root.clientWidth - (frame.right - frame.left)
      root.scrollLeft =
        room > 0
          ? frame.left - room / 2
          : elem.offsetLeft + first.x * elem.offsetWidth - root.clientWidth * 0.12
    }
  }, [match, zoom, width])
  function sentenceAt(target: EventTarget, x: number, y: number) {
    const el = (target as HTMLElement).closest<HTMLElement>('.er-page')
    if (!el || capture || !reading.enabled) return
    const r = el.getBoundingClientRect()
    return reading.hit(Number(el.dataset.page), (x - r.x) / r.width, (y - r.y) / r.height)
  }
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
      onPointerMove={(e) => {
        if (reading.enabled && !e.buttons) reading.point(sentenceAt(e.target, e.clientX, e.clientY), 'pdf')
      }}
      onPointerLeave={() => reading.point(undefined, 'pdf')}
      onPointerDown={() => {
        select([], 0, 0)
        reading.point(undefined, 'pdf')
      }}
      onWheel={() => {
        if (reading.enabled && !reading.lock) reading.point(undefined, 'pdf')
      }}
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
        const found = regions.get(Number(elem.dataset.page))?.find(({ part }) =>
          part.boxes.some((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h),
        )
        const sentence = sentenceAt(e.target, e.clientX, e.clientY)
        if (found?.part.image) edit(found.mark)
        else if (sentence) reading.click(sentence, 'pdf')
        else if (found) edit(found.mark)
        else if (reading.enabled) reading.clear()
      }}
    >
      {error ? (
        <div role="alert">{error}</div>
      ) : !pdf || !width ? (
        <p>正在打开论文…</p>
      ) : (
        Array.from({ length: pdf.numPages }, (_, i) => {
          const page = i + 1
          const active = match?.row
          const paired =
            active && (active.page === page || active.other?.anchor.page === page)
              ? (reading.visible.get(page)?.find((s) => s.key === active.key) ??
                (active.page === page ? active : active.other?.anchor))
              : undefined
          const size = sizes[page] ?? sizes[1]!
          const w = zoom ? size.width * zoom : Math.max(180, Math.min(width - 36, 1040))
          return (
            <div
              key={page}
              className="er-page"
              data-page={page}
              style={{ width: w, height: (w * size.height) / size.width }}
            >
              {paired && visible.has(page) && (
                <div className="er-match" data-match={active?.key}>
                  {paired.boxes.map((b, i) => (
                    <i
                      key={i}
                      style={{
                        top: b.y * 100 + '%',
                        left: b.x * 100 + '%',
                        width: b.w * 100 + '%',
                        height: b.h * 100 + '%',
                      }}
                    />
                  ))}
                </div>
              )}
              {visible.has(page) && capture && (
                <Crop
                  page={page}
                  capture={(a) => {
                    const root = scroll.current!
                    const parent = root.parentElement!.getBoundingClientRect()
                    const pageBox = root.children[page - 1]!.getBoundingClientRect()
                    const b = a.boxes[0]!
                    capture(
                      a,
                      pageBox.left - parent.left + (b.x + b.w / 2) * pageBox.width,
                      pageBox.top - parent.top + (b.y + b.h) * pageBox.height,
                    )
                  }}
                />
              )}
              {visible.has(page) && (
                <Paint
                  regions={regions.get(page) ?? []}
                  focus={jump?.focus?.page === page ? jump.focus : undefined}
                />
              )}
              {visible.has(page) && (
                <Sheet
                  reading={reading}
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
