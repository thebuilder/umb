import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// Turbo builds the demo before it runs these.
const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url))
const run = async (argv: string[], answer = '') => {
  const child = fork(path('run-worker.mjs'), [JSON.stringify({ argv, answer })], { stdio: 'ignore' })
  const result = await Promise.race([once(child, 'message'), once(child, 'exit')])
  child.kill()
  return String(result[0])
}

test('the bundled umb asks before it changes the sample site', async () => {
  const change = ['set', '/articles/harbour-mornings', 'title=Harbour evenings']
  assert.match(await run(change, 'y\r'), /\+ "Harbour evenings"[^]*Do it\?[^]*Saved "Harbour mornings"/)
  assert.match(await run(change, 'n\r'), /Do it\?[^]*Nothing is changed\./)
})

test('the bundled umb reads the operations from the sample site', async () => {
  assert.match(await run(['api', 'redirect']), /GetRedirectManagement/)
})

test('the bundled umb browse draws the content tree', async () => {
  assert.match(await run(['browse']), /Content[^]*Home/)
})
