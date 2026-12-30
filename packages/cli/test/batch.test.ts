import assert from 'node:assert/strict'
import { readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { split } from '../src/batch.ts'
import { fakeSite, type Request } from './site.ts'

const id = (n: number) => `d0000000-0000-4000-8000-00000000000${n}`
const type = { id: 'c0000000-0000-4000-8000-000000000001', alias: 'page', name: 'Page', isElement: false, variesByCulture: false, compositions: [], containers: [], properties: [{ id: 'b1', alias: 'title', name: 'Title', dataType: { id: 'a1' }, variesByCulture: false, variesBySegment: false, validation: {}, container: null }] }

let pages: Record<string, any>
/** What happens on the site after a write, such as somebody else's change. */
let afterWrite: (request: Request) => void
/** The page above a page. */
let parents: Record<string, string>
/** Umbraco's answer to publishing. */
let publishes = 200
let user: any
/** A page that Umbraco does not save, and one that the site gives no answer for. */
let refuses: string | undefined
let breaks: string | undefined
const page = (n: number) => pages[id(n)]
const titles = () => [1, 2, 3].map((n) => page(n).values[0].value)

beforeEach(() => {
  afterWrite = () => {}
  parents = {}
  publishes = 200
  refuses = breaks = undefined
  user = { name: 'Ida', lastLoginDate: '1' }
  pages = Object.fromEntries([1, 2, 3].map((n) => [id(n), { id: id(n), documentType: { id: type.id }, template: null, isTrashed: false, values: [{ alias: 'title', culture: null, segment: null, editorAlias: 'x', value: `Old ${n}` }], variants: [{ culture: null, segment: null, name: `Page ${n}`, state: 'Draft' }] }]))
})

const site = fakeSite((request) => {
  const { method, path, query, body } = request
  const [resource, itemId, action] = path.split('/')
  if (path === '/umbraco/delivery/api/v2/content/item/parent/child') return page(1).variants[0].name === 'Page 1' ? [200, { id: id(2) }] : [404]
  if (path === '/umbraco/delivery/api/v2/content/item/parent') return [200, { id: id(1) }]
  if (path === 'server/information') return [200, { version: '18.4.0' }]
  if (path === `document-type/${type.id}`) return [200, type]
  if (path === 'data-type/schemas/batch') return [200, { items: [] }]
  if (path.endsWith('/validate')) return [200]
  if (action === 'referenced-by') {
    const pointing = Object.values(pages).filter((p: any) => !p.isTrashed && p.id !== itemId && p.values[0].value.includes(itemId!))
    return [200, { total: pointing.length, items: pointing.map((p: any) => ({ id: p.id, name: p.variants[0].name })) }]
  }
  if (path === 'tree/document/ancestors') {
    const list: string[] = []
    for (let at: string | undefined = query.get('descendantId')!; at; at = parents[at]) list.unshift(at)
    return [200, list.map((id) => ({ id }))]
  }
  if (path === 'tree/document/children') {
    const below = Object.keys(parents).filter((c) => parents[c] === query.get('parentId'))
    return [200, { total: below.length, items: below.map((id) => ({ id, name: pages[id].variants[0].name })) }]
  }
  if (path === `user/${id(8)}`) {
    if (method === 'PUT') user = { ...user, ...body }
    return [200, user]
  }
  if ( action === 'referenced-descendants') return [200, { total: 0, items: [] }]
  if (path === 'tree/document-type/root') return [200, { total: 1, items: [{ id: type.id, hasChildren: false }] }]
  if (path === 'document-type/batch' || path === 'data-type/batch') return [200, { items: path.startsWith('document') ? [type] : [] }]
  if (path === 'document' && method === 'POST') {
    pages[body.id] = { ...structuredClone(page(1)), id: body.id, values: body.values, variants: body.variants }
    afterWrite(request)
    return [201]
  }
  if (resource !== 'document') return
  const found = pages[itemId!]
  if (!found) return [404, { title: 'Not found' }]
  if (method === 'GET') return [200, found]
  if (itemId === refuses) return [400, { title: 'Too long' }]
  if (itemId === breaks) return [0]
  if (action === 'move-to-recycle-bin') found.isTrashed = true
  else if (action === 'publish' && publishes !== 200) return [publishes, { title: 'Not allowed' }]
  else if (action === 'publish') found.variants[0].state = 'Published'
  else if (action === 'move') parents[itemId!] = body.target.id
  else {
    found.values = body.values.map((v: any) => ({ editorAlias: 'x', ...v }))
    found.variants[0].name = body.variants[0].name
  }
  afterWrite(request)
  return [200]
})

const batch = (lines: string[], ...args: string[]) => {
  const file = join(site.home(), 'changes.txt')
  writeFileSync(file, lines.join('\n'))
  return site.umb('batch', file, ...args)
}
const planOf = (out: string) => /--plan (\w+)/.exec(out)![1]!
const three = [`set ${id(1)} title="New 1"`, '# the second', '', `umb set ${id(2)} title='New 2'`, JSON.stringify(['set', id(3), 'title=New\n"3"'])]

test('one plan shows every change, and its id does them all', async () => {
  const shown = await batch(three)
  assert.match(shown.out, /^3 changes\n/)
  for (const text of ['- "Old 1"', '+ "New 1"', '- "Old 2"', '+ "New 2"', '- "Old 3"']) assert.ok(shown.out.includes(text), text)
  assert.deepEqual(site.writes(), [])
  const done = await batch(three, '--plan', planOf(shown.out))
  assert.equal(done.code, 0, done.err)
  assert.deepEqual(titles(), ['New 1', 'New 2', 'New\n"3"'])
  assert.deepEqual(site.writes().map((w) => w.path), [1, 2, 3].map((n) => `document/${id(n)}`))
})

test('one line that cannot run stops all of them, and every such line is named', async () => {
  const { code, out, err } = await batch([three[0]!, `set ${id(2)} titel=x`, `publish ${id(9)}`], '--yes')
  assert.equal(code, 2)
  assert.equal(out, '')
  assert.match(err, /^2 of 3 lines cannot run, so nothing is changed\.\nLine 2: page has no property "titel".*\nLine 3: No document/)
  assert.deepEqual(site.writes(), [])
})

test('one line above the access level stops all of them', async () => {
  const { code, err } = await batch([three[0]!, `publish ${id(9)}`, 'api DELETE /umbraco/management/api/v1/user/x'], '--yes')
  assert.equal(code, 5)
  assert.match(err, /Line 3: DELETE .* needs "admin" access/)
  assert.deepEqual(site.writes(), [])
})

test('content that changed since the plan stops it before the first change', async () => {
  const plan = planOf((await batch(three)).out)
  page(3).values[0].value = 'Somebody else'
  const { code, err } = await batch(three, '--plan', plan)
  assert.equal(code, 2)
  assert.match(err, /The content or the batch is not the same/)
  assert.deepEqual(site.writes(), [])
})

test('content that changes while it runs is not overwritten, and --from goes on from there', async () => {
  afterWrite = ({ path }) => path.endsWith(id(1)) && (page(2).values[0].value = 'Somebody else')
  const { code, out, err } = await batch(three, '--yes')
  assert.equal(code, 2)
  assert.match(out, /^1\/3 Saved "Page 1"/)
  assert.match(err, /^Line 4 failed: .*"Page 2".*\nIts content changed after the plan was made\.\n1 change is done, and 1 is left\.\nTo go on from there: umb batch \S+ --from 4\n$/)
  assert.deepEqual(titles(), ['New 1', 'Somebody else', 'Old 3'])

  page(1).values[0].value = 'Edited since'
  assert.equal((await batch(three, '--from', '4', '--yes')).code, 0)
  assert.deepEqual(titles(), ['Edited since', 'New 2', 'New\n"3"'])
  assert.equal(site.writes().filter((w) => w.path.endsWith(id(1))).length, 1)
})

test('with --json a batch that stops says what is done', async () => {
  afterWrite = ({ path }) => path.endsWith(id(1)) && (page(2).values[0].value = 'Somebody else')
  const { out } = await batch(three, '--yes', '--json')
  const answer = JSON.parse(out)
  assert.deepEqual([answer.applied, answer.failed, answer.left, answer.results.map((r: any) => [r.line, r.id])], [true, 4, 1, [[1, id(1)]]])
})

test('a change that is about another line does not count as somebody else', async () => {
  page(1).values[0].value = `See ${id(2)}`
  const lines = [`trash ${id(1)}`, `trash ${id(2)}`]
  const shown = await batch(lines)
  assert.match(shown.out, /1 item refers to it: Page 1/)
  assert.equal((await batch(lines, '--plan', planOf(shown.out))).code, 0)
  assert.deepEqual([page(1).isTrashed, page(2).isTrashed], [true, true])
})

test('a path means the page it was at the start, also when an earlier line changes it', async () => {
  const { code, err } = await batch(['set /parent --name Renamed', 'set /parent/child title=Changed'], '--yes')
  assert.equal(code, 0, err)
  assert.equal(page(2).values[0].value, 'Changed')
})

test('two lines about one item are refused, also when the second has nothing to do yet', async () => {
  page(1).variants[0].state = 'Published'
  for (const second of [`set ${id(1)} title=Other`, `publish ${id(1)}`]) {
    const { code, err } = await batch([three[0]!, second], '--yes')
    assert.equal(code, 2)
    assert.match(err, /Lines 1 and 2 are both about/)
  }
  assert.deepEqual(site.writes(), [])
})

test('many changes read their type once', async () => {
  await batch(three, '--yes')
  assert.equal(site.requests.filter((r) => r.path === `document-type/${type.id}`).length, 1)
})

test('reads that start together sign in once', async () => {
  await batch(three)
  const cache = join(site.home(), 'cache')
  for (const file of readdirSync(cache, { recursive: true, encoding: 'utf8' })) if (/token-/.test(file)) rmSync(join(cache, file))
  site.requests = []
  await batch(three)
  assert.equal(site.requests.filter((r) => r.path.endsWith('token')).length, 1)
})

test('only changes go in a batch, and flags for all of it stay outside', async () => {
  for (const [line, message] of [
    [`get ${id(1)}`, /Line 1: a batch is for changes/],
    [`block list ${id(1)} title`, /Line 1: a batch is for changes/],
    [`publish ${id(1)} --yes`, /Line 1: --yes is for all of the batch/],
    ['api GetServerStatus', /Line 1: GetServerStatus only reads/],
    [`publish ${id(1)} --nope`, /Line 1: There is no --nope/],
    [`api PUT /umbraco/management/api/v1/user/${id(8)} --body -`, /Line 1: .*read stdin/],
    ['upload C:\\files\\a.png --parent root', /Line 1: put a Windows path in quotes/],
  ] as const) {
    const { code, out, err } = await batch([line])
    assert.equal(code, 2)
    assert.equal(out, '')
    assert.match(err, message)
  }
})

test('the commands can be the argument itself, and the plan can be run without repeating them', async () => {
  const shown = await site.umb('batch', `${three[0]}\nset ${id(2)} title=New`)
  const command = /To do it: umb (batch \S+ --plan \w+)/.exec(shown.out)![1]!
  assert.equal((await site.umb(...command.split(' '))).code, 0)
  assert.deepEqual(titles(), ['New 1', 'New', 'Old 3'])
})

test('a line is split as a shell does', () => {
  assert.deepEqual(split(`set  x a="b c" d='e "f" \\g' h=i\\ j k="l \\"m\\" \\n" n=''`), ['set', 'x', 'a=b c', 'd=e "f" \\g', 'h=i j', 'k=l "m" \\n', 'n='])
  assert.throws(() => split('set x a="b'), /not closed/)
})

test('mistakes in several lines are told at once', async () => {
  const { err } = await batch([`publish ${id(1)} --nope`, three[0]!, `set ${id(2)} titel=x`], '--yes')
  assert.match(err, /^2 of 3 lines cannot run.*\nLine 1: There is no --nope.*\nLine 3: page has no property/)
})

test('it goes on when nobody reads its output anymore', async () => {
  const file = join(site.home(), 'changes.txt')
  writeFileSync(file, three.join('\n'))
  const { code } = await site.umbWith({ closed: true }, 'batch', file, '--yes')
  assert.equal(code, 0)
  assert.deepEqual(titles(), ['New 1', 'New 2', 'New\n"3"'])
})

test('a change that was saved and not published is published by the next try', async () => {
  publishes = 403
  const lines = three.map((l) => (l.startsWith('set') ? `${l} --publish` : l))
  const failed = await batch(lines, '--yes', '--json')
  const answer = JSON.parse(failed.out)
  assert.deepEqual([answer.applied, answer.partly, answer.failed, answer.left], [false, true, 1, 2])
  assert.equal(titles()[0], 'New 1')
  publishes = 200
  const again = await batch(lines, '--yes')
  assert.equal(again.code, 0, again.err)
  assert.equal(page(1).variants[0].state, 'Published')
})

test('the plan that leaves lines out says so in its command', async () => {
  const shown = await batch(three, '--from', '4')
  assert.match(shown.out, /To do it: umb batch \S+ --from 4 --plan \w+/)
  assert.equal(JSON.parse((await batch(three, '--from', '4', '--json')).out).from, 4)
  assert.equal((await batch(three, '--from', '4', '--plan', planOf(shown.out))).code, 0)
  assert.deepEqual(titles(), ['Old 1', 'New 2', 'New\n"3"'])
})

test('a line does not work below, or point at, what another line takes away', async () => {
  parents = { [id(2)]: id(1) }
  const refused: [string, string][] = [
    [`trash ${id(1)}`, `set ${id(2)} title=x`],
    [`set ${id(2)} title=x`, `trash ${id(1)}`],
    [`trash ${id(1)}`, `move ${id(3)} ${id(2)}`],
    [`unpublish ${id(1)}`, `set ${id(3)} title="See ${id(1)}"`],
    [`trash ${id(1).toUpperCase()}`, `create page --parent ${id(1)} --name New`],
    [`trash ${id(1)}`, `trash ${id(2)}`],
  ]
  for (const lines of refused) {
    const { code, err } = await batch(lines, '--yes')
    assert.equal(code, 2, lines.join('\n'))
    assert.match(err, /Lines 1 and 2 do not go together/)
  }
  assert.deepEqual(site.writes(), [])
  // A page that points at it already, and changes something else, is in the plan.
  page(3).values[0].value = `See ${id(1)}`
  assert.equal((await batch([`trash ${id(1)}`, `set ${id(3)} --name Other`], '--yes')).code, 0)
})

test('a page goes before the one above it', async () => {
  parents = { [id(2)]: id(1) }
  const { code, err } = await batch([`trash ${id(2)}`, `trash ${id(1)}`], '--yes')
  assert.equal(code, 0, err)
})

test('a page that somebody moves below one to trash is not taken along unseen', async () => {
  afterWrite = ({ path }) => path.endsWith(id(1)) && (parents[id(3)] = id(2))
  const { err } = await batch([three[0]!, `trash ${id(2)}`], '--yes')
  assert.match(err, /Line 2 failed.*\nSomebody added something below it/)
  assert.equal(page(2).isTrashed, false)
})

test('one item with its id in capitals is still one item', async () => {
  const { err } = await batch([three[0]!, `set ${id(1).toUpperCase()} title=Other`], '--yes')
  assert.match(err, /Lines 1 and 2 are both about/)
})

test('an "api" line stops when somebody else changed what it replaces', async () => {
  const lines = [`api PUT /umbraco/management/api/v1/user/${id(8)} --body '{"name":"Bo"}'`]
  const plan = planOf((await site.umbWith({ env: { UMBRACO_ACCESS: 'admin' } }, 'batch', lines[0]!)).out)
  user.lastLoginDate = '2'
  const run = () => site.umbWith({ env: { UMBRACO_ACCESS: 'admin' } }, 'batch', lines[0]!, '--plan', plan)
  user.name = 'Eva'
  assert.match((await run()).err, /The plan is now/)
  user.name = 'Ida'
  assert.equal((await run()).code, 0)
  assert.equal(user.name, 'Bo')
})

test('a long plan still shows what goes away and what has a warning', async () => {
  const many = Array.from({ length: 89 }, (_, i) => `d0000000-0000-4000-8000-0000000001${10 + i}`)
  for (const one of many) pages[one] = { ...structuredClone(page(1)), id: one }
  const lines = [...many.map((one) => `set ${one} title="${'word '.repeat(300)}"`), `trash ${id(2)}`]
  const { out } = await batch(lines)
  assert.match(out, /so the values it changes are in/)
  assert.doesNotMatch(out, /word word/)
  assert.match(out, /Line 89 .*Update document "Page 1"/)
  assert.match(out, /Line 90 .*recycle bin\n {2}No other item refers to it/)
  const { changes, lookAt } = JSON.parse((await batch(lines, '--json')).out)
  assert.deepEqual([changes, lookAt.map((l: any) => l.line)], [90, [90]])
})

test('after a stop the rest goes on with ids, because a path can lead elsewhere', async () => {
  afterWrite = ({ path }) => path.endsWith(id(1)) && (page(2).values[0].value = 'Somebody else')
  const { err } = await batch(['set /parent --name Renamed', 'set /parent/child title=Changed'], '--yes')
  const again = /To go on from there: umb (batch \S+ --from 2)/.exec(err)![1]!
  afterWrite = () => {}
  const done = await site.umb(...again.split(' '), '--yes')
  assert.equal(done.code, 0, done.err)
  assert.equal(page(2).values[0].value, 'Changed')
})

test('two lines that make one type are refused', async () => {
  const { err } = await batch(['type create news', 'type create News'], '--yes')
  assert.match(err, /Lines 1 and 2 are both about the type news/)
})

test('a file that is not there, or not UTF-8, says so', async () => {
  assert.match((await site.umb('batch', 'my changes.txt')).err, /There is no file "my changes.txt"/)
  const file = join(site.home(), 'utf16.txt')
  writeFileSync(file, Buffer.from(`\uFEFF${three[0]}`, 'utf16le'))
  assert.match((await site.umb('batch', file)).err, /is not UTF-8/)
  writeFileSync(file, `\uFEFF${three[0]}`)
  assert.equal((await site.umb('batch', file, '--yes')).code, 0)
})

const goOn = '--continue-on-error'
const retryOf = (text: string) => /again: umb (batch .+)/.exec(text)![1]!.split(' ')

test('with --continue-on-error the other lines are done, and only the failed ones are left to try again', async () => {
  refuses = id(1)
  afterWrite = ({ path }) => path.endsWith(id(2)) && (page(3).values[0].value = 'Somebody else')
  const lines = [...three, `publish ${id(4)}`]
  pages[id(4)] = { ...structuredClone(page(1)), id: id(4) }
  const { code, out, err } = await batch(lines, goOn, '--yes')
  assert.equal(code, 1)
  assert.match(out, /^1\/4 Line 1 failed\.\n2\/4 Saved "Page 2".*\n3\/4 Line 5 failed\.\n4\/4 Published/)
  assert.match(err, /^2 of 4 changes failed\.\nLine 1: Update .*\n {2}PUT .* returned 400\.\n {2}Too long\nLine 5: Update .*\n {2}Its content changed after the plan was made\.\n2 changes are done\.\nTo try those lines again: umb batch \S+ --continue-on-error\n$/)
  assert.deepEqual(titles(), ['Old 1', 'New 2', 'Somebody else'])

  refuses = undefined
  afterWrite = () => {}
  site.requests = []
  const again = await site.umb(...retryOf(err), '--yes')
  assert.equal(again.code, 0, again.err)
  assert.deepEqual(site.writes().map((w) => w.path), [`document/${id(1)}`, `document/${id(3)}`])
})

test('--continue-on-error still changes nothing when a line cannot run', async () => {
  const { code } = await batch([three[0]!, `set ${id(2)} titel=x`], goOn, '--yes')
  assert.equal(code, 2)
  assert.deepEqual(site.writes(), [])
})

test('the plan keeps --continue-on-error in its command', async () => {
  assert.match((await batch(three, goOn)).out, /To do it: umb batch \S+ --continue-on-error --plan/)
})

test('--continue-on-error stops when the site does not answer', async () => {
  refuses = id(1)
  breaks = id(2)
  const { code, err } = await batch(three, goOn, '--yes')
  assert.equal(code, 4)
  assert.match(err, /^2 of 3 changes failed, and it stopped at line 4/)
  assert.match(err, /A part of it may be done already\.\n0 changes are done, and 1 is left/)
  assert.equal(titles()[2], 'Old 3')
  refuses = breaks = undefined
  assert.equal((await site.umb(...retryOf(err), '--yes')).code, 0)
  assert.deepEqual(titles(), ['New 1', 'New 2', 'New\n"3"'])
})

test('a page that was made and not published is not made twice', async () => {
  publishes = 403
  const create = 'create page --parent root --name New title=x --publish'
  const { out } = await batch([create, three[0]!], goOn, '--yes', '--json')
  const answer = JSON.parse(out)
  assert.deepEqual([answer.applied, answer.results.map((r: any) => r.line), answer.failures.map((f: any) => [f.line, f.partly, f.made]), 'batch' in answer], [true, [2], [[1, true, true]], false])
  assert.match((await batch([create, `set ${id(2)} title=y`], '--yes')).err, /It is made already, so do not run this line again\. To go on after it: umb batch \S+ --from 2/)
})

test('the lines to try again have ids for their paths', async () => {
  refuses = id(2)
  const { err } = await batch(['set /parent --name Renamed', 'set /parent/child title=Changed'], goOn, '--yes')
  refuses = undefined
  const done = await site.umb(...retryOf(err), '--yes')
  assert.equal(done.code, 0, done.err)
  assert.equal(page(2).values[0].value, 'Changed')
})
