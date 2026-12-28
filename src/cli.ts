#!/usr/bin/env node
import { cpSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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

const flags = {
  site: { type: 'string', short: 's' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
  refresh: { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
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

const write: Flag[] = ['yes', 'plan']
const output: Flag[] = ['pick', 'all']
/** The flags each command reads. Any other flag is an error, so a mistyped one never passes unnoticed. */
const accepted: Record<string, Flag[]> = {
  login: ['name'],
  logout: [],
  access: [],
  status: ['refresh'],
  skill: [],
  api: ['response', 'take', 'refresh'],
  call: [...write, ...output, 'body', 'refresh'],
  schema: ['media'],
  find: ['kind', 'take'],
  tree: ['media', 'kind', 'depth', 'take'],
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

const packageFile = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url))

async function run(argv: string[]) {
  const { values: o, positionals } = parse(argv)
  const [command, ...args] = positionals
  if (o.version) return console.log(JSON.parse(readFileSync(packageFile('package.json'), 'utf8')).version)
  if (!command || command === 'help' || o.help) return console.log(help(command === 'help' ? args[0] : command))
  const allowed = accepted[command]
  if (!allowed) throw new CliError(`Unknown command "${command}". Run "umb help".`)
  const wrong = (Object.keys(o) as Flag[]).find((f) => f !== 'site' && !allowed.includes(f))
  if (wrong) throw new CliError(`"umb ${command}" does not take --${wrong}.\n\n${help(command)}`)

  if (command === 'login') return login(args[0], o.name)
  if (command === 'skill') {
    if (!args[0]) return console.log(readFileSync(packageFile('skill/SKILL.md'), 'utf8'))
    cpSync(packageFile('skill'), join(args[0], 'umbraco-cli'), { recursive: true })
    return console.log(`Wrote ${join(args[0], 'umbraco-cli', 'SKILL.md')}`)
  }

  const site = resolveSite(o.site)
  if (command === 'logout') {
    saveCredentials(site.origin, undefined)
    return console.log(`Removed the credentials for ${site.origin}.`)
  }
  if (command === 'access') return setAccess(site, parseAccess(need(args[0], 'access <read|write|delete|admin>')))

  const client = new Client(site)
  const take = count(o.take, 'take')
  const options = { yes: o.yes, plan: o.plan, culture: o.culture, name: o.name, publish: o.publish, parent: o.parent, type: o.type }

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
    return console.log((await content.tree(client, o.kind ?? (o.media ? 'media' : 'document'), args[0], count(o.depth, 'depth') ?? 2, take ?? 50)).join('\n') || 'Nothing here.')
  }

  const catalog = await loadCatalog(client, o.refresh)
  const locate = (kinds?: content.Kind[]) => content.locate(client, catalog, need(args[0], `${command} <id or path>`), { culture: o.culture, kinds })
  switch (command) {
    case 'status': {
      const [server, user] = await Promise.all([client.get('server/information'), client.get('user/current')])
      const delivery = await client.request('GET', '/umbraco/delivery/api/v2/content', { query: { take: 1 }, tolerate: [401, 404] })
      const state = delivery.status === 200 ? `on, ${delivery.data.total} published items` : delivery.status === 401 ? 'private, and the saved API key is missing or wrong' : 'off'
      return console.log(
        [
          `Site: ${site.name} (${site.origin}), Umbraco ${server.version.split('+')[0]}, ${server.runtimeMode} mode`,
          `API user: ${user.name}${user.isAdmin ? ', an administrator' : ''}`,
          `Sections: ${user.allowedSections.map((s: string) => s.replace('Umb.Section.', '')).join(', ')}`,
          `Access: ${site.access}`,
          `Delivery API: ${state}`,
          `Operations: ${catalog.operations.length}, from ${catalog.source}`,
        ].join('\n'),
      )
    }
    case 'api':
      return console.log(describeApi(catalog, args, { response: o.response, take }))
    case 'call':
      return call(client, catalog, args, o)
    case 'edit':
      return edit(client, catalog, need(args[0], 'edit <resource> <id> path=value ...'), need(args[1], 'edit <resource> <id> path=value ...'), args.slice(2), o)
    case 'schema': {
      const kind: TypeKind = o.media ? 'media-type' : 'document-type'
      const model = await Model.load(client, catalog, kind)
      if (!args.length) return print(model.types.map((t) => model.describe(t)).join('\n\n'))
      for (const name of args) {
        const [alias, propertyAlias] = name.split('.')
        const type = model.find(alias!)
        if (!propertyAlias) {
          console.log(model.describe(type))
          continue
        }
        const property = model.properties(type).find((p) => p.alias.toLowerCase() === propertyAlias.toLowerCase())
        if (!property) throw new CliError(`${type.alias} has no property "${propertyAlias}". It has: ${model.properties(type).map((p) => p.alias).join(', ')}.`)
        const schema = (await valueSchemas(client, catalog, [property.dataType.id])).get(property.dataType.id)
        print({ property: property.alias, dataType: model.dataTypes.get(property.dataType.id), value: schema ?? 'This site has no value schema for it. Look at an existing item with "umb get".' })
      }
      return
    }
    case 'find':
      return console.log((await content.find(client, catalog, need(args.join(' '), 'find <text>'), { kind: o.kind, take })).join('\n') || 'Nothing found. The search index can lag behind, so "umb tree" may still show it.')
    case 'get': {
      const target = await locate()
      return print(o.raw ? target.item : await content.summarize(client, target), o)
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

try {
  await run(process.argv.slice(2))
} catch (error) {
  if (!(error instanceof CliError)) throw error
  console.error(error.message)
  process.exitCode = error.exitCode
}
