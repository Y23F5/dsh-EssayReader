import { useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { type Paper } from './document.ts'
import { readQuestion } from './dsh/turns.ts'
import { links } from './pdf.ts'

export type Destination = { id: string; source?: string } & (
  | { kind?: 'chat'; session: string; turn: number }
  | { kind: 'region' | 'notes'; pin?: string }
)
type Link = { id: string; title: string }
export function installReturn(ctx: Context, open: (dest: Destination) => void) {
  const sessions = new Map<string, Link>()
  const watches = new Set<() => void>()
  const subscribe = (fn: () => void) => {
    watches.add(fn)
    return () => {
      watches.delete(fn)
    }
  }
  function connect(session: string, paper: Pick<Paper, 'id' | 'title'>) {
    if (sessions.get(session)?.title === paper.title) return
    sessions.set(session, { id: paper.id, title: paper.title })
    watches.forEach((notify) => notify())
  }
  function LinkBack({ session, turn }: { session: SessionId; turn: number }) {
    const paper = useSyncExternalStore(subscribe, () => sessions.get(session))
    if (!paper) return null
    const view = ctx.uiConversation.binding(session).target('chat').getSnapshot()
    const refs =
      view?.locations.getTurn(turn).flatMap((key) => {
        const row = view.nodes.get(key) as ChatNode
        if (row?.kind !== 'user') return []
        const text = row.data.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
        return readQuestion(text).refs
      }) ?? []
    const back = (source?: string) => open({ id: paper.id, session, turn, source })
    return (
      <div className="er-jump">
        {refs.length ? (
          refs.map((ref) => (
            <Button key={ref.id} size="sm" title={paper.title} onClick={() => back(ref.id)}>
              ↖ 论文 · {ref.label} [{ref.id}]
            </Button>
          ))
        ) : (
          <Button size="sm" title={paper.title} onClick={() => back()}>
            ↖ 回到论文
          </Button>
        )}
      </div>
    )
  }
  ctx.slots.inject('conversation.chat.turnTail', () =>
    ctx.slots.register({ name: 'conversation.chat.turnTail', id: 'essayReader' }, ({ sessionId, turn }) => (
      <LinkBack session={sessionId} turn={turn.turn} />
    )),
  )
  async function refresh() {
    const index = await links()
    sessions.clear()
    for (const p of index) for (const id of p.sessions) sessions.set(id, { id: p.id, title: p.title })
    watches.forEach((notify) => notify())
  }
  void refresh().catch(() => {})
  return Object.assign(connect, { refresh })
}
