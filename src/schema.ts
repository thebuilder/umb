import type { Catalog } from './catalog.ts'
import { type Client, managementApi } from './client.ts'
import { CliError } from './errors.ts'

/** A document, media or element type as the Management API returns it. */
export type ContentType = Record<string, any> & { id: string; alias: string; name: string }
export type TypeKind = 'document-type' | 'media-type' | 'member-type'

/** Runs a few requests at a time. */
export async function each<T, R>(items: readonly T[], run: (item: T) => Promise<R>, parallel = 8): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(parallel, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        results[i] = await run(items[i]!)
      }
    }),
  )
  return results
}

/** Every item of a paged list. */
export async function pages(client: Client, path: string, query: Record<string, string | number | boolean | undefined> = {}): Promise<any[]> {
  const items: any[] = []
  for (;;) {
    const page = await client.get(path, { ...query, skip: items.length, take: 200 })
    items.push(...page.items)
    if (!page.items.length || items.length >= page.total) return items
  }
}

/** Full entities by id, in batches where the site can. */
async function byIds(client: Client, catalog: Catalog, resource: string, ids: string[]): Promise<any[]> {
  const batch = catalog.operations.some((o) => o.path === `${managementApi}/${resource}/batch`)
  if (!batch) return each(ids, (id) => client.get(`${resource}/${id}`))
  const groups = Array.from({ length: Math.ceil(ids.length / 40) }, (_, i) => ids.slice(i * 40, i * 40 + 40))
  return (await each(groups, (id) => client.get(`${resource}/batch`, { id }))).flatMap((r) => r.items ?? r)
}

/** The content model of a site: its types, and the data types their properties use. */
export class Model {
  readonly types: ContentType[]
  readonly dataTypes: Map<string, any>
  readonly #byId: Map<string, ContentType>

  constructor(types: ContentType[], dataTypes: any[]) {
    this.types = types.sort((a, b) => (a.alias < b.alias ? -1 : 1))
    this.dataTypes = new Map(dataTypes.map((d) => [d.id, d]))
    this.#byId = new Map(types.map((t) => [t.id, t]))
  }

  static async load(client: Client, catalog: Catalog, kind: TypeKind): Promise<Model> {
    const ids: string[] = []
    const walk = async (path: string, parentId?: string): Promise<void> => {
      const items = await pages(client, `tree/${kind}/${path}`, { parentId })
      ids.push(...items.filter((i) => !i.isFolder).map((i) => i.id))
      await each(items.filter((i) => i.hasChildren), (i) => walk('children', i.id), 4)
    }
    await walk('root')
    const types: ContentType[] = await byIds(client, catalog, kind, ids)
    const dataTypeIds = [...new Set(types.flatMap((t) => t.properties.map((p: any) => p.dataType.id as string)))]
    return new Model(types, await byIds(client, catalog, 'data-type', dataTypeIds))
  }

  alias = (id: string) => this.#byId.get(id)?.alias ?? id

  find(aliasOrId: string): ContentType {
    const wanted = aliasOrId.toLowerCase()
    const type = this.types.find((t) => t.id === wanted || t.alias.toLowerCase() === wanted)
    if (type) return type
    const close = this.types.filter((t) => t.alias.toLowerCase().includes(wanted) || t.name.toLowerCase().includes(wanted))
    throw new CliError(`No type "${aliasOrId}".${close.length ? ` Close matches: ${close.map((t) => t.alias).join(', ')}.` : ' Run "umb schema" for the list.'}`)
  }

  /** The type's own properties and the ones it gets from compositions. */
  properties(type: ContentType, seen = new Set<string>()): any[] {
    if (seen.has(type.id)) return []
    seen.add(type.id)
    const parents = (type.compositions ?? []).map((c: any) => this.#byId.get((c.documentType ?? c.mediaType ?? c.memberType).id)).filter(Boolean)
    return [...parents.flatMap((p: ContentType) => this.properties(p, seen)), ...type.properties]
  }

  /** What a property's data type lets editors pick, in a few words. */
  #limits(dataType: any): string {
    const config = Object.fromEntries((dataType?.values ?? []).map((v: any) => [v.alias, v.value]))
    const parts: string[] = []
    if (Array.isArray(config.blocks)) parts.push(`blocks: ${config.blocks.map((b: any) => this.alias(b.contentElementTypeKey)).join(', ')}`)
    if (Array.isArray(config.items)) parts.push(`options: ${config.items.map((i: any) => (typeof i === 'string' ? i : (i.value ?? i.name))).join(', ')}`)
    const filter = config.filter ?? config.allowedContentTypeIds
    if (typeof filter === 'string' && filter) parts.push(`types: ${filter.split(',').map((id) => this.alias(id.trim())).join(', ')}`)
    if (config.multiple === true) parts.push('several')
    if (config.maxChars) parts.push(`max ${config.maxChars} characters`)
    return parts.length ? `  (${parts.join('; ')})` : ''
  }

  describe(type: ContentType): string {
    const children = (type.allowedDocumentTypes ?? type.allowedMediaTypes ?? []).map((a: any) => this.alias((a.documentType ?? a.mediaType).id))
    const facts = [
      type.isElement ? 'element' : undefined,
      type.allowedAsRoot ? 'allowed at root' : undefined,
      type.variesByCulture ? 'varies by culture' : undefined,
      children.length ? `children: ${children.join(', ')}` : undefined,
    ].filter(Boolean)
    const rows = this.properties(type).map((p) => {
      const dataType = this.dataTypes.get(p.dataType.id)
      const flags = [p.validation?.mandatory ? 'required' : '', p.variesByCulture ? 'per culture' : ''].filter(Boolean).join(', ')
      return [p.alias, `${dataType?.editorAlias ?? 'unknown editor'}${this.#limits(dataType)}${flags ? `  ${flags}` : ''}`] as const
    })
    const width = Math.max(0, ...rows.map(([alias]) => alias.length))
    return [`${type.alias}  "${type.name}"  ${type.id}${facts.length ? `  ${facts.join('; ')}` : ''}`, ...rows.map(([alias, rest]) => `  ${alias.padEnd(width)}  ${rest}`)].join('\n')
  }
}

/** JSON Schemas for property values, by data type id. Empty on sites that do not offer them. */
export async function valueSchemas(client: Client, catalog: Catalog, dataTypeIds: string[]): Promise<Map<string, any>> {
  if (!dataTypeIds.length || !catalog.find('GetDataTypeSchemasBatch')) return new Map()
  const reply = await client.get('data-type/schemas/batch', { id: [...new Set(dataTypeIds)] })
  return new Map((reply.items ?? []).filter((i: any) => i.jsonSchema).map((i: any) => [i.id, i.jsonSchema]))
}
