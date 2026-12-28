import { CliError, editorUrl, type Kind } from '@thebuilder/umbraco-cli'
import { type AppOptions, center, drawBox, type Frame, Input, type Key, matchesShortcut, mergeStyles, paint, type Rect, split, type StyleInput, text, truncate, widthOf, wrap } from 'tui'
import { clean, type Line, renderPage, stateOf, type Tone } from './page.ts'
import { isReference, type Named, type Page, type Ref, type Result, type Site, type TreeItem, type Variant, variantIn } from './site.ts'

interface Node extends TreeItem {
  depth: number
  parent?: Node
  open: boolean
  children?: Branch
}

interface Branch {
  nodes: Node[]
  total: number
}

type Row = { node: Node } | { more: Branch; parent?: Node; depth: number }

export interface Host {
  title: string
  open: (url: string) => Promise<boolean>
  /** Copies in the system's own way. False leaves it to the terminal. */
  copy: (text: string) => boolean
  exit: () => void
  /** Draws again after something was read. */
  redraw: () => void
}

const titles: Record<Kind, string> = { document: 'Content', media: 'Media', element: 'Library' }
const nouns: Record<Kind, string> = { document: 'content', media: 'media', element: 'library' }

const help: [string, string][] = [
  ['↑ ↓', 'move, or scroll the page'],
  ['→ ←', 'open and close, or go to the page and back'],
  ['enter', 'go to the page, or follow the link you are on'],
  ['backspace', 'back to where you were'],
  ['s', 'search, or paste an address or an id (also / and ctrl+k)'],
  ['m', 'switch between content, media and library'],
  ['l', 'next language'],
  ['o', 'open it in the backoffice'],
  ['c', 'copy its id'],
  ['r', 'read it all again'],
  ['q', 'quit'],
]

/** The browser: its state, how it draws, and what each key does. It only reads. */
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

  // A page and a search each wait for their own pause, so that one does not call off the other.
  const timers: { page?: NodeJS.Timeout; search?: NodeJS.Timeout } = {}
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

  async function more(of: Kind, branch: Branch, parent?: Node) {
    const { items, total } = await site.children(of, parent?.id, branch.nodes.length)
    for (const item of items) {
      if (branch.nodes.some((n) => n.id === item.id)) continue
      learnCultures(item.variants)
      branch.nodes.push({ ...item, depth: parent ? parent.depth + 1 : 0, parent, open: false })
    }
    // An empty answer ends the list, whatever the total says.
    branch.total = items.length ? total : branch.nodes.length
  }

  async function expand(node: Node) {
    node.open = true
    if (node.children) return
    const branch: Branch = { nodes: [], total: 0 }
    await more(node.kind, branch, node)
    node.children = branch
  }

  function rows(): Row[] {
    const list: Row[] = []
    const walk = (branch: Branch, parent?: Node) => {
      for (const node of branch.nodes) {
        list.push({ node })
        if (node.open && node.children) walk(node.children, node)
      }
      if (branch.total > branch.nodes.length) list.push({ more: branch, parent, depth: parent ? parent.depth + 1 : 0 })
    }
    const root = trees[kind]
    if (root) walk(root)
    return list
  }

  async function loadTree() {
    const of = kind
    if (trees[of]) return
    const branch: Branch = { nodes: [], total: 0 }
    await more(of, branch)
    trees[of] = branch
    // The first root is almost always the site itself, so show what is in it.
    if (branch.nodes[0]?.hasChildren) await expand(branch.nodes[0])
    if (kind === of && !shown) select(0, 0)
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
        // A long list comes in parts. Give up after ten, the page itself is on screen anyway.
        for (let i = 0; branch && i < 10 && !branch.nodes.some((n) => n.id === id) && branch.total > branch.nodes.length; i++) await more(ref.kind, branch, node)
        node = branch?.nodes.find((n) => n.id === id)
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
    else if (row && 'more' in row && (key.name === 'enter' || key.name === 'right')) {
      start(async () => {
        await more(kind, row.more, row.parent)
        select(selected)
      })
    } else if (key.name === 'right' && node?.hasChildren && !node.open) start(() => expand(node))
    else if (key.name === 'left' && node?.open) node.open = false
    else if (key.name === 'left') {
      const parent = node ? node.parent : row && 'more' in row ? row.parent : undefined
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
      if (link) go(link)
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
    for (const [i, row] of list.slice(treeTop, treeTop + rect.rows).entries()) {
      const mark = treeTop + i === selected ? (focus === 'tree' && !search ? 'on' : 'off') : undefined
      if ('more' in row) {
        draw(frame, rect, rect.y + i, [[`${'  '.repeat(row.depth)}  … ${row.more.total - row.more.nodes.length} more`, 'muted']], mark)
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
    line = Math.min(line, lines.length - 1)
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
      : [['↑↓', 'move'], focus === 'tree' ? ['→', 'open'] : ['←', 'tree'], ['enter', focus === 'tree' ? 'page' : 'follow'], ['s', 'search'], ...(narrow ? [] : [['m', nouns[nextKind()]], ['o', 'backoffice']] as [string, string][]), ['?', 'keys'], ['q', 'quit']]
    if (message) draw(frame, foot, foot.y, [[` ${clean(message)}`, 'warn']])
    else draw(frame, foot, foot.y, [[' '], ...hints.flatMap(([key, what]): [string, Tone?][] => [[key, 'link'], [` ${what}   `, 'muted']])])
    if (helping) drawHelp(frame)
  }

  start(loadTree)
  return {
    view,
    keys,
    /** Resolves when nothing is being read, for tests. */
    idle: async () => {
      while (timers.page || timers.search || running.size) {
        await Promise.all(running)
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    },
  }
}
