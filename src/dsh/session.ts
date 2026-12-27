import { useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { ModelDirectory } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createProjector, readQuestion, type Turn } from './turns.ts'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    essayReader: unknown
  }
}

const source = 'essayReader'

export async function createSession(ctx: Context, previous?: SessionId) {
  const list = ctx.sessions.list.getSnapshot()
  const current = previous ?? list.ids.find((id) => list.byId[id]?.retainedBy.mainView)
  const space = ctx.workspaces.list
    .getSnapshot()
    .items.find((workspace) => current && workspace.sessionIds.includes(current))
  return ctx.sessions.create(
    space ? { workspaceId: space.workspaceId } : { cwd: current && list.byId[current]?.cwd },
  )
}

export async function paperModel(ctx: Context, session: string | undefined, signal: AbortSignal) {
  const id = session as SessionId | undefined
  if (!id || !ctx.sessions.list.getSnapshot().byId[id]) return
  return ctx.sessions.using(id, { source, signal }, async (ref) => {
    await ref.ready
    const directory = ctx.modelDirectories.directoryFor(id)
    const state = await directory.load()
    if (state.pending) throw Error('正在切换模型，请稍后再试。')
    return state.current
  })
}

function queued(session: SessionFace) {
  const inbox = session.projections.faceOf('inbox').getSnapshot() as InboxState | undefined
  return !!(inbox?.['next-turn'].length || inbox?.['next-step'].some((item) => item.source.kind === 'user'))
}

// Each RPC owns its own reference. Switching documents releases the display
// immediately without orphaning a submission that has already started.
export async function send(
  ctx: Context,
  id: SessionId,
  text: string,
  signal: AbortSignal,
  images: { name: string; url: string }[],
) {
  await ctx.sessions.using(id, { source, signal }, async (ref) => {
    const { session } = await ref.ready
    const state = session.getSnapshot()
    if (state.removed || state.openError) throw Error(state.openError?.message || '会话已移除')
    if (state.running || state.pendingSubmissions.length || queued(session) || state.awaitingFirstTurn) {
      throw Error('会话中有尚未处理完的问题，请在 DSH 查看进度。')
    }
    const models = ctx.modelDirectories.directoryFor(id).store.getSnapshot()
    if (models.pending) throw Error('正在切换模型，请稍后再试。')
    if (models.routable === false) throw Error('当前模型不可用，请选择其他模型。')
    signal.throwIfAborted()
    const first =
      state.blank && !ctx.sessions.list.getSnapshot().byId[id]?.title ? readQuestion(text) : undefined
    const receipt = session.beginSubmission({
      mode: 'queue',
      text,
      attachments: images.map(({ name, url }) => ({ type: 'image', value: { name, previewUrl: url } })),
    })
    try {
      const result = await session.prompt(
        [
          { type: 'text', text },
          ...images.map(({ name, url }) => ({
            type: 'image' as const,
            name,
            data: url.slice(url.indexOf(',') + 1),
            mediaType: 'image/png' as const,
          })),
        ],
        'queue',
        signal,
        receipt.requestId,
      )
      if (!result.ok) throw Error(result.error.message)
    } catch (e) {
      receipt.abandon()
      throw e
    }
    // The default title comes from the first line, which is a materials header here.
    if (first?.refs.length) {
      const title = Array.from(first.question.trim().replace(/\s+/g, ' ')).slice(0, 60).join('')
      const current = ctx.sessions.list.getSnapshot().byId[id]?.title
      if (title && (!current || current.startsWith('> 备注 · 材料 '))) {
        await session.rename(title).catch(() => undefined)
      }
    }
  })
}

export async function cancel(ctx: Context, id: SessionId) {
  await ctx.sessions.using(id, { source }, async (ref) => {
    const { session } = await ref.ready
    const result = await session.cancel()
    if (!result.ok) throw Error(result.error.message)
  })
}

interface History {
  id?: SessionId
  session?: SessionFace
  directory?: ModelDirectory
  turns: Turn[]
  loading?: boolean
  older?: boolean
  loadingOlder?: boolean
  running?: boolean
  waiting?: boolean
  pending?: string
  error?: string
}

export function useHistory(ctx: Context, id: SessionId | undefined, retry: number) {
  const [history, publish] = useState<History>({ turns: [] })
  useEffect(() => {
    if (!id) {
      publish({ turns: [] })
      return
    }
    publish({ id, turns: [], loading: true })
    const project = createProjector()
    const stops: Array<() => void> = []
    let disposed = false
    let frame = 0
    async function start(sessionId: SessionId) {
      const ref = ctx.sessions.retain(sessionId, { source, facets: { conversation: true } })
      stops.push(() => ref.release())
      const binding = await ref.ready
      if (disposed) return
      const { session } = binding
      const chat = ctx.uiConversation.binding(binding).target('chat')
      const directory = ctx.modelDirectories.directoryFor(sessionId)
      const render = () => {
        frame = 0
        if (disposed) return
        const view = chat.getSnapshot()
        const state = session.getSnapshot()
        const submission = state.pendingSubmissions[0]
        publish({
          id,
          session,
          directory,
          turns: view ? project(view) : [],
          loading: state.openState === 'loading',
          older: state.hasMore,
          loadingOlder: state.loadingOlder,
          running: state.running,
          waiting: !!submission || state.awaitingFirstTurn || queued(session),
          pending: submission && readQuestion(submission.text).question,
          error:
            state.openError?.message ??
            (state.removed
              ? '会话已移除，请新建会话。'
              : state.historyLoadStatus === 'error'
                ? '读取更早的对话失败。'
                : undefined),
        })
      }
      const update = () => {
        if (!frame && !disposed) frame = requestAnimationFrame(render)
      }
      stops.push(
        session.subscribe(update),
        chat.subscribe(update),
        session.projections.faceOf('inbox').subscribe(update),
      )
      render()
    }
    void start(id).catch((e) => {
      if (!disposed) publish({ id, turns: [], error: String(e) })
    })
    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      for (const stop of stops.reverse()) stop()
    }
  }, [ctx, id, retry])
  return history.id === id ? history : ({ id, turns: [], loading: !!id } as History)
}
