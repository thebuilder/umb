// Runs the built CLI against a real site and changes it, so point it at one you can throw away.
// UMBRACO_BASE_URL, UMBRACO_CLIENT_ID, UMBRACO_CLIENT_SECRET: an administrator API user.
// The site needs a document type "article" with title, body and image, allowed below E2E_PARENT.
// The rest is as in the sample of umbraco-delivery-api-inspector, such as a "guidePage" that can be below the home page and itself.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'

const cli = join(import.meta.dirname, '../../dist/cli.js')
const parent = process.env.E2E_PARENT ?? '/articles/'
const cache = mkdtempSync(join(tmpdir(), 'umb-e2e-'))
const env = { ...process.env, XDG_CACHE_HOME: cache }
const umb = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const refused = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' })
const data = (...args: string[]) => JSON.parse(umb(...args, '--all'))
const newId = (text: string) => /\(([0-9a-f-]{36})\)/.exec(text)![1]!
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
let article: string
/** Umbraco renumbers sort orders on every save, the backoffice's own too. */
const withoutOrder = (value: unknown) => JSON.parse(JSON.stringify(value, (k, v) => (k === 'sortOrder' ? undefined : v)))

before(() => assert.match(umb('status'), /Umbraco  \d+/))

test('create, change, publish and trash an article', () => {
  const args = ['create', 'article', '--parent', parent, '--name', 'CLI article', 'title=First']
  assert.match(umb(...args), /Nothing is changed yet/)
  article = newId(umb(...args, '--yes'))
  assert.equal(data('get', article).state, 'Draft')

  umb('set', article, 'title=Second', 'body:={"markup":"<p>Hello</p>"}', '--publish', '--yes')
  const saved = data('get', article)
  assert.equal(saved.state, 'Published')
  assert.equal(saved.values.title, 'Second')
  assert.equal(saved.values.body.markup, '<p>Hello</p>')

  umb('set', article, 'body.markup=<p>Changed</p>', '--yes')
  const draft = data('get', article)
  assert.equal(draft.values.body.markup, '<p>Changed</p>')
  assert.equal(draft.values.title, 'Second')
  assert.equal(draft.state, 'PublishedPendingChanges')

  umb('publish', article, '--yes')
  assert.equal(data('get', article).state, 'Published')
  umb('unpublish', article, '--yes')
  assert.equal(data('get', article).state, 'Draft')
  umb('trash', article, '--yes')
  assert.equal(data('get', article).isTrashed, true)
  umb('api', 'DeleteRecycleBinDocumentById', `id=${article}`, '--yes')
  assert.equal(refused('get', article).status, 2)
})

test('a value of the wrong type is refused', () => {
  const result = refused('create', 'article', '--parent', parent, '--name', 'x', 'image=not-json', '--yes')
  // Sites that offer no value schemas cannot check this.
  if (umb('api', 'GetDataTypeSchemasBatch').startsWith('GetDataTypeSchemasBatch')) assert.match(result.stderr, /image: it must be array or null, not string/)
})

test('upload a file and use it', () => {
  const file = join(cache, 'pixel.png')
  writeFileSync(file, pixel)
  assert.match(umb('upload', file), /Nothing is changed yet/)
  const id = newId(umb('upload', file, '--name', 'CLI pixel', '--yes'))
  const media = data('get', id)
  assert.equal(media.kind, 'media')
  assert.equal(Number(media.values.umbracoWidth), 1)
  umb('trash', id, '--yes')
  umb('api', 'DeleteRecycleBinMediaById', `id=${id}`, '--yes')
})

test('visitors see blocks that were added and removed on a copy of a page', { skip: refused('get', '/blocks').status !== 0 && 'the site has no page at /blocks' }, () => {
  const page = newId(umb('copy', '/blocks', '/', '--yes').split('draft')[1]!)
  umb('block', 'add', page, 'sections', 'heroBlock', 'heading=Added', '--before', '1', '--yes')
  umb('block', 'add', page, 'grid', 'calloutBlock', 'heading=Aside', '--in', '1.left', '--yes')
  umb('block', 'remove', page, 'sections', '2', '--publish', '--yes')
  const { sections, grid } = data('delivery', page).properties
  assert.equal(sections.items[0].content.properties.heading, 'Added')
  assert.equal(grid.items[0].areas[0].items.at(-1).content.properties.heading, 'Aside')
  umb('trash', page, '--yes')
})

test('a page goes back to an earlier version, for visitors too', () => {
  const page = newId(umb('create', 'article', '--parent', parent, '--name', 'CLI history', 'title=First', '--publish', '--yes'))
  umb('set', page, 'title=Second', '--publish', '--yes')
  const versions = data('history', page, '--json')
  assert.deepEqual(versions.map((v: any) => [v.version, v.live]), [[1, true], [2, false]])
  assert.ok(versions[0].changed.includes('title'))
  umb('rollback', page, '2', '--yes')
  assert.equal(data('get', page).values.title, 'First')
  assert.equal(data('delivery', page).properties.title, 'Second')
  umb('publish', page, '--yes')
  assert.equal(data('delivery', page).properties.title, 'First')
  umb('trash', page, '--yes')
})

test('a type made from names takes content', () => {
  const alias = `cliType${Date.now()}`
  const text = data('api', 'GetTreeDataTypeRoot', 'take=200').items.find((i: any) => i.name === 'Textstring').name
  const id = newId(umb('type', 'create', alias, `heading=${text}`, '--at-root', '--required', 'heading', '--yes'))
  umb('type', 'add', alias, `byline=${text}`, '--group', 'Author', '--yes')
  umb('type', 'allow', alias, 'article', '--yes')
  const page = newId(umb('create', alias, '--parent', 'root', '--name', 'CLI type', 'heading=Hello', 'byline=Someone', '--publish', '--yes'))
  assert.deepEqual(data('get', page).values, { heading: 'Hello', byline: 'Someone' })
  assert.equal(data('get', page).state, 'Published')
  const below = newId(umb('create', 'article', '--parent', page, '--name', 'Below', '--yes'))
  assert.equal(data('get', below).state, 'Draft')
  umb('trash', page, '--yes')
  umb('api', 'DeleteRecycleBinDocumentById', `id=${page}`, '--yes')
  umb('api', 'DeleteDocumentTypeById', `id=${id}`, '--yes')
})

test('visitors see a library item in a block, and what changes in it', { skip: refused('get', '/blocks').status !== 0 && 'the site has no page at /blocks' }, () => {
  const page = newId(umb('copy', '/blocks', '/', '--yes').split('draft')[1]!)
  const share = ['block', 'share', page, 'sections', '1', '--name', 'CLI shared', '--yes']
  if (Number.parseInt(data('status', '--json').umbraco, 10) < 19) {
    assert.match(refused(...share).stderr, /from Umbraco 19 on/)
  } else {
    const allowed = data('get', 'document-type', 'heroBlock').allowedInLibrary
    umb('set', 'document-type', 'heroBlock', 'allowedInLibrary:=true', '--yes')
    umb('block', 'add', page, 'sections', 'heroBlock', 'heading=Shared', '--before', '1', '--publish', '--yes')
    umb(...share, '--publish')
    const item = data('block', 'list', page, 'sections', '--json')[0].library.id
    const first = () => data('delivery', page).properties.sections.items[0].content.properties.heading
    assert.equal(first(), 'Shared')
    umb('set', item, 'heading=Changed', '--publish', '--yes')
    assert.equal(first(), 'Changed')
    umb('block', 'unshare', page, 'sections', '1', '--publish', '--yes')
    umb('trash', item, '--yes')
    assert.equal(first(), 'Changed')
    umb('set', 'document-type', 'heroBlock', `allowedInLibrary:=${allowed}`, '--yes')
  }
  umb('trash', page, '--yes')
})

test('a batch makes, changes and trashes pages with one plan', () => {
  const names = ['One', 'Two', 'Three']
  const make = names.map((name) => `create article --parent ${parent} --name "CLI ${name}" title='${name}'`).join('\n')
  const command = /To do it: umb (batch \S+ --plan \w+)/.exec(umb('batch', make))![1]!
  const ids = JSON.parse(umb(...command.split(' '), '--json')).results.map((r: any) => r.id)
  assert.deepEqual(ids.map((id: string) => data('get', id).values.title), names)
  const change = (lines: string[]) => execFileSync(process.execPath, [cli, 'batch', '-', '--yes'], { env, encoding: 'utf8', input: lines.join('\n') })
  assert.match(change(ids.map((id: string, i: number) => `set ${id} title="New ${i}" --publish`)), /3 changes done/)
  assert.deepEqual(ids.map((id: string) => data('delivery', id).properties.title), ['New 0', 'New 1', 'New 2'])
  change(ids.map((id: string) => `trash ${id}`))
  assert.deepEqual(ids.map((id: string) => data('get', id).isTrashed), [true, true, true])
})

test('with --continue-on-error a batch does the other lines, and gives the failed one to try again', () => {
  const make = (name: string, under: string): string => JSON.parse(umb('create', 'guidePage', '--parent', under, '--name', name, `title=${name}`, '--yes', '--json')).id
  const [above, other] = [make('CLI above', '/'), make('CLI other', '/')]
  const below = make('CLI below', above)
  // Umbraco does not publish a page below one that is not live.
  const { status, stderr } = spawnSync(process.execPath, [cli, 'batch', `publish ${below}\nset ${other} title=Done`, '--continue-on-error', '--yes'], { env, encoding: 'utf8' })
  assert.equal(status, 1, stderr)
  assert.match(stderr, /1 of 2 changes failed/)
  assert.equal(data('get', other).values.title, 'Done')
  umb('publish', above, '--yes')
  umb(.../again: umb (batch .+)/.exec(stderr)![1]!.split(' '), '--yes')
  assert.match(JSON.stringify(data('get', below).state), /Published/)
  for (const id of [above, other]) umb('trash', id, '--yes')
})

test('every type and data type survives an edit unchanged, apart from the edit', () => {
  for (const resource of ['document-type', 'data-type', 'media-type']) {
    const ids: string[] = data('api', `GetTree${resource.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase())}Root`, 'take=200').items.filter((i: any) => !i.isFolder).map((i: any) => i.id)
    assert.ok(ids.length, resource)
    for (const id of ids.slice(0, 12)) {
      const original = data('api', 'GET', `/umbraco/management/api/v1/${resource}/${id}`)
      umb('set', resource, id, `name=${original.name} x`, '--yes')
      umb('set', resource, id, `name=${original.name}`, '--yes')
      assert.deepEqual(withoutOrder(data('api', 'GET', `/umbraco/management/api/v1/${resource}/${id}`)), withoutOrder(original), `${resource} ${original.name}`)
    }
  }
})

test('add a property setting and take it away again', () => {
  const id = data('api', 'GetTreeDataTypeRoot', 'take=200').items.find((i: any) => /text/i.test(i.name) && !i.isFolder).id
  const before = data('api', 'GetDataTypeById', `id=${id}`)
  umb('set', 'data-type', id, '--add', 'values:={"alias":"cliTest","value":80}', '--yes')
  assert.equal(data('api', 'GetDataTypeById', `id=${id}`).values.find((v: any) => v.alias === 'cliTest').value, 80)
  umb('set', 'data-type', id, '--unset', 'values[alias=cliTest]', '--yes')
  assert.deepEqual(data('api', 'GetDataTypeById', `id=${id}`), before)
})

test('every operation the site has can be described', () => {
  const total = Number(/^(\d+) operations/.exec(umb('api'))![1])
  assert.ok(total > 400)
  for (const id of ['PostDocument', 'PostTemporaryFile', 'PutDocumentTypeById', 'PostUserGroup']) assert.match(umb('api', id, '--help'), new RegExp(`^${id.replace('.', '\\.')}  `))
})
