import { useEffect, useMemo, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Anchor, Change, Paper, Translation } from './document.ts'
import { paragraphs } from './paragraphs.ts'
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
  selected?: Anchor
}
export function Parallel({ ctx, paper, page, doc, locate, ask, edit, selected }: Props) {
  const [rows, show] = useState<Anchor[]>([])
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
    if (selected) show([selected])
    else
      paragraphs(doc, page)
        .then((items) => {
          if (active) show(items)
        })
        .catch((e) => tell(String(e)))
    return () => {
      active = false
    }
  }, [doc, page, selected])
  const byPage = useMemo(() => {
    const index = new Map<number, Translation[]>()
    for (const t of paper.translations) {
      const entries = index.get(t.source.page) ?? []
      entries.push(t)
      index.set(t.source.page, entries)
    }
    return index
  }, [paper.translations])
  function lookup(a: Anchor) {
    const start = a.boxes[0]!
    return byPage.get(a.page)?.find((t) => {
      const b = t.source.boxes[0]!
      return (
        b && t.source.text === a.text && Math.abs(b.x - start.x) < 0.004 && Math.abs(b.y - start.y) < 0.004
      )
    })
  }
  const saved = selected ? [] : (byPage.get(page) ?? []).filter((t) => !rows.some((a) => lookup(a) === t))
  const missing = rows.filter((a) => !lookup(a))
  async function run(items: Anchor[], end = page) {
    if (busy || !model) return
    const controller = new AbortController()
    current.current = controller
    start(true)
    try {
      for (let n = page; n <= end; n++) {
        controller.signal.throwIfAborted()
        if (n !== page) items = (await paragraphs(doc, n)).filter((a) => !lookup(a))
        for (let i = 0; i < items.length; i += 16) {
          const group = items.slice(i, i + 16)
          tell('第 ' + group[0]!.page + ' 页 · 翻译中 ' + i + ' / ' + items.length)
          const response = await request('translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...model, lines: group.map((a) => a.text) }),
            signal: controller.signal,
          })
          const text: string[] = await response.json()
          controller.signal.throwIfAborted()
          const values: Translation[] = group.map((a, k) => ({
            key: lookup(a)?.key ?? crypto.randomUUID(),
            source: a,
            model: model.label,
            text: text[k]!,
            personal: lookup(a)?.personal,
          }))
          await edit({ kind: 'translations', values })
        }
      }
      tell('')
    } catch (e) {
      tell(controller.signal.aborted ? '已停止，完成的段落已保留' : String(e))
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
            disabled={!model || !rows.length}
            className="er-primary"
            onClick={() => void run(missing.length ? missing : rows)}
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
              翻译范围内未译段落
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
        {!!saved.length && (
          <details className="er-fragments">
            <summary>本页选段译文 · {saved.length}</summary>
            {saved.map((t) => (
              <article key={t.key} className="er-pair">
                <p>{t.personal || t.text}</p>
                <div className="er-en">{t.source.text}</div>
                <div className="er-row">
                  <button onClick={() => locate(t.source)}>定位原文</button>
                  <button onClick={() => ask([t.source])}>提问</button>
                </div>
              </article>
            ))}
          </details>
        )}
        {rows.map((a, i) => {
          const t = lookup(a)
          return (
            <article key={a.page + '-' + i} className="er-pair">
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
                <button onClick={() => ask([a])}>提问</button>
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
