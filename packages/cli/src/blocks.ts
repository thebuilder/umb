import type { Catalog } from './catalog.ts'
import { keyFor } from './check.ts'
import type { Client } from './client.ts'
import { checkValues, type ContentOptions, cultureOf, label, loadType, nameOf, readChanges, readShortForms, set, type Target, typeKey, applyValues } from './content.ts'
import { elementCultures, type LibraryItem, loadItem, newItem, readItems, supportsLibrary } from './library.ts'
import { CliError } from './errors.ts'
import { type OutputOptions, print } from './output.ts'
import { byIds, type ContentType, valueSchemas } from './schema.ts'
import { cleanAll, columns, dim, oneLine, state } from './style.ts'

/** Block editors keep a value in four places: the blocks, their settings, their order, and which languages show them. */
interface Blocks {
  layout: Record<string, any[]>
  contentData: any[]
  settingsData: any[]
  expose: any[]
}

/** One block editor's value, with what its data type allows. */
interface Holder {
  /** The words the person used, such as `sections` or `sections.2.items`. */
  path: string
  editor: string
  value: Blocks
  /** The rich text around the blocks, where a tag marks the place of each. */
  rich?: { markup: string }
  config: any[]
  gridColumns: number
  types: Map<string, ContentType>
  /** The blocks have versions per language inside one shared list. */
  shared: boolean
  /** The language of the property that holds the list. */
  culture: string | null
  /** The library items that blocks of this list show, by id. Their content is not on the page. */
  items: Map<string, LibraryItem | undefined>
}

export interface Place {
  before?: string
  after?: string
  in?: string
}

interface Row {
  number: number
  depth: number
  node: any
  data: any
  /** Set when the content comes from the library. */
  item?: LibraryItem
  /** The list in the layout that holds it. */
  list: any[]
  area?: string
}

const actions = ['list', 'add', 'set', 'move', 'remove', 'share', 'unshare'] as const
type Action = (typeof actions)[number]
const usage: Record<Action, string> = {
  list: 'block list <id> <property>',
  add: 'block add <id> <property> <type or library id> alias=value ...',
  set: 'block set <id> <property> <block> alias=value ...',
  move: 'block move <id> <property> <block> --before <block>',
  remove: 'block remove <id> <property> <block>',
  share: 'block share <id> <property> <block> --name <name>',
  unshare: 'block unshare <id> <property> <block>',
}

export const isAction = (word: string | undefined): word is Action => actions.includes(word as Action)
export const blockUsage = Object.values(usage).map((u) => `  umb ${u}`).join('\n')

const layoutOf = (h: Holder): any[] => (h.value.layout[h.editor] ??= [])
const configOf = (h: Holder, typeId: string) => h.config.find((c) => c.contentElementTypeKey === typeId)
const aliasOf = (h: Holder, typeId: string) => h.types.get(typeId)?.alias ?? typeId

/** Every block in the order it is shown, the ones in grid areas below the block that holds them. */
function rows(h: Holder): Row[] {
  const found: Row[] = []
  const walk = (list: any[], depth: number, area?: string) => {
    for (const node of list) {
      const item = node.isExternalContent ? (h.items.get(node.contentKey) ?? { id: node.contentKey, typeId: '', values: [], variants: [], missing: true }) : undefined
      const data = item ? { key: item.id, contentTypeKey: item.typeId, values: item.values } : h.value.contentData.find((d) => d.key === node.contentKey)
      if (!data) continue
      found.push({ number: found.length + 1, depth, node, data, list, area, ...(item ? { item } : {}) })
      const areas: any[] = configOf(h, data.contentTypeKey)?.areas ?? []
      for (const a of node.areas ?? []) walk(a.items ?? [], depth + 1, areas.find((c) => c.key === a.key)?.alias ?? a.key)
    }
  }
  walk(layoutOf(h), 0)
  return found
}

/** The key of a place in the layout. Umbraco 19 answers zeros for one in a grid area that was saved before places had keys. */
const placeOf = (node: any): string => (node.key && !/^[0-]+$/.test(node.key) ? node.key : node.contentKey)

/** What names one block. One library item can be in a list more than once, so there its place does. */
const keyOf = (node: any): string => (node.isExternalContent ? placeOf(node) : node.contentKey)

/** A block by its number in the list, or by its key. */
function pick(h: Holder, reference: string): Row {
  const all = rows(h)
  const row = all.find((r) => String(r.number) === reference || keyOf(r.node) === reference.toLowerCase())
  if (!row) throw new CliError(`${h.path} has no block "${reference}". ${all.length ? `It has 1 to ${all.length}. "umb block list" shows them.` : 'It is empty.'}`)
  return row
}

/** Every entry of a layout, the ones in grid areas too. */
const inLayout = (list: any[]): any[] => list.flatMap((n) => [n, ...(n.areas ?? []).flatMap((a: any) => inLayout(a.items ?? []))])

/** What the layout uses: its places, and the content and settings they show. */
const usedKeys = (h: Holder) => new Set<string>(inLayout(layoutOf(h)).flatMap((n) => [n.key, n.contentKey, n.settingsKey]).filter(Boolean))

/** A key that nothing in the list has. A block that went to the library leaves its key behind as the key of its place. */
function unused(h: Holder, ...parts: string[]): string {
  const taken = usedKeys(h)
  for (const d of [...h.value.contentData, ...h.value.settingsData]) taken.add(d.key)
  let key = keyFor(...parts)
  while (taken.has(key)) key = keyFor(key)
  return key
}

async function holder(client: Client, catalog: Catalog, path: string, property: any, value: any, varies: boolean, culture: string | null): Promise<Holder> {
  const dataType = await client.get(`data-type/${property.dataType.id}`)
  const editor: string = dataType.editorAlias
  const setting = (alias: string) => dataType.values?.find((v: any) => v.alias === alias)?.value
  const config: any[] = Array.isArray(setting('blocks')) ? setting('blocks') : []
  if (!/^Umbraco\.(Block|SingleBlock|RichText)/.test(editor)) throw new CliError(`${path} is a ${editor.replace(/^Umbraco\./, '')} and holds no blocks. Use "umb set".`)
  const isRich = editor === 'Umbraco.RichText'
  const blocks: Blocks = isRich ? (value.blocks ??= {}) : value
  blocks.layout ??= {}
  blocks.contentData ??= []
  blocks.settingsData ??= []
  blocks.expose ??= []
  if (isRich) value.markup ??= ''
  const items = await readItems(client, inLayout(blocks.layout[editor] ?? []).filter((n) => n.isExternalContent).map((n) => n.contentKey))
  const ids = [...new Set([...config.map((c) => c.contentElementTypeKey), ...blocks.contentData.map((d) => d.contentTypeKey), ...[...items.values()].flatMap((i) => (i ? [i.typeId] : []))])]
  const types = new Map((ids.length ? await byIds(client, catalog, 'document-type', ids) : []).map((t: ContentType) => [t.id, t]))
  return { path, editor, value: blocks, rich: isRich ? value : undefined, config, gridColumns: setting('gridColumns') ?? 12, types, shared: varies && !property.variesByCulture, culture, items }
}

/** Follows `sections` or `sections.2.items`: a property, then a block in it and a property of that block. */
async function open(client: Client, catalog: Catalog, target: Target, reference: string, culture: string | undefined) {
  const [head, ...rest] = reference.split('.')
  const { kind, item } = target
  if (rest.length % 2) throw new CliError(`"${reference}" ends at a block. Name a property of that block too, such as ${reference}.items.`)
  const { type, properties } = await loadType(client, kind, item[typeKey[kind]].id)
  const [change] = readChanges([`${head}:=null`], properties, type, culture)
  const top = structuredClone(item.values.find((v: any) => v.alias === change!.alias && (v.culture ?? null) === change!.culture && (v.segment ?? null) === change!.segment)?.value) ?? {}
  let h = await holder(client, catalog, label(change!), change!.property, top, type.variesByCulture === true, change!.culture)
  for (let i = 0; i < rest.length; i += 2) {
    const row = pick(h, rest[i]!)
    if (row.item) throw new CliError(elsewhere(h, row), undefined, { next: [`umb block list ${row.item.id} ${rest.slice(i + 1).join('.')}`] })
    const inner = await loadType(client, 'element', row.data.contentTypeKey)
    sayLanguage(h, inner.type, inner.properties, row.data)
    const [c] = readChanges([`${rest[i + 1]}:=null`], own(h, inner.type, inner.properties), inner.type, languageIn(h, culture))
    let entry = row.data.values.find((v: any) => v.alias === c!.alias && (v.culture ?? null) === c!.culture)
    if (!entry) row.data.values.push((entry = { alias: c!.alias, culture: c!.culture, segment: null, value: null }))
    entry.value ??= {}
    h = await holder(client, catalog, `${h.path}.${rest[i]}.${c!.alias}`, c!.property, entry.value, h.shared && inner.type.variesByCulture === true, c!.culture ?? h.culture)
  }
  return { holder: h, name: label(change!), top }
}

const elsewhere = (h: Holder, row: Row) =>
  row.item!.missing
    ? `Block ${row.number} of ${h.path} shows library item ${row.item!.id}, which is gone or which this API user may not read.`
    : `Block ${row.number} of ${h.path} shows "${row.item!.name}" from the library. Its content is not on this page: change it for every page that shows it with "umb set ${row.item!.id}", or take a copy to change here with "umb block unshare".`

/** In a list without languages the blocks in it have none either. */
const own = (h: Holder, type: ContentType, properties: any[]) => ((h.shared || h.culture) && type.variesByCulture ? properties : properties.map((p) => ({ ...p, variesByCulture: false })))

/** The language of what a block holds: the one asked for, or the one its list belongs to. */
const languageIn = (h: Holder, asked: string | undefined) => (h.shared ? asked : (h.culture ?? undefined))

/** Umbraco shows a block without a language only in the default one, so a block in the list of a language says which. */
function sayLanguage(h: Holder, type: ContentType, properties: any[], data: any) {
  if (h.shared || !h.culture || !type.variesByCulture) return
  for (const v of data.values) if (!v.culture && properties.find((p) => p.alias === v.alias)?.variesByCulture) v.culture = h.culture
  for (const e of h.value.expose) if (e.contentKey === data.key) e.culture ??= h.culture
}

/** Puts `alias=value` into a block's content or settings, with the same checks as `umb set`. */
async function fill(client: Client, catalog: Catalog, h: Holder, data: any, args: string[], culture: string | undefined) {
  if (!args.length) return
  const { type, properties } = await loadType(client, 'element', data.contentTypeKey)
  sayLanguage(h, type, properties, data)
  const before = structuredClone(data.values)
  const changes = readChanges(args, own(h, type, properties), type, languageIn(h, culture))
  const schemas = await valueSchemas(client, catalog, changes.map((c) => c.property.dataType.id))
  await readShortForms(client, schemas, changes, data.values)
  applyValues(data.values, changes)
  for (const warning of await checkValues(client, type, schemas, changes, before, data.values)) client.note(warning)
}

/** Splits off `settings.alias=value`, which goes to the block's settings. */
async function fillAll(client: Client, catalog: Catalog, h: Holder, node: any, data: any, args: string[], culture: string | undefined) {
  const isSetting = (a: string) => a.startsWith('settings.')
  await fill(client, catalog, h, data, args.filter((a) => !isSetting(a)), culture)
  const settings = args.filter(isSetting).map((a) => a.slice('settings.'.length))
  if (!settings.length) return
  const typeId = configOf(h, data.contentTypeKey)?.settingsElementTypeKey
  if (!typeId) throw new CliError(`A ${aliasOf(h, data.contentTypeKey)} in ${h.path} has no settings.`)
  let entry = h.value.settingsData.find((d) => d.key === node.settingsKey)
  if (!entry) {
    entry = { contentTypeKey: typeId, key: unused(h, 'settings', keyOf(node)), values: [] }
    h.value.settingsData.push(entry)
    node.settingsKey = entry.key
  }
  await fill(client, catalog, h, entry, settings, culture)
}

/** The number a block has now, after it was put somewhere. */
const numberOf = (h: Holder, node: any) => rows(h).find((r) => r.node === node)!.number

const attribute = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`, 'i').exec(tag)?.[1]?.toLowerCase()

/** The tag that shows a block in rich text. Umbraco 19 names the place in data-key, and the content in data-content-key. */
function tagOf(markup: string, node: any): { text: string; index: number } | undefined {
  for (const match of markup.matchAll(/<umb-rte-block(-inline)?\b[^>]*>(?:<!--Umbraco-Block-->)?\s*<\/umb-rte-block(-inline)?>/gi)) {
    const place = attribute(match[0], 'data-key')
    if (place ? place === placeOf(node) : attribute(match[0], 'data-content-key') === node.contentKey) return { text: match[0], index: match.index }
  }
  return undefined
}

const newTag = (node: any, inline: boolean) => {
  const name = inline ? 'umb-rte-block-inline' : 'umb-rte-block'
  return `<${name}${node.key ? ` data-key="${node.key}"` : ''} data-content-key="${node.contentKey}"></${name}>`
}

/** Gives a block other content. It keeps its place, its settings and its areas. */
function pointAt(h: Holder, node: any, contentKey: string, external: boolean) {
  const before = h.rich && tagOf(h.rich.markup, node)
  node.key = placeOf(node)
  node.contentKey = contentKey
  node.isExternalContent = external
  if (h.rich && before) h.rich.markup = h.rich.markup.slice(0, before.index) + newTag(node, /^<umb-rte-block-inline/i.test(before.text)) + h.rich.markup.slice(before.index + before.text.length)
}

/** Takes out the content that a layout entry had on the page. */
function dropContent(h: Holder, key: string) {
  h.value.contentData = h.value.contentData.filter((d) => d.key !== key)
  h.value.expose = h.value.expose.filter((e) => e.contentKey !== key)
}

/** Puts a block where it was asked for. Without a place it goes last. */
function insert(h: Holder, node: any, typeId: string, place: Place, markup: string) {
  const given = Object.values(place).filter((v) => v !== undefined)
  if (given.length > 1) throw new CliError('Use one of --before, --after and --in.')
  const next = place.before ?? place.after
  const config = configOf(h, typeId)
  let list = layoutOf(h)
  let area: any
  if (place.in !== undefined) {
    const match = /^(.+)\.([^.]+)$/.exec(place.in)
    const row = pick(h, match?.[1] ?? place.in)
    const areas: any[] = configOf(h, row.data.contentTypeKey)?.areas ?? []
    area = match ? areas.find((a) => a.alias === match[2] || a.key === match[2]) : undefined
    if (!area) throw new CliError(areas.length ? `Name an area of block ${row.number}: ${areas.map((a) => `--in ${row.number}.${a.alias}`).join(', ')}.` : `Block ${row.number} has no areas.`)
    const areaNodes = (row.node.areas ??= [])
    let holds = areaNodes.find((a: any) => a.key === area.key)
    if (!holds) areaNodes.push((holds = { key: area.key, items: [] }))
    list = holds.items
  }
  let at = list.length
  if (next !== undefined) {
    const row = pick(h, next)
    list = row.list
    at = list.indexOf(row.node) + (place.after === undefined ? 0 : 1)
    area = h.config.flatMap((c) => c.areas ?? []).find((a) => a.alias === row.area || a.key === row.area)
  }
  if (h.editor === 'Umbraco.BlockGrid') {
    if (list === layoutOf(h) ? config?.allowAtRoot === false : config?.allowInAreas === false) throw new CliError(`A ${aliasOf(h, typeId)} may not go ${list === layoutOf(h) ? 'at the top level' : 'in an area'} of ${h.path}.`)
    // As wide as the place allows, which is what the backoffice does.
    const room = list === layoutOf(h) ? h.gridColumns : (area?.columnSpan ?? h.gridColumns)
    const spans: number[] = (config?.columnSpanOptions ?? []).map((o: any) => Number(o.columnSpan)).filter((n: number) => n <= room)
    if (node.columnSpan === undefined || node.columnSpan > room) node.columnSpan = spans.length ? Math.max(...spans) : room
    node.rowSpan ??= config?.rowMinSpan ?? 1
    node.areas ??= (config?.areas ?? []).map((a: any) => ({ key: a.key, items: [] }))
  }
  if (h.rich) {
    const beside = next === undefined ? undefined : tagOf(h.rich.markup, pick(h, next).node)
    if (next !== undefined && !beside) throw new CliError(`The text does not show block ${next}, so there is no place next to it.`)
    const index = beside ? beside.index + (place.after === undefined ? 0 : beside.text.length) : h.rich.markup.length
    h.rich.markup = h.rich.markup.slice(0, index) + markup + h.rich.markup.slice(index)
  }
  list.splice(at, 0, node)
}

const fromLibrary = ({ id, name, state: at }: { id: string; name?: string; state?: string }) =>
  name === undefined ? dim(`library item ${id}, which cannot be read`) : `${dim('from the library:')} ${name}${at && at !== 'Published' ? ` (${state(at)})` : ''} ${dim(id)}`

/** `umb block`: what is in a block list, grid or rich text, and changes to one block of it. */
export async function block(client: Client, catalog: Catalog, action: Action, target: Target, args: string[], options: ContentOptions & OutputOptions & { place: Place; parent?: string }) {
  const [reference, which, ...values] = args
  if (!reference || (action !== 'list' && !which)) throw new CliError(`Usage: umb ${usage[action]}`)
  if (action === 'list' ? which !== undefined : (action === 'move' || action === 'remove' || action === 'share' || action === 'unshare') && values.length) throw new CliError(`Usage: umb ${usage[action]}`)
  const placed = Object.entries(options.place).find(([, v]) => v !== undefined)?.[0]
  if (placed && action !== 'add' && action !== 'move') throw new CliError(`--${placed} is for "umb block add" and "umb block move".`)
  if (action !== 'share') for (const flag of ['name', 'parent'] as const) if (options[flag] !== undefined) throw new CliError(`--${flag} is for "umb block share".`)
  if (options.culture && target.item.variants.some((v: any) => v.culture)) options = { ...options, culture: cultureOf(target.item, options.culture) }
  const { holder: h, name, top } = await open(client, catalog, target, reference, options.culture)
  const save = (title: string, done?: string, more: Partial<ContentOptions> = {}) => set(client, catalog, target, [`${name}:=${JSON.stringify(top)}`], { ...options, name: undefined, ...more, title: `${title} "${nameOf(target.item)}" (${target.id})`, done })

  if (action === 'list') {
    const all = rows(h)
    const allowed = h.config.map((c) => aliasOf(h, c.contentElementTypeKey))
    const result = all.map((r) => ({
      block: r.number,
      type: r.item?.missing ? 'missing' : aliasOf(h, r.data.contentTypeKey),
      key: keyOf(r.node),
      ...(r.item ? { library: { id: r.item.id, name: r.item.name, state: r.item.state } } : {}),
      ...(r.area ? { area: r.area } : {}),
      ...(r.depth ? { depth: r.depth } : {}),
      values: Object.fromEntries(r.data.values.map((v: any) => [label(v), v.value])) as Record<string, any>,
    }))
    return print(result, options, () => {
      const lines = cleanAll(result).map((r) => {
        const text = Object.values(r.values).map((v) => v?.markup ?? v).find((v) => typeof v === 'string' && v && !/^[0-9a-f-]{36}$/i.test(v)) ?? ''
        const inside = Object.entries(r.values).flatMap(([alias, v]) => (v?.contentData?.length ? [`${alias}: ${v.contentData.length} blocks`] : []))
        return [`${'  '.repeat(r.depth ?? 0)}${r.block}`, `${r.type}${r.area ? dim(` in ${r.area}`) : ''}`, [oneLine(text.replace(/<[^>]+>/g, ' ').trim(), 50), ...inside.map(dim), r.library && fromLibrary(r.library)].filter(Boolean).join('  '), dim(r.key)]
      })
      return [...columns(lines), ...(lines.length ? [] : ['No blocks.']), ...columns([[dim(`It takes: ${allowed.join(', ') || 'no blocks'}`)]])].join('\n')
    })
  }

  const addItem = async (item: LibraryItem) => {
    if (item.trashed) throw new CliError(`"${item.name}" is in the recycle bin.`)
    const config = configOf(h, item.typeId)
    if (!config) throw new CliError(`${h.path} does not take "${item.name}", because it is a ${(await loadType(client, 'element', item.typeId)).type.alias}. It takes: ${h.config.map((c) => aliasOf(h, c.contentElementTypeKey)).join(', ') || 'no blocks'}.`)
    if (values.some((v) => !v.startsWith('settings.'))) throw new CliError(`"${item.name}" is from the library, so its content is not on this page. Only settings.alias=value goes with it. Change its content with "umb set ${item.id}".`)
    await supportsLibrary(client)
    assertRoom()
    const key = unused(h, target.id, h.path, item.id, ...inLayout(layoutOf(h)).map(keyOf))
    const node: any = { key, contentKey: item.id, settingsKey: null, isExternalContent: true }
    h.items.set(item.id, item)
    insert(h, node, item.typeId, options.place, newTag(node, config.displayInline))
    await fillAll(client, catalog, h, node, { contentTypeKey: item.typeId, values: [] }, values, options.culture)
    const number = numberOf(h, node)
    return save(`Add "${item.name}" from the library to ${h.path}, as block ${number}, of`, `The new block is ${number} (${key}).`, { warnings: item.state === 'Published' ? [] : [/^Published/.test(item.state!) ? `"${item.name}" has changes or languages that are not published. Visitors see what is live of it.` : `"${item.name}" is not published, so visitors do not see it until you run: umb publish ${item.id}`] })
  }
  const assertRoom = () => {
    if (h.editor === 'Umbraco.SingleBlock' && rows(h).length) throw new CliError(`${h.path} holds one block and has one. Remove that first, or change it with "umb block set".`)
  }

  if (action === 'add') {
    const config = h.config.find((c) => c.contentElementTypeKey === which || aliasOf(h, c.contentElementTypeKey).toLowerCase() === which!.toLowerCase())
    const item = config ? undefined : await loadItem(client, which!)
    if (item) return addItem(item)
    if (!config && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(which!)) {
      await supportsLibrary(client)
      throw new CliError(`There is no library item ${which}, or this API user may not read it. "umb tree --kind element" shows the library.`)
    }
    if (!config) throw new CliError(`${h.path} does not take "${which}". It takes: ${h.config.map((c) => aliasOf(h, c.contentElementTypeKey)).join(', ') || 'no blocks'}.`)
    assertRoom()
    const typeId: string = config.contentElementTypeKey
    // From what is there now, so a plan keeps its id and the same command run twice adds two blocks.
    const key = unused(h, target.id, h.path, typeId, ...values, ...h.value.contentData.map((d) => d.key))
    const node: any = { contentKey: key, settingsKey: null }
    const data = { contentTypeKey: typeId, key, values: [] }
    const cultures: (string | null)[] = !h.types.get(typeId)?.variesByCulture ? [null] : !h.shared ? [h.culture] : options.culture ? [options.culture] : [...new Set<string>(target.item.variants.map((v: any) => v.culture).filter(Boolean))]
    insert(h, node, typeId, options.place, newTag(node, config.displayInline))
    h.value.contentData.push(data)
    h.value.expose.push(...cultures.map((culture) => ({ contentKey: key, culture, segment: null })))
    await fillAll(client, catalog, h, node, data, values, options.culture)
    const number = numberOf(h, node)
    return save(`Add a ${aliasOf(h, typeId)} to ${h.path}, as block ${number}, of`, `The new block is ${number} (${key}).`)
  }

  const row = pick(h, which!)
  const what = `block ${row.number} (${row.item ? `"${row.item.name ?? row.item.id}" from the library` : aliasOf(h, row.data.contentTypeKey)})`
  if (action === 'set') {
    if (!values.length) throw new CliError(`Usage: umb ${usage.set}`)
    if (row.item && values.some((v) => !v.startsWith('settings.'))) throw new CliError(elsewhere(h, row))
    await fillAll(client, catalog, h, row.node, row.data, values, options.culture)
    return save(`Change ${what} in ${h.path} of`)
  }

  if (action === 'share') {
    if (row.item) throw new CliError(`Block ${row.number} shows "${row.item.name ?? row.item.id}" from the library already.`)
    const type = h.types.get(row.data.contentTypeKey)!
    const exposed: (string | null)[] = h.value.expose.filter((e) => e.contentKey === row.node.contentKey).map((e) => e.culture ?? null)
    const item = await newItem(client, catalog, { type, data: row.data, exposed, culture: h.shared ? undefined : h.culture, name: options.name, parent: options.parent, asked: options.culture, page: target, publish: options.publish, key: keyFor(target.id, h.path, 'library', row.node.contentKey) })
    const old: string = row.node.contentKey
    pointAt(h, row.node, item.id, true)
    dropContent(h, old)
    return save(`Move ${what} in ${h.path} to the library as "${options.name}", and show it from there on`, `The library item is ${item.id}. Change it for every page with: umb set ${item.id}\nShow it on another page with: umb block add <page> <property> ${item.id}`, { prepare: item.create, undo: item.undo, notes: item.notes, warnings: item.warnings, library: item.id })
  }
  if (action === 'unshare') {
    if (!row.item) throw new CliError(`Block ${row.number} has its content on this page already.`)
    if (row.item.missing) throw new CliError(elsewhere(h, row))
    const key = unused(h, target.id, h.path, row.item.id, ...h.value.contentData.map((d) => d.key))
    const copy = elementCultures(row.item, h.types.get(row.item.typeId)!, h.shared, h.culture, target.item)
    h.value.contentData.push({ contentTypeKey: row.item.typeId, key, values: structuredClone(copy.values) })
    h.value.expose.push(...copy.cultures.map((culture) => ({ contentKey: key, culture, segment: null })))
    pointAt(h, row.node, key, false)
    return save(`Copy ${what} into ${h.path} of`, `Block ${row.number} has its own content now (${key}). "${row.item.name}" stays in the library.`, {
      warnings: [
        ...(row.item.state === 'Published' ? [] : [`The copy has the draft of "${row.item.name}", and not all of that is live. Visitors see the copy once this page is published.`]),
        ...(copy.from ? [`"${row.item.name}" has no ${h.culture}, so the copy has its text in ${copy.from}.`] : []),
      ],
    })
  }

  const markup = (h.rich && tagOf(h.rich.markup, row.node)?.text) ?? ''
  const below = (node: any): any[] => [node, ...(node.areas ?? []).flatMap((a: any) => a.items.flatMap(below))]
  const inside = below(row.node)
  if (action === 'move') {
    if (!placed) throw new CliError('Say where it goes: --before <block>, --after <block> or --in <block>.<area>.')
    const goal = pick(h, options.place.before ?? options.place.after ?? options.place.in!.replace(/\.[^.]+$/, ''))
    if (inside.includes(goal.node)) throw new CliError(`Block ${goal.number} is ${goal.node === row.node ? 'the one you move' : 'inside the one you move'}.`)
    // The numbers are the ones the person sees, so look the goal up by key once the block is out.
    const key = keyOf(goal.node)
    const place: Place = options.place.in === undefined ? { [placed]: key } : { in: options.place.in.replace(/^.+(?=\.[^.]+$)|^[^.]+$/, key) }
    if (h.rich) h.rich.markup = h.rich.markup.replace(markup, '')
    row.list.splice(row.list.indexOf(row.node), 1)
    insert(h, row.node, row.data.contentTypeKey, place, markup)
    const number = numberOf(h, row.node)
    return save(`Move ${what} in ${h.path}, to be block ${number}, of`, `It is block ${number} now.`)
  }

  row.list.splice(row.list.indexOf(row.node), 1)
  const left = usedKeys(h)
  const keys = new Set(inside.flatMap((n) => [n.contentKey, n.settingsKey]).filter((k) => k && !left.has(k)))
  h.value.contentData = h.value.contentData.filter((d) => !keys.has(d.key))
  h.value.settingsData = h.value.settingsData.filter((d) => !keys.has(d.key))
  h.value.expose = h.value.expose.filter((e) => !keys.has(e.contentKey))
  if (h.rich) h.rich.markup = h.rich.markup.replace(markup, '')
  return save(`Remove ${what}${inside.length > 1 ? ` and the ${inside.length - 1} in it` : ''} from ${h.path} of`)
}
