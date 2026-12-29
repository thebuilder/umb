import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'

// A stand-in for a site with one page, that keeps what it is sent. Like Umbraco, it answers 200 to values it does not keep.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [page, photo, shared, folder, teaser] = [1, 2, 3, 4, 6].map(id) as [string, string, string, string, string]
const text = { type: ['string', 'null'] }
const schemas: Record<string, unknown> = {
  title: text,
  summary: text,
  image: { type: ['array', 'null'], maxItems: 1, items: { type: 'object', required: ['key', 'mediaKey'], properties: { key: { type: 'string', format: 'uuid' }, mediaKey: { type: 'string', format: 'uuid' } } } },
  related: { type: ['array', 'null'], items: { type: 'object', required: ['type', 'unique'], properties: { type: { type: 'string', enum: ['document', 'media'] }, unique: { type: 'string', format: 'uuid' } } } },
  body: { type: ['object', 'null'], properties: { markup: { type: 'string' }, blocks: { type: ['object', 'null'] } } },
}
const value = (alias: string, value: unknown) => ({ alias, culture: null, segment: null, value })

let draft: any
let type: any
let live: any
let forgets: string[] = []
let imageProperties: any[] = []
/** Properties of the page type that vary by culture. */
let varying: string[] = []
let requests: { method: string; path: string; body: string }[] = []
let server: http.Server
let origin: string
/** What document/urls answers: the culture and the address of each published page. */
let addresses: Record<string, [string | null, string][]> = {}
let home: string

function answer(method: string, url: URL, body: string): [number, unknown?] {
  const path = url.pathname.replace('/umbraco/management/api/v1/', '')
  const ids = url.searchParams.getAll('id')
  if (path === 'security/back-office/token') return [200, { access_token: 't', expires_in: 300 }]
  if (path === `document-type/${teaser}` && method === 'PUT') {
    const sent = JSON.parse(body)
    type = { ...type, ...sent, containers: sent.containers.filter((c: any) => sent.properties.some((p: any) => p.container?.id === c.id)) }
    return [200]
  }
  if (path === `document-type/${teaser}`) return [200, type]
  if (path === 'tree/document-type/root') return [200, { total: 1, items: [{ id: teaser, hasChildren: false }] }]
  if (path === 'document-type/batch') return [200, { total: 1, items: [type] }]
  if (path === 'data-type/batch') return [200, { total: 1, items: ids.map((i) => ({ id: i, name: 'Text', editorAlias: 'Umbraco.TextBox', values: [] })) }]
  if (path === `document/${page}` && method === 'GET') return [200, draft]
  if (path === `document/${page}` && method === 'PUT') {
    const sent = JSON.parse(body)
    draft = { ...draft, values: sent.values.map((v: any) => (forgets.includes(v.alias) ? { ...v, value: null } : v)) }
    return [200]
  }
  if (path === `document/${page}/published`) return live ? [200, live] : [404]
  if (path === `document/${page}/referenced-by`) return [200, { total: 1, items: [{ id: shared, name: 'Teaser' }] }]
  if (path === 'trap') return [400, { title: 'The name "umb trash 1 --yes" is taken' }]
  if (path === 'server/information') return [200, { version: '18.4.0' }]
  if (path === 'user/current') return [200, { name: 'Agent', isAdmin: true, allowedSections: [] }]
  if (path === 'tree/document/root') return [200, { total: 2, items: [{ id: id(20), hasChildren: true }, { id: id(21), hasChildren: true }] }]
  if (path === 'document/urls') return [200, ids.map((i) => ({ id: i, urlInfos: (addresses[i] ?? []).map(([culture, url]) => ({ culture, url })) }))]
  if (path === 'tree/document/children' && url.searchParams.get('parentId') === id(20)) return [200, { total: 2, items: [{ id: page, hasChildren: false }, { id: id(22), hasChildren: false }] }]
  if (path === 'tree/document/children' && url.searchParams.get('parentId') === id(21)) return [200, { total: 1, items: [{ id: id(23), hasChildren: false }] }]
  if (path === 'tree/document/children') return [200, { total: 2, items: [{ id: id(7), variants: [{ name: 'Below' }] }, { id: id(8), variants: [{ name: 'Lower' }] }] }]
  if (path === `document/${page}/referenced-descendants`) return [200, { total: 1, items: [{ id: id(7) }] }]
  if (path === `recycle-bin/document/${page}/original-parent`) return [200, { id: shared }]
  if (path === `element/folder/${folder}`) return [200, { id: folder, name: 'Teasers' }]
  if (path === 'document-type/page') return [200, { id: 'page', alias: 'page', variesByCulture: varying.length > 0, compositions: [], properties: Object.keys(schemas).map((alias) => ({ alias, variesByCulture: varying.includes(alias), dataType: { id: alias } })) }]
  if (path === 'media-type/image') return [200, { id: 'image', alias: 'Image', compositions: [], properties: imageProperties }]
  if (path === 'item/media-type/allowed') return [200, { total: 1, items: [{ id: 'image', name: 'Image', matchedFileExtension: true }] }]
  if (path === 'media/urls') return [200, [{ urlInfos: [] }]]
  if (path === 'data-type/schemas/batch') return [200, { items: ids.map((d) => ({ id: d, jsonSchema: schemas[d] })) }]
  if (path === 'item/media') return [200, ids.filter((i) => i === photo).map((i) => ({ id: i }))]
  if (path === 'item/document') return [200, ids.filter((i) => i === shared).map((i) => ({ id: i }))]
  if (path === 'item/document/search') return [200, { total: 1, items: [{ id: page, variants: [{ name: 'Bad\u001b[2Jname\u009b1m', culture: null, state: 'Draft' }] }] }]
  if (url.pathname.includes('/item/')) return [200, { total: 0, items: [] }]
  if (method === 'PUT' || method === 'POST') return [200]
  return [404, { title: 'Not found' }]
}

before(async () => {
  server = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const url = new URL(request.url!, 'http://site')
    requests.push({ method: request.method!, path: url.pathname.replace('/umbraco/management/api/v1/', ''), body })
    if (url.pathname.startsWith('/umbraco/delivery/')) return void response.writeHead(401).end()
    if (url.pathname.endsWith('/half')) {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' })
      response.write('{"a":')
      return void setTimeout(() => response.destroy(), 20)
    }
    const [status, data] = answer(request.method!, url, body)
    response.writeHead(status, { 'content-type': 'application/json' }).end(data === undefined ? '' : JSON.stringify(data))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => server.close())
beforeEach(() => {
  requests = []
  forgets = []
  imageProperties = []
  varying = []
  addresses = {}
  draft = { id: page, isTrashed: false, template: null, documentType: { id: 'page' }, values: [value('title', 'Old')], variants: [{ name: 'Page', culture: null, segment: null, state: 'Published' }] }
  live = structuredClone(draft)
  type = { id: teaser, alias: 'teaser', name: 'Teaser', compositions: [], containers: [], properties: [{ id: id(20), alias: 'heading', name: 'Heading', dataType: { id: id(21) } }] }
  home = mkdtempSync(join(tmpdir(), 'umb-test-'))
})

function umb(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const child = spawn(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), ...args], {
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'), UMBRACO_BASE_URL: origin, UMBRACO_CLIENT_ID: 'umbraco-back-office-x', UMBRACO_CLIENT_SECRET: 'very-secret', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (err += d))
  return new Promise((resolve) => child.on('close', (code) => resolve({ code: code ?? -1, out, err })))
}
const changes = () => requests.filter((r) => /^(PUT|POST|DELETE)$/.test(r.method) && !/validate|token$/.test(r.path)).map((r) => `${r.method} ${r.path}`)
const stored = (alias: string) => draft.values.find((v: any) => v.alias === alias)?.value
const planOf = (out: string) => /--plan (\w+)/.exec(out)![1]!

test('a pick of something that does not exist is refused before anything is sent', async () => {
  const result = await umb(['set', page, `image:=[{"key":"${id(9)}","mediaKey":"${id(99)}"}]`, '--yes'])
  assert.equal(result.code, 2)
  assert.match(result.err, new RegExp(`no media with id ${id(99)}`))
  assert.deepEqual(changes(), [])
})

test('a value that is wrong on the inside is refused, and says where', async () => {
  const result = await umb(['set', page, `related:=["${shared}"]`, '--yes'])
  assert.equal(result.code, 2)
  assert.match(result.err, /related: \[0\] must be object, not string\. Run "umb schema page\.related"/)
  assert.deepEqual(changes(), [])
})

test('a value that Umbraco did not keep is an error, and is not published', async () => {
  forgets = ['summary']
  const result = await umb(['set', page, 'summary=Hello', '--publish', '--yes'])
  assert.equal(result.code, 1)
  assert.match(result.err, /did not keep all of summary/)
  assert.deepEqual(changes(), [`PUT document/${page}`])
})

test('pickers take ids and rich text takes HTML', async () => {
  const change = ['set', page, `image=${photo}`, `related=${shared}`, 'body=<p>Hi</p>']
  const plan = planOf((await umb(change)).out)
  const result = await umb([...change, '--plan', plan])
  assert.equal(result.code, 0, result.err)
  assert.equal(stored('image')[0].mediaKey, photo)
  assert.match(stored('image')[0].key, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
  assert.deepEqual(stored('related'), [{ type: 'document', unique: shared }])
  assert.deepEqual(stored('body'), { blocks: { layout: {}, contentData: [], settingsData: [], expose: [] }, markup: '<p>Hi</p>' })
})

test('new HTML keeps the blocks of the rich text it replaces', async () => {
  const blocks = { layout: { 'Umbraco.RichText': [{ contentKey: 'k' }] }, contentData: [{ key: 'k' }], settingsData: [], expose: [{ contentKey: 'k' }] }
  draft.values.push(value('body', { markup: '<p>Old</p>', blocks }))
  await umb(['set', page, 'body=<p>New</p>', '--yes'])
  assert.deepEqual(stored('body'), { markup: '<p>New</p>', blocks })
})

test('publishing a change shows the earlier drafts that go live with it', async () => {
  draft.values.push(value('summary', 'Not ready'))
  draft.variants[0].state = 'PublishedPendingChanges'
  const plan = await umb(['set', page, 'title=New', '--publish'])
  assert.match(plan.out, /earlier draft changes live:\nvalues\[summary\]\n {2}\+ .*Not ready/)
  // The draft can change in between without a change to what this command writes.
  live.values.push(value('summary', 'Not ready'))
  assert.match((await umb(['set', page, 'title=New', '--publish', '--plan', planOf(plan.out)])).err, /not the same as in that plan/)
})

test('a publish plan shows what visitors will see change', async () => {
  draft.values = [value('title', 'Draft title')]
  draft.variants[0].state = 'PublishedPendingChanges'
  assert.match((await umb(['publish', page])).out, /- "Old"\n {2}\+ "Draft title"/)
  live = undefined
  assert.match((await umb(['publish', page])).out, /not live yet/)
})

test('a page with languages and nothing live asks which one to publish', async () => {
  draft.variants = [{ name: 'Page', culture: 'en-US', segment: null, state: 'Draft' }, { name: 'Side', culture: 'da-DK', segment: null, state: 'Draft' }]
  const result = await umb(['set', page, 'title=New', '--publish', '--yes'])
  assert.equal(result.code, 2)
  assert.match(result.err, /--culture\. It has: en-US, da-DK/)
  assert.deepEqual(changes(), [])
  assert.match((await umb(['publish', page, '--culture', 'da'])).err, /Did you mean da-DK/)
})

test('trash shows what is below and what refers to it, and its plan covers the content', async () => {
  const plan = await umb(['trash', page])
  assert.match(plan.out, /1 item refers to it: Teaser\n2 items directly below: Below, Lower\nEverything below goes along\.\nOther items refer to 1 item below it\./)
  draft.values = [value('title', 'Edited since')]
  assert.match((await umb(['trash', page, '--plan', planOf(plan.out)])).err, /not the same as in that plan/)
  assert.deepEqual(changes(), [])
  assert.match((await umb(['trash', page, '--yes'])).out, new RegExp(`umb api PutRecycleBinDocumentByIdRestore id=${page} --body '\\{"target":\\{"id":"${shared}"\\}\\}'`))
})

test('a plan for one site does not fit another', async () => {
  const plan = planOf((await umb(['set', page, 'title=New'])).out)
  const result = await umb(['set', page, 'title=New', '--plan', plan], { UMBRACO_BASE_URL: origin.replace('127.0.0.1', 'localhost') })
  assert.match(result.err, /not the same as in that plan/)
  assert.deepEqual(changes(), [])
})

test('an upload sends the file only when the plan fits', async () => {
  const file = join(home, 'photo.jpg')
  writeFileSync(file, 'x')
  assert.match((await umb(['upload', file, '--plan', 'deadbeef'])).err, /not the same as in that plan/)
  assert.deepEqual(changes(), [])
  assert.equal((await umb(['upload', file, '--yes'])).code, 0)
  assert.deepEqual(changes(), ['POST temporary-file', 'POST media'])
})

test('an upload plan does not fit a file of text that changed', async () => {
  imageProperties = [{ alias: 'title', variesByCulture: false, dataType: { id: 'title' } }]
  const [photoFile, alt] = [join(home, 'photo.jpg'), join(home, 'alt.txt')]
  writeFileSync(photoFile, 'x')
  writeFileSync(alt, 'Old alt')
  const plan = planOf((await umb(['upload', photoFile, `title=@${alt}`])).out)
  writeFileSync(alt, 'Another alt')
  assert.equal((await umb(['upload', photoFile, `title=@${alt}`, '--plan', plan])).code, 2)
  assert.deepEqual(changes(), [])
})

test('an empty flag is an error, because it would drop a check', async () => {
  const result = await umb(['set', page, 'title=New', '--plan', ''])
  assert.equal(result.code, 2)
  assert.match(result.err, /--plan is empty/)
  assert.deepEqual(changes(), [])
})

test('a plan for any operation shows its query and files, and says what it leaves out', async () => {
  const file = join(home, 'a.txt')
  writeFileSync(file, 'hello')
  assert.match((await umb(['api', 'PostTemporaryFile', `Id=${id(5)}`, `File=@${file}`])).out, /File: the file a\.txt \(5 bytes\)/)
  const result = await umb(['api', 'PUT', '/umbraco/management/api/v1/x', 'force=true', '--body', JSON.stringify(Array.from({ length: 300 }, (_, i) => i))])
  assert.match(result.out, /force: true/)
  assert.match(result.out, /102 more lines of the body are not shown/)
})

test('edit refuses a field that Umbraco would drop', async () => {
  const result = await umb(['set', 'document-type', teaser, 'properties[alias=heading].nam=Title', '--yes'])
  assert.match(result.err, /document-type has no properties\[heading\]\.nam/)
  assert.deepEqual(changes(), [])
  await umb(['set', 'document-type', teaser, 'properties[alias=heading].name=Title', '--yes'])
  assert.deepEqual(changes(), [`PUT document-type/${teaser}`])
})

test('edit says so when Umbraco leaves out what was added', async () => {
  const group = `containers:={"id":"${id(30)}","name":"Content","type":"Group","sortOrder":0}`
  const alone = await umb(['set', 'document-type', teaser, '--add', group, '--yes'])
  assert.equal(alone.code, 1)
  assert.match(alone.err, /did not keep what was added to containers/)
  assert.doesNotMatch(alone.out, /Saved/)
  const both = await umb(['set', 'document-type', teaser, '--add', group, '--add', `properties:={"id":"${id(31)}","alias":"text","name":"Text","dataType":{"id":"${id(21)}"},"container":{"id":"${id(30)}"}}`, '--yes'])
  assert.match(both.out, /Saved document-type "Teaser"/)
  assert.equal(type.properties[1].alias, 'text')
})

test('UMBRACO_ACCESS lowers the level of saved credentials and cannot raise it', async () => {
  const save = (access: string) => {
    mkdirSync(join(home, 'config/umb'), { recursive: true })
    writeFileSync(join(home, 'config/umb/credentials.json'), JSON.stringify({ [origin]: { clientId: 'x', clientSecret: 'y', access } }))
    writeFileSync(join(home, 'umb.json'), JSON.stringify({ default: 'local', sites: { broken: 'http://cms.example.com', local: origin } }))
  }
  const saved = { UMBRACO_BASE_URL: '', UMBRACO_CLIENT_ID: '', UMBRACO_CLIENT_SECRET: '' }
  save('delete')
  assert.equal((await umb(['set', page, 'title=New', '--yes'], { ...saved, UMBRACO_ACCESS: 'read' })).code, 5)
  save('read')
  assert.equal((await umb(['set', page, 'title=New', '--yes'], { ...saved, UMBRACO_ACCESS: 'admin' })).code, 5)
  assert.deepEqual(changes(), [])
  assert.equal((await umb(['get', page, '--raw'], saved)).code, 0)
})

test('a name that starts like a loopback address is not this machine', async () => {
  const result = await umb(['status'], { UMBRACO_BASE_URL: 'http://127.0.0.1.example.com' })
  assert.match(result.err, /Use https/)
})

test('an address of another site in umb.json is refused', async () => {
  writeFileSync(join(home, 'umb.json'), JSON.stringify({ default: 'local', sites: { local: origin, live: 'https://cms.example.com' } }))
  const result = await umb(['trash', `https://cms.example.com/umbraco/section/content/workspace/document/edit/${page}`, '--yes'])
  assert.match(result.err, /is the site "live".*Add --site live/)
  assert.deepEqual(changes(), [])
})

test('names cannot send commands to the terminal', async () => {
  const listed = await umb(['find', 'bad'])
  assert.match(listed.out, /Bad\[2Jname1m/)
  const data = await umb(['find', 'bad', '--json'])
  assert.doesNotMatch(data.out, /[\u001b\u009b]/)
  assert.equal(JSON.parse(data.out)[0].items[0].name, 'Bad\u001b[2Jname\u009b1m')
})

test('an answer that breaks off is a network error', async () => {
  const result = await umb(['api', 'GET', '/umbraco/management/api/v1/half'])
  assert.equal(result.code, 4)
  assert.match(result.err, /connection broke/)
})

test('an element goes in a library folder', async () => {
  const result = await umb(['create', teaser, '--kind', 'element', '--parent', folder, '--name', 'x', '--yes'])
  assert.equal(result.code, 0, result.err)
  assert.deepEqual(JSON.parse(requests.find((r) => r.method === 'POST' && r.path === 'element')!.body).parent, { id: folder })
})

test('a picked field that is not there is named', async () => {
  const result = await umb(['find', 'bad', '--json', '--pick', 'items.nam'])
  assert.match(result.err, /Nothing here has "items\.nam"\. There is: id, name, state/)
})

test('a path finds its page when the Delivery API is private', async () => {
  // Two sites on their own hosts. Both start at "/", and only the second has /news/.
  addresses = { [id(20)]: [[null, 'https://one.example/']], [page]: [[null, 'https://one.example/bl%C3%A5-b%C3%A6r/']], [id(22)]: [[null, 'https://one.example/bl%C3%A5/']], [id(21)]: [[null, 'https://two.example/']], [id(23)]: [[null, 'https://two.example/news/']] }
  const found = await umb(['get', '/Blå-bær', '--json'])
  assert.equal(found.code, 0, found.err)
  assert.equal(JSON.parse(found.out).id, page)
  const missing = await umb(['set', '/blåbær/', 'title=x', '--yes'])
  assert.equal(missing.code, 2)
  assert.match(missing.err, /Nothing is published at \/blåbær\//)
  assert.deepEqual(changes(), [])
})

test('a path that several pages have is refused, and a culture picks one', async () => {
  addresses = { [id(20)]: [['en-US', '/en/']], [page]: [['en-US', '/en/about/'], ['da-DK', '/da/om/']], [id(21)]: [['en-US', '/']], [id(23)]: [['en-US', '/en/about/']] }
  const both = await umb(['get', '/en/about'])
  assert.equal(both.code, 2)
  assert.match(both.err, new RegExp(`more than one page: ${page}, ${id(23)}`))
  addresses[id(23)] = [['da-DK', '/en/about/']]
  const one = await umb(['get', '/en/about', '--culture', 'en-US', '--json'])
  assert.equal(JSON.parse(one.out).id, page, one.err)
})

test('status only blames an API key that was sent', async () => {
  const none = await umb(['status'])
  assert.match(none.out, /private\. Only "umb delivery" needs it/, none.err)
  assert.match((await umb(['status'], { UMBRACO_API_KEY: 'old' })).out, /private, and it refused the API key\./)
})

test('a plan does not overwrite a value that somebody else changed after it was made', async () => {
  const plan = planOf((await umb(['set', page, 'title=Mine'])).out)
  draft.values = [value('title', 'Theirs')]
  const late = await umb(['set', page, 'title=Mine', '--plan', plan])
  assert.equal(late.code, 2)
  assert.match(late.err, /not the same as in that plan/)
  assert.equal(stored('title'), 'Theirs')
})

test('get and set take a type by its alias', async () => {
  const read = await umb(['get', 'document-type', 'teaser', '--pick', 'id,name'])
  assert.deepEqual(JSON.parse(read.out), { id: teaser, name: 'Teaser' })
  await umb(['set', 'document-type', 'teaser', 'name=Card', '--yes'])
  assert.deepEqual(changes(), [`PUT document-type/${teaser}`])
})

test('a flag for content is refused on a type, and the other way around', async () => {
  assert.match((await umb(['set', 'document-type', teaser, 'name=x', '--publish', '--yes'])).err, /does not take --publish/)
  assert.match((await umb(['set', page, '--add', 'title:=1', '--yes'])).err, /--add and --unset are for a resource/)
  assert.deepEqual(changes(), [])
})

test('api runs an operation, explains it with --help, and searches with other words', async () => {
  const run = await umb(['api', 'GetDocumentById', `id=${page}`])
  assert.equal(JSON.parse(run.out).id, page)
  requests = []
  assert.match((await umb(['api', 'GetDocumentById', '--help'])).out, /Parameters:\n {2}id: uuid \(path\)/)
  assert.match((await umb(['api', 'document', 'by', 'id'])).out, /GetDocumentById/)
  assert.ok(!requests.some((r) => r.path.includes(page)))
  assert.match((await umb(['api', 'GetDocumentById'])).err, /needs id=/)
  assert.match((await umb(['api', 'GetCulture', '--take', '5'])).err, /write take=5/)
})

test('the id of a plan is enough to go ahead', async () => {
  const plan = planOf((await umb(['set', page, 'title=Planned'])).out)
  assert.deepEqual(changes(), [])
  assert.equal((await umb(['set', page, 'title=Planned', '--plan', plan])).code, 0)
  assert.deepEqual(changes(), [`PUT document/${page}`])
})

test('the old names say what to run', async () => {
  assert.match((await umb(['edit', 'data-type', 'x'])).err, /umb set <resource>/)
  assert.match((await umb(['call', 'GetCulture'])).err, /umb api <operation id>/)
})

test('with --json an error is JSON on stdout, with what to run next', async () => {
  const result = await umb(['get', 'nowhere', '--json'])
  assert.equal(result.err, '')
  assert.deepEqual(JSON.parse(result.out), { error: { code: 'usage', exitCode: 2, message: '"nowhere" is not an id or a path. Use "umb find nowhere" to get the id.', next: ['umb find nowhere'] } })
})

test('open gives an agent the address, in the backoffice or for visitors', async () => {
  assert.equal((await umb(['open', page])).out, `${origin}/umbraco/section/content/workspace/document/edit/${page}\n`)
  addresses = { [page]: [['en-US', '/first/'], ['da-DK', 'https://example.dk/foerste/']] }
  assert.equal((await umb(['open', page, '--published'])).out, `${origin}/first/\n`)
  assert.equal((await umb(['open', page, '--published', '--culture', 'da-DK'])).out, 'https://example.dk/foerste/\n')
  addresses = { [page]: [[null, 'javascript:alert(1)']] }
  assert.match((await umb(['open', page, '--published'])).err, /no address for visitors/)
})

test('with --json a write gives its plan and its result as JSON', async () => {
  const plan = JSON.parse((await umb(['set', page, 'title=New', '--json'])).out)
  assert.equal(plan.applied, false)
  assert.equal(plan.address, origin)
  assert.deepEqual(plan.details, ['values[title].value', '  - "Old"', '  + "New"'])
  assert.deepEqual(changes(), [])
  const done = JSON.parse((await umb(['set', page, 'title=New', '--json', '--plan', plan.plan])).out)
  assert.equal(done.applied, true)
  assert.equal(done.id, page)
  assert.equal(stored('title'), 'New')
  const again = JSON.parse((await umb(['set', page, 'title=New', '--json', '--yes'])).out)
  assert.equal(again.applied, false)

  const trashed = JSON.parse((await umb(['trash', page, '--json', '--yes'])).out)
  assert.match(trashed.restore, /^umb api PutRecycleBinDocumentByIdRestore /)
  const called = JSON.parse((await umb(['api', 'PutDocumentByIdMoveToRecycleBin', `id=${page}`, '--json', '--yes'])).out)
  assert.deepEqual([called.applied, called.status], [true, 200])
})

test('what a site answers never becomes a command to run', async () => {
  const { error } = JSON.parse((await umb(['api', 'GET', '/umbraco/management/api/v1/trap', '--json'])).out)
  assert.match(error.details[0], /umb trash 1 --yes/)
  assert.equal(error.next, undefined)
})

test('what only a person may run is kept apart from what an agent can run next', async () => {
  writeFileSync(join(home, 'umb.json'), JSON.stringify({ sites: { here: origin } }))
  mkdirSync(join(home, 'config/umb'), { recursive: true })
  writeFileSync(join(home, 'config/umb/credentials.json'), JSON.stringify({ [origin]: { clientId: 'x', clientSecret: 'y', access: 'read' } }))
  const saved = { UMBRACO_BASE_URL: '', UMBRACO_CLIENT_ID: '', UMBRACO_CLIENT_SECRET: '' }
  const { error } = JSON.parse((await umb(['set', page, 'title=x', '--json', '--yes'], saved)).out)
  assert.equal(error.exitCode, 5)
  assert.equal(error.next, undefined)
  assert.deepEqual(error.askPerson, ['umb access write --site here'])
  // Credentials from the environment have no saved level to change.
  const env = await umb(['set', page, 'title=x', '--yes'], { UMBRACO_ACCESS: 'read' })
  assert.match(env.err, /set UMBRACO_ACCESS=write/)
  assert.doesNotMatch(env.err, /umb access/)
})

test('trash refuses a culture, because it takes all of them', async () => {
  const result = await umb(['trash', page, '--culture', 'da-DK', '--yes'])
  assert.equal(result.code, 2)
  assert.match(result.err, /umb unpublish <id> --culture/)
  assert.deepEqual(changes(), [])
})

const languages = () => {
  varying = ['title']
  draft.values = [{ ...value('title', 'Old'), culture: 'en-US' }, { ...value('title', 'Gammel'), culture: 'da-DK' }, value('summary', 'Shared')]
  draft.variants = ['en-US', 'da-DK'].map((culture) => ({ name: `Page ${culture}`, culture, segment: null, state: 'Published' }))
}

test('a culture finds its value in any case', async () => {
  languages()
  assert.equal((await umb(['set', page, 'title@en-us=New', '--yes'])).code, 0)
  assert.deepEqual(draft.values.map((v: any) => [v.alias, v.culture, v.value]), [['title', 'en-US', 'New'], ['title', 'da-DK', 'Gammel'], ['summary', null, 'Shared']])
})

test('get --culture shows that culture and what all share', async () => {
  languages()
  addresses = { [page]: [['en-US', '/first/'], ['da-DK', '/foerste/']] }
  const item = JSON.parse((await umb(['get', page, '--culture', 'da-dk'])).out)
  assert.deepEqual(item.name, { '@da-DK': 'Page da-DK' })
  assert.deepEqual(item.values, { 'title@da-DK': 'Gammel', summary: 'Shared' })
  assert.deepEqual(item.urls, ['/foerste/'])
  assert.match((await umb(['get', page, '--culture', 'fr-FR'])).err, /no fr-FR version/)
})

test('--help after a finished call explains the operation and runs nothing', async () => {
  const wanted = /^GetDocumentById {2}GET /
  assert.match((await umb(['api', 'GetDocumentById', `id=${page}`, '--help'])).out, wanted)
  assert.match((await umb(['api', 'GET', `/umbraco/management/api/v1/document/${page}`, '--help'])).out, wanted)
  assert.ok(!requests.some((r) => r.path === `document/${page}`))
})

test('several types in JSON are one list', async () => {
  const types = JSON.parse((await umb(['schema', 'teaser', 'teaser.heading', '--json'])).out)
  assert.deepEqual([types.length, types[0].alias, types[1].property], [2, 'teaser', 'heading'])
})

test('logout says what it did not remove', async () => {
  const result = await umb(['logout'])
  assert.match(result.out, /no saved credentials/)
  assert.match(result.err, /UMBRACO_ variables still sign in/)
})
