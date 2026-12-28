import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createSite, emptyState } from '../demo/server.ts'

// The real command against the demo's site, so a change to either that breaks the demo shows here.
const cli = fileURLToPath(import.meta.resolve('@thebuilder/umbraco-cli/package.json')).replace('package.json', 'dist/cli.js')
const content = JSON.parse(readFileSync(new URL('../demo/site.json', import.meta.url), 'utf8'))
const home = mkdtempSync(join(tmpdir(), 'umb-demo-'))
let state = emptyState()
const server = createServer(async (request, response) => {
  const body = Buffer.concat(await request.toArray()).toString()
  const json = request.headers['content-type'] === 'application/json' ? JSON.parse(body) : undefined
  const answer = createSite(content, state).handle(request.method!, new URL(request.url!, 'http://localhost'), json)
  response.writeHead(answer.status, { ...answer.headers, 'content-type': 'application/json' }).end(answer.data === undefined ? '' : JSON.stringify(answer.data))
})

const umb = async (...args: string[]) => {
  const { port } = server.address() as { port: number }
  const env = { ...process.env, HOME: home, LOCALAPPDATA: home, UMBRACO_BASE_URL: `http://localhost:${port}`, UMBRACO_CLIENT_ID: 'demo', UMBRACO_CLIENT_SECRET: 'demo' }
  return (await promisify(execFile)(process.execPath, [cli, ...args], { env, cwd: home })).stdout
}

before(() => new Promise<void>((done) => server.listen(0, 'localhost', done)))
after(() => server.close())
beforeEach(() => void (state = emptyState()))

test('finds and reads a page', async () => {
  assert.match(await umb('find', 'harbour'), /^document {2}Harbour mornings .*\n.*Harbour festival.*\nmedia {2}Harbour /)
  const page = JSON.parse(await umb('get', '/articles/harbour-mornings'))
  assert.equal(page.values.title, 'Harbour mornings')
  assert.deepEqual(page.urls, ['/articles/harbour-mornings/'])
})

test('a change is planned, saved as a draft, and live when it is published', async () => {
  const page = '/articles/harbour-mornings'
  const plan = await umb('set', page, 'title=Harbour evenings')
  assert.match(plan, /- "Harbour mornings"\n {2}\+ "Harbour evenings"\n\nNothing is changed yet/)
  assert.equal(JSON.parse(await umb('get', page)).values.title, 'Harbour mornings')

  await umb('set', page, 'title=Harbour evenings', '--yes', '--plan', /--plan (\w+)/.exec(plan)![1]!)
  assert.equal(JSON.parse(await umb('get', page)).values.title, 'Harbour evenings')
  assert.equal(JSON.parse(await umb('delivery', page)).properties.title, 'Harbour mornings')

  await umb('publish', page, '--yes')
  assert.equal(JSON.parse(await umb('delivery', page)).properties.title, 'Harbour evenings')
  assert.equal(JSON.parse(await umb('get', page)).state, 'Published')
})

test('a new page is in the tree and on the site, and gone when it is trashed', async () => {
  await umb('create', 'article', '--parent', '/articles/', '--name', 'Low tide', 'title=Low tide', '--publish', '--yes')
  assert.match(await umb('tree', '--depth', '3'), /\n {4}Low tide {2}Published/)
  assert.equal(JSON.parse(await umb('delivery', '/articles/low-tide')).properties.title, 'Low tide')
  await umb('trash', '/articles/low-tide', '--yes')
  assert.doesNotMatch(await umb('tree', '--depth', '3'), /Low tide/)
})

test('the plan to trash a page names what refers to it', async () => {
  assert.match(await umb('trash', '/articles/forest-walks'), /items? refer to it: .*Harbour mornings/)
})

test('the content model has the types and what their pickers allow', async () => {
  assert.match(await umb('schema', 'article'), /related {2}MultiNodeTreePicker {2}types: article/)
})

test('it says when the demo has no answer', async () => {
  await assert.rejects(umb('call', 'GetWebhook'), /Not in this demo/)
})
