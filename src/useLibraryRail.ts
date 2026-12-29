import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import type { Catalog } from './libraryTypes.ts'

type Preferences = { pinned: boolean; width: number; expanded: string[]; library: string }
function load(key: string, catalog: Catalog): Preferences {
  const first = catalog.libraries[0]?.id ?? ''
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (p && Array.isArray(p.expanded) && Number.isFinite(p.width))
      return {
        pinned: p.pinned === true,
        width: Math.max(220, Math.min(520, p.width)),
        expanded: p.expanded,
        library: p.library === '' || catalog.libraries.some((l) => l.id === p.library) ? p.library : first,
      }
  } catch {}
  return { pinned: true, width: 286, expanded: [first], library: first }
}

export function useLibraryRail(catalog: Catalog, reading: boolean, blocked: boolean, hostExpanded: boolean) {
  const key = 'dsh-essay-reader.tree.' + (catalog.libraries[0]?.id ?? 'setup')
  const [saved] = useState(() => load(key, catalog))
  const [lib, setLib] = useState(saved.library)
  const [expanded, expand] = useState(() => new Set(saved.expanded))
  const [pinned, pin] = useState(saved.pinned)
  const [width, resize] = useState(saved.width)
  const [space, measure] = useState(0)
  const [mode, setMode] = useState<'closed' | 'hover' | 'click'>('closed')
  const [resizing, setResizing] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const sidebar = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const timer = useRef<number>(undefined)
  const canPin = !hostExpanded && space >= 980
  const fixed = reading && pinned && canPin
  const visible = !reading || fixed || mode !== 'closed'
  const maxWidth = Math.max(220, Math.min(520, space - (fixed ? 760 : 24)))
  const actual = Math.min(width, maxWidth)
  const clear = () => window.clearTimeout(timer.current)
  function close() {
    clear()
    setMode('closed')
  }
  useLayoutEffect(() => {
    const el = container.current
    if (!el) return
    const observer = new ResizeObserver(() => measure(el.clientWidth))
    measure(el.clientWidth)
    observer.observe(el)
    return () => observer.disconnect()
  }, [catalog.root])
  useEffect(() => {
    if (!catalog.root) return
    if (resizing) return
    try {
      localStorage.setItem(key, JSON.stringify({ library: lib, expanded: [...expanded], pinned, width }))
    } catch {}
  }, [key, lib, expanded, pinned, width, resizing])
  useEffect(() => {
    close()
    return clear
  }, [reading, fixed])
  useEffect(() => {
    if (!reading || fixed || !visible) return
    if (blocked) {
      clear()
      return
    }
    function dismiss(e: PointerEvent) {
      if (
        e.target instanceof Node &&
        !button.current?.contains(e.target) &&
        !sidebar.current?.contains(e.target)
      )
        close()
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        e.preventDefault()
        close()
        button.current?.focus()
      }
    }
    if (
      mode === 'hover' &&
      !resizing &&
      !sidebar.current?.matches(':hover') &&
      !button.current?.matches(':hover')
    )
      leave()
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('keydown', escape)
    return () => {
      clear()
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('keydown', escape)
    }
  }, [reading, fixed, blocked, visible, mode, resizing])
  function leave() {
    clear()
    if (mode === 'hover' && !blocked && !resizing) timer.current = window.setTimeout(close, 230)
  }
  function toggle() {
    clear()
    if (fixed) {
      pin(false)
      close()
    } else setMode((m) => (m === 'click' ? 'closed' : 'click'))
  }
  function resizeTo(x: number) {
    resize(Math.round(Math.max(220, Math.min(maxWidth, x))))
  }
  return {
    container,
    lib,
    setLib,
    expanded,
    expand,
    sidebar,
    button,
    visible,
    fixed,
    close,
    actual,
    canPin,
    pin: () => {
      pin(!fixed)
      close()
    },
    trigger: {
      onClick: toggle,
      onPointerEnter(e: ReactPointerEvent) {
        clear()
        if (e.pointerType === 'mouse' && !fixed && !blocked && mode === 'closed')
          timer.current = window.setTimeout(() => setMode('hover'), 170)
      },
      onPointerLeave: leave,
      'aria-expanded': visible,
    },
    hover: {
      onPointerEnter: clear,
      onPointerLeave: leave,
      onFocusCapture: () => {
        clear()
        if (reading && !fixed) setMode('click')
      },
    },
    handle: {
      role: 'separator',
      tabIndex: 0,
      'aria-orientation': 'vertical' as const,
      'aria-label': '调整文献树宽度',
      'aria-valuenow': actual,
      'aria-valuemin': 220,
      'aria-valuemax': maxWidth,
      onPointerDown(e: ReactPointerEvent) {
        if (e.button !== 0) return
        clear()
        e.preventDefault()
        setResizing(true)
        e.currentTarget.setPointerCapture(e.pointerId)
      },
      onPointerMove(e: ReactPointerEvent) {
        if (e.currentTarget.hasPointerCapture(e.pointerId) && sidebar.current)
          resizeTo(e.clientX - sidebar.current.getBoundingClientRect().left)
      },
      onLostPointerCapture: () => setResizing(false),
      onKeyDown(e: React.KeyboardEvent) {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          resizeTo(actual + (e.key === 'ArrowLeft' ? -16 : 16))
        }
      },
      onDoubleClick: () => resizeTo(286),
    },
  }
}
