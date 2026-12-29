import { useLayoutEffect, useRef } from 'react'
import type { MouseEvent } from 'react'
import type { Work } from './libraryTypes.ts'

export type PaperAction = 'info' | 'renamePaper' | 'membership' | 'versions' | 'copy' | 'reveal' | 'remove'
export type MenuTarget = { work: string; library: string; x: number; y: number; owner: HTMLElement }
export function anchorMenu(e: MouseEvent<HTMLElement>, library: string, work: Work): MenuTarget {
  e.preventDefault()
  e.stopPropagation()
  const owner = e.currentTarget
  const rect = owner.getBoundingClientRect()
  const pointer = e.type === 'contextmenu' && (e.clientX || e.clientY)
  return {
    library,
    work: work.id,
    owner,
    x: pointer ? e.clientX : rect.right,
    y: pointer ? e.clientY : rect.bottom + 4,
  }
}

type Props = { target: MenuTarget; work: Work; close: () => void; choose: (action: PaperAction) => void }

export function PaperMenu({ target, work, close, choose }: Props) {
  const menu = useRef<HTMLDivElement>(null)
  const dismiss = useRef(close)
  dismiss.current = close
  useLayoutEffect(() => {
    const el = menu.current!
    el.showPopover()
    const { width, height } = el.getBoundingClientRect()
    el.style.left = Math.max(8, Math.min(target.x, innerWidth - width - 8)) + 'px'
    el.style.top = Math.max(8, Math.min(target.y, innerHeight - height - 8)) + 'px'
    el.querySelector('button')?.focus({ preventScroll: true })
    const hide = () => dismiss.current()
    const outside = (e: Event) => {
      if (!el.contains(e.target as Node)) hide()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', hide)
    window.addEventListener('blur', hide)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', hide)
      window.removeEventListener('blur', hide)
      if (el.matches(':popover-open')) el.hidePopover()
    }
  }, [target])
  function item(action: PaperAction, label: string, icon: string, next = false) {
    return (
      <button role="menuitem" onClick={() => choose(action)}>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d={icon} />
        </svg>
        <span className="erl-grow">{label}</span>
        {next && <span aria-hidden="true">›</span>}
      </button>
    )
  }
  return (
    <div
      ref={menu}
      popover="manual"
      className="erl-context"
      role="menu"
      aria-label="论文操作"
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          e.stopPropagation()
          close()
          const origin = target.owner
          ;(origin.matches('button') ? origin : origin.querySelector('button'))?.focus({
            preventScroll: true,
          })
          return
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        e.stopPropagation()
        const rows = Array.from(e.currentTarget.querySelectorAll('button'))
        const i = rows.indexOf(document.activeElement as HTMLButtonElement)
        rows[
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? rows.length - 1
              : (i + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length
        ]?.focus()
      }}
    >
      <div className="erl-cut" title={work.title}>
        {work.title}
      </div>
      {item('info', '查看论文详情', 'M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20M12 11v5M12 7v.5')}
      {item('reveal', '在资源管理器中显示', 'M3 19V5h7l2 3h9v11zM3 11h18')}
      {item('copy', '复制文件路径', 'M9 9h11v12H9zM5 15H3V3h12v2')}
      <hr />
      {item('renamePaper', '重命名', 'M4 16 16 4l4 4L8 20H4zM13 7l4 4')}
      {item('membership', '所属文献库', 'M4 4v16M9 4v16M14 5l5 15', true)}
      {item('versions', '版本与来源', 'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5', true)}
      {target.library && (
        <>
          <hr />
          {item('remove', '从当前文献库移出', 'M4 5h16v14H4zM8 12h8')}
        </>
      )}
    </div>
  )
}
