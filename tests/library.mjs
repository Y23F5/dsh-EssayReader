import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { Libraries } from '../src/catalog.ts'

async function setup(t) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'essay-'))

  const root = join(tmp.path, 'data'),
    folder = join(tmp.path, 'pdf'),
    location = join(tmp.path, 'profile', 'selected.txt')
  mkdirSync(folder)
  const file = join(folder, 'paper.pdf')
  writeFileSync(file, '%PDF-1.7 first')
  const service = new Libraries(location)
  t.after(() => {
    service.close()
    tmp.remove()
  })
  const { catalog } = await service.run({ kind: 'create', root, name: 'A' })
  const library = catalog.libraries[0].id,
    store = service.active
  async function ingest(a, meta = {}) {
    const { pending } = await service.run({ library, ...a })
    for (const { token } of pending) {
      await store.preview(token)
      store.register(token, { title: 'Paper title', author: 'A', pages: 6, ...meta })
    }
    return store.catalog().works[0]
  }
  return { root, location, folder, file, library, store, service, ingest }
}
const source = { page: 3, boxes: [], text: 'Some text.' }
const mark = { ...source, id: crypto.randomUUID(), note: '中文注释', question: true, color: 'gold' }
const value = { key: 's', model: 'test', text: '译文', personal: '改译', source }
test('同一 PDF 跨库共享，移出与重开保留记录和 Markdown 自由笔记', async (t) => {
  const { root, location, folder, file, library, store, service, ingest } = await setup(t)
  const copy = join(folder, 'copy.pdf')
  writeFileSync(copy, readFileSync(file))
  const { id: work, current: id, versions } = await ingest({ kind: 'folder', path: folder, include: true })
  assert.equal(versions.length, 1)
  assert.equal(versions[0].paths.length, 2)
  const { catalog } = await service.run({ kind: 'new', name: 'C' })
  const other = catalog.libraries[1].id
  await ingest({ kind: 'import', paths: [copy], library: other })
  assert.equal(store.catalog().works[0].libraries.length, 2)
  store.save(id, { kind: 'mark', value: mark })
  const note = join(root, 'Papers', id, '笔记.md')
  appendFileSync(note, '个人草稿')
  store.save(id, { kind: 'title', title: '测试论文' })
  assert.match(readFileSync(note, 'utf8'), /中文注释[\s\S]*个人草稿/)
  store.save(id, { kind: 'thread', session: 'chat-id' })
  store.save(id, { kind: 'position', place: { page: 3, offset: 0.4, zoom: 1 } })
  store.save(id, { kind: 'translations', values: [value] })
  const unlink = (library) => service.run({ kind: 'membership', work, library, include: false })
  await unlink(library)
  await service.run({ kind: 'scan', library })
  assert.deepEqual(store.catalog().works[0].libraries, [other])
  await unlink(other)
  assert.deepEqual(store.catalog().works[0].libraries, [])
  const reopened = new Libraries(location)
  try {
    assert.equal(reopened.active.paper(id).place.page, 3)
    assert.deepEqual(reopened.active.paper(id).translations, [value])
    assert.equal(reopened.active.links()[0].sessions[0], 'chat-id')
  } finally {
    reopened.close()
  }
})
test('移动后重新关联，arXiv 版本分开保存，原路径被替换时核验内容', async (t) => {
  const { folder, file, store, service, ingest, library } = await setup(t)
  const { current: id } = await ingest(
    { kind: 'folder', path: folder, include: true },
    { arxiv: '2401.12345v1' },
  )
  store.save(id, { kind: 'mark', value: mark })
  const moved = join(folder, 'v1.pdf')
  renameSync(file, moved)
  writeFileSync(file, '%PDF-1.7 second')
  await assert.rejects(store.file(id))
  await assert.rejects(service.run({ kind: 'relink', version: id, path: file }))
  const w = await ingest({ kind: 'scan', library }, { arxiv: '2401.12345v2' })
  assert.equal(store.catalog().works.length, 1)
  assert.equal(w.versions.length, 2)
  assert.equal((await store.file(id)).path, moved)
  const second = w.versions[1].id
  assert.equal(store.paper(second).marks.length, 0)
  store.save(id, { kind: 'translations', values: [value] })
  assert.deepEqual(store.previousTranslations(second), [])
  store.save(id, { kind: 'translations', values: [{ ...value, personal: undefined }] })
  assert.deepEqual(store.previousTranslations(second), [
    { source: source.text, model: value.model, text: value.text },
  ])
  assert.equal(store.paper(id).marks.length, 1)
})
test('永久删除要求两次确认，变更使确认失效，保留 PDF 与手动导出', async (t) => {
  const { folder, file, library, store, service, ingest, root } = await setup(t)
  const { id: work, current: id } = await ingest({ kind: 'folder', path: folder, include: true })
  store.save(id, { kind: 'translations', values: [value] })
  const json = join(root, 'Papers', id, 'translation.json')
  const md = join(root, 'Papers', id, '手动导出.md')
  writeFileSync(md, '保留')
  assert.ok(existsSync(json))
  assert.throws(() => store.remove(work, store.remove(work).token, true))
  const second = () => store.remove(work, store.remove(work).token)
  const stale = second()
  store.save(id, { kind: 'mark', value: mark })
  assert.throws(() => store.remove(work, stale.token, true))
  assert.equal(store.paper(id).marks.length, 1)
  const externalChange = second()
  appendFileSync(join(root, 'Papers', id, '笔记.md'), '手动写的内容')
  assert.throws(() => store.remove(work, externalChange.token, true))
  const receipt = second()
  assert.equal(receipt.marks, 1)
  assert.equal(receipt.translated, 1)
  store.remove(work, receipt.token, true)
  assert.equal(existsSync(json), false)
  assert.equal(existsSync(join(root, 'Papers', id, '笔记.md')), false)
  assert.equal(readFileSync(md, 'utf8'), '保留')
  assert.equal(readFileSync(file, 'utf8'), '%PDF-1.7 first')
  const res = await service.run({ kind: 'scan', library })
  assert.equal(res.pending.length + res.catalog.works.length, 0)
})

test('题名不同的论文可手动合并，拆分时阅读记录随版本保留', async (t) => {
  const { folder, file, store, service, ingest } = await setup(t)
  const first = await ingest({ kind: 'import', paths: [file] })
  const path = join(folder, 'second.pdf')
  writeFileSync(path, '%PDF-1.7 another')
  await ingest({ kind: 'import', paths: [path] }, { title: 'New title' })
  const other = store.catalog().works.find((w) => w.id !== first.id)
  store.save(other.current, { kind: 'mark', value: mark })
  await service.run({ kind: 'merge', work: other.id, into: first.id })
  assert.equal(store.catalog().works[0].versions.length, 2)
  await service.run({ kind: 'version', version: other.current })
  const { catalog } = await service.run({ kind: 'split', version: other.current })
  assert.equal(catalog.works.length, 2)
  assert.equal(store.paper(other.current).marks.length, 1)
  assert.equal(store.paper(other.current).title, 'New title')
  assert.equal(catalog.works.find((w) => w.id === first.id).current, first.current)
})
