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
const promo = id(31)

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
let version = '18.4.0'
/** What the library holds, by id. */
let library: Record<string, any> = {}
/** Umbraco's answer to a save of the page. */
let saves = 200
/** Whether the page is saved, and the answer never arrives. */
let lost = false
/** Umbraco's answer to publishing a library item. */
let publishes = 200
/** What Umbraco says is wrong with a new library item. */
let problem = ''
let requests: { method: string; path: string; body: string }[] = []
let server: http.Server
let origin: string
let home: string

function answer(method: string, url: URL, body: string): [number, unknown?, Record<string, string>?] {
  const path = url.pathname.replace('/umbraco/management/api/v1/', '')
  const ids = url.searchParams.getAll('id')
  if (path === 'security/back-office/token') return [200, { access_token: 't', expires_in: 300 }]
  if (path === 'server/information') return [200, { version }]
  if (path === `document/${page}` && method === 'GET') return [200, draft]
  if (path === `document/${b}` && method === 'GET') return [200, { ...draft, id: b, variants: [{ name: 'Parent', culture: null, segment: null, state: 'Draft' }] }]
  if (path === `document/${page}` && method === 'PUT') {
    if (saves !== 200) return [saves, { title: 'No' }]
    draft = { ...draft, values: JSON.parse(body).values }
    return [lost ? 0 : 200]
  }
  if (path === 'document-type/batch') return [200, { items: ids.map((i) => types[i]) }]
  if (path === 'data-type/schemas/batch') return [200, { items: [] }]
  const [kind, key] = path.split('/')
  if (path === 'element/validate') return problem ? [400, { title: problem }] : [200]
  if (path === 'element' && method === 'POST') {
    const sent = JSON.parse(body)
    library[sent.id] = { ...sent, variants: sent.variants.map((v: any) => ({ ...v, state: 'Draft' })) }
    return [201]
  }
  if (kind === 'element' && method === 'GET') return library[key!] ? [200, library[key!]] : [404]
  if (kind === 'element' && path.endsWith('/publish') && publishes !== 200) return [publishes, { title: 'Not allowed' }]
  if (kind === 'element' && path.endsWith('/publish')) for (const v of library[key!].variants) v.state = 'Published'
  if (path === 'item/language/default') return [200, { isoCode: 'en-US' }]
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
    if (!status) return void response.destroy()
    response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(data === undefined ? '' : JSON.stringify(data))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => server.close())
beforeEach(() => {
  requests = []
  languages = false
  version = '18.4.0'
  saves = 200
  lost = false
  publishes = 200
  problem = ''
  library = { [promo]: { id: promo, documentType: { id: teaser }, values: [{ alias: 'heading', culture: null, segment: null, value: 'Promo' }], variants: [{ name: 'Summer', culture: null, segment: null, state: 'Published' }] } }
  delete types[teaser]!.allowedInLibrary
  types.page.properties[0].variesByCulture = false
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

/** Puts the promo of the library first in the list. */
const showPromo = () => value('list').layout['Umbraco.BlockList'].unshift({ key: id(41), contentKey: promo, settingsKey: null, isExternalContent: true })
const libraryIds = () => Object.keys(library).filter((k) => k !== promo)

test('list shows a block from the library with its content, and counts it', async () => {
  version = '19.0.0'
  showPromo()
  const { out } = await umb('block', 'list', page, 'list')
  assert.match(out, new RegExp(`^1 +teaser +Promo +from the library: Summer ${promo} +${id(41)}$`, 'm'))
  assert.match(out, /^2 +teaser +First/m)
  delete library[promo]
  assert.match((await umb('block', 'list', page, 'list')).out, /^1 +missing +library item .* cannot be read/m)
})

test('the content of a library block is not changed from a page, and its settings are', async () => {
  version = '19.0.0'
  showPromo()
  assert.match((await umb('block', 'set', page, 'list', '1', 'heading=x', '--yes')).err, new RegExp(`umb set ${promo}`))
  assert.match((await umb('block', 'list', page, 'list.1.list')).err, /Its content is not on this page/)
  await saved('block', 'set', page, 'list', '1', 'settings.colour=red')
  assert.equal(value('list').layout['Umbraco.BlockList'][0].settingsKey, value('list').settingsData[0].key)
  assert.equal(value('list').contentData.length, 2)
})

test('a library item can be on a page twice, and each place moves on its own', async () => {
  version = '19.0.0'
  await saved('block', 'add', page, 'list', promo, '--before', '1')
  await saved('block', 'add', page, 'list', promo)
  const layout = () => value('list').layout['Umbraco.BlockList']
  assert.deepEqual(layout().map((n: any) => [n.contentKey, n.isExternalContent ?? false]), [[promo, true], [a, false], [b, false], [promo, true]])
  assert.notEqual(layout()[0].key, layout()[3].key)
  assert.equal(value('list').contentData.length, 2)
  const second = layout()[3].key
  await saved('block', 'move', page, 'list', second, '--after', '2')
  assert.deepEqual(layout().map((n: any) => n.contentKey), [promo, a, promo, b])
  await saved('block', 'remove', page, 'list', '1')
  assert.deepEqual(layout().map((n: any) => n.key ?? n.contentKey), [a, second, b])
})

test('share moves the content of a block to a new library item, published before the page needs it', async () => {
  version = '19.0.0'
  assert.match((await umb('block', 'share', page, 'list', '1', '--name', 'Hero', '--yes')).err, /allowedInLibrary:=true/)
  types[teaser]!.allowedInLibrary = true
  const plan = (await umb('block', 'share', page, 'list', '1', '--name', 'Hero')).out
  assert.match(plan, /Creates the library item "Hero" \(.*, and publishes it/)
  assert.deepEqual(libraryIds(), [])
  await saved('block', 'share', page, 'list', '1', '--name', 'Hero', '--plan', /--plan (\w+)/.exec(plan)![1]!)
  const [made] = libraryIds()
  assert.deepEqual([library[made!].variants[0].name, library[made!].variants[0].state, library[made!].values[0].value], ['Hero', 'Published', 'First'])
  const { layout, contentData, expose } = value('list')
  assert.deepEqual(layout['Umbraco.BlockList'][0], { contentKey: made, settingsKey: null, key: a, isExternalContent: true })
  assert.deepEqual([contentData.map((d: any) => d.key), expose], [[b], shown(b)])
})

test('a block that Umbraco would not publish becomes a draft in the library, and the plan says so', async () => {
  version = '19.0.0'
  types[teaser]!.allowedInLibrary = true
  problem = 'The image is missing'
  assert.match((await umb('block', 'share', page, 'list', '1', '--name', 'Hero')).out, /as a draft\.\n.*The image is missing/s)
  await saved('block', 'share', page, 'list', '1', '--name', 'Hero')
  assert.equal(library[libraryIds()[0]!].variants[0].state, 'Draft')
})

test('a new library item goes to the recycle bin when the page is not saved', async () => {
  version = '19.0.0'
  types[teaser]!.allowedInLibrary = true
  saves = 400
  const result = await umb('block', 'share', page, 'list', '1', '--name', 'Hero', '--yes')
  assert.equal(result.code, 1)
  assert.ok(requests.some((r) => r.path === `element/${libraryIds()[0]}/move-to-recycle-bin`))
  assert.match(result.err, /is in the recycle bin, because the page was not saved/)
})

test('unshare gives the page a copy and leaves the library item', async () => {
  version = '19.0.0'
  showPromo()
  await saved('block', 'unshare', page, 'list', '1')
  const { layout, contentData, expose } = value('list')
  const [node] = layout['Umbraco.BlockList']
  assert.deepEqual([node.key, node.isExternalContent], [id(41), false])
  assert.notEqual(node.contentKey, promo)
  assert.deepEqual(listed(), ['Promo', 'First', 'Second'])
  assert.equal(contentData.at(-1).key, node.contentKey)
  assert.deepEqual(expose.at(-1), { contentKey: node.contentKey, culture: null, segment: null })
  assert.equal(library[promo].values[0].value, 'Promo')
})

test('in rich text the tag follows the block into the library and back', async () => {
  version = '19.0.0'
  types[teaser]!.allowedInLibrary = true
  await saved('block', 'share', page, 'body', '1', '--name', 'Hero')
  const [made] = libraryIds()
  const placed = (content: string) => `<umb-rte-block data-key="${a}" data-content-key="${content}"></umb-rte-block>`
  assert.equal(value('body').markup, `<p>One</p>${placed(made!)}<p>Two</p>`)
  await saved('block', 'unshare', page, 'body', '1')
  assert.equal(value('body').markup, `<p>One</p>${placed(value('body').blocks.contentData[0].key)}<p>Two</p>`)
})

test('a library block in a grid area without a key of its own gets one', async () => {
  version = '19.0.0'
  types[teaser]!.allowedInLibrary = true
  const node = () => value('grid').layout['Umbraco.BlockGrid'][0].areas[0].items[0]
  node().key = '00000000-0000-0000-0000-000000000000'
  await saved('block', 'share', page, 'grid', '2', '--name', 'Hero')
  assert.equal(node().key, inner)
})

test('a list for one language gives the library item that language', async () => {
  version = '19.0.0'
  languages = true
  types[teaser]!.variesByCulture = true
  types[teaser]!.allowedInLibrary = true
  types.page.properties[0].variesByCulture = true
  draft.variants = ['en-US', 'da-DK'].map((culture) => ({ name: culture, culture, segment: null, state: 'Draft' }))
  draft.values[0].culture = 'da-DK'
  await saved('block', 'share', page, 'list', '1', '--name', 'Hero', '--culture', 'da-DK')
  const made = library[libraryIds()[0]!]
  assert.deepEqual([made.variants.map((v: any) => v.culture), made.values.map((v: any) => [v.culture, v.value])], [['da-DK'], [['da-DK', 'First']]])
  await saved('block', 'unshare', page, 'list', '1', '--culture', 'da-DK')
  const copy = value('list').contentData.at(-1)
  assert.deepEqual([copy.values.map((v: any) => [v.culture, v.value]), value('list').expose.at(-1).culture], [[['da-DK', 'First']], 'da-DK'])
})

test('before Umbraco 19 a block cannot use the library', async () => {
  types[teaser]!.allowedInLibrary = true
  assert.match((await umb('block', 'share', page, 'list', '1', '--name', 'Hero', '--yes')).err, /from Umbraco 19 on, and this site runs 18\.4\.0/)
  assert.match((await umb('block', 'add', page, 'list', promo, '--yes')).err, /from Umbraco 19 on/)
  assert.equal(sent(), 0)
})

test('visitors keep a block that the library cannot publish', async () => {
  version = '19.0.0'
  types[teaser]!.allowedInLibrary = true
  const share = ['block', 'share', page, 'list', '1', '--name', 'Hero', '--publish', '--yes']
  problem = 'The image is missing'
  assert.match((await umb(...share)).err, /Visitors would lose this block.*The image is missing/s)
  assert.deepEqual(libraryIds(), [])
  problem = ''
  publishes = 403
  const refused = await umb(...share)
  assert.notEqual(refused.code, 0)
  assert.match(refused.err, /The page is not changed/)
  assert.deepEqual(listed(), ['First', 'Second'])
  assert.equal(requests.some((r) => r.method === 'PUT' && r.path.startsWith('document/')), false)
  assert.ok(requests.some((r) => r.path.endsWith('/move-to-recycle-bin')))
})

test('with --yes it still says that visitors do not see the block', async () => {
  version = '19.0.0'
  types[teaser]!.allowedInLibrary = true
  problem = 'The image is missing'
  assert.match((await umb('block', 'share', page, 'list', '1', '--name', 'Hero', '--yes')).err, /The image is missing.*Visitors do not see it until/s)
})

test('the library item stays when the page was saved and only the answer got lost', async () => {
  version = '19.0.0'
  types[teaser]!.allowedInLibrary = true
  lost = true
  const result = await umb('block', 'share', page, 'list', '1', '--name', 'Hero', '--yes')
  assert.notEqual(result.code, 0)
  assert.match(result.err, /The page is saved and shows the new library item "Hero"/)
  assert.equal(requests.some((r) => r.path.endsWith('/move-to-recycle-bin')), false)
})

test('the same block again after one went to the library gets a key of its own', async () => {
  version = '19.0.0'
  types[teaser]!.allowedInLibrary = true
  const blocks = () => value('body').blocks
  await saved('block', 'add', page, 'body', 'teaser', 'heading=Twice')
  await saved('block', 'share', page, 'body', '2', '--name', 'Hero')
  await saved('block', 'add', page, 'body', 'teaser', 'heading=Twice')
  const layout = blocks().layout['Umbraco.RichText']
  const keys = layout.map((n: any) => n.key ?? n.contentKey)
  assert.equal(new Set([...keys, ...layout.map((n: any) => n.contentKey)]).size, 4)
  await saved('block', 'remove', page, 'body', '2')
  assert.equal(blocks().contentData.at(-1).values[0].value, 'Twice')
  assert.match(value('body').markup, new RegExp(keys[2]))
})

test('one library item in two places has settings for each', async () => {
  version = '19.0.0'
  showPromo()
  await saved('block', 'add', page, 'list', promo)
  await saved('block', 'set', page, 'list', '1', 'settings.colour=red')
  await saved('block', 'set', page, 'list', '4', 'settings.colour=blue')
  const { layout, settingsData } = value('list')
  const colour = (n: any) => settingsData.find((d: any) => d.key === n.settingsKey).values[0].value
  assert.deepEqual([colour(layout['Umbraco.BlockList'][0]), colour(layout['Umbraco.BlockList'][3])], ['red', 'blue'])
  await saved('block', 'remove', page, 'list', '4')
  assert.equal(value('list').settingsData.length, 1)
})

test('a library item in the recycle bin, or one that is not there, cannot be added', async () => {
  version = '19.0.0'
  library[promo].isTrashed = true
  assert.match((await umb('block', 'add', page, 'list', promo, '--yes')).err, /"Summer" is in the recycle bin/)
  assert.match((await umb('block', 'add', page, 'list', id(77), '--yes')).err, new RegExp(`no library item ${id(77)}`))
  assert.equal(sent(), 0)
})

test('a new block in a list for one language is shown in that language', async () => {
  languages = true
  types[teaser]!.variesByCulture = true
  types.page.properties[0].variesByCulture = true
  draft.variants = ['en-US', 'da-DK'].map((culture) => ({ name: culture, culture, segment: null, state: 'Draft' }))
  draft.values[0].culture = 'da-DK'
  await saved('block', 'add', page, 'list', 'teaser', 'heading=Ny', '--culture', 'da-DK')
  const { contentData, expose } = value('list')
  assert.deepEqual([contentData.at(-1).values[0].culture, expose.at(-1).culture], ['da-DK', 'da-DK'])
  // A block that did not say its language gets it with the first change.
  await saved('block', 'set', page, 'list', '1', 'heading=Først', '--culture', 'da-DK')
  assert.deepEqual(value('list').contentData[0].values.map((v: any) => [v.culture, v.value]), [['da-DK', 'Først']])
  assert.deepEqual(value('list').expose.map((e: any) => e.culture), ['da-DK', null, 'da-DK'])
})

test('settings that another block uses too stay when one of them is removed', async () => {
  const list = value('list')
  list.settingsData.push({ key: id(50), contentTypeKey: look, values: [] })
  for (const n of list.layout['Umbraco.BlockList']) n.settingsKey = id(50)
  await saved('block', 'remove', page, 'list', '1')
  assert.equal(value('list').settingsData.length, 1)
  await saved('block', 'remove', page, 'list', '1')
  assert.equal(value('list').settingsData.length, 0)
})

test('a copy of an item that is not live, or lacks the language, says so', async () => {
  version = '19.0.0'
  languages = true
  types[teaser]!.variesByCulture = true
  types.page.properties[0].variesByCulture = true
  draft.variants = ['en-US', 'da-DK'].map((culture) => ({ name: culture, culture, segment: null, state: 'Draft' }))
  draft.values[0].culture = 'da-DK'
  library[promo].variants = [{ name: 'Summer', culture: 'en-US', segment: null, state: 'Draft' }]
  library[promo].values[0].culture = 'en-US'
  showPromo()
  const { out } = await umb('block', 'unshare', page, 'list', '1', '--culture', 'da-DK')
  assert.match(out, /has the draft of "Summer".*has no da-DK, so the copy has its text in en-US/s)
})
