import type { Catalog } from './catalog.ts'
import type { Client } from './client.ts'
import { managementApi } from './client.ts'
import { keyFor } from './check.ts'
import { elementFolder, loadType, nameOf, validationNotes } from './content.ts'
import { CliError, Exit } from './errors.ts'
import { type ContentType, each } from './schema.ts'

/** Content in the library, which Umbraco calls an element. Blocks on many pages can show the same one. */
export interface LibraryItem {
  id: string
  typeId: string
  name?: string
  state?: string
  values: any[]
  variants: any[]
  /** The block points at something that is gone, or that this API user may not read. */
  missing?: boolean
  trashed?: boolean
}

type Culture = string | null

const read = (item: any): LibraryItem => ({
  id: item.id,
  typeId: item.documentType.id,
  name: nameOf(item),
  state: [...new Set(item.variants.map((v: any) => v.state))].join(', '),
  values: item.values,
  variants: item.variants,
  trashed: item.isTrashed === true,
})

/** A library item, or undefined when the reference is not one. */
export async function loadItem(client: Client, reference: string): Promise<LibraryItem | undefined> {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(reference)) return undefined
  const reply = await client.request('GET', `${managementApi}/element/${reference.toLowerCase()}`, { tolerate: [403, 404] })
  return reply.status === 200 ? read(reply.data) : undefined
}

export async function readItems(client: Client, ids: string[]): Promise<Map<string, LibraryItem | undefined>> {
  const wanted = [...new Set(ids)]
  const items = await each(wanted, (id) => loadItem(client, id))
  return new Map(wanted.map((id, i) => [id, items[i]]))
}

/** Umbraco 18 has a library too, but it drops the link from a block without a word. */
export async function supportsLibrary(client: Client) {
  const { version } = await client.get('server/information')
  if (Number.parseInt(version, 10) < 19) throw new CliError(`Blocks can show library items from Umbraco 19 on, and this site runs ${version.split('+')[0]}.`)
}

interface NewItem {
  type: ContentType
  data: any
  /** The languages that show the block. */
  exposed: Culture[]
  /** The language of the property, when the block's own values do not say theirs. Undefined when they do. */
  culture: Culture | undefined
  /** The language the person asked for. */
  asked?: string
  name?: string
  parent?: string
  key: string
  /** The page that shows it, and whether that is published next. */
  page: { kind: string; id: string }
  publish?: boolean
}

/** A library item with the content of a block, to be made just before the page is saved. */
export async function newItem(client: Client, catalog: Catalog, options: NewItem) {
  const { data, name } = options
  await supportsLibrary(client)
  if (!name) throw new CliError('Give the library item a name with --name.')
  const { type, properties } = await loadType(client, 'element', options.type.id)
  if (!type.allowedInLibrary) throw new CliError(`A ${type.alias} may not be in the library. To allow it, change the type: umb set document-type ${type.alias} allowedInLibrary:=true`)
  const parent = options.parent && options.parent !== 'root' ? await elementFolder(client, options.parent) : null

  let values: any[] = data.values
  let cultures: Culture[] = [null]
  let live: Culture[] = options.exposed.length ? [null] : []
  if (type.variesByCulture) {
    const only = options.culture !== undefined ? (options.culture ?? options.asked ?? (await client.get('item/language/default')).isoCode) : undefined
    if (only) {
      values = values.map((v) => (properties.find((p) => p.alias === v.alias)?.variesByCulture ? { ...v, culture: only } : v))
      cultures = [only]
      if (live.length) live = [only]
    } else {
      live = options.exposed.filter((c) => c !== null)
      cultures = [...new Set([...values.map((v) => v.culture as Culture), ...live].filter((c) => c))]
      if (!cultures.length) cultures = [options.asked ?? (await client.get('item/language/default')).isoCode]
    }
  }
  // An item from an earlier try can have the id, when the page went back to what it was before.
  let id = options.key
  while (await loadItem(client, id)) id = keyFor(id)
  const body = {
    id,
    documentType: { id: type.id },
    parent: parent && { id: parent.id },
    values: values.map(({ alias, culture, segment, value }) => ({ alias, culture: culture ?? null, segment: segment ?? null, value })),
    variants: cultures.map((culture) => ({ culture, name })),
  }
  const path = `${managementApi}/element`
  client.assertAccess('POST', path)
  const problems = live.length ? await validationNotes(client, catalog, 'element', body, live) : []
  const publish = live.length > 0 && !problems.length
  if (problems.length && options.publish) throw new CliError([`Visitors would lose this block, because its library item cannot be published. Fix this first, or leave out --publish.`, ...problems.slice(1)].join('\n'))
  const discard = async () => {
    const reply = await client.request('PUT', `${path}/${id}/move-to-recycle-bin`, { tolerate: [400, 403, 404] })
    client.note(reply.status === 200 ? `The new library item "${name}" is in the recycle bin, because the page was not saved.` : `The page was not saved, and the new library item "${name}" (${id}) is still there.`)
  }
  return {
    id,
    notes: [
      `Creates the library item "${name}" (${id})${parent ? ` in "${nameOf(parent.item)}"` : ''}${publish ? ', and publishes it so the page can show it' : ' as a draft'}.`,
    ],
    warnings: problems.length ? [...problems.slice(1), `Visitors do not see it until you fix this and run: umb publish ${id}`] : [],
    create: async () => {
      try {
        await client.request('POST', path, { json: body })
      } catch (error) {
        if (error instanceof CliError && error.exitCode === Exit.network) throw new CliError(`${error.message}\nThe page is not changed, but the library item "${name}" (${id}) can have been made. "umb get ${id}" shows it.`, error.exitCode, error)
        throw error
      }
      if (!publish) return
      try {
        await client.request('PUT', `${path}/${id}/publish`, { json: { publishSchedules: live.map((culture) => ({ culture, schedule: null })) } })
      } catch (error) {
        if (!(error instanceof CliError)) throw error
        if (options.publish) {
          await discard()
          throw new CliError(`Umbraco did not publish the new library item, so visitors would lose this block. The page is not changed.\n${error.message}`, error.exitCode, error)
        }
        client.note(`The library item "${name}" is made, but Umbraco did not publish it: ${error.message}\nVisitors do not see it until you run: umb publish ${id}`)
      }
    },
    // An answer that got lost can still mean that the page is saved, and then it needs the item.
    undo: async () => {
      try {
        const page = await client.get(`${options.page.kind}/${options.page.id}`)
        if (JSON.stringify(page.values).includes(id)) client.note(`The page is saved and shows the new library item "${name}" (${id}).`)
        else await discard()
      } catch (error) {
        if (!(error instanceof CliError)) throw error
        client.note(`The new library item "${name}" (${id}) is still there. Look with "umb get ${options.page.id}" whether the page shows it.`)
      }
    },
  }
}

/** The content of a library item as a block on a page holds it, and the languages that show it. */
export function elementCultures(item: LibraryItem, type: ContentType, shared: boolean, culture: Culture, page: any): { values: any[]; cultures: Culture[]; from?: string } {
  const plain = (values: any[]) => values.map(({ alias, culture, segment, value }) => ({ alias, culture: culture ?? null, segment: segment ?? null, value }))
  if (!type.variesByCulture) return { values: plain(item.values), cultures: [null] }
  const has: string[] = item.variants.map((v) => v.culture).filter(Boolean)
  if (!shared) {
    // The list belongs to one language, so the copy gets that one.
    const only = has.find((c) => c === culture) ?? has[0]
    return { values: plain(item.values.filter((v) => !v.culture || v.culture === only)).map((v) => ({ ...v, culture: v.culture && culture })), cultures: [culture], ...(culture && only !== culture ? { from: only } : {}) }
  }
  const live = item.variants.filter((v) => /^Published/.test(v.state ?? '')).map((v) => v.culture as string)
  const all: string[] = page.variants.map((v: any) => v.culture).filter(Boolean)
  return { values: plain(item.values), cultures: [...new Set(live.length ? live : all)] }
}
