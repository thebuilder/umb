import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { Client } from './client.ts'
import { cacheDir, writePrivate } from './config.ts'
import { CliError, Exit } from './errors.ts'

export type Schema = Record<string, any>

export interface Parameter {
  name: string
  in: 'path' | 'query' | 'header'
  required: boolean
  schema: Schema
}

export interface Operation {
  id: string
  api: string
  tag: string
  method: string
  path: string
  summary: string
  parameters: Parameter[]
  body?: { type: string; schema: Schema }
  response?: Schema
}

interface Stored {
  source: string
  apis: Record<string, Schema>
}

const maxAgeMs = 10 * 60_000
const majors = [17, 18, 19]
/** Umbraco 18 moved its API documents from Swagger to OpenAPI. */
const indexes = ['/umbraco/openapi/index.js', '/umbraco/swagger/index.js']
const methods = ['get', 'post', 'put', 'patch', 'delete']

/** Every operation the connected site has, read from the site's own API documents. */
export class Catalog {
  /** Where the operations came from, in words. */
  readonly source: string
  readonly operations: Operation[] = []
  readonly #apis: Record<string, Schema>

  constructor(stored: Stored) {
    this.source = stored.source
    this.#apis = stored.apis
    for (const [api, document] of Object.entries(stored.apis)) {
      for (const [path, item] of Object.entries<any>(document.paths ?? {})) {
        for (const method of methods) if (item[method]) this.operations.push(this.#operation(api, method, path, item[method]))
      }
    }
  }

  #operation(api: string, method: string, path: string, raw: any): Operation {
    const content = raw.requestBody?.content ?? {}
    const type = ['application/json', 'multipart/form-data', ...Object.keys(content)].find((t) => content[t])
    const ok = Object.entries<any>(raw.responses ?? {}).find(([status]) => status.startsWith('2'))?.[1]
    return {
      id: raw.operationId ?? `${method.toUpperCase()} ${path}`,
      api,
      tag: raw.tags?.[0] ?? '',
      method: method.toUpperCase(),
      path,
      summary: raw.summary ?? '',
      parameters: (raw.parameters ?? []).map((p: any) => ({ name: p.name, in: p.in, required: p.required ?? false, schema: p.schema ?? {} })),
      body: type ? { type, schema: content[type].schema ?? {} } : undefined,
      response: ok?.content?.['application/json']?.schema,
    }
  }

  get tags(): string[] {
    return [...new Set(this.operations.map((o) => `${o.api}/${o.tag}`))]
  }

  find(id: string): Operation | undefined {
    return this.operations.find((o) => o.id === id) ?? this.operations.find((o) => o.id.toLowerCase() === id.toLowerCase())
  }

  need(id: string): Operation {
    const operation = this.find(id)
    if (operation) return operation
    const close = this.search(id.replace(/([a-z])([A-Z])/g, '$1 $2')).slice(0, 5)
    throw new CliError(`This site has no operation "${id}".${close.length ? ` Close matches: ${close.map((o) => o.id).join(', ')}.` : ''}`)
  }

  /** Operations where every word matches. Matches in the id count most, and shorter ids come first. */
  search(text: string): Operation[] {
    const words = text.toLowerCase().split(/[\s/-]+/).filter(Boolean)
    return this.operations
      .map((operation) => {
        const id = operation.id.toLowerCase()
        const rest = `${operation.method} ${operation.path} ${operation.tag} ${operation.summary}`.toLowerCase()
        const score = words.every((w) => id.includes(w) || rest.includes(w)) ? words.filter((w) => id.includes(w)).length : -1
        return { operation, score }
      })
      .filter((m) => m.score >= 0)
      .sort((a, b) => b.score - a.score || a.operation.id.length - b.operation.id.length)
      .map((m) => m.operation)
  }

  /** Follows $ref and unwraps nullable unions, so callers see one concrete schema when there is one. */
  resolve(api: string, schema: Schema | undefined, value?: any): Schema {
    let current = schema ?? {}
    for (let i = 0; i < 20; i++) {
      if (current.$ref) {
        current = this.#apis[api]?.components?.schemas?.[current.$ref.split('/').pop()!] ?? {}
        continue
      }
      const options = [current.oneOf, current.anyOf, current.allOf].find(Array.isArray)?.filter((o: Schema) => o.type !== 'null')
      if (!options?.length || current.properties) return current
      const byType = value?.$type && options.find((o: Schema) => o.$ref?.endsWith(`/${value.$type}`))
      if (!byType && options.length > 1) return current
      current = byType ?? options[0]
    }
    return current
  }

  /** The value with only the properties the schema has. Turns what GET returned into what PUT accepts. */
  project(api: string, schema: Schema | undefined, value: any): any {
    const target = this.resolve(api, schema, value)
    if (Array.isArray(value)) return target.items ? value.map((v) => this.project(api, target.items, v)) : value
    if (!value || typeof value !== 'object' || !target.properties) return value
    return Object.fromEntries(
      Object.entries(value)
        .filter(([name]) => name in target.properties)
        .map(([name, v]) => [name, this.project(api, target.properties[name], v)]),
    )
  }

  /** The schema as a short type, such as `{ name: string, parent?: { id: uuid } | null }`. */
  shape(api: string, schema: Schema | undefined, depth = 5): string {
    if (!schema) return 'any'
    const types = [schema.type].flat()
    const unions: Schema[] = schema.oneOf ?? schema.anyOf ?? []
    const nullable = schema.nullable || types.includes('null') || unions.some((o) => o.type === 'null') ? ' | null' : ''
    const target = this.resolve(api, schema)
    if (target.enum) return target.enum.every((e: unknown) => e === null) ? 'any' : target.enum.map((e: unknown) => JSON.stringify(e)).join(' | ')
    const options = (target.oneOf ?? target.anyOf)?.filter((o: Schema) => o.type !== 'null')
    if (options?.length > 1) return options.map((o: Schema) => (depth > 0 ? this.shape(api, o, depth - 1) : '...')).join(' | ') + nullable
    if (target.properties) {
      if (depth <= 0) return `{ ... }${nullable}`
      const required = new Set(target.required ?? [])
      const fields = Object.entries<Schema>(target.properties).map(([n, s]) => `${n}${required.has(n) ? '' : '?'}: ${this.shape(api, s, depth - 1)}`)
      return `{ ${fields.join(', ')} }${nullable}`
    }
    const type = [target.type].flat().find((t) => t && t !== 'null')
    if (type === 'array') return `[${this.shape(api, target.items, depth - 1)}]${nullable}`
    return `${target.format === 'uuid' ? 'uuid' : target.format === 'binary' ? 'file' : (type ?? 'any')}${nullable}`
  }
}

async function readFromSite(client: Client): Promise<Stored | undefined> {
  for (const index of indexes) {
    const reply = await client.anonymous(index)
    const list = reply.status === 200 && typeof reply.data === 'string' ? /"urls":(\[[^\]]*\])/.exec(reply.data)?.[1] : undefined
    if (!list) continue
    const entries = (JSON.parse(list) as { url: string }[]).map((e) => new URL(e.url, client.site.origin + index)).filter((u) => u.origin === client.site.origin)
    const documents = await Promise.all(
      entries.map(async (url) => {
        const name = url.pathname.replace(/\/swagger\.json$|\.json$/, '').split('/').pop()!
        const document = await client.anonymous(url.pathname)
        return document.status === 200 && document.data?.paths ? ([name, document.data] as const) : undefined
      }),
    )
    const apis = Object.fromEntries(documents.filter((d) => d !== undefined))
    if (apis.management) return { source: `${client.site.origin}${index.replace('/index.js', '')}`, apis }
  }
  return undefined
}

const bundled = (major: number) => fileURLToPath(new URL(`../catalog/${major}.json.gz`, import.meta.url))
const readGzip = (path: string) => JSON.parse(gunzipSync(readFileSync(path)).toString('utf8')) as Stored

/** Umbraco serves no API documents in ASP.NET's Production environment, so the CLI carries Umbraco's own for each major. */
async function readBundled(client: Client): Promise<Stored> {
  const { version } = await client.get('server/information')
  const major = Number.parseInt(version, 10)
  const nearest = majors.includes(major) ? major : major > majors.at(-1)! ? majors.at(-1)! : undefined
  if (!nearest) throw new CliError(`${client.site.origin} runs Umbraco ${version}. This CLI supports Umbraco 17 and later.`, Exit.usage)
  return readGzip(bundled(nearest))
}

export async function loadCatalog(client: Client, refresh = false): Promise<Catalog> {
  const cached = join(cacheDir(), `catalog-${createHash('sha256').update(client.site.origin).digest('hex').slice(0, 24)}.json.gz`)
  if (!refresh && existsSync(cached) && Date.now() - statSync(cached).mtimeMs < maxAgeMs) {
    try {
      return new Catalog(readGzip(cached))
    } catch {
      // Read it from the site again.
    }
  }
  const stored = (await readFromSite(client)) ?? (await readBundled(client))
  writePrivate(cached, gzipSync(JSON.stringify(stored), { level: 1 }))
  return new Catalog(stored)
}
