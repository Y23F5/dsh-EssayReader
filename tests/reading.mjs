import { test } from 'node:test'
import assert from 'node:assert/strict'
import { align } from '../src/alignment.ts'
import { boundaries, sentences } from '../src/sentences.ts'

test('scientific punctuation and adjacent Chinese sentences', () => {
  const parts = [
    'See Fig. 3 and Eq. (2).',
    'Zhang et al. [45] use 0.1, e.g., in Sec. 4.2.',
    'Why?',
    '第一句。',
    '第二句！',
  ]
  const text = parts.join(' ').replace('。 ', '。')
  assert.deepEqual(
    boundaries(text).map(([a, b]) => text.slice(a, b)),
    parts,
  )
})

test('paper characters retain their original offsets across line and page boundaries', async () => {
  const pages = [
    [
      [60, 785, 'Short. The frame is re-'],
      [60, 798, 'constructed from the previous'],
    ],
    [[60, 84, 'frame. Next frame.']],
  ]
  const doc = {
    numPages: 2,
    getPage: async (page) => ({
      getViewport: () => ({ width: 600, height: 900, convertToViewportPoint: (x, y) => [x, y] }),
      getTextContent: async () => ({
        items: pages[page - 1].map(([x, y, str]) => ({
          str,
          transform: [0, 0, 0, 0, x, y],
          width: 210,
          height: 10,
        })),
      }),
    }),
  }
  const a = await sentences(doc, 1),
    b = await sentences(doc, 2)
  assert.equal(a[1].text, 'The frame is reconstructed from the previous frame.')
  assert.equal(a[1].key, b[0].key)
  assert.equal(a[0].runs[0].end, 6)
  assert.equal(a[1].runs[0].start, 7)
  assert.equal(b[0].runs[0].end, 6)
  assert.equal(b[1].runs[0].start, 7)
})

test('reorder by ID and isolate duplicated, missing or changed readings', () => {
  const source = ['A', 'B', 'C', 'D', '0.1', 'Use $x_i$ now.'].map((text, i) => ({ id: 's' + i, text }))
  const ok = [
    { id: 's1', text: '乙' },
    { id: 's0', text: '甲' },
  ]
  assert.deepEqual(
    align(source, [...ok, source[2], source[2], { id: 's4', text: '0.9' }, { id: 's5', text: '现在使用。' }]),
    ok.toReversed(),
  )
})
