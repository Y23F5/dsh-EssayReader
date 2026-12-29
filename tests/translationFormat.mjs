import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTranslations, translationPrompt } from '../src/translationFormat.ts'

const lines = (...texts) => texts.map((text, i) => ({ id: 'p7i' + (30 + i), text }))
const input = (rows, model) => JSON.parse(translationPrompt(rows, model).split('\n').at(-1))

test('short keys stay local to each batch and map reversed replies to the original PDF IDs', () => {
  const rows = lines('First.', 'Second.')
  for (const model of ['tencent/Hy-MT2-1.8B', 'general']) {
    assert.deepEqual(input(rows, model), { s1: 'First.', s2: 'Second.' })
  }
  const raw = '```json\n{"s2":"乙","s1":" 甲 "}\n```'
  assert.deepEqual(parseTranslations(rows, raw), lines('甲', '乙'))
})

test('preserve inline TeX and PDF math, rejecting misplaced, repeated or missing markers per sentence', () => {
  const rows = lines('Use $x_i$ and \\(a+b\\).', 'Let α = 2x.', 'Given 𝑦 and z₁.', 'See Fig. 4.')
  assert.deepEqual(input(rows, 'Hy-MT2'), {
    s1: 'Use {{m1}} and {{m2}}.',
    s2: 'Let {{m3}}.',
    s3: 'Given {{m4}} and {{m5}}.',
    s4: 'See Fig. 4.',
  })
  const ok = { s1: '取 {{m1}} 和 {{m2}}。', s2: '令 {{m3}}。' }
  assert.deepEqual(
    parseTranslations(rows, JSON.stringify(ok)),
    lines('取 $x_i$ 和 \\(a+b\\)。', '令 α = 2x。'),
  )
  for (const s1 of ['{{m2}}{{m1}}', '{{m1}}{{m1}}', '{{m1}}', '{{m3}}{{m2}}']) {
    assert.deepEqual(parseTranslations(rows, JSON.stringify({ ...ok, s1 })), [
      { id: rows[1].id, text: '令 α = 2x。' },
    ])
  }
})

test('isolate duplicate escaped keys, wrong values, missing keys, blanks and changed numbers', () => {
  const rows = lines('Read "s1": {}.', 'First.', 'Use 0.25%.', 'Missing.', 'Blank.', 'Invalid.')
  const raw =
    '{"s2":"甲","\\u00732":"乙","s3":"取 0.25。","s5":" ","s6":{"s1":"甲"},' +
    '"s1":"读 \\"s1\\": {}。","s99":"丢弃"}'
  assert.deepEqual(parseTranslations(rows, raw), lines('读 "s1": {}。'))
  for (const invalid of ['not JSON', '{"s1":', 'null', '[]', '{}', '{"sentences":[]}']) {
    assert.throws(() => parseTranslations(rows, invalid), SyntaxError)
  }
})
