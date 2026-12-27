import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-storage-domain'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { translate } from './translate.ts'
import { route, update, type Paper } from './document.ts'

export const name = 'essayReader'
export const inject = ['connection', 'storageDomain']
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
const paper = z.object({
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
const patch = z.object({
  id,
  change: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('asked'), items: z.array(z.object({ id: z.uuid(), note: z.string() })) }),
    z.object({ kind: z.literal('translations'), values: z.array(translation) }),
    z.object({ kind: z.literal('thread'), session: z.string().min(1) }),
    z.object({ kind: z.literal('sources'), items: z.array(source) }),
    z.object({ kind: z.literal('pin'), pin }),
    z.object({ kind: z.literal('unpin'), id: z.uuid() }),
    z.object({ kind: z.literal('mark'), value: mark }),
    z.object({ kind: z.literal('unmark'), id: z.uuid() }),
    z.object({ kind: z.literal('position'), place }),
    z.object({ kind: z.literal('title'), title }),
  ]),
})
const invalid = () => new Response(null, { status: 400 })

export async function apply(ctx: Context) {
  translate(ctx)
  const root = dshPath('data', 'essay-reader', 'papers')
  const domain = await ctx.storageDomain.open({
    name: 'essay_reader',
    version: 1,
    layout: 'per-record',
    tables: { papers: { valueSchema: paper } },
  })
  const papers = domain.table('papers')
  // Serialise read/modify/write so independent updates from two panels compose.
  let pending = Promise.resolve()
  function write(task: () => Promise<Response>) {
    const result = pending.then(task)
    pending = result.then(
      () => {},
      () => {},
    )
    return result
  }
  ctx.effect(() => () => pending.then(() => domain.close()), 'Paper records')
  function serve(path: string, methods: ('GET' | 'POST')[], fetch: (r: Request) => Promise<Response>) {
    ctx.effect(
      () =>
        ctx.connection.fetch.register({
          path: route + path,
          methods,
          requestBody: 'buffered',
          fetch,
        }),
      'Essay Reader ' + path,
    )
  }
  serve('links', ['GET'], async () => {
    await pending
    return Response.json(
      Array.from(papers.entries(), ([, p]) => ({ id: p.id, title: p.title, sessions: p.sessions })),
    )
  })
  serve('papers', ['GET', 'POST'], async (req) => {
    if (req.method === 'GET') {
      await pending
      return Response.json(Array.from(papers.entries(), ([, p]) => p))
    }
    const data = patch.safeParse(await req.json().catch(() => null))
    if (!data.success) return invalid()
    const { id, change } = data.data
    return write(async () => {
      const current = papers.get(id)
      if (!current || (change.kind === 'position' && change.place.page > current.pages)) return invalid()
      if (
        change.kind === 'sources' &&
        change.items.some((s) => {
          const prior = current.sources.find((item) => item.id === s.id)
          return s.page > current.pages || (prior && JSON.stringify(prior) !== JSON.stringify(s))
        })
      )
        return new Response(null, { status: 409 })
      const next = { ...update(current, change), touched: Date.now() }
      await papers.put(id, next)
      return new Response(null, { status: 204 })
    })
  })
  serve('pdf', ['GET', 'POST'], async (req) => {
    const params = new URL(req.url).searchParams
    if (req.method === 'GET') {
      const result = id.safeParse(params.get('id'))
      if (!result.success || !papers.get(result.data)) return invalid()
      const bytes = await readFile(join(root, result.data + '.pdf'))
      return new Response(bytes, {
        headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' },
      })
    }
    const bytes = Buffer.from(await req.arrayBuffer())
    if (!bytes.subarray(0, 1024).includes('%PDF-')) return invalid()
    const hash = createHash('sha256').update(bytes).digest('hex')
    const parsed = paper.safeParse({
      id: hash,
      title: params.get('title'),
      author: params.get('author') || '',
      pages: Number(params.get('pages')),
      touched: Date.now(),
      place: { page: 1, offset: 0, zoom: 0 },
    })
    if (!parsed.success) return invalid()
    return write(async () => {
      const doc: Paper = papers.get(hash) ?? parsed.data
      await mkdir(root, { recursive: true })
      const staging = join(root, randomUUID() + '.part')
      try {
        await writeFile(staging, bytes, { flag: 'wx', flush: true })
        await rename(staging, join(root, hash + '.pdf'))
      } finally {
        await rm(staging, { force: true })
      }
      await papers.put(hash, doc)
      return Response.json(doc)
    })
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
