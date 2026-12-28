import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
const credentialsPath = () => join(userDir('XDG_CONFIG_HOME', '.config'), 'credentials.json')

/** Writes a file only this user can read. */
export function writePrivate(path: string, content: string | Uint8Array) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}`
  writeFileSync(temporary, content, { mode: 0o600 })
  chmodSync(temporary, 0o600)
  renameSync(temporary, path)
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
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    throw new CliError(`${path} is not valid JSON.`)
  }
}

export function readProject(): { path?: string; file: ProjectFile } {
  const path = findUp(projectFileName)
  return { path, file: path ? readJson<ProjectFile>(path, {}) : {} }
}

/** The name of the site with this address. An address it cannot read belongs to another site, and is reported when that one is used. */
const siteNamed = (sites: Record<string, string>, origin: string) => Object.keys(sites).find((n) => URL.canParse(sites[n]!) && new URL(sites[n]!).origin === origin)

export const projectSite = (origin: string) => siteNamed(readProject().file.sites ?? {}, origin)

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

/**
 * Picks the site: --site, then UMBRACO_BASE_URL, then the default in umb.json. Credentials belong to
 * an address, so a changed umb.json cannot send them to another host.
 */
export function resolveSite(requested?: string): Site {
  const { file } = readProject()
  const sites = file.sites ?? {}
  const envOrigin = env('UMBRACO_BASE_URL')
  let origin: string
  if (requested) {
    if (!sites[requested] && !requested.includes('://')) {
      throw new CliError(`No site "${requested}" in ${projectFileName}. Known sites: ${Object.keys(sites).join(', ') || 'none'}.`)
    }
    origin = parseOrigin(sites[requested] ?? requested)
  } else if (envOrigin) {
    origin = parseOrigin(envOrigin)
  } else {
    const address = sites[file.default ?? ''] ?? (Object.keys(sites).length === 1 ? Object.values(sites)[0] : undefined)
    if (!address) {
      const hint = suggestedOrigin()
      throw new CliError(
        `No Umbraco site is set up here. Ask the person to run "umb login${hint ? ` ${hint}` : ''}" in their own terminal, or set UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET.`,
        Exit.auth,
      )
    }
    origin = parseOrigin(address)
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
    // Next to saved credentials the variable can only lower what the person chose with "umb access".
    access: envAccess ? (fromEnv ? envAccess : lower(envAccess, access)) : access,
  }
}
