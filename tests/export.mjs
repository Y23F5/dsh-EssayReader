import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { defaults, markdown, plan } from '../src/exportMarkdown.ts'
import { exportPages, inspectPages } from '../src/exportImages.ts'
import { saveExport } from '../src/exportHost.ts'

const row = (key, text, group = key, kind = 'body') => ({ key, text, group, kind })
const first = row('a', 'First sentence.', 'g')
const second = row('b', 'Second sentence.', 'g')
const fig = row('fig', 'Figure 1: A plot.', 'f', 'caption')
const sheets = [
  { rows: [row('h', '1 Introduction', 'h', 'heading'), first, second], images: [], unreadable: false },
  {
    rows: [
      second,
      fig,
      row('t', '$$x_i^2 = 1$$', 'e', 'formula'),
      row('r', 'References'),
      row('cite', 'Example et al. 2024'),
    ],
    images: [],
    unreadable: false,
  },
  { rows: [], images: [], unreadable: true },
]
const sample = {
  title: '../CON: ![doc](file:///etc) <img>',
  author: 'A & B',
  pages: sheets.length,
  marks: [{ id: randomUUID(), page: 1, text: 'First', note: 'note\n<script>unsafe</script>' }],
  translations: [
    { key: 'a', source: first, personal: '个人改译。', text: '机器初译。' },
    { key: 'b', source: second, text: '第二句。' },
    { key: 'h', source: { text: 'Old version' }, text: '过期标题' },
    { key: 'fig', source: fig, text: '图 1：图示。' },
  ],
}

test('coverage uses exact source and unique keys, including captions and excluding formulas and references', () => {
  const coverage = plan(sample, sheets, defaults)
  assert.equal(coverage.done, 3)
  assert.equal(coverage.total, 4)
  assert.equal(coverage.unreadable, 1)
  const body = markdown(sample, sheets, defaults, 'root.pdf', '')
  assert.match(body, /First sentence\.\n\n> 个人改译。\n\nSecond sentence\.\n\n> 第二句。/)
  assert.equal(body.split('Second sentence.').length, 2)
  assert.match(body, /### 1 Introduction · 〔第 1 页未译〕/)
  assert.match(body, /Figure 1: A plot\.\n\n> 图 1：图示。/)
  assert.match(body, /\$\$x_i\^2 = 1\$\$/)
  assert.match(body, /### 参考文献\n\nExample et al\. 2024/)
  assert.match(body, /root.pdf#page=3/)
  assert.doesNotMatch(body, /过期标题|机器初译|note|<img>|!\[doc\]/)
})

test('paragraph and Chinese formats respect omissions and opt-in annotations', () => {
  const opts = {
    ...defaults,
    format: 'paragraph',
    visuals: false,
    formulas: false,
    references: false,
    marks: true,
  }
  const body = markdown(sample, sheets, opts, 'root.pdf', '')
  assert.match(body, /First sentence\. Second sentence\.\n\n> 个人改译。第二句。/)
  assert.match(body, /### 批注[\s\S]*note/)
  assert.doesNotMatch(body, /<script>|Example et al|图示|\$\$/)
  const zh = markdown(sample, sheets, { ...defaults, format: 'chinese' }, 'root.pdf', '')
  assert.match(zh, /个人改译。第二句。/)
  assert.doesNotMatch(zh, /First sentence|Second sentence|Figure 1|Introduction/)
  assert.match(zh, /图 1：图示。/)
})

test('preserve the first bibliography entry and do not hide prose referring to figures', () => {
  const pages = [
    {
      ...sheets[0],
      rows: [
        row('f', 'Figure 1 shows timing.'),
        row('r', 'References [1] J. Doe.'),
        row('r2', '2 Other Work', 'rg', 'heading'),
        row('app', 'Appendix A'),
        row('t', 'Use $x_i$ now.'),
      ],
    },
  ]
  const text = markdown(sample, pages, { ...defaults, visuals: false }, 'a.pdf', '')
  assert.match(text, /Figure 1 shows timing\./)
  assert.match(text, /J\. Doe\./)
  assert.match(text, /2 Other Work/)
  assert.match(text, /Use \$x_i\$ now\./)
  const without = markdown(sample, pages, { ...defaults, references: false }, 'a.pdf', '')
  assert.doesNotMatch(without, /Doe|Other Work/)
  assert.match(without, /Appendix A/)
})

test('a single-row continuation uses the complete translation and damaged text retains its page link', async () => {
  const doc = {
    numPages: 3,
    getPage: async (n) => ({
      getViewport: () => ({ width: 600, height: 900, convertToViewportPoint: (x, y) => [x, y] }),
      getTextContent: async () => {
        if (n === 3) throw new Error('broken text')
        return {
          items: [
            {
              str: n === 1 ? 'A running' : 'sentence.',
              transform: [0, 0, 0, 0, 65, n === 1 ? 805 : 82],
              width: 140,
              height: 11,
            },
          ],
        }
      },
    }),
  }
  const controller = new AbortController()
  const source = await inspectPages(doc, controller.signal, () => {})
  const r = source[1].rows[0]
  const paper = { ...sample, translations: [{ key: r.key, text: '跨页句子。', source: r }] }
  const options = { ...defaults, visuals: false }
  const pages = await exportPages(doc, paper, source, options, OPS, controller.signal, () => {})
  const output = markdown(paper, pages, options, 'linked.pdf', '')
  assert.match(output, /A running sentence\./)
  assert.equal(output.split('跨页句子。').length, 2)
  assert.match(output, /linked\.pdf#page=3/)
  assert.match(output, /未提取到文字/)
  controller.abort()
  await assert.rejects(
    inspectPages(doc, controller.signal, () => {}),
    { name: 'AbortError' },
  )
})

// A self-contained PDF with an actual inline image, a caption and an equation.
function fixture() {
  const page = [
    'BT /F1 12 Tf 34 385 Td (Measure 10.5 ms. Next.) Tj ET',
    'q 140 0 0 75 35 230 cm BI /W 2 /H 1 /CS /RGB /BPC 8 /F /AHx ID 0099ee223344> EI Q',
    'BT /F1 12 Tf 34 205 Td (Figure 1: Data.) Tj ET',
    'BT /F1 12 Tf 34 155 Td (x = 2) Tj ET',
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 420] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + page.length + ' >>\nstream\n' + page + '\nendstream',
  ]
  let pdf = '%PDF-1.5\n'
  const offsets = ['0000000000 65535 f ']
  for (const [i, obj] of objects.entries()) {
    offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n ')
    pdf += i + 1 + ' 0 obj\n' + obj + '\nendobj\n'
  }
  const offset = pdf.length
  pdf +=
    'xref\n0 6\n' +
    offsets.join('\n') +
    '\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
    offset +
    '\n%%EOF'
  return Buffer.from(pdf)
}

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'reader-export-'))
  t.after(async () => {
    assert.ok(dirname(root) === tmpdir() && basename(root).startsWith('reader-export-'))
    await rm(root, { recursive: true, force: true })
  })
  const dir = join(root, 'source')
  await mkdir(dir)
  const path = join(dir, 'p (1) #.pdf')
  const data = fixture()
  await writeFile(path, data)
  const id = createHash('sha256').update(data).digest('hex')
  const paper = { ...sample, id }
  const input = { id, pages: sheets, options: defaults, done: 3, destination: 'library' }
  function send(extra = {}) {
    const req = new Request('http://localhost/export', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...input, ...extra }),
    })
    return saveExport(req, root, async () => ({ paper, path }))
  }
  return { root, dir, data, paper, path, send }
}

test('real PDF.js image, equation and image annotation become PNGs with resolvable relative links', async (t) => {
  const { root, data, paper, send } = await sandbox(t)
  const doc = await getDocument({
    data: Uint8Array.from(data),
    standardFontDataUrl: join(process.cwd(), 'node_modules', 'pdfjs-dist', 'standard_fonts') + '/',
  }).promise
  t.after(() => doc.destroy())
  const signal = new AbortController().signal
  const source = await inspectPages(doc, signal, () => {})
  paper.pages = 1
  paper.translations = []
  paper.marks = [
    { id: randomUUID(), image: true, boxes: [{ x: 0.2, y: 0.3, w: 0.2, h: 0.1 }], page: 1, note: '截图' },
  ]
  const options = { ...defaults, marks: true }
  const pages = await exportPages(
    doc,
    paper,
    source,
    options,
    OPS,
    signal,
    () => {},
    () => doc.canvasFactory.create(1, 1).canvas,
  )
  assert.deepEqual(
    pages[0].images.map((img) => img.kind),
    ['visual', 'formula', 'mark'],
  )
  const dimensions = pages[0].images.map((img) => {
    const b = Buffer.from(img.data, 'base64')
    return [b.readUInt32BE(16), b.readUInt32BE(20)]
  })
  assert.ok(dimensions[0][0] > 420 && dimensions[0][0] < 450)
  assert.ok(dimensions[1][0] < 160 && dimensions[1][1] < 90)
  // An identified table requires the original page because the cells can be vector text.
  const tablePage = [
    { ...source[0], rows: [...source[0].rows, row('tbl', 'Table 1: 10.5 ms', 'tbl', 'caption')] },
  ]
  const tables = await exportPages(
    doc,
    paper,
    tablePage,
    defaults,
    OPS,
    signal,
    () => {},
    () => doc.canvasFactory.create(1, 1).canvas,
  )
  const original = Buffer.from(tables[0].images[0].data, 'base64')
  assert.deepEqual([original.readUInt32BE(16), original.readUInt32BE(20)], [900, 1260])
  const manual = {
    ...paper,
    clips: [{ page: 1, key: pages[0].images[0].key, box: { x: 0.1, y: 0.2, w: 0.4, h: 0.3 } }],
  }
  const adjusted = await exportPages(
    doc,
    manual,
    source,
    options,
    OPS,
    signal,
    () => {},
    () => doc.canvasFactory.create(1, 1).canvas,
  )
  const adjustedPng = Buffer.from(adjusted[0].images[0].data, 'base64')
  assert.equal(adjustedPng.readUInt32BE(16), 360)
  const res = await send({ pages, options, done: 0 })
  const saved = await res.json()
  assert.equal(res.status, 200, JSON.stringify(saved))
  assert.equal(saved.images, 3)
  assert.equal(dirname(saved.path), join(root, 'Exports'))
  const text = await readFile(saved.path, 'utf8')
  assert.match(text, /\.\.\/source\/p%20\(1\)%20%23.pdf#page=1/)
  assert.match(text, /Measure 10\.5 ms\./)
  const links = [...text.matchAll(/!\[.*?\]\((assets-[\w-]+\/p1-\d+\.png)\)/g)]
  assert.equal(links.length, 3)
  for (const [, file] of links) {
    const bytes = await readFile(join(dirname(saved.path), file))
    assert.equal(bytes.toString('hex', 0, 8), '89504e470d0a1a0a')
    assert.ok(bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0)
  }
})

test('mixed annotations render each crop on its own source page, then group them under one note', async (t) => {
  const { data, paper, send } = await sandbox(t)
  const original = await getDocument({
    data: Uint8Array.from(data),
    standardFontDataUrl: join(process.cwd(), 'node_modules', 'pdfjs-dist', 'standard_fonts') + '/',
  }).promise
  t.after(() => original.destroy())
  const rendered = []
  const doc = {
    getPage(page) {
      rendered.push(page)
      return original.getPage(1)
    },
  }
  const signal = new AbortController().signal
  const region = { image: true, boxes: [{ x: 0.1, y: 0.3, w: 0.2, h: 0.1 }], page: 2, text: 'Table 2' }
  paper.translations = []
  paper.marks = [
    {
      ...sample.marks[0],
      note: 'single note',
      extra: [region, { page: 1, text: 'more', boxes: [] }, { ...region, page: 3, text: 'Formula 1' }],
    },
  ]
  const options = { ...defaults, visuals: false, formulas: false, references: false, marks: true }
  const pages = await exportPages(
    doc,
    paper,
    sheets,
    options,
    OPS,
    signal,
    () => {},
    () => original.canvasFactory.create(1, 1).canvas,
  )
  assert.deepEqual(rendered, [2, 3])
  const bad = structuredClone(pages)
  bad[2].images = []
  assert.equal((await send({ pages: bad, options, done: 0 })).status, 409)
  const res = await send({ pages, options, done: 0 })
  assert.equal(res.status, 200)
  const result = await res.json()
  assert.equal(result.images, 2)
  const body = await readFile(result.path, 'utf8')
  assert.match(
    body,
    /第 1 页 · First[\s\S]*Table 2 · 第 2 页[\s\S]*p2-1\.png[\s\S]*第 1 页 · more[\s\S]*Formula 1 · 第 3 页[\s\S]*p3-1\.png[\s\S]*single note/,
  )
  assert.equal(body.match(/single note/g)?.length, 1)
  assert.doesNotMatch(markdown(paper, pages, defaults, 'p.pdf', 'root'), /single note|Table 2/)
})

test('concurrent writes beside PDF and to custom directory never replace existing files', async (t) => {
  const { root, dir, data, path, send } = await sandbox(t)
  const first = await (await send({ destination: 'pdf' })).json()
  assert.equal(dirname(first.path), dir)
  await writeFile(first.path, 'keep this')
  const results = await Promise.all([
    send({ destination: 'pdf' }),
    send({ destination: 'custom', directory: dir }),
  ])
  const [a, b] = await Promise.all(results.map((r) => r.json()))
  assert.equal(new Set([a.path, b.path, first.path]).size, 3)
  assert.equal(await readFile(first.path, 'utf8'), 'keep this')
  assert.deepEqual(await readFile(path), data)
  assert.deepEqual(await readdir(root), ['source'])
})

test('reject path injection, stale coverage, spoofed files, corrupt PNGs and junctions', async (t) => {
  const { root, dir, send } = await sandbox(t)
  for (const extra of [
    { directory: dir },
    { filename: 'foo.exe' },
    { id: '../x' },
    { done: 0 },
    { destination: 'custom', directory: '../foo' },
    { destination: 'custom', directory: join(dir, '.essay-reader') },
  ])
    assert.equal((await send(extra)).ok, false)
  const pages = structuredClone(sheets)
  pages[0].images = [{ kind: 'visual', key: '1', data: Buffer.alloc(128).toString('base64') }]
  assert.equal((await send({ pages })).status, 400)
  assert.deepEqual(await readdir(root), ['source'])
  await symlink(dir, join(root, 'Exports'), 'junction')
  assert.equal((await send()).ok, false)
  assert.deepEqual(await readdir(dir), ['p (1) #.pdf'])
})
