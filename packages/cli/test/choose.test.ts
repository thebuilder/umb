import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

// Two sites that answer "umb tree" with their own name, so the output says which one was asked.
const servers: http.Server[] = []
const origins: Record<string, string> = {}
let home: string
let project: string

before(async () => {
  for (const name of ['local', 'live']) {
    const server = http.createServer((request, response) => {
      const data = request.url!.includes('/token') ? { access_token: 't', expires_in: 300 } : { total: 1, items: [{ id: 'a', hasChildren: false, variants: [{ name: `Home of ${name}`, culture: null, state: 'Published' }] }] }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origins[name] = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    servers.push(server)
  }
})
after(() => servers.forEach((s) => s.close()))
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'umb-choose-')))
  project = join(home, 'project')
  mkdirSync(join(home, 'config/umb'), { recursive: true })
  mkdirSync(project)
  const key = { clientId: 'umbraco-back-office-x', clientSecret: 'y' }
  writeFileSync(join(home, 'config/umb/credentials.json'), JSON.stringify({ [origins.local!]: key, [origins.live!]: key }))
})

const umbJson = (file: object) => writeFileSync(join(project, 'umb.json'), JSON.stringify(file))
const both = () => ({ default: 'local', sites: { local: origins.local, live: origins.live } })

// The streams say they are a terminal. Keys are sent when the menu is there.
const terminal = `data:text/javascript,${encodeURIComponent('for (const s of [process.stdin, process.stdout, process.stderr]) s.isTTY = true; process.stdin.setRawMode = () => process.stdin')}`

function umb(args: string[], options: { person?: boolean; keys?: string; env?: Record<string, string>; cwd?: string } = {}): Promise<{ code: number; out: string; err: string }> {
  const child = spawn(process.execPath, [...(options.person ? ['--import', terminal] : []), join(import.meta.dirname, '../src/cli.ts'), ...args], {
    cwd: options.cwd ?? project,
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: home, XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'), NO_UPDATE_NOTIFIER: '1', ...options.env },
    stdio: 'pipe',
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => {
    err += d
    if (options.keys !== undefined && err.includes('Sign in to another site')) {
      child.stdin.end(options.keys)
      options.keys = undefined
    }
  })
  // A menu nobody answers would wait for ever.
  const timer = setTimeout(() => child.kill(), 10_000)
  return new Promise((resolve) =>
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, out, err })
    }),
  )
}
const down = '\u001b[B'

test('umb use switches the person and not the agent', async () => {
  umbJson(both())
  const used = await umb(['use', 'live'], { person: true })
  assert.equal(used.code, 0, used.err)
  assert.match(used.out, /Using live .*Agents stay on local/)

  const person = await umb(['tree'], { person: true })
  assert.match(person.out, /Home of live/)
  assert.match(person.err, /Using live/)
  // An agent without a terminal, and one with a terminal.
  assert.match((await umb(['tree'])).out, /Home of local/)
  const agent = await umb(['tree'], { person: true, env: { CLAUDECODE: '1' } })
  assert.match(agent.out, /Home of local/)
  assert.doesNotMatch(agent.err, /Using/)
  assert.deepEqual(JSON.parse(readFileSync(join(project, 'umb.json'), 'utf8')), both())
})

test('--site and the environment win over umb use, and the default undoes it', async () => {
  umbJson(both())
  await umb(['use', 'live'], { person: true })
  assert.match((await umb(['tree', '--site', 'local'], { person: true })).out, /Home of local/)
  assert.match((await umb(['tree'], { person: true, env: { UMBRACO_BASE_URL: origins.local! } })).out, /Home of local/)
  await umb(['use', 'local'], { person: true })
  const result = await umb(['tree'], { person: true })
  assert.match(result.out, /Home of local/)
  assert.doesNotMatch(result.err, /Using/)
})

test('a broken file of choices counts as no choice, and umb use repairs it', async () => {
  umbJson(both())
  writeFileSync(join(home, 'config/umb/choices.json'), '{"a')
  assert.match((await umb(['tree'], { person: true })).out, /Home of local/)
  assert.equal((await umb(['use', 'live'], { person: true })).code, 0)
  assert.match((await umb(['tree'], { person: true })).out, /Home of live/)
})

test('the choice belongs to one project, and ends when the site leaves umb.json', async () => {
  umbJson(both())
  await umb(['use', 'live'], { person: true })
  const other = join(home, 'other')
  mkdirSync(other)
  writeFileSync(join(other, 'umb.json'), JSON.stringify(both()))
  assert.match((await umb(['tree'], { person: true, cwd: other })).out, /Home of local/)
  umbJson({ default: 'local', sites: { local: origins.local } })
  assert.match((await umb(['tree'], { person: true })).out, /Home of local/)
})

test('umb use shows a menu that the arrow keys move in', async () => {
  umbJson(both())
  const result = await umb(['use'], { person: true, keys: `${down}\r` })
  assert.equal(result.code, 0, result.err)
  assert.match(result.out, /Using live/)
  assert.match((await umb(['tree'], { person: true })).out, /Home of live/)
})

test('escape in the menu changes nothing', async () => {
  umbJson(both())
  const result = await umb(['use'], { person: true, keys: '\u001b' })
  assert.equal(result.code, 2)
  assert.match(result.err, /Cancelled/)
  assert.match((await umb(['tree'], { person: true })).out, /Home of local/)
})

test('without umb.json a person picks a signed-in site, and it is saved for the project', async () => {
  const result = await umb(['tree'], { person: true, keys: `${down}\r` })
  assert.match(result.out, /Home of live/)
  assert.deepEqual(JSON.parse(readFileSync(join(project, 'umb.json'), 'utf8')), { default: 'local', sites: { local: origins.live } })
  assert.match((await umb(['tree'])).out, /Home of live/)
})

test('in the home folder the pick is kept there, and not for the folders below', async () => {
  const first = await umb(['tree'], { person: true, keys: `${down}\r`, cwd: home })
  assert.match(first.out, /Home of live/)
  const second = await umb(['tree'], { person: true, cwd: home })
  assert.match(second.out, /Home of live/, second.err)
  assert.match(second.err, /Using 127\.0\.0\.1:\d+/)

  // A project below still asks, and nothing was written that it or an agent would follow.
  assert.ok(!existsSync(join(home, 'umb.json')))
  assert.match((await umb(['tree'], { person: true, keys: '\u001b' })).err, /Which one is this project for/)
  assert.equal((await umb(['tree'], { cwd: home })).code, 3)
  assert.equal((await umb(['tree'], { person: true, env: { CLAUDECODE: '1' }, cwd: home })).code, 3)
})

test('umb use in the home folder sticks, and asks again when it is run again', async () => {
  assert.match((await umb(['use'], { person: true, keys: `${down}\r`, cwd: home })).out, new RegExp(`Using .*${origins.live}`))
  assert.match((await umb(['tree'], { person: true, cwd: home })).out, /Home of live/)
  // The menu starts at the site in use, so one step up is the other one.
  assert.match((await umb(['use'], { person: true, keys: '\u001b[A\r', cwd: home })).out, new RegExp(`Using .*${origins.local}`))
  assert.match((await umb(['tree'], { person: true, cwd: home })).out, /Home of local/)
})

test('umb use takes an address in the home folder, and refuses one without a sign-in', async () => {
  assert.equal((await umb(['use', new URL(origins.live!).host], { person: true, cwd: home })).code, 0)
  assert.match((await umb(['tree'], { person: true, cwd: home })).out, /Home of live/)
  assert.equal((await umb(['use', `${origins.local}/`], { person: true, cwd: home })).code, 0)
  assert.match((await umb(['tree'], { person: true, cwd: home })).out, /Home of local/)
  const refused = await umb(['use', 'https://cms.example.com'], { person: true, cwd: home })
  assert.equal(refused.code, 2)
  assert.match(refused.err, /not signed in to "https:\/\/cms\.example\.com"/)
  assert.match((await umb(['tree'], { person: true, cwd: home })).out, /Home of local/)
})

test('the choice in the home folder ends when the person signs out of that site', async () => {
  await umb(['use', origins.live!], { person: true, cwd: home })
  assert.equal((await umb(['logout'], { person: true, cwd: home })).code, 0)
  const result = await umb(['tree'], { person: true, keys: '\r', cwd: home })
  assert.match(result.err, /Which site/)
  assert.match(result.out, /Home of local/)
})

test('several sites without a default: a person is asked, an agent is told the names', async () => {
  umbJson({ sites: both().sites })
  const agent = await umb(['tree'])
  assert.equal(agent.code, 2)
  assert.match(agent.err, /--site: local, live/)
  assert.match((await umb(['tree'], { person: true, keys: `${down}\r` })).out, /Home of live/)
  assert.match((await umb(['tree'], { person: true })).out, /Home of live/)
})

test('an agent gets no menu and cannot switch the person', async () => {
  const lost = await umb(['tree'], { person: true, env: { CODEX_CI: '1' } })
  assert.equal(lost.code, 3)
  assert.match(lost.err, /Ask the person to run/)
  umbJson(both())
  const refused = await umb(['use', 'live'])
  assert.equal(refused.code, 2)
  assert.match(refused.err, /Add --site live/)
  assert.match((await umb(['tree'], { person: true })).out, /Home of local/)
})
