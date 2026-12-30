import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach } from 'node:test'

export interface Request {
  method: string
  /** Without the start of the Management API's address. */
  path: string
  query: URLSearchParams
  body: any
}
type Answer = [number, unknown?]

/** A stand-in for a site: a test file says what it answers, and runs `umb` against it. */
export function fakeSite(answer: (request: Request) => Answer | undefined) {
  const site = { requests: [] as Request[], origin: '', umb, umbWith, home: () => home, writes: () => site.requests.filter((r) => r.method !== 'GET' && !/token$|\/validate$/.test(r.path)) }
  let server: http.Server
  let home: string

  before(async () => {
    server = http.createServer(async (request, response) => {
      let text = ''
      for await (const chunk of request) text += chunk
      const url = new URL(request.url!, 'http://site')
      const path = url.pathname.replace('/umbraco/management/api/v1/', '')
      const asked = { method: request.method!, path, query: url.searchParams, body: /^[[{]/.test(text) ? JSON.parse(text) : text }
      site.requests.push(asked)
      const [status, data] = path === 'security/back-office/token' ? [200, { access_token: 't', expires_in: 300 }] : (answer(asked) ?? [404, { title: 'Not found' }])
      // No answer at all.
      if (!status) return void response.destroy()
      response.writeHead(status, { 'content-type': 'application/json' }).end(data === undefined ? '' : JSON.stringify(data))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    site.origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  after(() => server.close())
  beforeEach(() => {
    site.requests = []
    home = mkdtempSync(join(tmpdir(), 'umb-test-'))
  })

  function umb(...args: string[]) {
    return umbWith({}, ...args)
  }

  /** With other environment variables, or with nobody who reads what it prints. */
  function umbWith(more: { env?: Record<string, string>; closed?: boolean }, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
    const child = spawn(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), ...args], {
      cwd: home,
      env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, TZ: 'UTC', XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'), UMBRACO_BASE_URL: site.origin, UMBRACO_CLIENT_ID: 'umbraco-back-office-x', UMBRACO_CLIENT_SECRET: 'very-secret', ...more.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (more.closed) child.stdout.destroy()
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    return new Promise((resolve) => child.on('close', (code) => resolve({ code: code ?? -1, out, err })))
  }
  return site
}
