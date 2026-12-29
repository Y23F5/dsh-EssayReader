import { useState, type ReactNode } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { markParts } from './document.ts'
import { MaterialButton } from './MaterialButton.tsx'
import { RegionPreview } from './RegionPreview.tsx'
import type { Anchor, Mark, Paper } from './document.ts'

const colors = { gold: '金黄', mint: '薄荷', blue: '蓝色', rose: '粉色' }
export function selection(root: HTMLElement): Anchor[] {
  const s = window.getSelection()
  if (!s || s.isCollapsed || !s.rangeCount) return []
  const range = s.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return []
  const result: Anchor[] = []
  for (const layer of root.querySelectorAll<HTMLElement>('.er-text')) {
    if (!range.intersectsNode(layer)) continue
    const page = layer.closest<HTMLElement>('.er-page')!
    const part = range.cloneRange()
    if (!layer.contains(part.startContainer)) part.setStart(layer, 0)
    if (!layer.contains(part.endContainer)) part.setEnd(layer, layer.childNodes.length)
    const fragment = part.cloneContents()
    fragment.querySelectorAll('br').forEach((el) => el.replaceWith('\n'))
    const text = fragment.textContent?.trim()
    if (!text) continue
    const bounds = page.getBoundingClientRect()
    const boxes = Array.from(part.getClientRects()).flatMap((r) => {
      const x = Math.max(r.left, bounds.left),
        y = Math.max(r.top, bounds.top)
      const w = Math.min(r.right, bounds.right) - x,
        h = Math.min(r.bottom, bounds.bottom) - y
      if (w < 1 || h < 1) return []
      return [
        {
          x: (x - bounds.left) / bounds.width,
          y: (y - bounds.top) / bounds.height,
          w: w / bounds.width,
          h: h / bounds.height,
        },
      ]
    })
    if (boxes.length) result.push({ page: Number(page.dataset.page), text, boxes })
  }
  return result
}

export function Paint({ regions, focus }: { regions: { mark: Mark; part: Anchor }[]; focus?: Anchor }) {
  return (
    <div className="er-paint">
      {regions.map(({ mark, part }, index) => (
        <div key={mark.id + ':' + index} data-color={mark.color} data-image={part.image}>
          {part.boxes.map((b, i) => (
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
      ))}
      {focus?.boxes.map((b, i) => (
        <i
          key={i}
          className="er-flash"
          style={{
            top: b.y * 100 + '%',
            left: b.x * 100 + '%',
            width: b.w * 100 + '%',
            height: b.h * 100 + '%',
          }}
        />
      ))}
    </div>
  )
}

function Parts({
  mark,
  doc,
  locate,
  remove,
}: {
  mark: Mark
  doc?: PDFDocumentProxy
  locate: (a: Anchor) => void
  remove?: (index: number) => void
}) {
  const parts = markParts(mark)
  return (
    <div className="er-parts">
      {parts.map((part, i) => (
        <div key={i}>
          <button type="button" className="er-locate" title="定位原文" onClick={() => locate(part)}>
            <span>
              第 {part.page} 页{part.image ? ' · ' + part.text : ''}
              {i === 0 && mark.question ? ' · 待问' : ''} ↗
            </span>
            {part.image ? <RegionPreview doc={doc} part={part} /> : <blockquote>{part.text}</blockquote>}
          </button>
          {remove && parts.length > 1 && (
            <button
              type="button"
              title="移除这一项"
              aria-label={'移除第 ' + (i + 1) + ' 项材料'}
              onClick={() => remove(i)}
            >
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

export function MarkEditor({
  mark: value,
  doc,
  locate,
  change: set,
  collect,
  onSave,
  close,
}: {
  mark: Mark
  doc?: PDFDocumentProxy
  locate: (a: Anchor) => void
  change: (m: Mark) => void
  collect: () => void
  onSave: (value: Mark) => Promise<void>
  close: () => void
}) {
  const [saving, wait] = useState(false)
  function remove(index: number) {
    const [first, ...extra] = markParts(value).filter((_, i) => i !== index)
    if (first)
      set({ ...first, extra, id: value.id, color: value.color, note: value.note, question: value.question })
  }
  return (
    <form
      className="er-editor"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving) return
        wait(true)
        try {
          await onSave(value)
        } catch {
          wait(false)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !saving) close()
      }}
    >
      <fieldset disabled={saving}>
        <div className="er-row">
          {Object.entries(colors).map(([color, label]) => (
            <button
              type="button"
              key={color}
              data-color={color}
              title={label}
              aria-label={label}
              aria-pressed={value.color === color}
              onClick={() => set({ ...value, color: color as Mark['color'] })}
            />
          ))}
          <button
            type="button"
            aria-pressed={value.question}
            onClick={() => set({ ...value, question: !value.question })}
          >
            待问
          </button>
          <button className="er-collect" type="button" onClick={collect}>
            ＋ 添加材料
          </button>
        </div>
        <Parts mark={value} doc={doc} locate={locate} remove={remove} />
        <textarea
          autoFocus
          placeholder={value.question ? '想弄懂什么？' : '写下备注…'}
          value={value.note}
          onChange={(e) => set({ ...value, note: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form?.requestSubmit()
          }}
        />
        <div className="er-row">
          <button type="button" onClick={close}>
            取消
          </button>
          <button className="er-primary">保存</button>
        </div>
      </fieldset>
    </form>
  )
}

export function Notes({
  children,
  paper,
  doc,
  locate,
  edit,
  remove,
  ask,
}: {
  children: ReactNode
  ask: (m: Mark) => void
  paper: Paper
  doc?: PDFDocumentProxy
  locate: (m: Anchor) => void
  edit: (m: Mark) => void
  remove: (m: Mark) => void
}) {
  const [waiting, filter] = useState(false)
  const marks = paper.marks
    .filter((m) => !waiting || m.question)
    .sort((a, b) => a.page - b.page || (a.boxes[0]?.y ?? 0) - (b.boxes[0]?.y ?? 0))
  return (
    <>
      <div className="er-row">
        <button aria-pressed={!waiting} onClick={() => filter(false)}>
          全部 {paper.marks.length + paper.pins.length}
        </button>
        <button aria-pressed={waiting} onClick={() => filter(true)}>
          待问 {paper.marks.filter((m) => m.question).length}
        </button>
      </div>
      {!marks.length && (waiting || !paper.pins.length) && (
        <p className="er-hint">
          {waiting ? '选中原文后可以把疑问留在这里。' : '选中文字或框选图表，写备注或暂存问题。'}
        </p>
      )}
      {!waiting && children}
      {marks.map((m) => (
        <article className="er-mark" key={m.id} data-color={m.color}>
          <Parts mark={m} doc={doc} locate={locate} />
          {m.note && <p>{m.note}</p>}
          <div className="er-row">
            <button onClick={() => ask(m)}>提问</button>
            <MaterialButton items={markParts(m)} note={m.note} />
            <button onClick={() => edit(m)}>编辑</button>
            <button onClick={() => remove(m)}>
              {m.image || m.extra?.length || m.note || m.question ? '移除批注' : '取消划线'}
            </button>
          </div>
        </article>
      ))}
    </>
  )
}
