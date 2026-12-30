#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { parseAccess } from './access.ts'
import { api, getResource, setResource } from './api.ts'
import { batch, readLines } from './batch.ts'
import { block, blockUsage, isAction } from './blocks.ts'
import { type Catalog, loadCatalog } from './catalog.ts'
import { Client } from './client.ts'
import { chooseSite, use } from './choose.ts'
import { readCredentials, resolveSite, saveCredentials } from './config.ts'
import * as content from './content.ts'
import { shortForm } from './check.ts'
import { doctor } from './doctor.ts'
import { CliError, Exit } from './errors.ts'
import { nearest } from './values.ts'
import { help, inBatch, topics } from './help.ts'
import { history, rollback } from './history.ts'
import { login, setAccess } from './login.ts'
import { open } from './open.ts'
import { pipe, print } from './output.ts'
import type { WriteOptions } from './plan.ts'
import { Model, type TypeKind, valueSchemas } from './schema.ts'
import { bold, clean, cleanAll, columns, dim, fit, red } from './style.ts'
import { isTypeAction, type as changeType, typeUsage } from './types.ts'
import { checkForUpdate, updateNotice } from './update.ts'

const flags = {
  site: { type: 'string', short: 's' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  refresh: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  'no-input': { type: 'boolean' },
  json: { type: 'boolean' },
  plan: { type: 'string' },
  pick: { type: 'string' },
  all: { type: 'boolean' },
  raw: { type: 'boolean' },
  body: { type: 'string' },
  response: { type: 'boolean' },
  culture: { type: 'string' },
  name: { type: 'string' },
  parent: { type: 'string' },
  type: { type: 'string' },
  kind: { type: 'string' },
  publish: { type: 'boolean' },
  add: { type: 'string', multiple: true },
  unset: { type: 'string', multiple: true },
  take: { type: 'string' },
  skip: { type: 'string' },
  depth: { type: 'string' },
  media: { type: 'boolean' },
  preview: { type: 'boolean' },
  fetch: { type: 'string' },
  filter: { type: 'string', multiple: true },
  sort: { type: 'string', multiple: true },
  expand: { type: 'string' },
  fields: { type: 'string' },
  'start-item': { type: 'string' },
  before: { type: 'string' },
  after: { type: 'string' },
  in: { type: 'string' },
  below: { type: 'boolean' },
  published: { type: 'boolean' },
  element: { type: 'boolean' },
  library: { type: 'boolean' },
  'at-root': { type: 'boolean' },
  icon: { type: 'string' },
  tab: { type: 'string' },
  group: { type: 'string' },
  required: { type: 'string', multiple: true },
  'per-culture': { type: 'string', multiple: true },
  from: { type: 'string' },
  'continue-on-error': { type: 'boolean' },
} as const

type Flag = keyof typeof flags

const write: Flag[] = ['yes', 'plan', 'no-input', 'json']
const output: Flag[] = ['json', 'pick', 'all']
/** The flags each command reads. Any other flag is an error, so a mistyped one never passes unnoticed. */
const accepted: Record<string, Flag[]> = {
  login: ['name'],
  use: [],
  logout: [],
  access: [],
  status: [...output, 'refresh'],
  doctor: [...output],
  open: ['published', 'culture'],
  skill: [],
  browse: [],
  api: [...write, ...output, 'body', 'response', 'take', 'refresh'],
  schema: [...output, 'media'],
  find: [...output, 'kind', 'take'],
  tree: [...output, 'media', 'kind', 'depth', 'take'],
  get: [...output, 'raw', 'culture'],
  set: [...write, 'culture', 'name', 'publish', 'add', 'unset'],
  create: [...write, 'culture', 'name', 'publish', 'parent', 'kind'],
  publish: [...write, 'culture'],
  unpublish: [...write, 'culture'],
  trash: [...write],
  history: [...output, 'culture', 'take'],
  rollback: [...write, 'culture', 'publish'],
  block: [...write, ...output, 'culture', 'publish', 'before', 'after', 'in', 'name', 'parent'],
  type: [...write, 'name', 'icon', 'parent', 'element', 'at-root', 'library', 'tab', 'group', 'required', 'per-culture'],
  batch: [...write, 'from', 'continue-on-error'],
  move: [...write],
  copy: [...write, 'below'],
  upload: [...write, 'name', 'parent', 'type'],
  delivery: [...output, 'media', 'preview', 'fetch', 'filter', 'sort', 'take', 'skip', 'expand', 'fields', 'culture', 'start-item'],
}

/** How many arguments a command reads. Without a number it takes any. */
const most: Record<string, number> = { login: 1, use: 1, logout: 0, access: 1, status: 0, doctor: 0, open: 1, skill: 0, browse: 0, tree: 1, get: 2, publish: 1, unpublish: 1, trash: 1, history: 2, rollback: 2, batch: 1, move: 2, copy: 2, delivery: 1 }

/** What a command became. An older skill or script gets the new name. */
const renamed: Record<string, string> = {
  edit: '"umb edit" is "umb set" now, with the same arguments: umb set <resource> <id> path=value',
  call: '"umb call" is "umb api" now, with the same arguments: umb api <operation id> name=value',
}

function parse(argv: string[]) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: flags, allowPositionals: true })
  } catch (error) {
    const flag = /^Unknown option '(--?[^']+)'/.exec((error as Error).message)?.[1]
    if (!flag) throw new CliError((error as Error).message)
    const near = nearest(flag.replace(/^-+/, ''), Object.keys(flags))
    const value = argv[argv.indexOf(flag) + 1]
    throw new CliError(`There is no ${flag}.${near ? ` Did you mean --${near}?` : ['set', 'create', 'block', 'upload'].includes(argv[0]!) && value ? ` A value goes without dashes: ${flag.slice(2)}=${/\s/.test(value) ? `"${value}"` : value}` : ''}`)
  }
  // An empty value is a shell variable that was not set. Taking it as "no value" would drop a check such as --plan.
  for (const [name, value] of Object.entries(parsed.values)) {
    if ([value].flat().includes('')) throw new CliError(`--${name} is empty.`)
  }
  return parsed
}

const suggest = (word: string, words: string[]) => {
  const near = nearest(word, words)
  return near ? ` Did you mean "${near}"?` : ''
}

function count(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) throw new CliError(`--${name} takes a number, not "${value}".`)
  return Number(value)
}

function need(value: string | undefined, usage: string): string {
  if (!value) throw new CliError(`Usage: umb ${usage}`)
  return value
}

const packageFile = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))

const skill = () => readFileSync(packageFile('skills/umbraco-cli/SKILL.md'), 'utf8')
const version = (): string => JSON.parse(readFileSync(packageFile('package.json'), 'utf8')).version

/** The browser is a package of its own, so an agent's install stays small. */
function browsePackage(): { path: string; version: string } | undefined {
  try {
    const file = fileURLToPath(import.meta.resolve('@thebuilder/umbraco-browse/package.json'))
    const path = fileURLToPath(new URL('dist/main.js', pathToFileURL(file)))
    return existsSync(path) ? { path, version: JSON.parse(readFileSync(file, 'utf8')).version } : undefined
  } catch {
    return undefined
  }
}

function browse(site: string | undefined) {
  const found = browsePackage()
  if (!found) {
    throw new CliError(`"umb browse" is a separate package, for a person at a terminal. Start it with "npx @thebuilder/umbraco-browse${site ? ` --site ${site}` : ''}", or install it next to umb: npm install --global @thebuilder/umbraco-browse`)
  }
  process.exitCode = spawnSync(process.execPath, [found.path, ...(site ? ['--site', site] : [])], { stdio: 'inherit' }).status ?? 1
}

type Flags = ReturnType<typeof parse>['values']

/** Stops at a flag or an argument that the command would leave unread. */
function assertReads(command: string, args: string[], o: Flags) {
  const allowed = accepted[command]!
  if (command === 'trash' && o.culture) throw new CliError('"umb trash" takes every culture. To take one offline, use "umb unpublish <id> --culture ...".')
  const wrong = (Object.keys(o) as Flag[]).find((f) => f !== 'site' && f !== 'help' && !allowed.includes(f))
  if (wrong) throw new CliError(`"umb ${command}" does not take --${wrong}.${allowed.length ? ` It takes: ${[...new Set(allowed)].map((f) => `--${f}`).join(', ')}.` : ''} "umb help ${command}" explains them.`, Exit.usage, { next: [`umb help ${command}`] })
  const extra = args[most[command] ?? Infinity]
  if (extra !== undefined) throw new CliError(`"umb ${command}" does not know what to do with "${extra}".`)
}

async function run(argv: string[]) {
  const { values: o, positionals } = parse(argv)
  const [command, ...args] = positionals
  if (o.version) return console.log(version())
  const topic = command === 'help' ? args[0] : command
  if (topic && renamed[topic]) throw new CliError(renamed[topic])
  if (topic && !accepted[topic]) throw new CliError(`Unknown command "${topic}".${suggest(topic, topics)} Run "umb help" for the list.`, Exit.usage, { next: ['umb help'] })
  // The site knows its operations, so their help comes from there.
  const operationHelp = command === 'api' && o.help && args.length > 0
  if (!command || command === 'help' || (o.help && !operationHelp)) return console.log(fit(help(topic)))
  assertReads(command, args, o)

  if (command === 'login') return void (await login(args[0], o.name))
  if (command === 'use') return use(args[0] ?? o.site)
  if (command === 'skill') return console.log(skill())
  if (command === 'browse') return browse(o.site)
  if (command === 'doctor') return doctor(o.site, { version: version(), browse: browsePackage()?.version, skill: skill() }, o)

  if (command === 'logout') {
    const site = resolveSite(o.site)
    const saved = readCredentials()[site.origin] !== undefined
    if (saved) {
      new Client({ ...site, credentials: readCredentials()[site.origin] }).forgetToken()
      saveCredentials(site.origin, undefined)
    }
    console.log(saved ? `Removed the credentials for ${site.origin}.` : `There are no saved credentials for ${site.origin}.`)
    if (site.fromEnv) console.error('The UMBRACO_ variables still sign in to it. Unset them to stop that.')
    return
  }

  const site = await chooseSite(o.site, { noInput: o['no-input'] })
  if (site.switched) console.error(dim(`Using ${clean(site.name)} (${site.origin})`))
  if (command === 'access') return setAccess(site, parseAccess(need(args[0], 'access <read|write|delete|admin>')))

  const client = new Client(site)
  const take = count(o.take, 'take')
  // The id of a plan says that somebody saw it, so it needs no --yes.
  const go = { yes: o.yes || o.plan !== undefined, noInput: o['no-input'], plan: o.plan, json: o.json }

  if (command === 'open' && !args[0]) return open(client, undefined, o)
  if (command === 'delivery') {
    const shared = { culture: o.culture, startItem: o['start-item'], preview: o.preview, media: o.media, expand: o.expand, fields: o.fields }
    const listOnly = (['fetch', 'filter', 'sort', 'take', 'skip'] as const).find((f) => o[f] !== undefined)
    if (args[0] && listOnly) throw new CliError(`--${listOnly} is for a list. Leave out "${args[0]}", or leave out --${listOnly}.`)
    if (args[0]) return print(await content.deliveryItem(client, args[0], shared), o)
    const reply = await client.request('GET', `/umbraco/delivery/api/v2/${o.media ? 'media' : 'content'}`, {
      query: { fetch: o.fetch, filter: o.filter, sort: o.sort, skip: count(o.skip, 'skip'), take, expand: o.expand, fields: o.fields },
      headers: content.deliveryHeaders(shared),
    })
    return print(reply.data, o)
  }
  if (command === 'tree') {
    const kind = o.kind ?? (o.media ? 'media' : 'document')
    let parent = args[0]
    if (parent && !/^[0-9a-f-]{36}$/i.test(parent)) {
      if (!content.kinds.includes(kind as content.Kind)) throw new CliError(`"umb tree --kind ${kind}" takes an id, not "${parent}".`)
      parent = (await content.locate(client, await loadCatalog(client), parent, { kinds: [kind as content.Kind] })).id
    }
    const result = await content.tree(client, kind, parent, count(o.depth, 'depth') ?? 2, take ?? 50)
    if (!result.items.length) console.error('Nothing here.')
    return print(result, o, () => content.renderTree(cleanAll(result)))
  }

  const catalog = await loadCatalog(client, o.refresh)
  if (command === 'batch') {
    const from = count(o.from, 'from')
    const { file, lines } = readLines(need(args[0], 'batch <file, text or ->'), from ?? 1)
    // Each line goes through the same checks as a command of its own.
    const read = lines.map((line) => {
      try {
        const { values, positionals } = parse(line.words)
        const [name = '', ...rest] = positionals
        if (!inBatch.includes(name) || (name === 'block' && rest[0] === 'list')) throw new CliError(`a batch is for changes, so it takes ${inBatch.join(', ')}. "${clean(line.words.slice(0, 2).join(' '))}" is not one of them.`)
        const own = notInLine.find((f) => values[f] !== undefined)
        if (own) throw new CliError(['site', 'yes', 'plan', 'json', 'no-input'].includes(own) ? `--${own} is for all of the batch: put it after "umb batch".` : `--${own} has no use in a batch.`)
        assertReads(name, rest, values)
        return { ...line, culture: values.culture, onlyContent: !['api', 'type'].includes(name) && !resourceIn(name, rest), run: (hooks: WriteOptions) => onSite(client, catalog, name, rest, values, hooks) }
      } catch (error) {
        // Told together with what is wrong in other lines.
        return { ...line, onlyContent: true, run: () => Promise.reject(error) }
      }
    })
    return batch(client, file, read, { ...go, site: o.site, from, goOn: o['continue-on-error'] })
  }
  return onSite(client, catalog, command, args, o, go)
}

const notInLine: Flag[] = ['site', 'yes', 'plan', 'no-input', 'json', 'pick', 'all', 'help', 'refresh', 'response', 'take']

// "umb get document-type article": two words without a value name a resource and which one. Content needs only its id or path.
const resourceIn = (command: string, args: string[]): string | undefined =>
  (command === 'get' || command === 'set') && /^[a-z][a-z-]*$/.test(args[0] ?? '') && args[1] && (/^(https?:\/)?\//i.test(args[1]) || !args[1].includes('=')) ? args[0] : undefined

/** The commands that work with a site's content and types. */
async function onSite(client: Client, catalog: Catalog, command: string, words: string[], o: Flags, go: WriteOptions) {
  const args = [...words]
  const { site } = client
  const take = count(o.take, 'take')
  const options = { ...go, culture: o.culture, name: o.name, publish: o.publish, parent: o.parent, type: o.type }
  let resource: string | undefined
  let kinds: content.Kind[] | undefined
  const word = resourceIn(command, args)
  if (word) {
    const kind = content.kinds.find((k) => k === word)
    if (kind) {
      kinds = [kind]
      args.shift()
    } else resource = word
  }
  if (command === 'get' && !resource && args[1]) throw new CliError(`"umb get" does not know what to do with "${args[1]}".`)
  const reject = (verb: string, what: string, names: Flag[]) => {
    const flag = names.find((n) => o[n] !== undefined)
    if (flag) throw new CliError(`"umb ${verb} ${what}" does not take --${flag}. That is for content.`)
  }

  const locate = (kinds?: content.Kind[]) => content.locate(client, catalog, need(args[0], `${command} <id or path>`), { culture: o.culture, kinds })
  switch (command) {
    case 'status': {
      const [server, user] = await Promise.all([client.get('server/information'), client.get('user/current')])
      const delivery = await client.request('GET', '/umbraco/delivery/api/v2/content', { query: { take: 1 }, tolerate: [401, 404] })
      const result = {
        site: site.name,
        address: site.origin,
        umbraco: server.version.split('+')[0],
        mode: server.runtimeMode,
        user: user.name,
        administrator: user.isAdmin,
        sections: user.allowedSections.map((s: string) => s.replace('Umb.Section.', '')),
        access: site.access,
        delivery: delivery.status === 200 ? `on, ${delivery.data.total} published items` : delivery.status === 401 ? `private${site.credentials?.apiKey ? ', and it refused the API key' : ''}. Only "umb delivery" needs it` : 'off',
        operations: catalog.operations.length,
        source: catalog.source,
      }
      return print(result, o, () =>
        columns([
          ['Site', `${bold(result.site)} (${result.address})`],
          ['Umbraco', `${result.umbraco}, ${result.mode} mode`],
          ['API user', `${result.user}${result.administrator ? ', an administrator' : ''}`],
          ['Sections', result.sections.join(', ')],
          ['Access', bold(result.access)],
          ['Delivery API', result.delivery],
          ['Operations', `${result.operations}, from ${result.source}`],
        ]).join('\n'),
      )
    }
    case 'api':
      return api(client, catalog, args, { ...o, ...go, take })
    case 'schema': {
      const kind: TypeKind = o.media ? 'media-type' : 'document-type'
      const model = await Model.load(client, catalog, kind)
      if (!args.length) return print(model.types.map((t) => model.summary(t)), o, () => model.types.map((t) => model.describe(t)).join('\n\n'))
      // Several types in JSON are one list, so a parser can read it.
      const asList = args.length > 1 && (o.json || o.pick !== undefined)
      const list: unknown[] = []
      const show = (value: unknown, text?: () => string) => (asList ? void list.push(value) : print(value, o, text))
      for (const name of args) {
        const [alias, propertyAlias] = name.split('.')
        const type = model.find(alias!)
        if (!propertyAlias) {
          show(model.summary(type), () => model.describe(type))
          continue
        }
        const property = model.properties(type).find((p) => p.alias.toLowerCase() === propertyAlias.toLowerCase())
        if (!property) throw new CliError(`${type.alias} has no property "${propertyAlias}". It has: ${model.properties(type).map((p) => p.alias).join(', ')}.`)
        const schema = (await valueSchemas(client, catalog, [property.dataType.id])).get(property.dataType.id)
        show({ property: property.alias, dataType: model.dataTypes.get(property.dataType.id), ...(shortForm(property.alias, schema) ? { set: shortForm(property.alias, schema) } : {}), value: schema ?? 'This site has no value schema for it. Look at an existing item with "umb get".' })
      }
      if (asList) print(list, o)
      return
    }
    case 'find': {
      const found = await content.find(client, catalog, need(args.join(' '), 'find <text>'), { kind: o.kind, take })
      return print(found, o, () => content.renderFound(cleanAll(found)))
    }
    case 'get': {
      if (resource) {
        reject('get', resource, ['culture', 'raw'])
        return getResource(client, catalog, resource, args[1]!, o)
      }
      const found = await locate(kinds)
      const target = o.culture && !o.raw ? content.inCulture(found, o.culture) : found
      if (o.raw) return print(target.item, o)
      const item = await content.summarize(client, target)
      return print(item, o, process.stdout.isTTY ? () => content.renderItem(client, cleanAll(item)) : undefined)
    }
    case 'open':
      return open(client, await locate(), o)
    case 'set':
      if (resource) {
        reject('set', resource, ['culture', 'name', 'publish'])
        return setResource(client, catalog, resource, args[1]!, args.slice(2), { ...go, add: o.add, unset: o.unset })
      }
      if (o.add || o.unset) throw new CliError('--add and --unset are for a resource such as document-type: umb set document-type article --add ... For content, use alias=value, and "umb block" for blocks.')
      return content.set(client, catalog, await locate(kinds), args.slice(1), options)
    case 'create':
      if (o.kind && !content.kinds.includes(o.kind as content.Kind)) throw new CliError(`--kind takes ${content.kinds.join(', ')}.`)
      return content.create(client, catalog, need(args[0], 'create <type> --parent <id> --name <name> alias=value ...'), args.slice(1), { ...options, kind: o.kind as content.Kind | undefined })
    case 'publish':
      return content.publish(client, await locate(), options)
    case 'unpublish':
      return content.unpublish(client, catalog, await locate(), options)
    case 'trash':
      return content.trash(client, catalog, await locate(), options)
    case 'history':
      return history(client, catalog, await locate(), args[1], { ...o, take })
    case 'rollback':
      return rollback(client, catalog, await locate(), need(args[1], 'rollback <id or path> <version>'), options)
    case 'block': {
      const [action, reference, ...rest] = args
      if (!isAction(action) || !reference) throw new CliError(`Usage:\n${blockUsage}`)
      const target = await content.locate(client, catalog, reference, { culture: o.culture })
      return block(client, catalog, action, target, rest, { ...options, pick: o.pick, all: o.all, place: { before: o.before, after: o.after, in: o.in } })
    }
    case 'type': {
      const [action, ...rest] = args
      if (!isTypeAction(action)) throw new CliError(`Usage:\n${typeUsage}`)
      return changeType(client, catalog, action, rest, { ...go, name: o.name, icon: o.icon, parent: o.parent, element: o.element, root: o['at-root'], library: o.library, tab: o.tab, group: o.group, required: o.required, perCulture: o['per-culture'] })
    }
    case 'move':
      return content.move(client, catalog, await locate(), need(args[1], 'move <id or path> <new parent or root>'), options)
    case 'copy':
      return content.copy(client, catalog, await locate(), need(args[1], 'copy <id or path> <parent or root>'), { ...options, below: o.below })
    case 'upload':
      return content.upload(client, catalog, need(args[0], 'upload <file>'), args.slice(1), options)
  }
}

// "umb tree | head" closes the pipe early. That is not an error.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (pipe.goOn) return
  if (error.code === 'EPIPE') process.exit(0)
  throw error
})

/** The error as data, for a program that asked for JSON. */
function errorJson(error: CliError) {
  const [first, ...details] = error.message.split('\n')
  const code = Object.entries(Exit).find(([, exit]) => exit === error.exitCode)?.[0]
  return JSON.stringify({ error: { code, exitCode: error.exitCode, message: first, ...(details.length ? { details } : {}), ...(error.next ? { next: error.next } : {}), ...(error.askPerson ? { askPerson: error.askPerson } : {}) }, ...error.data })
}

async function main(argv: string[]) {
  try {
    await run(argv)
  } catch (error) {
    if (error instanceof CliError) {
      const [first, ...rest] = error.message.split('\n')
      if (argv.includes('--json')) console.log(errorJson(error))
      else console.error([red(first!), ...rest, ...(error.next?.includes('umb doctor') ? ['"umb doctor" checks the setup.'] : [])].join('\n'))
      process.exitCode = error.exitCode
    } else {
      console.error((error as Error).stack ?? error)
      console.error('\nThis is a bug in umb. Please report it with the lines above: https://github.com/thebuilder/umbraco-cli/issues')
      process.exitCode = 70
    }
  }
  updateNotice(version(), () => browsePackage() !== undefined)
}

// The notice about a new version starts umb again in the background to ask npm.
await (process.env.UMB_CHECK_UPDATE ? checkForUpdate() : main(process.argv.slice(2)))
