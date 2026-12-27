import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { buildPrompt, type Reference } from './turns.ts'
import { cancel, createSession, send, useHistory } from './session.ts'
import { Models } from './Models.tsx'
import { Reply } from './Turn.tsx'
import css from './chat.css'

export interface ReaderChatProps {
  ctx: Context
  reveal?: { session: string; turn: number }
  title: string
  sessionId?: string
  sessionIds: string[]
  onSession: (sessionId: string) => Promise<void>
  references: Reference[]
  prepare: () => Promise<{ name: string; url: string }[]>
  onSent: (sessionId: string) => void
  onCite: (refId: string) => void
  onPin: (session: string, turn: number, text: string, refIds: string[]) => void
  draft?: { key: string; text: string }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function ReaderChat({
  ctx,
  title,
  sessionId,
  sessionIds,
  onSession,
  references,
  prepare,
  onSent,
  onCite,
  onPin,
  draft,
  reveal,
}: ReaderChatProps) {
  const id = sessionId as SessionId | undefined
  const list = ctx.sessions.list
  const sessions = useSyncExternalStore(list.subscribe, list.getSnapshot)
  const interactions = ctx.uiSession.pendingInteractions
  const pending = useSyncExternalStore(interactions.subscribe, interactions.getSnapshot)
  const needsAction = !!id && pending.has(id)
  const [retry, refresh] = useState(0)
  const history = useHistory(ctx, id, retry)
  const [question, edit] = useState('')
  const [error, report] = useState('')
  const [busy, setBusy] = useState<'new' | 'send' | 'stop'>()
  const [choose, setChoose] = useState<string>()
  const field = useRef<HTMLTextAreaElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const lastDraft = useRef<string | undefined>(undefined)
  const request = useRef<AbortController | null>(null)
  const ids = useMemo(
    () => new Set(history.turns.flatMap((turn) => turn.refs.map((ref) => ref.id))),
    [history.turns],
  )
  const choices = new Set(sessionIds)
  if (id) choices.add(id)
  const blocked = !!busy || history.loading || history.waiting || history.running || needsAction
  const canSend = !!question.trim() && !blocked && (!id || !!history.session)

  useLayoutEffect(() => {
    if (!draft || lastDraft.current === draft.key) return
    lastDraft.current = draft.key
    edit((previous) =>
      previous.trim() && draft.text ? previous + '\n' + draft.text : previous || draft.text,
    )
    field.current?.focus()
  }, [draft])

  useLayoutEffect(() => {
    atBottom.current = true
  }, [id])
  useLayoutEffect(() => {
    const box = scroll.current
    if (box && atBottom.current) box.scrollTop = box.scrollHeight
  }, [history])

  const handled = useRef<typeof reveal>(undefined)
  useLayoutEffect(() => {
    if (!reveal || reveal === handled.current || id !== reveal.session || history.loading) return
    const node = scroll.current?.querySelector<HTMLElement>('[data-turn="' + reveal.turn + '"]')
    if (node) {
      atBottom.current = false
      node.scrollIntoView({ block: 'start' })
      handled.current = reveal
    } else if (history.older && !history.loadingOlder && !history.error) {
      void history.session?.loadOlder().catch((e) => report(message(e)))
    }
  }, [history, id, reveal])

  async function start(model = false) {
    if (busy) return
    setBusy('new')
    report('')
    try {
      const created = await createSession(ctx, id)
      setChoose(model ? created : undefined)
      await onSession(created)
      if (!model) field.current?.focus()
    } catch (e) {
      report(message(e))
    } finally {
      setBusy(undefined)
    }
  }

  async function submit() {
    if (!canSend || request.current) return
    const controller = new AbortController()
    request.current = controller
    report('')
    setBusy('send')
    try {
      const next = id ?? (await createSession(ctx))
      if (!id) await onSession(next)
      controller.signal.throwIfAborted()
      atBottom.current = true
      const images = await prepare()
      await send(ctx, next, buildPrompt(question, title, references), controller.signal, images)
      edit((value) => (value === question ? '' : value))
      onSent(next)
    } catch (e) {
      if (!controller.signal.aborted)
        report(
          /does not support image/i.test(message(e))
            ? '当前模型只接收文字。切换到支持图片的模型后，可以直接重发。'
            : message(e),
        )
    } finally {
      request.current = null
      setBusy(undefined)
    }
  }

  async function stop() {
    request.current?.abort()
    if (!id || !history.running || busy === 'stop') return
    setBusy('stop')
    report('')
    try {
      await cancel(ctx, id)
    } catch (e) {
      report(message(e))
    } finally {
      setBusy(undefined)
    }
  }

  useEffect(() => {
    if (choose && history.directory) setChoose(undefined)
  }, [choose, history.directory])

  return (
    <section className="er-chat" aria-label="论文问答">
      <style>{css}</style>
      <header className="er-chat-bar">
        <select
          aria-label="切换本文会话"
          disabled={!!busy || !choices.size}
          value={id ?? ''}
          onChange={(e) => {
            report('')
            onSession(e.target.value)
          }}
        >
          {!id && (
            <option disabled value="">
              本文会话
            </option>
          )}
          {[...choices].map((item, i) => {
            const row = sessions.byId[item as SessionId]
            return (
              <option key={item} value={item}>
                {row?.title || (row?.blank ? '新会话' : row?.displayTitle || '会话') + ' ' + (i + 1)}
              </option>
            )
          })}
        </select>
        <button type="button" disabled={!!busy} onClick={() => void start()}>
          ＋ 新建
        </button>
        {id && (
          <button type="button" title="在 DSH 中打开完整对话" onClick={() => ctx.uiWorkspace.openSession(id)}>
            DSH ↗
          </button>
        )}
      </header>
      <div
        className="er-chat-scroll"
        ref={scroll}
        onScroll={(e) => {
          const box = e.currentTarget
          atBottom.current = box.scrollHeight - box.clientHeight - box.scrollTop < 44
        }}
      >
        {history.older && (
          <button
            type="button"
            className="er-chat-older"
            disabled={history.loadingOlder}
            onClick={() => {
              atBottom.current = false
              void history.session?.loadOlder().catch((e) => report(message(e)))
            }}
          >
            {history.loadingOlder ? '读取中…' : '查看更早的对话'}
          </button>
        )}
        {history.error && (
          <p role="alert">
            {history.error}{' '}
            <button type="button" onClick={() => refresh((n) => n + 1)}>
              重新读取
            </button>
          </p>
        )}
        {history.loading && <p className="er-chat-state">正在读取会话…</p>}
        {!history.loading &&
          !history.error &&
          !history.turns.length &&
          !history.waiting &&
          !history.running && (
            <div className="er-chat-empty">
              <strong>{references.length ? '从引文开始提问' : '读到哪里，问到哪里'}</strong>
              <span>
                {references.length
                  ? '可以继续添加其他页的引文。'
                  : '选中原文后添加引用，回答中的来源编号可以带你回到原处。'}
              </span>
            </div>
          )}
        {id &&
          history.turns.map((turn) => (
            <Reply
              key={id + ':' + turn.number}
              ctx={ctx}
              session={id}
              turn={turn}
              ids={ids}
              onCite={onCite}
              onPin={onPin}
            />
          ))}
        {history.pending && <div className="er-chat-question">{history.pending}</div>}
        {!history.turns.at(-1)?.streaming && (history.waiting || history.running) && (
          <p className="er-chat-state" role="status">
            {history.running ? '正在回答…' : '等待 DSH 处理…'}
          </p>
        )}
      </div>
      {id && needsAction && (
        <button type="button" className="er-chat-action" onClick={() => ctx.uiWorkspace.openSession(id)}>
          在 DSH 中处理待确认请求 ↗
        </button>
      )}
      {error && (
        <div className="er-chat-warning" role="alert">
          <span>{error}</span>
          <button type="button" aria-label="关闭提示" onClick={() => report('')}>
            ×
          </button>
        </div>
      )}
      <div className="er-chat-compose">
        <textarea
          ref={field}
          rows={3}
          aria-label="输入问题"
          value={question}
          onChange={(e) => edit(e.target.value)}
          placeholder={references.length ? '想了解引文中的哪一部分？' : '输入问题，Shift + Enter 换行'}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault()
              if (!e.repeat) void submit()
            }
          }}
        />
        <div className="er-chat-controls">
          {history.directory ? (
            <Models
              key={id}
              directory={history.directory}
              initialOpen={choose === id}
              disabled={!!blocked}
              report={report}
            />
          ) : (
            <button
              type="button"
              disabled={!!busy || !!id}
              title="新建本文会话并选择 DSH 模型"
              onClick={() => void start(true)}
            >
              {id ? '读取模型…' : '选择模型 ⌄'}
            </button>
          )}
          {history.running || busy === 'send' ? (
            <button
              type="button"
              className="er-chat-submit"
              disabled={busy === 'stop'}
              onClick={() => void stop()}
            >
              停止
            </button>
          ) : (
            <button
              type="button"
              className="er-chat-submit"
              disabled={!canSend}
              title="发送问题 (Enter)"
              onClick={() => void submit()}
            >
              发送
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
