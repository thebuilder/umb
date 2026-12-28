#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { parseAccess } from './access.ts'
import { call, describeApi, edit } from './api.ts'
import { loadCatalog } from './catalog.ts'
import { Client } from './client.ts'
import { resolveSite, saveCredentials } from './config.ts'
import * as content from './content.ts'
import { CliError } from './errors.ts'
import { help } from './help.ts'
import { login, setAccess } from './login.ts'
import { print } from './output.ts'
import { Model, type TypeKind, valueSchemas } from './schema.ts'
import { bold, columns, fit, red } from './style.ts'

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
} as const

type Flag = keyof typeof flags

const write: Flag[] = ['yes', 'plan', 'no-input']
const output: Flag[] = ['json', 'pick', 'all']
/** The flags each command reads. Any other flag is an error, so a mistyped one never passes unnoticed. */
const accepted: Record<string, Flag[]> = {
  login: ['name'],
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
  upload: [...write, 'name', 'parent', 'type'],
  edit: [...write, 'add', 'unset'],
  delivery: [...output, 'media', 'preview', 'fetch', 'filter', 'sort', 'take', 'skip', 'expand', 'fields', 'culture', 'start-item'],
}

function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: flags, allowPositionals: true })
  } catch (error) {
    throw new CliError((error as Error).message)
  }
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

/** The nearest command, for a typo. */
function suggest(command: string): string {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (const [i, x] of [...a].entries()) row = row.reduce<number[]>((next, up, j) => [...next, j === 0 ? i + 1 : Math.min(up + 1, next[j - 1]! + 1, row[j - 1]! + (x === b[j - 1] ? 0 : 1))], [])
    return row.at(-1)!
  }
  const near = Object.keys(accepted).find((c) => c.startsWith(command) || distance(command, c) <= 2)
  return near ? ` Did you mean "${near}"?` : ''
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
  if (!command || command === 'help' || o.help) return console.log(fit(help(command === 'help' ? args[0] : command)))
  const allowed = accepted[command]
  if (!allowed) throw new CliError(`Unknown command "${command}".${suggest(command)} Run "umb help" for the list.`)
  const wrong = (Object.keys(o) as Flag[]).find((f) => f !== 'site' && !allowed.includes(f))
  if (wrong) throw new CliError(`"umb ${command}" does not take --${wrong}.\n\n${help(command)}`)

  if (command === 'login') return login(args[0], o.name)
  if (command === 'skill') return console.log(readFileSync(packageFile('skills/umbraco-cli/SKILL.md'), 'utf8'))
  if (command === 'browse') return browse(o.site)

  const site = resolveSite(o.site)
  if (command === 'logout') {
    saveCredentials(site.origin, undefined)
    return console.log(`Removed the credentials for ${site.origin}.`)
  }
  if (command === 'access') return setAccess(site, parseAccess(need(args[0], 'access <read|write|delete|admin>')))

  const client = new Client(site)
  const take = count(o.take, 'take')
  const options = { yes: o.yes, noInput: o['no-input'], plan: o.plan, culture: o.culture, name: o.name, publish: o.publish, parent: o.parent, type: o.type }

  if (command === 'delivery') {
    const shared = { culture: o.culture, startItem: o['start-item'], preview: o.preview, media: o.media, expand: o.expand, fields: o.fields }
    if (args[0]) return print(await content.deliveryItem(client, args[0], shared), o)
    const reply = await client.request('GET', `/umbraco/delivery/api/v2/${o.media ? 'media' : 'content'}`, {
      query: { fetch: o.fetch, filter: o.filter, sort: o.sort, skip: count(o.skip, 'skip'), take, expand: o.expand, fields: o.fields },
      headers: content.deliveryHeaders(shared),
    })
    return print(reply.data, o)
  }
  if (command === 'tree') {
    const result = await content.tree(client, o.kind ?? (o.media ? 'media' : 'document'), args[0], count(o.depth, 'depth') ?? 2, take ?? 50)
    if (!result.items.length) console.error('Nothing here.')
    return print(result, o, () => content.renderTree(result))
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
        delivery: delivery.status === 200 ? `on, ${delivery.data.total} published items` : delivery.status === 401 ? 'private, and the saved API key is missing or wrong' : 'off',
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
        print({ property: property.alias, dataType: model.dataTypes.get(property.dataType.id), value: schema ?? 'This site has no value schema for it. Look at an existing item with "umb get".' }, o)
      }
      return
    }
    case 'find': {
      const found = await content.find(client, catalog, need(args.join(' '), 'find <text>'), { kind: o.kind, take })
      return print(found, o, () => content.renderFound(found))
    }
    case 'get': {
      const target = await locate()
      if (o.raw) return print(target.item, o)
      const item = await content.summarize(client, target)
      return print(item, o, process.stdout.isTTY ? () => content.renderItem(client, item) : undefined)
    }
    case 'set':
      return content.set(client, catalog, await locate(), args.slice(1), options)
    case 'create':
      if (o.kind && !content.kinds.includes(o.kind as content.Kind)) throw new CliError(`--kind takes ${content.kinds.join(', ')}.`)
      return content.create(client, catalog, need(args[0], 'create <type> --parent <id> --name <name> alias=value ...'), args.slice(1), { ...options, kind: o.kind as content.Kind | undefined })
    case 'publish':
      return content.publish(client, await locate(['document', 'element']), options)
    case 'unpublish':
      return content.unpublish(client, await locate(['document', 'element']), options)
    case 'trash':
      return content.trash(client, await locate(), options)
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
