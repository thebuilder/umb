import { createHash } from 'node:crypto'
import type { Client } from './client.ts'
import { CliError } from './errors.ts'

const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const typeOf = (value: unknown) => (value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value)

/** Where a value does not fit its JSON Schema. Knows the keywords that Umbraco's schemas for property values use. */
export function mismatches(schema: any, value: any, at = ''): string[] {
  if (!schema || typeof schema !== 'object') return []
  const options: any[] | undefined = schema.oneOf ?? schema.anyOf
  if (options) {
    const found = options.map((o) => mismatches(o, value, at))
    return found.some((f) => !f.length) ? [] : (found.find((f, i) => [options[i].type].flat().includes(typeOf(value)) && f.length) ?? found[0] ?? [])
  }
  const where = at || 'it'
  const allowed: string[] = [schema.type ?? []].flat()
  const type = typeOf(value)
  // "null" alone means that the data type has this turned off. Umbraco accepts a value there and leaves it out.
  if (allowed.length && allowed.join() !== 'null' && !allowed.includes(type) && !(type === 'integer' && allowed.includes('number'))) {
    return [`${where} must be ${allowed.join(' or ')}, not ${type}`]
  }
  if (schema.enum && !schema.enum.includes(value)) return [`${where} must be one of ${schema.enum.join(', ')}`]
  if (typeof value === 'string') {
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return [`${where} may have ${schema.maxLength} characters, not ${value.length}`]
    if (schema.format === 'uuid' && !guid.test(value) && !/^[0-9a-f]{32}$/i.test(value)) return [`${where} must be an id, not "${value}"`]
  }
  if (Array.isArray(value)) {
    if (value.length > (schema.maxItems ?? Infinity)) return [`${where} may have ${schema.maxItems} item${schema.maxItems === 1 ? '' : 's'}, not ${value.length}`]
    return value.flatMap((v, i) => mismatches(schema.items, v, `${at}[${i}]`))
  }
  if (value && typeof value === 'object') {
    const without = (schema.required ?? []).filter((name: string) => !(name in value)).map((name: string) => `${where} needs "${name}"`)
    return [...without, ...Object.entries(schema.properties ?? {}).flatMap(([name, s]) => (name in value ? mismatches(s, value[name], at ? `${at}.${name}` : name) : []))]
  }
  return []
}

const isMediaPicker = (schema: any) => Boolean(schema?.items?.properties?.mediaKey)
const picked = (schema: any): string[] | undefined => (schema?.items?.properties?.unique ? schema.items.properties.type?.enum : undefined)
const isRichText = (schema: any) => Boolean(schema?.properties?.markup)

/** What `umb set` takes for a value besides its full JSON. */
export function shortForm(alias: string, schema: any): string | undefined {
  if (isRichText(schema)) return `${alias}=@file.html`
  if (isMediaPicker(schema)) return `${alias}=<media id>`
  return picked(schema) && `${alias}=<id>,<id>`
}

/** The same key for the same media on the same property, so a plan's id stays the same from run to run. */
export function keyFor(...parts: string[]): string {
  const hash = createHash('sha256').update(parts.join('\n')).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

const namesOf = async (client: Client, kind: string, ids: string[]): Promise<string[] | undefined> => {
  const reply = await client.request('GET', `/umbraco/management/api/v1/item/${kind}`, { query: { id: ids }, tolerate: [403, 404] })
  return reply.status === 200 ? reply.data.map((i: any) => i.id as string) : undefined
}

/** Turns text into the value an editor needs: HTML into rich text, and ids into what a picker stores. */
export async function expand(client: Client, schema: any, alias: string, text: string, current: any): Promise<unknown> {
  if (isRichText(schema)) return { blocks: { layout: {}, contentData: [], settingsData: [], expose: [] }, ...current, markup: text }
  const ids = text.split(',').map((id) => id.trim().toLowerCase())
  if (!ids.every((id) => guid.test(id))) return text
  const known = (match: (item: any) => boolean) => (Array.isArray(current) ? current.find(match) : undefined)
  if (isMediaPicker(schema)) return ids.map((id) => known((i) => i.mediaKey === id) ?? { key: keyFor(alias, id), mediaKey: id })
  const kinds = picked(schema)
  if (!kinds) return text
  const found = await Promise.all(kinds.map(async (kind) => ({ kind, ids: (await namesOf(client, kind, ids)) ?? [] })))
  return ids.map((id) => {
    const type = found.find((f) => f.ids.includes(id))?.kind
    if (!type) throw new CliError(`${alias}: there is no ${kinds.join(' or ')} with id ${id}.`)
    return { type, unique: id }
  })
}

/** The items a value points to, as `kind id`. */
function links(value: any, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) links(v, found)
  else if (value && typeof value === 'object') {
    if (typeof value.mediaKey === 'string') found.add(`media ${value.mediaKey.toLowerCase()}`)
    if (typeof value.unique === 'string' && ['document', 'media', 'member'].includes(value.type)) found.add(`${value.type} ${value.unique.toLowerCase()}`)
    for (const v of Object.values(value)) links(v, found)
  }
  return found
}

/** Umbraco drops a pick of something that does not exist, without a word. */
export async function assertLinksExist(client: Client, label: string, before: unknown, after: unknown) {
  const old = links(before)
  const added = [...links(after)].filter((l) => !old.has(l)).map((l) => l.split(' ') as [string, string])
  for (const kind of new Set(added.map(([k]) => k))) {
    const ids = added.filter(([k]) => k === kind).map(([, id]) => id)
    const there = await namesOf(client, kind, ids)
    const gone = there && ids.filter((id) => !there.includes(id))
    if (gone?.length) throw new CliError(`${label}: there is no ${kind} with id ${gone.join(', ')}. Umbraco would leave it out.`)
  }
}

/** Block editors show a block only when `layout` and `expose` name it too. */
export function incompleteBlocks(label: string, value: any): string[] {
  const holder = value?.blocks?.contentData ? value.blocks : value
  if (!Array.isArray(holder?.contentData)) return []
  const layout = JSON.stringify([holder.layout, value.markup ?? '']).toLowerCase()
  const shown = JSON.stringify(holder.expose ?? []).toLowerCase()
  return holder.contentData.flatMap((block: any) => {
    const key = String(block.key).toLowerCase()
    const without = [!layout.includes(key) && 'layout', !shown.includes(key) && 'expose'].filter(Boolean)
    return without.length ? [`${label}: ${without.join(' and ')} ${without.length > 1 ? 'do' : 'does'} not name block ${block.key}, so it will not show.`] : []
  })
}

const isEmpty = (value: any) => value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)

/** Whether Umbraco kept less than what was sent. It may add to a value or write it in another way. */
export function lost(sent: any, stored: any): boolean {
  if (isEmpty(sent)) return false
  if (isEmpty(stored)) return true
  if (Array.isArray(sent)) return Array.isArray(stored) && (stored.length < sent.length || sent.some((v, i) => lost(v, stored[i])))
  if (typeof sent !== 'object' || typeof stored !== 'object') return false
  return Object.keys(sent).some((k) => k in stored && k !== 'focalPoint' && k !== 'crops' && lost(sent[k], stored[k]))
}
