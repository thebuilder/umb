import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { fakeSite } from './site.ts'

// A page in two languages with three versions. Like Umbraco, a rollback of one language takes the shared values along.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [page, plain, editor] = [id(1), id(2), id(3)]
const [draft, live, oldest] = [id(11), id(12), id(13)]
const value = (alias: string, value: unknown, culture: string | null = null) => ({ alias, culture, segment: null, value })
const body = (title: string, date: string, name = 'Page') => ({
  documentType: { id: 'page' },
  values: [value('title', title, 'da-DK'), value('title', 'English', 'en-US'), value('date', date)],
  variants: [{ name, culture: 'da-DK', segment: null, state: 'PublishedPendingChanges' }, { name: 'English page', culture: 'en-US', segment: null, state: 'Published' }],
})
let contents: Record<string, any>
let item: any
/** What the plain page has below its live version. */
let older: any[]
/** What Umbraco leaves out when it rolls back. */
let forgets: string | undefined

const version = (id: string, minute: number, marks = {}) => ({ id, user: { id: editor }, versionDate: `2026-12-29T10:0${minute}:00+00:00`, isCurrentPublishedVersion: false, isCurrentDraftVersion: false, ...marks })

const site = fakeSite(({ method, path, query }) => {
  if (path === 'server/information') return [200, { version: '18.4.0' }]
  if (path === `document/${page}`) return [200, item]
  if (path === `document/${plain}`) return [200, { ...item, id: plain, values: [value('title', 'x')], variants: [{ name: 'Plain', culture: null, segment: null, state: 'Published' }] }]
  if (path === 'document-version' && query.get('documentId') === plain) return [200, { total: 2 + older.length, items: [version(draft, 3, { isCurrentDraftVersion: true }), version(live, 3, { isCurrentPublishedVersion: true }), ...older].slice(0, Number(query.get('take'))) }]
  if (path === 'document-version') {
    if (!query.get('culture')) return [200, { total: 0, items: [] }]
    return [200, { total: 3, items: [version(draft, 3, { isCurrentDraftVersion: true }), version(live, 2, { isCurrentPublishedVersion: true }), version(oldest, 1)].slice(0, Number(query.get('take'))) }]
  }
  if (path === `element/${id(8)}`) return [200, { id: id(8), isTrashed: true, documentType: { id: 'page' }, values: [], variants: [{ name: 'Summer', culture: null, state: 'Draft' }] }]
  if (path === 'item/user') return [200, [{ id: editor, name: 'Ida' }]]
  if (path === `media/${id(9)}`) return [200, { id: id(9), values: [], variants: [{ name: 'Photo' }] }]
  const [, versionId, action] = path.split('/')
  if (method === 'POST' && action === 'rollback') {
    const from = contents[versionId!]
    const here = (v: any) => (v.culture === null || v.culture === query.get('culture')) && v.alias !== forgets
    item = { ...item, values: [...item.values.filter((v: any) => !here(v)), ...from.values.filter(here)] }
    return [200]
  }
  if (path.startsWith('document-version/') && contents[versionId!]) return [200, contents[versionId!]]
  if (method === 'PUT' && path.endsWith('/publish')) return [200]
  return undefined
})

beforeEach(() => {
  forgets = undefined
  older = []
  contents = { [draft]: body('Tredje', '2026'), [live]: body('Anden', '2026'), [oldest]: body('Første', '2025') }
  item = { id: page, isTrashed: false, ...structuredClone(contents[draft]) }
})

test('history says who made each version, which one is live, and what it changed', async () => {
  const { out } = await site.umb('history', page, '--culture', 'da-DK')
  assert.deepEqual(out.trim().split('\n').map((l) => l.replace(/ {2,}/g, '|')), [
    `1|2026-12-29 10:03|Ida|draft|changed title@da-DK|${draft}`,
    `2|2026-12-29 10:02|Ida|live|changed title@da-DK, date|${live}`,
    `3|2026-12-29 10:01|Ida|the oldest one|${oldest}`,
  ])
})

test('the last version shown is compared with the one after it', async () => {
  const { out, err } = await site.umb('history', page, '--culture', 'da-DK', '--take', '2')
  assert.match(out, /^2 .*changed title@da-DK, date/m)
  assert.match(err, /1 more, see them with --take 3/)
})

test('on a published page the last version shown is compared too', async () => {
  older = [version(oldest, 1)]
  const { out, err } = await site.umb('history', plain, '--take', '1')
  assert.match(out, /^1 .*changed date/m)
  assert.match(err, /1 more, see them with --take 2/)
  assert.match((await site.umb('history', plain, '1')).out, /What it changed:/)
})

test('one version shows what it changed', async () => {
  const { out } = await site.umb('history', page, '2', '--culture', 'da-DK')
  assert.match(out, /- "Første"\n {2}\+ "Anden"/)
  assert.doesNotMatch(out, /Tredje/)
})

test('a page in several languages needs one, because Umbraco answers nothing without it', async () => {
  assert.match((await site.umb('history', page)).err, /Add --culture da-DK or --culture en-US/)
})

test('a published page has no draft of its own in the list', async () => {
  const { out } = await site.umb('history', plain, '--json', '--pick', 'version,id')
  assert.deepEqual(JSON.parse(out), [{ version: 1, id: live }])
})

test('a rollback shows the difference with the draft first, with the values that all languages share', async () => {
  const { out } = await site.umb('rollback', page, '3', '--culture', 'da-DK')
  assert.match(out, /- "Tredje"\n {2}\+ "Første"/)
  assert.match(out, /All languages share date, so this changes there too/)
  assert.deepEqual(site.writes(), [])
  const done = await site.umb('rollback', page, '3', '--culture', 'da-DK', '--publish', '--yes')
  assert.equal(done.code, 0, done.err)
  assert.deepEqual(site.writes().map((r) => [r.method, r.path, r.query.get('culture') ?? r.body.publishSchedules[0].culture]), [
    ['POST', `document-version/${oldest}/rollback`, 'da-DK'],
    ['PUT', `document/${page}/publish`, 'da-DK'],
  ])
})

test('the plan of a rollback stops when somebody changes the page', async () => {
  const plan = /--plan (\w+)/.exec((await site.umb('rollback', page, '3', '--culture', 'da-DK')).out)![1]!
  item.values[0].value = 'Fjerde'
  const result = await site.umb('rollback', page, '3', '--culture', 'da-DK', '--plan', plan)
  assert.match(result.err, /The plan is now/)
  assert.deepEqual(site.writes(), [])
})

test('nothing is published when Umbraco did not roll everything back', async () => {
  forgets = 'date'
  const result = await site.umb('rollback', page, '3', '--culture', 'da-DK', '--publish', '--yes')
  assert.equal(result.code, 1)
  assert.match(result.err, /date is not as in that version/)
  assert.equal(site.writes().some((r) => r.path.endsWith('/publish')), false)
})

test('a version that is not there, and media, say so', async () => {
  assert.match((await site.umb('rollback', page, '7', '--culture', 'da-DK')).err, /has no version "7"\. It has 1 to 3/)
  assert.match((await site.umb('history', id(9))).err, /keeps no versions of media/)
})

test('a rollback says which library items visitors will not see', async () => {
  const layout = [id(8), id(7)].map((contentKey) => ({ contentKey, isExternalContent: true }))
  contents[oldest].values.push(value('blocks', { layout: { 'Umbraco.BlockList': layout }, contentData: [] }))
  const { out } = await site.umb('rollback', page, '3', '--culture', 'da-DK')
  assert.match(out, /"Summer" from the library, which is in the recycle bin/)
  assert.match(out, new RegExp(`library item ${id(7)}, which is gone`))
})

test('a rollback with --publish publishes a draft that is as that version already', async () => {
  const done = await site.umb('rollback', page, '1', '--culture', 'da-DK', '--publish', '--yes')
  assert.equal(done.code, 0, done.err)
  assert.deepEqual(site.writes().map((r) => [r.path, r.body.publishSchedules.map((s: any) => s.culture)]), [[`document/${page}/publish`, ['da-DK']]])
})
