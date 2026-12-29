import { request, parse } from './pdf.ts'
import type { Action, Catalog, Listing, Receipt, Metadata } from './libraryTypes.ts'
export type * from './libraryTypes.ts'

type Desktop = {
  __DSH_DIRECTORY_PICKER__?: { pick: () => Promise<string | null> }
  __DSH_HOST_PATHS__?: { pathFor: (file: File) => string }
}
export async function pickDirectory() {
  const picker = (globalThis as Desktop).__DSH_DIRECTORY_PICKER__
  if (!picker?.pick) throw Error('请在目录栏粘贴文件夹的绝对路径')
  return (await picker.pick()) || undefined
}
export function pathFor(file: File) {
  const path = (globalThis as Desktop).__DSH_HOST_PATHS__?.pathFor?.(file)
  if (!path) throw Error('请将 PDF 的完整路径粘贴到输入框')
  return path
}

const post = async <T>(path: string, data: unknown): Promise<T> =>
  (
    await request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
  ).json()

async function inspect(file: string, token: string): Promise<Metadata> {
  const doc = await parse(await (await request('preview?token=' + encodeURIComponent(token))).arrayBuffer())
  try {
    const meta = await doc.getMetadata().catch(() => null)
    const info = meta?.info as { Title?: string; Author?: string; DOI?: string; Subject?: string } | undefined
    const page = await doc.getPage(1)
    const text = await page.getTextContent()
    const header = text.items
      .map((x) => ('str' in x ? x.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    const ids = [info?.DOI, meta?.metadata?.get('prism:doi'), meta?.metadata?.get('dc:identifier')].join(' ')
    const doi = (
      ids.match(/\b10\.\d{4,9}\/[-.()/:a-z0-9_]+/i)?.[0] ??
      header.slice(0, 1500).match(/(?:doi\s*:\s*|doi\.org\/)(10\.\d{4,9}\/[-.()/:a-z0-9_]+)/i)?.[1]
    )
      ?.replace(/[.,;]+$/, '')
      .toLowerCase()
    const rx = /\b(?:arxiv(?:\.org\/(?:abs|pdf)\/|\s*:\s*))(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+\/\d{7}(?:v\d+)?)/i
    const arxiv = (
      [ids, info?.Subject, header.slice(0, 2000)].join(' ').match(rx)?.[1] ??
      header.match(/arXiv:\s*(\d{4}\.\d{4,5}v\d+)\s*\[/i)?.[1]
    )?.toLowerCase()
    const title = (info?.Title?.trim() || file.replace(/\.pdf$/i, '')).slice(0, 512)
    return {
      title,
      author: (info?.Author ?? '').trim().slice(0, 2048),
      pages: doc.numPages,
      doi,
      arxiv,
      sample: header.slice(0, 5000),
    }
  } finally {
    await doc.destroy()
  }
}

export async function act(action: Action, onProgress?: (label: string) => void): Promise<Catalog> {
  const { catalog, pending = [] } = await post<Listing>('library', action)
  if (!pending.length) return catalog
  const issues: string[] = []
  let done = 0
  for (const { file, token } of pending) {
    onProgress?.('正在索引 ' + ++done + ' / ' + pending.length + ' · ' + file)
    try {
      const metadata = await inspect(file, token)
      await post('register', { token, metadata })
    } catch (e) {
      issues.push(file + ' · ' + (e instanceof Error ? e.message : String(e)))
    }
  }
  const next = await act({ kind: 'status' })
  next.message = [
    catalog.message,
    '新收录 ' + (pending.length - issues.length) + ' 个版本',
    issues.length ? '待处理 ' + issues.length + ' 项：' + issues.slice(0, 3).join('、') : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return next
}
export const confirmDelete = (work: string, token?: string) => post<Receipt>('delete', { work, token })
export const permanentDelete = (work: string, token: string) =>
  post<Catalog>('delete', { work, token, commit: true })

export const locateFile = (id: string, reveal: boolean) => post<{ path: string }>('location', { id, reveal })
