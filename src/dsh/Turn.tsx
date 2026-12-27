import { useMemo, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { MarkdownDelegateProvider, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { linkSources, type Detail, type Turn } from './turns.ts'

const labels = { code: { copyLabel: '复制代码', copiedLabel: '已复制' }, footnotes: '脚注' }

function Step({ step }: { step: Detail }) {
  const [visible, show] = useState(false)
  return (
    <details onToggle={(e) => show(e.currentTarget.open)}>
      <summary>
        {step.name} {step.status && <span>· {step.status}</span>}
      </summary>
      {visible && (
        <>
          {step.text && <pre>{step.text}</pre>}
          {step.children?.map((item, i) => (
            <Step step={item} key={i} />
          ))}
        </>
      )}
    </details>
  )
}

interface Props {
  ctx: Context
  session: string
  turn: Turn
  ids: ReadonlySet<string>
  onCite: (id: string) => void
  onPin: (session: string, turn: number, text: string, refIds: string[]) => void
}

type Canvas = { open(at: { session: string; turn: number; seq?: number }): void }

export function Reply({ ctx, session, turn, ids, onCite, onPin }: Props) {
  const body = useRef<HTMLDivElement>(null)
  const [expanded, show] = useState(false)
  const canvas = ctx.get('adhdCanvas') as Canvas | undefined
  const { markdown, cited } = useMemo(
    () => (turn.streaming ? { markdown: turn.answer, cited: [] } : linkSources(turn.answer, ids)),
    [turn.answer, turn.streaming, ids],
  )
  const sources = [...new Set([...turn.refs.map((r) => r.id), ...cited])]
  const active = turn.details.findLast((item) => item.status === '调用中' || item.status === '准备中')
  function pin() {
    const selection = window.getSelection()
    const excerpt =
      selection && body.current?.contains(selection.anchorNode) && body.current.contains(selection.focusNode)
        ? selection.toString().trim()
        : ''
    onPin(session, turn.number, excerpt || turn.answer, sources)
  }
  return (
    <article className="er-chat-turn" data-turn={turn.number}>
      {turn.question && <div className="er-chat-question">{turn.question}</div>}
      {sources.length > 0 && (
        <div className="er-chat-sources" aria-label="回到原文">
          {sources.map((id) => {
            const label = turn.refs.find((ref) => ref.id === id)?.label
            return (
              <button type="button" key={id} title={label || '回到原文'} onClick={() => onCite(id)}>
                [{id}]{label && ' ' + label}
              </button>
            )
          })}
        </div>
      )}
      {!!turn.details.length && (
        <details className="er-chat-steps" onToggle={(e) => show(e.currentTarget.open)}>
          <summary>
            执行过程 · {turn.details.length}
            {active && ' · ' + active.name + ' ' + active.status}
          </summary>
          {expanded && turn.details.map((step, i) => <Step step={step} key={i} />)}
        </details>
      )}
      {turn.answer && (
        <div className="er-chat-answer" ref={body}>
          <MarkdownDelegateProvider
            openFile={(path) => {
              const id = path.match(/^\.\/essay-source\/([\w-]+)$/)?.[1]
              if (id && ids.has(id)) onCite(id)
            }}
          >
            <MarkdownText text={markdown} streaming={turn.streaming} labels={labels} />
          </MarkdownDelegateProvider>
        </div>
      )}
      {turn.error && <p role="alert">{turn.error}</p>}
      <div className="er-chat-byline">
        <span title={turn.model}>{turn.streaming ? '正在回答…' : turn.stopped ? '已停止' : turn.model}</span>
        {turn.answer && !turn.streaming && (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            title="可选中回答中的片段，未选中时放入整段回答"
            onClick={pin}
          >
            放到页边
          </button>
        )}
        {canvas?.open && (
          <button type="button" onClick={() => canvas.open({ session, turn: turn.number, seq: turn.seq })}>
            Canvas ↗
          </button>
        )}
      </div>
    </article>
  )
}
