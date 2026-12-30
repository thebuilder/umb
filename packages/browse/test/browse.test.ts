import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { Client, CliError, loadCatalog } from '@thebuilder/umbraco-cli'
import { createTestApp } from 'tui'
import { createBrowser } from '../src/app.ts'
import { Site } from '../src/site.ts'

// A stand-in for a small site. Home has About (two languages), News (150 stories) and Contact.
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const [home, about, news, contact, photo] = [1, 2, 3, 4, 5].map(id) as [string, string, string, string, string]
const one = (name: string, state = 'Published') => [{ name, culture: null, segment: null, state }]
const documents: Record<string, { type?: string; parent?: string; variants: any[]; values: any[] }> = {
  [home]: {
    variants: one('Home', 'PublishedPendingChanges'),
    values: [
      { alias: 'link', editorAlias: 'Umbraco.ContentPicker', value: id(249) },
      { alias: 'hero', editorAlias: 'Umbraco.MediaPicker3', value: [{ key: 'x', mediaKey: photo, mediaTypeAlias: 'Image' }] },
      { alias: 'gone', editorAlias: 'Umbraco.ContentPicker', value: id(999) },
      { alias: 'text', editorAlias: 'Umbraco.RichText', value: { markup: `<p>Fish &amp; chips</p><ul><li>One</li></ul><p><a href="/{localLink:${contact}}" type="document">Write</a></p>`, blocks: { layout: {}, contentData: [] } } },
      {
        alias: 'blocks',
        editorAlias: 'Umbraco.BlockList',
        // The layout has the second block first.
        value: { layout: { 'Umbraco.BlockList': [{ contentKey: 'b' }, { contentKey: 'a' }] }, contentData: [{ key: 'a', contentTypeKey: id(20), values: [{ alias: 'heading', value: 'Alpha' }] }, { key: 'b', contentTypeKey: id(20), values: [{ alias: 'heading', value: 'Beta' }] }] },
      },
      { alias: 'evil', editorAlias: 'Umbraco.TextBox', value: 'a\u001b[2Jb' },
    ],
  },
  [about]: {
    type: id(31),
    parent: home,
    variants: [{ name: 'About', culture: 'en-US', segment: null, state: 'Published' }, { name: 'Om os', culture: 'da-DK', segment: null, state: 'Draft' }],
    values: [{ alias: 'title', culture: 'en-US', value: 'About us' }, { alias: 'title', culture: 'da-DK', value: 'Hvem vi er' }, { alias: 'see', culture: 'da-DK', editorAlias: 'Umbraco.ContentPicker', value: contact }],
  },
  [news]: { parent: home, variants: one('News'), values: [] },
  [contact]: { parent: home, variants: one('Contact'), values: [{ alias: 'title', value: 'Write to us' }] },
}
for (let n = 100; n < 250; n++) documents[id(n)] = { parent: news, variants: one(`Story ${n}`), values: [{ alias: 'title', value: `Title ${n}` }] }

let server: http.Server
let origin: string
let requests: string[] = []
let broken = ''
/** What signing in to another site waits for, and fails with. */
let gate: Promise<void> | undefined
let refuse = ''
/** What a list of children waits for. */
let hold: Promise<void> | undefined
/** What was sent in a PUT, by path. */
let sent: { path: string; body: any }[] = []
const types: Record<string, { editorAlias: string; values?: any[] }> = {
  text: { editorAlias: 'Umbraco.TextBox' },
  lines: { editorAlias: 'Umbraco.TextArea' },
  number: { editorAlias: 'Umbraco.Integer' },
  toggle: { editorAlias: 'Umbraco.TrueFalse' },
  date: { editorAlias: 'Umbraco.DateTime', values: [{ alias: 'format', value: 'YYYY-MM-DD HH:mm:ss' }] },
  day: { editorAlias: 'Umbraco.DateOnly' },
  hour: { editorAlias: 'Umbraco.TimeOnly' },
  moment: { editorAlias: 'Umbraco.DateTimeUnspecified' },
  level: { editorAlias: 'Umbraco.DropDown.Flexible', values: [{ alias: 'multiple', value: false }, { alias: 'items', value: ['Easy', 'Hard'] }] },
  topics: { editorAlias: 'Umbraco.CheckBoxList', values: [{ alias: 'items', value: ['Bike', 'City', 'Sea'] }] },
  blocks: { editorAlias: 'Umbraco.BlockList' },
}
const property = (alias: string, dataType: string, variesByCulture = false) => ({ alias, name: `The ${alias}`, variesByCulture, dataType: { id: dataType } })
const form = id(6)

const treeItem = (key: string) => ({ id: key, variants: documents[key]!.variants, hasChildren: Object.values(documents).some((d) => d.parent === key) })

function answer(url: URL, method = 'GET', body?: any): [number, unknown?] {
  const path = url.pathname.replace('/umbraco/management/api/v1/', '')
  const ids = url.searchParams.getAll('id')
  if (path === 'security/back-office/token') return [200, { access_token: 't', expires_in: 300 }]
  if (path === 'server/information') return [200, { version: '18.4.0' }]
  if (path === broken) return [403, { title: 'Forbidden' }]
  if (path === 'tree/document/root' || path === 'tree/document/children') {
    const all = Object.keys(documents).filter((k) => k !== form && documents[k]!.parent === (url.searchParams.get('parentId') ?? undefined))
    const skip = Number(url.searchParams.get('skip'))
    return [200, { total: all.length, items: all.slice(skip, skip + Number(url.searchParams.get('take'))).map(treeItem) }]
  }
  if (path === 'tree/document/siblings') {
    const target = url.searchParams.get('target')!
    const all = Object.keys(documents).filter((k) => k !== form && documents[k]!.parent === documents[target]!.parent)
    return [200, { totalBefore: all.indexOf(target), totalAfter: all.length - all.indexOf(target) - 1, items: [treeItem(target)] }]
  }
  if (path === 'tree/document/ancestors') {
    const line: string[] = []
    for (let k: string | undefined = url.searchParams.get('descendantId')!; k; k = documents[k]!.parent) line.unshift(k)
    return [200, line.map(treeItem)]
  }
  if (path === 'tree/media/root') return [200, { total: 1, items: [{ id: photo, variants: one('Harbour photo'), hasChildren: false }] }]
  if (path === 'tree/media/ancestors') return [200, []]
  if (path === `media/${photo}`) return [200, { id: photo, mediaType: { id: id(21) }, variants: one('Harbour photo'), values: [{ alias: 'umbracoFile', value: { src: '/media/x/harbour.jpg' } }] }]
  if (path.endsWith('/urls')) return [200, [{ id: ids[0], urlInfos: [{ culture: null, url: `/url-of-${ids[0]!.slice(-1)}/` }] }]]
  if (path === 'item/document') return [200, ids.filter((k) => documents[k]).map((k) => ({ id: k, variants: documents[k]!.variants }))]
  if (path === 'item/media') return [200, [{ id: photo, variants: one('Harbour photo') }]]
  if (path === 'item/document/ancestors') {
    const above = (k: string): string[] => (documents[k]?.parent ? [...above(documents[k].parent), documents[k].parent] : [])
    return [200, ids.map((k) => ({ id: k, ancestors: above(k).map((a) => ({ id: a, variants: documents[a]!.variants })) }))]
  }
  if (path === 'item/media/ancestors') return [200, ids.map((k) => ({ id: k, ancestors: [] }))]
  if (url.pathname === '/umbraco/delivery/api/v2/content/item/about-us') return [200, { id: about }]
  if (path === `document-type/${id(20)}`) return [200, { id: id(20), alias: 'page', compositions: [], properties: [] }]
  if (path === `document-type/${id(30)}`) return [200, { id: id(30), alias: 'form', variesByCulture: false, compositions: [], properties: Object.keys(types).map((t) => property(t, t)) }]
  if (path === `document-type/${id(31)}`) return [200, { id: id(31), alias: 'about', variesByCulture: true, compositions: [], properties: [property('title', 'text', true)] }]
  if (path === `media-type/${id(21)}`) return [200, { id: id(21), alias: 'Image', compositions: [], properties: [] }]
  if (path.startsWith('data-type/') && types[path.slice(10)]) return [200, types[path.slice(10)]]
  if (path === 'data-type/schemas/batch') return [200, { items: [] }]
  const [, target = '', action] = path.split('/')
  if (method === 'PUT' && path.startsWith('document/') && documents[target]) {
    if (action === 'validate') return [200]
    sent.push({ path: path.replace(target, 'x'), body })
    if (!action) documents[target].values = body.values.map((v: any) => ({ editorAlias: 'x', ...v }))
    const state = action === 'publish' ? 'Published' : 'PublishedPendingChanges'
    const cultures = body.publishSchedules?.map((s: any) => s.culture)
    documents[target].variants = documents[target].variants.map((v: any) => (!cultures || cultures.includes(v.culture) ? { ...v, state } : v))
    return [200]
  }
  if (action === 'published' && documents[target]) return [200, { variants: documents[target].variants, values: [{ alias: 'title', culture: 'en-US', segment: null, value: 'Before' }] }]
  if (path === 'item/document-type') return [200, [{ id: id(20), name: 'Teaser' }]]
  if (path === 'item/media-type') return [200, [{ id: id(21), name: 'Image' }]]
  if (path === 'item/document/search') return [200, { total: url.searchParams.get('query') === 'many' ? 84 : 1, items: [{ id: id(249), variants: one('Story 249') }] }]
  if (path === 'item/media/search') return [200, { total: 1, items: [{ id: photo, variants: one('Harbour photo') }] }]
  if (path === 'item/element/search') return [200, { total: 0, items: [] }]
  const document = documents[path.replace('document/', '')]
  if (document) return [200, { id: path.replace('document/', ''), documentType: { id: document.type ?? id(20) }, isTrashed: false, variants: document.variants, values: document.values.map((v) => ({ culture: null, segment: null, ...v })) }]
  return [404, { title: 'Not found' }]
}

before(async () => {
  process.env.XDG_CACHE_HOME = mkdtempSync(join(tmpdir(), 'umb-browse-'))
  server = http.createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const url = new URL(request.url!, 'http://site')
    requests.push(`${request.method} ${url.pathname}${url.search}`)
    if (url.pathname.endsWith('/tree/document/children')) await hold
    const [status, data] = answer(url, request.method, /json/.test(request.headers['content-type'] ?? '') && body ? JSON.parse(body) : undefined)
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
})
after(() => server.close())
beforeEach(() => {
  requests = []
  broken = refuse = ''
  gate = hold = undefined
  sent = []
  documents[about]!.values[0].value = 'About us'
  documents[about]!.variants[0].state = 'Published'
  documents[form] = {
    type: id(30),
    variants: one('A form'),
    values: [
      { alias: 'text', value: 'Old' }, { alias: 'lines', value: 'One\r\nTwo' }, { alias: 'number', value: 4 }, { alias: 'toggle', value: true }, { alias: 'date', value: '2027-06-23 20:00:00' },
      { alias: 'level', value: ['Easy'] }, { alias: 'topics', value: ['City'] }, { alias: 'blocks', value: { layout: {}, contentData: [] } },
    ],
  }
})

async function open(size: { columns?: number; rows?: number } = {}, access: 'read' | 'write' = 'read') {
  const client = new Client({ name: 'test', origin, access, credentials: { clientId: 'x', clientSecret: 'y' } }, { quiet: true })
  const opened: string[] = []
  const sites = ['test', 'live'].map((name) => ({ name, address: `https://${name}.example.com`, isDefault: name === 'test', signedIn: name === 'test' }))
  const connect = async (name: string) => {
    await gate
    if (refuse) throw new CliError(refuse)
    return () => void opened.push(`enter ${name}`)
  }
  const browser = createBrowser(new Site(client, await loadCatalog(client)), { title: 'test', open: async (url) => opened.push(url) > 0, copy: () => false, exit: () => opened.push('exit'), redraw: () => app.frame.redraw(), sites: () => sites, connect })
  const app = createTestApp({ ...browser, columns: 100, rows: 40, ...size })
  const settle = async () => {
    // What comes on screen can ask for more.
    for (let i = 0; i < 4; i++) {
      await browser.idle()
      app.settle()
    }
  }
  const screen = () => app.screen().join('\n')
  await settle()
  return {
    screen,
    opened,
    /** Presses keys one at a time and waits for what each one reads. */
    press: async (...keys: string[]) => {
      for (const key of keys) {
        app.press(key)
        await settle()
      }
      return screen()
    },
    /** Types and presses without waiting for the site. */
    quickly: async (text: string, key: string) => {
      app.type(text)
      app.press(key)
      await settle()
      return screen()
    },
    /** Presses keys while the site is still answering. */
    meanwhile: (...keys: string[]) => {
      for (const key of keys) app.press(key)
    },
    burst: async (...keys: string[]) => {
      for (const key of keys) app.press(key)
      await settle()
    },
    hold: async (key: string, times: number) => {
      for (let i = 0; i < times; i++) app.press(key)
      await settle()
    },
    type: async (text: string) => {
      app.type(text)
      await settle()
      return screen()
    },
    paste: async (text: string) => {
      app.input(`\u001b[200~${text}\u001b[201~`)
      await settle()
      return screen()
    },
    copied: () => app.copied(),
    /** The text of the row that is marked, in either pane. */
    marked: () => {
      const { columns, rows } = { columns: 100, rows: 40, ...size }
      return Array.from({ length: rows }, (_, y) => Array.from({ length: columns }, (_, x) => app.cell(x, y)).filter((c) => c.inverse).map((c) => c.text).join('').trim()).filter(Boolean).join('|')
    },
  }
}

test('opens the first root and shows its page', async () => {
  const screen = (await open()).screen()
  assert.match(screen, /▾ Home +◐/)
  assert.match(screen, /▸ News +●/)
  assert.match(screen, /◐ Published, with unpublished changes/)
  assert.match(screen, /Teaser {2}\/url-of-1\//)
})

test('shows what pickers point at by name, and says when it is gone', async () => {
  const screen = (await open()).screen()
  assert.match(screen, /link +→ Story 249/)
  assert.match(screen, /hero +▣ Harbour photo/)
  assert.match(screen, new RegExp(`gone +→ ${id(999)} \\(not found\\)`))
})

test('shows rich text as text with its links, and blocks in layout order', async () => {
  const screen = (await open()).screen()
  assert.match(screen, /text +Fish & chips/)
  assert.match(screen, /• One/)
  assert.match(screen, /→ Contact/)
  assert.ok(screen.indexOf('heading  Beta') > 0)
  assert.ok(screen.indexOf('heading  Beta') < screen.indexOf('heading  Alpha'))
})

test('content cannot send control codes to the terminal', async () => {
  assert.match((await open()).screen(), /evil +a\[2Jb/)
})

test('follows a link, opens the tree down to it past the first hundred, and goes back', async () => {
  const app = await open()
  // The page has five lines before its first value, which is the link.
  await app.press('right', 'down', 'down', 'down', 'down', 'down')
  assert.match(app.marked(), /link +→ Story 249/)
  assert.match(await app.press('enter'), /title +Title 249/)
  await app.press('left')
  assert.match(app.marked(), /Story 249/)
  await app.press('left')
  assert.match(app.marked(), /▾ News/)
  assert.match(await app.press('backspace'), /Fish & chips/)
})

/** Which parts of the stories were read. */
const parts = () => requests.filter((r) => r.includes('/tree/document/children') && r.includes(news)).map((r) => Number(/skip=(\d+)/.exec(r)![1]))

test('a long list has its full length at once, and reads the part that comes on screen', async () => {
  const app = await open()
  await app.press('down', 'down', 'right')
  assert.deepEqual(parts(), [0])
  // 150 stories, then Contact.
  await app.press('end')
  assert.match(app.marked(), /Contact/)
  assert.match(app.screen(), /Story 249/)
  assert.deepEqual(parts(), [0, 100])
  await app.press('up')
  assert.match(app.screen(), /title +Title 249/)
  await app.press('home', 'pagedown', 'pagedown')
  assert.match(app.screen(), /title +Title 169/)
  assert.deepEqual(parts(), [0, 100, 50])
})

test('holding an arrow through a long list reads the part where it stops, and not those it passes', async () => {
  const app = await open()
  await app.press('down', 'down', 'right', 'right')
  await app.press('left')
  await app.hold('pagedown', 4)
  assert.match(app.screen(), /title +Title 243/)
  assert.deepEqual(parts(), [0, 100])
})

test('a link deep into a long list reads only the part it is in', async () => {
  const app = await open()
  await app.press('right', 'down', 'down', 'down', 'down', 'down', 'enter')
  assert.match(app.screen(), /Story 214[^]*Story 249/)
  assert.deepEqual(parts(), [0, 100])
})

test('an open item keeps its place on screen when the list above it is read', async () => {
  const app = await open()
  let release = () => {}
  await app.press('down', 'down')
  hold = new Promise((resolve) => (release = resolve))
  app.meanwhile('right', 'down', 'down')
  assert.match(app.marked(), /Contact/)
  release()
  await app.press('c')
  assert.match(app.marked(), /Contact/)
})

test('a part that cannot be read says so once, and enter tries again', async () => {
  const app = await open()
  await app.press('down', 'down', 'right')
  broken = 'tree/document/children'
  await app.press('end', 'up')
  assert.match(app.marked(), /Not read\. Enter tries again\./)
  assert.deepEqual(parts(), [0, 100])
  broken = ''
  await app.press('enter')
  assert.match(app.marked(), /Story 249/)
  assert.match(app.screen(), /title +Title 249/)
})

test('searches content and media, and goes to a result in another tree', async () => {
  const app = await open()
  await app.press('s')
  const found = await app.type('q harbour')
  assert.match(found, /› q harbour/)
  assert.match(found, /Content[^]*Story 249[^]*Media[^]*Harbour photo/)
  assert.ok(requests.some((r) => r.includes('/item/document/search?query=q+harbour')))
  const screen = await app.press('down', 'enter')
  assert.match(screen, /umbracoFile +\/media\/x\/harbour\.jpg/)
  assert.match(screen, /╭ Media/)
})

test('a result says where it is and whether it is published', async () => {
  const app = await open()
  await app.press('s')
  await app.type('story')
  assert.match(app.marked(), /^Story 249 {2}Home \/ News +●$/)
})

test('slash and ctrl+k open search too', async () => {
  for (const key of ['/', 'ctrl+k']) assert.match(await (await open()).press(key), /A name, an address or an id/)
})

test('a pasted address, backoffice link or id goes straight to the page', async () => {
  for (const text of [`https://live.example.com/about-us/?x=1`, `https://live.example.com/umbraco/section/content/workspace/document/edit/${about}/invariant`, about]) {
    const inSearch = await open()
    await inSearch.press('s')
    assert.match(await inSearch.paste(text), /title +About us/, text)
    assert.match(await (await open()).paste(text), /title +About us/, `${text}, without opening search`)
  }
})

test('an address with nothing published says so, and pasted words only search', async () => {
  const app = await open()
  await app.press('s')
  assert.match(await app.paste('/nowhere/'), /Nothing there\. An address only finds what is published/)
  const other = await open()
  await other.press('s')
  assert.match(await other.paste('harbour'), /Search[^]*Harbour photo/)
})

test('search starts with the pages opened last, not those passed in the tree', async () => {
  const app = await open()
  // Opens About, passes News, and opens Contact.
  await app.press('down', 'enter', 'left', 'down', 'down', 'enter')
  const recent = await app.press('s')
  assert.match(recent, /Recent/)
  assert.match(app.marked(), /^About {2}Home/)
  assert.doesNotMatch(recent.split('Recent')[1]!, /Contact {2}Home|News {2}Home/)
  assert.match(await app.press('enter'), /title +About us/)
})

test('enter before the results are there goes to the first one', async () => {
  const app = await open()
  await app.press('s')
  assert.match(await app.quickly('story', 'enter'), /title +Title 249/)
})

test('copies the id of the page', async () => {
  const app = await open()
  assert.match(await app.press('down', 'c'), new RegExp(`Copied ${about}`))
  assert.deepEqual(app.copied(), [about])
})

test('switches language in the tree and on the page', async () => {
  const app = await open()
  assert.match(await app.press('down'), /title +About us/)
  const danish = await app.press('l')
  assert.match(danish, /Om os +○/)
  assert.match(danish, /title +Hvem vi er/)
  assert.doesNotMatch(danish, /About us/)
})

test('names in a picker are read again for another language', async () => {
  const app = await open()
  await app.press('down')
  assert.match(await app.press('l'), /see +→ Contact/)
})

test('a search does not call off the page that is on its way', async () => {
  const app = await open()
  await app.burst('down', 's', 'escape')
  assert.match(app.screen(), /title +About us/)
})

test('a search says when it does not show everything', async () => {
  const app = await open()
  await app.press('s')
  assert.match(await app.type('many'), /Content, the first 1 of 84[^]*Media\s/)
})

test('holding an arrow does not read every page it passes', async () => {
  const app = await open()
  requests = []
  await app.hold('down', 3)
  assert.match(app.screen(), /Write to us/)
  assert.deepEqual(requests.filter((r) => r.includes('/v1/document/')).map((r) => r.split('/v1/')[1]).toSorted(), [`document/${contact}`, `document/urls?id=${contact}`])
})

test('opens the backoffice at the page, and quits', async () => {
  const app = await open()
  await app.press('o', 'q')
  assert.deepEqual(app.opened, [`${origin}/umbraco/section/content/workspace/document/edit/${home}`, 'exit'])
})

test('a page the API user may not read says so, and the tree still works', async () => {
  broken = `document/${about}`
  const app = await open()
  assert.match(await app.press('down'), /returned 403/)
  assert.match(await app.press('down', 'down'), /Write to us/)
})

test('a small terminal shows one pane at a time', async () => {
  const app = await open({ columns: 50, rows: 20 })
  assert.match(app.screen(), /▾ Home/)
  assert.doesNotMatch(app.screen(), /Fish/)
  assert.match(await app.press('enter'), /Fish & chips/)
  assert.doesNotMatch(app.screen(), /▾ Home/)
})

test('sends nothing but reads until a change is accepted', async () => {
  const app = await open({}, 'write')
  await app.press('down', 'enter', 'r', 'm', 'm', 'l', 'o', '?', 'x', 'left', 'e', 'e', 'escape', 'escape', 'p', 'escape')
  assert.deepEqual(requests.filter((r) => !r.startsWith('GET ') && !r.endsWith('/security/back-office/token') && !r.endsWith('/validate')), [])
})

/** Opens the form and goes to one of its values. */
async function onValue(alias: string, access: 'read' | 'write' = 'write') {
  const app = await open({}, access)
  await app.paste(form)
  await app.press('home')
  for (let i = 0; i < 40 && !app.marked().startsWith(alias); i++) await app.press('down')
  assert.ok(app.marked().startsWith(alias), `${alias} is on the page`)
  return app
}
const clear = Array.from({ length: 25 }, () => 'backspace')
const saved = (alias: string) => sent.find((s) => s.path === 'document/x')?.body.values.find((v: any) => v.alias === alias)?.value

test('edits a text, shows the old and the new, and saves a draft', async () => {
  const app = await onValue('text')
  assert.match(await app.press('e'), /The text[^]*Old/)
  const plan = await app.quickly(' and new', 'enter')
  assert.match(plan, /- "Old"[^]*\+ "Old and new"/)
  assert.deepEqual(sent, [], 'nothing is sent before it is accepted')
  const after = await app.press('enter')
  assert.equal(saved('text'), 'Old and new')
  assert.equal(saved('number'), 4, 'the rest goes along unchanged')
  assert.match(after, /text +Old and new/)
  assert.match(after, /◐ Published, with unpublished changes/)
  assert.match(after, /Saved as a draft/)
  assert.equal(sent.length, 1, 'it is not published')
})

test('a number, a date, a choice and several choices are stored the way Umbraco has them', async () => {
  const cases: [string, string, unknown][] = [['number', '12', 12], ['date', '2027-07-01 8:30', '2027-07-01 08:30:00'], ['number', '', null], ['day', '2027-7-1', { date: '2027-07-01', timeZone: null }], ['hour', '8:30', { date: '08:30:00', timeZone: null }], ['moment', '2027-07-01 08:30', { date: '2027-07-01T08:30:00', timeZone: null }]]
  for (const [alias, typed, value] of cases) {
    sent = []
    const app = await onValue(alias)
    await app.press('e', ...clear)
    await app.quickly(typed, 'enter')
    await app.press('enter')
    assert.deepEqual(saved(alias), value, alias)
  }
  const picks: [string, string[], unknown][] = [['toggle', ['down'], false], ['level', ['down'], ['Hard']], ['level', ['up'], []], ['topics', ['space', 'down', 'space'], ['Sea']]]
  for (const [alias, keys, value] of picks) {
    sent = []
    documents[form]!.values.find((v) => v.alias === alias).value = { toggle: true, level: ['Easy'], topics: ['City'] }[alias]
    const app = await onValue(alias)
    await app.press('e', ...keys, 'enter', 'enter')
    assert.deepEqual(saved(alias), value, alias)
  }
})

test('text that does not fit is refused where it was typed', async () => {
  for (const [alias, typed, wrong] of [['number', '4x', /not a whole number/], ['date', '2027-06-31', /such as 2027-06-23/]] as const) {
    const app = await onValue(alias)
    await app.press('e', ...clear)
    assert.match(await app.quickly(typed, 'enter'), wrong)
  }
  assert.deepEqual(sent, [])
})

test('opening and leaving a value with Windows line ends changes nothing', async () => {
  const app = await onValue('lines')
  assert.match(await app.press('e'), /One[^]*Two/)
  assert.doesNotMatch(await app.press('enter'), /The lines/)
  assert.deepEqual(sent, [])
})

test('keys are text while typing', async () => {
  const app = await onValue('text')
  await app.press('e')
  assert.match(await app.type(' qps'), /Old qps/)
  assert.deepEqual(app.opened, [])
  assert.doesNotMatch(await app.press('escape'), /Old qps/)
})

test('a value that changed in Umbraco since is shown again before it is overwritten', async () => {
  const app = await onValue('text')
  await app.press('e')
  await app.quickly('er', 'enter')
  documents[form]!.values.find((v) => v.alias === 'text').value = 'Theirs'
  const again = await app.press('enter')
  assert.deepEqual(sent, [])
  assert.match(again, /changed in Umbraco in the meantime[^]*/)
  assert.match(again, /- "Theirs"[^]*\+ "Older"/)
  await app.press('enter')
  assert.equal(saved('text'), 'Older')
})

test('a value that was never filled in is on the page and can be edited', async () => {
  documents[form]!.values.shift()
  const app = await onValue('text')
  assert.match(app.marked(), /^text +empty$/)
  await app.press('e')
  assert.match(await app.quickly('First', 'enter'), /\│ \+ "First" +\│/)
  await app.press('enter')
  assert.equal(saved('text'), 'First')
})

test('the values keep the order of the type, and the mark stays on the one that was changed', async () => {
  documents[form]!.values.reverse()
  const app = await onValue('level')
  const order = (screen: string) => Object.keys(types).toSorted((a, b) => screen.search(new RegExp(` ${a} `)) - screen.search(new RegExp(` ${b} `)))
  assert.deepEqual(order(app.screen()), Object.keys(types))
  await app.press('e', 'down', 'enter', 'enter')
  assert.match(app.marked(), /^level +Hard$/)
  // From the second line of a text that ends up with one.
  const lines = await onValue('lines')
  await lines.press('down', 'e', ...clear)
  await lines.quickly('Short', 'enter')
  await lines.press('enter')
  assert.match(lines.marked(), /^lines +Short$/)
})

test('blocks and text with hidden characters are left to the backoffice', async () => {
  assert.match(await (await onValue('blocks')).press('e'), /blocks needs the backoffice/)
  documents[form]!.values[0].value = 'a\u001b[2Jb'
  assert.match(await (await onValue('text')).press('e'), /text needs the backoffice/)
})

test('a site with read access cannot be changed', async () => {
  const app = await onValue('text', 'read')
  assert.match(await app.press('e'), /read-only[^]*umb access write/)
  assert.match(await app.press('p'), /read-only/)
  assert.deepEqual(sent, [])
})

test('publishes the language on screen, after showing what goes live', async () => {
  documents[about]!.variants[0].state = 'PublishedPendingChanges'
  const app = await open({}, 'write')
  assert.match(await app.press('down', 'p'), /Publish About, en-US[^]*- "Before"[^]*\+ "About us"/)
  assert.deepEqual(sent, [])
  assert.match(await app.press('enter'), /● Published/)
  assert.deepEqual(sent, [{ path: 'document/x/publish', body: { publishSchedules: [{ culture: 'en-US', schedule: null }] } }])
  assert.match(await app.press('p'), /nothing new to publish/)
})

test('enter opens a file and a page address in the browser, and nothing but the web', async () => {
  const app = await open()
  await app.press('right', 'down', 'down', 'enter')
  await app.press('m', 'enter', 'home')
  for (let i = 0; i < 20 && !app.marked().startsWith('umbracoFile'); i++) await app.press('down')
  await app.press('enter')
  assert.deepEqual(app.opened, [`${origin}/url-of-1/`, `${origin}/media/x/harbour.jpg`])
  documents[home]!.values.unshift({ alias: 'bad', editorAlias: 'Umbraco.MultiUrlPicker', value: [{ name: 'Click', url: 'file:///etc/passwd' }] })
  const other = await open()
  await other.press('right', 'down', 'down', 'down', 'down', 'down')
  assert.match(await other.press('enter'), /Only web addresses open from here/)
  assert.deepEqual(other.opened, [])
  documents[home]!.values.shift()
})

test('u lists the sites and enter goes to another one', async () => {
  const app = await open()
  await app.press('u')
  assert.match(app.screen(), /live {2}https:\/\/live\.example\.com {2}not signed in/)
  await app.press('enter')
  assert.deepEqual(app.opened, [], 'the site it is on already')
  await app.press('u', 'down', 'enter')
  assert.deepEqual(app.opened, ['enter live'])
})

test('a site that refuses keeps the old one on screen and says why', async () => {
  const app = await open()
  refuse = 'No credentials for live.'
  await app.press('u', 'down', 'enter')
  assert.match(app.screen(), /No credentials for live\./)
  await app.press('escape')
  assert.doesNotMatch(app.screen(), /No credentials/)
  assert.match(app.screen(), /News/)
  assert.deepEqual(app.opened, [])
})

test('escape while it connects means staying', async () => {
  const app = await open()
  let answer = () => {}
  gate = new Promise((resolve) => (answer = resolve))
  app.meanwhile('u', 'down', 'enter', 'escape')
  answer()
  await app.press('home')
  assert.deepEqual(app.opened, [])
})
