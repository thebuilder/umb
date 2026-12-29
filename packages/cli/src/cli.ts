#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { parseAccess } from './access.ts'
import { call, describeApi, edit } from './api.ts'
import { block, blockUsage, isAction } from './blocks.ts'
import { loadCatalog } from './catalog.ts'
import { Client } from './client.ts'
import { chooseSite, use } from './choose.ts'
import { saveCredentials } from './config.ts'
import * as content from './content.ts'
import { shortForm } from './check.ts'
import { CliError } from './errors.ts'
import { nearest } from './values.ts'
import { help, topics } from './help.ts'
import { login, setAccess } from './login.ts'
import { print } from './output.ts'
import { Model, type TypeKind, valueSchemas } from './schema.ts'
import { bold, clean, cleanAll, columns, dim, fit, red } from './style.ts'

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
} as const

type Flag = keyof typeof flags

const write: Flag[] = ['yes', 'plan', 'no-input']
const output: Flag[] = ['json', 'pick', 'all']
/** The flags each command reads. Any other flag is an error, so a mistyped one never passes unnoticed. */
const accepted: Record<string, Flag[]> = {
  login: ['name'],
  use: [],
  logout: [],
  access: [],
  status: [...output, 'refresh'],
  skill: [],
  browse: [],
  api: [...output, 'response', 'take', 'refresh'],
  call: [...write, ...output, 'body', 'refresh'],
  schema: [...output, 'media'],
  find: [...output, 'kind', 'take'],
  tree: [...output, 'media', 'kind', 'depth', 'take'],
  get: [...output, 'raw', 'culture'],
  set: [...write, 'culture', 'name', 'publish'],
  create: [...write, 'culture', 'name', 'publish', 'parent', 'kind'],
  publish: [...write, 'culture'],
  unpublish: [...write, 'culture'],
  trash: [...write, 'culture'],
  block: [...write, ...output, 'culture', 'publish', 'before', 'after', 'in'],
  move: [...write],
  copy: [...write, 'below'],
  upload: [...write, 'name', 'parent', 'type'],
  edit: [...write, 'add', 'unset'],
  delivery: [...output, 'media', 'preview', 'fetch', 'filter', 'sort', 'take', 'skip', 'expand', 'fields', 'culture', 'start-item'],
}

/** How many arguments a command reads. Without a number it takes any. */
const most: Record<string, number> = { login: 1, use: 1, logout: 0, access: 1, status: 0, skill: 0, browse: 0, tree: 1, get: 1, publish: 1, unpublish: 1, trash: 1, move: 2, copy: 2, delivery: 1 }

function parse(argv: string[]) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: flags, allowPositionals: true })
  } catch (error) {
    throw new CliError((error as Error).message)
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

/** The browser is a package of its own, so an agent's install stays small. */
function browse(site: string | undefined) {
  let path = ''
  try {
    path = fileURLToPath(new URL('dist/main.js', import.meta.resolve('@thebuilder/umbraco-browse/package.json')))
  } catch {
    // Not installed.
  }
  if (!existsSync(path)) {
    throw new CliError(`"umb browse" is a separate package, for a person at a terminal. Start it with "npx @thebuilder/umbraco-browse${site ? ` --site ${site}` : ''}", or install it next to umb: npm install --global @thebuilder/umbraco-browse`)
  }
  process.exitCode = spawnSync(process.execPath, [path, ...(site ? ['--site', site] : [])], { stdio: 'inherit' }).status ?? 1
}

async function run(argv: string[]) {
  const { values: o, positionals } = parse(argv)
  const [command, ...args] = positionals
  if (o.version) return console.log(JSON.parse(readFileSync(packageFile('package.json'), 'utf8')).version)
  const topic = command === 'help' ? args[0] : command
  if (topic && !accepted[topic]) throw new CliError(`Unknown command "${topic}".${suggest(topic, topics)} Run "umb help" for the list.`)
  if (!command || command === 'help' || o.help) return console.log(fit(help(topic)))
  const allowed = accepted[command]!
  const wrong = (Object.keys(o) as Flag[]).find((f) => f !== 'site' && !allowed.includes(f))
  if (wrong) throw new CliError(`"umb ${command}" does not take --${wrong}.${allowed.length ? ` It takes: ${allowed.map((f) => `--${f}`).join(', ')}.` : ''} "umb help ${command}" explains them.`)
  const extra = args[most[command] ?? Infinity]
  if (extra !== undefined) throw new CliError(`"umb ${command}" does not know what to do with "${extra}".`)

  if (command === 'login') return void (await login(args[0], o.name))
  if (command === 'use') return use(args[0] ?? o.site)
  if (command === 'skill') return console.log(readFileSync(packageFile('skills/umbraco-cli/SKILL.md'), 'utf8'))
  if (command === 'browse') return browse(o.site)

  const site = await chooseSite(o.site, { noInput: o['no-input'] })
  if (site.switched) console.error(dim(`Using ${clean(site.name)} (${site.origin})`))
  if (command === 'logout') {
    new Client(site).forgetToken()
    saveCredentials(site.origin, undefined)
    return console.log(`Removed the credentials for ${site.origin}.`)
  }
  if (command === 'access') return setAccess(site, parseAccess(need(args[0], 'access <read|write|delete|admin>')))

  const client = new Client(site)
  const take = count(o.take, 'take')
  const options = { yes: o.yes, noInput: o['no-input'], plan: o.plan, culture: o.culture, name: o.name, publish: o.publish, parent: o.parent, type: o.type }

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
      return describeApi(catalog, args, { ...o, take })
    case 'call':
      return call(client, catalog, args, { ...o, noInput: o['no-input'] })
    case 'edit':
      return edit(client, catalog, need(args[0], 'edit <resource> <id> path=value ...'), need(args[1], 'edit <resource> <id> path=value ...'), args.slice(2), { ...o, noInput: o['no-input'] })
    case 'schema': {
      const kind: TypeKind = o.media ? 'media-type' : 'document-type'
      const model = await Model.load(client, catalog, kind)
      if (!args.length) return print(model.types.map((t) => model.summary(t)), o, () => model.types.map((t) => model.describe(t)).join('\n\n'))
      for (const name of args) {
        const [alias, propertyAlias] = name.split('.')
        const type = model.find(alias!)
        if (!propertyAlias) {
          print(model.summary(type), o, () => model.describe(type))
          continue
        }
        const property = model.properties(type).find((p) => p.alias.toLowerCase() === propertyAlias.toLowerCase())
        if (!property) throw new CliError(`${type.alias} has no property "${propertyAlias}". It has: ${model.properties(type).map((p) => p.alias).join(', ')}.`)
        const schema = (await valueSchemas(client, catalog, [property.dataType.id])).get(property.dataType.id)
        print({ property: property.alias, dataType: model.dataTypes.get(property.dataType.id), ...(shortForm(property.alias, schema) ? { set: shortForm(property.alias, schema) } : {}), value: schema ?? 'This site has no value schema for it. Look at an existing item with "umb get".' }, o)
      }
      return
    }
    case 'find': {
      const found = await content.find(client, catalog, need(args.join(' '), 'find <text>'), { kind: o.kind, take })
      return print(found, o, () => content.renderFound(cleanAll(found)))
    }
    case 'get': {
      const target = await locate()
      if (o.raw) return print(target.item, o)
      const item = await content.summarize(client, target)
      return print(item, o, process.stdout.isTTY ? () => content.renderItem(client, cleanAll(item)) : undefined)
    }
    case 'set':
      return content.set(client, catalog, await locate(), args.slice(1), options)
    case 'create':
      if (o.kind && !content.kinds.includes(o.kind as content.Kind)) throw new CliError(`--kind takes ${content.kinds.join(', ')}.`)
      return content.create(client, catalog, need(args[0], 'create <type> --parent <id> --name <name> alias=value ...'), args.slice(1), { ...options, kind: o.kind as content.Kind | undefined })
    case 'publish':
      return content.publish(client, await locate(['document', 'element']), options)
    case 'unpublish':
      return content.unpublish(client, catalog, await locate(['document', 'element']), options)
    case 'trash':
      return content.trash(client, catalog, await locate(), options)
    case 'block': {
      const [action, reference, ...rest] = args
      if (!isAction(action) || !reference) throw new CliError(`Usage:\n${blockUsage}`)
      const target = await content.locate(client, catalog, reference, { culture: o.culture })
      return block(client, catalog, action, target, rest, { ...options, json: o.json, pick: o.pick, all: o.all, place: { before: o.before, after: o.after, in: o.in } })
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
  if (error.code === 'EPIPE') process.exit(0)
  throw error
})

try {
  await run(process.argv.slice(2))
} catch (error) {
  if (error instanceof CliError) {
    const [first, ...rest] = error.message.split('\n')
    console.error([red(first!), ...rest].join('\n'))
    process.exitCode = error.exitCode
  } else {
    console.error((error as Error).stack ?? error)
    console.error('\nThis is a bug in umb. Please report it with the lines above: https://github.com/thebuilder/umbraco-cli/issues')
    process.exitCode = 70
  }
}
