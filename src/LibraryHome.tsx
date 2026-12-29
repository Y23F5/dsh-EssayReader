import { PaperMenu, anchorMenu, type MenuTarget, type PaperAction } from './PaperMenu.tsx'
import { save } from './pdf.ts'
import { useLibraryRail } from './useLibraryRail.ts'
import { useState, useMemo, useRef, useEffect } from 'react'
import type { DragEvent, ReactNode } from 'react'
import { act, locateFile, confirmDelete, permanentDelete, pathFor, pickDirectory } from './libraryApi.ts'
import type { Action, Catalog, Work, Version, Receipt } from './libraryApi.ts'

type Shelf = Catalog['libraries'][number]
type Props = {
  exit: ReactNode
  hostExpanded: boolean
  reader?: (navigation: ReactNode) => ReactNode
  current?: string
  back: () => void
  opening: boolean
  catalog: Catalog
  setCatalog: (value: Catalog) => void
  openPaper: (version: string) => void
}
type Dialog =
  | { kind: 'info' | 'membership' | 'versions' | 'renamePaper' }
  | { kind: 'root' | 'new' | 'rename' | 'sources' | 'import' }
  | { kind: 'relink'; version: Version }
  | { kind: 'chooseVersion' }
  | { kind: 'split'; version: Version }
  | { kind: 'merge'; other: Work }
  | { kind: 'delete'; id: string; receipt: Receipt; step: 1 | 2 }

const icons = {
  pin: 'M9 3h6l-1 6 4 4v2H6v-2l4-4zM12 15v6',
  sidebar: 'M4 4h16q1 0 1 1v14q0 1-1 1H4q-1 0-1-1V5q0-1 1-1ZM9 4v16',
  shelf: 'M4 4v16M9 4v16M14 5l5 15M2 20h20',
  folder: 'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18',
  paper: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4',
  book: 'M12 6Q8 3 2 5v14q5-2 10 1 5-3 10-1V5q-6-2-10 1v14',
  add: 'M5 12h14M12 5v14',
  close: 'M6 6l12 12M6 18 18 6',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0ZM15 15l6 6',
  edit: 'M4 16 16 4l4 4L8 20H4zM13 7l4 4',
  next: 'M9 6l6 6-6 6',
  back: 'M20 12H4m7-7-7 7 7 7',
  refresh: 'M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5',
  unlink: 'M5 5l14 14m-6-13 2-2a4 4 0 0 1 6 6l-2 2M5 12l-2 2a4 4 0 0 0 6 6l2-2',
  remove: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
}
function Icon({ name, size = 16 }: { name: keyof typeof icons; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  )
}
export function ReturnToChat({ onClick }: { onClick: () => void }) {
  return (
    <button className="erl-exit" aria-label="返回 DSH 对话" title="返回 DSH 对话" onClick={onClick}>
      <Icon name="back" size={15} />
      对话
    </button>
  )
}
function activeVersion(w: Work) {
  return w.versions.find((v) => v.id === w.current) ?? w.versions[0]
}
function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : String(e)
}
function paths(text: string) {
  return [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((p) => p.trim().replace(/^"(.+)"$/, '$1'))
        .filter(Boolean),
    ),
  ]
}
function Modal({
  title,
  close,
  busy,
  children,
}: {
  title: string
  close: () => void
  busy: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="erl-modal"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header className="erl-line">
        <h2 className="erl-grow">{title}</h2>
        <button className="erl-icon" aria-label="关闭" disabled={busy} onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  )
}

function Directory({
  value,
  set,
  fail,
}: {
  value: string
  set: (v: string) => void
  fail: (m: string) => void
}) {
  return (
    <div className="erl-line">
      <input
        className="erl-grow"
        aria-label="目录路径"
        placeholder="输入目录的完整路径"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      <button
        type="button"
        className="erl-border"
        onClick={() =>
          void pickDirectory()
            .then((p) => {
              if (p) set(p)
            })
            .catch((e) => fail(errorMessage(e)))
        }
      >
        <Icon name="folder" />
        选择目录
      </button>
    </div>
  )
}
function RootForm({
  root,
  run,
  fail,
  offline = false,
}: {
  root: string
  run: (a: Action) => void
  fail: (m: string) => void
  offline?: boolean
}) {
  const [creating, create] = useState(!root && !offline)
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const dir = paths(path)[0]
  return (
    <form
      className="erl-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (dir)
          run(creating ? { kind: 'create', root: dir, name: name.trim() } : { kind: 'open', root: dir })
      }}
    >
      {root && (
        <p>
          当前数据目录
          <br />
          <span>{root}</span>
        </p>
      )}
      <div className="erl-switch">
        <button type="button" aria-pressed={creating} onClick={() => create(true)}>
          创建资料库
        </button>
        <button type="button" aria-pressed={!creating} onClick={() => create(false)}>
          打开已有资料库
        </button>
      </div>
      <div>
        数据目录
        <Directory value={path} set={setPath} fail={fail} />
      </div>
      {creating && (
        <label>
          首个文献库名称
          <input
            value={name}
            placeholder="例如，计算机图形学"
            onChange={(e) => setName(e.target.value)}
            required
          />
        </label>
      )}
      <p>
        {creating
          ? '所选目录统一保存各文献库的索引、翻译和批注。PDF 保留在原位置。'
          : '选择含有 .essay-reader 的数据目录。普通 PDF 文件夹可在建库后添加为来源。'}
      </p>
      <button className="er-primary" disabled={!dir || (creating && !name.trim())}>
        {creating ? '创建并进入' : '打开资料库'}
      </button>
    </form>
  )
}

function Sources({
  shelf,
  run,
  fail,
}: {
  shelf: Shelf
  run: (a: Action) => void
  fail: (m: string) => void
}) {
  const [path, set] = useState('')
  const dir = paths(path)[0]
  return (
    <div className="erl-form">
      <p>「{shelf.name}」会在添加和重新扫描时查找子目录中的 PDF。移除目录会停止扫描，保留已引用的论文。</p>
      {shelf.folders.map((folder) => (
        <div key={folder} className="erl-line erl-file">
          <Icon name="folder" />
          <span className="erl-grow">{folder}</span>
          <button onClick={() => run({ kind: 'folder', library: shelf.id, path: folder, include: false })}>
            移除目录
          </button>
        </div>
      ))}
      <Directory value={path} set={set} fail={fail} />
      <div className="erl-actions">
        <button
          className="erl-border"
          disabled={!shelf.folders.length}
          onClick={() => run({ kind: 'scan', library: shelf.id })}
        >
          <Icon name="refresh" />
          重新扫描
        </button>
        <button
          className="er-primary"
          disabled={!dir || shelf.folders.includes(dir)}
          onClick={() => {
            if (dir) run({ kind: 'folder', library: shelf.id, path: dir, include: true })
          }}
        >
          添加并扫描
        </button>
      </div>
    </div>
  )
}

function LinkFiles({
  shelf,
  version,
  run,
  fail,
}: {
  shelf: Shelf
  version?: Version
  run: (a: Action) => void
  fail: (m: string) => void
}) {
  const [value, set] = useState('')
  const list = paths(value)
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="erl-form">
      <p>
        {version
          ? '选择与此版本内容一致的 PDF。重新关联后仍可使用该版本的批注和翻译。'
          : '将 PDF 引用到「' + shelf.name + '」。也可以直接将文件拖到文献库。'}
      </p>
      <input
        type="file"
        ref={input}
        multiple={!version}
        accept=".pdf,application/pdf"
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (!files.length) return
          try {
            set(files.map((file) => pathFor(file)).join('\n'))
            fail('')
          } catch (err) {
            fail(errorMessage(err))
          }
        }}
      />
      <button className="erl-border" onClick={() => input.current?.click()}>
        <Icon name="paper" />
        选择 PDF 文件
      </button>
      <label>
        PDF 绝对路径
        <textarea
          rows={version ? 2 : 5}
          value={value}
          onChange={(e) => set(e.target.value)}
          placeholder={version ? '粘贴文件路径' : '粘贴文件路径，每行一份 PDF'}
        />
      </label>
      <button
        className="er-primary"
        disabled={!list.length || (!!version && list.length !== 1)}
        onClick={() =>
          run(
            version
              ? { kind: 'relink', version: version.id, path: list[0]! }
              : { kind: 'import', library: shelf.id, paths: list },
          )
        }
      >
        {version ? '重新关联' : '引用 PDF' + (list.length ? '（' + list.length + '）' : '')}
      </button>
    </div>
  )
}

function ChooseVersion({
  catalog,
  work,
  show,
}: {
  catalog: Catalog
  work: Work
  show: (dialog: Dialog) => void
}) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const options = catalog.works.filter(
    (w) =>
      w.id !== work.id &&
      (!term ||
        [w.title, w.author, ...w.versions.flatMap((v) => v.paths)].join(' ').toLowerCase().includes(term)),
  )
  return (
    <div className="erl-form">
      <p>选择要并入《{work.title}》的论文。</p>
      <input
        autoFocus
        type="search"
        aria-label="查找其他论文"
        placeholder="搜索全部文献库的标题、作者或文件路径"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="erl-versions">
        {options.map((other) => (
          <button className="erl-item" key={other.id} onClick={() => show({ kind: 'merge', other })}>
            <span className="erl-grow">
              <strong>{other.title}</strong>
              <small>
                {other.author} · {other.versions.length} 个版本
              </small>
              <small>{activeVersion(other)?.paths[0]}</small>
            </span>
            <Icon name="next" />
          </button>
        ))}
        {!options.length && <p>没有匹配的论文</p>}
      </div>
    </div>
  )
}

function WorkInfo({
  section,
  work,
  catalog,
  shelf,
  run,
  show,
  read,
  remove,
}: {
  work: Work
  catalog: Catalog
  shelf: Shelf
  run: (a: Action) => void
  show: (m: Dialog) => void
  read: Props['openPaper']
  remove: () => void
  section: 'info' | 'membership' | 'versions'
}) {
  const current = activeVersion(work)
  const candidates = catalog.works.filter((w) => work.candidates.includes(w.id))
  const membership = (library: string, include: boolean) =>
    run({ kind: 'membership', work: work.id, library, include })
  return (
    <article className="erl-work">
      <h1>{work.title}</h1>
      {work.author && <p>{work.author}</p>}
      {section === 'info' && current && (
        <div className="erl-actions">
          {current.available ? (
            <button className="er-primary" onClick={() => read(current.id)}>
              <Icon name="book" />
              进入阅读
            </button>
          ) : (
            <button className="er-primary" onClick={() => show({ kind: 'relink', version: current })}>
              <Icon name="unlink" />
              重新关联 PDF
            </button>
          )}
          <span>
            {current.available
              ? '第 ' + current.page + ' / ' + current.pages + ' 页'
              : '当前版本的 PDF 已失联'}
          </span>
        </div>
      )}
      {section !== 'versions' && (
        <section>
          {section === 'info' && <h2>所属文献库</h2>}
          <div className="erl-checks">
            {catalog.libraries.map((l) => (
              <label key={l.id}>
                <input
                  type="checkbox"
                  checked={work.libraries.includes(l.id)}
                  onChange={(e) => membership(l.id, e.target.checked)}
                />
                {l.name}
              </label>
            ))}
          </div>
          <p>各库共享同一篇论文。取消所有勾选后，可在「未归类」找到它。</p>
        </section>
      )}
      {section !== 'membership' && (
        <>
          <section>
            <div className="erl-line erl-version-head">
              {section === 'info' ? (
                <h2 className="erl-grow">版本与来源</h2>
              ) : (
                <span className="erl-grow">{work.versions.length} 个版本</span>
              )}
              {catalog.works.length > 1 && (
                <button className="erl-border" onClick={() => show({ kind: 'chooseVersion' })}>
                  合并其他论文为版本
                </button>
              )}
            </div>
            {work.versions.map((v) => (
              <div key={v.id} className="erl-version">
                <div className="erl-line erl-wrap">
                  <Icon name="paper" />
                  <strong>{v.label || v.id.slice(0, 10)}</strong>
                  {current?.id === v.id && <span className="erl-active">当前版本</span>}
                  {!v.available && <span className="erl-danger">来源失联</span>}
                  <div className="erl-grow" />
                  {v.id !== current?.id && (
                    <button className="erl-border" onClick={() => run({ kind: 'version', version: v.id })}>
                      设为当前版本
                    </button>
                  )}
                  <button className="erl-border" onClick={() => show({ kind: 'relink', version: v })}>
                    重新关联
                  </button>
                  {work.versions.length > 1 && (
                    <button onClick={() => show({ kind: 'split', version: v })}>拆为独立论文</button>
                  )}
                </div>
                <p>
                  第 {v.page} / {v.pages} 页　已译 {v.translated} 句　批注 {v.marks} 条　会话 {v.sessions} 个
                </p>
                {v.paths.map((path) => (
                  <div key={path} className="erl-file">
                    {path}
                  </div>
                ))}
              </div>
            ))}
          </section>
          {candidates.length > 0 && (
            <section>
              <h2>疑似同篇</h2>
              {candidates.map((other) => (
                <div key={other.id} className="erl-line erl-version">
                  <div className="erl-grow">
                    <strong>{other.title}</strong>
                    <p>{other.author}</p>
                    {other.versions.map((v) => (
                      <div key={v.id} className="erl-file">
                        {v.label}　{v.pages} 页　{v.paths[0]}
                      </div>
                    ))}
                  </div>
                  <button className="erl-border" onClick={() => show({ kind: 'merge', other })}>
                    合并版本
                  </button>
                </div>
              ))}
            </section>
          )}
        </>
      )}
      {section === 'info' && (
        <section className="erl-actions">
          {shelf.id && work.libraries.includes(shelf.id) && (
            <button className="erl-border" onClick={() => membership(shelf.id, false)}>
              从本库移出
            </button>
          )}
          <button className="erl-danger" onClick={remove}>
            <Icon name="remove" />
            永久删除论文数据
          </button>
        </section>
      )}
    </article>
  )
}

function DeleteInfo({
  receipt: r,
  step,
  confirm,
  close,
}: {
  receipt: Receipt
  step: 1 | 2
  confirm: () => void
  close: () => void
}) {
  return (
    <div className="erl-form">
      <strong>《{r.title}》</strong>
      {step === 1 ? (
        <div>
          <p>将从所有文献库删除这篇论文的共享数据。</p>
          <div className="erl-file">所属文献库　{r.libraries.join('、') || '未归类'}</div>
          <div className="erl-file">
            {r.versions} 个版本　{r.marks} 条批注　{r.translated} 句译文
          </div>
          <div className="erl-file">
            {r.sessions} 个会话关联　{r.pins} 条页边摘录
          </div>
        </div>
      ) : (
        <strong className="erl-danger">
          确认永久删除以上论文的所有版本、阅读进度、译文、个人改译、批注、笔记和关联？此操作无法撤销。
        </strong>
      )}
      <p>原始 PDF、已导出的 Markdown 和资源、DSH 会话都会保留。</p>
      <div className={step === 1 ? 'erl-actions' : 'erl-actions erl-final-delete'}>
        <button className="erl-border" onClick={close}>
          取消
        </button>
        <button className={step === 1 ? 'erl-danger' : 'erl-destructive'} onClick={confirm}>
          {step === 1 ? '确认范围，继续' : '确认永久删除'}
        </button>
      </div>
    </div>
  )
}

const byTitle = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const unfiled: Shelf = { id: '', name: '未归类', folders: [] }
const titles = {
  info: '论文详情',
  renamePaper: '重命名论文',
  membership: '所属文献库',
  versions: '版本与来源',
  root: '切换数据目录',
  new: '新建文献库',
  rename: '重命名文献库',
  sources: '管理来源目录',
  import: '引用 PDF',
  relink: '重新关联 PDF',
  merge: '合并为同一篇论文',
  chooseVersion: '从文献库选择版本',
  split: '拆为独立论文',
  delete: '永久删除论文数据',
}

export function LibraryHome({
  exit,
  hostExpanded,
  catalog,
  setCatalog,
  openPaper,
  reader,
  current,
  back,
  opening,
}: Props) {
  const [selected, select] = useState('')
  const [origin, setOrigin] = useState('')
  const [query, search] = useState('')
  const [nav, setNav] = useState(false)
  const [dialog, setDialog] = useState<Dialog>()
  const [menu, setMenu] = useState<MenuTarget>()
  const [error, fail] = useState('')
  const [progress, progressText] = useState('')
  const [notice, notify] = useState(catalog.root ? (catalog.message ?? '') : '')
  const reading = !!reader
  const [dragging, drag] = useState(false)
  const [dragId, setDragId] = useState('')
  const [dropId, setDropId] = useState('')
  const draggingWork = catalog.works.find((w) => w.id === dragId)
  function endDrag() {
    setDropId('')
    setDragId('')
  }
  function draggable(w: Work) {
    return {
      draggable: true,
      onDragStart(e: DragEvent) {
        e.dataTransfer.effectAllowed = 'copy'
        e.dataTransfer.setData('application/x-essay-work', w.id)
        setDragId(w.id)
      },
      onDragEnd: endDrag,
    }
  }
  function dropTarget(library: Shelf) {
    const allowed = !!library.id && draggingWork && !draggingWork.libraries.includes(library.id)
    return {
      'data-over': !!dropId && dropId === library.id,
      onDragOver(e: DragEvent) {
        if (!draggingWork) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
        setDropId(allowed ? library.id : '')
      },
      onDragLeave(e: DragEvent) {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDropId('')
      },
      onDrop(e: DragEvent) {
        if (!draggingWork) return
        e.preventDefault()
        e.stopPropagation()
        endDrag()
        if (allowed && e.dataTransfer.getData('application/x-essay-work') === draggingWork.id) {
          expand((prev) => new Set(prev).add(library.id))
          actOn({ kind: 'membership', library: library.id, work: draggingWork.id, include: true })
        }
      },
    }
  }
  const lock = useRef(false)
  useEffect(() => {
    if (!catalog.root && catalog.message) fail(catalog.message)
  }, [catalog.root, catalog.message])
  const rail = useLibraryRail(catalog, reading, !!dialog || !!menu || !!dragId, hostExpanded)
  const { lib, setLib, expanded, expand } = rail
  const shelf = catalog.libraries.find((l) => l.id === lib) ?? unfiled
  const work = catalog.works.find((w) => w.id === selected)
  const target = menu && catalog.works.find((w) => w.id === menu.work)
  useEffect(() => {
    if (!reading || !notice) return
    const timer = setTimeout(() => notify(''), 2300)
    return () => clearTimeout(timer)
  }, [notice, reading])
  const term = query.trim().toLowerCase()
  const sorted = useMemo(
    () => [...catalog.works].sort((a, b) => byTitle.compare(a.title, b.title) || a.id.localeCompare(b.id)),
    [catalog.works],
  )
  const groups = useMemo(() => {
    const map = new Map<string, Work[]>()
    for (const w of sorted) {
      if (term && !(w.title + ' ' + w.author).toLowerCase().includes(term)) continue
      for (const key of w.libraries.length ? w.libraries : ['']) {
        if (!map.has(key)) map.set(key, [])
        map.get(key)!.push(w)
      }
    }
    return map
  }, [sorted, term])
  const rows = useMemo(
    () => [...(groups.get(shelf.id) ?? [])].sort((a, b) => b.touched - a.touched),
    [groups, shelf.id],
  )
  const busy = !!progress || opening
  function show(m?: Dialog) {
    if (m) rail.close()
    fail('')
    if (m) notify('')
    setDialog(m)
  }
  function go(library: string, id = '') {
    setLib(library)
    select(id)
    setNav(false)
    expand((prev) => new Set(prev).add(library))
  }
  function read(id: string) {
    notify('')
    show()
    rail.close()
    setNav(false)
    openPaper(id)
  }
  function visit(library: string, w: Work) {
    go(library, w.id)
    setOrigin(library)
    if (activeVersion(w)?.available) read(w.current)
    else show({ kind: 'info' })
  }
  function closeMenu() {
    setMenu(undefined)
    if (rail.sidebar.current && !rail.sidebar.current.matches(':hover')) rail.close()
  }
  function choose(action: PaperAction) {
    if (!target || !menu) return
    closeMenu()
    if (action === 'copy' || action === 'reveal') {
      void run('正在定位 PDF…', async () => {
        const { path } = await locateFile(target.current, action === 'reveal')
        if (action === 'copy') {
          await navigator.clipboard.writeText(path)
          notify('已复制文件路径')
        }
      })
      return
    }
    if (action === 'remove') {
      actOn({ kind: 'membership', library: menu.library, work: target.id, include: false })
      return
    }
    select(target.id)
    setOrigin(menu.library)
    show({ kind: action })
  }
  function renamePaper(work: Work, title: string) {
    void run('正在保存标题…', async () => {
      await save(work.current, { kind: 'title', title })
      update(await act({ kind: 'status' }))
      show()
    })
  }
  async function run(label: string, task: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    progressText(label)
    fail('')
    notify('')
    try {
      await task()
    } catch (e) {
      fail(errorMessage(e))
    } finally {
      lock.current = false
      progressText('')
    }
  }
  function update(next: Catalog) {
    setCatalog(next)
    notify(next.message ?? '')
  }
  function actOn(a: Action) {
    const scan = a.kind === 'scan' || (a.kind === 'folder' && a.include)
    const label = scan ? '正在扫描来源目录…' : a.kind === 'import' ? '正在引用 PDF…' : '正在更新…'
    void run(label, async () => {
      const next = await act(a, (text) => progressText(text || label))
      update(next)
      if (a.kind === 'open' || a.kind === 'create') {
        search('')
        go(next.libraries[0]?.id ?? '')
      } else if (a.kind === 'new') {
        search('')
        go(next.libraries.find((n) => !catalog.libraries.some((l) => l.id === n.id))?.id ?? shelf.id)
      } else if (a.kind === 'import') {
        search('')
        go(a.library)
      } else if (a.kind === 'version') {
        if (
          work?.versions.some((v) => v.id === current) &&
          work.versions.find((v) => v.id === a.version)?.available
        )
          read(a.version)
        else show({ kind: 'info' })
        return
      } else if (a.kind === 'membership') {
        if (dialog?.kind === 'info' || dialog?.kind === 'membership') return
        if (a.include) notify('已添加到「' + catalog.libraries.find((l) => l.id === a.library)?.name + '」')
        else notify('已从「' + catalog.libraries.find((l) => l.id === a.library)?.name + '」移出')
      } else if (a.kind === 'folder' || a.kind === 'scan') {
        search('')
        select('')
        return
      }
      show()
    })
  }
  function deletion(id: string, previous?: Extract<Dialog, { kind: 'delete' }>) {
    void run(previous?.step === 2 ? '正在删除…' : '正在核对数据…', async () => {
      if (previous?.step === 2) {
        update(await permanentDelete(id, previous.receipt.token))
        select('')
        show()
      } else {
        const receipt = await confirmDelete(id, previous?.receipt.token)
        show({ kind: 'delete', id, receipt, step: previous ? 2 : 1 })
      }
    })
  }
  const status = (error || progress || notice) && (
    <div className="erl-status erl-line" role={error ? 'alert' : 'status'}>
      <span className={'erl-grow' + (error ? ' erl-danger' : '')}>{error || progress || notice}</span>
      {!busy && (
        <button
          aria-label="关闭提示"
          className="erl-icon"
          onClick={() => {
            fail('')
            notify('')
          }}
        >
          <Icon name="close" />
        </button>
      )}
    </div>
  )
  const heading = (
    <header className="er-bar">
      {exit}
      {!!catalog.root && (
        <button
          className="erl-mobile erl-icon"
          aria-label="浏览文献库"
          aria-expanded={nav}
          disabled={busy}
          onClick={() => setNav(!nav)}
        >
          <Icon name={nav ? 'close' : 'shelf'} />
        </button>
      )}
      <strong>论文阅读</strong>
      {catalog.root && (
        <button
          className="erl-dir"
          aria-label="切换目录"
          title={catalog.root}
          disabled={busy}
          onClick={() => show({ kind: 'root' })}
        >
          <Icon name="folder" />
          <span className="erl-cut">{catalog.root}</span>切换目录
        </button>
      )}
    </header>
  )
  if (!catalog.root)
    return (
      <div className="erl-home" onDragOver={(e) => e.preventDefault()} onDrop={(e) => e.preventDefault()}>
        {heading}
        <div className="erl-setup">
          <div>
            <Icon name="shelf" size={35} />
            <h1>{catalog.message ? '重新打开资料库' : '设置论文资料库'}</h1>
            {status}
            <fieldset disabled={busy}>
              <RootForm root="" run={actOn} fail={fail} offline={!!catalog.message} />
            </fieldset>
          </div>
        </div>
      </div>
    )

  const navigation = (
    <>
      {!rail.fixed && exit}
      <button
        ref={rail.button}
        className="erl-trigger"
        aria-label="文献库"
        title={rail.fixed ? '收起文献库' : '文献库'}
        {...rail.trigger}
      >
        <Icon name="sidebar" size={17} />
        {!rail.fixed && '文献库'}
      </button>
    </>
  )
  return (
    <div
      className="erl-workspace"
      ref={rail.container}
      data-reading={!!reader}
      onDragOver={(e) => {
        e.preventDefault()
        if (!busy && !dialog && shelf.id && e.dataTransfer.types.includes('Files')) drag(true)
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) drag(false)
      }}
      onDrop={(e) => {
        e.preventDefault()
        drag(false)
        if (dialog || busy || !e.dataTransfer.types.includes('Files')) return
        if (!shelf.id) {
          fail('选择文献库后再拖入 PDF')
          return
        }
        const files = Array.from(e.dataTransfer.files)
        if (!files.length || files.some((file) => !file.name.toLowerCase().endsWith('.pdf'))) {
          fail('请拖入 PDF 文件。添加文件夹请使用「来源目录」。')
          return
        }
        try {
          actOn({ kind: 'import', library: shelf.id, paths: files.map((file) => pathFor(file)) })
        } catch (err) {
          show({ kind: 'import' })
          fail(errorMessage(err))
        }
      }}
    >
      {!reader && <div className="erl-home erl-header">{heading}</div>}
      {!dialog && status && (
        <div className={'erl-home erl-notice' + (reader ? ' erl-toast' : '')}>{status}</div>
      )}
      <div className="erl-body" data-nav={nav}>
        <div
          ref={rail.sidebar}
          className="erl-home erl-rail"
          style={{ width: rail.actual }}
          data-visible={rail.visible}
          data-float={!!reader && !rail.fixed}
          inert={busy || !rail.visible}
          {...rail.hover}
        >
          <nav aria-label="文献库">
            <div className="erl-line erl-nav-head">
              {rail.fixed && exit}
              <h2 className="erl-grow">文献库</h2>
              {reader && rail.canPin && (
                <button
                  className="erl-icon"
                  title={rail.fixed ? '取消固定' : '固定文献库'}
                  aria-label={rail.fixed ? '取消固定文献库' : '固定文献库'}
                  aria-pressed={rail.fixed}
                  onClick={rail.pin}
                >
                  <Icon name="pin" />
                </button>
              )}
              <button
                className="erl-icon"
                title="新建文献库"
                aria-label="新建文献库"
                onClick={() => show({ kind: 'new' })}
              >
                <Icon name="add" size={18} />
              </button>
            </div>
            <label className="erl-search">
              <Icon name="search" />
              <input
                className="erl-grow"
                type="search"
                placeholder="搜索标题或作者"
                aria-label="搜索论文"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            <div className="erl-tree">
              {[...catalog.libraries, unfiled].map((l) => {
                const papers = groups.get(l.id) ?? []
                const active = shelf.id === l.id
                const open = term ? !!papers.length : expanded.has(l.id)
                return (
                  <div key={l.id} {...dropTarget(l)}>
                    <div className="erl-line erl-group" data-selected={active && !reader}>
                      <button
                        className="erl-icon"
                        disabled={!!term || !papers.length}
                        aria-label={(open ? '收起' : '展开') + l.name}
                        aria-expanded={open}
                        onClick={() => {
                          const next = new Set(expanded)
                          if (open) next.delete(l.id)
                          else next.add(l.id)
                          expand(next)
                        }}
                      >
                        <Icon name="next" size={14} />
                      </button>
                      <button
                        className="erl-grow"
                        title={l.name}
                        onClick={() => {
                          if (reader) {
                            const next = new Set(expanded)
                            if (open) next.delete(l.id)
                            else next.add(l.id)
                            expand(next)
                            setLib(l.id)
                          } else go(l.id)
                        }}
                      >
                        <Icon name={l.id ? 'shelf' : 'folder'} />
                        <span className="erl-cut erl-grow">{l.name}</span>
                        <small>{papers.length}</small>
                      </button>
                    </div>
                    {open && papers.length > 0 && (
                      <div className="erl-branch">
                        {papers.map((w) => (
                          <div
                            key={w.id}
                            className="erl-paper-line"
                            {...draggable(w)}
                            onContextMenu={(e) => setMenu(anchorMenu(e, l.id, w))}
                          >
                            <button
                              className="erl-grow"
                              title={w.title}
                              aria-current={w.versions.some((v) => v.id === current) ? 'page' : undefined}
                              onClick={() => visit(l.id, w)}
                            >
                              <Icon name={activeVersion(w)?.available ? 'paper' : 'unlink'} size={14} />
                              <span className="erl-cut">{w.title}</span>
                            </button>
                            <button
                              className="erl-icon erl-more"
                              aria-label={'更多操作 · ' + w.title}
                              aria-haspopup="menu"
                              onClick={(e) => setMenu(anchorMenu(e, l.id, w))}
                            >
                              ···
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            {reader && (
              <button
                className="erl-browse"
                onClick={() => {
                  rail.close()
                  back()
                }}
              >
                <Icon name="shelf" />
                浏览全部文献
              </button>
            )}
          </nav>
          <div className="erl-grip" {...rail.handle} />
        </div>

        {reader ? (
          <div className="erl-reader">{reader(navigation)}</div>
        ) : (
          <main className="erl-home" key={lib} inert={busy}>
            <div className="erl-content">
              <div className="erl-line erl-wrap erl-toolbar">
                <div className="erl-line erl-grow">
                  <h1>{shelf.name}</h1>
                  {shelf.id && (
                    <button
                      className="erl-icon"
                      title="重命名文献库"
                      aria-label="重命名文献库"
                      onClick={() => show({ kind: 'rename' })}
                    >
                      <Icon name="edit" />
                    </button>
                  )}
                </div>
                {shelf.id && (
                  <div className="erl-actions">
                    <button className="erl-border" onClick={() => show({ kind: 'sources' })}>
                      <Icon name="folder" />
                      来源目录
                    </button>
                    <button className="er-primary" onClick={() => show({ kind: 'import' })}>
                      <Icon name="add" />
                      引用 PDF
                    </button>
                  </div>
                )}
              </div>
              {!!rows.length && (
                <div className="erl-line erl-count">
                  <span className="erl-grow">
                    {term ? '库内匹配 ' : ''}
                    {rows.length} 篇论文
                  </span>
                  {shelf.folders.length > 0 && (
                    <button onClick={() => actOn({ kind: 'scan', library: shelf.id })}>
                      <Icon name="refresh" size={14} />
                      重新扫描
                    </button>
                  )}
                </div>
              )}
              {!rows.length && (
                <div className="erl-empty">
                  <Icon name={term ? 'search' : 'book'} size={38} />
                  {term ? (
                    <>
                      <h2>本库没有匹配的论文</h2>
                      <button className="erl-border" onClick={() => search('')}>
                        清除搜索
                      </button>
                    </>
                  ) : shelf.id ? (
                    <>
                      <h2>把 PDF 拖到这里</h2>
                      <p>文件保留在原位置，也可以从来源目录批量引用。</p>
                      {!!shelf.folders.length && (
                        <button
                          className="erl-border"
                          onClick={() => actOn({ kind: 'scan', library: shelf.id })}
                        >
                          <Icon name="refresh" />
                          重新扫描
                        </button>
                      )}
                    </>
                  ) : (
                    <p>移出所有文献库的论文会保留在这里。</p>
                  )}
                </div>
              )}
              {rows.map((w) => {
                const v = activeVersion(w)
                return (
                  <div
                    className="erl-paper-line"
                    {...draggable(w)}
                    key={w.id}
                    onContextMenu={(e) => setMenu(anchorMenu(e, shelf.id, w))}
                  >
                    <button className="erl-item erl-grow" onClick={() => visit(shelf.id, w)}>
                      <Icon name="paper" size={20} />
                      <span className="erl-grow">
                        <strong>{w.title}</strong>
                        <small className="erl-cut">
                          {[
                            w.author,
                            v && v.pages + ' 页',
                            w.versions.length > 1 && w.versions.length + ' 个版本',
                            w.candidates.length > 0 && '疑似同篇',
                          ]
                            .filter(Boolean)
                            .join('　')}
                        </small>
                      </span>
                      {v?.available ? (
                        <small>第 {v.page} 页</small>
                      ) : (
                        <small className="erl-danger">来源失联</small>
                      )}
                    </button>
                    <button
                      className="erl-icon erl-more"
                      aria-label={'更多操作 · ' + w.title}
                      aria-haspopup="menu"
                      onClick={(e) => setMenu(anchorMenu(e, shelf.id, w))}
                    >
                      ···
                    </button>
                  </div>
                )
              })}
            </div>
          </main>
        )}
      </div>
      <div className="erl-home erl-overlays">
        {menu && target && <PaperMenu target={menu} work={target} close={closeMenu} choose={choose} />}
        {dragging && <div className="erl-drop">引用到「{shelf.name}」</div>}
        {dialog && (
          <Modal
            key={dialog.kind === 'delete' ? dialog.step : dialog.kind}
            title={titles[dialog.kind] + (dialog.kind === 'delete' ? '（' + dialog.step + '/2）' : '')}
            close={() => show()}
            busy={busy}
          >
            <fieldset disabled={busy}>
              {dialog.kind === 'renamePaper' && work && (
                <form
                  className="erl-form"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const title = String(new FormData(e.currentTarget).get('title') ?? '').trim()
                    if (title) renamePaper(work, title)
                    else fail('请填写论文标题')
                  }}
                >
                  <label>
                    论文标题
                    <input
                      name="title"
                      autoFocus
                      required
                      maxLength={512}
                      defaultValue={work.title}
                      onFocus={(e) => e.target.select()}
                    />
                  </label>
                  <p>修改所有所属文献库中的标题，原 PDF 文件名保留。</p>
                  <div className="erl-actions">
                    <button type="button" onClick={() => show()}>
                      取消
                    </button>
                    <button className="er-primary">保存</button>
                  </div>
                </form>
              )}
              {(dialog.kind === 'info' || dialog.kind === 'membership' || dialog.kind === 'versions') &&
                work && (
                  <WorkInfo
                    section={dialog.kind}
                    work={work}
                    catalog={catalog}
                    shelf={catalog.libraries.find((l) => l.id === origin) ?? unfiled}
                    run={actOn}
                    show={show}
                    read={read}
                    remove={() => deletion(work.id)}
                  />
                )}
              {dialog.kind === 'root' && <RootForm root={catalog.root} run={actOn} fail={fail} />}
              {(dialog.kind === 'new' || dialog.kind === 'rename') && (
                <form
                  className="erl-form"
                  onSubmit={(e) => {
                    e.preventDefault()
                    const name = String(new FormData(e.currentTarget).get('name') ?? '').trim()
                    if (!name) {
                      fail('请输入文献库名称')
                      return
                    }
                    actOn(
                      dialog.kind === 'new'
                        ? { kind: 'new', name }
                        : { kind: 'rename', name, library: shelf.id },
                    )
                  }}
                >
                  <label>
                    文献库名称
                    <input
                      name="name"
                      required
                      autoFocus
                      defaultValue={dialog.kind === 'new' ? '' : shelf.name}
                    />
                  </label>
                  <button className="er-primary">{dialog.kind === 'new' ? '新建' : '保存'}</button>
                </form>
              )}
              {dialog.kind === 'sources' && <Sources shelf={shelf} run={actOn} fail={fail} />}
              {(dialog.kind === 'import' || dialog.kind === 'relink') && (
                <LinkFiles
                  shelf={shelf}
                  version={dialog.kind === 'relink' ? dialog.version : undefined}
                  run={actOn}
                  fail={fail}
                />
              )}
              {dialog.kind === 'chooseVersion' && work && (
                <ChooseVersion catalog={catalog} work={work} show={show} />
              )}
              {dialog.kind === 'split' && work && (
                <div className="erl-form">
                  <strong>
                    将《{work.title}》的 {dialog.version.label} 拆为独立论文？
                  </strong>
                  <div className="erl-file">{dialog.version.paths[0]}</div>
                  <p>这份 PDF 的笔记、译文、阅读位置与会话关联都会随版本保留，所属文献库保持一致。</p>
                  <div className="erl-actions">
                    <button className="erl-border" onClick={() => show()}>
                      取消
                    </button>
                    <button
                      className="er-primary"
                      onClick={() => actOn({ kind: 'split', version: dialog.version.id })}
                    >
                      确认拆分
                    </button>
                  </div>
                </div>
              )}
              {dialog.kind === 'merge' && work && (
                <div className="erl-form">
                  <strong>
                    将《{dialog.other.title}》的 {dialog.other.versions.length} 个版本并入《{work.title}》？
                  </strong>
                  <div>
                    {dialog.other.author}
                    {dialog.other.versions.map((v) => (
                      <div key={v.id} className="erl-file">
                        {v.label} · {v.paths[0]}
                      </div>
                    ))}
                  </div>
                  <p>合并后使用当前论文的标题，所属文献库将共享合并后的版本。各版本保留自己的笔记和译文。</p>
                  <div className="erl-actions">
                    <button className="erl-border" onClick={() => show()}>
                      取消
                    </button>
                    <button
                      className="er-primary"
                      onClick={() => actOn({ kind: 'merge', work: dialog.other.id, into: work.id })}
                    >
                      确认合并
                    </button>
                  </div>
                </div>
              )}
              {dialog.kind === 'delete' && (
                <DeleteInfo {...dialog} close={() => show()} confirm={() => deletion(dialog.id, dialog)} />
              )}
            </fieldset>
            {status}
          </Modal>
        )}
      </div>
    </div>
  )
}
