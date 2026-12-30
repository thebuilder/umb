import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

// One server is both the site and the npm registry.
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
let server: http.Server
let origin: string
let home: string
let status = 'Run'
let refused = false
let latest = version
let asked = 0

before(async () => {
  server = http.createServer((request, response) => {
    const path = request.url!.replace('/umbraco/management/api/v1/', '')
    const send = (code: number, data?: unknown) => response.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data ?? {}))
    if (/^\/@thebuilder%2fumb\/latest$/i.test(path)) {
      asked++
      return send(200, { version: latest })
    }
    if (path === 'server/status') return send(200, { serverStatus: status })
    if (path === 'security/back-office/token') return refused ? send(400, { error_description: 'The credentials are invalid.' }) : send(200, { access_token: 't', expires_in: 300 })
    if (path === 'user/current') return send(200, { name: 'Agent', isAdmin: false, allowedSections: [] })
    if (path === 'server/information') return send(200, { version: '18.4.0', runtimeMode: 'Production' })
    send(path.startsWith('/umbraco/delivery/') ? 401 : 404)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => server.close())
beforeEach(() => {
  status = 'Run'
  refused = false
  latest = version
  asked = 0
  home = mkdtempSync(join(tmpdir(), 'umb-doctor-'))
  mkdirSync(join(home, 'config/umb'), { recursive: true })
  writeFileSync(join(home, 'umb.json'), JSON.stringify({ default: 'local', sites: { local: origin } }))
  signIn({})
})
const signIn = (more: object) => writeFileSync(join(home, 'config/umb/credentials.json'), JSON.stringify({ [origin]: { clientId: 'x', clientSecret: 'very-secret', ...more } }))

const terminal = `data:text/javascript,${encodeURIComponent('for (const s of [process.stdin, process.stdout, process.stderr]) s.isTTY = true')}`
function umb(args: string[], options: { person?: boolean; env?: Record<string, string> } = {}): Promise<{ code: number; out: string; err: string }> {
  const child = spawn(process.execPath, [...(options.person ? ['--import', terminal] : []), join(import.meta.dirname, '../src/cli.ts'), ...args], {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: home, XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'), npm_config_registry: origin, ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (err += d))
  return new Promise((resolve) => child.on('close', (code) => resolve({ code: code ?? -1, out, err })))
}
const doctor = async (options?: Parameters<typeof umb>[1]) => {
  const result = await umb(['doctor', '--json'], options)
  const { ok, checks } = JSON.parse(result.out) as { ok: boolean; checks: { check: string; status: string; detail: string; fix?: string }[] }
  return { ...result, ok, of: (name: string) => checks.find((c) => c.check === name), problems: checks.filter((c) => c.status === 'problem').map((c) => c.check) }
}

test('a working setup has no problems', async () => {
  const { code, ok, of } = await doctor()
  assert.equal(code, 0)
  assert.equal(ok, true)
  assert.match(of('Site')!.detail, /^local .*the default in umb\.json$/)
  assert.equal(of('Sign-in')!.detail, 'Agent')
  assert.equal(of('Delivery API')!.status, 'note')
})

test('a rejected secret is found although an older token still works, and is never printed', async () => {
  await umb(['doctor'])
  refused = true
  const { code, of, out } = await doctor()
  assert.equal(code, 1)
  assert.match(of('Sign-in')!.detail, /The credentials are invalid/)
  assert.match(of('Sign-in')!.fix!, /umb login/)
  assert.ok(!out.includes('very-secret'))
})

test('it says what is wrong with the site', async () => {
  status = 'Upgrade'
  assert.deepEqual((await doctor()).problems, ['Address'])
  writeFileSync(join(home, 'umb.json'), JSON.stringify({ default: 'local', sites: { local: 'http://127.0.0.1:1' } }))
  assert.match((await doctor()).of('Address')!.detail, /nothing is listening/)
  writeFileSync(join(home, 'umb.json'), '{')
  assert.ok((await doctor()).problems.includes('umb.json'))
  writeFileSync(join(home, 'umb.json'), JSON.stringify({ default: 'test', sites: { local: origin } }))
  assert.match((await doctor()).of('umb.json')!.detail, /"test", which is not one of its sites/)
})

test('it finds half of the environment, and an API key that is refused', async () => {
  const { of } = await doctor({ env: { UMBRACO_CLIENT_ID: 'x' } })
  assert.match(of('Environment')!.detail, /UMBRACO_BASE_URL and UMBRACO_CLIENT_SECRET are not set/)
  signIn({ apiKey: 'wrong' })
  assert.deepEqual((await doctor()).problems, ['Delivery API'])
})

test('a file that is broken is named, and the other checks go on', async () => {
  const credentials = join(home, 'config/umb/credentials.json')
  for (const text of ['{', 'null']) {
    writeFileSync(credentials, text)
    const { of, problems } = await doctor()
    assert.deepEqual(problems, ['Credentials'])
    assert.ok(of('Credentials')!.detail.includes(credentials))
    assert.ok(of('umb'))
  }
  signIn({})
  writeFileSync(join(home, 'umb.json'), 'null')
  assert.ok((await doctor()).problems.includes('umb.json'))
})

test('a cache that cannot be written does not stop a command', async () => {
  writeFileSync(join(home, 'cache'), 'not a folder')
  assert.deepEqual((await doctor()).problems, [])
})

/** The check runs on its own after the command, so wait for what it writes. */
async function checked() {
  for (let i = 0; i < 100; i++) {
    const file = join(home, 'cache/umb/update.json')
    if (existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).latest) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail('npm was not asked')
}

test('a person hears about a new version once a day', async () => {
  latest = '99.0.0'
  assert.doesNotMatch((await umb(['help'], { person: true })).err, /99\.0\.0/)
  await checked()
  const told = await umb(['help'], { person: true })
  assert.match(told.err, /umb 99\.0\.0 is out.*npm install --global @thebuilder\/umb/)
  assert.doesNotMatch((await umb(['help'], { person: true })).err, /99\.0\.0/)
  assert.equal(asked, 1)
})

test('an agent, CI and somebody who turned it off hear nothing, and npm is not asked', async () => {
  mkdirSync(join(home, 'cache/umb'), { recursive: true })
  writeFileSync(join(home, 'cache/umb/update.json'), JSON.stringify({ latest: '99.0.0' }))
  assert.equal((await umb(['help'])).err, '')
  for (const name of ['CLAUDECODE', 'CI', 'NO_UPDATE_NOTIFIER']) assert.equal((await umb(['help'], { person: true, env: { [name]: '1' } })).err, '', name)
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'cache/umb/update.json'), 'utf8')), { latest: '99.0.0' })
  assert.equal(asked, 0)
})

test('a broken note about versions is written again', async () => {
  latest = '99.0.0'
  mkdirSync(join(home, 'cache/umb'), { recursive: true })
  writeFileSync(join(home, 'cache/umb/update.json'), 'null')
  await umb(['help'], { person: true })
  await checked()
})

test('a registry that never finishes its answer does not hold doctor up', async () => {
  const slow = http.createServer((_, response) => {
    response.writeHead(200)
    const drip = setInterval(() => response.write(' '), 200)
    response.on('close', () => clearInterval(drip))
  })
  await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve))
  const started = Date.now()
  const { code } = await doctor({ env: { npm_config_registry: `http://127.0.0.1:${(slow.address() as { port: number }).port}` } })
  slow.closeAllConnections()
  slow.close()
  assert.equal(code, 0)
  assert.ok(Date.now() - started < 8000)
})

test('an older version on npm is not news', async () => {
  mkdirSync(join(home, 'cache/umb'), { recursive: true })
  writeFileSync(join(home, 'cache/umb/update.json'), JSON.stringify({ latest: '0.0.9', checked: Date.now() }))
  assert.equal((await umb(['help'], { person: true })).err, '')
})

test('it finds a skill from another version, in the project or for the user', async () => {
  // The skill is optional, so nothing is said without one.
  assert.equal((await doctor()).of('Agent skill'), undefined)
  const place = (folder: string, text: string) => {
    mkdirSync(join(folder, '.agents/skills/umb'), { recursive: true })
    writeFileSync(join(folder, '.agents/skills/umb/SKILL.md'), text)
  }
  // On Windows a checkout has \r\n already.
  const current = readFileSync(new URL('../skills/umb/SKILL.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  place(home, current.replaceAll('\n', '\r\n'))
  assert.equal((await doctor()).of('Agent skill')!.status, 'ok')
  place(home, current.replace('umb api', 'umb call'))
  assert.equal((await doctor()).of('Agent skill')!.fix, 'npx skills update umb --global')
  const user = mkdtempSync(join(tmpdir(), 'umb-user-'))
  const { code, of } = await doctor({ env: { HOME: user, USERPROFILE: user } })
  assert.equal(code, 0)
  assert.equal(of('Agent skill')!.status, 'note')
  assert.equal(of('Agent skill')!.fix, 'npx skills update umb')
})

test('it finds the skill under the name it had before', async () => {
  const user = mkdtempSync(join(tmpdir(), 'umb-user-'))
  const folder = join(user, '.agents/skills/umbraco-cli')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), 'old')
  const { checks } = JSON.parse((await umb(['doctor', '--json'], { env: { HOME: user, USERPROFILE: user } })).out)
  const old = checks.find((c: { detail: string }) => c.detail.includes('umbraco-cli'))
  assert.equal(old.fix, 'npx skills remove umbraco-cli --global && npx skills add thebuilder/umb --global')
})
