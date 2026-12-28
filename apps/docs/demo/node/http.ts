import content from '../site.json'
import { createSite } from '../server.ts'
import { readFileSync } from './fs.ts'
import { machine, post } from './process.ts'
import { gunzipSync } from './zlib.ts'

// Node's http with the demo's site at the other end. No request leaves the page.
const catalog = () => JSON.parse(gunzipSync(readFileSync('/umb/catalog/18.json.gz')).toString()) as { apis: Record<string, unknown> }

/** The API documents, as a site in development mode serves them. */
function documents(path: string) {
  if (path === '/umbraco/openapi/index.js') return `{"urls":${JSON.stringify(Object.keys(catalog().apis).map((name) => ({ url: `/umbraco/openapi/${name}.json` })))}}`
  const name = /^\/umbraco\/openapi\/(.+)\.json$/.exec(path)?.[1]
  return name && catalog().apis[name]
}

export class Agent {}

export function request(url: URL, { method }: { method: string }, answered: (response: any) => void) {
  return {
    on: () => undefined,
    destroy: () => undefined,
    end(body?: Uint8Array) {
      const known = method === 'GET' ? documents(url.pathname) : undefined
      let json: unknown
      try {
        json = body && JSON.parse(new TextDecoder().decode(body))
      } catch {
        // A form, for the token.
      }
      const reply = known ? { status: 200, data: known, headers: {} } : createSite(content, machine.state).handle(method, url, json)
      if (method !== 'GET') post({ type: 'state', state: machine.state })
      const text = typeof reply.data === 'string' ? reply.data : reply.data === undefined ? '' : JSON.stringify(reply.data)
      const listeners: Record<string, (data?: unknown) => void> = {}
      answered({ statusCode: reply.status, headers: { 'content-type': typeof reply.data === 'string' ? 'text/javascript' : 'application/json', ...reply.headers }, on: (event: string, listener: () => void) => (listeners[event] = listener) })
      setTimeout(() => {
        listeners.data?.(Buffer.from(text))
        listeners.end?.()
      })
    },
  }
}

export default { request, Agent }
