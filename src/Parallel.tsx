import { useLayoutEffect, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { paperModel } from './dsh/session.ts'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Anchor, Change, Paper, Translation, Mark } from './document.ts'
import { sentences, sourceOf, type Sentence } from './sentences.ts'
import type { Reading } from './reading.ts'
import type { Line } from './alignment.ts'
import { request } from './pdf.ts'

type TranslationBatch = { provider: string; model: string; sentences: Line[] }
type Props = {
  ctx: Context
  paper: Paper
  page: number
  doc: PDFDocumentProxy
  locate: (a: Anchor) => void
  ask: (a: Anchor[]) => void
  edit: (change: Change) => Promise<void>
  markSentence: (a: Anchor) => Promise<void>
  openMark: (m: Mark) => void
  reading: Reading
  whole: () => void
  selected?: Anchor[]
}
export function Parallel({
  ctx,
  paper,
  page,
  doc,
  locate,
  ask,
  edit,
  selected,
  reading,
  whole,
  markSentence,
  openMark,
}: Props) {
  const { rows, focus, lock } = reading
  const [bilingual, toggle] = useState(false)
  const [scope, expand] = useState(false)
  const [issues, flag] = useState(new Set<string>())
  const [choice, choose] = useState('')
  const store = ctx.modelDirectories.catalogState
  const catalog = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const models = useMemo(
    () =>
      ctx.modelDirectories
        .pickerGroups(catalog.value?.groups ?? [])
        .flatMap((g) =>
          g.models.map((m) => ({
            id: JSON.stringify([g.id, m.id]),
            provider: g.id,
            model: m.id,
            label: g.name + ' · ' + m.name,
          })),
        ),
    [ctx, catalog.value],
  )
  const selectedModel = models.find((m) => m.id === choice)
  const model = choice ? selectedModel : catalog.value?.default
  const [status, tell] = useState('')
  const [busy, start] = useState(false)
  const [until, range] = useState(page)
  const [pending, change] = useState<{ key: string; value: string }>()
  const current = useRef<AbortController>(undefined)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    void ctx.modelDirectories.readCatalog()
    return () => current.current?.abort()
  }, [ctx])
  useEffect(() => {
    range(page)
    if (!focus) list.current?.scrollTo(0, 0)
  }, [doc, page, selected])
  useLayoutEffect(() => {
    if (!focus || (focus.from === 'translation' && !lock)) return
    const root = list.current!
    const target = root.querySelector<HTMLElement>('[data-sentence="' + focus.row.key + '"]')
    if (!target) return
    const box = target.getBoundingClientRect(),
      frame = root.getBoundingClientRect()
    if (box.top < frame.top + 12 || box.bottom > frame.bottom - 12)
      root.scrollTop += box.top - frame.top - frame.height * 0.3
  }, [focus, rows, bilingual, pending?.key, paper.translations])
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
      const { provider, model: id } = choice
        ? model
        : ((await paperModel(ctx, paper.sessions[0], controller.signal)) ?? model)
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
            body: JSON.stringify({ provider, model: id, auxiliary: !choice, sentences: input }),
            signal: controller.signal,
          })
          const batch: TranslationBatch = await response.json()
          const label =
            models.find((m) => m.provider === batch.provider && m.model === batch.model)?.label ??
            batch.provider + ' · ' + batch.model
          controller.signal.throwIfAborted()
          const result = new Map(batch.sentences.map((s) => [s.id, s.text]))
          const values: Translation[] = group.flatMap((a) => {
            attempted.add(a.key)
            const text = result.get(a.key)
            if (!text) return []
            return [{ key: a.key, source: sourceOf(a), model: label, text, personal: lookup(a)?.personal }]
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

  const marked = useMemo(
    () => new Map(rows.map((row) => [row.key, reading.markFor(row, paper.marks)])),
    [paper.marks, rows, reading.visible],
  )
  const active = rows.find((s) => s.key === lock?.row.key)
  const mark = active && marked.get(active.key)
  const value = active && lookup(active)
  const done = content.length - missing.length
  const groups: Sentence[][] = []
  for (const row of rows) {
    const group = groups.at(-1)
    if (group && group[0]!.group === row.group) group.push(row)
    else groups.push([row])
  }
  const number = active ? content.indexOf(active) + 1 : 0
  const failed = content.filter((s) => issues.has(s.key))
  function move(delta: number) {
    if (!active) return
    const row = rows[rows.indexOf(active) + delta]
    if (row) {
      change(undefined)
      reading.click(row, 'step')
    }
  }
  function draw(row: Sentence) {
    const translation = lookup(row)
    const here = focus?.row.key === row.key
    const label =
      row.kind === 'formula'
        ? '公式 ' + (row.text.match(/\(\d+\)$/)?.[0] ?? '')
        : translation?.personal || translation?.text || row.text
    return (
      <span className="er-unit" key={row.key}>
        <span
          role="button"
          tabIndex={0}
          data-sentence={row.key}
          data-color={marked.get(row.key)?.color}
          data-kind={row.kind}
          data-active={here}
          aria-pressed={lock?.row.key === row.key}
          data-original={!translation}
          className="er-sentence"
          title={translation?.model}
          onPointerMove={(e) => {
            if (!e.buttons) reading.point(row, 'translation')
          }}
          onPointerLeave={() => reading.point(undefined, 'translation')}
          onClick={() => {
            if (!window.getSelection()?.isCollapsed) return
            if (lock?.row.key !== row.key) change(undefined)
            reading.click(row, 'translation')
          }}
          onFocus={(e) => {
            if (e.target.matches(':focus-visible')) reading.point(row, 'translation')
          }}
          onBlur={() => reading.point(undefined, 'translation')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              reading.click(row, 'translation')
            }
          }}
        >
          {row.other && <small className="er-continuation">跨页</small>}
          {translation?.personal && (
            <span className="er-edited" aria-label="个人改译">
              ✎{' '}
            </span>
          )}
          {label}
          {issues.has(row.key) && <small className="er-review"> 核对</small>}
          {bilingual && translation && <span className="er-origin">{row.text}</span>}
        </span>
        {!translation || row.kind === 'formula' ? ' ' : null}
      </span>
    )
  }
  return (
    <aside className="er-aside er-parallel" aria-label="双语对照">
      <div className="er-row er-translator">
        <select aria-label="翻译模型" disabled={busy} value={choice} onChange={(e) => choose(e.target.value)}>
          <option value="">跟随 DSH · 论文逐句翻译</option>
          {choice && !selectedModel && (
            <option value={choice} disabled>
              所选模型不可用
            </option>
          )}
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
        {busy ? (
          <button onClick={() => current.current?.abort()}>停止</button>
        ) : (
          <button
            disabled={!model || !content.length || reading.loading}
            className="er-primary"
            onClick={() => void run(missing.length ? missing : content)}
          >
            {done === 0 ? '翻译' : missing.length ? '继续翻译' : '重译'}
            {selected ? '选句' : '本页'}
          </button>
        )}
        {!selected && (
          <button
            title="翻译页码范围"
            aria-label="翻译页码范围"
            aria-expanded={scope}
            onClick={() => expand((v) => !v)}
          >
            ⌄
          </button>
        )}
      </div>
      {scope && !selected && (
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
          <button
            disabled={!model || busy || until <= page}
            onClick={() => {
              expand(false)
              void run(missing, until)
            }}
          >
            翻译未译句子
          </button>
        </div>
      )}
      <div className="er-reading-bar">
        {selected ? <button onClick={whole}>‹ 回到整页</button> : <span>第 {page} 页</span>}
        <span>
          {done} / {content.length} 句
        </span>
        <button className="er-toggle" aria-pressed={bilingual} onClick={() => toggle((b) => !b)}>
          逐句附原文
        </button>
      </div>
      {catalog.status === 'error' && (
        <div className="er-hint">
          {catalog.error}{' '}
          <button onClick={() => void ctx.modelDirectories.refreshCatalog()}>重新读取模型</button>
        </div>
      )}
      {catalog.status === 'ready' && !models.length && <div className="er-hint">请在 DSH 中配置可用模型</div>}
      {!!(status || reading.error) && (
        <div className="er-hint" role="status">
          {status || reading.error}
        </div>
      )}
      {!!failed.length && (
        <div className="er-review">
          {failed.length} 句的编号或数字需要核对{' '}
          <button disabled={busy || !model} onClick={() => void run(failed)}>
            重译这些句子
          </button>
        </div>
      )}
      <div className="er-pairs" ref={list} data-bilingual={bilingual}>
        {!rows.length && (
          <div className="er-hint">
            {reading.loading ? '正在定位原句…' : '此处未提取到文字，可用框选提问。'}
          </div>
        )}
        {groups.map((group) => (
          <p className={'er-paragraph er-block-' + group[0]!.kind} key={group[0]!.group}>
            {group.map(draw)}
          </p>
        ))}
      </div>
      <footer className="er-reading-foot">
        {active ? (
          <>
            <div className="er-row">
              <button aria-label="上一句" disabled={active === rows[0]} onClick={() => move(-1)}>
                ‹
              </button>
              <span>{number ? number + ' / ' + content.length : '公式'}</span>
              <button aria-label="下一句" disabled={active === rows.at(-1)} onClick={() => move(1)}>
                ›
              </button>
              {active.kind !== 'formula' && (
                <button disabled={busy || !model} onClick={() => void run([active])}>
                  {value ? '重译' : '翻译'}
                </button>
              )}
              {value && (
                <button
                  disabled={busy}
                  onClick={() => change({ key: value.key, value: value.personal ?? value.text })}
                >
                  改译
                </button>
              )}
              {mark ? (
                <button title={mark.note || '调整颜色、备注或待问'} onClick={() => openMark(mark)}>
                  批注
                </button>
              ) : (
                <button onClick={() => void markSentence(reading.anchor(active))}>划线</button>
              )}
              <button onClick={() => ask([reading.anchor(active)])}>提问</button>
              <button title="原文定位" onClick={() => locate(reading.anchor(active))}>
                定位
              </button>
              <button
                aria-label="取消固定"
                onClick={() => {
                  change(undefined)
                  reading.clear()
                }}
              >
                ×
              </button>
            </div>
            {value && pending?.key === value.key && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault()
                  await edit({
                    kind: 'translations',
                    values: [
                      {
                        ...value,
                        personal:
                          pending.value.trim() === value.text ? undefined : pending.value.trim() || undefined,
                      },
                    ],
                  })
                  change(undefined)
                }}
              >
                <textarea
                  aria-label="编辑本句译文"
                  value={pending.value}
                  autoFocus
                  onChange={(e) => change({ ...pending, value: e.target.value })}
                />
                <div className="er-row">
                  {value.personal && (
                    <button type="button" onClick={() => change({ ...pending, value: value.text })}>
                      恢复机译
                    </button>
                  )}
                  <button type="button" onClick={() => change(undefined)}>
                    取消
                  </button>
                  <button className="er-primary">保存改译</button>
                </div>
              </form>
            )}
          </>
        ) : (
          <span>悬停对照原句，点击固定</span>
        )}
      </footer>
    </aside>
  )
}
