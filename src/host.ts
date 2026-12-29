import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { translate } from './translate.ts'
import { route } from './document.ts'
import { saveExport } from './exportHost.ts'
import { Libraries } from './catalog.ts'

export const name = 'essayReader'
export const inject = ['connection']
const id = z.string().regex(/^[a-f0-9]{64}$/)
const title = z.string().trim().min(1).max(512)
const page = z.int().positive()
const place = z.object({ page, offset: z.number().min(0).max(1), zoom: z.number().min(0).max(4) })
const coord = z.number().min(0).max(1)
const box = z.object({ x: coord, y: coord, w: coord, h: coord })
const anchor = z.object({ page, text: z.string().min(1), boxes: z.array(box), image: z.boolean().optional() })
const mark = anchor.extend({
  id: z.uuid(),
  color: z.enum(['gold', 'mint', 'blue', 'rose']),
  note: z.string(),
  question: z.boolean(),
  extra: z.array(anchor).optional(),
})
const source = anchor.extend({ id: z.string().regex(/^R[0-9]+$/) })
const pin = z.object({
  id: z.uuid(),
  session: z.string(),
  turn: z.int(),
  text: z.string(),
  refs: z.array(z.string()),
})
const translation = z.object({
  key: z.string(),
  source: anchor,
  model: z.string(),
  text: z.string(),
  personal: z.string().optional(),
})
const clip = z.object({
  page,
  key: z.string().min(1).max(128),
  box: box.refine((b) => b.w > 0 && b.h > 0 && b.x + b.w <= 1.00001 && b.y + b.h <= 1.00001),
})
const paper = z.object({
  clips: z.array(clip).optional(),
  id,
  title,
  author: z.string().max(2048),
  pages: page,
  touched: z.int(),
  place,
  marks: z.array(mark).default([]),
  translations: z.array(translation).default([]),
  sessions: z.array(z.string()).default([]),
  sources: z.array(source).default([]),
  pins: z.array(pin).default([]),
})
const noteImages = z
  .array(
    z
      .string()
      .min(60)
      .max(24 * 1024 * 1024),
  )
  .optional()
const patch = z.object({
  id,
  change: z.discriminatedUnion('kind', [
    clip.partial({ box: true }).extend({ kind: z.literal('clip') }),
    z.object({ kind: z.literal('asked'), items: z.array(z.object({ id: z.uuid(), note: z.string() })) }),
    z.object({ kind: z.literal('translations'), values: z.array(translation) }),
    z.object({ kind: z.literal('thread'), session: z.string().min(1) }),
    z.object({ kind: z.literal('sources'), items: z.array(source) }),
    z.object({ kind: z.literal('pin'), pin, images: noteImages }),
    z.object({ kind: z.literal('unpin'), id: z.uuid() }),
    z.object({
      kind: z.literal('mark'),
      value: mark,
      images: noteImages,
    }),
    z.object({ kind: z.literal('unmark'), id: z.uuid() }),
    z.object({ kind: z.literal('position'), place }),
    z.object({ kind: z.literal('title'), title }),
  ]),
})
const invalid = () => new Response(null, { status: 400 })

const library = z.uuid(),
  work = z.uuid(),
  path = z.string().trim().min(1),
  include = z.boolean()
const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('status') }),
  z.object({ kind: z.literal('create'), root: path, name: title }),
  z.object({ kind: z.literal('open'), root: path }),
  z.object({ kind: z.literal('new'), name: title }),
  z.object({ kind: z.literal('rename'), library, name: title }),
  z.object({ kind: z.literal('membership'), library, work, include }),
  z.object({ kind: z.literal('folder'), library, path, include }),
  z.object({ kind: z.literal('scan'), library }),
  z.object({ kind: z.literal('import'), library, paths: z.array(path).min(1) }),
  z.object({ kind: z.literal('merge'), work, into: work }),
  z.object({ kind: z.literal('split'), version: id }),
  z.object({ kind: z.literal('relink'), version: id, path }),
  z.object({ kind: z.literal('version'), version: id }),
])
const registration = z.object({
  token: z.uuid(),
  metadata: z.object({
    title,
    author: z.string().max(2048),
    pages: page,
    doi: z.string().optional(),
    arxiv: z.string().optional(),
    sample: z.string().max(5000).optional(),
  }),
})
const deletion = z.object({ work, token: z.uuid().optional(), commit: z.boolean().optional() })
const location = z.strictObject({ id, reveal: z.boolean() })
const pdf = (bytes: Uint8Array) =>
  new Response(new Uint8Array(bytes), {
    headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' },
  })
const version = (req: Request) => id.parse(new URL(req.url).searchParams.get('id'))

export function apply(ctx: Context) {
  translate(ctx)
  const storage = new Libraries(dshPath('data', 'essay-reader', 'selected-root.txt'))
  let pending = Promise.resolve()
  ctx.effect(() => () => pending.then(() => storage.close()), 'Paper records')
  function serve(path: string, methods: ('GET' | 'POST')[], run: (req: Request) => Promise<Response>) {
    ctx.effect(
      () =>
        ctx.connection.fetch.register({
          path: route + path,
          methods,
          requestBody: 'buffered',
          fetch(req) {
            // Root selection, file access and record changes share a single ordering.
            const p = pending
              .then(() => run(req))
              .catch((e) =>
                Response.json(
                  { error: e instanceof z.ZodError ? '请检查输入的名称、文件路径或论文记录' : e.message },
                  { status: 400 },
                ),
              )
            pending = p.then(
              () => {},
              () => {},
            )
            return p
          },
        }),
      'Essay Reader ' + path,
    )
  }
  serve('library', ['POST'], async (req) => Response.json(await storage.run(action.parse(await req.json()))))
  serve('preview', ['GET'], async (req) =>
    pdf(await storage.active.preview(z.uuid().parse(new URL(req.url).searchParams.get('token')))),
  )
  serve('register', ['POST'], async (req) => {
    const { token, metadata } = registration.parse(await req.json())
    storage.active.register(token, metadata)
    return Response.json({ ok: true })
  })
  serve('delete', ['POST'], async (req) => {
    const { work, token, commit } = deletion.parse(await req.json())
    return Response.json(storage.active.remove(work, token, commit))
  })
  serve('previous', ['GET'], async (req) => Response.json(storage.active.previousTranslations(version(req))))
  serve('links', ['GET'], async () => Response.json(storage.current?.links() ?? []))
  serve('papers', ['GET', 'POST'], async (req) => {
    if (req.method === 'GET') return Response.json(paper.parse(storage.active.paper(version(req))))
    const { id, change } = patch.parse(await req.json())
    return Response.json(storage.active.save(id, change))
  })
  serve('pdf', ['GET'], async (req) => pdf((await storage.active.file(version(req))).bytes))
  serve('location', ['POST'], async (req) => {
    const { id, reveal } = location.parse(await req.json())
    const { path } = await storage.active.file(id)
    if (reveal) {
      if (process.platform !== 'win32') throw Error('请在 Windows 上使用资源管理器定位文件')
      const explorer = join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
      const child = spawn(explorer, ['/select,', path], { stdio: 'ignore' })
      await once(child, 'spawn').catch(() => {
        throw Error('无法启动资源管理器，请复制文件路径后手动打开')
      })
      child.unref()
    }
    return Response.json({ path })
  })
  serve('export', ['POST'], async (req) => {
    const store = storage.active
    return saveExport(req, store.root, async (id) => ({
      paper: store.paper(id),
      path: (await store.file(id)).path,
    }))
  })
  serve('asset', ['GET'], async (req) => {
    const key = new URL(req.url).searchParams.get('key') || ''
    if (key !== 'worker.mjs' && !/^(cmaps|standard_fonts|wasm)\/[\w-]+\.(bcmap|ttf|pfb|wasm|js)$/.test(key))
      return invalid()
    return new Response(await readFile(new URL('./' + key, import.meta.url)), {
      headers: { 'Content-Type': key.endsWith('.mjs') ? 'text/javascript' : 'application/octet-stream' },
    })
  })
}
