import { saveResource } from './api.ts'
import type { Catalog } from './catalog.ts'
import { keyFor } from './check.ts'
import { type Client, managementApi } from './client.ts'
import { CliError } from './errors.ts'
import { apply, say, type WriteOptions } from './plan.ts'
import { type ContentType, Model, pages } from './schema.ts'
import { diff, nearest } from './values.ts'

const actions = ['create', 'add', 'allow'] as const
type Action = (typeof actions)[number]
const usage: Record<Action, string> = {
  create: 'type create <alias> alias=<data type> ...',
  add: 'type add <type> alias=<data type> ...',
  allow: 'type allow <parent type> <type> ...',
}
export const isTypeAction = (word: string | undefined): word is Action => actions.includes(word as Action)
export const typeUsage = Object.values(usage).map((u) => `  umb ${u}`).join('\n')

export interface TypeOptions extends WriteOptions {
  name?: string
  icon?: string
  parent?: string
  element?: boolean
  /** Allowed at the root of the content tree. */
  root?: boolean
  library?: boolean
  tab?: string
  group?: string
  required?: string[]
  perCulture?: string[]
}

const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase()
const last = (list: any[]) => Math.max(-1, ...list.map((i) => i.sortOrder ?? 0)) + 1

/** `heroImage` as an editor reads it: Hero image. */
const wordsOf = (alias: string) => {
  const words = alias.replace(/[_-]+/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function assertAlias(alias: string) {
  if (!/^[a-z]\w*$/i.test(alias)) throw new CliError(`"${alias}" is not an alias. Start with a letter, and use letters, digits and _, such as heroImage.`)
}

/** Data types by the name an editor knows them by. */
async function dataTypes(client: Client, references: string[]): Promise<any[]> {
  const all = await pages(client, 'filter/data-type')
  return references.map((reference) => {
    const found = all.filter((d) => (guid.test(reference) ? same(d.id, reference) : same(d.name, reference)))
    if (found.length === 1) return found[0]
    if (found.length) throw new CliError(`There are ${found.length} data types called "${reference}". Use an id: ${found.map((d) => d.id).join(', ')}.`)
    const near = nearest(reference, all.map((d) => d.name))
    const close = all.map((d) => d.name as string).filter((n) => n.toLowerCase().includes(reference.toLowerCase())).slice(0, 5)
    throw new CliError(`There is no data type "${reference}".${close.length ? ` Close matches: ${close.join(', ')}.` : near ? ` Did you mean "${near}"?` : ''} "umb tree --kind data-type" lists them.`, undefined, { next: ['umb tree --kind data-type'] })
  })
}

/** The tab or group for new properties. Makes the ones that are not there. */
function containerIn(type: any, options: TypeOptions): string {
  const containers: any[] = type.containers
  const make = (kind: 'Tab' | 'Group', name: string, parent: string | null) => {
    // Umbraco tells the ones at the top apart by name alone. It would drop the old one, with its properties and their content.
    const other = parent === null && containers.find((c) => !c.parent && same(c.name, name))
    if (other) throw new CliError(`${type.alias} has a ${other.type.toLowerCase()} "${other.name}" already, and Umbraco cannot keep a ${kind.toLowerCase()} with the same name. Use --${other.type.toLowerCase()} "${other.name}", or another name.`)
    const id = keyFor(type.id, kind, name, parent ?? '')
    containers.push({ id, parent: parent && { id: parent }, name, type: kind, sortOrder: last(containers.filter((c) => (c.parent?.id ?? null) === parent)) })
    return id
  }
  const { tab, group } = options
  if (tab !== undefined) {
    const tabId = containers.find((c) => c.type === 'Tab' && same(c.name, tab))?.id ?? make('Tab', tab, null)
    if (group === undefined) return tabId
    return containers.find((c) => c.type === 'Group' && c.parent?.id === tabId && same(c.name, group))?.id ?? make('Group', group, tabId)
  }
  const groups = containers.filter((c) => c.type === 'Group')
  const describe = (c: any) => {
    const parent = containers.find((p) => p.id === c.parent?.id)
    return `${parent ? `--tab "${parent.name}" ` : ''}${c.type === 'Tab' ? `--tab "${c.name}"` : `--group "${c.name}"`}`
  }
  if (group === undefined) {
    if (!containers.length) return make('Group', 'Content', null)
    if (containers.length === 1) return containers[0].id
    throw new CliError(`Say where the properties go: ${containers.filter((c) => c.type === 'Group' || !groups.some((g) => g.parent?.id === c.id)).map(describe).join(', or ')}. A new name makes a new one.`)
  }
  const found = groups.filter((c) => same(c.name, group))
  if (found.length > 1) throw new CliError(`There are ${found.length} groups called "${group}": ${found.map(describe).join(', or ')}.`)
  return found[0]?.id ?? make('Group', group, null)
}

/** Reads `heading=Textstring` arguments, and adds those properties to a type. */
async function addProperties(client: Client, type: any, args: string[], inherited: any[], options: TypeOptions) {
  const asked = args.map((argument) => {
    const at = argument.indexOf('=')
    if (at < 1 || at === argument.length - 1) throw new CliError(`"${argument}" is not alias=<data type>. Write it as heading=Textstring, or heading=<data type id>.`)
    return { alias: argument.slice(0, at), dataType: argument.slice(at + 1) }
  })
  const list = (value: string[] | undefined) => (value ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean)
  const flags = { required: list(options.required), 'per-culture': list(options.perCulture) }
  for (const [flag, aliases] of Object.entries(flags)) {
    const unknown = aliases.find((a) => !asked.some((p) => p.alias === a))
    if (unknown) throw new CliError(`--${flag} names "${unknown}", which is not one of the new properties: ${asked.map((p) => p.alias).join(', ') || 'there are none'}.`)
  }
  if (flags['per-culture'].length && !type.variesByCulture) throw new CliError(`${type.alias} does not vary by culture, so its properties cannot. To change that: umb set document-type ${type.alias} variesByCulture:=true`)
  const taken = [...type.properties, ...inherited]
  for (const [i, { alias }] of asked.entries()) {
    assertAlias(alias)
    if (taken.some((p) => same(p.alias, alias))) throw new CliError(`${type.alias} has a property "${alias}" already.`)
    if (asked.findIndex((p) => same(p.alias, alias)) !== i) throw new CliError(`"${alias}" is there twice.`)
  }
  if (!asked.length) {
    if (options.tab ?? options.group) throw new CliError('Umbraco keeps no tab or group without properties. Add one, such as heading=Textstring.')
    return
  }
  const found = await dataTypes(client, asked.map((p) => p.dataType))
  const container = containerIn(type, options)
  for (const [i, { alias }] of asked.entries()) {
    type.properties.push({
      id: keyFor(type.id, 'property', alias),
      container: { id: container },
      sortOrder: last(type.properties.filter((p: any) => p.container?.id === container)),
      alias,
      name: wordsOf(alias),
      description: null,
      dataType: { id: found[i].id },
      variesByCulture: flags['per-culture'].includes(alias),
      variesBySegment: false,
      validation: { mandatory: flags.required.includes(alias), mandatoryMessage: null, regEx: null, regExMessage: null },
      appearance: { labelOnTop: false },
    })
  }
}

/** One line for each property, because the ids in the request say little. */
function lines(type: any, names: Map<string, string>, known: Set<string>): string[] {
  const places = (id: string | undefined): string => {
    const container = type.containers.find((c: any) => c.id === id)
    return container ? [container.parent && places(container.parent.id), container.name].filter(Boolean).join(' / ') : ''
  }
  return type.properties
    .filter((p: any) => !known.has(p.id))
    .map((p: any) => `  + ${p.alias}: ${[names.get(p.dataType.id) ?? p.dataType.id, p.validation.mandatory && 'required', p.variesByCulture && 'per culture', places(p.container?.id) && `in ${places(p.container?.id)}`].filter(Boolean).join(', ')}`)
}

async function dataTypeNames(client: Client, properties: any[]): Promise<Map<string, string>> {
  const id = [...new Set(properties.map((p) => p.dataType.id))]
  return new Map(id.length ? (await client.get('item/data-type', { id })).map((d: any) => [d.id, d.name]) : [])
}

async function createType(client: Client, catalog: Catalog, alias: string, args: string[], options: TypeOptions) {
  assertAlias(alias)
  if (options.element && options.root) throw new CliError('An element type is for blocks, so it cannot be at the root. Leave out --element or --at-root.')
  const model = await Model.load(client, catalog, 'document-type')
  if (model.types.some((t) => same(t.alias, alias))) throw new CliError(`There is a type "${alias}" already. Add to it with: umb type add ${alias} heading=Textstring`)
  let folder: any
  if (options.parent) {
    const reply = guid.test(options.parent) ? await client.request('GET', `${managementApi}/document-type/folder/${options.parent}`, { tolerate: [404] }) : undefined
    if (reply?.status !== 200) throw new CliError(`There is no type folder "${options.parent}". "umb tree --kind document-type" shows the ids.`)
    folder = reply.data
  }
  const post = catalog.need('PostDocumentType')
  const type: any = {
    id: keyFor(client.site.origin, 'document-type', alias),
    alias,
    name: options.name ?? wordsOf(alias),
    description: null,
    icon: options.icon ?? (options.element ? 'icon-brick' : 'icon-document'),
    parent: folder ? { id: folder.id } : null,
    allowedAsRoot: options.root ?? false,
    variesByCulture: (options.perCulture ?? []).length > 0,
    variesBySegment: false,
    isElement: options.element ?? false,
    allowedInLibrary: options.library ?? false,
    collection: null,
    allowedTemplates: [],
    defaultTemplate: null,
    allowedDocumentTypes: [],
    compositions: [],
    cleanup: { preventCleanup: false },
    containers: [],
    properties: [],
  }
  await addProperties(client, type, args, [], options)
  const json = catalog.project(post.api, post.body?.schema, type)
  if (options.library && !('allowedInLibrary' in json)) throw new CliError('This site has no library. Umbraco has one from version 18 on.')
  const names = await dataTypeNames(client, type.properties)
  const facts = [type.isElement && 'an element type, for blocks', type.allowedAsRoot && 'allowed at the root', type.variesByCulture && 'varies by culture', type.allowedInLibrary && 'allowed in the library'].filter(Boolean)
  const done = await apply(
    client,
    {
      item: `the type ${alias.toLowerCase()}`,
      title: `Create the ${type.isElement ? 'element' : 'document'} type "${type.name}" (${alias})${folder ? ` in "${folder.name}"` : ''}`,
      method: 'POST',
      path: `${managementApi}/document-type`,
      options: { json },
      details: [...(facts.length ? [facts.join(', ')] : []), ...lines(type, names, new Set())],
    },
    options,
  )
  if (!done) return
  const next = type.isElement ? 'It can be a block once a block list or grid data type takes it.' : type.allowedAsRoot ? '' : `No page takes it yet. Allow it below a type with: umb type allow <parent type> ${alias}`
  say(options, `Created ${alias} (${type.id}).${next ? `\n${next}` : ''}`, { applied: true, id: type.id })
}

/** `umb type`: makes types and properties from names, so nobody writes their ids. */
export async function type(client: Client, catalog: Catalog, action: Action, args: string[], options: TypeOptions) {
  const [alias, ...rest] = args
  if (!alias || (action !== 'create' && !rest.length)) throw new CliError(`Usage: umb ${usage[action]}`)
  if (action !== 'create') {
    const flag = (['name', 'icon', 'parent', 'element', 'root', 'library'] as const).find((f) => options[f] !== undefined)
    if (flag) throw new CliError(`--${flag === 'root' ? 'at-root' : flag} is for "umb type create".`)
  }
  if (action === 'create') return createType(client, catalog, alias, rest, options)
  const model = await Model.load(client, catalog, 'document-type')
  const current: ContentType = model.find(alias)
  const put = catalog.need('PutDocumentTypeById')
  const before = catalog.project(put.api, put.body?.schema, current)
  const after = structuredClone(before)
  const save = (title: string, details: string[]) => saveResource(client, { resource: 'document-type', path: `${managementApi}/document-type/${current.id}`, id: current.id, name: current.name, before, after, title, details }, options)

  if (action === 'allow') {
    const flag = (['tab', 'group', 'required', 'perCulture'] as const).find((f) => options[f] !== undefined)
    if (flag) throw new CliError(`--${flag === 'perCulture' ? 'per-culture' : flag} is for "umb type create" and "umb type add".`)
    const children = [...new Set(rest.map((r) => model.find(r)))]
    const element = children.find((c) => c.isElement)
    if (element) throw new CliError(`${element.alias} is an element type, for blocks. It cannot be a page below ${current.alias}.`)
    const added = children.filter((c) => !after.allowedDocumentTypes.some((a: any) => a.documentType.id === c.id))
    for (const child of added) after.allowedDocumentTypes.push({ documentType: { id: child.id }, sortOrder: last(after.allowedDocumentTypes) })
    return save(`Allow ${added.map((c) => c.alias).join(', ')} below ${current.alias}`, added.map((c) => `  + ${c.alias}`))
  }
  const own = new Set<string>(current.properties.map((p: any) => p.id))
  // The project on the PUT schema leaves the id out, and the new ids come from it.
  const draft = Object.assign(after, { id: current.id })
  await addProperties(client, draft, rest, model.properties(current).filter((p) => !own.has(p.id)), options)
  delete draft.id
  return save(`Add ${rest.length === 1 ? 'a property' : `${rest.length} properties`} to ${current.alias}`, lines(after, await dataTypeNames(client, after.properties.filter((p: any) => !own.has(p.id))), own))
}
