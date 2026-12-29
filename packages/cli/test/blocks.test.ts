import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

// A stand-in for a site with one page that has a block list, a grid and rich text. It keeps what it is sent.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [page, teaser, columnsType, look, a, b, row, inner, other] = [1, 2, 3, 4, 11, 12, 13, 14, 15].map(id) as [string, string, string, string, string, string, string, string, string]
const [left, right] = [id(21), id(22)]

const property = (alias: string, dataType: string, variesByCulture = false) => ({ alias, variesByCulture, dataType: { id: dataType } })
const types: Record<string, any> = {
  page: { id: 'page', alias: 'page', compositions: [], properties: ['list', 'grid', 'body', 'text'].map((p) => property(p, p)) },
  [teaser]: { id: teaser, alias: 'teaser', compositions: [], properties: [property('heading', 'text', true), property('list', 'list')] },
  [columnsType]: { id: columnsType, alias: 'columns', compositions: [], properties: [] },
  [look]: { id: look, alias: 'look', compositions: [], properties: [property('colour', 'text')] },
}
const areas = [{ key: left, alias: 'left', columnSpan: 6 }, { key: right, alias: 'right', columnSpan: 6 }]
const dataTypes: Record<string, any> = {
  text: { id: 'text', editorAlias: 'Umbraco.TextBox', values: [] },
  list: { id: 'list', editorAlias: 'Umbraco.BlockList', values: [{ alias: 'blocks', value: [{ contentElementTypeKey: teaser, settingsElementTypeKey: look }] }] },
  grid: { id: 'grid', editorAlias: 'Umbraco.BlockGrid', values: [{ alias: 'gridColumns', value: 12 }, { alias: 'blocks', value: [{ contentElementTypeKey: columnsType, allowAtRoot: true, allowInAreas: false, areas }, { contentElementTypeKey: teaser, allowAtRoot: false, allowInAreas: true, areas: [] }] }] },
  body: { id: 'body', editorAlias: 'Umbraco.RichText', values: [{ alias: 'blocks', value: [{ contentElementTypeKey: teaser }] }] },
}
const block = (key: string, type = teaser, heading?: string) => ({ key, contentTypeKey: type, values: heading ? [{ alias: 'heading', culture: null, segment: null, value: heading }] : [] })
const shown = (...keys: string[]) => keys.map((contentKey) => ({ contentKey, culture: null, segment: null }))
const tag = (key: string) => `<umb-rte-block data-content-key="${key}"></umb-rte-block>`
const start = () => ({
  list: { layout: { 'Umbraco.BlockList': [{ contentKey: a, settingsKey: null }, { contentKey: b, settingsKey: null }] }, contentData: [block(a, teaser, 'First'), block(b, teaser, 'Second')], settingsData: [], expose: shown(a, b) },
  grid: {
    layout: { 'Umbraco.BlockGrid': [{ contentKey: row, settingsKey: null, columnSpan: 12, rowSpan: 1, areas: [{ key: left, items: [{ contentKey: inner, settingsKey: null, columnSpan: 6, rowSpan: 1, areas: [] }] }, { key: right, items: [] }] }, { contentKey: other, settingsKey: null, columnSpan: 12, rowSpan: 1, areas: [] }] },
    contentData: [block(row, columnsType), block(inner), block(other, columnsType)],
    settingsData: [],
    expose: shown(row, inner, other),
  },
  body: { markup: `<p>One</p>${tag(a)}<p>Two</p>`, blocks: { layout: { 'Umbraco.RichText': [{ contentKey: a, settingsKey: null }] }, contentData: [block(a)], settingsData: [], expose: shown(a) } },
})

let draft: any
let languages = false
let requests: { method: string; path: string; body: string }[] = []
let server: http.Server
let origin: string
let home: string

function answer(method: string, url: URL, body: string): [number, unknown?, Record<string, string>?] {
  const path = url.pathname.replace('/umbraco/management/api/v1/', '')
  const ids = url.searchParams.getAll('id')
  if (path === 'security/back-office/token') return [200, { access_token: 't', expires_in: 300 }]
  if (path === 'server/information') return [200, { version: '18.4.0' }]
  if (path === `document/${page}` && method === 'GET') return [200, draft]
  if (path === `document/${b}` && method === 'GET') return [200, { ...draft, id: b, variants: [{ name: 'Parent', culture: null, segment: null, state: 'Draft' }] }]
  if (path === `document/${page}` && method === 'PUT') {
    draft = { ...draft, values: JSON.parse(body).values }
    return [200]
  }
  if (path === 'document-type/batch') return [200, { items: ids.map((i) => types[i]) }]
  if (path === 'data-type/schemas/batch') return [200, { items: [] }]
  const [kind, key] = path.split('/')
  if (kind === 'document-type' && types[key!]) return [200, { ...types[key!], variesByCulture: languages && key !== look }]
  if (kind === 'data-type' && dataTypes[key!]) return [200, dataTypes[key!]]
  if (path.endsWith('/copy')) return [201, undefined, { 'umb-generated-resource': id(99) }]
  if (method === 'PUT') return [200]
  return [404, { title: 'Not found' }]
}

before(async () => {
  server = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const url = new URL(request.url!, 'http://site')
    requests.push({ method: request.method!, path: url.pathname.replace('/umbraco/management/api/v1/', ''), body })
    const [status, data, headers] = answer(request.method!, url, body)
    response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(data === undefined ? '' : JSON.stringify(data))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => server.close())
beforeEach(() => {
  requests = []
  languages = false
  for (const type of [types[teaser]!, types.page]) type.variesByCulture = false
  draft = { id: page, isTrashed: false, template: null, documentType: { id: 'page' }, values: Object.entries(start()).map(([alias, value]) => ({ alias, culture: null, segment: null, value })), variants: [{ name: 'Page', culture: null, segment: null, state: 'Draft' }] }
  home = mkdtempSync(join(tmpdir(), 'umb-test-'))
})

function umb(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const child = spawn(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), ...args], {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'), UMBRACO_BASE_URL: origin, UMBRACO_CLIENT_ID: 'umbraco-back-office-x', UMBRACO_CLIENT_SECRET: 'very-secret' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (err += d))
  return new Promise((resolve) => child.on('close', (code) => resolve({ code: code ?? -1, out, err })))
}
async function saved(...args: string[]) {
  const result = await umb(...args, '--yes')
  assert.equal(result.code, 0, result.err)
  return result.out
}
const value = (alias: string) => draft.values.find((v: any) => v.alias === alias).value
const headings = (blocks: any, list: any[]) => list.map((n) => blocks.contentData.find((d: any) => d.key === n.contentKey).values.find((v: any) => v.alias === 'heading')?.value)
const listed = () => headings(value('list'), value('list').layout['Umbraco.BlockList'])
const sent = () => requests.filter((r) => r.method === 'PUT' && !r.path.endsWith('/validate')).length

test('a new block is in the data, the layout and expose under one key, at its place', async () => {
  const out = await saved('block', 'add', page, 'list', 'Teaser', 'heading=New', '--before', '2')
  assert.deepEqual(listed(), ['First', 'New', 'Second'])
  const { contentData, expose, layout } = value('list')
  const { key } = contentData.find((d: any) => d.values[0].value === 'New')
  assert.equal(layout['Umbraco.BlockList'][1].contentKey, key)
  assert.deepEqual(expose.at(-1), { contentKey: key, culture: null, segment: null })
  assert.match(out, new RegExp(`The new block is 2 \\(${key}\\)`))
})

test('the plan of a new block can be run, and shows only what is added', async () => {
  const command = ['block', 'add', page, 'list', 'teaser', 'heading=New', '--before', '1']
  const plan = (await umb(...command)).out
  assert.match(plan, /Add a teaser to list, as block 1, of "Page"/)
  assert.doesNotMatch(plan, /^ {2}- /m)
  await saved(...command, '--plan', /--plan (\w+)/.exec(plan)![1]!)
  assert.deepEqual(listed(), ['New', 'First', 'Second'])
})

test('a type the property does not take is refused', async () => {
  const result = await umb('block', 'add', page, 'list', 'columns', '--yes')
  assert.match(result.err, /does not take "columns"\. It takes: teaser/)
  assert.equal(sent(), 0)
})

test('a block is changed, moved and removed by its number', async () => {
  await saved('block', 'set', page, 'list', '2', 'heading=Changed', 'settings.colour=red')
  await saved('block', 'move', page, 'list', '2', '--before', '1')
  assert.deepEqual(listed(), ['Changed', 'First'])
  const { settingsData, layout } = value('list')
  assert.equal(settingsData[0].contentTypeKey, look)
  assert.equal(layout['Umbraco.BlockList'][0].settingsKey, settingsData[0].key)
  await saved('block', 'remove', page, 'list', '1')
  assert.deepEqual(value('list'), { layout: { 'Umbraco.BlockList': [{ contentKey: a, settingsKey: null }] }, contentData: [block(a, teaser, 'First')], settingsData: [], expose: shown(a) })
})

test('a block goes in a grid area as wide as the area, and only where its type may be', async () => {
  await saved('block', 'add', page, 'grid', 'teaser', 'heading=Right', '--in', '1.right')
  const node = value('grid').layout['Umbraco.BlockGrid'][0].areas[1].items[0]
  assert.deepEqual([node.columnSpan, node.rowSpan, node.areas], [6, 1, []])
  assert.match((await umb('block', 'add', page, 'grid', 'teaser', '--yes')).err, /may not go at the top level/)
  assert.match((await umb('block', 'add', page, 'grid', 'columns', '--in', '1.left', '--yes')).err, /may not go in an area/)
  assert.match((await umb('block', 'add', page, 'grid', 'teaser', '--in', '1.middle', '--yes')).err, /--in 1\.left, --in 1\.right/)
})

test('a new grid block gets its areas and the full width', async () => {
  await saved('block', 'add', page, 'grid', 'columns')
  const { contentKey: _, ...node } = value('grid').layout['Umbraco.BlockGrid'].at(-1)
  assert.deepEqual(node, { settingsKey: null, columnSpan: 12, rowSpan: 1, areas: [{ key: left, items: [] }, { key: right, items: [] }] })
})

test('removing a grid block removes the blocks in it', async () => {
  await saved('block', 'remove', page, 'grid', '1')
  assert.deepEqual(value('grid').contentData.map((d: any) => d.key), [other])
  assert.deepEqual(value('grid').expose, shown(other))
})

test('a block cannot go inside itself', async () => {
  assert.match((await umb('block', 'move', page, 'grid', '1', '--before', '2', '--yes')).err, /inside the one you move/)
  assert.equal(sent(), 0)
})

test('blocks in rich text have a tag in the text', async () => {
  await saved('block', 'add', page, 'body', 'teaser', '--before', '1')
  const key = value('body').blocks.contentData[1].key
  assert.equal(value('body').markup, `<p>One</p>${tag(key)}${tag(a)}<p>Two</p>`)
  await saved('block', 'move', page, 'body', '1', '--after', '2')
  assert.equal(value('body').markup, `<p>One</p>${tag(a)}${tag(key)}<p>Two</p>`)
  await saved('block', 'remove', page, 'body', a)
  assert.equal(value('body').markup, `<p>One</p>${tag(key)}<p>Two</p>`)
})

test('a list inside a block is reached through that block, and can start empty', async () => {
  await saved('block', 'add', page, 'list.2.list', 'teaser', 'heading=Deep')
  const nested = value('list').contentData[1].values.find((v: any) => v.alias === 'list').value
  assert.deepEqual(headings(nested, nested.layout['Umbraco.BlockList']), ['Deep'])
  assert.deepEqual(listed(), ['First', 'Second'])
})

test('a block with languages in a shared list shows in every language of the page, or in the one asked for', async () => {
  languages = true
  types[teaser]!.variesByCulture = true
  draft.variants = ['en-US', 'da-DK'].map((culture) => ({ name: culture, culture, segment: null, state: 'Draft' }))
  await saved('block', 'add', page, 'list', 'teaser', 'heading@en-US=Hi', 'heading@da-DK=Hej')
  assert.deepEqual(value('list').expose.slice(2).map((e: any) => e.culture), ['en-US', 'da-DK'])
  assert.deepEqual(value('list').contentData.at(-1).values.map((v: any) => [v.culture, v.value]), [['en-US', 'Hi'], ['da-DK', 'Hej']])
  await saved('block', 'add', page, 'list', 'teaser', 'heading=Kun dansk', '--culture', 'da-DK')
  assert.deepEqual(value('list').expose.slice(4).map((e: any) => e.culture), ['da-DK'])
})

test('a property without blocks says so', async () => {
  assert.match((await umb('block', 'list', page, 'text')).err, /is a TextBox and holds no blocks/)
})

test('move and copy name the new parent, and copy takes the pages below only when asked', async () => {
  assert.match((await umb('move', page, b)).out, new RegExp(`Move document "Page" \\(${page}\\) under "Parent"`))
  await saved('move', page, 'root')
  assert.deepEqual(JSON.parse(requests.find((r) => r.path.endsWith('/move'))!.body), { target: null })
  assert.match(await saved('copy', page, b), new RegExp(`The copy is a draft \\(${id(99)}\\)`))
  await saved('copy', page, b, '--below')
  assert.deepEqual(requests.filter((r) => r.path.endsWith('/copy')).map((r) => JSON.parse(r.body).includeDescendants), [false, true])
})
