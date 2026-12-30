import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { fakeSite } from './site.ts'

// A site with an article type that has a tab with a group, a list page and a block, and that keeps what it is sent.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [article, listPage, teaser, seo] = [1, 2, 3, 4].map(id) as [string, string, string, string]
const [tab, group, title] = [11, 12, 21].map(id) as [string, string, string]
const [text, area] = [31, 32].map(id) as [string, string]
const dataTypes = [{ id: text, name: 'Textstring' }, { id: area, name: 'Textarea' }, { id: id(33), name: 'Twin' }, { id: id(34), name: 'Twin' }]
const base = (id: string, alias: string, more = {}) => ({ id, alias, name: alias, icon: 'icon-document', isElement: false, allowedAsRoot: false, variesByCulture: false, variesBySegment: false, compositions: [], containers: [], properties: [], allowedDocumentTypes: [], allowedTemplates: [], cleanup: { preventCleanup: false }, ...more })
const property = (id: string, alias: string, container: string) => ({ id, alias, name: alias, sortOrder: 4, container: { id: container }, dataType: { id: text }, variesByCulture: false, variesBySegment: false, validation: { mandatory: false }, appearance: { labelOnTop: false } })
let types: any[]
let version: string
/** The property that Umbraco takes out when it saves a type. */
let drops: string | undefined

const site = fakeSite(({ method, path, query, body }) => {
  if (path === 'server/information') return [200, { version }]
  if (path === 'tree/document-type/root') return [200, { total: types.length, items: types.map((t) => ({ id: t.id, hasChildren: false })) }]
  if (path === 'document-type/batch') return [200, { items: types.filter((t) => query.getAll('id').includes(t.id)) }]
  if (path === 'data-type/batch') return [200, { items: query.getAll('id').map((id) => ({ id, name: 'x', editorAlias: 'x', values: [] })) }]
  if (path === 'filter/data-type') return [200, { total: dataTypes.length, items: dataTypes }]
  if (path === 'item/data-type') return [200, dataTypes.filter((d) => query.getAll('id').includes(d.id))]
  if (method === 'POST' && path === 'document-type') {
    types.push(body)
    return [201]
  }
  const type = types.find((t) => path === `document-type/${t.id}`)
  if (type && method === 'PUT') Object.assign(type, body, { properties: body.properties.filter((p: any) => p.alias !== drops) })
  return type ? [200, type] : undefined
})
const typeOf = (alias: string) => types.find((t) => t.alias === alias)
/** Each property with the names of the tab and the group it is in. */
const placed = (alias: string) => {
  const { containers, properties } = typeOf(alias)
  const path = (id: string): string => {
    const c = containers.find((c: any) => c.id === id)
    return c.parent ? `${path(c.parent.id)}/${c.name}` : c.name
  }
  return properties.map((p: any) => `${path(p.container.id)}/${p.alias}`)
}
async function done(...args: string[]) {
  const result = await site.umb('type', ...args, '--yes')
  assert.equal(result.code, 0, result.err)
  return result.out
}

beforeEach(() => {
  drops = undefined
  version = '18.4.0'
  types = [
    base(article, 'article', {
      compositions: [{ documentType: { id: seo }, compositionType: 'Composition' }],
      containers: [{ id: tab, name: 'Main', type: 'Tab', sortOrder: 0, parent: null }, { id: group, name: 'Content', type: 'Group', sortOrder: 0, parent: { id: tab } }],
      properties: [property(title, 'title', group)],
    }),
    base(listPage, 'list'),
    base(teaser, 'teaser', { isElement: true }),
    base(seo, 'seo', { containers: [{ id: id(13), name: 'SEO', type: 'Group', sortOrder: 0, parent: null }], properties: [property(id(22), 'metaTitle', id(13))] }),
  ]
})

test('a new type gets its properties by data type name, in one group', async () => {
  const command = ['create', 'newsItem', 'title=Textstring', 'introText=textarea', '--required', 'title', '--group', 'Text']
  const { out } = await site.umb('type', ...command)
  assert.match(out, / {2}\+ title: Textstring, required, in Text\n {2}\+ introText: Textarea, in Text/)
  assert.equal(typeOf('newsItem'), undefined)
  await done(...command)
  const made = typeOf('newsItem')
  assert.equal(made.name, 'News item')
  assert.deepEqual(placed('newsItem'), ['Text/title', 'Text/introText'])
  assert.deepEqual(made.properties.map((p: any) => [p.name, p.dataType.id, p.validation.mandatory, p.sortOrder]), [['Title', text, true, 0], ['Intro text', area, false, 1]])
})

test('new properties go in a group that is there, after the others', async () => {
  await done('add', 'article', 'byline=Textstring', '--group', 'content')
  assert.deepEqual(placed('article'), ['Main/Content/title', 'Main/Content/byline'])
  assert.equal(typeOf('article').containers.length, 2)
  assert.equal(typeOf('article').properties[1].sortOrder, 5)
  // The rest of the type is as it was.
  assert.deepEqual(typeOf('article').compositions, [{ documentType: { id: seo }, compositionType: 'Composition' }])
})

test('a new tab and group are made, and two groups of one name need the tab', async () => {
  await done('add', 'article', 'note=Textarea', '--tab', 'Extra', '--group', 'Content')
  assert.deepEqual(placed('article'), ['Main/Content/title', 'Extra/Content/note'])
  assert.match((await site.umb('type', 'add', 'article', 'x=Textstring', '--group', 'Content')).err, /2 groups called "Content": --tab "Main" --group "Content", or --tab "Extra" --group "Content"/)
  assert.match((await site.umb('type', 'add', 'article', 'x=Textstring')).err, /Say where the properties go/)
})

test('what would make a broken type is refused before anything is sent', async () => {
  const errors: [string[], RegExp][] = [
    [['add', 'article', 'metaTitle=Textstring', '--group', 'Content'], /has a property "metaTitle" already/],
    [['add', 'article', 'Title=Textstring', '--group', 'Content'], /has a property "Title" already/],
    [['add', 'article', 'x=Textsring', '--group', 'Content'], /no data type "Textsring"\. Did you mean "Textstring"/],
    [['add', 'article', 'x=Twin', '--group', 'Content'], /2 data types called "Twin"/],
    [['add', 'article', 'x=Textstring', '--group', 'Content', '--required', 'y'], /--required names "y"/],
    [['add', 'article', 'x=Textstring', '--group', 'Content', '--per-culture', 'x'], /does not vary by culture/],
    [['create', 'Article'], /There is a type "Article" already/],
    [['create', 'my-type'], /not an alias/],
    [['create', '_mine'], /not an alias/],
    [['add', 'seo', 'x=Textstring', '--tab', 'seo'], /has a group "SEO" already.*Use --group "SEO"/],
    [['add', 'article', 'x=Textstring', '--group', 'Main'], /has a tab "Main" already/],
    [['create', 'other', '--tab', 'Foo'], /no tab or group without properties/],
    [['allow', 'list', 'teaser'], /teaser is an element type/],
  ]
  for (const [args, message] of errors) assert.match((await site.umb('type', ...args, '--yes')).err, message)
  assert.deepEqual(site.writes(), [])
})

test('allow puts a type below another, once', async () => {
  await done('allow', 'list', 'article')
  assert.deepEqual(typeOf('list').allowedDocumentTypes, [{ documentType: { id: article }, sortOrder: 0 }])
  await done('allow', 'seo', 'article', 'article')
  assert.equal(typeOf('seo').allowedDocumentTypes.length, 1)
  assert.match(await done('allow', 'list', 'article'), /Nothing to change/)
})

test('an element type can be allowed in the library', async () => {
  await done('create', 'promo', 'heading=Textstring', '--element', '--library')
  assert.deepEqual([typeOf('promo').isElement, typeOf('promo').allowedInLibrary], [true, true])
})

test('a site without a library says so', async () => {
  version = '17.8.1'
  assert.match((await site.umb('type', 'create', 'other', '--element', '--library', '--yes')).err, /This site has no library/)
})

test('--per-culture makes a property vary', async () => {
  await done('create', 'news', 'title=Textstring', 'date=Textstring', '--group', 'Text', '--per-culture', 'title')
  assert.deepEqual(typeOf('news').properties.map((p: any) => p.variesByCulture), [true, false])
})

test('a property that Umbraco took out is named', async () => {
  drops = 'title'
  const result = await site.umb('type', 'add', 'article', 'byline=Textstring', '--group', 'Content', '--yes')
  assert.notEqual(result.code, 0)
  assert.match(result.err, /took out "title"/)
})
