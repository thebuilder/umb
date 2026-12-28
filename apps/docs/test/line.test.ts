import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LineEditor, split } from '../demo/line.ts'

const typed = (...keys: string[]) => {
  const editor = new LineEditor('$ ', () => undefined, () => 80)
  let done
  for (const key of keys) done = editor.input(key)
  return done?.line
}

test('splits a command as a shell does', () => {
  assert.deepEqual(split(`umb set /a title="It's \\"late\\"" 'grid[alias=x].value=a b' x=\\ y e=""`), ['umb', 'set', '/a', `title=It's "late"`, 'grid[alias=x].value=a b', 'x= y', 'e='])
})

test('edits in the middle of the line', () => {
  assert.equal(typed('umb gt', '\x1b[D', 'e', '\r'), 'umb get')
  assert.equal(typed('xumb', '\x1b[H', '\x1b[3~', '\r'), 'umb')
  assert.equal(typed('umbb', '\x7f', '\r'), 'umb')
})

test('a paste with a line break runs the first line and gives back the rest', () => {
  const editor = new LineEditor('$ ', () => undefined, () => 80)
  assert.deepEqual(editor.input('umb tree\numb find x'), { line: 'umb tree', rest: 'umb find x' })
})
