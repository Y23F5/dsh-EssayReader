import type { ILayout } from '@deepseek-ai/dsh-client-ui-layout/client'

// DSH 0.4 exposes toggleSidebar(), but only AppFrame reports the resulting posture.
// A wide toggle forgets the drag width. Narrow toggles control a separate drawer.
const wide = 1024
const defaultWidth = 280

export function readingSidebar(layout: ILayout) {
  let restore = false
  let waiting: ResizeObserver | undefined
  let job = 0

  function stopWaiting() {
    waiting?.disconnect()
    waiting = undefined
    cancelAnimationFrame(job)
  }

  function attach(root: HTMLElement, report: (expanded: boolean) => void) {
    const frame = root.closest<HTMLElement>(':has(> [data-shell-overlay]):has(> [data-shell-bottom])')
    if (!frame) return
    stopWaiting()
    const collapsed = () => frame.hasAttribute('data-sidebar-collapsed')
    // DailyDesk can suppress the workspace column without changing DSH's
    // saved width. Keep the document tree available on hover in quiet mode.
    const floating = () => frame.hasAttribute('data-dd-quiet') || !collapsed()
    const isWide = () => frame.getBoundingClientRect().width >= wide
    const observe = new MutationObserver(() => {
      if (isWide() && !collapsed()) restore = false
      report(floating())
    })
    observe.observe(frame, { attributes: true, attributeFilter: ['data-sidebar-collapsed', 'data-dd-quiet'] })
    report(floating())
    job = requestAnimationFrame(() => {
      if (document.documentElement.hasAttribute('data-dd-managed')) return
      if (!isWide() || collapsed() || frame.hasAttribute('data-dragging')) return
      restore = false
      if (parseFloat(frame.style.gridTemplateColumns) !== defaultWidth) return
      restore = true
      layout.toggleSidebar()
    })

    const release = () => {
      if (isWide()) {
        stopWaiting()
        restore = false
        if (frame.isConnected && collapsed()) layout.toggleSidebar()
      }
    }
    return () => {
      cancelAnimationFrame(job)
      observe.disconnect()
      if (!restore) return
      if (isWide()) release()
      else {
        // Let the host process its breakpoint before restoring the wide column.
        waiting = new ResizeObserver(() => {
          cancelAnimationFrame(job)
          job = requestAnimationFrame(() => {
            job = requestAnimationFrame(release)
          })
        })
        waiting.observe(frame)
      }
    }
  }
  return { attach, stopWaiting }
}
