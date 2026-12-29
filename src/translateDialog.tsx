import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Translation } from './document.ts'
import type { Sentence } from './sentences.ts'
import { request } from './pdf.ts'
import {
  matchPrevious,
  type Reusable,
  batchSize,
  collectPages,
  planTranslation,
  type Job,
  type Model,
} from './translatePlan.ts'

const preferenceKey = 'dsh-essay-reader.translation.v1'
const scopes = { selection: '选句', page: '本页', range: '页码范围', all: '全文' }
type Scope = keyof typeof scopes
type Preferences = { model: string; effort: string; scope: Scope }

function preferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null')
    if (
      typeof saved?.model === 'string' &&
      typeof saved.effort === 'string' &&
      Object.hasOwn(scopes, saved.scope)
    )
      return saved
  } catch {
    // A webview can disallow persisted preferences.
  }
  return { model: '', effort: '', scope: 'page' }
}

type Props = {
  version: string
  ctx: Context
  doc: PDFDocumentProxy
  page: number
  records: Map<string, Translation>
  selection: Sentence[]
  selectFirst: boolean
  retry: boolean
  loading: boolean
  error: string
  range?: [number, number]
  rememberRange: (pages: [number, number]) => void
  close: () => void
  run: (job: Job) => void
}

export function TranslateDialog({
  version,
  ctx,
  doc,
  page,
  records,
  selection,
  selectFirst,
  retry,
  loading,
  error,
  range,
  rememberRange,
  close,
  run,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [saved] = useState(preferences)
  const [choice, choose] = useState(saved.model)
  const [effort, setEffort] = useState(saved.effort)
  const [scope, setScope] = useState<Scope>(
    selectFirst ? 'selection' : saved.scope === 'selection' ? 'page' : saved.scope,
  )
  const [from, setFrom] = useState(String(range?.[0] ?? page))
  const [to, setTo] = useState(String(range?.[1] ?? page))
  const [skip, setSkip] = useState(!retry)
  const [protect, setProtect] = useState(!retry)
  const store = ctx.modelDirectories.catalogState
  const catalog = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const models = useMemo(
    () =>
      ctx.modelDirectories.pickerGroups(catalog.value?.groups ?? []).flatMap((g) =>
        g.models.map((m) => ({
          id: JSON.stringify([g.id, m.id]),
          provider: g.id,
          model: m.id,
          label: g.name + ' · ' + m.name,
          reasoning: m.reasoning,
        })),
      ),
    [ctx, catalog.value],
  )
  const selected = models.find((m) => m.id === choice)
  const auxiliary = choice === 'auxiliary'
  const route = auxiliary ? catalog.value?.default : selected
  const levels = selected?.reasoning?.efforts ?? []
  const unavailable = !!effort && !levels.some((level) => level.id === effort)
  const defaultLevel = levels.find((level) => level.id === selected?.reasoning?.defaultEffort)

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    void ctx.modelDirectories.readCatalog()
  }, [ctx])

  const first = scope === 'range' ? Number(from) : scope === 'all' ? 1 : page
  const last = scope === 'range' ? Number(to) : scope === 'all' ? doc.numPages : page
  const valid =
    Number.isInteger(first) && Number.isInteger(last) && first >= 1 && first <= last && last <= doc.numPages
  const key = scope === 'selection' ? '' : valid ? first + '-' + last : ''
  const [preview, show] = useState<{ key: string; rows?: Sentence[]; error?: string }>()
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    collectPages(doc, first, last, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) show({ key, rows })
      })
      .catch((e) => {
        if (!controller.signal.aborted) show({ key, error: String(e) })
      })
    return () => controller.abort()
  }, [key, doc, first, last])

  const current = preview?.key === key ? preview : undefined
  const rows = scope === 'selection' ? (loading ? undefined : selection) : current?.rows
  const problem =
    scope === 'selection'
      ? error
      : !valid
        ? '请填写 1 至 ' + doc.numPages + ' 之间的连续页码。'
        : current?.error
  const plan = useMemo(
    () => planTranslation(rows ?? [], records, skip, protect),
    [rows, records, skip, protect],
  )
  const [pool, setPool] = useState<Reusable[]>()
  const [reuse, enableReuse] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    void request('previous?id=' + version, { signal: controller.signal })
      .then((r) => r.json())
      .then((result) => setPool(result))
      .catch(() => {
        if (!controller.signal.aborted) setPool([])
      })
    return () => controller.abort()
  }, [version])
  const matches = useMemo(() => matchPrevious(plan.items, pool ?? [], records), [plan.items, pool, records])
  const take = skip && reuse ? matches : []
  const local = new Set(take.map((t) => t.key))
  const items = plan.items.filter((s) => !local.has(s.key))
  const count = items.length
  const ready =
    catalog.status === 'ready' &&
    !!models.length &&
    route &&
    !unavailable &&
    !problem &&
    !!pool &&
    (count > 0 || take.length > 0)

  function begin() {
    if (!ready || !route) return
    try {
      localStorage.setItem(preferenceKey, JSON.stringify({ scope, model: choice, effort }))
    } catch {
      // Storage restrictions should not block a translation.
    }
    if (scope === 'range') rememberRange([first, last])
    function label(result: Model) {
      const model = models.find((m) => m.provider === result.provider && m.model === result.model)
      const level = model?.reasoning?.efforts.find((e) => e.id === result.reasoningEffort)
      const name = model?.label ?? result.provider + ' · ' + result.model
      return result.reasoningEffort ? name + ' · ' + (level?.name ?? result.reasoningEffort) : name
    }
    run({
      items,
      reuse: take,
      route: { provider: route.provider, model: route.model, reasoningEffort: effort || undefined },
      auxiliary,
      label,
    })
  }

  return (
    <dialog
      className="er-translate-dialog"
      ref={dialog}
      aria-label="翻译"
      onCancel={close}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header>
        <strong>翻译</strong>
        <span>简体中文</span>
        <button aria-label="关闭翻译" onClick={close}>
          ×
        </button>
      </header>
      <div className="er-scope" role="group" aria-label="翻译范围">
        {(Object.keys(scopes) as Scope[]).map((mode) => (
          <button
            key={mode}
            aria-pressed={scope === mode}
            onClick={() => {
              setScope(mode)
              if (retry && mode !== 'selection') {
                setSkip(true)
                setProtect(true)
              }
            }}
            disabled={mode === 'selection' && !selection.length && !loading}
          >
            {scopes[mode]}
          </button>
        ))}
      </div>
      {scope === 'range' && (
        <div className="er-range">
          第{' '}
          <input
            type="number"
            min={1}
            max={doc.numPages}
            aria-label="翻译起始页"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          至{' '}
          <input
            type="number"
            min={1}
            max={doc.numPages}
            aria-label="翻译结束页"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />{' '}
          页，共 {doc.numPages} 页
        </div>
      )}
      <label className="er-translate-field">
        翻译模型
        <select
          aria-label="翻译模型"
          value={choice}
          onChange={(e) => {
            choose(e.target.value)
            setEffort('')
          }}
        >
          <option value="" disabled>
            选择 DSH 模型
          </option>
          <option value="auxiliary">跟随 DSH · 论文逐句翻译</option>
          {choice && !route && !auxiliary && (
            <option value={choice} disabled>
              上次的模型不可用
            </option>
          )}
          {models.map((m) => (
            <option value={m.id} key={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      {auxiliary && <small>使用 DSH 辅助任务「论文逐句翻译」的模型与推理设置。</small>}
      {selected && (!!levels.length || unavailable) && (
        <label className="er-translate-field">
          推理等级
          <select aria-label="推理等级" value={effort} onChange={(e) => setEffort(e.target.value)}>
            <option value="">{defaultLevel ? '默认 · ' + defaultLevel.name : '模型默认'}</option>
            {unavailable && (
              <option disabled value={effort}>
                上次的推理等级不可用
              </option>
            )}
            {levels.map((level) => (
              <option key={level.id} value={level.id} title={level.description}>
                {level.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {catalog.status === 'error' || (catalog.status === 'ready' && !models.length) ? (
        <div role="alert">
          {catalog.error || '请在 DSH 中配置可用模型。'}
          <button onClick={() => void ctx.modelDirectories.refreshCatalog()}>重新读取模型</button>
        </div>
      ) : catalog.status !== 'ready' ? (
        <small>正在读取 DSH 模型…</small>
      ) : null}
      <div className="er-translate-checks">
        {skip && matches.length > 0 && (
          <label>
            <input type="checkbox" checked={reuse} onChange={(e) => enableReuse(e.target.checked)} />
            复用其他版本的相同原句（{matches.length} 句）
          </label>
        )}
        <label>
          <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} />
          跳过已译句
        </label>
        <label>
          <input
            type="checkbox"
            checked={protect || skip}
            disabled={skip}
            onChange={(e) => setProtect(e.target.checked)}
          />
          跳过个人改译
        </label>
      </div>
      {!skip && <small>重译将更新机译，保留个人改译。</small>}
      <div className="er-translate-summary" role="status">
        {problem ||
          (!rows ? (
            '正在统计句子…'
          ) : !rows.length ? (
            '此范围未提取到可译文字。'
          ) : (
            <>
              {scope === 'page' && '第 ' + page + ' 页 · '}
              {scope === 'all' && '共 ' + doc.numPages + ' 页 · '}
              {scope === 'selection' && '选中 ' + rows.length + ' 句 · '}
              <strong>待译 {count} 句</strong>
              {count > 0 && ' · ' + Math.ceil(count / batchSize) + ' 批'}
              {!!plan.translated && ' · 跳过已译 ' + plan.translated + ' 句'}
              {!!plan.personal && ' · 保留改译 ' + plan.personal + ' 句'}
            </>
          ))}
      </div>
      <footer>
        <button onClick={close}>取消</button>
        <button className="er-primary" disabled={!ready} onClick={begin}>
          {count === 0 && take.length > 0 ? '仅复用译文' : '开始翻译'}
        </button>
      </footer>
    </dialog>
  )
}
