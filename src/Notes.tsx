import { useState } from 'react'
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

export function Paint({ marks, focus }: { marks: Mark[]; focus?: Anchor }) {
  return (
    <div className="er-paint">
      {marks.map((mark) => (
        <div key={mark.id} data-color={mark.color}>
          {mark.boxes.map((b, i) => (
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

export function MarkEditor({
  mark,
  onSave,
  close,
}: {
  mark: Mark
  onSave: (value: Mark) => void
  close: () => void
}) {
  const [value, set] = useState(mark)
  return (
    <form
      className="er-editor"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(value)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
      }}
    >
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
      </div>
      <blockquote>{value.text}</blockquote>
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
    </form>
  )
}

export function Notes({
  paper,
  locate,
  edit,
  remove,
  ask,
}: {
  ask: (m: Mark) => void
  paper: Paper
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
          全部 {paper.marks.length}
        </button>
        <button aria-pressed={waiting} onClick={() => filter(true)}>
          待问 {paper.marks.filter((m) => m.question).length}
        </button>
      </div>
      {!marks.length && (
        <p className="er-hint">
          {waiting ? '选中原文后可以把疑问留在这里。' : '选中原文即可划线、写备注或暂存问题。'}
        </p>
      )}
      {marks.map((m) => (
        <article className="er-mark" key={m.id} data-color={m.color}>
          <button className="er-locate" onClick={() => locate(m)}>
            第 {m.page} 页 {m.question ? ' · 待问' : ''}
            <blockquote>{m.text}</blockquote>
          </button>
          {m.note && <p>{m.note}</p>}
          <div className="er-row">
            <button onClick={() => ask(m)}>提问</button>
            <button onClick={() => edit(m)}>编辑</button>
            <button onClick={() => remove(m)}>取消划线</button>
          </div>
        </article>
      ))}
    </>
  )
}
