import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

// A stand-in for a site in production mode: it serves no API documents, so the CLI uses the bundled ones.
const id = '11111111-1111-1111-1111-111111111111'
let requests: { method: string; url: string; authorization?: string; body: string }[] = []
let tokens = 0
let title = 'Old'
let server: http.Server
let origin: string
let home: string

const json = (response: http.ServerResponse, status: number, data?: unknown) => {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(data === undefined ? '' : JSON.stringify(data))
}

before(async () => {
  server = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const url = request.url!
    requests.push({ method: request.method!, url, authorization: request.headers.authorization, body })
    const path = url.replace('/umbraco/management/api/v1/', '')
    if (path === 'security/back-office/token') return json(response, 200, { access_token: `token-${++tokens}`, expires_in: 300 })
    if (url.includes('/openapi/') || url.includes('/swagger/')) return json(response, 404)
    if (request.headers.authorization === 'Bearer token-1' && tokens === 1 && path === 'expire') return json(response, 401)
    if (path === 'server/information') return json(response, 200, { version: '18.4.0' })
    if (path === `document/${id}` && request.method === 'GET') {
      return json(response, 200, { id, isTrashed: false, flags: [], template: null, documentType: { id: 'type' }, values: [{ alias: 'title', editorAlias: 'Umbraco.TextBox', culture: null, segment: null, value: title }, { alias: 'other', editorAlias: 'Umbraco.TextBox', culture: null, segment: null, value: 'keep' }], variants: [{ name: 'Page', culture: null, segment: null, state: 'Published', createDate: 'x' }] })
    }
    if (path === 'document-type/type') return json(response, 200, { id: 'type', alias: 'page', compositions: [], properties: ['title', 'other'].map((alias) => ({ alias, variesByCulture: false, dataType: { id: alias } })) })
    if (path.startsWith('data-type/schemas/batch')) return json(response, 200, { items: [] })
    if (path === 'item/document/search?query=long&take=10') return json(response, 200, { total: 1, items: [] })
    if (path === 'culture?skip=0') return json(response, 200, { items: Array.from({ length: 2000 }, () => ({ name: 'x'.repeat(20) })) })
    if (path.startsWith('tree/document/root')) return json(response, 200, { total: 3, items: [{ id: 'a', hasChildren: true, variants: [{ name: 'Home', culture: null, state: 'Published' }] }] })
    if (path.startsWith('tree/document/children?parentId=a')) return json(response, 200, { total: 1, items: [{ id: 'b', hasChildren: false, variants: [{ name: 'About', culture: 'en-US', state: 'Draft' }, { name: 'Om', culture: 'da-DK', state: 'Published' }] }] })
    if (request.method === 'PUT') return json(response, 200)
    if (path === 'bad') return json(response, 400, { title: 'Validation', errors: [{ '$.name': ['The Name field is required.'] }], operationStatus: 'Invalid' })
    json(response, 404, { title: 'Not found' })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => server.close())
beforeEach(() => {
  requests = []
  tokens = 0
  title = 'Old'
  home = mkdtempSync(join(tmpdir(), 'umb-test-'))
})

function umb(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const child = spawn(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), ...args], {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'), UMBRACO_BASE_URL: origin, UMBRACO_CLIENT_ID: 'umbraco-back-office-x', UMBRACO_CLIENT_SECRET: 'very-secret', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (err += d))
  return new Promise((resolve) => child.on('close', (code) => resolve({ code: code ?? -1, out, err })))
}
const writes = () => requests.filter((r) => r.method === 'PUT' && !r.url.endsWith('/validate'))

test('a write without --yes shows the change and sends nothing', async () => {
  const result = await umb(['set', id, 'title=New'])
  assert.equal(result.code, 0, result.err)
  assert.match(result.out, /- "Old"\n {2}\+ "New"/)
  assert.equal(writes().length, 0)
})

test('a write keeps the other values and drops what PUT does not accept', async () => {
  const result = await umb(['set', id, 'title=New', '--yes'])
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(JSON.parse(writes()[0]!.body), {
    template: null,
    values: [{ alias: 'title', culture: null, segment: null, value: 'New' }, { alias: 'other', culture: null, segment: null, value: 'keep' }],
    variants: [{ name: 'Page', culture: null, segment: null }],
  })
})

test('a plan that no longer fits is refused', async () => {
  const plan = /--plan (\w+)/.exec((await umb(['set', id, 'title=New'])).out)![1]!
  title = 'Edited by somebody'
  // The page's other fields count too, so change one that the command does not touch.
  const same = await umb(['set', id, 'other=x', '--yes', '--plan', plan])
  assert.equal(same.code, 2)
  assert.match(same.err, /Something changed/)
  assert.equal(writes().length, 0)
})

test('read access refuses a write before anything is sent', async () => {
  const result = await umb(['set', id, 'title=New', '--yes'], { UMBRACO_ACCESS: 'read' })
  assert.equal(result.code, 5)
  assert.equal(writes().length, 0)
})

test('users need admin access even with --yes', async () => {
  const result = await umb(['call', 'POST', '/umbraco/management/api/v1/%75ser', '--body', '{}', '--yes'])
  assert.equal(result.code, 5)
  assert.ok(!requests.some((r) => r.method === 'POST' && /user$/.test(r.url)))
})

test('Umbraco field errors reach the reader', async () => {
  const result = await umb(['call', 'GET', '/umbraco/management/api/v1/bad'])
  assert.equal(result.code, 1)
  assert.match(result.err, /\$\.name: The Name field is required\./)
  assert.match(result.err, /Status: Invalid/)
})

test('an expired token is replaced once', async () => {
  const result = await umb(['call', 'GET', '/umbraco/management/api/v1/expire'])
  assert.equal(result.code, 1)
  assert.deepEqual(requests.filter((r) => r.url.endsWith('/expire')).map((r) => r.authorization), ['Bearer token-1', 'Bearer token-2'])
})

test('a long result goes to a file and stdout stays empty', async () => {
  const result = await umb(['call', 'GET', '/umbraco/management/api/v1/culture', 'skip=0'])
  assert.equal(result.out, '')
  const file = /in (\S+result\.json)/.exec(result.err)![1]!
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).items.length, 2000)
})

test('credentials saved for one address are not used for another', async () => {
  writeFileSync(join(home, 'umb.json'), JSON.stringify({ default: 'local', sites: { local: origin } }))
  const result = await umb(['call', 'GET', '/umbraco/management/api/v1/bad'], { UMBRACO_BASE_URL: '', UMBRACO_CLIENT_ID: 'umbraco-back-office-x' })
  assert.equal(result.code, 3)
  assert.match(result.err, /umb login/)
  assert.ok(!requests.some((r) => r.body.includes('very-secret')))
})

test('plain http is refused for a remote site', async () => {
  const result = await umb(['status'], { UMBRACO_BASE_URL: 'http://cms.example.com' })
  assert.equal(result.code, 2)
  assert.match(result.err, /Use https/)
})

test('cached files are private and hold no secret', async () => {
  await umb(['get', id])
  const cache = join(home, 'cache/umb')
  for (const name of readdirSync(cache)) {
    if (process.platform !== 'win32') assert.equal(statSync(join(cache, name)).mode & 0o077, 0, name)
    assert.ok(!readFileSync(join(cache, name)).includes('very-secret'), name)
  }
})

test('login refuses to run without a terminal', async () => {
  const result = await umb(['login', origin])
  assert.equal(result.code, 3)
  assert.match(result.err, /do not ask for the secret in chat/)
})

test('a flag the command does not read is an error', async () => {
  const result = await umb(['get', id, '--publish'])
  assert.equal(result.code, 2)
  assert.match(result.err, /does not take --publish/)
})

test('a tree is short text by default and nested data with --json', async () => {
  const text = await umb(['tree'])
  assert.equal(text.out, 'Home  Published  a\n  About (en-US) / Om (da-DK)  Draft, Published  b\n(2 more, see them with --take 3)\n')
  const data = await umb(['tree', '--json'])
  assert.deepEqual(JSON.parse(data.out), {
    items: [{ id: 'a', name: 'Home', state: 'Published', children: [{ id: 'b', name: 'About (en-US) / Om (da-DK)', state: 'Draft, Published' }] }],
    more: 2,
  })
})

test('piped output has no colour codes', async () => {
  const result = await umb(['set', id, 'title=New'])
  assert.ok(!result.out.includes('\u001b'))
})

test('a mistyped command suggests the real one', async () => {
  const result = await umb(['serach'])
  assert.equal(result.code, 2)
  assert.match((await umb(['stauts'])).err, /Did you mean "status"/)
  assert.doesNotMatch(result.err, /Did you mean/)
})

test('JSON that is not for a terminal has no colours, whatever the environment asks for', async () => {
  const result = await umb(['tree', '--json'], { FORCE_COLOR: '1' })
  assert.equal(result.code, 0, result.err)
  assert.match(JSON.stringify(JSON.parse(result.out)), /"Home"/)
})
