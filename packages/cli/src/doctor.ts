import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { loadCatalog } from './catalog.ts'
import { Client, managementApi } from './client.ts'
import { isPerson, parseOrigin, readCredentials, readProject, resolveSite, type Site } from './config.ts'
import { Exit } from './errors.ts'
import { type OutputOptions, print } from './output.ts'
import { bold, clean, dim } from './style.ts'
import { installCommand, isNewer, latestVersion } from './update.ts'

interface Check {
  check: string
  /** A note is fine as it is, and good to know. */
  status: 'ok' | 'note' | 'problem'
  detail: string
  fix?: string
}

const set = (name: string) => Boolean(process.env[name]?.trim())

/** The skill's name before 0.6.0. "skills update" does not follow a rename. */
const oldSkill = 'umbraco-cli'

/** The agent skill where skills.sh puts it, if somebody installed it. It is optional, so nothing asks for it: in this project, in a folder above it, or for this user. */
function installedSkills(): { name: string; path: string; global: boolean }[] {
  const folders = [homedir()]
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (!folders.includes(dir)) folders.unshift(dir)
    if (dirname(dir) === dir) break
  }
  const found = folders.flatMap((folder) => ['.agents', '.claude'].flatMap((agent) => ['umb', oldSkill].map((name) => ({ name, path: join(folder, agent, `skills/${name}/SKILL.md`), global: folder === homedir() })))).filter((s) => existsSync(s.path))
  // One is often a link to the other.
  const real = found.map((s) => realpathSync(s.path))
  return found.filter((_, i) => real.indexOf(real[i]!) === i)
}

/** Every part of the setup, also after one of them fails. Changes nothing on the site. */
export async function doctor(requested: string | undefined, installed: { version: string; browse?: string; skill: string }, options: OutputOptions) {
  const checks: Check[] = []
  const add = (check: string, status: Check['status'], detail: string, fix?: string) => void checks.push({ check, status, detail, ...(fix ? { fix } : {}) })
  /** Runs one check. What goes wrong in it is its result. */
  const attempt = async <T>(check: string, work: () => T | Promise<T>, fix?: string): Promise<T | undefined> => {
    try {
      return await work()
    } catch (error) {
      add(check, 'problem', (error as Error).message, fix)
      return undefined
    }
  }
  const newest = latestVersion()

  await attempt('umb.json', () => {
    const { path, file } = readProject()
    if (!path) return add('umb.json', 'note', 'none in this folder or above it')
    const names = Object.keys(file.sites ?? {})
    if (file.default && !file.sites?.[file.default]) return add('umb.json', 'problem', `${path} has the default "${file.default}", which is not one of its sites: ${names.join(', ') || 'none'}`, 'Change the default in umb.json.')
    for (const address of Object.values(file.sites ?? {})) parseOrigin(address)
    add('umb.json', 'ok', `${path}, with ${names.join(', ') || 'no sites'}`)
  }, 'Correct umb.json.')

  const [id, secret, address] = ['UMBRACO_CLIENT_ID', 'UMBRACO_CLIENT_SECRET', 'UMBRACO_BASE_URL'].map(set)
  if (id || secret) {
    const missing = [!address && 'UMBRACO_BASE_URL', !id && 'UMBRACO_CLIENT_ID', !secret && 'UMBRACO_CLIENT_SECRET'].filter(Boolean)
    if (missing.length) add('Environment', 'problem', `${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} not set, so the other UMBRACO_ variables are not used to sign in`, 'Set all three, or none.')
    else add('Environment', 'ok', 'UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET are set')
  }

  const saved = await attempt('Credentials', readCredentials, 'Correct the file, or delete it and sign in again.')
  const site = saved && (await attempt('Site', () => resolveSite(requested)))
  if (site) {
    const from = requested ? 'from --site' : address ? 'from UMBRACO_BASE_URL' : site.switched ? 'from "umb use"' : 'the default in umb.json'
    add('Site', 'ok', `${site.name} (${site.origin}), ${from}`)
    await checkSite(site)
  }

  async function checkSite(site: Site) {
    const client = new Client(site, { quiet: true })
    const answers = await attempt('Address', async () => {
      const reply = await client.anonymous(`${managementApi}/server/status`)
      if (reply.status === 200 && reply.data?.serverStatus === 'Run') return true
      if (reply.status === 200 && reply.data?.serverStatus) add('Address', 'problem', `Umbraco answers, but its status is ${reply.data.serverStatus}`, 'Open the site in a browser and finish the installation or the upgrade.')
      else if (reply.status >= 300 && reply.status < 400) add('Address', 'problem', `it redirects to ${reply.headers.location}`, 'Use that address for the site.')
      else add('Address', 'problem', `it answers with ${reply.status} and not as Umbraco 17 or later`, 'Check the address, and that the Management API is not blocked.')
      return false
    }, 'Start the site, or correct its address in umb.json.')
    if (!answers) return
    add('Address', 'ok', 'Umbraco answers')

    const login = `umb login ${site.origin}`
    if (!site.credentials) return add('Sign-in', 'problem', 'nobody is signed in to this site here', isPerson() ? `Run "${login}".` : `Ask the person to run "${login}" in their own terminal. Do not ask for the secret in chat.`)
    // A token from before can outlive a secret that was removed.
    client.forgetToken()
    const user = await attempt('Sign-in', () => client.get('user/current'), site.fromEnv ? 'Check UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET.' : `Check the API user in Umbraco, then run "${login}" again.`)
    if (!user) return
    add('Sign-in', 'ok', `${user.name}${user.isAdmin ? ', an administrator' : ''}${site.fromEnv ? ', from the UMBRACO_ variables' : ''}`)
    add('Access', 'ok', `${site.access}${set('UMBRACO_ACCESS') ? ', with UMBRACO_ACCESS set' : ''}`)

    await attempt('Umbraco', async () => {
      const [server, catalog] = [await client.get('server/information'), await loadCatalog(client, true)]
      add('Umbraco', 'ok', `${server.version.split('+')[0]}, ${server.runtimeMode} mode. ${catalog.operations.length} operations, from ${catalog.source}`)
    })
    await attempt('Delivery API', async () => {
      const { status } = await client.request('GET', '/umbraco/delivery/api/v2/content', { query: { take: 1 }, tolerate: [401, 404] })
      if (status === 401 && site.credentials?.apiKey) add('Delivery API', 'problem', 'it refuses the API key', site.fromEnv ? 'Check UMBRACO_API_KEY.' : `Run "${login}" again with the right key.`)
      else if (status === 200) add('Delivery API', 'ok', 'on')
      else add('Delivery API', 'note', `${status === 401 ? 'private' : 'off'}. Only "umb delivery" needs it`)
    })
  }

  const latest = await newest
  if (latest && isNewer(latest, installed.version)) add('umb', 'note', `${installed.version}, and ${latest} is out`, installCommand(installed.browse !== undefined))
  else add('umb', 'ok', `${installed.version}${latest ? ', the newest' : ''}`)
  if (installed.browse === undefined) add('umb browse', 'note', 'not installed. It is optional, and for people')
  else if (installed.browse !== installed.version) add('umb browse', 'problem', `${installed.browse}, and umb is ${installed.version}`, installCommand(true))
  else if (Number.parseInt(process.versions.node, 10) < 24) add('umb browse', 'problem', `it needs Node.js 24, and this is ${process.version}`, 'Update Node.js.')
  else add('umb browse', 'ok', installed.browse)

  const plain = (text: string) => text.replaceAll('\r\n', '\n').trim()
  const skills = installedSkills()
  const outdated = skills.filter((s) => plain(readFileSync(s.path, 'utf8')) !== plain(installed.skill))
  for (const s of outdated) {
    const flag = s.global ? ' --global' : ''
    if (s.name === oldSkill) add('Agent skill', 'note', `${s.path} is from before umb got its name, so an agent can get old commands from it`, `npx skills remove ${oldSkill}${flag} && npx skills add thebuilder/umb${flag}`)
    else add('Agent skill', 'note', `${s.path} is not the one for umb ${installed.version}, so an agent can get old commands from it`, `npx skills update umb${flag}`)
  }
  if (skills.length && !outdated.length) add('Agent skill', 'ok', `fits umb ${installed.version}`)

  const problems = checks.filter((c) => c.status === 'problem').length
  print({ ok: problems === 0, checks }, options, () => {
    const marks = { ok: '✓', note: '·', problem: '✗' }
    const room = Math.max(...checks.map((c) => c.check.length))
    const lines = checks.flatMap(({ check, status, detail, fix }) => {
      const [first, ...rest] = clean(detail).split('\n')
      const line = `${marks[status]} ${check.padEnd(room)}  ${first}`
      return [status === 'problem' ? bold(line) : line, ...rest.map((l) => `${' '.repeat(room + 4)}${l}`), ...(fix ? [`${' '.repeat(room + 4)}${dim(`${status === 'problem' ? 'Fix' : 'To change it'}: ${clean(fix)}`)}`] : [])]
    })
    return [...lines, '', problems ? `${problems} ${problems === 1 ? 'problem' : 'problems'} found.` : 'Everything works.'].join('\n')
  })
  if (problems) process.exitCode = Exit.refused
}
