import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { Catalog } from './catalog.ts'
import { type Client, managementApi, type Query } from './client.ts'
import { assertLinksExist, expand, incompleteBlocks, lost, mismatches, shortForm } from './check.ts'
import { projectSite } from './config.ts'
import { CliError, Exit } from './errors.ts'
import { apply, type Plan, say, type WriteOptions } from './plan.ts'
import { type ContentType, each, Model, valueSchemas } from './schema.ts'
import { bold, clean, columns, dim, oneLine, state } from './style.ts'
import { type Assignment, change, diff, parseAssignment } from './values.ts'

export type Kind = 'document' | 'media' | 'element'
export const kinds: Kind[] = ['document', 'media', 'element']
const typeKind = { document: 'document-type', media: 'media-type', element: 'document-type' } as const
export const typeKey = { document: 'documentType', media: 'mediaType', element: 'documentType' } as const
const operationName = { document: 'Document', media: 'Media', element: 'Element' } as const

const guid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export interface Target {
  kind: Kind
  id: string
  item: any
  /** Set when the item is cut down to one culture. */
  culture?: string
}

export interface ContentOptions extends WriteOptions {
  culture?: string
  name?: string
  publish?: boolean
  /** What the plan says instead of "Update ...". */
  title?: string
  /** What to say after it is saved, next to the usual line. */
  done?: string
  /** Lines about the change that its difference does not show. */
  notes?: string[]
  /** The same, for what somebody should know even when nobody looks at a plan. */
  warnings?: string[]
  /** What must exist before the item can be saved, and how to take that back when saving fails. */
  prepare?: () => Promise<unknown>
  undo?: () => Promise<unknown>
  /** The library item that the change makes. */
  library?: string
}

/** The name of an item, or of a folder, which has no variants. */
export const nameOf = (item: any): string => clean(item.variants?.[0]?.name ?? item.name ?? item.id)

const url = (kind: Kind, rest: string) => `${managementApi}/${kind}/${rest}`

/** The path in an address or a path. An address of another site does not count for this one. */
function sitePath(client: Client, reference: string): string {
  if (/^[a-z]:[\\/]/i.test(reference)) throw new CliError(`"${reference}" is a Windows path. Git Bash turns /path into one: set MSYS_NO_PATHCONV=1, or use an id.`)
  if (!URL.canParse(reference)) return reference
  const { origin, pathname } = new URL(reference)
  if (origin === client.site.origin || !/^https?:/.test(origin)) return pathname
  const other = projectSite(origin)
  if (other) throw new CliError(`${origin} is the site "${other}", and this is ${client.site.name}. Add --site ${other}.`)
  client.note(`${origin} is not the address of ${client.site.name} (${client.site.origin}). Looking there for ${pathname}`)
  return pathname
}

/** Finds an item by id, by a backoffice or site address, or by its path on the site such as /articles/. */
export async function locate(client: Client, catalog: Catalog, reference: string, options: { culture?: string; kinds?: Kind[] } = {}): Promise<Target> {
  const path = sitePath(client, reference)
  const known = `${path} ${options.culture ?? ''}`
  let id = guid.exec(reference)?.[0].toLowerCase() ?? client.paths?.get(known)
  if (!id) {
    if (!path.startsWith('/')) throw new CliError(`"${reference}" is not an id or a path. Use "umb find ${reference}" to get the id.`, Exit.usage, { next: [`umb find ${reference}`] })
    // The Delivery API answers in one request. It can be off, or private without a key here, so the tree is next.
    id = (await deliveryItem(client, path, { culture: options.culture }, [404, 401]))?.id ?? (await documentAt(client, path, options.culture))
    if (id) client.paths?.set(known, id)
    else throw new CliError(`Nothing is published at ${path}${options.culture ? ` in ${options.culture}` : ''}. Use "umb find" or "umb tree" to get the id.`)
  }
  for (const kind of options.kinds ?? kinds) {
    if (!catalog.operations.some((o) => o.method === 'GET' && o.path === url(kind, '{id}'))) continue
    const reply = await client.request('GET', url(kind, id), { tolerate: [404] })
    if (reply.status === 200) return { kind, id, item: reply.data }
  }
  throw new CliError(`No ${(options.kinds ?? kinds).join(', ')} with id ${id}. For anything else, such as a type, find the operation with "umb api <words>".`)
}

/** The words of a command with an id for every path that was looked up, because the path can lead somewhere else later. */
export function withIds(client: Client, words: string[], culture: string | undefined): string[] {
  const idOf = (word: string) => {
    if (!/^(\/|https?:)/i.test(word)) return undefined
    const path = sitePath(client, word)
    return client.paths?.get(`${path} ${culture ?? ''}`) ?? client.paths?.get(`${path} `)
  }
  return words.map((word) => {
    const flag = /^--[a-z-]+=/.exec(word)?.[0] ?? ''
    const id = idOf(word.slice(flag.length))
    return id ? flag + id : word
  })
}

/** The published document at a path, found by following the addresses down the tree. */
async function documentAt(client: Client, path: string, culture: string | undefined): Promise<string | undefined> {
  const plain = (address: string) => {
    // Both sides go through the parser, so /blå and /bl%C3%A5 are the same.
    const { pathname } = new URL(address, client.site.origin)
    return pathname.toLowerCase().replace(/\/*$/, '/')
  }
  const wanted = plain(path)
  const found = new Set<string>()
  const walk = async (parentId: string | undefined): Promise<void> => {
    const size = 50
    for (let skip = 0, total = 1; skip < total; skip += size) {
      const page = await client.get(`tree/document/${parentId ? 'children' : 'root'}`, { parentId, skip, take: size })
      total = page.total
      if (!page.items.length) return
      const addresses: any[] = await client.get('document/urls', { id: page.items.map((i: any) => i.id) })
      const below: string[] = []
      for (const { id, urlInfos } of addresses) {
        const paths = urlInfos.filter((u: any) => u.url && (!culture || !u.culture || u.culture.toLowerCase() === culture.toLowerCase())).map((u: any) => plain(u.url))
        if (paths.includes(wanted)) found.add(id)
        else if (paths.some((p: string) => wanted.startsWith(p)) && page.items.find((i: any) => i.id === id)?.hasChildren) below.push(id)
      }
      for (const id of below) await walk(id)
      // Pages at the root can share a path on different hosts. Further down it is taken once.
      if (parentId && found.size) return
    }
  }
  await walk(undefined)
  if (found.size > 1) throw new CliError(`${path} is the path of more than one page: ${[...found].join(', ')}. Use the id of the one you mean.`)
  return [...found][0]
}

/** One published item from the Delivery API, by path or id. */
export async function deliveryItem(
  client: Client,
  reference: string,
  options: { culture?: string; startItem?: string; preview?: boolean; media?: boolean; expand?: string; fields?: string },
  tolerate: number[] = [],
): Promise<any | undefined> {
  const path = sitePath(client, reference).replace(/^\/|\/$/g, '')
  const reply = await client.request('GET', `/umbraco/delivery/api/v2/${options.media ? 'media' : 'content'}/item/${path || '%2F'}`, {
    query: { expand: options.expand, fields: options.fields },
    headers: deliveryHeaders(options),
    tolerate,
  })
  return reply.status === 200 ? reply.data : undefined
}

export const deliveryHeaders = (options: { culture?: string; startItem?: string; preview?: boolean }) => ({
  'accept-language': options.culture,
  'start-item': options.startItem,
  preview: options.preview ? 'true' : undefined,
})

/** The type of an item with every property, the ones from compositions included. */
export async function loadType(client: Client, kind: Kind, id: string): Promise<{ type: ContentType; properties: any[] }> {
  const types: ContentType[] = []
  const load = async (typeId: string): Promise<ContentType> => {
    const type: ContentType = await client.get(`${typeKind[kind]}/${typeId}`)
    types.push(type)
    for (const c of type.compositions ?? []) {
      const parent = (c.documentType ?? c.mediaType).id
      if (!types.some((t) => t.id === parent)) await load(parent)
    }
    return type
  }
  const type = await load(id)
  return { type, properties: new Model(types, []).properties(type) }
}

export const label = (entry: { alias: string; culture?: string | null; segment?: string | null }) =>
  `${entry.alias}${entry.culture ? `@${entry.culture}` : ''}${entry.segment ? `#${entry.segment}` : ''}`

/** The item in one culture, with the values that all cultures share. */
export function inCulture(target: Target, asked: string): Target {
  const { item } = target
  if (!item.variants.some((v: any) => v.culture)) return target
  const culture = cultureOf(item, asked)
  const here = (entry: any) => !entry.culture || entry.culture === culture
  return { ...target, culture, item: { ...item, variants: item.variants.filter(here), values: item.values.filter(here) } }
}

/** An item in the notation `umb set` takes: `alias`, `alias@culture`, `alias@culture#segment`. */
export async function summarize(client: Client, { kind, id, item, culture }: Target) {
  const type = await client.get(`${typeKind[kind]}/${item[typeKey[kind]].id}`)
  const urls = kind === 'element' ? [] : ((await client.get(`${kind}/urls`, { id }))[0]?.urlInfos ?? [])
  const perVariant = (read: (v: any) => unknown) =>
    item.variants.length === 1 && !item.variants[0].culture && !item.variants[0].segment
      ? read(item.variants[0])
      : Object.fromEntries(item.variants.map((v: any) => [label({ ...v, alias: '' }) || 'invariant', read(v)]))
  return {
    id,
    kind,
    type: type.alias,
    name: perVariant((v) => v.name),
    ...(kind === 'media' ? {} : { state: perVariant((v) => v.state) }),
    ...(item.isTrashed ? { isTrashed: true } : {}),
    urls: urls.filter((u: any) => u.url && (!culture || !u.culture || u.culture === culture)).map((u: any) => u.url) as string[],
    values: Object.fromEntries(item.values.map((v: any) => [label(v), v.value])) as Record<string, unknown>,
  }
}

interface ValueChange extends Assignment {
  alias: string
  culture: string | null
  segment: string | null
  /** The path inside the value, for `alias.path=...`. */
  inside?: string
  property: any
}

/** A culture in the case Umbraco stores it: en-us is en-US. */
export function cultureName(culture: string): string {
  try {
    const name = Intl.getCanonicalLocales(culture)[0]
    return name?.toLowerCase() === culture.toLowerCase() ? name : culture
  } catch {
    return culture
  }
}

/** Reads `alias[@culture][#segment][.path]` and checks it against the type. */
export function readChanges(args: string[], properties: any[], type: ContentType, culture?: string): ValueChange[] {
  return args.map((argument) => {
    const assignment = parseAssignment(argument)
    const match = /^([^@#.[\]]+)(?:@([\w-]+))?(?:#([^.[\]]+))?(?:\.(.+)|(\[.+))?$/.exec(assignment.path)
    if (!match) throw new CliError(`"${assignment.path}" is not a property. Use alias, alias@culture or alias.path.`)
    const property = properties.find((p) => p.alias.toLowerCase() === match[1]!.toLowerCase())
    if (!property) throw new CliError(`${type.alias} has no property "${match[1]}". It has: ${properties.map((p) => p.alias).join(', ') || 'none'}.`)
    const named = match[2] ?? (property.variesByCulture ? culture : undefined)
    const wanted = named && cultureName(named)
    if (property.variesByCulture && !wanted) throw new CliError(`${property.alias} varies by culture. Use ${property.alias}@en-US=... or --culture.`)
    if (!property.variesByCulture && match[2]) throw new CliError(`${property.alias} does not vary by culture. Leave out @${match[2]}.`)
    return { ...assignment, alias: property.alias, culture: wanted ?? null, segment: match[3] ?? null, inside: match[4] ?? match[5], property }
  })
}

/** The value a change belongs to, as the item has it now. */
const entryOf = (values: any[], c: ValueChange) => values.find((v) => v.alias === c.alias && (v.culture ?? null) === c.culture && (v.segment ?? null) === c.segment)

/** Text for a value that is not text: JSON, HTML for rich text, or ids for a picker. */
export async function readShortForms(client: Client, schemas: Map<string, any>, changes: ValueChange[], values: any[]) {
  for (const c of changes) {
    const schema = schemas.get(c.property.dataType.id)
    if (c.inside || c.json || !schema || !mismatches(schema, c.value).length) continue
    try {
      const parsed = JSON.parse(c.value as string)
      if (!mismatches(schema, parsed).length) {
        c.value = parsed
        continue
      }
    } catch {
      // Not JSON.
    }
    c.value = await expand(client, schema, c.alias, c.value as string, entryOf(values, c)?.value)
  }
}

/** Umbraco answers 200 to a value that does not fit and can store nothing, which loses the old value. */
export async function checkValues(client: Client, type: ContentType, schemas: Map<string, any>, changes: ValueChange[], before: any[], after: any[]): Promise<string[]> {
  const warnings: string[] = []
  for (const c of changes) {
    const old = entryOf(before, c)?.value
    const { value } = entryOf(after, c)
    const schema = schemas.get(c.property.dataType.id)
    const known = mismatches(schema, old)
    const wrong = mismatches(schema, value).filter((m) => !known.includes(m))
    if (wrong.length) throw new CliError(`${label(c)}: ${wrong.slice(0, 5).join('; ')}. Run "umb schema ${type.alias}.${c.alias}" for the format, and write ${shortForm(c.alias, schema) ? `${shortForm(c.alias, schema)} or ` : ''}JSON with ${c.alias}:=...`)
    await assertLinksExist(client, label(c), old, value)
    warnings.push(...incompleteBlocks(label(c), value).filter((w) => !incompleteBlocks(label(c), old).includes(w)))
  }
  return warnings
}

/** Reads the item back, because Umbraco can answer 200 and leave a value out. */
async function assertKept(client: Client, kind: Kind, id: string, changes: ValueChange[], sent: any[]) {
  const stored = await client.get(`${kind}/${id}`)
  const gone = changes.filter((c) => lost(entryOf(sent, c)?.value, entryOf(stored.values, c)?.value)).map(label)
  if (gone.length) throw new CliError(`Umbraco saved ${kind} ${id}, but did not keep all of ${gone.join(', ')}. Look at it with "umb get ${id}".${kind === 'media' ? '' : ' Nothing is published.'}`, Exit.refused)
}

export function applyValues(values: any[], changes: ValueChange[]) {
  for (const c of changes) {
    let entry = entryOf(values, c)
    if (!entry) values.push((entry = { culture: c.culture, segment: c.segment, alias: c.alias, value: null }))
    if (c.inside) {
      if (!entry.value || typeof entry.value !== 'object') throw new CliError(`${label(c)} has no value to change inside. Set the whole value with ${label(c)}:=...`)
      change(entry.value, c.inside, 'set', c.value)
    } else {
      entry.value = c.value
    }
  }
}

/** Umbraco saves an invalid draft but does not publish it, so ask what it would say. */
export async function validationNotes(client: Client, catalog: Catalog, kind: Kind, body: any, cultures: (string | null)[], id?: string): Promise<string[]> {
  const operation = catalog.find(`${id ? 'Put' : 'Post'}${operationName[kind]}${id ? 'ById' : ''}Validate`)
  if (!operation) return []
  const named = cultures.filter((c) => c !== null)
  const hasCultures = 'cultures' in (catalog.resolve(operation.api, operation.body?.schema).properties ?? {})
  const reply = await client.request(operation.method, operation.path.replace('{id}', id ?? ''), {
    json: hasCultures && named.length ? { ...body, cultures: named } : body,
    tolerate: [400, 404, 422],
  })
  if (reply.status < 400) return []
  const problems = (reply.data?.errors ? [reply.data.errors].flat() : []).flatMap((e: any) => Object.entries(e).map(([k, v]) => `  ${k}: ${[v].flat().join(' ')}`))
  return ['', 'Umbraco would not publish this as it is:', ...(problems.length ? problems : [`  ${reply.data?.detail ?? reply.data?.title ?? reply.status}`])]
}

const publishBody = (cultures: (string | null)[]) => ({ publishSchedules: cultures.map((culture) => ({ culture, schedule: null })) })

/** The cultures to publish: the asked one, the changed ones, or all that are published already. */
export function culturesToPublish(item: any, culture: string | undefined, changed: (string | null)[] = []): (string | null)[] {
  const all: (string | null)[] = [...new Set<string | null>(item.variants.map((v: any) => v.culture ?? null))]
  if (all.every((c) => c === null)) return [null]
  if (culture) return [culture]
  const named = [...new Set(changed.filter((c) => c !== null))]
  if (named.length && !changed.includes(null)) return named
  const live = item.variants.filter((v: any) => /^Published/.test(v.state ?? '')).map((v: any) => v.culture)
  const cultures = [...new Set<string>([...named, ...live])]
  if (!cultures.length) throw new CliError(`Nothing of it is live yet, so say which culture to publish with --culture. It has: ${all.filter(Boolean).join(', ')}.`)
  return cultures
}

/** The culture as the item writes it. */
export function cultureOf(item: any, culture: string): string {
  const all: string[] = [...new Set<string>(item.variants.map((v: any) => v.culture).filter(Boolean))]
  const same = all.find((c) => c.toLowerCase() === culture.toLowerCase())
  if (same) return same
  const close = all.find((c) => c.toLowerCase().startsWith(`${culture.toLowerCase()}-`))
  throw new CliError(`There is no ${culture} version. ${close ? `Did you mean ${close}?` : `It has: ${all.join(', ') || 'one version for all cultures'}. "umb set" with --culture ${culture} --name "..." creates one.`}`)
}

/** What visitors do not see yet: the drafts of these cultures next to what is live. Nothing when it was never live. */
async function unpublished(client: Client, kind: Kind, { id, item }: Target, cultures: (string | null)[]): Promise<string[] | undefined> {
  const reply = await client.request('GET', url(kind, `${id}/published`), { tolerate: [404] })
  if (reply.status !== 200) return undefined
  const part = (from: any) => ({
    values: from.values.filter((v: any) => !v.culture || cultures.includes(v.culture)).map(({ alias, culture, segment, value }: any) => ({ alias, culture, segment, value })),
    variants: from.variants.filter((v: any) => cultures.includes(v.culture ?? null)).map(({ culture, segment, name }: any) => ({ culture, segment, name })),
  })
  return diff(part(reply.data), part(item))
}

export function assertPublishable(kind: Kind) {
  if (kind === 'media') throw new CliError('Media has no drafts. A change to it is live as soon as it is saved, so there is nothing to publish or unpublish.')
}

export async function set(client: Client, catalog: Catalog, target: Target, args: string[], options: ContentOptions) {
  const { kind, id, item } = target
  if (options.publish) assertPublishable(kind)
  // With --name the culture can be a new one.
  if (options.culture && !(options.name && !item.variants.some((v: any) => v.culture?.toLowerCase() === options.culture!.toLowerCase()))) options = { ...options, culture: cultureOf(item, options.culture) }
  const { type, properties } = await loadType(client, kind, item[typeKey[kind]].id)
  const changes = readChanges(args, properties, type, options.culture)
  if (!changes.length && !options.name) throw new CliError('Nothing to change. Pass alias=value, or --name.')
  const schemas = await valueSchemas(client, catalog, changes.map((c) => c.property.dataType.id))
  await readShortForms(client, schemas, changes, item.values)

  const put = catalog.need(`Put${operationName[kind]}ById`)
  const before = catalog.project(put.api, put.body?.schema, item)
  const after = structuredClone(before)
  applyValues(after.values, changes)
  const warnings = await checkValues(client, type, schemas, changes, before.values, after.values)

  const touched = type.variesByCulture ? [...new Set([...changes.map((c) => c.culture), ...(options.name && options.culture ? [options.culture] : [])])] : [null]
  if (options.name) {
    if (type.variesByCulture && !options.culture) throw new CliError('The name varies by culture. Add --culture.')
    const culture = type.variesByCulture ? options.culture! : null
    const variant = after.variants.find((v: any) => (v.culture ?? null) === culture && !v.segment)
    if (variant) variant.name = options.name
    else after.variants.push({ culture, segment: null, name: options.name })
  }
  for (const culture of touched) {
    if (culture && !after.variants.some((v: any) => v.culture === culture)) cultureOf(item, culture)
  }

  const details = diff(before, after)
  if (!details.length) {
    // The values can be there from an earlier try that did not get to publishing.
    const waiting = options.publish ? culturesToPublish(item, options.culture, touched).filter((c) => item.variants.find((v: any) => (v.culture ?? null) === c)?.state !== 'Published') : []
    if (waiting.length) return publish(client, target, options, waiting)
    say(options, 'Nothing to change: it already has these values.', { applied: false, id })
    return
  }
  const cultures = options.publish ? culturesToPublish(item, options.culture, touched) : []
  if (options.publish) client.assertAccess('PUT', url(kind, `${id}/publish`))
  // Publishing takes the whole draft, so it can take along what somebody else has not finished.
  const pending = item.variants.some((v: any) => v.state === 'PublishedPendingChanges' && cultures.includes(v.culture ?? null))
  const earlier = pending ? await unpublished(client, kind, target, cultures) : undefined
  const along = earlier?.length ? ['', 'Publishing also takes these earlier draft changes live:', ...earlier] : []
  const notes = options.yes ? [] : await validationNotes(client, catalog, kind, after, touched, id)
  if (options.yes) for (const line of [...(options.warnings ?? []), ...warnings, ...(along.length ? along.slice(1) : [])]) client.note(clean(line))
  const name = nameOf(item)
  const said = [...(options.notes ?? []), ...(options.warnings ?? [])]
  const done = await apply(
    client,
    {
      title: `${options.title ?? `Update ${kind} "${name}" (${id})`}${options.publish ? `, then publish ${describeCultures(cultures)}` : ''}`,
      method: 'PUT',
      path: url(kind, id),
      options: { json: after },
      prepare: options.prepare,
      undo: options.undo,
      details: [...(said.length ? [...said, ''] : []), ...details, ...(warnings.length ? ['', ...warnings] : []), ...along, ...notes],
      // The old values count too, so a plan does not overwrite what somebody else wrote after it was made.
      fingerprint: [before, after, cultures, along, said],
      own: [before, after, cultures, along],
      uses: changedIds(before, after),
      warnings: [...said, ...warnings, ...along, ...notes].filter(Boolean),
    },
    options,
  )
  if (!done) return
  if (changes.length) await assertKept(client, kind, id, changes, after.values)
  if (options.publish) await publishNow(client, kind, id, cultures, 'It is saved as a draft.')
  say(options, `${options.publish ? 'Saved and published' : 'Saved'} "${name}" (${id}).${options.publish || kind === 'media' ? '' : ` It is a draft until you run: umb publish ${id}`}${options.done ? `\n${options.done}` : ''}`, { applied: true, id, ...(options.library ? { library: options.library } : {}) })
}

/** The ids that are in one of the two, or not as often. */
function changedIds(before: unknown, after: unknown): string[] {
  const count = (value: unknown) => {
    const ids = new Map<string, number>()
    for (const [id] of JSON.stringify(value).toLowerCase().matchAll(new RegExp(guid, 'g'))) ids.set(id, (ids.get(id) ?? 0) + 1)
    return ids
  }
  const [old, now] = [count(before), count(after)]
  return [...new Set([...old.keys(), ...now.keys()])].filter((id) => old.get(id) !== now.get(id))
}

export const describeCultures = (cultures: (string | null)[]) => (cultures[0] === null ? 'it' : cultures.join(', '))

export async function publishNow(client: Client, kind: Kind, id: string, cultures: (string | null)[], onFailure: string) {
  try {
    await client.request('PUT', url(kind, `${id}/publish`), { json: publishBody(cultures) })
  } catch (error) {
    if (error instanceof CliError) throw new CliError(`${onFailure} Publishing failed.\n${error.message}`, error.exitCode)
    throw error
  }
}

/** Library items live in folders, which are not items themselves. */
export async function elementFolder(client: Client, id: string): Promise<{ id: string; item: any }> {
  const reply = guid.test(id) ? await client.request('GET', url('element', `folder/${id}`), { tolerate: [404] }) : undefined
  if (reply?.status !== 200) throw new CliError(`There is no library folder "${id}". "umb tree --kind element" shows the ids.`)
  return { id, item: reply.data }
}

export async function create(client: Client, catalog: Catalog, typeName: string, args: string[], options: ContentOptions & { parent?: string; kind?: Kind }) {
  const kind = options.kind ?? 'document'
  if (options.publish) assertPublishable(kind)
  if (/^document-type$/i.test(typeName)) throw new CliError('"umb create" adds content of a type. To make a type: umb type create <alias> heading=Textstring')
  if (/^(document|media|member|data)-type$|^(template|dictionary|webhook|language|member)$/i.test(typeName)) {
    const operation = `Post${typeName.replace(/(?:^|-)(\w)/g, (_, c) => c.toUpperCase())}`
    throw new CliError(`"umb create" adds content of a type. To add a ${typeName}, see "umb api ${operation} --help" and run "umb api ${operation} --body @file.json".`)
  }
  if (options.culture) options.culture = cultureName(options.culture)
  if (!options.name) throw new CliError('Give the new item a name with --name.')
  if (!options.parent) throw new CliError('Say where it goes with --parent <id or path>, or --parent root.')
  const typeId = guid.test(typeName) ? typeName : (await Model.load(client, catalog, typeKind[kind])).find(typeName).id
  const { type, properties } = await loadType(client, kind, typeId)
  if (type.variesByCulture && !options.culture) throw new CliError(`${type.alias} varies by culture. Add --culture.`)
  const changes = readChanges(args, properties, type, options.culture)
  const parent = options.parent === 'root' ? null : kind === 'element' ? await elementFolder(client, options.parent) : await locate(client, catalog, options.parent, { culture: options.culture, kinds: [kind] })
  const culture = type.variesByCulture ? options.culture! : null
  for (const c of changes) if (c.culture && c.culture !== culture) throw new CliError(`Create the ${culture} version first, then add ${c.culture} with "umb set".`)

  const schemas = await valueSchemas(client, catalog, changes.map((c) => c.property.dataType.id))
  await readShortForms(client, schemas, changes, [])
  const values: any[] = []
  applyValues(values, changes)
  const warnings = await checkValues(client, type, schemas, changes, [], values)
  if (options.yes) for (const line of warnings) client.note(clean(line))
  const body: any = {
    parent: parent && { id: parent.id },
    [typeKey[kind]]: { id: typeId },
    ...(kind === 'document' ? { template: type.defaultTemplate ?? null } : {}),
    values,
    variants: [{ culture, segment: null, name: options.name }],
  }
  const id = randomUUID()
  if (options.publish) client.assertAccess('PUT', url(kind, `${id}/publish`))
  const notes = options.yes ? [] : await validationNotes(client, catalog, kind, { ...body, id }, [culture])
  const done = await apply(
    client,
    {
      title: `Create ${type.alias} "${options.name}" under ${parent ? `"${nameOf(parent.item)}" (${parent.id})` : 'the root'}${options.publish ? ', then publish it' : ''}`,
      method: 'POST',
      path: `${managementApi}/${kind}`,
      options: { json: { ...body, id } },
      details: [...diff({}, Object.fromEntries(values.map((v) => [label(v), v.value]))), ...(warnings.length ? ['', ...warnings] : []), ...notes],
      fingerprint: [body, options.publish ?? false],
      warnings: [...warnings, ...notes].filter(Boolean),
    },
    options,
  )
  if (!done) return
  if (changes.length) await assertKept(client, kind, id, changes, values)
  if (options.publish) await publishNow(client, kind, id, [culture], `It is created as a draft (${id}).`)
  say(options, `Created${options.publish ? ' and published' : ''} "${options.name}" (${id}).${options.publish || kind === 'media' ? '' : ` It is a draft until you run: umb publish ${id}`}`, { applied: true, id })
}

/** What points here and what is below. Worth knowing before it goes away. */
async function consequences(client: Client, catalog: Catalog, kind: Kind, id: string, below: string): Promise<{ details: string[]; along?: Plan['along'] }> {
  const ask = async (path: string, query: Query) => {
    const reply = await client.request('GET', `${managementApi}/${path}`, { query, tolerate: [403, 404] })
    return reply.status === 200 ? (reply.data as { total: number; items: any[] }) : { total: 0, items: [] }
  }
  const inside = catalog.operations.some((o) => o.path === url(kind, '{id}/referenced-descendants'))
  const take = 100
  const [direct, children, descendants] = await Promise.all([
    ask(`${kind}/${id}/referenced-by`, { take }),
    ask(`tree/${kind}/children`, { parentId: id, take }),
    inside ? ask(`${kind}/${id}/referenced-descendants`, { take }) : { total: 0, items: [] },
  ])
  const list = ({ total, items }: { total: number; items: any[] }) => `${items.slice(0, 5).map((i) => i.name ?? i.variants?.[0]?.name ?? i.id).join(', ')}${total > 5 ? ', ...' : ''}`
  const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`)
  const all = [direct, children, descendants]
  const details = [
    direct.total ? `${count(direct.total, 'item refers', 'items refer')} to it: ${list(direct)}` : 'No other item refers to it.',
    ...(children.total ? [`${count(children.total, 'item', 'items')} directly below: ${list(children)}`, below] : []),
    ...(descendants.total ? [`Other items refer to ${count(descendants.total, 'item', 'items')} below it.`] : []),
  ]
  return { details, along: { ids: all.flatMap((a) => a.items.map((i) => i.id)), total: all.reduce((sum, a) => sum + a.total, 0) } }
}

/** `only` names the cultures, for a command that knows them. */
export async function publish(client: Client, target: Target, options: ContentOptions, only?: (string | null)[]) {
  const { kind, id, item } = target
  assertPublishable(kind)
  const drafts = item.variants.filter((v: any) => v.state !== 'Published' && v.state !== 'NotCreated').map((v: any) => v.culture ?? null)
  const varies = item.variants.some((v: any) => v.culture)
  const cultures: (string | null)[] = only ?? (options.culture && varies ? [cultureOf(item, options.culture)] : [...new Set<string | null>(drafts)])
  if (!cultures.length) {
    say(options, 'Nothing to publish: there are no unpublished changes.', { applied: false, id })
    return
  }
  const name = nameOf(item)
  const title = `Publish ${kind} "${name}" (${id})${cultures[0] === null ? '' : ` in ${cultures.join(', ')}`}`
  // Only a plan needs this, and it is one more request.
  const changed = options.yes && options.plan === undefined ? [] : await unpublished(client, kind, target, cultures)
  const details = changed ?? ['It is not live yet, so all of it goes live.']
  const done = await apply(client, { title, method: 'PUT', path: url(kind, `${id}/publish`), options: { json: publishBody(cultures) }, details, fingerprint: [cultures, item.values, item.variants.map((v: any) => v.name), details], own: [cultures, item.values, item.variants.map((v: any) => v.name)] }, options)
  if (done) say(options, `Published "${name}" (${id}).`, { applied: true, id })
}

export async function unpublish(client: Client, catalog: Catalog, target: Target, options: ContentOptions) {
  const { kind, id, item } = target
  assertPublishable(kind)
  const culture = options.culture && cultureOf(item, options.culture)
  const title = `Unpublish ${kind} "${nameOf(item)}" (${id})${culture ? ` in ${culture}` : ''}`
  const { details, along } = options.yes && options.plan === undefined ? { details: [] } : await consequences(client, catalog, kind, id, 'Everything below goes offline too.')
  const done = await apply(client, { title, method: 'PUT', path: url(kind, `${id}/unpublish`), options: { json: { cultures: culture ? [culture] : null } }, details, fingerprint: [culture, item.values, item.variants, details], own: [culture, item.values, item.variants], along }, options)
  if (done) say(options, `Unpublished "${nameOf(item)}" (${id}).`, { applied: true, id })
}

export async function trash(client: Client, catalog: Catalog, target: Target, options: ContentOptions) {
  const { kind, id, item } = target
  if (item.isTrashed) throw new CliError(`"${nameOf(item)}" is in the recycle bin already.`)
  const title = `Move ${kind} "${nameOf(item)}" (${id}) and everything below it to the recycle bin`
  const { details, along } = options.yes && options.plan === undefined ? { details: [] } : await consequences(client, catalog, kind, id, 'Everything below goes along.')
  const done = await apply(client, { title, method: 'PUT', path: url(kind, `${id}/move-to-recycle-bin`), details, fingerprint: [item.values, item.variants, details], own: [item.values, item.variants], along }, options)
  if (!done) return
  const restore = catalog.find(`PutRecycleBin${operationName[kind]}ByIdRestore`)
  const parent = restore && (await client.request('GET', `${managementApi}/recycle-bin/${kind}/${id}/original-parent`, { tolerate: [400, 403, 404] }))
  const back = parent?.status === 200 ? `umb api ${restore!.id} id=${id} --body '${JSON.stringify({ target: parent.data?.id ? { id: parent.data.id } : null })}'` : undefined
  say(options, `Moved "${nameOf(item)}" (${id}) to the recycle bin.${back ? `\nTo put it back: ${back}` : ''}`, { applied: true, id, ...(back ? { restore: back } : {}) })
}

/** The new parent for a move or a copy. */
async function destination(client: Client, catalog: Catalog, kind: Kind, reference: string): Promise<{ id: string; item: any } | null> {
  if (reference === 'root') return null
  return kind === 'element' ? elementFolder(client, reference) : locate(client, catalog, reference, { kinds: [kind] })
}

const under = (parent: { id: string; item: any } | null) => (parent ? `under "${nameOf(parent.item)}" (${parent.id})` : 'to the root')

export async function move(client: Client, catalog: Catalog, target: Target, to: string, options: ContentOptions) {
  const { kind, id, item } = target
  if (item.isTrashed) throw new CliError(`"${nameOf(item)}" is in the recycle bin. "umb api restore" shows how to put it back.`)
  const parent = await destination(client, catalog, kind, to)
  const live = kind === 'document' && item.variants.some((v: any) => /^Published/.test(v.state ?? ''))
  const done = await apply(
    client,
    {
      title: `Move ${kind} "${nameOf(item)}" (${id}) ${under(parent)}`,
      method: 'PUT',
      path: url(kind, `${id}/move`),
      options: { json: { target: parent && { id: parent.id } } },
      details: live ? ['It is live, so its address and those of the pages below change at once.'] : [],
      fingerprint: [parent?.id ?? null, item.values, item.variants],
    },
    options,
  )
  if (done) say(options, `Moved "${nameOf(item)}" (${id}) ${under(parent)}.`, { applied: true, id })
}

export async function copy(client: Client, catalog: Catalog, target: Target, to: string, options: ContentOptions & { below?: boolean }) {
  const { kind, id, item } = target
  if (kind === 'media') throw new CliError('Umbraco cannot copy media. Use "umb upload" with the file.')
  if (options.below && kind !== 'document') throw new CliError('--below is for pages. An element has nothing below it.')
  const parent = await destination(client, catalog, kind, to)
  const json = { target: parent && { id: parent.id }, ...(kind === 'document' ? { relateToOriginal: false, includeDescendants: options.below ?? false } : {}) }
  const title = `Copy ${kind} "${nameOf(item)}" (${id})${options.below ? ' and everything below it' : ''} ${under(parent)}`
  const done = await apply(client, { title, method: 'POST', path: url(kind, `${id}/copy`), options: { json }, fingerprint: [json, item.values, item.variants] }, options)
  if (!done) return
  const made = done.headers['umb-generated-resource']
  say(options, `Copied "${nameOf(item)}" ${under(parent)}.${made ? ` The copy is a draft (${made}).` : ''}`, { applied: true, ...(made ? { id: made } : {}) })
}

export async function upload(client: Client, catalog: Catalog, file: string, args: string[], options: ContentOptions & { parent?: string; type?: string }) {
  if (!existsSync(file)) throw new CliError(`There is no file "${file}".`)
  const extension = extname(file).slice(1).toLowerCase()
  const allowed: any[] = (await client.get('item/media-type/allowed', { fileExtension: extension })).items
  const picked = options.type ? allowed.find((t) => t.name.toLowerCase() === options.type!.toLowerCase() || t.id === options.type) : (allowed.find((t) => t.matchedFileExtension) ?? allowed[0])
  if (!picked) throw new CliError(`No media type ${options.type ? `"${options.type}" ` : ''}takes .${extension} files. Allowed here: ${allowed.map((t) => t.name).join(', ') || 'none'}.`)
  const { type, properties } = await loadType(client, 'media', picked.id)
  const changes = readChanges(args, properties, type, options.culture)
  const schemas = await valueSchemas(client, catalog, changes.map((c) => c.property.dataType.id))
  await readShortForms(client, schemas, changes, [])
  const parent = options.parent && options.parent !== 'root' ? await locate(client, catalog, options.parent, { kinds: ['media'] }) : null
  const bytes = readFileSync(file)
  const name = options.name ?? basename(file, extname(file))
  const temporaryFileId = randomUUID()
  const id = randomUUID()
  const values: any[] = [{ alias: 'umbracoFile', culture: null, segment: null, value: { temporaryFileId } }]
  applyValues(values, changes)
  await checkValues(client, type, schemas, changes, [], values)
  const body = { id, parent: parent && { id: parent.id }, mediaType: { id: picked.id }, values, variants: [{ culture: null, segment: null, name }] }
  const path = `${managementApi}/media`
  const prepare = () => {
    const form = new FormData()
    form.set('Id', temporaryFileId)
    form.set('File', new Blob([bytes]), basename(file))
    return client.request('POST', `${managementApi}/temporary-file`, { form })
  }
  const done = await apply(
    client,
    {
      title: `Upload ${basename(file)} (${bytes.length} bytes) as ${type.alias} "${name}" under ${parent ? `"${nameOf(parent.item)}"` : 'the media root'}`,
      method: 'POST',
      path,
      options: { json: body },
      prepare,
      details: diff({}, Object.fromEntries(values.slice(1).map((v) => [label(v), v.value]))),
      fingerprint: [bytes.toString('base64'), name, parent?.id, picked.id, values.slice(1)],
    },
    options,
  )
  if (!done) return
  const saved = await client.get('media/urls', { id })
  const address = saved[0]?.urlInfos?.[0]?.url
  say(options, `Uploaded "${name}" (${id}).${address ? ` ${address}` : ''}`, { applied: true, id, ...(address ? { url: address } : {}) })
}

/** One item of a list: its name per culture when it has several, and its state when it has one. */
function listItem(item: any) {
  const variants: any[] = item.variants ?? []
  const names = [...new Set(variants.map((v) => v.name as string))]
  const states = [...new Set(variants.map((v) => v.state as string).filter(Boolean))]
  return {
    id: item.id as string,
    name: (item.name ?? (names.length === 1 ? names[0] : variants.map((v) => `${v.name} (${v.culture})`).join(' / '))) as string,
    ...(states.length ? { state: states.join(', ') } : {}),
    ...(item.isTrashed ? { isTrashed: true as const } : {}),
  }
}

export const searchable = ['document', 'media', 'element', 'document-type', 'media-type', 'data-type', 'member', 'template']

export interface Found {
  kind: string
  total: number
  items: ReturnType<typeof listItem>[]
  /** Set when the API user may not search this kind. */
  denied?: boolean
}

export async function find(client: Client, catalog: Catalog, query: string, options: { kind?: string; take?: number }): Promise<Found[]> {
  const offered = searchable.filter((k) => catalog.operations.some((o) => o.path === `${managementApi}/item/${k}/search`))
  if (options.kind && !offered.includes(options.kind)) throw new CliError(`Cannot search "${options.kind}". Use one of: ${offered.join(', ')}.${options.kind === 'dictionary' ? ' "umb tree --kind dictionary" lists them.' : ''}`)
  const wanted = options.kind ? [options.kind] : offered.filter((k) => k !== 'member')
  const found = await Promise.all(
    wanted.map(async (kind): Promise<Found> => {
      const reply = await client.request('GET', `${managementApi}/item/${kind}/search`, { query: { query, take: options.take ?? 10 }, tolerate: [403] })
      return reply.status === 403 ? { kind, total: 0, items: [], denied: true } : { kind, total: reply.data.total, items: reply.data.items.map(listItem) }
    }),
  )
  return found.filter((f) => f.total || f.denied)
}

export function renderFound(found: Found[]): string {
  if (!found.some((f) => f.total)) console.error('Nothing found. The search index can lag behind, so "umb tree" may still show it.')
  for (const f of found) {
    if (f.denied) console.error(`This API user may not search ${f.kind}.`)
    if (f.total > f.items.length) console.error(`${f.total - f.items.length} more ${f.kind} results, see them with --kind ${f.kind} --take ${f.total}`)
  }
  return columns(found.flatMap((f) => f.items.map((i) => [f.kind, i.name, [i.state && state(i.state), i.isTrashed && i.state !== 'Trashed' && dim('in the recycle bin')].filter(Boolean).join(', '), dim(i.id)]))).join('\n')
}

export interface Branch extends ReturnType<typeof listItem> {
  hasChildren?: true
  children?: Branch[]
  /** How many siblings below this level --take left out. */
  more?: number
}

export async function tree(client: Client, kind: string, parentId: string | undefined, depth: number, take: number): Promise<{ items: Branch[]; more?: number }> {
  const level = async (path: string, query: Query, left: number): Promise<{ items: Branch[]; more?: number }> => {
    const page = await client.get(`tree/${kind}/${path}`, { ...query, take })
    const items = await each(page.items as any[], async (item): Promise<Branch> => {
      if (!item.hasChildren) return listItem(item)
      if (left <= 1) return { ...listItem(item), hasChildren: true }
      const below = await level('children', { parentId: item.id }, left - 1)
      return { ...listItem(item), children: below.items, ...(below.more ? { more: below.more } : {}) }
    }, 4)
    return { items, ...(page.total > page.items.length ? { more: page.total - page.items.length } : {}) }
  }
  return level(parentId ? 'children' : 'root', { parentId }, depth)
}

export function renderTree(root: { items: Branch[]; more?: number }): string {
  const rows: string[][] = []
  const walk = (items: Branch[], more: number | undefined, indent: string) => {
    for (const item of items) {
      rows.push([`${indent}${item.name}${item.hasChildren ? dim(' ...') : ''}`, item.state ? state(item.state) : '', dim(item.id)])
      if (item.children) walk(item.children, item.more, `${indent}  `)
    }
    if (more) rows.push([dim(`${indent}(${more} more, see them with --take ${items.length + more})`)])
  }
  walk(root.items, root.more, '')
  return columns(rows).join('\n')
}

/** Where an editor opens the item. */
export const editorUrl = (client: Client, kind: Kind, id: string) =>
  `${client.site.origin}/umbraco/section/${{ document: 'content', media: 'media', element: 'library' }[kind]}/workspace/${kind}/edit/${id}`

/** An item for a person. Long values are cut to the terminal. */
export function renderItem(client: Client, item: Awaited<ReturnType<typeof summarize>>): string {
  const byCulture = <T>(value: T | Record<string, T>): [string, T][] => (value && typeof value === 'object' ? Object.entries(value as Record<string, T>) : [['', value as T]])
  const states = item.state === undefined ? [] : byCulture<string>(item.state as string)
  const names = byCulture<string>(item.name as string)
  const width = process.stdout.columns ?? 100
  const aliases = Object.keys(item.values)
  const indent = Math.max(0, ...aliases.map((a) => a.length)) + 2
  let cut = false
  const show = (value: unknown) => {
    // Rich text is its markup, unless it holds blocks too.
    const rich = value as { markup?: string; blocks?: { contentData?: unknown[] } } | null
    const text = typeof value === 'string' ? value : typeof rich?.markup === 'string' && !rich.blocks?.contentData?.length ? rich.markup : JSON.stringify(value)
    const line = oneLine(text, width - indent)
    if (line.endsWith('...') && line !== text) cut = true
    return line
  }
  return [
    ...names.map(([culture, name], i) => [bold(name), culture && dim(culture.replace(/^@/, '')), states[i] && state(states[i][1])].filter(Boolean).join('  ')),
    dim(`${item.type}  ${item.id}${item.isTrashed ? '  in the recycle bin' : ''}`),
    ...item.urls.map((u) => (URL.canParse(u) ? u : client.site.origin + u)),
    editorUrl(client, item.kind, item.id),
    '',
    ...columns(Object.entries(item.values).map(([alias, value]) => [alias, show(value)])),
    ...(cut ? ['', dim('Some values are cut. See everything with --json.')] : []),
  ].join('\n')
}
