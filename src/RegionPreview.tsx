import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Anchor } from './document.ts'

// All display sizes use the same normalized crop as the image submitted to DSH.
export async function renderClip(doc: PDFDocumentProxy, source: Anchor, limit = 1800, signal?: AbortSignal) {
  const page = await doc.getPage(source.page)
  signal?.throwIfAborted()
  const b = source.boxes[0]
  if (!b?.w || !b.h) throw Error('请重新框选原文')
  const size = page.getViewport({ scale: 1 })
  const scale = Math.min(3, limit / Math.max(size.width * b.w, size.height * b.h))
  const viewport = page.getViewport({ scale })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width * b.w)
  canvas.height = Math.ceil(viewport.height * b.h)
  const task = page.render({
    canvas,
    viewport,
    annotationMode: 0,
    transform: [1, 0, 0, 1, -viewport.width * b.x, -viewport.height * b.y],
  })
  const cancel = () => task.cancel()
  signal?.addEventListener('abort', cancel)
  try {
    await task.promise
    return canvas.toDataURL('image/png')
  } finally {
    signal?.removeEventListener('abort', cancel)
    canvas.width = canvas.height = 0
  }
}

export function RegionPreview({ doc, part }: { doc?: PDFDocumentProxy; part: Anchor }) {
  const [src, show] = useState('')
  const viewport = useRef<HTMLSpanElement>(null)
  const box = part.boxes[0]
  useEffect(() => {
    show('')
    if (!doc || !box) return
    const controller = new AbortController()
    const { signal } = controller
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting || signal.aborted) return
        observer.disconnect()
        void renderClip(doc, { page: part.page, text: '', boxes: [box] }, 640, signal)
          .then((url) => {
            if (!signal.aborted) show(url)
          })
          .catch(() => {
            if (!signal.aborted) show('error')
          })
      },
      { rootMargin: '100px' },
    )
    observer.observe(viewport.current!)
    return () => {
      observer.disconnect()
      controller.abort()
    }
  }, [doc, part.page, box])
  return (
    <span ref={viewport} className="er-region-preview">
      {src === 'error' ? '原图加载失败' : src && <img alt={part.text} src={src} />}
    </span>
  )
}
