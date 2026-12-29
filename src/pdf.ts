import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import { route, type Paper, type Change } from './document.ts'

type Transport = { __DSH_TRANSPORT__?: { fetch?: typeof fetch } }
export async function request(path: string, init: RequestInit = {}) {
  const transport = (globalThis as Transport).__DSH_TRANSPORT__
  const url = new URL(route.slice(1) + path, document.baseURI).href
  const res = await (typeof transport?.fetch === 'function'
    ? transport.fetch(url, init)
    : fetch(url, { cache: 'no-store', ...init }))
  if (!res.ok && path === 'translate') {
    if (res.status === 422) throw Error('译文格式有误，已保留完成的句子，可继续翻译缺失部分')
    if (res.status === 408) throw Error('翻译超时，请选择较小的范围后继续')
    if (res.status === 409) throw Error('所选模型或推理等级已变更，请重新选择')
    if (res.status === 502) throw Error('DSH 模型调用失败，请检查模型设置后重试')
    throw Error('DSH 翻译请求失败 · ' + res.status)
  }
  if (!res.ok) {
    const info = await res.json().catch(() => null)
    throw Error(info?.error || '论文读取或保存失败 · DSH ' + res.status)
  }
  return res
}
export const list = async (): Promise<Paper[]> => (await request('papers')).json()
export const links = async (): Promise<Pick<Paper, 'id' | 'title' | 'sessions'>[]> =>
  (await request('links')).json()
export async function save(id: string, change: Change) {
  await request('papers', {
    method: 'POST',
    body: JSON.stringify({ id, change }),
    headers: { 'Content-Type': 'application/json' },
  })
}

class Resources {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const folder = kind === 'cMapUrl' ? 'cmaps' : kind === 'wasmUrl' ? 'wasm' : 'standard_fonts'
    const res = await request('asset?key=' + folder + '/' + encodeURIComponent(filename))
    return new Uint8Array(await res.arrayBuffer())
  }
}
let worker: Promise<void> | undefined
async function prepare() {
  const res = await request('asset?key=worker.mjs')
  GlobalWorkerOptions.workerSrc = URL.createObjectURL(
    new Blob([await res.arrayBuffer()], { type: 'text/javascript' }),
  )
}
export function release() {
  if (GlobalWorkerOptions.workerSrc?.startsWith('blob:')) URL.revokeObjectURL(GlobalWorkerOptions.workerSrc)
  worker = undefined
}
async function parse(data: ArrayBuffer) {
  await (worker ??= prepare().catch((e) => {
    worker = undefined
    throw e
  }))
  const task = getDocument({ data, useWorkerFetch: false, BinaryDataFactory: Resources })
  try {
    return await task.promise
  } catch (e) {
    await task.destroy()
    throw e
  }
}
export async function importPDF(file: File) {
  const pdf = await parse(await file.arrayBuffer())
  try {
    const meta = (await pdf.getMetadata()).info as { Title?: string; Author?: string }
    const title = meta.Title?.trim() || file.name.replace(/\.pdf$/i, '')
    const q = new URLSearchParams({
      title: title.slice(0, 512),
      author: meta.Author?.slice(0, 2048) || '',
      pages: String(pdf.numPages),
    })
    const res = await request('pdf?' + q, {
      method: 'POST',
      body: await file.arrayBuffer(),
      headers: { 'Content-Type': 'application/pdf' },
    })
    return (await res.json()) as Paper
  } finally {
    await pdf.destroy()
  }
}
export async function openPDF(id: string) {
  return parse(await (await request('pdf?id=' + id)).arrayBuffer())
}
