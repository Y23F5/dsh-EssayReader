import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { OPS, type PDFDocumentProxy } from 'pdfjs-dist'
import type { Paper } from './document.ts'
import type { Sentence } from './sentences.ts'
import { pickDirectory } from './libraryApi.ts'
import { request } from './pdf.ts'
import { inspectPages, exportPages } from './exportImages.ts'
import { defaults, formats, plan, type Options, type Sheet } from './exportMarkdown.ts'

type Props = { paper: Paper; doc: PDFDocumentProxy }
const choices = [
  ['visuals', '原图表与图注'],
  ['formulas', '独立公式'],
  ['references', '参考文献'],
  ['marks', '我的批注'],
] as const

export function Export({ paper, doc }: Props) {
  const [open, show] = useState(false)
  useEffect(() => show(false), [doc])
  return (
    <>
      <button type="button" aria-haspopup="dialog" onClick={() => show(true)}>
        导出
      </button>
      {open && <ExportDialog key={paper.id} paper={paper} doc={doc} close={() => show(false)} />}
    </>
  )
}

function ExportDialog({ paper, doc, close }: Props & { close: () => void }) {
  const title = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const operation = useRef<AbortController | undefined>(undefined)
  const [sheets, setSheets] = useState<Sheet<Sentence>[]>()
  const [options, update] = useState<Options>(defaults)
  const [target, select] = useState('library')
  const [folder, setFolder] = useState('')
  const [error, report] = useState('')
  const [progress, tell] = useState('')
  const [busy, start] = useState<'render' | 'save'>()
  const [saved, finish] = useState<{ path: string; images: number }>()
  const coverage = useMemo(() => sheets && plan(paper, sheets, options), [paper, sheets, options])

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    const controller = new AbortController()
    const { signal } = controller
    void inspectPages(doc, signal, (n) => tell('正在核对译文 · ' + n + ' / ' + doc.numPages + ' 页'))
      .then((pages) => {
        if (!signal.aborted) setSheets(pages)
      })
      .catch((e) => {
        if (!signal.aborted) report(String(e))
      })
      .finally(() => {
        if (!signal.aborted) tell('')
      })
    return () => {
      controller.abort()
      operation.current?.abort()
      el.close()
    }
  }, [doc])

  async function generate() {
    if (!coverage || !sheets || operation.current) return
    const controller = new AbortController()
    operation.current = controller
    const { signal } = controller
    report('')
    start('render')
    try {
      const pages = await exportPages(doc, paper, sheets, options, OPS, signal, (n) =>
        tell('正在整理原文与图片 · ' + n + ' / ' + doc.numPages + ' 页'),
      )
      signal.throwIfAborted()
      start('save')
      tell('正在保存 Markdown 与资源…')
      const response = await request('export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: paper.id,
          options,
          destination: target,
          done: coverage.done,
          pages,
          directory: target === 'custom' ? folder.trim() : undefined,
        }),
      })
      finish(await response.json())
    } catch (e) {
      if (!signal.aborted) report(e instanceof Error ? e.message : String(e))
    } finally {
      operation.current = undefined
      start(undefined)
      tell('')
    }
  }
  async function chooseFolder() {
    try {
      const selected = await pickDirectory()
      if (selected) setFolder(selected)
    } catch (e) {
      report(String(e))
    }
  }
  function dismiss() {
    if (busy === 'save') return
    operation.current?.abort()
    close()
  }
  return (
    <dialog
      ref={dialog}
      className="er-export"
      aria-labelledby={title}
      onCancel={(e) => {
        e.preventDefault()
        dismiss()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <h2 id={title}>{saved ? 'Markdown 已保存' : '导出 Markdown'}</h2>
      <p className="er-export-title" title={paper.title}>
        {paper.title}
      </p>
      {saved ? (
        <>
          <div className="er-export-path" role="status">
            {saved.path}
          </div>
          <p>
            {formats[options.format]} · {saved.images} 张图片
          </p>
          <footer>
            <button className="er-primary" onClick={close}>
              完成
            </button>
          </footer>
        </>
      ) : (
        <>
          <fieldset disabled={!!busy}>
            <legend>正文格式</legend>
            <div className="er-export-formats">
              {(Object.keys(formats) as Array<Options['format']>).map((format) => (
                <button
                  key={format}
                  aria-pressed={format === options.format}
                  onClick={() => update({ ...options, format })}
                >
                  {formats[format]}
                </button>
              ))}
            </div>
            <div className="er-export-options">
              {choices.map(([key, label]) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={options[key]}
                    onChange={(e) => update({ ...options, [key]: e.currentTarget.checked })}
                  />
                  {label}
                  {key === 'marks' ? '（' + paper.marks.length + '）' : ''}
                </label>
              ))}
            </div>
            {options.visuals && <p>复杂图表保留 PDF 原页，图片可能包含邻近正文。</p>}
          </fieldset>
          <div className="er-export-coverage" aria-live="polite">
            {coverage && (
              <>
                <b>
                  译文覆盖　{coverage.done} / {coverage.total} 句
                </b>
                <progress max={coverage.total || 1} value={coverage.done} aria-label="已翻译的句子" />
                <p>
                  只统计所选正文和图注，优先采用个人改译。
                  {coverage.total > coverage.done && coverage.total - coverage.done + ' 句缺译，将标注页码。'}
                </p>
                {!!coverage.unreadable && <p>{coverage.unreadable} 页未提取到文字，保留原页链接。</p>}
              </>
            )}
            {progress && <span>{progress}</span>}
          </div>
          <fieldset disabled={!!busy}>
            <label>
              保存位置
              <select
                aria-label="保存位置"
                value={target}
                onChange={(e) => {
                  select(e.target.value)
                  report('')
                }}
              >
                <option value="library">资料库 / Exports</option>
                <option value="pdf">PDF 所在目录</option>
                <option value="custom">自定义目录</option>
              </select>
            </label>
            {target === 'custom' && (
              <div className="er-export-folder">
                <input
                  type="text"
                  aria-label="自定义导出目录"
                  placeholder="输入已有文件夹的完整路径"
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                />
                <button onClick={() => void chooseFolder()}>浏览…</button>
              </div>
            )}
            <p>遇到同名文件自动加序号。请将配套图片目录与 Markdown 一起保留。</p>
          </fieldset>
          {error && (
            <p className="er-export-error" role="alert">
              {error}
            </p>
          )}
          <footer>
            <button disabled={busy === 'save'} onClick={dismiss}>
              {busy === 'render' ? '停止并关闭' : '取消'}
            </button>
            <button
              className="er-primary"
              disabled={!!busy || !coverage || (target === 'custom' && !folder.trim())}
              onClick={() => void generate()}
            >
              生成 Markdown
            </button>
          </footer>
        </>
      )}
    </dialog>
  )
}
