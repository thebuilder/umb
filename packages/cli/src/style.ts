import { stripVTControlCharacters, styleText } from 'node:util'

/** Colour only for a person: styleText leaves it out when stdout is not a terminal, or NO_COLOR is set. */
const style = (format: Parameters<typeof styleText>[0]) => (text: string) => styleText(format, text)

export const bold = style('bold')
export const dim = style('dim')
export const red = (text: string) => styleText('red', text, { stream: process.stderr })

const stateColors = { Published: style('green'), PublishedPendingChanges: style('yellow'), Draft: style('yellow'), NotCreated: dim }

/** A variant state in Umbraco's own terms, coloured by whether visitors see all of it. */
export const state = (value: string) =>
  value
    .split(', ')
    .map((s) => stateColors[s as keyof typeof stateColors]?.(s) ?? s)
    .join(', ')

const added = style('green')
const removed = style('red')
export const diffLine = (line: string) => (line.startsWith('  + ') ? added(line) : line.startsWith('  - ') ? removed(line) : bold(line))

const width = (text: string) => stripVTControlCharacters(text).length

/** Lines up columns for a person. An agent pays for every space, so it gets two between the cells. */
export function columns(rows: string[][]): string[] {
  if (!process.stdout.isTTY) return rows.map((row) => row.filter((cell, i) => cell || i === 0).join('  '))
  const widths: number[] = []
  for (const row of rows) for (const [i, cell] of row.entries()) widths[i] = Math.max(widths[i] ?? 0, width(cell))
  return rows.map((row) => {
    const cells = row.slice(0, -1)
    const lead = cells.map((cell, i) => `${cell}${' '.repeat(widths[i]! - width(cell))}  `).join('')
    const last = row.at(-1) ?? ''
    const total = process.stdout.columns || Infinity
    if (width(lead) + width(last) <= total) return (lead + last).trimEnd()
    if (!lead.trim() || total - width(lead) >= besides(last)) return beside(lead, last, total)
    return below(width(lead) <= total ? lead : cells.filter(Boolean).join('  '), last, total)
  })
}

/** Short cells in as many columns as the terminal has room for, read from top to bottom. */
export function grid(cells: [name: string, note: string][]): string[] {
  const names = Math.max(...cells.map(([name]) => width(name)))
  const notes = Math.max(...cells.map(([, note]) => width(note)))
  const across = Math.max(1, Math.floor(((process.stdout.columns || 80) - 2 + 4) / (names + 2 + notes + 4)))
  const down = Math.ceil(cells.length / across)
  return Array.from({ length: down }, (_, row) => {
    const line = cells.filter((_, i) => i % down === row)
    return `  ${line.map(([name, note]) => `${name}${' '.repeat(names - width(name) + 2 + notes - width(note))}${dim(note)}`).join('    ')}`
  })
}

/** Puts each field of a type such as `{ id: uuid, tags: [string] }` on a line of its own where the type is too long for one. */
export function unfold(type: string, indent = '', total = (process.stdout.isTTY && process.stdout.columns) || Infinity, after = 0): string {
  if (indent.length + after + type.length <= total) return type
  // The parts of this level: what stands before, between and after its brackets, and the fields inside them.
  let depth = 0
  let quoted = false
  let start = 0
  let out = ''
  const inner = `${indent}  `
  const field = (end: number) => {
    const text = type.slice(start, end).trim()
    const name = /^[^\s:"{[]+: /.exec(text)?.[0] ?? ''
    return text && `\n${inner}${name}${unfold(text.slice(name.length), inner, total, name.length)}`
  }
  for (const [i, c] of [...type].entries()) {
    if (c === '"' && type[i - 1] !== '\\') quoted = !quoted
    if (quoted) continue
    if ('{['.includes(c) && depth++ === 0) {
      out += type.slice(start, i + 1)
      start = i + 1
    } else if ('}]'.includes(c) && --depth === 0) {
      out += `${field(i)}\n${indent}${c}`
      start = i + 1
    } else if (c === ',' && depth === 1) {
      out += field(i)
      start = i + 1
    }
  }
  return out + type.slice(start)
}

/** Breaks a line between words. The lines after the first start with `indent`. */
function wrap(text: string, room: number, indent = ''): string {
  const lines: string[] = []
  let line = /^ */.exec(text)![0]
  let empty = true
  for (const word of text.trimStart().split(' ')) {
    if (!empty && width(line) + 1 + width(word) > room) {
      lines.push(line.trimEnd())
      line = indent + word
    } else line += empty ? word : ` ${word}`
    empty = false
  }
  return [...lines, line].join('\n')
}

/** The room the last column needs to stay next to the others. With less, it goes below them. */
const besides = (text: string) => Math.max(24, ...text.split(' ').map(width))
const beside = (lead: string, last: string, total: number) => lead + wrap(last, total - width(lead)).replaceAll('\n', `\n${' '.repeat(width(lead))}`)
function below(lead: string, last: string, total: number): string {
  const indent = `${/^ */.exec(lead)![0]}    `
  return `${wrap(lead.trimEnd(), total, indent)}\n${beside(indent, last, total)}`
}

/** Help for a command is written for 110 columns. In a narrower terminal its lines break between words, and its columns move closer. */
export function fit(help: string, total = (process.stdout.isTTY && process.stdout.columns) || Infinity): string {
  if (help.split('\n').every((line) => line.length <= total)) return help
  const sections = help.split('\n\n').map((section) => {
    // The lines of a paragraph become one, so that it breaks where this terminal needs it.
    const lines = section.replace(/([^\s.:])\n(?! |umb )/g, '$1 ').split('\n')
    const rows = lines.map((line) => /^( +\S.*?) {2,}(\S.*)$/.exec(line)?.slice(1))
    const widest = Math.max(...rows.map((row) => row?.[0]!.length ?? 0))
    return lines.map((line, i) => {
      const row = rows[i]
      if (row && lines.some((l) => l.length > total)) return total - widest - 2 < besides(rows.map((r) => r?.[1]).join(' ')) ? below(row[0]!, row[1]!, total) : beside(row[0]!.padEnd(widest + 2), row[1]!, total)
      return wrap(line, total, /^ |^umb /.test(line) ? `${/^ */.exec(line)![0]}    ` : '')
    })
  })
  return sections.map((lines) => lines.join('\n')).join('\n\n')
}

/** JSON with colours, for a terminal only: a file or a program must get the text as it is. */
export function json(text: string): string {
  // Nobody reads a megabyte for its colours, and a string that long is too much for the pattern below.
  if (!process.stdout.isTTY || text.length > 1_000_000) return text
  // styleText looks at the environment on every call, and a response can hold 100,000 values.
  const [key, string, number, word] = (['blue', 'green', 'yellow', 'magenta'] as const).map((colour) => style(colour)('\0').split('\0'))
  return text.replace(/("(?:\\.|[^"\\])*")(:)?|-?\d[\d.eE+-]*|true|false|null/g, (token, quoted?: string, colon?: string) => {
    const [on, off] = (quoted ? (colon ? key : string) : /^[tfn]/.test(token) ? word : number)!
    return `${on}${quoted ?? token}${off}${colon ?? ''}`
  })
}

/** Text from Umbraco can hold control characters. A terminal must not obey them, so they go before the text gets its colours. */
export const clean = (text: string) => text.replace(/[\t\r\n]+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')

/** The same for every text in a value. */
export function cleanAll<T>(value: T): T {
  if (typeof value === 'string') return clean(value) as T
  if (Array.isArray(value)) return value.map(cleanAll) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [clean(k), cleanAll(v)])) as T
  return value
}

export const oneLine = (text: string, max: number) => {
  const flat = clean(text.replace(/\s+/g, ' '))
  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 3))}...` : flat
}
