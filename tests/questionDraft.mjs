import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QuestionDrafts } from '../src/questionDraft.ts'

const quote = { page: 2, text: 'linked list', boxes: [{ x: 0.1, y: 0.2, w: 0.2, h: 0.02 }] }
const clip = { page: 7, text: 'figure', boxes: [], image: true }
const mark = { question: true, id: 'M1', note: 'What changes?' }

test('a remounted paper keeps one question, text and image references without duplicating mark text', () => {
  const shelf = new QuestionDrafts()
  const first = shelf.forPaper('one', 'v1')
  first.edit('Question')
  first.add([], [quote, clip], mark)
  const next = shelf.forPaper('one', 'v1')
  assert.equal(next.snapshot().text, 'Question\nWhat changes?')
  assert.equal(next.snapshot().items.length, 2)
  assert.equal(next.snapshot().items[1].image, true)
  assert.deepEqual(next.snapshot().pending.get('M1').sources, ['R1', 'R2'])
  assert.equal(shelf.forPaper('one', 'v2').snapshot().text, '')
  assert.equal(shelf.forPaper('two', 'v1').snapshot().items.length, 0)
  assert.equal(new QuestionDrafts().forPaper('one', 'v1').snapshot().text, '')
  next.drop('R1')
  assert.equal(first.snapshot().pending.size, 0)
  assert.equal(first.snapshot().items[0].id, 'R2')
})
test('only a successful send clears the submitted text and references, including after a remount', () => {
  const shelf = new QuestionDrafts()
  const first = shelf.forPaper('A', 'one')
  first.add([], [quote], mark)
  const submitted = first.snapshot()
  const next = shelf.forPaper('A', 'one')
  let changes = 0
  const off = next.subscribe(() => changes++)
  next.edit('Not submitted')
  next.add([], [clip])
  first.sent(submitted)
  assert.equal(changes, 3)
  off()
  assert.equal(next.snapshot().text, 'Not submitted')
  assert.deepEqual(next.snapshot().items.map(s => s.id), ['R2'])
  assert.equal(next.snapshot().pending.size, 0)
  next.sent(next.snapshot())
  assert.equal(changes, 3)
  assert.equal(shelf.forPaper('A', 'one').snapshot().text, '')
  assert.equal(shelf.forPaper('A', 'one').snapshot().items.length, 0)
})
