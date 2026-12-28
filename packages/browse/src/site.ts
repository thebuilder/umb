import { type Catalog, type Client, find, type Kind, kinds, managementApi } from '@thebuilder/umbraco-cli'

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

export interface Page extends Ref {
  variants: Variant[]
  typeId: string
  isTrashed: boolean
  urls: { culture: string | null; url: string }[]
  values: { alias: string; editorAlias?: string; culture: string | null; segment: string | null; value: unknown }[]
}

/** What has a name to look up: what pickers point at, and the types of pages and blocks. */
export type Named = Kind | 'document-type' | 'media-type'

export interface Result extends Ref {
  name: string
}

const typeKey = { document: 'documentType', media: 'mediaType', element: 'documentType' } as const
export const pageSize = 100

/** The variant to show for a culture: that one, one that has no culture, or the first. */
export const variantIn = (variants: Variant[], culture: string | null): Variant | undefined =>
  variants.find((v) => v.culture === culture && !v.segment) ?? variants.find((v) => !v.culture) ?? variants[0]

/** Everything the browser reads. It has no way to write. */
export class Site {
  readonly client: Client
  readonly #catalog: Catalog
  readonly #names = new Map<string, Variant[]>()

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
    const items = page.items.map((item: any): TreeItem => ({ kind, id: item.id, variants: item.variants?.length ? item.variants : [{ name: item.name, culture: null }], hasChildren: item.hasChildren, isFolder: item.isFolder ?? false }))
    return { items, total: page.total }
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

  async search(query: string): Promise<Result[]> {
    const found = await find(this.client, this.#catalog, query, { among: kinds, take: 20 })
    return found.flatMap((f) => f.items.map((i) => ({ kind: f.kind as Kind, id: i.id, name: i.name })))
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
  }
}
