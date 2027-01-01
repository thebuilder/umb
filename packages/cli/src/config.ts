import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { type Access, lower, parseAccess } from './access.ts'
import { CliError, Exit } from './errors.ts'

export interface Credentials {
  clientId: string
  clientSecret: string
  /** The Delivery API key, for previews and private sites. */
  apiKey?: string
  access?: Access
}

export interface Site {
  /** The name in umb.json, or the host. */
  name: string
  origin: string
  credentials?: Credentials
  /** The credentials come from the environment, so nothing saved applies to them. */
  fromEnv?: boolean
  /** The person switched to it with "umb use", away from the project's default. */
  switched?: boolean
  access: Access
}

interface ProjectFile {
  default?: string
  sites?: Record<string, string>
}

export const projectFileName = 'umb.json'

const env = (name: string) => process.env[name]?.trim() || undefined

const userDir = (xdg: string, fallback: string) =>
  join(env(xdg) ?? (process.platform === 'win32' ? (env('LOCALAPPDATA') ?? homedir()) : join(homedir(), fallback)), 'umb')

export const cacheDir = () => userDir('XDG_CACHE_HOME', '.cache')
const configFile = (name: string) => join(userDir('XDG_CONFIG_HOME', '.config'), name)
const credentialsPath = () => configFile('credentials.json')
/** The site a person switched to, by the path of the project's umb.json. For the home folder it is an address. */
const choicesPath = () => configFile('choices.json')

/** Writes a file only this user can read. */
export function writePrivate(path: string, content: string | Uint8Array) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}`
  writeFileSync(temporary, content, { mode: 0o600 })
  chmodSync(temporary, 0o600)
  for (let left = 50; ; left--) {
    try {
      return renameSync(temporary, path)
    } catch (error) {
      // Windows does not replace a file while another umb reads it, which takes a moment.
      if (left && /^(EPERM|EACCES|EBUSY)$/.test((error as NodeJS.ErrnoException).code ?? '')) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
        continue
      }
      rmSync(temporary, { force: true })
      throw error
    }
  }
}

/** Keeps something for the next command. That works without it too, so a folder that cannot be written is no error. */
export function writeCache(path: string, content: string | Uint8Array) {
  try {
    writePrivate(path, content)
  } catch {
    // The next command fetches it again.
  }
}

/** This machine. A name such as 127.example.com is not. */
export const isLoopback = (origin: string) => {
  const { hostname } = new URL(origin)
  return hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]' || /^127(\.\d+){3}$/.test(hostname)
}

export function parseOrigin(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : undefined
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password) {
    throw new CliError(`"${value}" is not a site address. Use for example https://localhost:44300.`)
  }
  if (url.protocol === 'http:' && !isLoopback(url.origin)) {
    throw new CliError(`Use https for ${url.host}. Plain http is only for local sites, because it would expose the credentials.`)
  }
  return url.origin
}

function findUp(name: string): string | undefined {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, name))) return join(dir, name)
    if (dirname(dir) === dir) return undefined
  }
}

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback
  let value: unknown
  try {
    value = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new CliError(`${path} is not valid JSON.`)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CliError(`${path} does not hold a JSON object.`)
  return value as T
}

export function readProject(): { path?: string; file: ProjectFile } {
  const path = findUp(projectFileName)
  return { path, file: path ? readJson<ProjectFile>(path, {}) : {} }
}

/** The name of the site with this address. An address it cannot read belongs to another site, and is reported when that one is used. */
const siteNamed = (sites: Record<string, string>, origin: string) => Object.keys(sites).find((n) => URL.canParse(sites[n]!) && new URL(sites[n]!).origin === origin)

export const projectSite = (origin: string) => siteNamed(readProject().file.sites ?? {}, origin)

/** The project's own site: the default, or the only one. */
const defaultName = ({ default: name, sites = {} }: ProjectFile) => (name && sites[name] ? name : Object.keys(sites).length === 1 ? Object.keys(sites)[0] : undefined)

/** Set by coding agents in the commands they run. Variables that an editor also sets in a person's terminal are left out. */
const agentVariables = ['AI_AGENT', 'CLAUDECODE', 'CODEX_SANDBOX', 'CODEX_CI', 'CODEX_THREAD_ID', 'CURSOR_AGENT', 'GEMINI_CLI', 'ANTIGRAVITY_AGENT', 'AUGMENT_AGENT', 'OPENCODE', 'COPILOT_CLI', 'COPILOT_AGENT_SESSION_ID']

export const isAgent = () => agentVariables.some(env)

/** Somebody at a terminal who can answer a question. An agent can have a terminal too. */
export const isPerson = () => Boolean(process.stdin.isTTY && process.stderr.isTTY) && !isAgent()

/** The choices are only a preference, so a file that cannot be read counts as none. */
function choices(): Record<string, string> {
  try {
    return readJson<Record<string, string>>(choicesPath(), {})
  } catch {
    return {}
  }
}

/** What "umb use" saved for this project, if that site is still in umb.json. */
function choice(): string | undefined {
  const { path, file } = readProject()
  const name = path && choices()[path]
  return name && file.sites?.[name] ? name : undefined
}

/** Remembers a site for this person in this project. The default needs no note, so it follows umb.json again. */
export function saveChoice(name: string) {
  const { path, file } = readProject()
  if (!path) return
  const all = choices()
  if (name === defaultName(file)) delete all[path]
  else all[path] = name
  writePrivate(choicesPath(), `${JSON.stringify(all, null, 2)}\n`)
}

/** The home folder without an umb.json. One there would count for every project below it, so a choice is kept apart. */
export const inHomeFolder = () => process.cwd() === homedir() && !readProject().path

/** The address a person chose in the home folder, while they are signed in to it. */
export function homeChoice(): string | undefined {
  const origin = inHomeFolder() ? choices()[homedir()] : undefined
  return origin && readCredentials()[origin] ? origin : undefined
}

export const saveHomeChoice = (origin: string) => writePrivate(choicesPath(), `${JSON.stringify({ ...choices(), [homedir()]: origin }, null, 2)}\n`)

export interface ProjectSite {
  name: string
  address: string
  isDefault: boolean
  signedIn: boolean
}

export function projectSites(): ProjectSite[] {
  const { file } = readProject()
  const saved = readCredentials()
  return Object.entries(file.sites ?? {}).map(([name, address]) => ({ name, address, isDefault: name === defaultName(file), signedIn: URL.canParse(address) && Boolean(saved[new URL(address).origin]) }))
}

/** Adds a site to the nearest umb.json, or to a new one in this directory. Holds addresses, never secrets. */
export function addToProject(name: string, origin: string): string {
  const { path, file } = readProject()
  const target = path ?? join(process.cwd(), projectFileName)
  const next = { default: file.default ?? name, sites: { ...file.sites, [name]: origin } }
  writeFileSync(target, `${JSON.stringify(next, null, 2)}\n`)
  return target
}

export const readCredentials = () => readJson<Record<string, Credentials>>(credentialsPath(), {})

export function saveCredentials(origin: string, credentials: Credentials | undefined): string {
  const all = readCredentials()
  if (credentials) all[origin] = credentials
  else delete all[origin]
  writePrivate(credentialsPath(), `${JSON.stringify(all, null, 2)}\n`)
  return credentialsPath()
}

/** The first https address (or http) in the project's launchSettings.json, as a suggestion. */
export function suggestedOrigin(): string | undefined {
  const path = findUp(join('Properties', 'launchSettings.json'))
  if (!path) return undefined
  const urls = [...readFileSync(path, 'utf8').matchAll(/"applicationUrl"\s*:\s*"([^"]+)"/g)].flatMap((m) => m[1]!.split(';'))
  return (urls.find((u) => u.startsWith('https:')) ?? urls[0])?.replace(/\/$/, '')
}

/** Local sites can be rebuilt, so they start with delete. Everything else starts read-only. */
export const defaultAccess = (origin: string): Access => (isLoopback(origin) ? 'delete' : 'read')

/** Nothing says which site to use. A person can pick one, see choose.ts. */
export class NoSite extends CliError {}

/**
 * Picks the site: --site, then UMBRACO_BASE_URL, then what a person chose with "umb use", then the default in umb.json.
 * An agent never gets the person's choice, so switching to live does not move the agent there. Credentials belong to an
 * address, so a changed umb.json cannot send them to another host.
 */
export function resolveSite(requested?: string): Site {
  const { file } = readProject()
  const sites = file.sites ?? {}
  const envOrigin = env('UMBRACO_BASE_URL')
  let origin: string
  let switched = false
  if (requested) {
    if (!sites[requested] && !requested.includes('://')) {
      throw new CliError(`No site "${requested}" in ${projectFileName}. Known sites: ${Object.keys(sites).join(', ') || 'none'}.`)
    }
    origin = parseOrigin(sites[requested] ?? requested)
  } else if (envOrigin) {
    origin = parseOrigin(envOrigin)
  } else {
    const name = (isPerson() ? choice() : undefined) ?? defaultName(file)
    const atHome = isPerson() ? homeChoice() : undefined
    if (!name && !atHome) {
      if (Object.keys(sites).length) throw new NoSite(`${projectFileName} has several sites and no default. Name one with --site: ${Object.keys(sites).join(', ')}.`)
      const login = `umb login${suggestedOrigin() ? ` ${suggestedOrigin()}` : ''}`
      throw new NoSite(
        isPerson()
          ? `No Umbraco site is set up here. Sign in with "${login}".`
          : `No Umbraco site is set up here. Ask the person to run "${login}" in their own terminal, or set UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET.`,
        Exit.auth,
        { askPerson: [login] },
      )
    }
    // In the home folder nothing else shows which site it is, so the command says it.
    switched = Boolean(atHome) || name !== defaultName(file)
    origin = parseOrigin(name ? sites[name]! : atHome!)
  }

  const clientId = env('UMBRACO_CLIENT_ID')
  const clientSecret = env('UMBRACO_CLIENT_SECRET')
  const fromEnv = Boolean(envOrigin && clientId && clientSecret && parseOrigin(envOrigin) === origin)
  const saved = readCredentials()[origin]
  const credentials: Credentials | undefined = fromEnv ? { clientId: clientId!, clientSecret: clientSecret!, apiKey: env('UMBRACO_API_KEY') ?? saved?.apiKey } : saved
  const access = credentials?.access ?? defaultAccess(origin)
  const envAccess = env('UMBRACO_ACCESS') ? parseAccess(env('UMBRACO_ACCESS')!) : undefined
  return {
    name: siteNamed(sites, origin) ?? new URL(origin).host,
    origin,
    credentials,
    fromEnv,
    switched,
    // Next to saved credentials the variable can only lower what the person chose with "umb access".
    access: envAccess ? (fromEnv ? envAccess : lower(envAccess, access)) : access,
  }
}
