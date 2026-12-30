import { existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { accessFor, normalizePath } from './access.ts'
import type { Catalog, Operation, Schema } from './catalog.ts'
import { type Client, managementApi, type Query, type RequestOptions } from './client.ts'
import { CliError, Exit } from './errors.ts'
import { type OutputOptions, print } from './output.ts'
import { bold, columns, dim, grid, oneLine, unfold } from './style.ts'
import { searchable } from './content.ts'
import { apply, say, type WriteOptions } from './plan.ts'
import { Model } from './schema.ts'
import { change, diff, nearest, parseAssignment, parseJson, readInput } from './values.ts'

const isJson = (type: string | undefined) => type !== undefined && /[/+]json$/.test(type)
const shortPath = (path: string) => path.replace(/^\/umbraco\/(management|delivery)\/api/, '')
const listed = (o: Operation) => ({ id: o.id, method: o.method, path: o.path, summary: o.summary })

/** The groups, a search, or one operation in full. */
function describeApi(catalog: Catalog, words: string[], options: OutputOptions & { response?: boolean; take?: number }) {
  if (!words.length) {
    const groups = catalog.tags.map((group) => ({ group, operations: catalog.operations.filter((o) => `${o.api}/${o.tag}` === group).length }))
    return print({ source: catalog.source, groups }, options, () => {
      const apis = [...new Set(catalog.operations.map((o) => o.api))].map((name) => ({
        name,
        cells: groups.filter((g) => g.group.startsWith(`${name}/`)).map((g): [string, string] => [g.group.slice(name.length + 1) || '(no group)', String(g.operations)]),
      }))
      // An agent pays for every space and line, so it gets each API on one line.
      const lists = apis.flatMap(({ name, cells }) => (process.stdout.isTTY ? ['', bold(name), ...grid(cells)] : [`${name}: ${cells.map(([group, count]) => `${group} (${count})`).join(', ')}`]))
      const example = groups.find((g) => /\/./.test(g.group))?.group.toLowerCase()
      return [
        ...columns([[`${catalog.operations.length} operations, from ${catalog.source}.`]]),
        ...lists,
        '',
        ...columns([[`Search with "umb api <words>".${example ? ` See a group with "umb api ${example}", and` : ' See'} one operation with "umb api <operation id> --help".`]]),
      ].join('\n')
    })
  }
  const text = words.join(' ')
  // A finished command with --help after it asks about its operation.
  const exact = catalog.find(words[0]!) ?? (isMethod(words[0]!) && words[1] ? atPath(catalog, words[0]!, words[1]) : undefined)
  if (exact) return print({ ...listed(exact), parameters: exact.parameters, body: exact.body && catalog.shape(exact.api, exact.body.schema), response: exact.response && catalog.shape(exact.api, exact.response) }, options, () => describeOperation(catalog, exact, options.response))
  const group = catalog.tags.find((t) => t.toLowerCase() === text.toLowerCase())
  const found = group ? catalog.operations.filter((o) => `${o.api}/${o.tag}` === group) : catalog.search(text)
  if (!found.length) {
    const near = nearest(text, catalog.operations.map((o) => o.id))
    throw new CliError(`No operation matches "${text}". ${near ? `Did you mean "${near}"?` : 'Run "umb api" for the groups.'}`, Exit.usage, { next: [near ? `umb api ${near} --help` : 'umb api'] })
  }
  const take = options.take ?? 20
  if (found.length > take) console.error(`${found.length - take} more, see them with --take ${found.length}`)
  const shown = found.slice(0, take)
  print(shown.map(listed), options, () => columns(shown.map((o) => [bold(o.id), `${o.method} ${shortPath(o.path)}`, dim(o.summary.replace(/\.$/, ''))])).join('\n'))
}

function describeOperation(catalog: Catalog, o: Operation, response?: boolean): string {
  const lines = [`${bold(o.id)}  ${o.method} ${o.path}`]
  if (o.summary) lines.push(o.summary)
  lines.push(`Access: ${accessFor(o.method, normalizePath(o.path))}`)
  if (o.parameters.length) lines.push('Parameters:', ...o.parameters.map((p) => `  ${p.name}${p.required ? '' : '?'}: ${catalog.shape(o.api, p.schema)}${p.in === 'query' ? '' : ` (${p.in})`}`))
  if (o.body) lines.push(o.body.type === 'application/json' ? 'Body:' : isJson(o.body.type) ? `Body (${o.body.type}):` : `Body (${o.body.type}, pass fields as name=value and files as name=@path):`, `  ${unfold(catalog.shape(o.api, o.body.schema), '  ')}`)
  if (response && o.response) lines.push('Response:', `  ${unfold(catalog.shape(o.api, o.response), '  ')}`)
  const sample = o.parameters.filter((p) => p.required).map((p) => ` ${p.name}=...`).join('')
  lines.push(`Run it: umb api ${o.id}${sample}${isJson(o.body?.type) ? " --body '{...}'" : ''}`)
  return lines.join('\n')
}

/** The operation behind an address such as /umbraco/management/api/v1/document/<id>. */
const atPath = (catalog: Catalog, method: string, path: string) =>
  catalog.operations.find((o) => o.method === method.toUpperCase() && new RegExp(`^${o.path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+')}$`, 'i').test(path.split('?')[0]!))

const isMethod = (word: string) => /^(get|head|post|put|patch|delete)$/i.test(word)
const readBody = (body: string) => parseJson(/^\s*[[{]/.test(body) ? body : readInput(body.replace(/^@/, '')), '--body')

/** `umb api`: runs an operation when the words name one, and searches otherwise. */
export function api(client: Client, catalog: Catalog, args: string[], options: WriteOptions & OutputOptions & { body?: string; response?: boolean; take?: number; help?: boolean }) {
  const [first = '', second = ''] = args
  const raw = isMethod(first) && second.startsWith('/')
  const names = raw || catalog.find(first) !== undefined || options.body !== undefined || args.slice(1).some((a) => a.includes('='))
  if (!names && options.decide) throw new CliError(`There is no operation "${args.join(' ')}". "umb api ${args.join(' ')}" searches for it.`)
  if (!names || options.help || options.response) return describeApi(catalog, args, options)
  if (options.take !== undefined) throw new CliError(`--take is for a search. For the operation, write take=${options.take}.`)
  return call(client, catalog, args, options)
}

/** Any operation, by its id or as a method and a path. */
async function call(client: Client, catalog: Catalog, args: string[], options: WriteOptions & OutputOptions & { body?: string }) {
  const [first, ...others] = args
  if (!first) throw new CliError('Name an operation: umb api <operation id> [name=value ...]. Find it with "umb api <words>".')
  const raw = isMethod(first) ? first.toUpperCase() : undefined
  const operation = raw ? undefined : catalog.need(first)
  const method = raw ?? operation!.method
  let path = raw ? (others.shift() ?? '') : operation!.path
  const query: Record<string, string[]> = {}
  const headers: Record<string, string> = {}
  let form: FormData | undefined

  if (raw && path.includes('?')) {
    for (const [name, value] of new URLSearchParams(path.slice(path.indexOf('?') + 1))) (query[name] ??= []).push(value)
    path = path.slice(0, path.indexOf('?'))
  }
  const multipart = operation?.body?.type === 'multipart/form-data'
  const fields: Record<string, Schema> = multipart ? (catalog.resolve(operation!.api, operation!.body!.schema).properties ?? {}) : {}
  for (const argument of others) {
    const at = argument.indexOf('=')
    if (at < 1) throw new CliError(`"${argument}" is not name=value.`)
    const [name, value] = [argument.slice(0, at), argument.slice(at + 1)]
    const same = (n: string) => n.toLowerCase() === name.toLowerCase()
    const parameter = operation?.parameters.find((p) => same(p.name))
    const field = Object.keys(fields).find(same)
    if (raw || parameter?.in === 'query') (query[parameter?.name ?? name] ??= []).push(value)
    else if (parameter?.in === 'header') headers[parameter.name] = value
    else if (parameter) path = path.replace(`{${parameter.name}}`, encodeURIComponent(value))
    else if (field) {
      form ??= new FormData()
      if (!value.startsWith('@')) form.set(field, value)
      else if (existsSync(value.slice(1))) form.set(field, new Blob([readFileSync(value.slice(1))]), basename(value.slice(1)))
      else throw new CliError(`There is no file "${value.slice(1)}".`)
    } else {
      const known = [...operation!.parameters.map((p) => p.name), ...Object.keys(fields)]
      throw new CliError(`${operation!.id} has no parameter "${name}". It takes: ${known.join(', ') || 'none'}.`)
    }
  }
  const missing = operation?.parameters.filter((p) => (p.in === 'path' ? path.includes(`{${p.name}}`) : p.in === 'query' && p.required && !query[p.name])) ?? []
  if (missing.length) throw new CliError(`${operation!.id} needs ${missing.map((p) => `${p.name}=...`).join(' ')}. "umb api ${operation!.id} --help" explains them.`, Exit.usage, { next: [`umb api ${operation!.id} --help`] })

  const json = options.body === undefined ? undefined : readBody(options.body)
  if (isJson(operation?.body?.type) && json === undefined && catalog.resolve(operation!.api, operation!.body!.schema).required?.length) {
    throw new CliError(`${operation!.id} needs --body. Its shape:\n  ${catalog.shape(operation!.api, operation!.body!.schema)}`)
  }
  const request: RequestOptions = { query: query as Query, headers, json, form, jsonType: isJson(operation?.body?.type) ? operation!.body!.type : undefined }
  if (accessFor(method, normalizePath(path)) === 'read') {
    if (options.decide) throw new CliError(`${operation?.id ?? path} only reads, and a batch is for changes.`)
    print((await client.request(method, path, request)).data, options)
    return
  }
  const field = (name: string, value: string) => `${name}: ${oneLine(value, 500)}`
  const body = json === undefined ? [] : JSON.stringify(json, null, 2).split('\n')
  const shown = [
    ...Object.entries(query).flatMap(([name, list]) => list.map((value) => field(name, value))),
    ...Object.entries(headers).map(([name, value]) => field(name, value)),
    ...[...(form ?? [])].map(([name, value]) => (typeof value === 'string' ? field(name, value) : `${name}: the file ${value.name} (${value.size} bytes)`)),
    ...body.slice(0, 200).map((line) => (line.length > 1000 ? `${line.slice(0, 1000)}... (${line.length - 1000} more characters)` : line)),
    ...(body.length > 200 ? [`(${body.length - 200} more lines of the body are not shown)`] : []),
  ]
  const formFields = form && (await Promise.all([...form].map(async ([k, v]) => [k, typeof v === 'string' ? v : Buffer.from(await v.arrayBuffer()).toString('base64')])))
  // What it changes counts too, so a plan does not overwrite what somebody else wrote after it was made.
  const looked = options.decide || !options.yes || options.plan !== undefined
  const entity = looked && method !== 'POST' && atPath(catalog, 'GET', path) ? (await client.request('GET', path, { tolerate: [400, 401, 403, 404] })).data : undefined
  // The dates in it say when somebody signed in or saved the same again.
  const current = entity && typeof entity === 'object' ? Object.fromEntries(Object.entries(entity).filter(([name]) => !/date$/i.test(name))) : undefined
  const reply = await apply(client, { title: `${operation ? `${operation.id}: ` : ''}${method} ${path}`, method, path, options: request, details: shown, fingerprint: [query, headers, json, formFields, current] }, options)
  if (!reply) return
  const made = reply.headers['umb-generated-resource']
  if (reply.data && !options.result && (options.pick || !options.json)) print(reply.data, options)
  else say(options, `Done (${reply.status}).${made ? ` New id: ${made}` : ''}`, { applied: true, status: reply.status, ...(made ? { id: made } : {}), ...(reply.data ? { data: reply.data } : {}) })
}

/** Finds the GET and PUT pair for a resource such as `data-type`. */
function pair(catalog: Catalog, resource: string): { get: Operation; put: Operation } {
  const of = (method: string, path: string) => catalog.operations.find((o) => o.method === method && o.path === path)
  const path = (r: string) => `${managementApi}/${r}/{id}`
  const get = of('GET', path(resource))
  const put = of('PUT', path(resource))
  if (get && put) return { get, put }
  const names = catalog.operations.filter((o) => o.method === 'PUT' && of('GET', o.path)).map((o) => /\/v1\/([^{/]+)\/\{id\}$/.exec(o.path)?.[1])
  throw new CliError(`There is no resource "${resource}" to read and change. Use one of: ${[...new Set(names.filter(Boolean))].join(', ')}.`)
}

/** Where one entity is. Types can be named by alias. */
async function resourceAt(client: Client, catalog: Catalog, resource: string, reference: string) {
  const { get, put } = pair(catalog, resource)
  let id = reference
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    if (resource !== 'document-type' && resource !== 'media-type' && resource !== 'member-type') throw new CliError(`Pass the id. ${searchable.includes(resource) ? `"umb find ${reference} --kind ${resource}" shows it.` : catalog.operations.some((o) => o.path === `${managementApi}/tree/${resource}/root`) ? `"umb tree --kind ${resource}" shows it.` : `Find an operation that lists them with "umb api ${resource}".`}`)
    id = (await Model.load(client, catalog, resource)).find(reference).id
  }
  return { path: get.path.replace('{id}', id), id, put }
}

/** `umb get <resource>`: the entity, in the fields that `umb set <resource>` takes. */
export async function getResource(client: Client, catalog: Catalog, resource: string, reference: string, options: OutputOptions) {
  const { path } = await resourceAt(client, catalog, resource, reference)
  print((await client.request('GET', path)).data, options)
}

/**
 * `umb set <resource>`: changes a few fields of anything with a GET and a PUT. Umbraco's PUT replaces the whole
 * entity, so this reads it, keeps what PUT accepts, applies the changes and sends all of it back.
 */
export async function setResource(client: Client, catalog: Catalog, resource: string, reference: string, args: string[], options: WriteOptions & { add?: string[]; unset?: string[] }) {
  const { path, id, put } = await resourceAt(client, catalog, resource, reference)
  const current = (await client.request('GET', path)).data
  const before = catalog.project(put.api, put.body?.schema, current)
  const after = structuredClone(before)
  for (const a of args.map(parseAssignment)) change(after, a.path, 'set', a.value)
  for (const a of (options.add ?? []).map(parseAssignment)) change(after, a.path, 'add', a.value)
  for (const p of options.unset ?? []) change(after, p, 'unset')
  const unknown = Object.keys(after).filter((k) => !(k in (catalog.resolve(put.api, put.body?.schema).properties ?? after)))
  if (unknown.length) throw new CliError(`${resource} has no ${unknown.join(', ')}. It has: ${Object.keys(before).join(', ')}.`)
  const kept = catalog.project(put.api, put.body?.schema, after)
  const dropped = diff(kept, after).filter((line) => !line.startsWith('  '))
  if (dropped.length) throw new CliError(`${resource} has no ${dropped.join(', ')}. "umb api ${put.id} --help" shows its fields.`)
  return saveResource(client, { resource, path, id, name: current.name ?? current.alias ?? id, before, after }, options)
}

interface Save {
  resource: string
  path: string
  id: string
  name: string
  before: any
  after: any
  /** What the plan says, when that is clearer than the difference. */
  title?: string
  details?: string[]
}

/** Sends a changed entity back, and checks that Umbraco kept what was added. */
export async function saveResource(client: Client, { resource, path, id, name, before, after, ...said }: Save, options: WriteOptions) {
  const changes = diff(before, after)
  if (!changes.length) {
    say(options, 'Nothing to change: it already has these values.', { applied: false, id })
    return
  }
  const title = said.title ? `${said.title} (${id})` : `Update ${resource} "${name}" (${id})`
  if (!(await apply(client, { title, method: 'PUT', path, options: { json: after }, details: said.details ?? changes, fingerprint: [before, after] }, options))) return
  // Umbraco can answer 200 and leave an added item out, such as a group without properties.
  const added = Object.keys(after).filter((k) => Array.isArray(after[k]) && after[k].length > (before[k]?.length ?? 0))
  if (added.length) {
    const stored = (await client.request('GET', path)).data
    const lost = Object.keys(after).flatMap((k) => (Array.isArray(after[k]) ? (before[k] ?? []).filter((i: any) => i?.id && after[k].some((a: any) => a.id === i.id) && !stored[k]?.some((s: any) => s.id === i.id)) : []))
    if (lost.length) throw new CliError(`Umbraco saved ${resource} "${name}" (${id}), but took out ${lost.map((i: any) => `"${i.alias ?? i.name ?? i.id}"`).join(', ')}, which this change was to keep. Content in it can be gone.`, Exit.refused)
    const gone = added.filter((k) => (stored[k]?.length ?? 0) < after[k].length)
    if (gone.length) throw new CliError(`Umbraco saved ${resource} "${name}" (${id}), but did not keep what was added to ${gone.join(', ')}.${gone.includes('containers') ? ' It leaves out a group or tab without properties, so add one with its properties.' : ''}`, Exit.refused)
  }
  say(options, `Saved ${resource} "${name}" (${id}).`, { applied: true, id })
}
