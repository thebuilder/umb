import type { Catalog } from './catalog.ts'
import { keyFor } from './check.ts'
import type { Client } from './client.ts'
import { checkValues, type ContentOptions, cultureOf, label, loadType, nameOf, readChanges, readShortForms, set, type Target, typeKey, applyValues } from './content.ts'
import { CliError } from './errors.ts'
import { type OutputOptions, print } from './output.ts'
import { byIds, type ContentType, valueSchemas } from './schema.ts'
import { cleanAll, columns, dim, oneLine } from './style.ts'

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
  /** The list in the layout that holds it. */
  list: any[]
  area?: string
}

const actions = ['list', 'add', 'set', 'move', 'remove'] as const
type Action = (typeof actions)[number]
const usage: Record<Action, string> = {
  list: 'block list <id> <property>',
  add: 'block add <id> <property> <type> alias=value ...',
  set: 'block set <id> <property> <block> alias=value ...',
  move: 'block move <id> <property> <block> --before <block>',
  remove: 'block remove <id> <property> <block>',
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
      const data = h.value.contentData.find((d) => d.key === node.contentKey)
      if (!data) continue
      found.push({ number: found.length + 1, depth, node, data, list, area })
      const areas: any[] = configOf(h, data.contentTypeKey)?.areas ?? []
      for (const a of node.areas ?? []) walk(a.items ?? [], depth + 1, areas.find((c) => c.key === a.key)?.alias ?? a.key)
    }
  }
  walk(layoutOf(h), 0)
  return found
}

/** A block by its number in the list, or by its key. */
function pick(h: Holder, reference: string): Row {
  const all = rows(h)
  const row = all.find((r) => String(r.number) === reference || r.node.contentKey === reference.toLowerCase())
  if (!row) throw new CliError(`${h.path} has no block "${reference}". ${all.length ? `It has 1 to ${all.length}. "umb block list" shows them.` : 'It is empty.'}`)
  return row
}

async function holder(client: Client, catalog: Catalog, path: string, property: any, value: any, varies: boolean): Promise<Holder> {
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
  const ids = [...new Set([...config.map((c) => c.contentElementTypeKey), ...blocks.contentData.map((d) => d.contentTypeKey)])]
  const types = new Map((ids.length ? await byIds(client, catalog, 'document-type', ids) : []).map((t: ContentType) => [t.id, t]))
  return { path, editor, value: blocks, rich: isRich ? value : undefined, config, gridColumns: setting('gridColumns') ?? 12, types, shared: varies && !property.variesByCulture }
}

/** Follows `sections` or `sections.2.items`: a property, then a block in it and a property of that block. */
async function open(client: Client, catalog: Catalog, target: Target, reference: string, culture: string | undefined) {
  const [head, ...rest] = reference.split('.')
  const { kind, item } = target
  if (rest.length % 2) throw new CliError(`"${reference}" ends at a block. Name a property of that block too, such as ${reference}.items.`)
  const { type, properties } = await loadType(client, kind, item[typeKey[kind]].id)
  const [change] = readChanges([`${head}:=null`], properties, type, culture)
  const top = structuredClone(item.values.find((v: any) => v.alias === change!.alias && (v.culture ?? null) === change!.culture && (v.segment ?? null) === change!.segment)?.value) ?? {}
  let h = await holder(client, catalog, label(change!), change!.property, top, type.variesByCulture === true)
  for (let i = 0; i < rest.length; i += 2) {
    const row = pick(h, rest[i]!)
    const inner = await loadType(client, 'element', row.data.contentTypeKey)
    const [c] = readChanges([`${rest[i + 1]}:=null`], own(h, inner.type, inner.properties), inner.type, culture)
    let entry = row.data.values.find((v: any) => v.alias === c!.alias && (v.culture ?? null) === c!.culture)
    if (!entry) row.data.values.push((entry = { alias: c!.alias, culture: c!.culture, segment: null, value: null }))
    entry.value ??= {}
    h = await holder(client, catalog, `${h.path}.${rest[i]}.${c!.alias}`, c!.property, entry.value, h.shared && inner.type.variesByCulture === true)
  }
  return { holder: h, name: label(change!), top }
}

/** In a list that belongs to one language already, the blocks in it have no languages of their own. */
const own = (h: Holder, type: ContentType, properties: any[]) => (h.shared && type.variesByCulture ? properties : properties.map((p) => ({ ...p, variesByCulture: false })))

/** Puts `alias=value` into a block's content or settings, with the same checks as `umb set`. */
async function fill(client: Client, catalog: Catalog, h: Holder, data: any, args: string[], culture: string | undefined) {
  if (!args.length) return
  const { type, properties } = await loadType(client, 'element', data.contentTypeKey)
  const before = structuredClone(data.values)
  const changes = readChanges(args, own(h, type, properties), type, culture)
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
    entry = { contentTypeKey: typeId, key: keyFor('settings', node.contentKey), values: [] }
    h.value.settingsData.push(entry)
    node.settingsKey = entry.key
  }
  await fill(client, catalog, h, entry, settings, culture)
}

/** The number a block has now, after it was put somewhere. */
const numberOf = (h: Holder, node: any) => rows(h).find((r) => r.node === node)!.number

const tag = (key: string) => new RegExp(`<umb-rte-block(-inline)?\\b[^>]*data-content-key="${key}"[^>]*>\\s*</umb-rte-block(-inline)?>`, 'i')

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
    const beside = next === undefined ? undefined : tag(pick(h, next).node.contentKey).exec(h.rich.markup)
    if (next !== undefined && !beside) throw new CliError(`The text does not show block ${next}, so there is no place next to it.`)
    const index = beside ? beside.index + (place.after === undefined ? 0 : beside[0].length) : h.rich.markup.length
    h.rich.markup = h.rich.markup.slice(0, index) + markup + h.rich.markup.slice(index)
  }
  list.splice(at, 0, node)
}

/** `umb block`: what is in a block list, grid or rich text, and changes to one block of it. */
export async function block(client: Client, catalog: Catalog, action: Action, target: Target, args: string[], options: ContentOptions & OutputOptions & { place: Place }) {
  const [reference, which, ...values] = args
  if (!reference || (action !== 'list' && !which)) throw new CliError(`Usage: umb ${usage[action]}`)
  if (action === 'list' ? which !== undefined : (action === 'move' || action === 'remove') && values.length) throw new CliError(`Usage: umb ${usage[action]}`)
  const placed = Object.entries(options.place).find(([, v]) => v !== undefined)?.[0]
  if (placed && action !== 'add' && action !== 'move') throw new CliError(`--${placed} is for "umb block add" and "umb block move".`)
  if (options.culture && target.item.variants.some((v: any) => v.culture)) options = { ...options, culture: cultureOf(target.item, options.culture) }
  const { holder: h, name, top } = await open(client, catalog, target, reference, options.culture)
  const save = (title: string, done?: string) => set(client, catalog, target, [`${name}:=${JSON.stringify(top)}`], { ...options, title: `${title} "${nameOf(target.item)}" (${target.id})`, done })

  if (action === 'list') {
    const all = rows(h)
    const allowed = h.config.map((c) => aliasOf(h, c.contentElementTypeKey))
    const result = all.map((r) => ({
      block: r.number,
      type: aliasOf(h, r.data.contentTypeKey),
      key: r.node.contentKey as string,
      ...(r.area ? { area: r.area } : {}),
      ...(r.depth ? { depth: r.depth } : {}),
      values: Object.fromEntries(r.data.values.map((v: any) => [label(v), v.value])) as Record<string, any>,
    }))
    return print(result, options, () => {
      const lines = cleanAll(result).map((r) => {
        const text = Object.values(r.values).map((v) => v?.markup ?? v).find((v) => typeof v === 'string' && v && !/^[0-9a-f-]{36}$/i.test(v)) ?? ''
        const inside = Object.entries(r.values).flatMap(([alias, v]) => (v?.contentData?.length ? [`${alias}: ${v.contentData.length} blocks`] : []))
        return [`${'  '.repeat(r.depth ?? 0)}${r.block}`, `${r.type}${r.area ? dim(` in ${r.area}`) : ''}`, [oneLine(text.replace(/<[^>]+>/g, ' ').trim(), 50), ...inside.map(dim)].filter(Boolean).join('  '), dim(r.key)]
      })
      return [...columns(lines), ...(lines.length ? [] : ['No blocks.']), ...columns([[dim(`It takes: ${allowed.join(', ') || 'no blocks'}`)]])].join('\n')
    })
  }

  if (action === 'add') {
    const config = h.config.find((c) => c.contentElementTypeKey === which || aliasOf(h, c.contentElementTypeKey).toLowerCase() === which!.toLowerCase())
    if (!config) throw new CliError(`${h.path} does not take "${which}". It takes: ${h.config.map((c) => aliasOf(h, c.contentElementTypeKey)).join(', ') || 'no blocks'}.`)
    if (h.editor === 'Umbraco.SingleBlock' && rows(h).length) throw new CliError(`${h.path} holds one block and has one. Remove that first, or change it with "umb block set".`)
    const typeId: string = config.contentElementTypeKey
    // From what is there now, so a plan keeps its id and the same command run twice adds two blocks.
    const key = keyFor(target.id, h.path, typeId, ...values, ...h.value.contentData.map((d) => d.key))
    const node: any = { contentKey: key, settingsKey: null }
    const data = { contentTypeKey: typeId, key, values: [] }
    const cultures: (string | null)[] = !h.shared || !h.types.get(typeId)?.variesByCulture ? [null] : options.culture ? [options.culture] : [...new Set<string>(target.item.variants.map((v: any) => v.culture).filter(Boolean))]
    const element = config.displayInline ? 'umb-rte-block-inline' : 'umb-rte-block'
    insert(h, node, typeId, options.place, `<${element} data-content-key="${key}"></${element}>`)
    h.value.contentData.push(data)
    h.value.expose.push(...cultures.map((culture) => ({ contentKey: key, culture, segment: null })))
    await fillAll(client, catalog, h, node, data, values, options.culture)
    const number = numberOf(h, node)
    return save(`Add a ${aliasOf(h, typeId)} to ${h.path}, as block ${number}, of`, `The new block is ${number} (${key}).`)
  }

  const row = pick(h, which!)
  const what = `block ${row.number} (${aliasOf(h, row.data.contentTypeKey)})`
  if (action === 'set') {
    if (!values.length) throw new CliError(`Usage: umb ${usage.set}`)
    await fillAll(client, catalog, h, row.node, row.data, values, options.culture)
    return save(`Change ${what} in ${h.path} of`)
  }

  const markup = (h.rich && tag(row.node.contentKey).exec(h.rich.markup)?.[0]) ?? ''
  const below = (node: any): any[] => [node, ...(node.areas ?? []).flatMap((a: any) => a.items.flatMap(below))]
  const inside = below(row.node)
  if (action === 'move') {
    if (!placed) throw new CliError('Say where it goes: --before <block>, --after <block> or --in <block>.<area>.')
    const goal = pick(h, options.place.before ?? options.place.after ?? options.place.in!.replace(/\.[^.]+$/, ''))
    if (inside.includes(goal.node)) throw new CliError(`Block ${goal.number} is ${goal.node === row.node ? 'the one you move' : 'inside the one you move'}.`)
    // The numbers are the ones the person sees, so look the goal up by key once the block is out.
    const key: string = goal.node.contentKey
    const place: Place = options.place.in === undefined ? { [placed]: key } : { in: options.place.in.replace(/^.+(?=\.[^.]+$)|^[^.]+$/, key) }
    if (h.rich) h.rich.markup = h.rich.markup.replace(markup, '')
    row.list.splice(row.list.indexOf(row.node), 1)
    insert(h, row.node, row.data.contentTypeKey, place, markup)
    const number = numberOf(h, row.node)
    return save(`Move ${what} in ${h.path}, to be block ${number}, of`, `It is block ${number} now.`)
  }

  row.list.splice(row.list.indexOf(row.node), 1)
  const keys = new Set(inside.flatMap((n) => [n.contentKey, n.settingsKey]).filter(Boolean))
  h.value.contentData = h.value.contentData.filter((d) => !keys.has(d.key))
  h.value.settingsData = h.value.settingsData.filter((d) => !keys.has(d.key))
  h.value.expose = h.value.expose.filter((e) => !keys.has(e.contentKey))
  if (h.rich) h.rich.markup = h.rich.markup.replace(markup, '')
  return save(`Remove ${what}${inside.length > 1 ? ` and the ${inside.length - 1} in it` : ''} from ${h.path} of`)
}
