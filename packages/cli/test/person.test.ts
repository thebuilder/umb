import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'

// What only somebody at a terminal gets: a browser, and questions.
let server: http.Server
let origin: string
let home: string

before(async () => {
  server = http.createServer((request, response) => {
    if (/swagger|openapi/.test(request.url!)) return void response.writeHead(404).end()
    const data = request.url!.includes('/token') ? { access_token: 't', expires_in: 300 } : { version: '18.4.0' }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => server.close())
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'umb-person-')))
  mkdirSync(join(home, 'config/umb'), { recursive: true })
  mkdirSync(join(home, 'bin'))
})
const umbJson = (sites: Record<string, string>) => writeFileSync(join(home, 'umb.json'), JSON.stringify({ default: Object.keys(sites)[0], sites }))
const sites = () => JSON.parse(readFileSync(join(home, 'umb.json'), 'utf8')).sites

const terminal = `data:text/javascript,${encodeURIComponent('for (const s of [process.stdin, process.stdout, process.stderr]) s.isTTY = true; process.stdout.columns = Number(process.env.COLUMNS) || undefined; process.stdin.setRawMode = () => process.stdin')}`

/** Answers each question when it is asked. */
function umb(args: string[], options: { answers?: [RegExp, string][]; env?: Record<string, string>; piped?: boolean } = {}): Promise<{ code: number; out: string; err: string }> {
  const child = spawn(process.execPath, [...(options.piped ? [] : ['--import', terminal]), join(import.meta.dirname, '../src/cli.ts'), ...args], {
    cwd: home,
    env: { PATH: `${join(home, 'bin')}${delimiter}${process.env.PATH}`, HOME: home, USERPROFILE: home, TMPDIR: home, XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'), NO_UPDATE_NOTIFIER: '1', ...options.env },
    stdio: 'pipe',
  })
  let out = ''
  let err = ''
  let seen = 0
  const answers = [...(options.answers ?? [])]
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => {
    err += d
    const next = answers[0]
    if (!next || !next[0].test(err.slice(seen))) return
    seen = err.length
    answers.shift()
    child.stdin.write(`${next[1]}\n`)
    if (!answers.length) child.stdin.end()
  })
  const timer = setTimeout(() => child.kill(), 10_000)
  return new Promise((resolve) =>
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, out, err })
    }),
  )
}

/** Stands in for the program that opens a browser, and notes the address. */
function opener(then: string) {
  for (const name of ['xdg-open', 'open']) {
    writeFileSync(join(home, 'bin', name), `#!/bin/sh\necho "$1" > "${join(home, 'opened')}"\n${then}\n`)
    chmodSync(join(home, 'bin', name), 0o755)
  }
}
// Windows opens an address with a part of the system that a test cannot replace.
const skip = process.platform === 'win32'

test('open starts the browser and ends well, also when the browser stays', { skip }, async () => {
  umbJson({ local: origin })
  for (const then of ['exit 0', 'exec sleep 5']) {
    opener(then)
    const started = Date.now()
    const result = await umb(['open'])
    assert.deepEqual([result.code, result.out, result.err], [0, `${origin}/umbraco\n`, ''])
    assert.equal(readFileSync(join(home, 'opened'), 'utf8'), `${origin}/umbraco\n`)
    assert.ok(Date.now() - started < 4500)
  }
})

test('open says so when no browser opens', { skip }, async () => {
  umbJson({ local: origin })
  opener('exit 3')
  const result = await umb(['open'])
  assert.equal(result.code, 0)
  assert.match(result.err, /No browser opened/)
})

test('an agent with a terminal opens nothing and cannot raise its access', { skip }, async () => {
  umbJson({ local: origin })
  writeFileSync(join(home, 'config/umb/credentials.json'), JSON.stringify({ [origin]: { clientId: 'x', clientSecret: 'y', access: 'read' } }))
  opener('exit 0')
  const env = { CLAUDECODE: '1' }
  assert.equal((await umb(['open'], { env })).out, `${origin}/umbraco\n`)
  assert.ok(!existsSync(join(home, 'opened')))
  const raised = await umb(['access', 'admin'], { env, answers: [[/Type yes/, 'yes']] })
  assert.equal(raised.code, 3)
  assert.match(readFileSync(join(home, 'config/umb/credentials.json'), 'utf8'), /"access":"read"/)
})

const signIn: [RegExp, string][] = [
  [/Client id/, 'agent'],
  [/Client secret/, 'secret'],
  [/API key/, ''],
  [/Access for agents/, ''],
]

test('login keeps the name of a site that is in umb.json already', async () => {
  umbJson({ dev: origin })
  const result = await umb(['login', origin], { answers: signIn })
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(sites(), { dev: origin })
})

test('login suggests a free name, and takes over a name only after a yes', async () => {
  const other = 'http://localhost:1'
  umbJson({ local: other })
  assert.equal((await umb(['login', origin], { answers: [...signIn, [/Name for this site/, '']] })).code, 0)
  assert.deepEqual(sites(), { local: other, '127.0.0.1': origin })

  umbJson({ local: other })
  await umb(['login', origin], { answers: [...signIn, [/Name for this site/, 'local'], [/Use the name/, 'n'], [/Another name/, 'second']] })
  assert.deepEqual(sites(), { local: other, second: origin })

  umbJson({ local: other })
  await umb(['login', origin], { answers: [...signIn, [/Name for this site/, 'local'], [/Use the name/, 'y']] })
  assert.deepEqual(sites(), { local: origin })
})

test('a sign-in from the menu in the home folder becomes the choice there, without an umb.json', async () => {
  writeFileSync(join(home, 'config/umb/credentials.json'), JSON.stringify({ 'http://localhost:1': { clientId: 'x', clientSecret: 'y' } }))
  const used = await umb(['use'], { answers: [[/Sign in to another site/, '\u001b[B'], [/Site address/, origin], ...signIn] })
  assert.equal(used.code, 0, used.err)
  assert.ok(!existsSync(join(home, 'umb.json')))
  assert.equal((await umb(['open'], { env: { PATH: '' } })).out, `${origin}/umbraco\n`)
})

const signedIn = () => ({ UMBRACO_BASE_URL: origin, UMBRACO_CLIENT_ID: 'x', UMBRACO_CLIENT_SECRET: 's', PAGER: 'cat' })

test('api lines up its groups in as many columns as fit, and gives an agent one line for each API', async () => {
  const wide = stripVTControlCharacters((await umb(['api'], { env: { ...signedIn(), COLUMNS: '100' } })).out).split('\n')
  assert.match(wide[wide.indexOf('management') + 1]!, /^  Culture +1 {4}\S.* +\d+ {4}\S.* +\d+$/)
  assert.ok(wide.includes('delivery'))
  assert.ok(Math.max(...wide.map((l) => l.length)) <= 100)

  const narrow = stripVTControlCharacters((await umb(['api'], { env: { ...signedIn(), COLUMNS: '45' } })).out).split('\n')
  assert.match(narrow[narrow.indexOf('management') + 1]!, /^  Culture +1$/)
  assert.match(narrow[narrow.indexOf('management') + 2]!, /^  Data Type +\d+$/)

  const agent = await umb(['api'], { env: signedIn(), piped: true })
  assert.match(agent.out, /^management: Culture \(1\), Data Type \(\d+\), .*\ndelivery: Content \(\d+\), Media \(\d+\)$/m)
})

test('help for an operation puts the fields of a long body on lines of their own', async () => {
  const help = async (columns: string) => (await umb(['api', 'PostDocument', '--help'], { env: { ...signedIn(), COLUMNS: columns } })).out
  assert.match(await help('80'), /^  \{\n(    .*\n)*    documentType: \{ id: uuid \}\n(    .*\n)*    values: \[\n      \{\n        culture\?: string \| null\n(        .*\n)*      \}\n    \]\n(    .*\n)*  \}$/m)
  assert.match(await help('1000'), /^  \{ .*documentType: \{ id: uuid \}, .*values: \[\{ .* \}\].* \}$/m)
})
