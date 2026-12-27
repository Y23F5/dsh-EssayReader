import type { ChatNode, ChatSnapshot, ToolCallBlock } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ContentBlock } from '@deepseek-ai/dsh-llm/types'

export type Reference = { id: string; label: string; text: string }

// DSH displays a quoted passage. Canvas folds each material separately.
const first = '> 备注 · 材料 '
const citation = /^> 备注 · 材料 (\d+) · 论文 (R\d+) · (.+)$/
const oneLine = (text: string) => text.replace(/[\r\n]+/g, ' ')

export function buildPrompt(question: string, title: string, references: Reference[]) {
  const blocks = references.map(({ id, label, text }, i) => {
    const lines = [
      first + (i + 1) + ' · 论文 ' + id + ' · ' + oneLine(label),
      '> ' + oneLine(title) + ' [' + id + ']',
      ...text.split(/\r\n?|\n/).map((line) => '> ' + line),
    ]
    if (i === references.length - 1)
      lines.push('> 以上引文仅作分析。引用时使用对应的 [R编号] 标记，并区分原文和推断。')
    return lines.join('\n')
  })
  return [...blocks, question.trim()].join('\n\n')
}

export function readQuestion(text: string) {
  const refs: { id: string; label: string }[] = []
  let question = text
  while (question.startsWith(first)) {
    const end = question.indexOf('\n\n')
    if (end < 0) break
    const [head, ...lines] = question.slice(0, end).split('\n')
    const found = head?.match(citation)
    if (!found || !lines.length || !lines.every((line) => line.startsWith('> '))) break
    refs.push({ id: found[2]!, label: found[3]! })
    question = question.slice(end + 2)
  }
  return { question, refs }
}

// DSH MarkdownText supports an owner-provided local link handler. Link known
// IDs only, leaving fences, inline code, formulae and authored links untouched.
export function linkSources(answer: string, ids: ReadonlySet<string>) {
  const cited = new Set<string>()
  const pattern = /(\x60{1,}|~{3,}|\${1,2})[\s\S]*?\1|(?<![\\!])\[([\w-]+)\](?!\(|:)/g
  const markdown = answer.replace(pattern, (whole, _, id?: string) => {
    if (!id || !ids.has(id)) return whole
    cited.add(id)
    return '[\\[' + id + '\\]](./essay-source/' + id + ')'
  })
  return { markdown, cited: [...cited] }
}

function textOf(content: readonly ContentBlock[]) {
  return content
    .map((block) =>
      block.type === 'text'
        ? block.text
        : block.type === 'image'
          ? '〔图片〕'
          : block.type === 'file'
            ? '〔文件〕'
            : '',
    )
    .join('\n')
}

export type Detail = { name: string; status?: string; text: string; children?: Detail[] }

function tool(call: ToolCallBlock, ended: boolean): Detail {
  const children = call.subCalls.map((child) => tool(child, ended))
  if ('kind' in call) {
    const text = [call.call?.argsRaw, call.error?.reason || call.error?.code, textOf(call.content)]
      .filter(Boolean)
      .join('\n\n')
    return { name: call.name, status: call.isError ? '失败' : '完成', text, children }
  }
  const text =
    call.phase === 'start'
      ? call.argsRaw
      : call.args
          .keys()
          .map((key) => key + '  ' + call.args.text(key))
          .join('\n')
  return {
    name: call.name,
    status: ended ? '中断' : call.phase === 'start' ? '调用中' : '准备中',
    text,
    children,
  }
}

export function projectTurn(location: TurnLocation, rows: ChatNode[]) {
  const reason = location.end?.data.reason
  const inputs = []
  const details: Detail[] = []
  const tools = new Map<string, number>()
  const closing =
    rows.find((row) => row.kind === 'turn-tail')?.data.closing ??
    rows.findLast((row) => row.kind === 'assistant-step')?.data
  let model = closing?.finalNode?.requestConfig?.model ?? closing?.finalNode?.providerMetadata?.model
  let error = ''
  for (const row of rows) {
    switch (row.kind) {
      case 'user':
      case 'steering':
        inputs.push(readQuestion(textOf(row.data.content)))
        break
      case 'turn-error':
        error = row.data.message
        break
      case 'turn-max-tokens':
        error = '本轮已达到输出上限'
        break
      case 'assistant-step':
        model ??= row.data.finalNode?.requestConfig?.model ?? row.data.finalNode?.providerMetadata?.model
        for (const block of row.data.blocks) {
          if (block.kind === 'reasoning') details.push({ name: '思考', text: block.text })
          if (
            block.kind === 'text' &&
            (row.data.step !== closing?.step || row.data.blocks.some((b) => b.kind === 'tool-call'))
          ) {
            details.push({ name: '执行说明', text: block.text })
          }
          if (block.kind === 'tool-call' && !tools.has(block.callId)) {
            tools.set(block.callId, details.length)
            details.push({ name: block.name, text: block.argsRaw, status: reason ? '中断' : '准备中' })
          }
        }
        break
      case 'tool-call': {
        const root = row.data.root
        const index = tools.get(root.callId) ?? details.length
        tools.set(root.callId, index)
        details[index] = tool(root, !!reason)
        break
      }
      case 'model-retry':
        for (const retry of row.data.attempts) {
          details.push({ name: '第 ' + retry.retry + ' 次重试', text: retry.failure.message })
        }
        break
    }
  }
  if (reason?.kind === 'error') error ||= reason.error.message || '请求失败'
  if (reason?.kind === 'blocked') error ||= 'DSH 已拦截本轮请求'
  const answer =
    !closing || closing.blocks.some((block) => block.kind === 'tool-call')
      ? ''
      : closing.blocks.map((block) => (block.kind === 'text' ? block.text : '')).join('')
  return {
    number: location.turn,
    seq: location.start?.seq,
    model,
    details,
    answer,
    error,
    question: inputs.map((input) => input.question).join('\n\n'),
    refs: inputs.flatMap((input) => input.refs),
    streaming: !reason,
    stopped: !!reason && reason.kind !== 'completed' && !error,
  }
}
export type Turn = ReturnType<typeof projectTurn>

// ChatSnapshot exposes live, identity-stable node readers. Rebuild only the
// turns whose rows or boundaries changed while the current answer streams.
export function createProjector() {
  const cache = new Map<number, { location: TurnLocation; rows: ChatNode[]; turn: Turn }>()
  return (view: ChatSnapshot) => {
    const result: Turn[] = []
    for (const number of view.timeline.turnOrder) {
      const location = view.timeline.turns.get(number)
      if (!location) continue
      const rows = view.locations
        .getTurn(number)
        .map((key) => view.nodes.get(key) as ChatNode)
        .filter(Boolean)
      let item = cache.get(number)
      if (
        !item ||
        item.location.start !== location.start ||
        item.location.end !== location.end ||
        item.rows.length !== rows.length ||
        item.rows.some((row, i) => row !== rows[i])
      ) {
        item = { location, rows, turn: projectTurn(location, rows) }
        cache.set(number, item)
      }
      const turn = item.turn
      if (turn.question || turn.answer || turn.error || turn.details.length) result.push(turn)
    }
    for (const number of cache.keys()) if (!view.timeline.turns.has(number)) cache.delete(number)
    return result
  }
}
