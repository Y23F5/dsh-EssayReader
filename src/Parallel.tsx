import { useEffect, useMemo, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Anchor, Change, Paper, Translation } from './document.ts'
import { sentences, sourceOf, type Sentence } from './sentences.ts'
import type { Line } from './alignment.ts'
import { request } from './pdf.ts'

type Model = { provider: string; model: string; label: string }
type Props = {
  ctx: Context
  paper: Paper
  page: number
  doc: PDFDocumentProxy
  locate: (a: Anchor) => void
  ask: (a: Anchor[]) => void
  edit: (change: Change) => Promise<void>
  selected?: Anchor[]
}
export function Parallel({ ctx, paper, page, doc, locate, ask, edit, selected }: Props) {
  const [rows, show] = useState<Sentence[]>([])
  const [issues, flag] = useState(new Set<string>())
  const [models, catalog] = useState<Model[]>([])
  const [index, choose] = useState(0)
  const [status, tell] = useState('')
  const [busy, start] = useState(false)
  const [until, range] = useState(page)
  const [pending, change] = useState<{ key: string; value: string }>()
  const current = useRef<AbortController>(undefined)
  const list = useRef<HTMLDivElement>(null)
  const model = models[index]
  useEffect(() => {
    void ctx.remote.models
      .catalog()
      .then((r) => {
        if (!r.ok) throw Error(r.error.message)
        const items = r.value.groups.flatMap((g) =>
          g.models.map((m) => ({ provider: g.id, model: m.id, label: g.name + ' · ' + m.name })),
        )
        catalog(items)
        choose(
          Math.max(
            0,
            items.findIndex(
              (m) => m.model === r.value.default.model && m.provider === r.value.default.provider,
            ),
          ),
        )
        if (!items.length) tell('请在 DSH 中配置可用模型')
      })
      .catch((e) => tell(String(e)))
    return () => current.current?.abort()
  }, [ctx])
  useEffect(() => {
    let active = true
    range(page)
    show([])
    change(undefined)
    list.current?.scrollTo(0, 0)
    const onPage = selected
      ? Promise.all(
          selected.map(async (a) => {
            const all = await sentences(doc, a.page)
            return all.filter((s) =>
              s.boxes.some((b) =>
                a.boxes.some(
                  (m) =>
                    Math.min(b.x + b.w, m.x + m.w) - Math.max(b.x, m.x) > Math.min(b.w, m.w) * 0.15 &&
                    Math.min(b.y + b.h, m.y + m.h) - Math.max(b.y, m.y) > Math.min(b.h, m.h) * 0.45,
                ),
              ),
            )
          }),
        ).then((groups) => Array.from(new Map(groups.flat().map((s) => [s.key, s])).values()))
      : sentences(doc, page)
    onPage
      .then((items) => {
        if (active) show(items)
      })
      .catch((e) => tell(String(e)))
    return () => {
      active = false
    }
  }, [doc, page, selected])
  const records = useMemo(() => new Map(paper.translations.map((t) => [t.key, t])), [paper.translations])
  const lookup = (s: Sentence) =>
    records.get(s.key)?.source.text === s.text ? records.get(s.key) : undefined
  const content = rows.filter((s) => s.kind !== 'formula')
  const missing = content.filter((a) => !lookup(a))
  async function run(items: Sentence[], end = page) {
    if (busy || !model) return
    const controller = new AbortController()
    current.current = controller
    const attempted = new Set<string>()
    start(true)
    try {
      for (let n = page; n <= end; n++) {
        controller.signal.throwIfAborted()
        if (n !== page)
          items = (await sentences(doc, n)).filter(
            (s) => s.kind !== 'formula' && !lookup(s) && !attempted.has(s.key),
          )
        for (let i = 0; i < items.length; i += 16) {
          controller.signal.throwIfAborted()
          const group = items.slice(i, i + 16)
          const input = group.map((s) => ({ id: s.key, text: s.text }))
          tell(
            '第 ' +
              group[0]!.page +
              ' 页 · 正在翻译 ' +
              (i + 1) +
              '–' +
              (i + group.length) +
              ' / ' +
              items.length +
              ' 句',
          )
          const response = await request('translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...model, sentences: input }),
            signal: controller.signal,
          })
          const entries: Line[] = await response.json()
          controller.signal.throwIfAborted()
          const result = new Map(entries.map((s) => [s.id, s.text]))
          const values: Translation[] = group.flatMap((a) => {
            attempted.add(a.key)
            const text = result.get(a.key)
            if (!text) return []
            return [
              { key: a.key, source: sourceOf(a), model: model.label, text, personal: lookup(a)?.personal },
            ]
          })
          if (values.length) await edit({ kind: 'translations', values })
          flag((old) => {
            const next = new Set(old)
            for (const a of group) {
              if (result.has(a.key)) next.delete(a.key)
              else next.add(a.key)
            }
            return next
          })
        }
      }
      tell('')
    } catch (e) {
      tell(controller.signal.aborted ? '已停止，已译句子已保存' : String(e))
    } finally {
      start(false)
    }
  }
  return (
    <aside className="er-aside er-parallel">
      <div className="er-row">
        <select
          aria-label="翻译模型"
          disabled={busy}
          value={index}
          onChange={(e) => choose(Number(e.target.value))}
        >
          {models.map((m, i) => (
            <option key={i} value={i}>
              {m.label}
            </option>
          ))}
        </select>
        {busy ? (
          <button onClick={() => current.current?.abort()}>停止</button>
        ) : (
          <button
            disabled={!model || !content.length}
            className="er-primary"
            onClick={() => void run(missing.length ? missing : content)}
          >
            {missing.length ? '翻译' : '重译'}
            {selected ? '选段' : '本页'}
          </button>
        )}
      </div>
      {!selected && (
        <div className="er-range">
          第 {page} 页至{' '}
          <input
            key={page}
            aria-label="翻译结束页"
            type="number"
            min={page}
            max={paper.pages}
            disabled={busy}
            defaultValue={until}
            onChange={(e) =>
              range(Math.min(paper.pages, Math.max(page, Math.floor(Number(e.target.value)) || page)))
            }
            onBlur={(e) => {
              e.target.value = String(until)
            }}
          />{' '}
          页
          {until > page && (
            <button disabled={!model || busy} onClick={() => void run(missing, until)}>
              翻译范围内未译句子
            </button>
          )}
        </div>
      )}
      {status && (
        <div className="er-hint" role="status">
          {status}
        </div>
      )}
      <div className="er-pairs" ref={list}>
        {!rows.length && <div className="er-hint">当前页缺少可选文字时，可用框选提问。</div>}
        {rows.map((a, i) => {
          if (a.kind === 'formula')
            return (
              <button key={a.key} className="er-formula" onClick={() => locate(a)}>
                原页公式 {a.text.match(/\(\d+\)$/)?.[0]} ↗
              </button>
            )
          const t = lookup(a)
          return (
            <article key={a.page + '-' + i} className="er-pair">
              {issues.has(a.key) && <small>编号或数字未对齐，可单句重译</small>}
              {t && <p>{t.personal || t.text}</p>}
              <div className="er-en">{a.text}</div>
              {pending && t && pending.key === t.key && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void edit({
                      kind: 'translations',
                      values: [{ ...t, personal: pending.value.trim() || undefined }],
                    })
                    change(undefined)
                  }}
                >
                  <textarea
                    value={pending.value}
                    autoFocus
                    onChange={(e) => change({ ...pending, value: e.target.value })}
                  />
                  <button type="button" onClick={() => change(undefined)}>
                    取消
                  </button>
                  <button>保存改译</button>
                </form>
              )}
              <div className="er-row">
                <button onClick={() => locate(a)}>第 {a.page} 页 ↗</button>
                <button onClick={() => ask([sourceOf(a)])}>提问</button>
                <button disabled={busy || !model} onClick={() => void run([a])}>
                  {t ? '重译' : '翻译'}
                </button>
                {t && (
                  <button disabled={busy} onClick={() => change({ key: t.key, value: t.personal ?? t.text })}>
                    改译
                  </button>
                )}
                {t?.personal && (
                  <button
                    onClick={() => edit({ kind: 'translations', values: [{ ...t, personal: undefined }] })}
                  >
                    恢复机译
                  </button>
                )}
              </div>
              {t && (
                <small>
                  {t.personal ? '个人改译 · ' : ''}
                  {t.model}
                </small>
              )}
            </article>
          )
        })}
      </div>
    </aside>
  )
}
