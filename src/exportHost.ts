import { mkdir, mkdtemp, open, realpath, rmdir, stat, unlink } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve as normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { crc32 } from 'node:zlib'
import { z } from 'zod'
import type { Paper } from './document.ts'
import { formats, imageName, markdown, plan } from './exportMarkdown.ts'

const row = z.strictObject({
  key: z.string().min(1).max(128),
  text: z.string().max(131072),
  group: z.string().min(1).max(128),
  kind: z.enum(['heading', 'body', 'formula', 'caption', 'selection']),
})
const image = z.strictObject({
  kind: z.enum(['visual', 'formula', 'mark']),
  key: z.string().min(1).max(128),
  data: z
    .string()
    .min(60)
    .max(24 * 1024 * 1024),
})
const input = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  options: z.strictObject({
    format: z.enum(['sentence', 'paragraph', 'chinese']),
    visuals: z.boolean(),
    formulas: z.boolean(),
    references: z.boolean(),
    marks: z.boolean(),
  }),
  destination: z.enum(['library', 'pdf', 'custom']),
  directory: z.string().min(1).max(4096).optional(),
  done: z.int().nonnegative(),
  pages: z
    .array(
      z.strictObject({
        rows: z.array(row).max(50000),
        unreadable: z.boolean(),
        images: z.array(image).max(2000),
      }),
    )
    .min(1)
    .max(50000),
})

function fail(error: string, status = 400) {
  return Response.json({ error }, { status })
}

// Accept only complete canvas PNGs. Do not trust MIME labels, extensions or caller-provided paths.
export function png(data: string) {
  const bytes = Buffer.from(data, 'base64')
  if (bytes.toString('base64') !== data || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') return false
  let hasData = false
  for (let offset = 8; offset + 12 <= bytes.length; ) {
    const length = bytes.readUInt32BE(offset)
    const tag = bytes.toString('latin1', offset + 4, offset + 8)
    const end = offset + 8 + length
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end))
      return false
    if (offset === 8) {
      if (tag !== 'IHDR' || length !== 13) return false
      const width = bytes.readUInt32BE(16),
        height = bytes.readUInt32BE(20)
      if (!width || !height || width > 4096 || height > 4096) return false
    } else if (tag === 'IHDR') return false
    if (tag === 'IDAT' && length) hasData = true
    if (tag === 'IEND') return hasData && !length && end + 4 === bytes.length
    offset = end + 4
  }
  return false
}

function safeTitle(title: string) {
  const name = Array.from(
    title.normalize('NFC').replace(/[\u0000-\u001f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, ' '),
  )
    .slice(0, 72)
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, '')
  return !name || /^(?:aux|con|prn|nul|com\d|lpt\d|conin\$|conout\$)\s*(?:\.|$)/i.test(name) ? '论文' : name
}

function validDirectory(path: string) {
  if (!isAbsolute(path) || /[\u0000-\u001f]/.test(path)) return false
  if (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(path) || /[:*?"<>|]/.test(path.slice(2))))
    return false
  return !path.split(/[\\/]/).some((part) => /^(?:\.{1,2}|\.essay-reader)[. ]*$/i.test(part))
}

async function outputFolder(root: string, pdf: string, data: z.infer<typeof input>) {
  let target: string
  if (data.destination === 'library') {
    target = join(await realpath(root), 'Exports')
    await mkdir(target).catch((e) => {
      if (e.code !== 'EEXIST') throw e
    })
  } else target = data.destination === 'pdf' ? dirname(pdf) : (data.directory ?? '')
  if (!validDirectory(target)) return
  const physical = await realpath(target)
  // In particular, do not follow an existing Exports junction into an unrelated folder.
  if (
    !validDirectory(physical) ||
    relative(normalize(target), physical) ||
    !(await stat(physical)).isDirectory()
  )
    return
  return physical
}
function pdfLink(target: string, pdf: string) {
  const path = relative(target, pdf)
  if (isAbsolute(path)) return pathToFileURL(pdf).href
  return path.split(sep).map(encodeURIComponent).join('/')
}

// Opening exclusively handles races with simultaneous exports and existing files or symlinks.
async function writeNew(path: string, data: Buffer | string) {
  const file = await open(path, 'wx')
  try {
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
  } catch (error) {
    await unlink(path).catch(() => {})
    throw error
  }
}

export async function saveExport(
  request: Request,
  root: string,
  resolve: (id: string) => Promise<{ paper: Paper; path: string }>,
): Promise<Response> {
  if (
    request.method !== 'POST' ||
    !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') ?? '')
  )
    return fail('导出请求格式无效')
  const parsed = input.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return fail('请重新选择导出格式和目录')
  const data = parsed.data
  const { id, pages, options, destination, directory } = data
  if (destination === 'custom' ? !directory || !validDirectory(directory) : directory !== undefined)
    return fail('请选择已有的本地目录，避开资料库内部数据目录')
  const source = await resolve(id).catch(() => undefined)
  if (
    !source ||
    source.paper.id !== id ||
    source.paper.pages !== pages.length ||
    !isAbsolute(source.path) ||
    extname(source.path).toLowerCase() !== '.pdf' ||
    !(await stat(source.path).catch(() => undefined))?.isFile()
  )
    return fail('当前 PDF 不可用，请重新关联后导出', 409)
  const { paper, path } = source
  const layout = plan(paper, pages, options)
  if (layout.done !== data.done) return fail('译文覆盖情况已变化，请重新打开导出窗口核对', 409)
  const files: { name: string; data: string }[] = []
  let bytes = 0
  for (const sheet of layout.sheets) {
    const keys = new Set<string>()
    for (const [i, img] of pages[sheet.number - 1]!.images.entries()) {
      bytes += img.data.length
      if (bytes > 128 * 1024 * 1024) return fail('图片总量过大，请减少导出图片后重试', 413)
      const key = img.kind + ':' + img.key
      const allowed =
        img.kind === 'visual'
          ? options.visuals && !sheet.hiddenReferences
          : img.kind === 'formula'
            ? sheet.rows.some((r) => r.formula && r.key === img.key)
            : sheet.captures.some((m) => m.id === img.key)
      if (!allowed || keys.has(key) || !png(img.data)) return fail('导出图片与论文不匹配或 PNG 数据不完整')
      keys.add(key)
      files.push({ name: imageName(sheet.number, i), data: img.data })
    }
    if (sheet.captures.some((m) => !keys.has('mark:' + m.id))) return fail('批注选区已变化，请重新导出', 409)
  }
  let assets = ''
  const written: string[] = []
  try {
    const target = await outputFolder(root, path, data)
    if (!target) return fail('请选择已有的本地目录，避开符号链接和内部数据目录')
    if (files.length) assets = await mkdtemp(join(target, 'assets-'))
    for (const file of files) {
      const image = join(assets, file.name)
      await writeNew(image, Buffer.from(file.data, 'base64'))
      written.push(image)
    }
    const body = markdown(paper, pages, options, pdfLink(target, path), basename(assets))
    const stem = safeTitle(paper.title) + ' - ' + formats[options.format]
    for (let i = 1; ; i++) {
      const filename = join(target, stem + (i === 1 ? '' : ' (' + i + ')') + '.md')
      try {
        await writeNew(filename, body)
        return Response.json({ path: filename, images: files.length })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || i >= 10000) throw e
      }
    }
  } catch {
    // Roll back only files this request created, never existing or unrelated files.
    for (const file of written) await unlink(file).catch(() => {})
    if (assets) await rmdir(assets).catch(() => {})
    return fail('无法写入，请检查导出目录、可用空间和写入权限', 500)
  }
}
