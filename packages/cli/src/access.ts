import { CliError } from './errors.ts'

/** Each level includes the ones before it. */
export const levels = ['read', 'write', 'delete', 'admin'] as const
export type Access = (typeof levels)[number]

export function parseAccess(value: string): Access {
  const level = levels.find((l) => l === value.trim().toLowerCase())
  if (!level) throw new CliError(`Unknown access level "${value}". Use one of: ${levels.join(', ')}.`)
  return level
}

export const allows = (granted: Access, needed: Access) => levels.indexOf(granted) >= levels.indexOf(needed)

export const lower = (a: Access, b: Access): Access => (allows(a, b) ? b : a)

/** Writes to these could hand out rights or change the installation itself. */
const adminResources = new Set(['user', 'user-group', 'security', 'install', 'upgrade', 'package', 'server', 'telemetry'])

/** These use POST or PUT to ask a question. They change nothing. */
const questions = /^(document|media|member|element)(\/[^/]+)?\/validate$|^dynamic-root\/query$|^template\/query\/execute$/

/** The access a request needs. Expects a path that `normalizePath` returned. */
export function accessFor(method: string, path: string): Access {
  if (method === 'GET' || method === 'HEAD') return 'read'
  const resource = /^\/umbraco\/management\/api\/v[\d.]+\/(.+?)\/?$/.exec(path.toLowerCase())?.[1]
  if (resource && questions.test(resource)) return 'read'
  if (resource && adminResources.has(resource.split('/')[0]!)) return 'admin'
  return method === 'DELETE' ? 'delete' : 'write'
}

/**
 * The path with every segment decoded and encoded again, so `%75ser` and `user` are the same path and an
 * escape cannot dodge `accessFor`. A slash inside a segment stays escaped, as in a partial view's path.
 */
export function normalizePath(path: string): string {
  const segments = path.split('/').map((segment) => {
    try {
      return decodeURIComponent(segment)
    } catch {
      throw new CliError(`"${path}" is not a valid path.`)
    }
  })
  const [first, root, ...rest] = segments
  if (first !== '' || root?.toLowerCase() !== 'umbraco' || !rest.length || /[?#]/.test(path)) {
    throw new CliError(`Use a path that starts with /umbraco/, not "${path}". Pass query values as name=value.`)
  }
  if (rest.some((s, i) => s === '.' || s === '..' || s.includes('\\') || (s === '' && i < rest.length - 1))) {
    throw new CliError(`"${path}" is not a plain path.`)
  }
  return segments.map(encodeURIComponent).join('/')
}
