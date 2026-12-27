import { useState, type PointerEvent } from 'react'
import type { Anchor, Box } from './document.ts'

type Point = { x: number; y: number }
const point = (e: PointerEvent<HTMLDivElement>) => {
  const r = e.currentTarget.getBoundingClientRect()
  const fit = (n: number) => Math.max(0, Math.min(n, 1))
  return { x: fit((e.clientX - r.x) / r.width), y: fit((e.clientY - r.y) / r.height) }
}
const rect = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
})

export function Crop({ page, capture }: { page: number; capture: (a: Anchor) => void }) {
  const [from, set] = useState<Point>()
  const [box, drag] = useState<Box>()
  function end() {
    set(undefined)
    drag(undefined)
  }
  return (
    <div
      className="er-crop"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        set(point(e))
      }}
      onPointerMove={(e) => {
        if (from) drag(rect(from, point(e)))
      }}
      onPointerCancel={end}
      onPointerUp={(e) => {
        e.stopPropagation()
        if (!from) return
        const b = rect(from, point(e))
        end()
        if (b.w > 0.01 && b.h > 0.01) capture({ page, boxes: [b], text: '原页截图', image: true })
      }}
    >
      {box && (
        <i
          style={{
            left: 100 * box.x + '%',
            top: 100 * box.y + '%',
            width: 100 * box.w + '%',
            height: 100 * box.h + '%',
          }}
        />
      )}
    </div>
  )
}
