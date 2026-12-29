import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { OPS, type PDFDocumentProxy } from 'pdfjs-dist'
import type { Anchor, Box, Change, Paper } from './document.ts'
import { illustrations, renderSheet, type Visual } from './exportImages.ts'
import { sentences } from './sentences.ts'
import { Crop } from './Crop.tsx'

type PageImages = { page: number; clips: Paper['clips']; visuals: Visual[]; error?: string }
const cache = new WeakMap<PDFDocumentProxy, Map<number, PageImages>>()
export function useIllustrations(
  doc: PDFDocumentProxy,
  page: number,
  clips: Paper['clips'],
  enabled: boolean,
) {
  const [state, set] = useState<PageImages>()
  useEffect(() => {
    if (!enabled) return
    const pages = cache.get(doc) ?? new Map<number, PageImages>()
    cache.set(doc, pages)
    const current = pages.get(page)
    if (current && current.clips === clips) {
      set(current)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const rows = await sentences(doc, page)
        const { visuals } = await illustrations(doc, page, rows, { clips }, OPS, signal)
        if (signal.aborted) return
        const next = { page, clips, visuals }
        pages.set(page, next)
        if (pages.size > 3) pages.delete(pages.keys().next().value!)
        set(next)
      } catch {
        if (!signal.aborted) set({ page, clips, visuals: [], error: '图像提取失败，可从原页手动裁图。' })
      }
    }, 80)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [doc, page, clips, enabled])
  return enabled && state?.page === page && state.clips === clips ? state : undefined
}

export function Illustration({ image, open, active }: { image: Visual; open: () => void; active?: boolean }) {
  return (
    <button
      type="button"
      className="er-illustration"
      data-sentence={image.kind === 'formula' ? image.key : undefined}
      data-active={active}
      data-type={image.kind}
      onClick={open}
      title={image.label + ' · 放大并定位原文'}
    >
      <img alt={image.label} src={'data:image/png;base64,' + image.data} draggable={false} />
    </button>
  )
}

type ViewProps = {
  doc: PDFDocumentProxy
  page: number
  item?: Visual
  changed: boolean
  close: () => void
  edit: (change: Change) => Promise<void>
  locate: (a: Anchor) => void
}
export function ImageView({ doc, page, item, changed, close, edit, locate }: ViewProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [adjust, setAdjust] = useState(!item)
  const [original, show] = useState('')
  const [zoom, enlarge] = useState(false)
  const [draft, select] = useState<Box>()
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    if (!adjust || original) return
    const controller = new AbortController()
    void renderSheet(doc, page, controller.signal)
      .then(({ canvas }) => {
        try {
          if (!controller.signal.aborted) show(canvas.toDataURL('image/png'))
        } finally {
          canvas.width = canvas.height = 0
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) report('原页加载失败，请重开此页。')
      })
    return () => controller.abort()
  }, [doc, page, adjust, original])
  async function save(box?: Box) {
    if (busy) return
    wait(true)
    try {
      await edit({ kind: 'clip', page, key: item?.key ?? 'manual-' + crypto.randomUUID(), box })
      if (box) locate({ page, text: item?.label ?? '手动裁图', boxes: [box], image: true })
      close()
    } catch (e) {
      report(String(e))
      wait(false)
    }
  }
  const area = draft ?? item?.box
  return (
    <dialog
      className="er-figure-view"
      ref={dialog}
      aria-label="查看原图"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <strong>{item?.label ?? '手动裁图'}</strong>
        <span>第 {page} 页</span>
        {adjust ? (
          <span>在原页拖出范围</span>
        ) : (
          <button onClick={() => enlarge(!zoom)}>{zoom ? '适合窗口' : '原始大小'}</button>
        )}
        <button aria-label="关闭原图" onClick={close}>
          ×
        </button>
      </header>
      <div className="er-figure-body">
        {adjust ? (
          original ? (
            <div className="er-clip-page">
              <img alt="裁剪原页" src={original} />
              {area && (
                <i
                  style={{
                    left: area.x * 100 + '%',
                    top: area.y * 100 + '%',
                    width: area.w * 100 + '%',
                    height: area.h * 100 + '%',
                  }}
                />
              )}
              <Crop page={page} capture={(a) => select(a.boxes[0])} />
            </div>
          ) : (
            !error && '正在载入原页…'
          )
        ) : (
          <img
            className="er-figure-large"
            alt={item!.label}
            data-zoom={zoom}
            src={'data:image/png;base64,' + item!.data}
            onClick={() => enlarge(!zoom)}
          />
        )}
      </div>
      <footer>
        {error && <span role="alert">{error}</span>}
        {changed && (
          <button disabled={busy} onClick={() => void save()}>
            {item?.key.startsWith('manual-') ? '移除裁图' : '恢复自动范围'}
          </button>
        )}
        {adjust ? (
          <>
            <button disabled={busy} onClick={() => (item ? setAdjust(false) : close())}>
              取消
            </button>
            <button className="er-primary" disabled={busy || !draft} onClick={() => void save(draft)}>
              保存裁图
            </button>
          </>
        ) : (
          <button
            onClick={() => {
              select(undefined)
              setAdjust(true)
            }}
          >
            调整范围
          </button>
        )}
      </footer>
    </dialog>
  )
}
