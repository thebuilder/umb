import assert from 'node:assert/strict'
import { test } from 'node:test'
import { change, diff, parseAssignment, pick } from '../src/values.ts'

test('an assignment splits at the first = outside a selector', () => {
  assert.deepEqual(parseAssignment('title=a=b'), { path: 'title', value: 'a=b', json: false })
  assert.deepEqual(parseAssignment('count:=3'), { path: 'count', value: 3, json: true })
  assert.deepEqual(parseAssignment('properties[alias=title].name=Heading'), { path: 'properties[alias=title].name', value: 'Heading', json: false })
  assert.throws(() => parseAssignment('title'), /not name=value/)
  assert.throws(() => parseAssignment('count:=three'), /not valid JSON/)
})

test('a change reaches one item of a list and leaves the others', () => {
  const type = { properties: [{ alias: 'title', name: 'Title' }, { alias: 'body', name: 'Body' }] }
  change(type, 'properties[alias=body].name', 'set', 'Text')
  assert.deepEqual(type, { properties: [{ alias: 'title', name: 'Title' }, { alias: 'body', name: 'Text' }] })
})

test('a selector that matches nothing is an error, not a new item', () => {
  assert.throws(() => change({ properties: [] }, 'properties[alias=x].name', 'set', 'y'), /no item with alias=x/)
  assert.throws(() => change({ list: [1] }, 'list.5', 'set', 2), /has 1 items/)
})

test('add and unset work on lists', () => {
  const root = { values: [1, 2] }
  change(root, 'values', 'add', 3)
  change(root, 'values.0', 'unset')
  assert.deepEqual(root, { values: [2, 3] })
})

test('a diff names the changed list item and nothing else', () => {
  const before = { values: [{ alias: 'title', culture: 'da-DK', value: 'Hej' }, { alias: 'body', value: 'x' }] }
  const after = { values: [{ alias: 'title', culture: 'da-DK', value: 'Farvel' }, { alias: 'body', value: 'x' }] }
  assert.deepEqual(diff(before, after), ['values[title@da-DK].value', '  - "Hej"', '  + "Farvel"'])
})

test('a diff shows where two long strings differ', () => {
  const lines = diff('a'.repeat(1000) + 'X', 'a'.repeat(1000) + 'Y')
  assert.match(lines[1]!, /X"$/)
  assert.match(lines[2]!, /Y"$/)
})

test('a diff follows an item by its id when its alias changes', () => {
  assert.deepEqual(diff([{ id: '1', alias: 'title', name: 'Title' }], [{ id: '1', alias: 'heading', name: 'Title' }], 'properties'), ['properties[title].alias', '  - "title"', '  + "heading"'])
})

test('a diff says how much of a long change it leaves out', () => {
  const [, from, to] = diff(`same ${'a'.repeat(1000)} end`, `same ${'b'.repeat(500)} end`)
  assert.match(from!, /\(\d+ more changed characters\)$/)
  assert.match(to!, /\(\d+ more changed characters\)$/)
})

test('a selector that fits several items is an error, not the first of them', () => {
  const values = [{ alias: 'title', culture: 'en-US', value: 'Hi' }, { alias: 'title', culture: 'da-DK', value: 'Hej' }]
  assert.throws(() => change({ values }, 'values[alias=title].value', 'set', 'x'), /2 items have alias=title\. Use an index: \[0\], \[1\]/)
})

test('a key can hold a dot', () => {
  const root: any = { layout: { 'Umbraco.BlockList': [] } }
  change(root, 'layout.Umbraco.BlockList', 'add', 1)
  change(root, 'layout["Umbraco.RichText"]', 'add', 2)
  assert.deepEqual(root, { layout: { 'Umbraco.BlockList': [1], 'Umbraco.RichText': [2] } })
})

test('a new order alone is still a change', () => {
  assert.deepEqual(diff([{ id: 1 }, { id: 2 }], [{ id: 2 }, { id: 1 }]), ['~ (all): new order'])
})

test('pick walks lists and keeps the structure', () => {
  const data = { total: 2, items: [{ id: 1, name: 'a', x: 0 }, { id: 2, name: 'b', x: 0 }] }
  assert.deepEqual(pick(data, ['items.id', 'items.name']), { items: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }] })
})
