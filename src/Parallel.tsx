import { Fragment, useContext } from 'react'
import { AnnotationContext } from './MaterialActions.tsx'
import { MaterialButton } from './MaterialButton.tsx'
import { imageAnchor, useIllustrations, ImageView, Illustration } from './Illustrations.tsx'
import type { Visual } from './exportImages.ts'
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { paperModel } from './dsh/session.ts'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Anchor, Change, Paper, Translation, Mark } from './document.ts'
import { sourceOf, type Sentence } from './sentences.ts'
import type { Reading } from './reading.ts'
import type { Line } from './alignment.ts'
import { ModelSelect, TranslateDialog, useTranslationModel, previous } from './translateDialog.tsx'
import { matchPrevious, planTranslation, batchSize, type Job, type Model } from './translatePlan.ts'
import { request } from './pdf.ts'

// Superscripts are presentation only. Keep the original string for saved
// translations, selection anchors and sentence alignment.
function original(row: Sentence) {
  const { text, raised } = row
  if (row.kind === 'caption') {
    const label = text.match(/^(?:(?:fig(?:ure)?\.?|table)\s+[A-Z0-9]+[.:]|[图表]\s*\d+[.：]?)/i)?.[0]
    if (label)
      return (
        <>
          <strong>{label}</strong>
          {text.slice(label.length)}
        </>
      )
  }
  if (!raised?.length) return text
  if (row.role === 'affiliation' && raised[0]![0] === 0)
    return raised.map(([from, to], index) => (
      <span className="er-institute" key={from}>
        <sup>{text.slice(from, to)}</sup>
        {text.slice(to, raised[index + 1]?.[0])}
      </span>
    ))
  let offset = 0
  const parts = raised.map(([from, to]) => {
    const before = text.slice(offset, from)
    offset = to + (text[to] === ',' ? 1 : 0)
    return (
      <Fragment key={from}>
        {before.match(/^\s*/)?.[0]}
        <span className="er-byline">
          {before.trimStart()}
          <sup>{text.slice(from, to)}</sup>
          {text.slice(to, offset)}
        </span>
      </Fragment>
    )
  })
  return (
    <>
      {parts}
      {text.slice(offset)}
    </>
  )
}

type TranslationBatch = Model & { sentences: Line[] }
type Dialog = { selection?: Sentence[]; retry?: boolean }
type Status = { text: string; remaining?: Sentence[]; error?: boolean }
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
  const picker = useTranslationModel(ctx)
  const sheet = useIllustrations(doc, page, paper.clips, !selected)
  const actions = useContext(AnnotationContext)!
  const [viewer, view] = useState<{ page: number; item?: Visual; local?: boolean }>()
  const visuals = sheet?.visuals ?? []
  function picture(item: Visual) {
    return (
      <Illustration
        key={item.key}
        image={item}
        active={item.kind === 'formula' && focus?.row.key === item.key}
        open={(local) => {
          locate(imageAnchor(item))
          view({ page: item.page, item, local })
        }}
      />
    )
  }
  const [bilingual, toggle] = useState(false)
  const [dialog, configure] = useState<Dialog>()
  const [range, rememberRange] = useState<[number, number]>()
  const [issues, flag] = useState(new Set<string>())
  const [status, tell] = useState<Status>()
  const [busy, start] = useState(false)
  const [pending, change] = useState<{ key: string; value: string }>()
  const [saving, setSaving] = useState(false)
  const current = useRef<AbortController>(undefined)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => () => current.current?.abort(), [ctx, doc])

  useEffect(() => {
    if (!focus) list.current?.scrollTo(0, 0)
    if (!current.current) tell((s) => (s?.error || s?.remaining?.length ? s : undefined))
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
  }, [focus, rows, bilingual, pending?.key, paper.translations, sheet])
  const records = useMemo(() => new Map(paper.translations.map((t) => [t.key, t])), [paper.translations])
  const lookup = (s: Sentence) =>
    records.get(s.key)?.source.text === s.text ? records.get(s.key) : undefined
  const content = rows.filter((s) => s.kind !== 'formula')
  const latest = useRef(records)
  useLayoutEffect(() => {
    latest.current = records
  }, [records])

  async function quick() {
    if (current.current || reading.loading || editing || saving) return
    const target = picker.target
    if (!target) {
      configure({})
      return
    }
    const { items } = planTranslation(content, records, true, true)
    if (!items.length) {
      tell({ text: content.length ? '已全部翻译，可在翻译选项中重译。' : '此处未提取到可译文字。' })
      return
    }
    const controller = new AbortController()
    current.current = controller
    start(true)
    tell({ text: '正在核对已有译文…' })
    try {
      const pool = await previous(paper.id, controller.signal)
      controller.signal.throwIfAborted()
      const reuse = matchPrevious(items, pool, records)
      const local = new Set(reuse.map((r) => r.key))
      current.current = undefined
      await run({ ...target, items: items.filter((r) => !local.has(r.key)), reuse })
    } catch (e) {
      tell({
        text: controller.signal.aborted ? '已停止' : '核对已有译文失败 · ' + String(e),
        error: !controller.signal.aborted,
      })
      current.current = undefined
      start(false)
    }
  }

  async function run({ items, reuse, route, auxiliary, label }: Job) {
    if (current.current || (!items.length && !reuse.length)) return
    const controller = new AbortController()
    const { signal } = controller
    current.current = controller
    const saved = new Set<string>()
    const pages = [...items.map((row) => row.page), ...reuse.map((t) => t.source.page)]
    const firstPage = Math.min(...pages)
    const lastPage = Math.max(...pages)
    const scope = '第 ' + (firstPage === lastPage ? firstPage : firstPage + '–' + lastPage) + ' 页 · '
    configure(undefined)
    start(true)
    tell({ text: '正在准备翻译…' })
    try {
      if (reuse.length) {
        await edit({ kind: 'translations', values: reuse })
        if (!items.length) {
          tell({ text: scope + '已复用 ' + reuse.length + ' 句译文' })
          return
        }
      }
      signal.throwIfAborted()
      const model = auxiliary ? ((await paperModel(ctx, paper.sessions[0], signal)) ?? route) : route
      for (let i = 0; i < items.length; i += batchSize) {
        signal.throwIfAborted()
        const group = items.slice(i, i + batchSize)
        const first = group[0]!.page
        const last = group.at(-1)!.page
        const pages = first === last ? first : first + '–' + last
        tell({
          text:
            '第 ' +
            pages +
            ' 页 · 正在翻译 ' +
            (i + 1) +
            '–' +
            (i + group.length) +
            ' / ' +
            items.length +
            ' 句',
        })
        const response = await request('translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: model.provider,
            model: model.model,
            reasoningEffort: route.reasoningEffort,
            auxiliary,
            sentences: group.map((s) => ({ id: s.key, text: s.text })),
          }),
          signal,
        })
        const batch: TranslationBatch = await response.json()
        signal.throwIfAborted()
        const result = new Map(batch.sentences.map((s) => [s.id, s.text]))
        const values: Translation[] = group.flatMap((row) => {
          const text = result.get(row.key)
          const old = latest.current.get(row.key)
          if (!text || (old?.personal && old.source.text !== row.text)) return []
          return [{ key: row.key, source: sourceOf(row), model: label(batch), text, personal: old?.personal }]
        })
        if (values.length) await edit({ kind: 'translations', values })
        for (const value of values) saved.add(value.key)
        flag((old) => {
          const next = new Set(old)
          for (const row of group) {
            if (saved.has(row.key)) next.delete(row.key)
            else next.add(row.key)
          }
          return next
        })
        if (!values.length) break
      }
      const remaining = items.filter((row) => !saved.has(row.key))
      const text =
        (reuse.length ? '已复用 ' + reuse.length + ' 句 · ' : '') +
        '已保存 ' +
        saved.size +
        ' 句' +
        (remaining.length ? ' · ' + remaining.length + ' 句待核对或未译' : '')
      tell({ text: scope + text, remaining })
    } catch (e) {
      const reason = signal.aborted ? '已停止' : e instanceof Error ? e.message : String(e)
      tell({
        text: scope + reason + ' · 已保存 ' + saved.size + ' / ' + items.length + ' 句',
        remaining: items.filter((row) => !saved.has(row.key)),
        error: !signal.aborted,
      })
    } finally {
      current.current = undefined
      start(false)
    }
  }

  const marked = useMemo(
    () => new Map(rows.map((row) => [row.key, reading.markFor(row, paper.marks)])),
    [paper.marks, rows, reading.visible],
  )
  const active = rows.find((s) => s.key === lock?.row.key)
  const mark = active && marked.get(active.key)
  const equation = active && visuals.find((v) => v.kind === 'formula' && v.key === active.key)
  const selection = active && (equation ? imageAnchor(equation) : reading.anchor(active))
  const value = active && lookup(active)
  const editing = !!pending && pending.key === value?.key
  const done = content.filter((row) => lookup(row)).length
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
    const formula = visuals.find((v) => v.kind === 'formula' && v.key === row.key)
    if (formula) return picture(formula)
    const translation = lookup(row)
    const here = focus?.row.key === row.key
    const label =
      row.kind === 'formula'
        ? '公式 ' + (row.text.match(/\(\d+\)$/)?.[0] ?? '')
        : translation?.personal || translation?.text || original(row)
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
          {bilingual && translation && <span className="er-origin">{original(row)}</span>}
        </span>
        {!translation || row.kind === 'formula' ? ' ' : null}
      </span>
    )
  }
  return (
    <aside className="er-aside er-parallel" aria-label="双语对照">
      {viewer && (
        <ImageView
          doc={doc}
          page={viewer.page}
          local={viewer.local}
          item={viewer.item}
          changed={!!paper.clips?.some((c) => c.page === viewer.page && c.key === viewer.item?.key)}
          close={() => view(undefined)}
          edit={edit}
          locate={locate}
        />
      )}
      {dialog && (
        <TranslateDialog
          picker={picker}
          version={paper.id}
          ctx={ctx}
          doc={doc}
          page={page}
          records={records}
          selection={dialog.selection ?? (selected ? content : active && number ? [active] : [])}
          selectFirst={!!dialog.selection || !!selected}
          retry={!!dialog.retry}
          loading={!dialog.selection && reading.loading}
          error={dialog.selection ? '' : reading.error}
          range={range}
          rememberRange={rememberRange}
          close={() => configure(undefined)}
          run={(job) => void run(job)}
        />
      )}
      <div className="er-translate-tools">
        <div className="er-translate-split">
          {busy ? (
            <button className="er-primary" onClick={() => current.current?.abort()}>
              停止翻译
            </button>
          ) : (
            <button
              className="er-primary"
              disabled={editing || saving || reading.loading || !!reading.error}
              onClick={() => void quick()}
            >
              {selected ? '翻译选句' : '翻译本页'}
            </button>
          )}
          <button
            className="er-primary"
            aria-label="翻译范围与选项"
            title="页码范围、全文与翻译选项"
            aria-haspopup="dialog"
            disabled={busy || editing || saving}
            onClick={() => configure({})}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </button>
        </div>
        <ModelSelect picker={picker} compact disabled={busy} />
      </div>
      <div className="er-reading-bar">
        {selected ? <button onClick={whole}>‹ 回到整页</button> : <span>第 {page} 页</span>}
        <span>
          {done} / {content.length} 句
        </span>
        <button className="er-toggle" aria-pressed={bilingual} onClick={() => toggle((b) => !b)}>
          逐句附原文
        </button>
      </div>
      {reading.error && (
        <div className="er-hint" role="alert">
          {reading.error}
        </div>
      )}
      {status && (
        <div className="er-translate-status" role={status.error ? 'alert' : 'status'}>
          <span>{status.text}</span>
          {!!status.remaining?.length && (
            <button
              disabled={busy || editing || saving}
              onClick={() => configure({ selection: status.remaining, retry: true })}
            >
              继续翻译
            </button>
          )}
          {!busy && (
            <button aria-label="关闭翻译提示" onClick={() => tell(undefined)}>
              ×
            </button>
          )}
        </div>
      )}
      {!!failed.length && (
        <div className="er-review">
          {failed.length} 句的编号、数字或公式需要核对{' '}
          <button
            disabled={busy || editing || saving}
            onClick={() => configure({ selection: failed, retry: true })}
          >
            重译这些句子
          </button>
        </div>
      )}
      <div className="er-pairs" ref={list} data-bilingual={bilingual}>
        {sheet?.error && <div role="alert">{sheet.error}</div>}
        {!rows.length && !visuals.length && (
          <div className="er-hint">
            {reading.loading ? '正在定位原句…' : '此处未提取到文字，可用框选提问。'}
          </div>
        )}
        {groups.map((group) => {
          const first = group[0]!
          const style =
            first.role ??
            (/^(?:abstract|摘要|references|参考文献)$/i.test(first.text.trim()) ? 'heading' : first.kind)
          const illustration = visuals.find((v) => v.kind === 'visual' && v.key === first.key)
          return (
            <Fragment key={first.group}>
              {illustration && !illustration.after && picture(illustration)}
              {first.kind === 'formula' ? (
                <div className="er-block-formula">{group.map(draw)}</div>
              ) : (
                <p className={'er-paragraph er-block-' + style}>{group.map(draw)}</p>
              )}
              {illustration?.after && picture(illustration)}
            </Fragment>
          )
        })}
        {visuals.filter((v) => v.key === 'visual' || v.key.startsWith('manual-')).map(picture)}
      </div>
      <footer className="er-reading-foot">
        {active && selection ? (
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
                <button
                  disabled={busy || editing || saving}
                  onClick={() => configure({ selection: [active], retry: !!value })}
                >
                  {value ? '重译' : '翻译此句'}
                </button>
              )}
              {value && (
                <button
                  disabled={busy || editing || saving}
                  onClick={() => change({ key: value.key, value: value.personal ?? value.text })}
                >
                  改译
                </button>
              )}
              {actions.appending ? (
                <button className="er-append" onClick={() => actions.annotate([selection], false)}>
                  加入当前批注
                </button>
              ) : mark ? (
                <button title={mark.note || '调整颜色、备注或待问'} onClick={() => openMark(mark)}>
                  批注
                </button>
              ) : (
                <button onClick={() => void markSentence(selection).catch(() => {})}>划线</button>
              )}
              <button onClick={() => ask([selection])}>提问</button>
              <MaterialButton items={[selection]} />
              <button title="原文定位" onClick={() => locate(selection)}>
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
                  if (saving || busy) return
                  setSaving(true)
                  try {
                    const text = pending.value.trim()
                    await edit({
                      kind: 'translations',
                      values: [{ ...value, personal: text === value.text ? undefined : text || undefined }],
                    })
                    change(undefined)
                  } catch (e) {
                    tell({
                      text: '改译保存失败 · ' + (e instanceof Error ? e.message : String(e)),
                      error: true,
                    })
                  } finally {
                    setSaving(false)
                  }
                }}
              >
                <textarea
                  aria-label="编辑本句译文"
                  disabled={saving || busy}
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
                  <button disabled={saving || busy || !pending.value.trim()} className="er-primary">
                    保存改译
                  </button>
                </div>
              </form>
            )}
          </>
        ) : (
          <div className="er-figure-hint">
            <span>悬停对照原句，点击固定</span>
            {!selected && <button onClick={() => view({ page })}>手动裁图</button>}
          </div>
        )}
      </footer>
    </aside>
  )
}
