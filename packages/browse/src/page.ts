import type { Kind } from '@thebuilder/umbraco-cli'
import { widthOf, wrap } from 'tui'
import { type Named, type Page, type PageValue, type Ref, variantIn } from './site.ts'

export type Tone = 'plain' | 'bold' | 'muted' | 'link' | 'good' | 'warn'
export type Span = [text: string, tone?: Tone]
export interface Line {
  spans: Span[]
  /** What Enter opens. */
  link?: Ref
  /** An address that Enter opens in the person's browser. */
  url?: string
  /** The value of the page this line belongs to, for editing it. */
  field?: PageValue
}

/** The name of something, or undefined while it is not known. An empty name means it cannot be found. */
export type NameOf = (kind: Named, id: string) => string | undefined

const guid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const isObject = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Umbraco content can hold control characters. A terminal must show them, not obey them. */
export const clean = (text: string) => text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')

const states: Record<string, { mark: string; tone: Tone; text: string }> = {
  Published: { mark: '●', tone: 'good', text: 'Published' },
  PublishedPendingChanges: { mark: '◐', tone: 'warn', text: 'Published, with unpublished changes' },
  Draft: { mark: '○', tone: 'muted', text: 'Draft, not published' },
  NotCreated: { mark: '·', tone: 'muted', text: 'Not created in this language' },
}
export const stateOf = (state: string | undefined) => (state === undefined ? undefined : (states[state] ?? { mark: '?', tone: 'muted' as const, text: state }))

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '\u2014', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' }
const decode = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex, decimal, name) => {
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal)
    return name ? (entities[name] ?? all) : code <= 0x10ffff ? String.fromCodePoint(code) : all
  })

/** Rich text as text, one string per paragraph. */
export function readHtml(html: string): string[] {
  return decode(
    html
      .replace(/\s+/g, ' ')
      .replace(/<li\b[^>]*>/gi, '\n• ')
      .replace(/<(br|hr)\b[^>]*>|<\/?(p|h[1-6]|div|ul|ol|table|tr|blockquote|pre|figure)\b[^>]*>/gi, '\n')
      .replace(/<\/t[dh]>/gi, '  ')
      .replace(/<[^>]*>/g, ''),
  )
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && line !== '•')
}

/** The content and media that rich text links to and shows. */
function htmlLinks(html: string): { ref: Ref; image: boolean }[] {
  const links: { ref: Ref; image: boolean }[] = []
  for (const [tag] of html.matchAll(/<(?:a|img)\b[^>]*>/gi)) {
    const local = /\{localLink:([0-9a-f-]{36})\}/i.exec(tag)?.[1]
    const udi = /umb:\/\/(document|media|element)\/([0-9a-f]{32})/i.exec(tag)
    if (local) links.push({ ref: { kind: /type="media"/i.test(tag) ? 'media' : 'document', id: local }, image: false })
    else if (udi) links.push({ ref: { kind: udi[1]!.toLowerCase() as Kind, id: udi[2]!.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5') }, image: /^<img/i.test(tag) })
  }
  return links
}

interface Field {
  alias: string
  editorAlias?: string
  value: unknown
}

/** Lines before wrapping. `continued` is the label of a wrapped line's first row only. */
class Writer {
  readonly lines: Line[] = []
  readonly #width: number
  readonly #name: NameOf

  constructor(width: number, name: NameOf) {
    this.#width = Math.max(10, width)
    this.#name = name
  }

  text(before: Span[], indent: number, text: string, tone?: Tone, open: Pick<Line, 'link' | 'url'> = {}) {
    const used = before.reduce((sum, [t]) => sum + widthOf(t), 0)
    for (const [i, row] of clean(text).split('\n').flatMap((part) => wrap(part, Math.max(8, this.#width - Math.max(used, indent)))).entries()) {
      this.lines.push({ spans: [...(i === 0 ? before : [[' '.repeat(indent)] as Span]), [row, tone]], ...open })
    }
  }

  /** The fields of a page or a block: the alias once, and the value beside it. */
  fields(fields: Field[], indent: number, done?: (field: Field, lines: Line[]) => void) {
    const column = Math.min(18, Math.max(0, ...fields.map((f) => widthOf(clean(f.alias))))) + 2
    for (const field of fields) {
      const alias = clean(field.alias)
      const start = this.lines.length
      const at = indent + column
      if (widthOf(alias) + 2 > column) {
        this.lines.push({ spans: [[`${' '.repeat(indent)}${alias}`, 'muted']] })
        this.value(field.value, field.editorAlias, at)
        done?.(field, this.lines.slice(start))
        continue
      }
      this.value(field.value, field.editorAlias, at)
      const first = this.lines[start]
      const label: Span[] = [[' '.repeat(indent)], [alias.padEnd(column), 'muted']]
      // The value starts on the alias's line: its first span is only the indent.
      if (first) first.spans.splice(0, 1, ...label)
      done?.(field, this.lines.slice(start))
    }
  }

  reference(kind: Kind, id: string, at: number, options: { image?: boolean; text?: string; after?: string } = {}) {
    const name = this.#name(kind, id)
    const label = options.text || (name === '' ? `${id} (not found)` : (name ?? '...'))
    const gone = name === ''
    this.text([[' '.repeat(at)], [options.image ? '▣ ' : '→ ', gone ? 'muted' : 'link']], at + 2, label + (options.after ?? ''), gone ? 'muted' : undefined, gone ? {} : { link: { kind, id } })
  }

  plain(text: string, at: number, tone?: Tone) {
    this.text([[' '.repeat(at)]], at, text, tone)
  }

  /** An address, on this site when it is only a path. */
  address(url: string, at: number, name?: string) {
    this.text([[' '.repeat(at)]], at, [name, url].filter(Boolean).join('  '), 'link', { url })
  }

  value(value: unknown, editor: string | undefined, at: number) {
    if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) return this.plain('empty', at, 'muted')
    if (typeof value === 'boolean') return this.plain(value ? 'Yes' : 'No', at)
    if (typeof value === 'number') return this.plain(String(value), at)
    const picked: Kind | undefined = /picker/i.test(editor ?? '') && !/member|user|color|date|icon/i.test(editor!) ? (/media/i.test(editor!) ? 'media' : /element/i.test(editor!) ? 'element' : 'document') : undefined
    if (typeof value === 'string') return picked && guid.test(value) ? this.reference(picked, value, at) : this.plain(value, at)
    if (Array.isArray(value)) {
      if (value.every((v) => typeof v !== 'object' && !(picked && guid.test(String(v))))) return this.plain(value.join(', '), at)
      for (const item of value) this.value(item, editor, at)
      return
    }
    const object = value as Record<string, any>
    if (typeof object.markup === 'string') return this.#richText(object, at)
    if (Array.isArray(object.contentData) && isObject(object.layout)) return this.#blocks(object, at)
    if (typeof object.mediaKey === 'string') return this.reference('media', object.mediaKey, at, { image: object.mediaTypeAlias === 'Image' })
    if (typeof object.unique === 'string' && ['document', 'media', 'element', undefined].includes(object.type)) {
      return this.reference(object.type ?? picked ?? 'document', object.unique, at, { text: object.name, after: object.queryString && `  ${object.queryString}` })
    }
    if (typeof object.url === 'string') return this.address(object.url + (object.queryString ?? ''), at, object.name)
    if (typeof object.date === 'string' && 'timeZone' in object) return this.plain([object.date.replace('T', ' '), object.timeZone].filter(Boolean).join('  '), at)
    if (typeof object.src === 'string') return this.address(object.src, at)
    for (const [key, inner] of Object.entries(object)) if (inner !== null) this.plain(`${key}: ${typeof inner === 'object' ? JSON.stringify(inner) : inner}`, at)
  }

  #richText(value: Record<string, any>, at: number) {
    const paragraphs = readHtml(value.markup)
    const links = htmlLinks(value.markup)
    const blocks = isObject(value.blocks) && value.blocks.contentData?.length
    if (!paragraphs.length && !links.length && !blocks) return this.plain('empty', at, 'muted')
    for (const paragraph of paragraphs) this.plain(paragraph, at)
    for (const { ref, image } of links) this.reference(ref.kind, ref.id, at, { image })
    if (blocks) this.#blocks(value.blocks, at)
  }

  /** Blocks in the order and nesting of their layout, which is the order an editor sees. */
  #blocks(value: Record<string, any>, at: number) {
    const start = this.lines.length
    const walk = (items: any[], indent: number) => {
      for (const item of items) {
        const block = value.contentData.find((b: any) => b.key === item.contentKey)
        // A block can also be an element from the library, which has no content of its own here.
        if (!block && item.contentKey) this.reference('element', item.contentKey, indent)
        else if (block) {
          const type = this.#name('document-type', block.contentTypeKey)
          this.lines.push({ spans: [[' '.repeat(indent)], [`■ ${clean(type || 'Block')}`, 'bold']] })
          this.fields(block.values, indent + 2)
        }
        for (const area of item.areas ?? []) walk(area.items ?? [], indent + 2)
      }
    }
    for (const items of Object.values<any>(value.layout)) if (Array.isArray(items)) walk(items, at)
    if (this.lines.length === start) this.plain('empty', at, 'muted')
  }
}

const mine = (culture: string | null) => (value: { culture: string | null; segment: string | null }) => !value.segment && (!value.culture || value.culture === culture)

/** A page as lines of at most `width` columns. */
export function renderPage(page: Page, options: { width: number; culture: string | null; name: NameOf }): Line[] {
  const { culture } = options
  const variant = variantIn(page.variants, culture)
  const writer = new Writer(options.width, options.name)
  const state = stateOf(variant?.state)
  const url = page.urls.find((u) => !u.culture || u.culture === (variant?.culture ?? culture)) ?? page.urls[0]
  const type = options.name(page.kind === 'media' ? 'media-type' : 'document-type', page.typeId)
  writer.text([], 0, variant?.name ?? '', 'bold')
  if (page.isTrashed) writer.text([], 0, 'In the recycle bin', 'warn')
  if (state) writer.text([[`${state.mark} `, state.tone]], 2, state.text, state.tone)
  writer.text([], 0, [type, url?.url].filter(Boolean).join('  '), 'muted', { url: url?.url })
  writer.text([], 0, page.id, 'muted')
  writer.lines.push({ spans: [] })
  const shown = variant?.culture ?? culture
  const values: PageValue[] = page.values.filter(mine(shown))
  // Umbraco leaves out what was never filled in.
  for (const { alias, variesByCulture } of page.properties ?? []) {
    if (!values.some((v) => v.alias === alias)) values.push({ alias, culture: variesByCulture ? shown : null, segment: null, value: null })
  }
  // The order of the type, because Umbraco can give the values in another one after each save.
  const order = page.properties?.map((p) => p.alias) ?? []
  const place = (value: PageValue) => (order.includes(value.alias) ? order.indexOf(value.alias) : order.length)
  values.sort((a, b) => place(a) - place(b))
  if (values.length) {
    writer.fields(values, 0, (field, lines) => {
      for (const line of lines) line.field = field as PageValue
    })
  }
  else writer.text([], 0, 'No values yet.', 'muted')
  return writer.lines
}
