import { allows, CliError, editorUrl, type Kind, PlanChanged, type ProjectSite } from '@thebuilder/umbraco-cli'
import { type AppOptions, center, drawBox, type Frame, Input, type Key, matchesShortcut, mergeStyles, paint, type Rect, split, type StyleInput, text, Textarea, truncate, widthOf, wrap } from 'tui'
import { type Editor, editorFor } from './editors.ts'
import { clean, type Line, renderPage, stateOf, type Tone } from './page.ts'
import { type Change, isReference, type Named, type Page, type PageValue, type Proposal, type Ref, type Result, pageSize, type Site, type TreeItem, type Variant, variantIn } from './site.ts'

interface Node extends TreeItem {
  depth: number
  parent?: Node
  open: boolean
  children?: Branch
}

/** A list in the tree. It has its full length from the first answer on, and its parts are read when they come on screen. */
interface Branch {
  parent?: Node
  /** By position. Empty where nothing is read yet, or where Umbraco left an item out. */
  nodes: (Node | undefined)[]
  /** The parts that are read or on their way, by number. */
  parts: Map<number, Promise<void>>
  done: Set<number>
  /** The parts that could not be read. Enter tries again. */
  failed: Set<number>
}

type Row = { node: Node } | { gap: Branch; part: number; depth: number }

export interface Host {
  title: string
  open: (url: string) => Promise<boolean>
  /** Copies in the system's own way. False leaves it to the terminal. */
  copy: (text: string) => boolean
  exit: () => void
  /** Draws again after something was read. */
  redraw: () => void
  /** The sites in umb.json. */
  sites: () => ProjectSite[]
  /** Signs in to another site. What it gives shows that site instead of this one. */
  connect: (name: string) => Promise<() => void>
}

const titles: Record<Kind, string> = { document: 'Content', media: 'Media', element: 'Library' }
const nouns: Record<Kind, string> = { document: 'content', media: 'media', element: 'library' }

const help: [string, string][] = [
  ['↑ ↓', 'move, or scroll the page'],
  ['→ ←', 'open and close, or go to the page and back'],
  ['enter', 'go to the page, or follow the link you are on'],
  ['e', 'edit the value you are on'],
  ['p', 'publish the page'],
  ['backspace', 'back to where you were'],
  ['s', 'search, or paste an address or an id (also / and ctrl+k)'],
  ['m', 'switch between content, media and library'],
  ['l', 'next language'],
  ['o', 'open it in the backoffice'],
  ['c', 'copy its id'],
  ['u', 'use another site, until you quit'],
  ['r', 'read it all again'],
  ['q', 'quit'],
]

/** The browser: its state, how it draws, and what each key does. */
export function createBrowser(site: Site, host: Host): Pick<AppOptions, 'view' | 'keys'> & { idle: () => Promise<void> } {
  const kinds = site.kinds
  let kind: Kind = kinds[0] ?? 'document'
  let trees: Partial<Record<Kind, Branch>> = {}
  let selected = 0
  let treeTop = 0
  let focus: 'tree' | 'page' = 'tree'
  let shown: Ref | undefined
  let page: Page | undefined
  let pageError = ''
  let line = 0
  let pageTop = 0
  /** The value to stay on when the page is drawn again after a change. */
  let stay: string | undefined
  let pageRows = 10
  let treeRows = 10
  let lines: Line[] = []
  let history: Ref[] = []
  /** What was opened, not only passed in the tree. The last one is first. */
  let recent: Ref[] = []
  let culture: string | null = null
  let cultures: string[] = []
  let message = ''
  let helping = false
  interface Search {
    query: string
    results: Result[]
    /** How many there are of each kind. The list has the first ones. */
    totals: Partial<Record<Kind, number>>
    selected: number
    top: number
    state: 'busy' | 'done'
    /** Enter came before the results did, or an address was pasted: go to the first one. */
    go: boolean
  }
  let search: Search | undefined
  /** A change on its way: typed or picked, then shown as old and new, then sent. */
  interface Edit {
    ref: Ref
    title: string
    /** Missing for publishing, which has nothing to type. */
    input?: { field: PageValue; editor: Editor; text: string; at: number; chosen: number[] }
    change?: Change
    proposal?: Proposal
    step: 'input' | 'busy' | 'confirm'
    note: string
    top: number
  }
  let edit: Edit | undefined

  /** The list of sites, while a person picks one or waits for it. */
  interface Switch {
    sites: ProjectSite[]
    at: number
    busy: boolean
    note: string
  }
  let switching: Switch | undefined

  // A page and a search each wait for their own pause, so that one does not call off the other.
  const timers: { page?: NodeJS.Timeout; search?: NodeJS.Timeout; tree?: NodeJS.Timeout } = {}
  const running = new Set<Promise<void>>()
  /** Runs something in the background and shows its error, if any. */
  const start = (work: () => Promise<void>) => {
    const run: Promise<void> = work()
      .catch((error: unknown) => {
        if (!(error instanceof CliError)) throw error
        message = error.message.split('\n').join(' ')
      })
      .finally(() => {
        running.delete(run)
        host.redraw()
      })
    running.add(run)
  }
  /** Waits for a pause in the keys, so holding an arrow does not ask for every page it passes. */
  const soon = (what: keyof typeof timers, ms: number, work: () => Promise<void>) => {
    clearTimeout(timers[what])
    timers[what] = setTimeout(() => {
      timers[what] = undefined
      start(work)
    }, ms)
  }

  const learnCultures = (variants: { culture: string | null }[]) => {
    for (const v of variants) if (v.culture && !cultures.includes(v.culture)) cultures.push(v.culture)
    culture ??= cultures[0] ?? null
  }

  const newBranch = (parent?: Node): Branch => ({ parent, nodes: [], parts: new Map(), done: new Set(), failed: new Set() })

  /** Reads one part of a list, once. */
  function read(of: Kind, branch: Branch, part: number): Promise<void> {
    const known = branch.parts.get(part)
    if (known) return known
    branch.failed.delete(part)
    const run = (async () => {
      const { items, total } = await site.children(of, branch.parent?.id, part * pageSize)
      // The rows below move when a list gets its length, so stay on the same item and not on the same row.
      const row = rows()[selected]
      branch.nodes.length = total
      branch.done.add(part)
      for (const [i, item] of items.entries()) {
        // The list can have moved since another part was read.
        if (part * pageSize + i >= total || branch.nodes.some((n) => n?.id === item.id)) continue
        learnCultures(item.variants)
        branch.nodes[part * pageSize + i] = { ...item, depth: branch.parent ? branch.parent.depth + 1 : 0, parent: branch.parent, open: false }
      }
      if (row && 'node' in row) selected = Math.max(0, rows().findIndex((r) => 'node' in r && r.node === row.node))
      else if (row && !shown) select(selected, 0)
    })()
    branch.parts.set(part, run)
    run.catch(() => {
      branch.parts.delete(part)
      branch.failed.add(part)
    })
    return run
  }

  async function expand(node: Node) {
    node.open = true
    node.children ??= newBranch(node)
    try {
      await read(node.kind, node.children, 0)
    } catch (error) {
      node.open = false
      node.children = undefined
      throw error
    }
  }

  function rows(): Row[] {
    const list: Row[] = []
    const walk = (branch: Branch) => {
      const depth = branch.parent ? branch.parent.depth + 1 : 0
      if (!branch.done.size) list.push({ gap: branch, part: 0, depth })
      for (let i = 0; i < branch.nodes.length; i++) {
        const node = branch.nodes[i]
        const part = Math.floor(i / pageSize)
        if (node) {
          list.push({ node })
          if (node.open && node.children) walk(node.children)
        } else if (!branch.done.has(part)) list.push({ gap: branch, part, depth })
      }
    }
    const root = trees[kind]
    if (root?.done.size) walk(root)
    return list
  }

  /** What the last pause in moving through the tree waits to read. */
  let waiting = ''
  /** Reads the parts of long lists that are on screen, once the tree stands still. */
  function fill(visible: Row[]) {
    const wanted = new Map<string, { gap: Branch; part: number }>()
    for (const row of visible) if ('gap' in row && !row.gap.parts.has(row.part) && !row.gap.failed.has(row.part)) wanted.set(`${row.gap.parent?.id}/${row.part}`, row)
    const key = [...wanted.keys()].join()
    if (key === waiting) return
    waiting = key
    clearTimeout(timers.tree)
    timers.tree = undefined
    const of = kind
    if (key) {
      soon('tree', 60, async () => {
        waiting = ''
        await Promise.all([...wanted.values()].map(({ gap, part }) => read(of, gap, part)))
      })
    }
  }

  async function loadTree() {
    const of = kind
    if (trees[of]) return
    const branch = newBranch()
    await read(of, branch, 0)
    trees[of] = branch
    if (kind === of && !shown) select(0, 0)
    host.redraw()
    // The first root is almost always the site itself, so show what is in it.
    if (branch.nodes[0]?.hasChildren) await expand(branch.nodes[0])
  }

  /** Looks up the names a page shows. Another language can show others. */
  async function loadNames(of: Page) {
    const wanted: { kind: Named; id: string }[] = []
    renderPage(of, { width: 80, culture, name: (kind, id) => void wanted.push({ kind, id }) })
    await site.loadNames(wanted)
  }

  async function readPage(ref: Ref) {
    const same = () => shown?.id === ref.id
    try {
      const read = await site.page(ref)
      if (!same()) return
      learnCultures(read.variants)
      try {
        read.properties = await site.properties(read)
      } catch (error) {
        // Without them the page still shows what it has.
        if (!(error instanceof CliError)) throw error
      }
      if (!same()) return
      page = read
      host.redraw()
      await loadNames(read)
    } catch (error) {
      if (!(error instanceof CliError)) throw error
      if (same()) pageError = error.message
    }
  }

  /** Shows a page. The names in it follow a moment later. */
  function show(ref: Ref | undefined, wait: number) {
    if (ref?.id === shown?.id) return
    shown = ref
    page = undefined
    pageError = ''
    line = pageTop = 0
    clearTimeout(timers.page)
    if (ref) soon('page', wait, () => readPage(ref))
  }

  function select(index: number, wait = 120) {
    const list = rows()
    selected = Math.max(0, Math.min(list.length - 1, index))
    const row = list[selected]
    show(row && 'node' in row && !row.node.isFolder ? { kind: row.node.kind, id: row.node.id } : undefined, wait)
  }

  function visit(ref: Ref) {
    recent = [ref, ...recent.filter((r) => r.id !== ref.id)].slice(0, 11)
    focus = 'page'
  }

  /** Goes to an item from a link or a search result, and opens the tree down to it. */
  function go(ref: Ref, options: { back?: boolean } = {}) {
    if (!options.back && shown) history.push(shown)
    if (kinds.includes(ref.kind)) kind = ref.kind
    search = undefined
    visit(ref)
    show(ref, 0)
    start(async () => {
      await loadTree()
      const path = [...(await site.ancestors(ref)), ref.id]
      let branch = trees[ref.kind]
      let node: Node | undefined
      for (const id of path) {
        const here = () => branch?.nodes.find((n) => n?.id === id)
        if (branch && !here()) {
          const at = await site.position({ kind: ref.kind, id })
          if (at !== undefined) await read(ref.kind, branch, Math.floor(at / pageSize))
        }
        node = here()
        if (!node) return
        if (id !== ref.id) await expand(node)
        branch = node.children
      }
      if (shown?.id === ref.id) selected = rows().findIndex((r) => 'node' in r && r.node === node)
    })
  }

  function reload() {
    const ref = shown
    trees = {}
    site.forget()
    shown = undefined
    selected = treeTop = 0
    message = ''
    if (ref) {
      const back = focus
      go(ref, { back: true })
      focus = back
    } else start(loadTree)
  }

  function openInBackoffice() {
    if (!shown) return
    const url = editorUrl(site.client, shown.kind, shown.id)
    start(async () => {
      message = (await host.open(url)) ? '' : url
    })
  }

  /** Opens an address from the content. That is untrusted, so only the web, and never a file or another program. */
  function openAddress(address: string) {
    const url = URL.canParse(address, site.client.site.origin) ? new URL(address, site.client.site.origin) : undefined
    if (!url || !/^https?:$/.test(url.protocol)) {
      message = `Only web addresses open from here, not ${address}`
      return
    }
    start(async () => {
      message = (await host.open(url.href)) ? '' : url.href
    })
  }

  // Changing.

  /** Says why nothing can be changed here, or false when it can. */
  function locked(): boolean {
    const { access, name } = site.client.site
    if (page?.isTrashed) message = 'It is in the recycle bin.'
    else if (!allows(access, 'write')) message = `${name} is read-only for you here. "umb access write --site ${name}" changes that.`
    else return false
    return true
  }

  function editValue() {
    const read = page
    if (!read || !shown) return
    const ref = shown
    if (focus === 'tree') {
      visit(ref)
      line = Math.max(0, lines.findIndex((l) => l.field))
      return
    }
    const field = lines[line]?.field
    if (!field) message = 'Go to a value first.'
    else if (!locked()) {
      start(async () => {
        const property = (await site.properties(read)).find((p) => p.alias === field.alias)
        const editor = property && editorFor(await site.dataType(property.dataType.id))
        if (shown?.id !== ref.id || edit) return
        const text = editor?.type === 'text' ? editor.toText(field.value) : ''
        // What a terminal cannot show would be lost without anybody seeing it.
        if (!property || !editor || clean(text) !== text) {
          message = `${field.alias} needs the backoffice. Press o to open it there.`
          return
        }
        const chosen = editor.type === 'choice' ? editor.chosen(field.value) : []
        edit = { ref, title: `${property.name}${field.culture ? `, ${field.culture}` : ''}`, input: { field, editor, text, at: chosen[0] ?? 0, chosen }, step: 'input', note: '', top: 0 }
      })
    }
  }

  function publishPage() {
    if (!page || !shown || locked()) return
    const variant = variantIn(page.variants, culture)
    if (shown.kind === 'media') message = 'Media has no drafts, so there is nothing to publish.'
    else if (variant?.state === 'Published') message = 'There is nothing new to publish.'
    else {
      edit = { ref: shown, title: `Publish ${nameIn(page.variants)}${variant?.culture ? `, ${variant.culture}` : ''}`, change: { publish: variant?.culture ?? null }, step: 'busy', note: '', top: 0 }
      propose(edit)
    }
  }

  /** Runs a step of the edit. What goes wrong is said in its box, not below the page. */
  function step(current: Edit, work: () => Promise<void>) {
    current.step = 'busy'
    start(async () => {
      try {
        await work()
      } catch (error) {
        if (!(error instanceof CliError)) throw error
        current.step = current.input ? 'input' : 'confirm'
        current.proposal = undefined
        current.note = error.message
      }
    })
  }

  function propose(current: Edit, note = '') {
    step(current, async () => {
      const proposal = await site.propose(current.ref, current.change!)
      if (edit !== current) return
      if (!proposal) {
        edit = undefined
        message = 'Nothing to change.'
        return
      }
      Object.assign(current, { proposal, step: 'confirm', note, top: 0 })
    })
  }

  function submit(current: Edit) {
    const { field, editor, text, chosen } = current.input!
    // The same text can stand for a value that is written in another way, so that is no change.
    if (editor.type === 'text' && text === editor.toText(field.value)) {
      edit = undefined
      return
    }
    const read = editor.type === 'text' ? editor.read(text) : { value: editor.read(chosen) }
    if ('wrong' in read) current.note = read.wrong
    else {
      current.change = { field, value: read.value }
      propose(current)
    }
  }

  function accept(current: Edit) {
    const { proposal, change, ref } = current
    if (!proposal || !change) return
    step(current, async () => {
      try {
        await site.accept(ref, change, proposal)
        edit = undefined
        message = 'publish' in change ? 'Published.' : ref.kind === 'media' ? 'Saved.' : 'Saved as a draft. Press p to publish it.'
      } catch (error) {
        if (!(error instanceof PlanChanged)) throw error
        return propose(current, 'It changed in Umbraco in the meantime. This is what would happen now.')
      } finally {
        await readAgain(ref)
      }
    })
  }

  /** Shows an item as it is after a change, and its state in the tree. */
  async function readAgain(ref: Ref) {
    const read = await site.page(ref)
    const update = (branch: Branch | undefined) => {
      for (const node of branch?.nodes ?? []) {
        if (node?.id === ref.id) node.variants = read.variants
        update(node?.children)
      }
    }
    update(trees[ref.kind])
    if (shown?.id !== ref.id) return
    read.properties = page?.properties
    page = read
    stay = lines[line]?.field?.alias
  }

  function openSites() {
    const sites = host.sites()
    const at = sites.findIndex((s) => s.name === site.client.site.name)
    if (sites.some((_, i) => i !== at)) switching = { sites, at: Math.max(0, at), busy: false, note: '' }
    else message = 'umb.json has no other site. "umb login" adds one.'
  }

  function siteKey(key: Key): boolean {
    const current = switching!
    if (key.name === 'escape') switching = undefined
    else if (current.busy) return true
    else if (key.name === 'up' || key.name === 'down') current.at = Math.max(0, Math.min(current.sites.length - 1, current.at + (key.name === 'up' ? -1 : 1)))
    else if (key.name === 'enter') {
      const { name } = current.sites[current.at]!
      if (name === site.client.site.name) {
        switching = undefined
        return true
      }
      Object.assign(current, { busy: true, note: '' })
      start(async () => {
        try {
          const enter = await host.connect(name)
          // Escape in the meantime means staying here.
          if (switching === current) enter()
        } catch (error) {
          if (!(error instanceof CliError)) throw error
          Object.assign(current, { busy: false, note: error.message })
        }
      })
    }
    return true
  }

  function editKey(key: Key): boolean {
    const current = edit!
    if (current.step === 'busy') return true
    if (key.name === 'escape') {
      if (current.step === 'confirm' && current.input) Object.assign(current, { step: 'input', note: '' })
      else edit = undefined
      return true
    }
    if (current.step === 'confirm') {
      if (key.name === 'enter') accept(current)
      else if (key.name === 'up') current.top--
      else if (key.name === 'down') current.top++
      return true
    }
    const { editor, at, chosen } = current.input!
    // Text goes to the field itself.
    if (editor.type === 'text') return false
    if (key.name === 'enter') submit(current)
    else if (key.name === 'up' || key.name === 'down') {
      const next = Math.max(0, Math.min(editor.options.length - 1, at + (key.name === 'up' ? -1 : 1)))
      Object.assign(current.input!, { at: next, ...(editor.several ? {} : { chosen: [next] }) })
    } else if (key.base === 'space' && editor.several) current.input!.chosen = chosen.includes(at) ? chosen.filter((i) => i !== at) : [...chosen, at].toSorted((a, b) => a - b)
    return true
  }

  function treeKey(key: Key): boolean {
    const list = rows()
    const row = list[selected]
    const node = row && 'node' in row ? row.node : undefined
    if (key.name === 'up') select(selected - 1)
    else if (key.name === 'down') select(selected + 1)
    else if (key.name === 'pageup') select(selected - treeRows)
    else if (key.name === 'pagedown') select(selected + treeRows)
    else if (key.name === 'home') select(0)
    else if (key.name === 'end') select(list.length - 1)
    else if (row && 'gap' in row && (key.name === 'enter' || key.name === 'right')) start(() => read(kind, row.gap, row.part))
    else if (key.name === 'right' && node?.hasChildren && !node.open) start(() => expand(node))
    else if (key.name === 'left' && node?.open) node.open = false
    else if (key.name === 'left') {
      const parent = node ? node.parent : row && 'gap' in row ? row.gap.parent : undefined
      if (parent) select(list.findIndex((r) => 'node' in r && r.node === parent))
    } else if (key.name === 'enter' || key.name === 'right' || key.name === 'tab') {
      if (shown) visit(shown)
    } else return false
    return true
  }

  function pageKey(key: Key): boolean {
    const move = (to: number) => (line = Math.max(0, Math.min(lines.length - 1, to)))
    if (key.name === 'up') move(line - 1)
    else if (key.name === 'down') move(line + 1)
    else if (key.name === 'pageup') move(line - pageRows)
    else if (key.name === 'pagedown' || key.base === 'space') move(line + pageRows)
    else if (key.name === 'home') move(0)
    else if (key.name === 'end') move(lines.length - 1)
    else if (key.name === 'enter') {
      const link = lines[line]?.link
      const url = lines[line]?.url
      if (link) go(link)
      else if (url) openAddress(url)
    } else if (key.name === 'left' || key.name === 'escape' || key.name === 'tab') focus = 'tree'
    else return false
    return true
  }

  function searchKey(key: Key): boolean {
    if (!search) return false
    const move = (to: number) => (search!.selected = Math.max(0, Math.min(search!.results.length - 1, to)))
    if (key.name === 'escape') search = undefined
    else if (key.name === 'up') move(search.selected - 1)
    else if (key.name === 'down') move(search.selected + 1)
    else return false
    return true
  }

  /** Searches, or lists what was opened before when there is nothing to search for. */
  function setQuery(query: string, options: { pasted?: boolean; wait?: number } = {}) {
    const current: Search = (search ??= { query, results: [], totals: {}, selected: 0, top: 0, state: 'busy', go: false })
    const words = query.trim()
    Object.assign(current, { query, state: 'busy', go: options.pasted === true && isReference(words) })
    soon('search', options.wait ?? 200, async () => {
      const stale = () => search !== current || current.query !== query
      try {
        const { results, totals } = words ? await site.search(words) : { results: await site.describe(recent.filter((r) => r.id !== shown?.id)), totals: {} }
        if (stale()) return
        Object.assign(current, { results, totals, selected: 0, top: 0, state: 'done' })
        if (current.go && results[0]) go(results[0])
      } catch (error) {
        if (!stale()) Object.assign(current, { results: [], state: 'done' })
        throw error
      }
    })
  }

  const nextKind = () => kinds[(kinds.indexOf(kind) + 1) % kinds.length] ?? kind

  function keys(key: Key, frame: Frame): boolean {
    if (edit && key.name !== 'mouse' && key.name !== 'reply') return editKey(key)
    if (switching && key.name !== 'mouse' && key.name !== 'reply') return siteKey(key)
    if (key.name === 'paste' && !search && isReference(key.text.trim())) {
      setQuery(key.text.trim(), { pasted: true, wait: 0 })
      return true
    }
    if (key.name === 'mouse' || key.name === 'paste' || key.name === 'reply') return false
    message = ''
    if (helping) {
      helping = false
      return true
    }
    if (search) return searchKey(key)
    if (matchesShortcut(key, 'q')) host.exit()
    else if (key.text === '?') helping = true
    else if (key.text === '/' || matchesShortcut(key, 's') || matchesShortcut(key, 'ctrl+k')) setQuery('', { wait: 0 })
    else if (matchesShortcut(key, 'o')) openInBackoffice()
    else if (matchesShortcut(key, 'e')) editValue()
    else if (matchesShortcut(key, 'p')) publishPage()
    else if (matchesShortcut(key, 'u')) openSites()
    else if (matchesShortcut(key, 'c')) {
      if (shown) {
        if (!host.copy(shown.id)) frame.copy(shown.id)
        message = `Copied ${shown.id}`
      }
    } else if (matchesShortcut(key, 'r')) reload()
    else if (matchesShortcut(key, 'l')) {
      if (cultures.length > 1) culture = cultures[(cultures.indexOf(culture ?? '') + 1) % cultures.length]!
      const read = page
      if (read) start(() => loadNames(read))
    } else if (matchesShortcut(key, 'm')) {
      kind = nextKind()
      focus = 'tree'
      selected = treeTop = 0
      shown = undefined
      page = undefined
      if (trees[kind]) select(0, 0)
      else start(loadTree)
    } else if (key.name === 'backspace') {
      const last = history.pop()
      if (last) go(last, { back: true })
    } else return focus === 'tree' ? treeKey(key) : pageKey(key)
    return true
  }

  // Drawing.

  const styleOf = (frame: Frame, tone: Tone = 'plain'): StyleInput =>
    ({ plain: {}, bold: { bold: true }, muted: frame.theme.muted, link: { fg: 6 }, good: { fg: 2 }, warn: { fg: 3 } })[tone]

  /** Writes spans on one row and cuts them at its end. A marked row is inverted, whatever the terminal's colours. */
  function draw(frame: Frame, rect: Rect, y: number, spans: [string, Tone?][], mark?: 'on' | 'off') {
    if (y >= rect.y + rect.rows) return
    const under: StyleInput = mark === 'on' ? { inverse: true } : mark === 'off' ? { bold: true } : {}
    if (mark === 'on') paint(frame, { ...rect, y, rows: 1 }, under)
    let x = rect.x
    const end = rect.x + rect.columns
    for (const [value, tone] of spans) {
      if (x >= end) return
      x = text(frame, x, y, truncate(value, end - x), mark === 'on' ? { ...under, bold: tone === 'bold' } : mergeStyles(styleOf(frame, tone), under))
    }
  }

  const nameIn = (variants: Variant[]) => clean(variantIn(variants, culture)?.name ?? '').replace(/\n/g, ' ')

  const keepInView = (index: number, top: number, count: number, total: number) => Math.max(0, Math.min(Math.max(Math.min(top, index), index - count + 1), Math.max(0, total - count)))

  function drawTree(frame: Frame, rect: Rect) {
    treeRows = rect.rows
    const list = rows()
    if (!list.length) return draw(frame, rect, rect.y, [[trees[kind] ? `There is no ${nouns[kind]} here.` : 'Reading...', 'muted']])
    treeTop = keepInView(selected, treeTop, rect.rows, list.length)
    const visible = list.slice(treeTop, treeTop + rect.rows)
    fill(visible)
    for (const [i, row] of visible.entries()) {
      const mark = treeTop + i === selected ? (focus === 'tree' && !search ? 'on' : 'off') : undefined
      if ('gap' in row) {
        draw(frame, rect, rect.y + i, [[`${'  '.repeat(row.depth)}  ${row.gap.failed.has(row.part) ? 'Not read. Enter tries again.' : '…'}`, 'muted']], mark)
        continue
      }
      const { node } = row
      const variant = variantIn(node.variants, culture)
      const state = stateOf(variant?.state)
      const name = `${'  '.repeat(node.depth)}${node.hasChildren ? (node.open ? '▾' : '▸') : ' '} ${nameIn(node.variants)}`
      const room = rect.columns - 2
      const short = truncate(name, room)
      draw(frame, rect, rect.y + i, [[short + ' '.repeat(Math.max(0, room - widthOf(short)))], [' '], [state?.mark ?? ' ', state?.tone]], mark)
    }
  }

  function drawPage(frame: Frame, rect: Rect) {
    pageRows = rect.rows
    if (pageError) lines = pageError.split('\n').flatMap((l) => wrap(clean(l), rect.columns)).map((l): Line => ({ spans: [[l, 'warn']] }))
    else if (page) lines = renderPage(page, { width: rect.columns, culture, name: (of, id) => site.name(of, id, culture) })
    else lines = [{ spans: [[shown || running.size ? 'Reading...' : '', 'muted']] }]
    const at = stay === undefined ? -1 : lines.findIndex((l) => l.field?.alias === stay)
    stay = undefined
    line = Math.min(at < 0 ? line : at, lines.length - 1)
    pageTop = keepInView(line, pageTop, rect.rows, lines.length)
    for (const [i, l] of lines.slice(pageTop, pageTop + rect.rows).entries()) draw(frame, rect, rect.y + i, l.spans, focus === 'page' && pageTop + i === line ? 'on' : undefined)
  }

  function drawSearch(frame: Frame, rect: Rect) {
    const current = search!
    const [top, , list] = split(rect, 'rows', [1, 1, -1]) as [Rect, Rect, Rect]
    text(frame, top.x, top.y, '› ', styleOf(frame, 'link'))
    Input.Root(
      frame,
      {
        id: 'search',
        label: 'Search',
        value: current.query,
        placeholder: 'A name, an address or an id',
        onValueChange: (query, details) => setQuery(query, { pasted: details.source === 'paste' }),
        onSubmit: () => {
          const result = current.results[current.selected]
          if (current.state === 'busy') current.go = true
          else if (result) go(result)
        },
      },
      (root) => Input.Field(root, { ...top, x: top.x + 2, columns: Math.max(1, top.columns - 2) }),
    )
    if (!current.results.length) {
      const words = current.query.trim()
      const nothing = isReference(words) ? 'Nothing there. An address only finds what is published.' : 'Nothing found. Umbraco can take a moment to index new content.'
      const note = !words ? '' : current.state === 'busy' ? 'Searching...' : nothing
      return draw(frame, list, list.y, [[note, 'muted']])
    }
    const titleOf = (of: Kind) => {
      const listed = current.results.filter((r) => r.kind === of).length
      const total = current.totals[of] ?? listed
      return total > listed ? `${titles[of]}, the first ${listed} of ${total}` : titles[of]
    }
    const display: ({ title: string } | { result: Result; index: number })[] = []
    for (const [index, result] of current.results.entries()) {
      if (!current.query.trim() ? index === 0 : current.results[index - 1]?.kind !== result.kind) display.push({ title: current.query.trim() ? titleOf(result.kind) : 'Recent' })
      display.push({ result, index })
    }
    const at = display.findIndex((d) => 'index' in d && d.index === current.selected)
    current.top = keepInView(at, Math.min(current.top, at - 1), list.rows, display.length)
    for (const [i, d] of display.slice(current.top, current.top + list.rows).entries()) {
      if ('title' in d) draw(frame, list, list.y + i, [[d.title, 'muted']])
      else {
        const { variants, path, isTrashed } = d.result
        const state = stateOf(variantIn(variants, culture)?.state)
        const room = list.columns - 2
        const name = truncate(`  ${nameIn(variants)}`, room)
        const where = truncate(`  ${isTrashed ? 'Recycle bin' : path.map(nameIn).join(' / ')}`, room - widthOf(name))
        draw(frame, list, list.y + i, [[name], [where, 'muted'], [' '.repeat(Math.max(0, room - widthOf(name) - widthOf(where)) + 1)], [state?.mark ?? ' ', state?.tone]], d.index === current.selected ? 'on' : undefined)
      }
    }
  }

  /** A value that was never filled in comes with its alias and culture around it. */
  const onlyValue = (detail: string) => {
    try {
      const { value } = JSON.parse(/^  \+ (\{"?.*"value":.*\})$/.exec(detail)![1]!)
      return `  + ${JSON.stringify(value)}`
    } catch {
      return detail
    }
  }

  /** The box of a change: something to type or pick, or the old and the new value. */
  function drawEdit(frame: Frame) {
    const current = edit!
    const columns = Math.min(80, frame.rect.columns)
    const width = columns - 4
    const { input, step, proposal } = current
    const rowsOf = (value: string, tone?: Tone): Line[] => clean(value).split('\n').flatMap((l) => wrap(l, width)).map((l) => ({ spans: [[l, tone]] }))
    const note = rowsOf(current.note, 'warn').filter((l) => l.spans[0]![0])
    const picking = step !== 'confirm' && !proposal ? input : undefined
    const editor = picking?.editor
    // The path of the one value that changes is in the title already.
    const details = (proposal?.details ?? []).filter((l) => !input || !/^values\[[^\]]*\](\.value)?$/.test(l)).map((l) => (input ? onlyValue(l) : l))
    const body: Line[] = editor
      ? editor.type === 'choice'
        ? editor.options.map((o, i) => ({ spans: [[`${picking!.chosen.includes(i) ? (editor.several ? '[x]' : '(•)') : editor.several ? '[ ]' : '( )'} ${clean(o.label)}`]] }))
        : []
      : details.length ? details.flatMap((l) => rowsOf(l.trimStart(), /^\s*\+ /.test(l) ? 'good' : /^\s*- /.test(l) ? 'warn' : 'plain')) : rowsOf(step === 'busy' ? '' : proposal ? 'Nothing visitors see will change.' : '')
    const fieldRows = editor?.type !== 'text' ? 0 : editor.lines ? 8 : 1
    const hint = editor?.type === 'text' ? editor.hint : ''
    const most = Math.max(1, frame.rect.rows - 6 - note.length)
    const height = Math.min(most, fieldRows + (hint ? 1 : 0) + body.length)
    const rect = center(frame.rect, columns, Math.min(frame.rect.rows, height + note.length + 4))
    paint(frame, rect)
    const inside = drawBox(frame.cells, rect, { title: truncate(clean(current.title).replace(/\n/g, ' '), width) })
    const area = { ...inside, x: inside.x + 1, columns: width }
    if (editor?.type === 'text') {
      const props = {
        id: 'edit',
        label: current.title,
        value: picking!.text,
        onValueChange: (value: string) => void Object.assign(picking!, { text: value }),
        onSubmit: () => {
          if (current.step === 'input') submit(current)
        },
      }
      const field = { ...area, rows: Math.min(fieldRows, height) }
      if (editor.lines) Textarea.Root(frame, props, (root) => Textarea.Field(root, field))
      else Input.Root(frame, props, (root) => Input.Field(root, field))
      if (hint) draw(frame, area, area.y + fieldRows, [[hint, 'muted']])
    } else {
      current.top = picking ? keepInView(picking.at, current.top, height, body.length) : Math.max(0, Math.min(current.top, body.length - height))
      for (const [i, l] of body.slice(current.top, current.top + height).entries()) draw(frame, area, area.y + i, l.spans, picking && current.top + i === picking.at ? 'on' : undefined)
    }
    for (const [i, l] of note.entries()) draw(frame, area, area.y + height + i, l.spans)
    const publishing = !input
    const keysNow: [string, string][] =
      step === 'busy' ? [] : step === 'confirm'
        ? [...(proposal ? [['enter', publishing ? 'publish' : current.ref.kind === 'media' ? 'save' : 'save as a draft']] : []) as [string, string][], ['esc', input ? 'back' : 'close'], ...(body.length > height ? [['↑↓', 'scroll']] : []) as [string, string][]]
        : [['enter', 'next'], ...(editor?.type === 'choice' ? [['↑↓', 'move'], ...(editor.several ? [['space', 'pick']] : [])] : editor?.type === 'text' && editor.lines ? [['ctrl+j', 'new line']] : []) as [string, string][], ['esc', 'cancel']]
    const last = area.y + area.rows - 1
    if (step === 'busy') draw(frame, area, last, [[proposal ? 'Saving...' : 'Checking...', 'muted']])
    else draw(frame, area, last, keysNow.flatMap(([key, what]): [string, Tone?][] => [[key, 'link'], [` ${what}   `, 'muted']]))
  }

  function drawSites(frame: Frame) {
    const { sites, at, busy, note } = switching!
    const columns = Math.min(70, frame.rect.columns)
    const width = columns - 4
    const notes = note ? clean(note).split('\n').flatMap((l) => wrap(l, width)) : []
    const height = Math.max(1, Math.min(sites.length, frame.rect.rows - 4 - notes.length))
    const rect = center(frame.rect, columns, Math.min(frame.rect.rows, height + notes.length + 4))
    paint(frame, rect)
    const inside = drawBox(frame.cells, rect, { title: 'Sites' })
    const area = { ...inside, x: inside.x + 1, columns: width }
    const top = keepInView(at, 0, height, sites.length)
    const room = Math.max(...sites.map((s) => widthOf(clean(s.name))))
    for (const [i, s] of sites.slice(top, top + height).entries()) {
      const name = clean(s.name)
      draw(frame, area, area.y + i, [[name + ' '.repeat(room - widthOf(name))], [`  ${clean(s.address)}`, 'muted'], [s.signedIn ? '' : '  not signed in', 'warn']], top + i === at ? 'on' : undefined)
    }
    for (const [i, l] of notes.entries()) draw(frame, area, area.y + height + i, [[l, 'warn']])
    draw(frame, area, area.y + area.rows - 1, busy ? [['Connecting...   ', 'muted'], ['esc', 'link'], [' cancel', 'muted']] : [['enter', 'link'], [' use it   ', 'muted'], ['↑↓', 'link'], [' move   ', 'muted'], ['esc', 'link'], [' close', 'muted']])
  }

  function drawHelp(frame: Frame) {
    const rect = center(frame.rect, Math.min(62, frame.rect.columns), Math.min(help.length + 2, frame.rect.rows))
    paint(frame, rect)
    const inside = drawBox(frame.cells, rect, { title: 'Keys' })
    for (const [i, [key, what]] of help.entries()) draw(frame, inside, inside.y + i, [[` ${key.padEnd(11)}`, 'link'], [what]])
  }

  function view(frame: Frame) {
    const [head, body, foot] = split(frame.rect, 'rows', [1, -1, 1]) as [Rect, Rect, Rect]
    draw(frame, head, head.y, [[' umb browse  ', 'bold'], [clean(host.title), 'muted'], [culture && cultures.length > 1 ? `  ${culture}` : '', 'link']])

    // Two panes need some room. On a small terminal, show the one that has the keys.
    const narrow = body.columns < 70
    const onRight = search !== undefined || focus === 'page'
    const [left, right] = narrow ? [body, body] : (split(body, 'columns', [Math.min(44, Math.floor(body.columns * 0.38)), -1]) as [Rect, Rect])
    const border = frame.styles.style(frame.theme.border)
    const pane = (rect: Rect, title: string, active: boolean) => {
      const inside = drawBox(frame.cells, rect, { title, style: border, titleStyle: frame.styles.style(active ? { bold: true } : frame.theme.muted) })
      return { ...inside, x: inside.x + 1, columns: Math.max(1, inside.columns - 2) }
    }
    if (!narrow || !onRight) drawTree(frame, pane(left, titles[kind], !onRight))
    if (!narrow || onRight) {
      const rect = pane(right, search ? 'Search' : 'Page', onRight)
      if (search) drawSearch(frame, rect)
      else drawPage(frame, rect)
    }

    const hints: [string, string][] = search
      ? [['↑↓', 'move'], ['enter', 'go to it'], ['esc', 'close']]
      : [['↑↓', 'move'], focus === 'tree' ? ['→', 'open'] : ['←', 'tree'], ['enter', focus === 'tree' ? 'page' : 'follow'], ['s', 'search'], ...(narrow ? [] : [...(focus === 'page' ? [['e', 'edit']] : []), ['m', nouns[nextKind()]], ['o', 'backoffice']] as [string, string][]), ['?', 'keys'], ['q', 'quit']]
    if (message) draw(frame, foot, foot.y, [[` ${clean(message)}`, 'warn']])
    else draw(frame, foot, foot.y, [[' '], ...hints.flatMap(([key, what]): [string, Tone?][] => [[key, 'link'], [` ${what}   `, 'muted']])])
    if (edit) drawEdit(frame)
    if (switching) drawSites(frame)
    if (helping) drawHelp(frame)
  }

  start(loadTree)
  return {
    view,
    keys,
    /** Resolves when nothing is being read, for tests. */
    idle: async () => {
      while (timers.page || timers.search || timers.tree || running.size) {
        await Promise.all(running)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    },
  }
}
