import { createContext, useContext } from 'react'
import type { Anchor } from './document.ts'
import { MaterialButton } from './MaterialButton.tsx'

type Actions = {
  appending: boolean
  annotate: (parts: Anchor[], question: boolean) => void
  ask: (parts: Anchor[]) => void
}
export const AnnotationContext = createContext<Actions | null>(null)

export function MaterialActions({ items, close }: { items: Anchor[]; close?: () => void }) {
  const actions = useContext(AnnotationContext)!
  function annotate(waiting = false) {
    close?.()
    actions.annotate(items, waiting)
  }
  return (
    <>
      {actions.appending ? (
        <button type="button" className="er-append" onClick={() => annotate()}>
          加入当前批注
        </button>
      ) : (
        <>
          <button type="button" onClick={() => annotate()}>
            {items[0]?.image ? '批注' : '备注'}
          </button>
          <button type="button" onClick={() => annotate(true)}>
            待问
          </button>
        </>
      )}
      <button
        type="button"
        onClick={() => {
          close?.()
          actions.ask(items)
        }}
      >
        提问
      </button>
      <MaterialButton items={items} />
    </>
  )
}
