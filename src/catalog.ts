import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { randomUUID, createHash } from 'node:crypto'
import { existsSync, lstatSync, statSync, readFileSync, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, basename, dirname } from 'node:path'
import {
  directory,
  localFolder,
  atomic,
  sourceFile,
  fingerprint,
  walk,
  writeRecords,
  saveMarkImages,
  removeRecords,
  recordState,
} from './catalogFiles.ts'
import { markParts, update, type Paper, type Change } from './document.ts'
import type { Catalog, Work, Receipt, Action, Metadata, Listing } from './libraryTypes.ts'

const signature = 0x45535231
const schema =
  'PRAGMA application_id=' +
  signature +
  '; PRAGMA user_version=1;' +
  'CREATE TABLE libraries(id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE);' +
  'CREATE TABLE directories(lib TEXT REFERENCES libraries, path TEXT, PRIMARY KEY(lib,path));' +
  'CREATE TABLE works(id TEXT PRIMARY KEY,title TEXT,author TEXT, active TEXT,touched INTEGER);' +
  'CREATE TABLE members(lib TEXT REFERENCES libraries,work TEXT REFERENCES works ON DELETE CASCADE,PRIMARY KEY(lib,work));' +
  'CREATE TABLE versions(id TEXT PRIMARY KEY,work TEXT REFERENCES works ON DELETE CASCADE,meta TEXT,body TEXT);' +
  'CREATE INDEX by_work ON versions(work);' +
  'CREATE TABLE paths(path TEXT PRIMARY KEY,version TEXT REFERENCES versions ON DELETE CASCADE,stamp TEXT);' +
  'CREATE INDEX by_version ON paths(version);' +
  'CREATE TABLE removed(lib TEXT REFERENCES libraries,version TEXT,PRIMARY KEY(lib,version));' +
  'CREATE TABLE pending(id TEXT PRIMARY KEY,mode TEXT);'
type Row = Record<string, any>
type SourceFile = Awaited<ReturnType<typeof sourceFile>>
type ImportJob = { id: string; lib: string; files: SourceFile[] }
type Permit = { work: string; state: string; phase: 1 | 2; expires: number }
const normal = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
const arxiv = (s?: string) => s?.replace(/v\d+$/i, '')
function same(a: Metadata, b: Metadata) {
  const ax = arxiv(a.arxiv),
    bx = arxiv(b.arxiv)
  if (ax && bx && ax !== bx) return false
  if (a.doi && b.doi && a.doi !== b.doi) return false
  return !!((ax && ax === bx) || (a.doi && a.doi === b.doi))
}
function canRead(path: string, stamp: string) {
  try {
    const s = statSync(path)
    return s.isFile() && [s.size, s.mtimeMs, s.ctimeMs].join(':') === stamp
  } catch {
    return false
  }
}
const expired = '数据已变化，请重新核对删除范围'
export class LibraryStore {
  readonly root: string
  private db: DatabaseSync
  private permits = new Map<string, Permit>()
  private jobs = new Map<string, ImportJob>()
  constructor(folder: string, name?: string) {
    this.root = directory(folder, name !== undefined)
    if (name === undefined && !existsSync(join(this.root, '.essay-reader')))
      throw Error('请选择包含 .essay-reader 的资料库目录。普通 PDF 文件夹可添加为来源目录。')
    const dir = localFolder(this.root, '.essay-reader', name !== undefined)
    const path = join(dir, 'library.sqlite')
    if (name !== undefined && existsSync(path)) throw Error('这里已有资料库，请使用「打开已有资料库」')
    if (!name && !existsSync(path)) throw Error('所选目录缺少文献库索引')
    if (existsSync(path) && !lstatSync(path).isFile()) throw Error('索引文件类型无效')
    const db = (this.db = new DatabaseSync(path, {
      enableForeignKeyConstraints: true,
      allowExtension: false,
    }))
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500; PRAGMA secure_delete=ON;')
      if (name !== undefined) {
        this.transaction(() => {
          db.exec(schema)
          this.add(name)
        })
      }
      if (
        this.one('PRAGMA application_id')?.application_id !== signature ||
        this.one('PRAGMA user_version')?.user_version !== 1 ||
        !this.one('SELECT id FROM libraries LIMIT 1')
      )
        throw Error('请选择同一格式的文献库目录')
      this.flush()
    } catch (e) {
      db.close()
      throw e
    }
  }
  close() {
    this.db.close()
  }
  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params)
  }
  private one(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...params)
  }
  private run(sql: string, ...params: SQLInputValue[]) {
    this.db.prepare(sql).run(...params)
  }
  private transaction<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  private add(name: string, id = randomUUID() as string) {
    if (this.one('SELECT id FROM libraries WHERE name=? AND id<>?', name, id)) throw Error('已有同名文献库')
    this.run('INSERT INTO libraries VALUES(?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name', id, name)
  }
  private dirty(id: string, mode: 'all' | 'note' | 'translation' | 'delete') {
    this.run(
      "INSERT INTO pending VALUES(?,?) ON CONFLICT(id) DO UPDATE SET mode=CASE WHEN excluded.mode='delete' OR mode=excluded.mode THEN excluded.mode ELSE 'all' END",
      id,
      mode,
    )
  }
  private flush() {
    for (const row of this.all('SELECT * FROM pending')) {
      if (!/^[a-f0-9]{64}$/.test(row.id)) throw Error('数据库包含无效的文件标识')
      if (row.mode === 'delete') removeRecords(this.root, row.id)
      else writeRecords(this.root, this.paper(row.id), row.mode)
      this.run('DELETE FROM pending WHERE id=?', row.id)
    }
  }
  private work(id: string) {
    const row = this.one('SELECT * FROM works WHERE id=?', id)
    if (!row) throw Error('请重新选择论文')
    return row
  }
  private version(id: string) {
    const row = this.one('SELECT * FROM versions WHERE id=?', id)
    if (!row) throw Error('请重新选择论文版本')
    return row
  }
  paper(id: string): Paper {
    const row = this.version(id)
    return { ...JSON.parse(row.body), id, title: this.work(row.work).title }
  }
  previousTranslations(id: string) {
    const work = this.version(id).work
    const candidates = new Map<string, { model: string; text: string } | null>()
    for (const row of this.all(
      "SELECT json_extract(body,'$.translations') AS translations FROM versions WHERE work=? AND id<>?",
      work,
      id,
    )) {
      for (const entry of JSON.parse(row.translations) as Paper['translations']) {
        const source = entry.source.text
        if (!entry.text.trim() || !source.trim()) continue
        const previous = candidates.get(source)
        if (previous === null) continue
        if (entry.personal || (previous && previous.text !== entry.text)) candidates.set(source, null)
        else candidates.set(source, { model: entry.model, text: entry.text })
      }
    }
    return [...candidates].flatMap(([source, t]) => (t ? [{ source, ...t }] : []))
  }
  links() {
    return this.all(
      "SELECT v.id,w.title,json_extract(v.body,'$.sessions') AS sessions FROM versions v JOIN works w ON w.id=v.work",
    ).map((row) => ({ id: row.id, title: row.title, sessions: JSON.parse(row.sessions) }))
  }
  catalog(message?: string): Catalog {
    const libraries = this.all('SELECT * FROM libraries ORDER BY rowid').map((l) => ({
      id: l.id,
      name: l.name,
      folders: this.all('SELECT path FROM directories WHERE lib=?', l.id).map((r) => r.path as string),
    }))
    const works = new Map<string, Work>()
    const docs = new Map<string, Metadata[]>()
    for (const w of this.all('SELECT * FROM works ORDER BY touched DESC')) {
      works.set(w.id, {
        id: w.id,
        title: w.title,
        author: w.author,
        current: w.active,
        touched: w.touched,
        libraries: [],
        candidates: [],
        versions: [],
      })
    }
    for (const m of this.all('SELECT * FROM members')) works.get(m.work)?.libraries.push(m.lib)
    const pathMap = new Map<string, Row[]>()
    for (const p of this.all('SELECT * FROM paths')) {
      if (!pathMap.has(p.version)) pathMap.set(p.version, [])
      pathMap.get(p.version)!.push(p)
    }
    const versions = this.all(
      "SELECT id,work,meta,json_extract(body,'$.place.page') AS page,json_array_length(body,'$.marks') + coalesce(json_array_length(body,'$.pins'),0) AS marks,json_array_length(body,'$.translations') AS translated,json_array_length(body,'$.sessions') AS sessions FROM versions ORDER BY rowid",
    )
    for (const v of versions) {
      const meta: Metadata = JSON.parse(v.meta)
      const files = pathMap.get(v.id) ?? []
      const work = works.get(v.work)!
      const label = meta.arxiv ? 'arXiv ' + meta.arxiv : '版本 ' + (work.versions.length + 1)
      work.versions.push({
        id: v.id,
        paths: files.map((f) => f.path),
        label,
        available: files.some((f) => canRead(f.path, f.stamp)),
        pages: meta.pages,
        page: v.page,
        marks: v.marks,
        translated: v.translated,
        sessions: v.sessions,
      })
      if (!docs.has(v.work)) docs.set(v.work, [])
      docs.get(v.work)!.push(meta)
    }
    const seen = new Map<string, Set<string>>()
    for (const [id, metas] of docs) {
      for (const m of metas) {
        const title = normal(m.title),
          sample = normal(m.sample ?? '')
        const author = normal(m.author)
        const keys = [
          title.length >= 5 ? 't' + title : '',
          author && title.length >= 24 ? 'a' + author + '|' + title.slice(0, 24) : '',
          sample.length > 380 ? 's' + sample.slice(100, 380) : '',
        ]
        for (const key of keys.filter(Boolean)) {
          const others = seen.get(key) ?? new Set()
          for (const other of others)
            if (other !== id && !works.get(id)!.candidates.includes(other)) {
              works.get(id)!.candidates.push(other)
              works.get(other)!.candidates.push(id)
            }
          others.add(id)
          seen.set(key, others)
        }
      }
    }
    return { root: this.root, libraries, works: [...works.values()], message }
  }
  save(id: string, change: Change) {
    const saved = this.transaction(() => {
      const p = this.paper(id)
      const work = this.version(id).work
      if (change.kind === 'clip' && change.page > p.pages) throw Error('裁剪页码超出范围')
      if (change.kind === 'position' && change.place.page > p.pages) throw Error('阅读页码超出范围')
      if (
        change.kind === 'sources' &&
        change.items.some((s) => {
          const prior = p.sources.find((x) => x.id === s.id)
          return s.page > p.pages || (prior && JSON.stringify(s) !== JSON.stringify(prior))
        })
      )
        throw Error('引文已更新，请重新打开论文')
      if (change.kind === 'pin' && change.images) {
        const sources = change.pin.refs.map((ref) => p.sources.find((s) => s.id === ref))
        if (sources.some((s) => !s) || sources.filter((s) => s?.image).length !== change.images.length)
          throw Error('摘录和原文位置已变化，请重新选择材料')
        if (change.images.length) {
          const assets = saveMarkImages(this.root, id, change.images)
          change = { ...change, pin: { ...change.pin, assets } }
        }
      }
      if (change.kind === 'mark') {
        const parts = markParts(change.value)
        if (parts.some((s) => s.page < 1 || s.page > p.pages)) throw Error('批注页码超出范围')
        const regions = parts.filter((s) => s.image)
        if (
          regions.some(
            (s) =>
              s.boxes.length !== 1 ||
              s.boxes.some((b) => b.w <= 0 || b.h <= 0 || b.x + b.w > 1.00001 || b.y + b.h > 1.00001),
          )
        )
          throw Error('请在原页中重新框选批注范围')
        const images = change.images ?? []
        if (regions.length !== images.length) throw Error('批注图片数量与选区不一致')
        if (images.length) {
          const assets = saveMarkImages(this.root, id, images)
          change = { ...change, value: { ...change.value, assets } }
        }
      }
      const next = { ...update(p, change), touched: Date.now() }
      this.run('UPDATE versions SET body=? WHERE id=?', JSON.stringify(next), id)
      this.run('UPDATE works SET touched=?,title=? WHERE id=?', next.touched, next.title, work)
      if (change.kind === 'title') {
        for (const v of this.all('SELECT id FROM versions WHERE work=?', work)) this.dirty(v.id, 'all')
      } else if (change.kind === 'translations') this.dirty(id, 'translation')
      else if (['mark', 'unmark', 'pin', 'unpin', 'asked'].includes(change.kind)) this.dirty(id, 'note')
      return {
        page: next.place.page,
        marks: next.marks.length + next.pins.length,
        translated: next.translations.length,
        sessions: next.sessions.length,
      }
    })
    this.flush()
    return saved
  }
  private bind(id: string, file: SourceFile) {
    this.run('INSERT OR REPLACE INTO paths VALUES(?,?,?)', file.path, id, file.stamp)
  }
  private include(work: string, lib: string) {
    this.run('INSERT OR IGNORE INTO members VALUES(?,?)', lib, work)
    this.run(
      'DELETE FROM removed WHERE lib=? AND version IN (SELECT id FROM versions WHERE work=?)',
      lib,
      work,
    )
  }
  private exclude(work: string, lib: string) {
    this.run('DELETE FROM members WHERE lib=? AND work=?', lib, work)
    this.run('INSERT OR IGNORE INTO removed SELECT ?,id FROM versions WHERE work=?', lib, work)
  }
  async file(id: string) {
    for (const item of this.all('SELECT * FROM paths WHERE version=?', id)) {
      try {
        const source = await sourceFile(item.path)
        const bytes = await readFile(source.path)
        if (createHash('sha256').update(bytes).digest('hex') !== id) continue
        if (item.stamp !== source.stamp) this.bind(id, source)
        return { bytes, path: source.path }
      } catch {
        continue
      }
    }
    throw Error('原 PDF 已移动或内容已变更，请重新扫描来源目录或关联原文件')
  }

  private async scan(lib: string, explicit?: string[]): Promise<Listing> {
    const paths = new Set(explicit)
    const issues: string[] = []
    if (!explicit) {
      for (const d of this.all('SELECT path FROM directories WHERE lib=?', lib)) {
        for await (const f of walk(d.path, (p) => issues.push('无法访问 ' + p))) paths.add(f)
      }
    }
    const fresh = new Map<string, ImportJob>()
    const known: { id: string; file: SourceFile }[] = []
    for (const path of paths) {
      try {
        const file = await sourceFile(path)
        const old = this.one('SELECT * FROM paths WHERE path=?', file.path)
        const id: string = old?.stamp === file.stamp ? old.version : await fingerprint(file.path)
        if (!explicit && this.one('SELECT 1 FROM removed WHERE lib=? AND version=?', lib, id)) continue
        if (this.one('SELECT 1 FROM versions WHERE id=?', id)) {
          known.push({ id, file })
        } else {
          if (!fresh.has(id)) fresh.set(id, { id, lib, files: [] })
          fresh.get(id)!.files.push(file)
        }
      } catch {
        issues.push('无法索引 ' + basename(path))
      }
    }
    this.transaction(() => {
      for (const item of known) {
        this.bind(item.id, item.file)
        this.include(this.version(item.id).work, lib)
      }
    })
    this.jobs.clear()
    const pending = [...fresh.values()].map((job) => {
      const token = randomUUID()
      this.jobs.set(token, job)
      return { token, file: basename(job.files[0]!.path) }
    })
    const message = [
      '检查 ' + paths.size + ' 份 PDF',
      known.length ? '已关联 ' + known.length + ' 份' : '',
      issues.slice(0, 3).join('、'),
    ]
      .filter(Boolean)
      .join(' · ')
    return { catalog: this.catalog(message), pending }
  }
  async preview(token: string) {
    const job = this.jobs.get(token)
    if (!job) throw Error('本次扫描已过期，请重新扫描')
    const bytes = await readFile(job.files[0]!.path)
    if (createHash('sha256').update(bytes).digest('hex') !== job.id) throw Error('文件已变更，请重新扫描')
    return bytes
  }
  register(token: string, meta: Metadata) {
    const job = this.jobs.get(token)
    this.jobs.delete(token)
    if (!job) throw Error('本次扫描已过期，请重新扫描')
    const { id, files, lib } = job
    this.transaction(() => {
      let work = this.one('SELECT work FROM versions WHERE id=?', id)?.work as string | undefined
      if (!work) {
        const matches = new Set<string>()
        if (meta.doi || meta.arxiv)
          for (const row of this.all('SELECT work,meta FROM versions')) {
            if (same(meta, JSON.parse(row.meta))) matches.add(row.work)
          }
        if (matches.size === 1) work = matches.values().next().value
        const now = Date.now()
        if (!work) {
          work = randomUUID()
          this.run('INSERT INTO works VALUES(?,?,?,?,?)', work, meta.title, meta.author, id, now)
        }
        const paper: Paper = {
          id,
          title: meta.title,
          author: meta.author,
          pages: meta.pages,
          touched: now,
          place: { page: 1, offset: 0, zoom: 0 },
          marks: [],
          translations: [],
          sessions: [],
          sources: [],
          pins: [],
        }
        this.run(
          'INSERT INTO versions VALUES(?,?,?,?)',
          id,
          work,
          JSON.stringify(meta),
          JSON.stringify(paper),
        )
      }
      this.include(work, lib)
      for (const file of files) this.bind(id, file)
    })
  }
  async handle(a: Exclude<Action, { kind: 'create' | 'open' }>): Promise<Listing> {
    this.flush()
    if ('library' in a && !this.one('SELECT 1 FROM libraries WHERE id=?', a.library))
      throw Error('请选择文献库')
    if ('work' in a) this.work(a.work)
    switch (a.kind) {
      case 'new':
        this.add(a.name)
        break
      case 'rename':
        this.add(a.name, a.library)
        break
      case 'membership':
        this.transaction(() =>
          a.include ? this.include(a.work, a.library) : this.exclude(a.work, a.library),
        )
        break
      case 'folder':
        if (a.include) {
          this.run('INSERT OR IGNORE INTO directories VALUES(?,?)', a.library, directory(a.path))
          return this.scan(a.library)
        }
        this.run('DELETE FROM directories WHERE lib=? AND path=?', a.library, a.path)
        break
      case 'import':
        return this.scan(a.library, a.paths)
      case 'scan':
        return this.scan(a.library)
      case 'version':
        this.run(
          'UPDATE works SET active=?,touched=? WHERE id=?',
          a.version,
          Date.now(),
          this.version(a.version).work,
        )
        break
      case 'relink': {
        const f = await sourceFile(a.path)
        if ((await fingerprint(f.path)) !== a.version)
          throw Error('文件内容与该版本不同。请将它作为新版本引用。')
        this.version(a.version)
        this.bind(a.version, f)
        break
      }
      case 'split': {
        this.transaction(() => {
          const { work, meta } = this.version(a.version)
          const other = this.one(
            'SELECT id FROM versions WHERE work=? AND id<>? ORDER BY rowid LIMIT 1',
            work,
            a.version,
          )
          if (!other) throw Error('这篇论文只有一个版本')
          const { title, author } = JSON.parse(meta) as Metadata
          const id = randomUUID()
          this.run('INSERT INTO works VALUES(?,?,?,?,?)', id, title, author, a.version, Date.now())
          this.run('INSERT INTO members SELECT lib,? FROM members WHERE work=?', id, work)
          this.run('UPDATE versions SET work=? WHERE id=?', id, a.version)
          this.run('UPDATE works SET active=? WHERE id=? AND active=?', other.id, work, a.version)
          this.dirty(a.version, 'all')
        })
        this.flush()
        return {
          catalog: this.catalog('已独立收录《' + this.work(this.version(a.version).work).title + '》'),
        }
      }
      case 'merge': {
        if (a.work === a.into) throw Error('请选择两篇不同的论文')
        this.work(a.into)
        this.transaction(() => {
          this.run('INSERT OR IGNORE INTO members SELECT lib,? FROM members WHERE work=?', a.into, a.work)
          this.run('UPDATE versions SET work=? WHERE work=?', a.into, a.work)
          this.run('DELETE FROM works WHERE id=?', a.work)
          this.run('UPDATE works SET touched=? WHERE id=?', Date.now(), a.into)
          for (const v of this.all('SELECT id FROM versions WHERE work=?', a.into)) this.dirty(v.id, 'all')
        })
        this.flush()
        break
      }
    }
    return { catalog: this.catalog() }
  }
  private impact(work: string) {
    const title = this.work(work).title
    const libraries = this.all(
      'SELECT name FROM members JOIN libraries ON members.lib=libraries.id WHERE work=? ORDER BY name',
      work,
    ).map((x) => x.name as string)
    const versions = this.all('SELECT id,body FROM versions WHERE work=? ORDER BY id', work)
    const records = versions.map((v) => recordState(this.root, v.id))
    const state = createHash('sha256')
      .update(JSON.stringify([title, libraries, versions, records]))
      .digest('hex')
    const data = versions.map((row) => JSON.parse(row.body) as Paper)
    const receipt = {
      title,
      libraries,
      versions: data.length,
      marks: data.reduce((n, p) => n + p.marks.length, 0),
      translated: data.reduce((n, p) => n + p.translations.length, 0),
      sessions: new Set(data.flatMap((p) => p.sessions)).size,
      pins: data.reduce((n, p) => n + p.pins.length, 0),
    }
    return { state, receipt, versions }
  }
  remove(work: string, token?: string, commit = false): Receipt | Catalog {
    const { state, receipt, versions } = this.impact(work)
    const prior = token ? this.permits.get(token) : undefined
    this.permits.clear()
    if (
      (token || commit) &&
      (!prior ||
        prior.work !== work ||
        prior.state !== state ||
        prior.expires < Date.now() ||
        prior.phase !== (commit ? 2 : 1))
    )
      throw Error(expired)
    if (!commit) {
      const next = randomUUID()
      this.permits.set(next, { work, state, phase: token ? 2 : 1, expires: Date.now() + 300000 })
      return { ...receipt, token: next }
    }
    this.transaction(() => {
      if (this.impact(work).state !== state) throw Error(expired)
      for (const v of versions) {
        this.run('INSERT OR IGNORE INTO removed SELECT id,? FROM libraries', v.id)
        this.dirty(v.id, 'delete')
      }
      this.run('DELETE FROM works WHERE id=?', work)
    })
    this.jobs.clear()
    this.flush()
    return this.catalog('已删除论文数据')
  }
}

export class Libraries {
  current?: LibraryStore
  private location: string
  error?: string
  constructor(location: string) {
    this.location = location
    if (existsSync(location)) {
      try {
        this.current = new LibraryStore(readFileSync(location, 'utf8').trim())
      } catch {
        this.error = '无法打开上次的数据目录，请检查磁盘连接或选择已有资料库'
      }
    }
  }
  get active() {
    if (!this.current) throw Error('请选择资料库目录')
    return this.current
  }
  async run(action: Action): Promise<Listing> {
    if (action.kind === 'create' || action.kind === 'open') {
      const next = new LibraryStore(action.root, action.kind === 'create' ? action.name : undefined)
      try {
        mkdirSync(dirname(this.location), { recursive: true })
        atomic(this.location, next.root)
      } catch (e) {
        next.close()
        throw e
      }
      this.current?.close()
      this.current = next
      this.error = undefined
      return { catalog: next.catalog() }
    }
    if (action.kind === 'status' && !this.current)
      return { catalog: { root: '', works: [], libraries: [], message: this.error } }
    return this.active.handle(action)
  }
  close() {
    this.current?.close()
  }
}
