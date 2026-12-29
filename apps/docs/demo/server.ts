/**
 * The part of Umbraco the demo needs, over the recorded content in site.json. Changes stay in `state`, so the
 * page can hand them to the next command. What it does not know it says so about, as Umbraco would.
 */
export interface Answer {
  status: number
  headers?: Record<string, string>
  data?: unknown
}

export interface State {
  /** Documents, media and elements that were changed or made here. */
  entities: Record<string, any>
  /** What visitors see of the pages that were published here. */
  delivery: Record<string, any>
}

type Kind = 'document' | 'media' | 'element'
const contentKinds = ['document', 'media', 'element']
const managementApi = /^\/umbraco\/management\/api\/v[\d.]+\/(.+)$/
const deliveryApi = '/umbraco/delivery/api/v2/'

const ok = (data?: unknown): Answer => ({ status: 200, data })
const problem = (status: number, title: string, detail?: string): Answer => ({ status, data: { type: 'Error', title, status, detail } })
const page = (items: any[], query: URLSearchParams): Answer => {
  const skip = Number(query.get('skip') ?? 0)
  return ok({ total: items.length, items: items.slice(skip, skip + Number(query.get('take') ?? 100)) })
}
const notHere = problem(404, 'Not in this demo', 'The demo has a small sample site. Your own site answers this.')

export const emptyState = (): State => ({ entities: {}, delivery: {} })

export function createSite(site: any, state: State) {
  const now = () => new Date().toISOString()

  const entity = (kind: string, id: string) => (contentKinds.includes(kind) ? state.entities[id] : undefined) ?? site.entities[kind]?.find((e: any) => e.id === id)

  /** The nodes of a tree, with the names and states as they are now. Pages in the recycle bin are not in it. */
  function nodes(kind: string): any[] {
    const recorded = (site.trees[kind] ?? []) as any[]
    if (!contentKinds.includes(kind)) return recorded
    const made = Object.values(state.entities).filter((e) => e.kind === kind && !recorded.some((n) => n.id === e.id))
    const all = [
      ...recorded.map((n) => ({ ...n, ...(state.entities[n.id]?.moved && { parent: state.entities[n.id].parent }), variants: variants(kind, n.id) ?? n.variants })),
      ...made.map((e) => ({ id: e.id, parent: e.parent, isFolder: false, isTrashed: false, noAccess: false, isProtected: false, documentType: e.documentType, mediaType: e.mediaType, flags: [], variants: variants(kind, e.id) })),
    ]
    const gone = (n: any): boolean => Boolean(state.entities[n.id]?.isTrashed) || (n.parent && all.some((p) => p.id === n.parent.id && gone(p)))
    const left = all.filter((n) => !gone(n))
    return left.map((n) => ({ ...n, hasChildren: left.some((c) => c.parent?.id === n.id) }))
  }

  const variants = (kind: string, id: string) => entity(kind, id)?.variants?.map((v: any) => ({ id: v.id, flags: [], ...(v.state && { state: v.state }), name: v.name, culture: v.culture }))

  /** An item as pickers and search show it. */
  const item = (kind: string, id: string) => {
    if (!contentKinds.includes(kind)) return site.items[kind]?.find((i: any) => i.id === id)
    const node = nodes(kind).find((n) => n.id === id)
    if (node) return node
    const known = entity(kind, id)
    return known && { ...known, values: undefined, variants: variants(kind, id), isTrashed: true, hasChildren: false, parent: null }
  }

  const ancestors = (kind: string, id: string): any[] => {
    const parent = nodes(kind).find((n) => n.id === id)?.parent
    return parent ? [...ancestors(kind, parent.id), item(kind, parent.id)] : []
  }

  const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

  function urls(kind: string, id: string) {
    if (site.urls[id]) return site.urls[id]
    const made = state.entities[id]
    if (!made || kind !== 'document' || !state.delivery[id]) return []
    return [{ culture: null, message: null, provider: 'umbUrlProvider', url: state.delivery[id].route.path }]
  }

  const delivered = (id: string) => (state.entities[id]?.isTrashed || state.delivery[id] === null ? undefined : (state.delivery[id] ?? site.delivery[id]))
  const allDelivered = () => [...new Set([...Object.keys(site.delivery), ...Object.keys(state.delivery)])].map(delivered).filter(Boolean)

  /** What the Delivery API shows after a publish. Values that it writes in another form keep the one they had. */
  function publish(id: string) {
    const made = entity('document', id)
    if (!made) return
    const type = site.entities['document-type'].find((t: any) => t.id === made.documentType.id)
    const name = made.variants[0].name
    const parent = made.parent && delivered(made.parent.id)
    const before = delivered(id) ?? {
      contentType: type.alias, name, createDate: now(), id, cultures: {},
      route: { path: `${parent?.route.path ?? '/'}${slug(name)}/`, queryString: null, startItem: { id: site.trees.document[0].id, path: 'home' } },
      properties: Object.fromEntries(type.properties.map((p: any) => [p.alias, null])),
    }
    const properties = { ...before.properties }
    for (const v of made.values) if ((!v.culture || v.culture === 'en-US') && ['string', 'number', 'boolean'].includes(typeof v.value)) properties[v.alias] = v.value
    state.delivery[id] = { ...before, name, updateDate: now(), properties }
  }

  /** What is live of an item, as the Management API shows it. The recorded pages were live as they are. */
  const live = (kind: string, id: string) => {
    const shown = state.entities[id]?.live ?? site.entities[kind]?.find((e: any) => e.id === id)
    return shown?.variants.some((v: any) => /^Published/.test(v.state ?? '')) ? shown : undefined
  }

  function change(kind: Kind, id: string, action: string | undefined, method: string, body: any): Answer {
    const current = entity(kind, id)
    if (!current) return problem(404, 'Not Found', `The requested ${kind} could not be found`)
    const next = structuredClone({ ...current, kind, live: live(kind, id) })
    state.entities[id] = next
    const inCultures = (list?: (string | null)[] | null) => next.variants.filter((v: any) => !list?.length || list.includes(v.culture))
    if (method === 'PUT' && !action) {
      const editors = (alias: string) => next.values.find((v: any) => v.alias === alias)?.editorAlias
      next.values = body.values.map((v: any) => ({ editorAlias: editors(v.alias), ...v }))
      for (const v of body.variants) {
        const known = next.variants.find((x: any) => x.culture === v.culture)
        if (known) Object.assign(known, { name: v.name, updateDate: now() })
        else next.variants.push({ ...v, id: v.id ?? next.variants[0]?.id, state: 'Draft', createDate: now(), updateDate: now(), publishDate: null })
      }
      for (const v of next.variants) if (v.state === 'Published') v.state = 'PublishedPendingChanges'
      return ok()
    }
    if (action === 'publish') {
      for (const v of inCultures(body?.publishSchedules?.map((s: any) => s.culture))) Object.assign(v, { state: 'Published', publishDate: now() })
      next.live = structuredClone({ values: next.values, variants: next.variants })
      if (kind === 'document') publish(id)
      return ok()
    }
    if (action === 'unpublish') {
      for (const v of inCultures(body?.cultures)) v.state = 'Draft'
      if (next.variants.every((v: any) => v.state === 'Draft')) next.live = { variants: [], values: [] }
      if (next.variants.every((v: any) => v.state === 'Draft')) state.delivery[id] = null
      return ok()
    }
    if (action === 'move') {
      Object.assign(next, { parent: body.target, moved: true })
      return ok()
    }
    if (action === 'move-to-recycle-bin' || (method === 'DELETE' && !action)) {
      next.isTrashed = true
      return ok()
    }
    delete state.entities[id]
    return notHere
  }

  function management(method: string, path: string, query: URLSearchParams, body: any): Answer {
    const [first = '', second = '', third] = path.split('/')
    const ids = query.getAll('id')
    if (path === 'security/back-office/token') return ok({ access_token: 'demo', expires_in: 3600 })
    if (path === 'server/status') return ok({ serverStatus: 'Run' })
    if (path === 'server/information') return ok(site.server)
    if (path === 'user/current') return ok(site.user)
    if (path === 'language') return page(site.languages, query)
    if (path === 'redirect-management') return ok({ status: 'Enabled', userIsAdmin: false, total: 0, items: [] })
    if (path === 'data-type/schemas/batch') return ok({ total: ids.length, items: site.schemas.filter((s: any) => ids.includes(s.id)) })

    if (first === 'tree' && method === 'GET' && site.trees[second]) {
      if (third === 'root') return page(nodes(second).filter((n) => !n.parent), query)
      if (third === 'children') return page(nodes(second).filter((n) => n.parent?.id === query.get('parentId')), query)
      if (third === 'ancestors') return ok([...ancestors(second, query.get('descendantId')!), item(second, query.get('descendantId')!)].filter(Boolean))
    }
    if (first === 'item' && method === 'GET') {
      if (third === 'search') {
        const words = (query.get('query') ?? '').toLowerCase()
        const named = (i: any) => (i.variants ?? [i]).some((v: any) => v.name?.toLowerCase().includes(words))
        return page((contentKinds.includes(second) ? nodes(second) : (site.items[second] ?? [])).filter(named), query)
      }
      if (third === 'ancestors') return ok(ids.map((id) => ({ id, ancestors: ancestors(second, id) })))
      if (!third && site.items[second]) return ok(ids.map((id) => item(second, id)).filter(Boolean))
    }
    if (site.entities[first]) {
      if (second === 'batch') return ok({ total: ids.length, items: site.entities[first].filter((e: any) => ids.includes(e.id)) })
      if (second === 'urls') return ok(ids.map((id) => ({ id, urlInfos: urls(first, id) })))
      if (second === 'validate' || third === 'validate') return ok()
      if (third === 'published') {
        const shown = live(first, second)
        return shown ? ok(shown) : problem(404, 'Not Found')
      }
      if (third === 'referenced-descendants') return page([], query)
      if (third === 'referenced-by') {
        const pointing = contentKinds.flatMap((k) => nodes(k).filter((n) => n.id !== second && JSON.stringify(entity(k, n.id).values).includes(second)))
        return page(pointing.map((n) => ({ id: n.id, name: n.variants[0].name })), query)
      }
      if (method === 'GET' && second && !third) {
        const found = entity(first, second)
        return found ? ok({ ...found, kind: undefined, parent: undefined, live: undefined, moved: undefined }) : problem(404, 'Not Found', `The requested ${first} could not be found`)
      }
      if (contentKinds.includes(first)) {
        if (method === 'POST' && third === 'copy' && !body.includeDescendants) {
          const from = entity(first, second)
          if (!from) return problem(404, 'Not Found', `The requested ${first} could not be found`)
          const id = crypto.randomUUID()
          state.entities[id] = { ...structuredClone(from), id, kind: first, live: undefined, parent: body.target, variants: from.variants.map((v: any) => ({ ...v, state: 'Draft', publishDate: null })) }
          return { status: 201, headers: { 'umb-generated-resource': id } }
        }
        if (method === 'POST' && !second) {
          const type = body.documentType ?? body.mediaType
          state.entities[body.id] = { ...body, kind: first, isTrashed: false, flags: [], documentType: body.documentType && type, variants: body.variants.map((v: any) => ({ ...v, state: first === 'media' ? null : 'Draft', createDate: now(), updateDate: now(), publishDate: null })) }
          return { status: 201, headers: { 'umb-generated-resource': body.id } }
        }
        if (method !== 'GET') return change(first as Kind, second, third, method, body)
      }
    }
    return notHere
  }

  function delivery(path: string, query: URLSearchParams): Answer {
    if (path === 'content') {
      const type = /^contentType:(\w+)$/.exec(query.get('filter') ?? '')?.[1]
      return page(allDelivered().filter((d) => !type || d.contentType === type), query)
    }
    const reference = /^content\/item\/(.*)$/.exec(path)?.[1]
    if (reference === undefined) return notHere
    const wanted = `/${decodeURIComponent(reference).replace(/^\/|\/$/g, '')}/`.replace('//', '/')
    const found = allDelivered().find((d) => d.id === reference || d.route.path.replace(/\/?$/, '/') === wanted)
    return found ? ok(found) : problem(404, 'Not Found')
  }

  return {
    handle(method: string, url: URL, body?: any): Answer {
      const path = url.pathname
      const managed = managementApi.exec(path)?.[1]
      if (managed) return management(method, managed, url.searchParams, body)
      if (path.startsWith(deliveryApi)) return delivery(path.slice(deliveryApi.length), url.searchParams)
      return { status: 404 }
    },
  }
}
