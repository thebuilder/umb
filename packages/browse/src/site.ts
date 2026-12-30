import { type Catalog, CliError, type Client, Exit, type Kind, kinds, loadType, locate, managementApi, publish, set } from '@thebuilder/umbraco-cli'

export interface Ref {
  kind: Kind
  id: string
}

export interface Variant {
  name: string
  culture: string | null
  segment?: string | null
  state?: string
}

export interface TreeItem extends Ref {
  variants: Variant[]
  hasChildren: boolean
  isFolder: boolean
}

export interface PageValue {
  alias: string
  editorAlias?: string
  culture: string | null
  segment: string | null
  value: unknown
}

/** A property of the page's type. */
export interface Property {
  alias: string
  name: string
  variesByCulture: boolean
  dataType: { id: string }
}

/** What can be done to an item: give one value a new content, or publish it. */
export type Change = { field: PageValue; value: unknown } | { publish: string | null }

/** A change that waits for a yes. The id stands for the item as it is now. */
export interface Proposal {
  id: string
  details: string[]
}

export interface Page extends Ref {
  variants: Variant[]
  typeId: string
  isTrashed: boolean
  urls: { culture: string | null; url: string }[]
  values: PageValue[]
  /** Every property the type has, once it is read. */
  properties?: Property[]
}

/** What has a name to look up: what pickers point at, and the types of pages and blocks. */
export type Named = Kind | 'document-type' | 'media-type'

export interface Result extends Ref {
  variants: Variant[]
  isTrashed: boolean
  /** What it lies under, from the root down. */
  path: Variant[][]
}

/** Whether someone gave an address or an id, and not words to search for. */
export const isReference = (text: string) => /^(https?:\/\/|\/)|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(text)

const typeKey = { document: 'documentType', media: 'mediaType', element: 'documentType' } as const
/** How many items of a list are read at a time. Umbraco wants `skip` to be a multiple of it. */
export const pageSize = 50

/** Folders in the library have a name and no variants. */
const variantsOf = (item: any): Variant[] => (item.variants?.length ? item.variants : [{ name: item.name, culture: null }])

/** The variant to show for a culture: that one, one that has no culture, or the first. */
export const variantIn = (variants: Variant[], culture: string | null): Variant | undefined =>
  variants.find((v) => v.culture === culture && !v.segment) ?? variants.find((v) => !v.culture) ?? variants[0]

/** Every request the browser makes. Writes go through the CLI's own `set` and `publish`. */
export class Site {
  readonly client: Client
  readonly #catalog: Catalog
  readonly #names = new Map<string, Variant[]>()
  readonly #types = new Map<string, Promise<Property[]>>()

  constructor(client: Client, catalog: Catalog) {
    this.client = client
    this.#catalog = catalog
  }

  /** The trees this version of Umbraco has. The library came with 18. */
  get kinds(): Kind[] {
    return kinds.filter((kind) => this.#catalog.operations.some((o) => o.path === `${managementApi}/tree/${kind}/root`))
  }

  async children(kind: Kind, parentId: string | undefined, skip: number): Promise<{ items: TreeItem[]; total: number }> {
    const page = await this.client.get(`tree/${kind}/${parentId ? 'children' : 'root'}`, { parentId, skip, take: pageSize })
    const items = page.items.map((item: any): TreeItem => ({ kind, id: item.id, variants: variantsOf(item), hasChildren: item.hasChildren, isFolder: item.isFolder ?? false }))
    return { items, total: page.total }
  }

  /** Where an item stands among its siblings, or undefined when the site does not say. */
  async position({ kind, id }: Ref): Promise<number | undefined> {
    const reply = await this.client.request('GET', `${managementApi}/tree/${kind}/siblings`, { query: { target: id, before: 0, after: 0 }, tolerate: [400, 404] })
    const at = reply.data?.items?.findIndex((i: any) => i.id === id) ?? -1
    return at < 0 ? undefined : reply.data.totalBefore + at
  }

  /** The ids from the root down to the parent. */
  async ancestors({ kind, id }: Ref): Promise<string[]> {
    const items: { id: string }[] = await this.client.get(`tree/${kind}/ancestors`, { descendantId: id })
    return items.map((i) => i.id).filter((i) => i !== id)
  }

  async page({ kind, id }: Ref): Promise<Page> {
    const [item, urls] = await Promise.all([this.client.get(`${kind}/${id}`), kind === 'element' ? [] : this.client.get(`${kind}/urls`, { id })])
    return {
      kind,
      id,
      variants: item.variants,
      typeId: item[typeKey[kind]].id,
      isTrashed: item.isTrashed ?? false,
      urls: (urls[0]?.urlInfos ?? []).filter((u: any) => u.url),
      values: item.values,
    }
  }

  /** The properties of a type, the ones from compositions included. */
  properties({ kind, typeId }: Page): Promise<Property[]> {
    const known = this.#types.get(typeId)
    if (known) return known
    const read = loadType(this.client, kind, typeId).then((t) => t.properties as Property[])
    this.#types.set(typeId, read)
    read.catch(() => this.#types.delete(typeId))
    return read
  }

  dataType(id: string): Promise<{ editorAlias: string; values?: { alias: string; value: unknown }[] }> {
    return this.client.get(`data-type/${id}`)
  }

  /** What a change would do. Undefined when it would do nothing. */
  async propose(ref: Ref, change: Change): Promise<Proposal | undefined> {
    return this.#change(ref, change)
  }

  /** Does it, unless the item is no longer what the proposal was made for. */
  async accept(ref: Ref, change: Change, proposal: Proposal) {
    await this.#change(ref, change, proposal.id)
  }

  async #change({ kind, id }: Ref, change: Change, plan?: string): Promise<Proposal | undefined> {
    let proposal: Proposal | undefined
    const target = { kind, id, item: await this.client.get(`${kind}/${id}`) }
    const options = { yes: plan !== undefined, plan, show: ({ details }: { details?: string[] }, planId: string) => void (proposal = { id: planId, details: details ?? [] }) }
    if ('publish' in change) await publish(this.client, target, { ...options, culture: change.publish ?? undefined })
    else {
      const { alias, culture } = change.field
      await set(this.client, this.#catalog, target, [`${alias}${culture ? `@${culture}` : ''}:=${JSON.stringify(change.value)}`], options)
    }
    return proposal
  }

  /** Items by words in their name, or the one item at an address or with an id. */
  async search(query: string): Promise<{ results: Result[]; totals: Partial<Record<Kind, number>> }> {
    if (isReference(query)) {
      try {
        return { results: await this.describe([await locate(this.client, this.#catalog, query)]), totals: {} }
      } catch (error) {
        // Not there is an answer, the rest is not.
        if (error instanceof CliError && error.exitCode === Exit.usage) return { results: [], totals: {} }
        throw error
      }
    }
    const totals: Partial<Record<Kind, number>> = {}
    const found = this.kinds.map(async (kind) => {
      const reply = await this.client.request('GET', `${managementApi}/item/${kind}/search`, { query: { query, take: 20 }, tolerate: [403] })
      if (reply.status !== 200) return []
      totals[kind] = reply.data.total
      return this.#withPaths(kind, reply.data.items)
    })
    return { results: (await Promise.all(found)).flat(), totals }
  }

  /** The same for items we know, in their order. Leaves out what is gone. */
  async describe(refs: Ref[]): Promise<Result[]> {
    const found = [...Map.groupBy(refs, (r) => r.kind)].map(async ([kind, group]) => this.#withPaths(kind, await this.client.get(`item/${kind}`, { id: group.map((r) => r.id) })))
    const results = (await Promise.all(found)).flat()
    return refs.flatMap((r) => results.find((x) => x.id === r.id) ?? [])
  }

  async #withPaths(kind: Kind, items: any[]): Promise<Result[]> {
    if (!items.length) return []
    const reply = await this.client.request('GET', `${managementApi}/item/${kind}/ancestors`, { query: { id: items.map((i) => i.id) }, tolerate: [403, 404] })
    const paths: any[] = reply.status === 200 ? reply.data : []
    return items.map((item) => ({
      kind,
      id: item.id,
      variants: variantsOf(item),
      isTrashed: item.isTrashed ?? false,
      path: (paths.find((p) => p.id === item.id)?.ancestors ?? []).map(variantsOf),
    }))
  }

  name(kind: Named, id: string, culture: string | null): string | undefined {
    const variants = this.#names.get(`${kind}/${id}`)
    return variants && (variantIn(variants, culture)?.name ?? '')
  }

  /** Looks up names, so a page can show them instead of ids. An empty name is something deleted or hidden. */
  async loadNames(refs: { kind: Named; id: string }[]) {
    const missing = Map.groupBy(refs.filter((r) => !this.#names.has(`${r.kind}/${r.id}`)), (r) => r.kind)
    await Promise.all(
      [...missing].map(async ([kind, group]) => {
        const ids = [...new Set(group.map((r) => r.id))]
        for (let i = 0; i < ids.length; i += 40) {
          const some = ids.slice(i, i + 40)
          const reply = await this.client.request('GET', `${managementApi}/item/${kind}`, { query: { id: some }, tolerate: [403, 404] })
          const items: any[] = reply.status === 200 ? reply.data : []
          for (const id of some) {
            const item = items.find((x) => x.id === id)
            this.#names.set(`${kind}/${id}`, item?.variants?.length ? item.variants : item?.name ? [{ name: item.name, culture: null }] : [])
          }
        }
      }),
    )
  }

  forget() {
    this.#names.clear()
    this.#types.clear()
  }
}
