import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { Catalog } from './catalog.ts'
import { type Client, managementApi, type Query } from './client.ts'
import { CliError } from './errors.ts'
import { apply, type WriteOptions } from './plan.ts'
import { type ContentType, each, Model, valueSchemas } from './schema.ts'
import { bold, columns, dim, oneLine, state } from './style.ts'
import { type Assignment, change, diff, parseAssignment } from './values.ts'

export type Kind = 'document' | 'media' | 'element'
export const kinds: Kind[] = ['document', 'media', 'element']
const typeKind = { document: 'document-type', media: 'media-type', element: 'document-type' } as const
const typeKey = { document: 'documentType', media: 'mediaType', element: 'documentType' } as const
const operationName = { document: 'Document', media: 'Media', element: 'Element' } as const

const guid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

export interface Target {
  kind: Kind
  id: string
  item: any
}

export interface ContentOptions extends WriteOptions {
  culture?: string
  name?: string
  publish?: boolean
}

const url = (kind: Kind, rest: string) => `${managementApi}/${kind}/${rest}`

/** Finds an item by id, by a backoffice or site address, or by its path on the site such as /articles/. */
export async function locate(client: Client, catalog: Catalog, reference: string, options: { culture?: string; kinds?: Kind[] } = {}): Promise<Target> {
  let id = guid.exec(reference)?.[0]
  if (!id) {
    const path = URL.canParse(reference) ? new URL(reference).pathname : reference
    if (!path.startsWith('/')) throw new CliError(`"${reference}" is not an id or a path. Use "umb find ${reference}" to get the id.`)
    const found = await deliveryItem(client, path, { culture: options.culture }, [404, 401])
    if (!found) throw new CliError(`The Delivery API has nothing published at ${path}${options.culture ? ` in ${options.culture}` : ''}. Use "umb find" or "umb tree" to get the id${options.culture ? '' : ', or add --culture for a path in another language'}.`)
    id = found.id as string
  }
  for (const kind of options.kinds ?? kinds) {
    if (!catalog.operations.some((o) => o.method === 'GET' && o.path === url(kind, '{id}'))) continue
    const reply = await client.request('GET', url(kind, id), { tolerate: [404] })
    if (reply.status === 200) return { kind, id, item: reply.data }
  }
  throw new CliError(`No ${(options.kinds ?? kinds).join(', ')} with id ${id}.`)
}

/** One published item from the Delivery API, by path or id. */
export async function deliveryItem(
  client: Client,
  reference: string,
  options: { culture?: string; startItem?: string; preview?: boolean; media?: boolean; expand?: string; fields?: string },
  tolerate: number[] = [],
): Promise<any | undefined> {
  const path = reference.replace(/^\/|\/$/g, '')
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

const label = (entry: { alias: string; culture?: string | null; segment?: string | null }) =>
  `${entry.alias}${entry.culture ? `@${entry.culture}` : ''}${entry.segment ? `#${entry.segment}` : ''}`

/** An item in the notation `umb set` takes: `alias`, `alias@culture`, `alias@culture#segment`. */
export async function summarize(client: Client, { kind, id, item }: Target) {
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
    urls: urls.filter((u: any) => u.url).map((u: any) => u.url) as string[],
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

/** Reads `alias[@culture][#segment][.path]` and checks it against the type. */
function readChanges(args: string[], properties: any[], type: ContentType, culture?: string): ValueChange[] {
  return args.map((argument) => {
    const assignment = parseAssignment(argument)
    const match = /^([^@#.[\]]+)(?:@([\w-]+))?(?:#([^.[\]]+))?(?:\.(.+)|(\[.+))?$/.exec(assignment.path)
    if (!match) throw new CliError(`"${assignment.path}" is not a property. Use alias, alias@culture or alias.path.`)
    const property = properties.find((p) => p.alias.toLowerCase() === match[1]!.toLowerCase())
    if (!property) throw new CliError(`${type.alias} has no property "${match[1]}". It has: ${properties.map((p) => p.alias).join(', ') || 'none'}.`)
    const wanted = match[2] ?? (property.variesByCulture ? culture : undefined)
    if (property.variesByCulture && !wanted) throw new CliError(`${property.alias} varies by culture. Use ${property.alias}@en-US=... or --culture.`)
    if (!property.variesByCulture && match[2]) throw new CliError(`${property.alias} does not vary by culture. Leave out @${match[2]}.`)
    return { ...assignment, alias: property.alias, culture: wanted ?? null, segment: match[3] ?? null, inside: match[4] ?? match[5], property }
  })
}

const jsonType = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value)

/** Umbraco answers 200 to a value of the wrong type and can store nothing, which loses the old value. */
async function checkValueTypes(client: Client, catalog: Catalog, changes: ValueChange[]) {
  const whole = changes.filter((c) => !c.inside)
  const schemas = await valueSchemas(client, catalog, whole.map((c) => c.property.dataType.id))
  for (const c of whole) {
    const allowed: string[] = [schemas.get(c.property.dataType.id)?.type ?? []].flat()
    if (!allowed.length) continue
    const fits = (value: unknown) => allowed.includes(jsonType(value)) || (jsonType(value) === 'integer' && allowed.includes('number'))
    if (!c.json && !fits(c.value)) {
      try {
        const parsed = JSON.parse(c.value as string)
        if (fits(parsed)) c.value = parsed
      } catch {
        // Reported below.
      }
    }
    if (!fits(c.value)) throw new CliError(`${c.alias} takes ${allowed.join(' or ')}, not ${jsonType(c.value)}. Run "umb schema ${'<type>'}.${c.alias}" for the format, and pass JSON with ${c.alias}:=...`)
  }
}

function applyValues(values: any[], changes: ValueChange[]) {
  for (const c of changes) {
    let entry = values.find((v) => v.alias === c.alias && (v.culture ?? null) === c.culture && (v.segment ?? null) === c.segment)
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
async function validationNotes(client: Client, catalog: Catalog, kind: Kind, body: any, cultures: (string | null)[], id?: string): Promise<string[]> {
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
function culturesToPublish(item: any, culture: string | undefined, changed: (string | null)[] = []): (string | null)[] {
  const all: (string | null)[] = [...new Set<string | null>(item.variants.map((v: any) => v.culture ?? null))]
  if (all.every((c) => c === null)) return [null]
  if (culture) return [culture]
  const named = [...new Set(changed.filter((c) => c !== null))]
  if (named.length && !changed.includes(null)) return named
  const live = item.variants.filter((v: any) => /^Published/.test(v.state ?? '')).map((v: any) => v.culture)
  return [...new Set<string>([...named, ...live])]
}

function assertPublishable(kind: Kind) {
  if (kind === 'media') throw new CliError('Media has no drafts, so there is nothing to publish. Leave out --publish.')
}

export async function set(client: Client, catalog: Catalog, target: Target, args: string[], options: ContentOptions) {
  const { kind, id, item } = target
  if (options.publish) assertPublishable(kind)
  const { type, properties } = await loadType(client, kind, item[typeKey[kind]].id)
  const changes = readChanges(args, properties, type, options.culture)
  if (!changes.length && !options.name) throw new CliError('Nothing to change. Pass alias=value, or --name.')
  await checkValueTypes(client, catalog, changes)

  const put = catalog.need(`Put${operationName[kind]}ById`)
  const before = catalog.project(put.api, put.body?.schema, item)
  const after = structuredClone(before)
  applyValues(after.values, changes)

  const touched = type.variesByCulture ? [...new Set([...changes.map((c) => c.culture), ...(options.name && options.culture ? [options.culture] : [])])] : [null]
  if (options.name) {
    if (type.variesByCulture && !options.culture) throw new CliError('The name varies by culture. Add --culture.')
    const culture = type.variesByCulture ? options.culture! : null
    const variant = after.variants.find((v: any) => (v.culture ?? null) === culture && !v.segment)
    if (variant) variant.name = options.name
    else after.variants.push({ culture, segment: null, name: options.name })
  }
  for (const culture of touched) {
    if (culture && !after.variants.some((v: any) => v.culture === culture)) throw new CliError(`There is no ${culture} version yet. Add --culture ${culture} --name "..." to create it.`)
  }

  const details = diff(before, after)
  if (!details.length) {
    console.log('Nothing to change: it already has these values.')
    return
  }
  const cultures = options.publish ? culturesToPublish(item, options.culture, touched) : []
  if (options.publish) client.assertAccess('PUT', url(kind, `${id}/publish`))
  const notes = options.yes ? [] : await validationNotes(client, catalog, kind, after, touched, id)
  const name = item.variants[0]?.name
  const done = await apply(
    client,
    {
      title: `Update ${kind} "${name}" (${id})${options.publish ? `, then publish ${describeCultures(cultures)}` : ''}`,
      method: 'PUT',
      path: url(kind, id),
      options: { json: after },
      details: [...details, ...notes],
      fingerprint: [after, cultures],
    },
    options,
  )
  if (!done) return
  if (options.publish) await publishNow(client, kind, id, cultures, 'It is saved as a draft.')
  console.log(`${options.publish ? 'Saved and published' : 'Saved'} "${name}" (${id}).${options.publish || kind === 'media' ? '' : ` It is a draft until you run: umb publish ${id}`}`)
}

const describeCultures = (cultures: (string | null)[]) => (cultures[0] === null ? 'it' : cultures.join(', '))

async function publishNow(client: Client, kind: Kind, id: string, cultures: (string | null)[], onFailure: string) {
  try {
    await client.request('PUT', url(kind, `${id}/publish`), { json: publishBody(cultures) })
  } catch (error) {
    if (error instanceof CliError) throw new CliError(`${onFailure} Publishing failed.\n${error.message}`, error.exitCode)
    throw error
  }
}

export async function create(client: Client, catalog: Catalog, typeName: string, args: string[], options: ContentOptions & { parent?: string; kind?: Kind }) {
  const kind = options.kind ?? 'document'
  if (options.publish) assertPublishable(kind)
  if (!options.name) throw new CliError('Give the new item a name with --name.')
  if (!options.parent) throw new CliError('Say where it goes with --parent <id or path>, or --parent root.')
  const typeId = guid.test(typeName) ? typeName : (await Model.load(client, catalog, typeKind[kind])).find(typeName).id
  const { type, properties } = await loadType(client, kind, typeId)
  if (type.variesByCulture && !options.culture) throw new CliError(`${type.alias} varies by culture. Add --culture.`)
  const changes = readChanges(args, properties, type, options.culture)
  await checkValueTypes(client, catalog, changes)
  const parent = options.parent === 'root' ? null : await locate(client, catalog, options.parent, { culture: options.culture, kinds: [kind] })
  const culture = type.variesByCulture ? options.culture! : null
  for (const c of changes) if (c.culture && c.culture !== culture) throw new CliError(`Create the ${culture} version first, then add ${c.culture} with "umb set".`)

  const values: any[] = []
  applyValues(values, changes)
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
      title: `Create ${type.alias} "${options.name}" under ${parent ? `"${parent.item.variants[0]?.name}" (${parent.id})` : 'the root'}${options.publish ? ', then publish it' : ''}`,
      method: 'POST',
      path: `${managementApi}/${kind}`,
      options: { json: { ...body, id } },
      details: [...diff({}, Object.fromEntries(values.map((v) => [label(v), v.value]))), ...notes],
      fingerprint: [body, options.publish ?? false],
    },
    options,
  )
  if (!done) return
  if (options.publish) await publishNow(client, kind, id, [culture], `It is created as a draft (${id}).`)
  console.log(`Created${options.publish ? ' and published' : ''} "${options.name}" (${id}).${options.publish || kind === 'media' ? '' : ` It is a draft until you run: umb publish ${id}`}`)
}

/** How many items point here. Worth knowing before it goes away. */
async function references(client: Client, kind: Kind, id: string): Promise<string[]> {
  const reply = await client.request('GET', url(kind, `${id}/referenced-by`), { query: { take: 5 }, tolerate: [404] })
  const { total = 0, items = [] } = reply.status === 200 ? reply.data : {}
  return total ? [`${total} item${total === 1 ? '' : 's'} refer to it: ${items.map((i: any) => i.name ?? i.id).join(', ')}${total > items.length ? ', ...' : ''}`] : ['No other item refers to it.']
}

export async function publish(client: Client, target: Target, options: ContentOptions) {
  const { kind, id, item } = target
  assertPublishable(kind)
  const drafts = item.variants.filter((v: any) => v.state !== 'Published' && v.state !== 'NotCreated').map((v: any) => v.culture ?? null)
  const cultures = options.culture ? culturesToPublish(item, options.culture) : [...new Set<string | null>(drafts)]
  if (!cultures.length) {
    console.log('Nothing to publish: there are no unpublished changes.')
    return
  }
  const title = `Publish ${kind} "${item.variants[0]?.name}" (${id})${cultures[0] === null ? '' : ` in ${cultures.join(', ')}`}`
  const done = await apply(client, { title, method: 'PUT', path: url(kind, `${id}/publish`), options: { json: publishBody(cultures) }, fingerprint: [cultures, item.values, item.variants.map((v: any) => v.name)] }, options)
  if (done) console.log(`Published "${item.variants[0]?.name}" (${id}).`)
}

export async function unpublish(client: Client, target: Target, options: ContentOptions) {
  const { kind, id, item } = target
  assertPublishable(kind)
  const title = `Unpublish ${kind} "${item.variants[0]?.name}" (${id})${options.culture ? ` in ${options.culture}` : ''}`
  const details = options.yes ? [] : await references(client, kind, id)
  const done = await apply(client, { title, method: 'PUT', path: url(kind, `${id}/unpublish`), options: { json: { cultures: options.culture ? [options.culture] : null } }, details }, options)
  if (done) console.log(`Unpublished "${item.variants[0]?.name}" (${id}).`)
}

export async function trash(client: Client, target: Target, options: ContentOptions) {
  const { kind, id, item } = target
  const title = `Move ${kind} "${item.variants[0]?.name}" (${id}) and everything below it to the recycle bin`
  const details = options.yes ? [] : await references(client, kind, id)
  const done = await apply(client, { title, method: 'PUT', path: url(kind, `${id}/move-to-recycle-bin`), details }, options)
  if (done) console.log(`Moved "${item.variants[0]?.name}" (${id}) to the recycle bin.`)
}

export async function upload(client: Client, catalog: Catalog, file: string, args: string[], options: ContentOptions & { parent?: string; type?: string }) {
  if (!existsSync(file)) throw new CliError(`There is no file "${file}".`)
  const extension = extname(file).slice(1).toLowerCase()
  const allowed: any[] = (await client.get('item/media-type/allowed', { fileExtension: extension })).items
  const picked = options.type ? allowed.find((t) => t.name.toLowerCase() === options.type!.toLowerCase() || t.id === options.type) : (allowed.find((t) => t.matchedFileExtension) ?? allowed[0])
  if (!picked) throw new CliError(`No media type ${options.type ? `"${options.type}" ` : ''}takes .${extension} files. Allowed here: ${allowed.map((t) => t.name).join(', ') || 'none'}.`)
  const { type, properties } = await loadType(client, 'media', picked.id)
  const changes = readChanges(args, properties, type, options.culture)
  await checkValueTypes(client, catalog, changes)
  const parent = options.parent && options.parent !== 'root' ? await locate(client, catalog, options.parent, { kinds: ['media'] }) : null
  const bytes = readFileSync(file)
  const name = options.name ?? basename(file, extname(file))
  const temporaryFileId = randomUUID()
  const id = randomUUID()
  const values: any[] = [{ alias: 'umbracoFile', culture: null, segment: null, value: { temporaryFileId } }]
  applyValues(values, changes)
  const body = { id, parent: parent && { id: parent.id }, mediaType: { id: picked.id }, values, variants: [{ culture: null, segment: null, name }] }
  const path = `${managementApi}/media`
  client.assertAccess('POST', path)
  if (options.yes) {
    const form = new FormData()
    form.set('Id', temporaryFileId)
    form.set('File', new Blob([bytes]), basename(file))
    await client.request('POST', `${managementApi}/temporary-file`, { form })
  }
  const done = await apply(
    client,
    {
      title: `Upload ${basename(file)} (${bytes.length} bytes) as ${type.alias} "${name}" under ${parent ? `"${parent.item.variants[0]?.name}"` : 'the media root'}`,
      method: 'POST',
      path,
      options: { json: body },
      fingerprint: [bytes.toString('base64'), name, parent?.id, picked.id, args],
    },
    options,
  )
  if (!done) return
  const saved = await client.get('media/urls', { id })
  console.log(`Uploaded "${name}" (${id}).${saved[0]?.urlInfos?.[0]?.url ? ` ${saved[0].urlInfos[0].url}` : ''}`)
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
  }
}

const searchable = ['document', 'media', 'element', 'document-type', 'media-type', 'data-type', 'member', 'template', 'dictionary']

export interface Found {
  kind: string
  total: number
  items: ReturnType<typeof listItem>[]
  /** Set when the API user may not search this kind. */
  denied?: boolean
}

export async function find(client: Client, catalog: Catalog, query: string, options: { kind?: string; among?: string[]; take?: number }): Promise<Found[]> {
  const offered = searchable.filter((k) => catalog.operations.some((o) => o.path === `${managementApi}/item/${k}/search`))
  if (options.kind && !offered.includes(options.kind)) throw new CliError(`Cannot search "${options.kind}". Use one of: ${offered.join(', ')}.`)
  const wanted = options.kind ? [options.kind] : offered.filter((k) => options.among?.includes(k) ?? k !== 'member')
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
  return columns(found.flatMap((f) => f.items.map((i) => [f.kind, i.name, i.state ? state(i.state) : '', dim(i.id)]))).join('\n')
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
    ...names.map(([culture, name], i) => [bold(name), culture && dim(culture.slice(1)), states[i] && state(states[i][1])].filter(Boolean).join('  ')),
    dim(`${item.type}  ${item.id}${item.isTrashed ? '  in the recycle bin' : ''}`),
    ...item.urls.map((u) => (URL.canParse(u) ? u : client.site.origin + u)),
    editorUrl(client, item.kind, item.id),
    '',
    ...columns(Object.entries(item.values).map(([alias, value]) => [alias, show(value)])),
    ...(cut ? ['', dim('Some values are cut. See everything with --json.')] : []),
  ].join('\n')
}
