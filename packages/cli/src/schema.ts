import type { Catalog } from './catalog.ts'
import { type Client, managementApi } from './client.ts'
import { CliError } from './errors.ts'
import { bold, cleanAll, columns, dim } from './style.ts'
import { nearest } from './values.ts'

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
export async function byIds(client: Client, catalog: Catalog, resource: string, ids: string[]): Promise<any[]> {
  const batch = catalog.operations.some((o) => o.path === `${managementApi}/${resource}/batch`)
  if (!batch) return each(ids, (id) => client.get(`${resource}/${id}`))
  const groups = Array.from({ length: Math.ceil(ids.length / 40) }, (_, i) => ids.slice(i * 40, i * 40 + 40))
  return (await each(groups, (id) => client.get(`${resource}/batch`, { id }))).flatMap((r) => r.items ?? r)
}

/** The ids of the types a picker allows. */
function pickedTypes(dataType: any): string[] {
  const value = (alias: string) => dataType?.values?.find((v: any) => v.alias === alias)?.value
  const filter = value('filter') ?? value('allowedContentTypeIds')
  return typeof filter === 'string' ? filter.split(',').map((id) => id.trim()).filter(Boolean) : []
}

/** The content model of a site: its types, and the data types their properties use. */
export class Model {
  readonly types: ContentType[]
  readonly dataTypes: Map<string, any>
  readonly #byId: Map<string, ContentType>
  /** The names of types of another kind, which pickers can name: a page can hold a media picker. */
  readonly #others: Map<string, string>

  constructor(types: ContentType[], dataTypes: any[], others = new Map<string, string>()) {
    this.#others = others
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
    const dataTypes = await byIds(client, catalog, 'data-type', dataTypeIds)
    const other = [...new Set(dataTypes.flatMap(pickedTypes))].filter((id) => !ids.includes(id))
    const names = new Map<string, string>()
    for (const resource of other.length ? ['document-type', 'media-type'] : []) {
      if (resource === kind) continue
      const reply = await client.request('GET', `${managementApi}/item/${resource}`, { query: { id: other }, tolerate: [403, 404] })
      if (reply.status === 200) for (const item of reply.data) names.set(item.id, item.name)
    }
    return new Model(types, dataTypes, names)
  }

  alias = (id: string) => this.#byId.get(id)?.alias ?? this.#others.get(id) ?? id

  find(aliasOrId: string): ContentType {
    const wanted = aliasOrId.toLowerCase()
    const type = this.types.find((t) => t.id === wanted || t.alias.toLowerCase() === wanted)
    if (type) return type
    const close = this.types.filter((t) => t.alias.toLowerCase().includes(wanted) || t.name.toLowerCase().includes(wanted))
    const near = nearest(aliasOrId, this.types.map((t) => t.alias))
    throw new CliError(`No type "${aliasOrId}".${close.length ? ` Close matches: ${close.map((t) => t.alias).join(', ')}.` : `${near ? ` Did you mean "${near}"?` : ''} Run "umb schema" for the list.`}`)
  }

  /** The type's own properties and the ones it gets from compositions. */
  properties(type: ContentType, seen = new Set<string>()): any[] {
    if (seen.has(type.id)) return []
    seen.add(type.id)
    const parents = (type.compositions ?? []).map((c: any) => this.#byId.get((c.documentType ?? c.mediaType ?? c.memberType).id)).filter(Boolean)
    return [...parents.flatMap((p: ContentType) => this.properties(p, seen)), ...type.properties]
  }

  /** What a property's data type lets editors pick. */
  #limits(dataType: any): Record<string, unknown> {
    const config = Object.fromEntries((dataType?.values ?? []).map((v: any) => [v.alias, v.value]))
    const limits: Record<string, unknown> = {}
    if (Array.isArray(config.blocks)) limits.blocks = config.blocks.map((b: any) => this.alias(b.contentElementTypeKey))
    if (Array.isArray(config.items)) limits.options = config.items.map((i: any) => (typeof i === 'string' ? i : (i.value ?? i.name)))
    const types = pickedTypes(dataType)
    if (types.length) limits.types = types.map(this.alias)
    if (config.multiple === true) limits.several = true
    if (config.maxChars) limits.maxCharacters = config.maxChars
    return limits
  }

  /** The type in the terms an editor or a frontend needs, without Umbraco's bookkeeping. */
  summary(type: ContentType) {
    return {
      alias: type.alias,
      name: type.name,
      id: type.id,
      ...(type.isElement ? { element: true } : {}),
      ...(type.allowedAsRoot ? { allowedAtRoot: true } : {}),
      ...(type.variesByCulture ? { variesByCulture: true } : {}),
      children: (type.allowedDocumentTypes ?? type.allowedMediaTypes ?? []).map((a: any) => this.alias((a.documentType ?? a.mediaType).id)) as string[],
      properties: this.properties(type).map((p) => {
        const dataType = this.dataTypes.get(p.dataType.id)
        return {
          alias: p.alias as string,
          editor: (dataType?.editorAlias ?? 'unknown') as string,
          ...(p.validation?.mandatory ? { required: true } : {}),
          ...(p.variesByCulture ? { perCulture: true } : {}),
          ...this.#limits(dataType),
        } as Record<string, unknown> & { alias: string; editor: string }
      }),
    }
  }

  describe(type: ContentType): string {
    const { alias, name, id, children, properties, ...flags } = cleanAll(this.summary(type))
    const words = { element: 'element', allowedAtRoot: 'allowed at root', variesByCulture: 'varies by culture' }
    const facts = [...Object.keys(flags).map((f) => words[f as keyof typeof words]), children.length ? `children: ${children.join(', ')}` : ''].filter(Boolean)
    const rows = properties.map(({ alias, editor, required, perCulture, ...limits }) => {
      const notes = [
        required && 'required',
        perCulture && 'per culture',
        ...Object.entries(limits).map(([k, v]) => (k === 'several' ? 'several' : k === 'maxCharacters' ? `max ${v} characters` : `${k}: ${[v].flat().join(', ')}`)),
      ].filter(Boolean)
      return [`  ${alias}`, editor.replace(/^Umbraco\./, ''), notes.join('; ')]
    })
    return [...columns([[bold(alias), name, dim(id)]]), ...(facts.length ? columns([['', dim(facts.join('; '))]]) : []), ...columns(rows)].join('\n')
  }
}

/** JSON Schemas for property values, by data type id. Empty on sites that do not offer them. */
export async function valueSchemas(client: Client, catalog: Catalog, dataTypeIds: string[]): Promise<Map<string, any>> {
  if (!dataTypeIds.length || !catalog.find('GetDataTypeSchemasBatch')) return new Map()
  const reply = await client.get('data-type/schemas/batch', { id: [...new Set(dataTypeIds)] })
  return new Map((reply.items ?? []).filter((i: any) => i.jsonSchema).map((i: any) => [i.id, i.jsonSchema]))
}
