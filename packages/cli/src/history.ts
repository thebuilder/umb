import type { Catalog } from './catalog.ts'
import { type Client, managementApi } from './client.ts'
import { assertPublishable, type ContentOptions, cultureOf, culturesToPublish, describeCultures, type Kind, label, nameOf, publish, publishNow, type Target } from './content.ts'
import { CliError, Exit } from './errors.ts'
import { readItems } from './library.ts'
import { type OutputOptions, print } from './output.ts'
import { apply, say } from './plan.ts'
import { each } from './schema.ts'
import { bold, clean, cleanAll, columns, dim, diffLine } from './style.ts'
import { diff } from './values.ts'

interface Version {
  /** Its place in the list, the newest first. */
  version: number
  id: string
  date: string
  user: string
  live: boolean
  /** What the editor has now. It is only in the list when it differs from what is live. */
  draft: boolean
}

type Culture = string | null

/** Umbraco keeps the versions of each language, and answers an empty list when it is not told which. */
function cultureFor(item: any, asked: string | undefined): Culture {
  const cultures = [...new Set<string>(item.variants.map((v: any) => v.culture).filter(Boolean))]
  if (!cultures.length) return null
  if (asked) return cultureOf(item, asked)
  if (cultures.length === 1) return cultures[0]!
  throw new CliError(`Each language has a history of its own. Add --culture ${cultures.join(' or --culture ')}.`)
}

const pathOf = (kind: Kind) => `${managementApi}/${kind}-version`

function assertVersions(catalog: Catalog, kind: Kind) {
  if (!catalog.operations.some((o) => o.method === 'GET' && o.path === pathOf(kind))) throw new CliError(`Umbraco keeps no versions of ${kind === 'media' ? 'media' : `a ${kind} on this site`}.`)
}

async function versions(client: Client, { kind, id, item }: Target, culture: Culture, take: number): Promise<{ total: number; list: Version[] }> {
  const state = item.variants.find((v: any) => (v.culture ?? null) === culture)?.state
  const page = await client.get(`${kind}-version`, { [`${kind}Id`]: id, culture: culture ?? undefined, take: take + 2 })
  // After publishing, the draft is a version with the same content as the live one.
  const same = state === 'Published' && page.items.some((v: any) => v.isCurrentPublishedVersion)
  const shown = page.items.filter((v: any) => !(same && v.isCurrentDraftVersion && !v.isCurrentPublishedVersion))
  const users = await namesOf(client, shown.map((v: any) => v.user.id))
  return {
    total: page.total - (same && shown.length < page.items.length ? 1 : 0),
    // One more than asked for, to compare the last one with. The hidden draft took a place too.
    list: shown.slice(0, take + 1).map((v: any, i: number) => ({ version: i + 1, id: v.id, date: v.versionDate, user: users.get(v.user.id) ?? v.user.id, live: v.isCurrentPublishedVersion, draft: v.isCurrentDraftVersion })),
  }
}

async function namesOf(client: Client, ids: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids)]
  if (!wanted.length) return new Map()
  const reply = await client.request('GET', `${managementApi}/item/user`, { query: { id: wanted }, tolerate: [403, 404] })
  return new Map(reply.status === 200 ? reply.data.map((u: any) => [u.id, u.name]) : [])
}

/** The name and values of a version in one language, with the ones all languages share: Umbraco rolls those back along with it. */
function content(item: any, culture: Culture) {
  const variant = item.variants.find((v: any) => (v.culture ?? null) === culture)
  return {
    name: variant?.name,
    values: item.values
      .filter((v: any) => !v.culture || v.culture === culture)
      .map(({ alias, culture, segment, value }: any) => ({ alias, culture: culture ?? null, segment: segment ?? null, value })) as any[],
  }
}

type Content = ReturnType<typeof content>

/** The ids of the library items that blocks in a value show. */
function libraryIn(value: any): string[] {
  if (Array.isArray(value)) return value.flatMap(libraryIn)
  if (!value || typeof value !== 'object') return []
  return [...(value.isExternalContent ? [value.contentKey] : []), ...Object.values(value).flatMap(libraryIn)]
}

function changed(before: Content, after: Content): string[] {
  const entries = [...before.values, ...after.values]
  const value = (c: Content, name: string) => c.values.find((v: any) => label(v) === name)?.value
  const names = [...new Set<string>(entries.map(label))].filter((name) => diff({ value: value(before, name) ?? null }, { value: value(after, name) ?? null }).length)
  return [...(before.name === after.name ? [] : ['name']), ...names]
}

const readVersion = (client: Client, kind: Kind, id: string) => client.get(`${kind}-version/${id}`)

/** In the time of the person who reads it. */
function when(date: string) {
  const d = new Date(date)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** A version by its number in the list, or by its id. */
async function pick(client: Client, target: Target, culture: Culture, reference: string): Promise<{ found: Version; before?: Version }> {
  const number = /^\d+$/.test(reference) ? Number(reference) : undefined
  const { list, total } = await versions(client, target, culture, number ?? 200)
  const at = list.findIndex((v) => (number === undefined ? v.id === reference.toLowerCase() : v.version === number))
  if (at < 0) throw new CliError(`"${nameOf(target.item)}" has no version "${reference}". ${total === 1 ? 'It has one.' : `It has 1 to ${total}.`} "umb history ${target.id}" shows them.`)
  return { found: list[at]!, before: list[at + 1] }
}

/** `umb history`: the versions of a page and what each one changed, or one of them in full. */
export async function history(client: Client, catalog: Catalog, target: Target, reference: string | undefined, options: OutputOptions & { culture?: string; take?: number }) {
  const { kind, id, item } = target
  assertVersions(catalog, kind)
  const culture = cultureFor(item, options.culture)
  if (reference !== undefined) {
    const { found, before } = await pick(client, target, culture, reference)
    const read = async (v: Version) => content(await readVersion(client, kind, v.id), culture)
    const [now, old] = await Promise.all([read(found), before ? read(before) : { name: undefined, values: [] }])
    const details = diff(old, now)
    return print({ ...found, changed: changed(old, now), details, ...now }, options, () =>
      [bold(`Version ${found.version} of "${nameOf(item)}"`), dim(`${when(found.date)}  ${clean(found.user)}  ${found.id}`), before ? 'What it changed:' : 'It is the oldest one Umbraco has:', '', ...(details.length ? details.map((line) => diffLine(clean(line))) : ['Nothing.'])].join('\n'),
    )
  }
  const take = options.take ?? 10
  const { list, total } = await versions(client, target, culture, take)
  // One more than is shown, so the last one can be compared too.
  const contents = await each(list, async (v) => content(await readVersion(client, kind, v.id), culture))
  const result = list.slice(0, take).map((v, i) => ({ ...v, changed: contents[i + 1] ? changed(contents[i + 1]!, contents[i]!) : [] }))
  if (total > result.length) console.error(`${total - result.length} more, see them with --take ${total}`)
  return print(result, options, () =>
    columns(
      cleanAll(result).map((v, i) => [
        String(v.version),
        when(v.date),
        v.user,
        [v.live && 'live', v.draft && !v.live && 'draft'].filter(Boolean).join(', '),
        v.changed.length ? `changed ${v.changed.join(', ')}` : dim(contents[i + 1] ? 'no change' : 'the oldest one'),
        dim(v.id),
      ]),
    ).join('\n'),
  )
}

/** `umb rollback`: puts the content of an earlier version in the draft. */
export async function rollback(client: Client, catalog: Catalog, target: Target, reference: string, options: ContentOptions) {
  const { kind, id, item } = target
  assertVersions(catalog, kind)
  if (options.publish) assertPublishable(kind)
  if (item.isTrashed) throw new CliError(`"${nameOf(item)}" is in the recycle bin. "umb api restore" shows how to put it back.`)
  const culture = cultureFor(item, options.culture)
  const { found } = await pick(client, target, culture, reference)
  const wanted = content(await readVersion(client, kind, found.id), culture)
  const now = content(item, culture)
  const details = diff(now, wanted)
  if (!details.length) {
    const live = item.variants.find((v: any) => (v.culture ?? null) === culture)?.state === 'Published'
    if (options.publish && !live) return publish(client, target, options, [culture])
    say(options, `Nothing to change: the draft has the content of version ${found.version} already.`, { applied: false, id })
    return
  }
  const items = [...(await readItems(client, libraryIn(wanted.values))).entries()].filter(([, i]) => !i || i.trashed)
  const missing = items.map(([key, i]) => `It shows ${i ? `"${i.name}" from the library, which is in the recycle bin` : `library item ${key}, which is gone or which this API user may not read`}. Visitors do not see that block.`)
  if (options.yes) for (const line of missing) client.note(line)
  const shared = culture ? changed(now, wanted).filter((name) => name !== 'name' && !name.includes('@')) : []
  const cultures = options.publish ? culturesToPublish(item, culture ?? undefined) : []
  if (options.publish) client.assertAccess('PUT', `${managementApi}/${kind}/${id}/publish`)
  const name = nameOf(item)
  const done = await apply(
    client,
    {
      title: `Roll ${kind} "${name}" (${id})${culture ? ` in ${culture}` : ''} back to version ${found.version}, of ${when(found.date)}${options.publish ? `, then publish ${describeCultures(cultures)}` : ''}`,
      method: 'POST',
      path: `${pathOf(kind)}/${found.id}/rollback`,
      options: { query: { culture: culture ?? undefined } },
      details: [...details, ...(shared.length ? ['', `All languages share ${shared.join(', ')}, so this changes there too.`] : []), ...(missing.length ? ['', ...missing] : [])],
      fingerprint: [found.id, now, wanted, cultures, missing],
      item: id,
      warnings: missing,
    },
    options,
  )
  if (!done) return
  const stored = content(await client.get(`${kind}/${id}`), culture)
  const left = changed(stored, wanted)
  if (left.length) throw new CliError(`Umbraco rolled "${name}" (${id}) back, but ${left.join(', ')} ${left.length === 1 ? 'is' : 'are'} not as in that version. Look at it with "umb get ${id}". Nothing is published.`, Exit.refused)
  if (options.publish) await publishNow(client, kind, id, cultures, 'It is rolled back, as a draft.')
  say(options, `Rolled "${name}" (${id}) back to the version of ${when(found.date)}${options.publish ? ', and published it' : ''}.${options.publish ? '' : ` It is a draft until you run: umb publish ${id}`}`, { applied: true, id })
}
