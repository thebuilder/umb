import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// Turbo builds the demo before it runs these.
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
const run = async (argv: string[], answer = '', columns = 100) => {
  const child = fork(path('run-worker.mjs'), [JSON.stringify({ argv, answer, columns })], { stdio: 'ignore' })
  const result = await Promise.race([once(child, 'message'), once(child, 'exit')])
  child.kill()
  return String(result[0])
}

test('the bundled umb asks before it changes the sample site', async () => {
  const change = ['set', '/articles/harbour-mornings', 'title=Harbour evenings']
  assert.match(await run(change, 'y\r'), /\+ "Harbour evenings"[^]*Do it\?[^]*Saved "Harbour mornings"/)
  assert.match(await run(change, 'n\r'), /Do it\?[^]*Nothing is changed\./)
})

test('the bundled umb adds a block, and moves and copies a page', async () => {
  assert.match(await run(['block', 'add', '/blocks', 'sections', 'heroBlock', 'heading=Hello', '--before', '1'], 'y\r'), /Add a heroBlock to sections, as block 1, of "Blocks"[^]*The new block is 1 /)
  assert.match(await run(['move', '/blocks', '/articles/'], 'y\r'), /Moved "Blocks" .* under "Articles"/)
  assert.match(await run(['copy', '/blocks', '/articles/'], 'y\r'), /The copy is a draft/)
})

test('the bundled umb makes a batch of changes with one question', async () => {
  const text = 'set /articles/harbour-mornings title=Harbour\nmove /blocks /articles/'
  assert.match(await run(['batch', text], 'y\r'), /2 changes[^]*Do all 2\?[^]*Saved "Harbour mornings"[^]*Moved "Blocks"[^]*2 changes done/)
})

test('the bundled umb reads the operations from the sample site', async () => {
  assert.match(await run(['api', 'redirect']), /GetRedirectManagement/)
})

test('the bundled umb browse draws the content tree', async () => {
  assert.match(await run(['browse']), /Content[^]*Home/)
})

test('help fits a phone, with whole words and the descriptions in line', async () => {
  for (const command of [[], ['set'], ['api'], ['doctor'], ['access']]) {
    const lines = (await run(['help', ...command], '', 50)).split('\n')
    assert.deepEqual(lines.filter((line) => line.length > 50 && line.trim().includes(' ')), [])
  }
  const set = await run(['help', 'set'], '', 50)
  assert.match(set, /\n {2}--plan <id> {2}do what the plan with this id said,\n {15}and stop if something changed since\n/)
  assert.match(set, /\n {2}count:=3 {10}JSON\n/)
  // Without room for a second column, the descriptions go below.
  assert.match(await run(['help', 'set'], '', 30), /\n {2}count:=3\n {6}JSON\n/)
  // The lines of a paragraph are filled again.
  assert.match(await run(['help', 'access'], '', 50), /Each\nlevel includes the ones before it\. Local sites\nstart with delete, others with read\./)
})

test('a list fits a phone without a word cut in half', async () => {
  const lines = (await run(['schema', 'article'], '', 50)).replace(/\x1b\[\d+m/g, '').split('\n')
  assert.deepEqual(lines.filter((line) => line.length > 50), [])
})

test('JSON in a terminal has a colour for each kind of value', async () => {
  const json = await run(['delivery', '/articles/harbour-mornings'])
  assert.ok(json.includes('\x1b[34m"contentType"\x1b[39m: \x1b[32m"article"\x1b[39m'))
  assert.match(json, /\x1b\[35m(null|true|false)\x1b\[39m/)
  assert.doesNotThrow(() => JSON.parse(json.replace(/\x1b\[\d+m/g, '')))
})

test('umb doctor finds nothing wrong with the demo', async () => {
  assert.match(await run(['doctor']), /Umbraco +18\.4\.0[^]*Everything works\./)
})
