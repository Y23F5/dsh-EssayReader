import { createHash, randomUUID } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative } from 'node:path'
import { markParts, type Paper } from './document.ts'
import { png } from './exportHost.ts'

export function directory(folder: string, create = false) {
  if (!isAbsolute(folder)) throw Error('请输入完整目录路径')
  if (create) mkdirSync(folder, { recursive: true })
  const target = realpathSync(folder)
  if (!lstatSync(target).isDirectory()) throw Error('请选择文件夹')
  return target
}
export function localFolder(root: string, name: string, create: boolean) {
  const folder = join(root, name)
  if (create && !existsSync(folder)) mkdirSync(folder)
  const info = lstatSync(folder)
  if (!info.isDirectory() || info.isSymbolicLink() || relative(folder, realpathSync(folder)))
    throw Error('资料目录需要使用普通文件夹')
  return folder
}
export async function* walk(folder: string, onError: (path: string) => void): AsyncGenerator<string> {
  let entries
  try {
    entries = await readdir(folder, { withFileTypes: true })
  } catch {
    onError(folder)
    return
  }
  for (const file of entries) {
    const path = join(folder, file.name)
    if (file.isSymbolicLink()) continue
    if (file.isDirectory() && file.name !== '.essay-reader') yield* walk(path, onError)
    if (file.isFile() && extname(file.name).toLowerCase() === '.pdf') yield path
  }
}
export async function sourceFile(path: string) {
  if (!isAbsolute(path) || extname(path).toLowerCase() !== '.pdf') throw Error('请选择 PDF 绝对路径')
  const file = await realpath(path)
  const info = await stat(file)
  if (extname(file).toLowerCase() !== '.pdf' || !info.isFile()) throw Error('请选择有效的 PDF 文件')
  return { path: file, stamp: [info.size, info.mtimeMs, info.ctimeMs].join(':') }
}
export async function fingerprint(file: string) {
  const stream = createReadStream(file)
  const hash = createHash('sha256')
  let first = true
  for await (const chunk of stream) {
    if (first && !chunk.subarray(0, 1024).includes('%PDF-')) throw Error('文件内容不是 PDF')
    first = false
    hash.update(chunk)
  }
  if (first) throw Error('空 PDF')
  return hash.digest('hex')
}

export function atomic(path: string, value: string) {
  const temp = path + '.' + randomUUID() + '.part'
  try {
    writeFileSync(temp, value, { encoding: 'utf8', flag: 'wx', flush: true })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}
const media = 'note-images'
const assetName = /^er-[a-f0-9]{64}\.png$/
function imageName(bytes: Buffer) {
  return 'er-' + createHash('sha256').update(bytes).digest('hex') + '.png'
}

// Crops are immutable. A copied Markdown reference survives recomposing or undoing a mark.
export function saveMarkImages(root: string, id: string, images: string[]) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('版本编号无效')
  if (images.some((data) => !png(data))) throw Error('批注图片格式有误，请重新框选')
  const folder = localFolder(localFolder(root, 'Papers', true), id, true)
  const dir = localFolder(folder, media, true)
  return images.map((data) => {
    const bytes = Buffer.from(data, 'base64')
    const name = imageName(bytes)
    const target = join(dir, name)
    if (existsSync(target)) {
      const stat = lstatSync(target)
      if (!stat.isFile() || stat.size !== bytes.length || !readFileSync(target).equals(bytes))
        throw Error('批注图片在外部被修改，请检查 ' + target)
    } else {
      writeFileSync(target, bytes, { flag: 'wx', flush: true })
    }
    return name
  })
}

const begin = '<!-- essay-reader:begin -->',
  end = '<!-- essay-reader:end -->'
const quote = (value: string) =>
  value
    .split(/\r?\n/)
    .map((line) => '> ' + line)
    .join('\n')
function notes(p: Paper) {
  const blocks = [begin, '# ' + p.title]
  function parts(items: ReturnType<typeof markParts>, assets?: string[]) {
    let index = 0
    for (const part of items) {
      const file = part.image && assets?.[index++]
      const label = '第 ' + part.page + ' 页 · ' + (part.text || '框选区域')
      if (file && assetName.test(file))
        blocks.push('![' + label.replace(/[\[\]<>\\\r\n]/g, ' ') + '](' + media + '/' + file + ')')
      else blocks.push(quote(label))
    }
  }
  for (const m of [...p.marks].sort((a, b) => a.page - b.page)) {
    blocks.push(
      '## 第 ' +
        m.page +
        ' 页 · ' +
        { mint: '薄荷', gold: '金色', rose: '玫瑰', blue: '蓝色' }[m.color] +
        (m.question ? ' · 待问' : ''),
    )
    parts(markParts(m), m.assets)
    blocks.push(m.note)
  }
  for (const pin of p.pins) {
    blocks.push('## 页边摘录 · 第 ' + pin.turn + ' 轮', quote(pin.text))
    parts(
      pin.refs.flatMap((id) => p.sources.find((s) => s.id === id) ?? []),
      pin.assets,
    )
  }
  return blocks.filter(Boolean).join('\n\n') + '\n' + end
}
export function writeRecords(root: string, paper: Paper, mode: 'all' | 'note' | 'translation') {
  const folder = localFolder(localFolder(root, 'Papers', true), paper.id, true)
  if (mode !== 'translation') {
    const file = join(folder, '笔记.md')
    if (existsSync(file) && lstatSync(file).isSymbolicLink()) throw Error('笔记文件为链接，请检查资料目录')
    const raw = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const start = raw.indexOf(begin),
      stop = raw.lastIndexOf(end)
    const content = notes(paper)
    const text =
      start >= 0 && stop > start
        ? raw.slice(0, start) + content + raw.slice(stop + end.length)
        : content + '\n\n' + (raw || '## 我的笔记\n\n')
    if (text !== raw) atomic(file, text)
  }
  if (mode !== 'note')
    atomic(
      join(folder, 'translation.json'),
      JSON.stringify({ id: paper.id, title: paper.title, sentences: paper.translations }, null, 2) + '\n',
    )
}
function recordFiles(root: string, id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('版本编号无效')
  if (!existsSync(join(root, 'Papers', id))) return []
  const folder = localFolder(localFolder(root, 'Papers', false), id, false)
  const files = ['笔记.md', 'translation.json']
    .map((name) => join(folder, name))
    .filter((path) => existsSync(path))
  if (existsSync(join(folder, media))) {
    const dir = localFolder(folder, media, false)
    for (const name of readdirSync(dir)) {
      if (!assetName.test(name)) continue
      const path = join(dir, name)
      const stat = lstatSync(path)
      if (stat.isFile() && stat.size <= 18 * 1024 * 1024 && imageName(readFileSync(path)) === name)
        files.push(path)
    }
  }
  return files
}
export function recordState(root: string, id: string) {
  return recordFiles(root, id).map((file) => {
    const stat = lstatSync(file)
    if (!stat.isFile()) throw Error('请检查论文笔记及翻译文件类型')
    return [file, stat.size, stat.mtimeMs, stat.ctimeMs]
  })
}
export function removeRecords(root: string, id: string) {
  for (const file of recordFiles(root, id)) rmSync(file, { force: true })
}
