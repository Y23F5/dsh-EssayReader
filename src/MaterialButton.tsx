import { createContext, useContext, type ComponentType } from 'react'
import type { Anchor } from './document.ts'

export type MaterialProps = { items: Anchor[]; note?: string }
export const MaterialEntry = createContext<ComponentType<MaterialProps> | undefined>(undefined)
export function MaterialButton(props: MaterialProps) {
  const Entry = useContext(MaterialEntry)
  return Entry && props.items.length ? <Entry {...props} /> : null
}
