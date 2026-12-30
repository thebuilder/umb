import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join } from 'node:path'
import { accessFor, allows, normalizePath } from './access.ts'
import { cacheDir, isLoopback, isPerson, projectSite, type Site, writeCache } from './config.ts'
import { CliError, Exit } from './errors.ts'
import { clean } from './style.ts'

export type Query = Record<string, string | number | boolean | readonly string[] | undefined>

export interface RequestOptions {
  query?: Query
  headers?: Record<string, string | undefined>
  json?: unknown
  /** The content type of `json`, when it is not application/json. */
  jsonType?: string
  form?: FormData
  /** Return the response for a status other than 2xx, instead of throwing. */
  tolerate?: number[]
}

export interface Reply {
  status: number
  headers: http.IncomingHttpHeaders
  /** Parsed JSON, or the text when the response is something else. */
  data: any
}

const timeoutMs = 100_000
export const managementApi = '/umbraco/management/api/v1'

/** Umbraco's problem details in readable lines. Keeps the field errors, which say what to fix. */
export function describeProblem(data: any): string[] {
  if (!data || typeof data !== 'object') return typeof data === 'string' && data && !data.startsWith('<') ? [clean(data.slice(0, 500))] : []
  const lines = [data.title, data.detail, data.operationStatus && `Status: ${data.operationStatus}`]
  const errors = Array.isArray(data.errors) ? data.errors : data.errors ? [data.errors] : []
  for (const entry of errors) {
    for (const [field, messages] of Object.entries(entry ?? {})) lines.push(`  ${field}: ${[messages].flat().map(String).join(' ')}`)
  }
  for (const key of ['missingProperties', 'invalidProperties', 'missingCultures', 'invalidCultures']) {
    if (data[key]?.length) lines.push(`  ${key}: ${data[key].join(', ')}`)
  }
  return [...new Set(lines.filter((l): l is string => typeof l === 'string' && l !== '').map(clean))]
}

const key = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)

export class Client {
  readonly site: Site
  #token?: string
  #signingIn?: Promise<string>
  #agent?: http.Agent
  readonly #quiet: boolean
  /** Answers to reads that a batch asks again for many of its changes. `keep` limits it to some paths. */
  memory?: { replies: Map<string, Promise<Reply>>; keep?: (path: string) => boolean }
  /** Ids of the paths a batch looked up. A change in it can move a page that a later one names by its path. */
  paths?: Map<string, string>

  /** `quiet` keeps notes off stderr, for a program that draws the whole terminal. */
  constructor(site: Site, options: { quiet?: boolean } = {}) {
    this.site = site
    this.#quiet = options.quiet ?? false
  }

  /** Calls the site as the API user. Refuses anything above the site's access level. */
  async request(method: string, rawPath: string, options: RequestOptions = {}): Promise<Reply> {
    const path = normalizePath(rawPath)
    this.assertAccess(method, path)
    const delivery = /^\/umbraco\/delivery\//i.test(path)
    const send = async () => {
      const auth: Record<string, string | undefined> = delivery
        ? { 'api-key': this.site.credentials?.apiKey }
        : { authorization: `Bearer ${await (this.#signingIn ??= this.#authenticate().finally(() => (this.#signingIn = undefined)))}` }
      return this.#send(method, path, { ...options, headers: { ...options.headers, ...auth } })
    }
    const ask = async () => {
      const reply = await send()
      if (reply.status !== 401 || delivery) return reply
      this.forgetToken()
      return send()
    }
    const reply = method === 'GET' && this.memory && (this.memory.keep?.(path) ?? true) ? await this.#remembered(path, options, ask) : await ask()
    this.#printNotifications(reply)
    if ((reply.status >= 200 && reply.status < 300) || options.tolerate?.includes(reply.status)) return reply
    throw this.#failure(method, path, reply, options)
  }

  async #remembered(path: string, options: RequestOptions, ask: () => Promise<Reply>): Promise<Reply> {
    const { replies } = this.memory!
    const name = JSON.stringify([path, options.query, options.headers])
    if (!replies.has(name)) replies.set(name, ask())
    const reply = await replies.get(name)!
    // Commands change what they read into what they send.
    return { ...reply, data: structuredClone(reply.data) }
  }

  /** Something worth knowing next to the result. A program that draws the whole terminal does not show it. */
  note(text: string) {
    if (!this.#quiet) console.error(text)
  }

  async get(path: string, query?: Query): Promise<any> {
    return (await this.request('GET', `${managementApi}/${path}`, { query })).data
  }

  /** A request without credentials, for the API documents. */
  anonymous(path: string): Promise<Reply> {
    return this.#send('GET', path, {})
  }

  assertAccess(method: string, path: string) {
    const needed = accessFor(method, normalizePath(path))
    if (allows(this.site.access, needed)) return
    const refused = `${method} ${path} needs "${needed}" access and ${this.site.name} has "${this.site.access}".`
    // "umb access" changes what was saved, and that is not where this level comes from.
    if (this.site.fromEnv || process.env.UMBRACO_ACCESS?.trim()) throw new CliError(`${refused} ${isPerson() ? 'Set' : 'Ask the person to set'} UMBRACO_ACCESS=${needed} where the other UMBRACO_ variables are set, if ${isPerson() ? 'you' : 'they'} want this.`, Exit.access)
    const command = `umb access ${needed} --site ${projectSite(this.site.origin) ?? this.site.origin}`
    throw new CliError(`${refused} ${isPerson() ? `Run "${command}" if you want this.` : `Ask the person to run "${command}" in their own terminal if they want this.`}`, Exit.access, { askPerson: [command] })
  }

  #failure(method: string, path: string, reply: Reply, options: RequestOptions): CliError {
    const lines = [`${method} ${path} returned ${reply.status}.`, ...describeProblem(reply.data)]
    const { status } = reply
    if (status === 403) lines.push('The API user has no permission for this. Its user group in Umbraco decides that.')
    if (status === 401 && path.includes('/delivery/')) lines.push(`${options.headers?.preview ? 'A preview' : 'The Delivery API is private here, so it'} needs ${this.site.credentials?.apiKey ? 'another API key than the saved one' : 'an API key'}. "umb login" can store it, or set UMBRACO_API_KEY next to the other variables. "umb get" works without it.`)
    if (status === 404 && path.includes('/delivery/')) lines.push(`Nothing is published there${options.headers?.['accept-language'] ? '' : ' in the default language (add --culture for a path in another one)'}, or the Delivery API is off.`)
    if (status >= 300 && status < 400) lines.push(`The site redirects to ${reply.headers.location}. Use that address for the site.`)
    return new CliError(lines.join('\n'), status === 401 ? Exit.auth : Exit.refused)
  }

  /** Umbraco can answer 200 and still warn, for example that a page was saved and not published. */
  #printNotifications(reply: Reply) {
    const header = reply.headers['umb-notifications']
    if (this.#quiet || typeof header !== 'string') return
    try {
      for (const n of JSON.parse(header)) {
        if (n.type === 'Warning' || n.type === 'Error') this.note(`${n.type}: ${clean([n.header, n.message].filter(Boolean).join(' - '))}`)
      }
    } catch {
      // A header we cannot read is not worth failing a finished request for.
    }
  }

  get #tokenPath() {
    const { clientId, clientSecret } = this.site.credentials!
    return join(cacheDir(), `token-${key(`${this.site.origin}\n${clientId}\n${clientSecret}`)}.json`)
  }

  forgetToken() {
    this.#token = undefined
    if (!this.site.credentials) return
    try {
      rmSync(this.#tokenPath, { force: true })
    } catch {
      // There is no cache to forget it from.
    }
  }

  async #authenticate(): Promise<string> {
    if (this.#token) return this.#token
    const { credentials, origin } = this.site
    if (!credentials) {
      throw new CliError(isPerson() ? `You are not signed in to ${origin}. Run "umb login ${origin}".` : `No credentials for ${origin}. Ask the person to run "umb login ${origin}" in their own terminal. Do not ask for the secret in chat.`, Exit.auth, { askPerson: [`umb login ${origin}`] })
    }
    if (existsSync(this.#tokenPath)) {
      try {
        const saved = JSON.parse(readFileSync(this.#tokenPath, 'utf8'))
        if (saved.expires > Date.now()) return (this.#token = saved.token as string)
      } catch {
        // Ask for a new one.
      }
    }
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: credentials.clientId, client_secret: credentials.clientSecret })
    const reply = await this.#send('POST', `${managementApi}/security/back-office/token`, { form: body as unknown as FormData })
    if (reply.status !== 200 || !reply.data?.access_token) {
      const detail = reply.data?.error_description ?? describeProblem(reply.data).join(' ')
      const message = reply.status === 200 || reply.status === 404 ? `${origin} does not answer as Umbraco 17 or later. Check the address.` : `${origin} rejected the API user (${reply.status}). ${detail}`.trim()
      throw new CliError(message, Exit.auth, { next: ['umb doctor'] })
    }
    const { access_token: token, expires_in: seconds } = reply.data
    writeCache(this.#tokenPath, JSON.stringify({ token, expires: Date.now() + (seconds - 30) * 1000 }))
    return (this.#token = token)
  }

  async #send(method: string, path: string, options: RequestOptions): Promise<Reply> {
    const url = new URL(path, this.site.origin)
    for (const [name, value] of Object.entries(options.query ?? {})) {
      for (const item of [value].flat()) if (item !== undefined) url.searchParams.append(name, String(item))
    }
    const headers: Record<string, string> = { accept: 'application/json' }
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      if (!value) continue
      if (/[^\t\x20-\x7e\x80-\xff]/.test(value)) throw new CliError(`"${clean(value)}" cannot go in the ${name} header. Use an id.`)
      headers[name] = value
    }

    let body: Buffer | undefined
    if (options.form) {
      const encoded = new Response(options.form)
      headers['content-type'] = encoded.headers.get('content-type')!
      body = Buffer.from(await encoded.arrayBuffer())
    } else if (options.json !== undefined) {
      headers['content-type'] = options.jsonType ?? 'application/json'
      body = Buffer.from(JSON.stringify(options.json))
    }
    if (body) headers['content-length'] = String(body.length)

    const secure = url.protocol === 'https:'
    const local = isLoopback(url.origin)
    // ASP.NET's development certificate is not in Node's trust store. Only this machine can answer on
    // loopback, so the certificate is not checked there. It is checked everywhere else.
    this.#agent ??= new (secure ? https : http).Agent({
      keepAlive: true,
      ...(local ? { rejectUnauthorized: false } : { proxyEnv: process.env }),
    } as https.AgentOptions)

    // A person should not wonder whether it hangs.
    let noted = false
    const note = () => (noted = process.stderr.write(`Waiting for ${url.host}...`) || true)
    const waiting = process.stderr.isTTY && !this.#quiet ? setTimeout(note, 700) : undefined
    const done = () => {
      clearTimeout(waiting)
      if (noted) process.stderr.write('\r\x1b[K')
    }
    return new Promise<Reply>((resolve, reject) => {
      const fail = (error: NodeJS.ErrnoException) => {
        const reason = error.code === 'ECONNREFUSED' ? 'nothing is listening there. Is the site running?' : error.code === 'EPROTO' && secure ? 'it does not answer with https. Is it an http address?' : error.message || error.code
        reject(new CliError(`Could not reach ${url.origin}: ${reason}`, Exit.network, { next: ['umb doctor'] }))
      }
      const request = (secure ? https : http).request(url, { method, headers, agent: this.#agent, timeout: timeoutMs }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('error', () => fail(new Error('the connection broke before the whole answer came')))
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          let data: unknown = text
          if (/[/+]json/.test(response.headers['content-type'] ?? '') && text) {
            try {
              data = JSON.parse(text)
            } catch {
              // Keep the text.
            }
          }
          resolve({ status: response.statusCode ?? 0, headers: response.headers, data })
        })
      })
      request.on('timeout', () => request.destroy(new Error(`no answer in ${timeoutMs / 1000} seconds`)))
      request.on('error', fail)
      request.end(body)
    }).finally(done)
  }
}
