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
  return rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell + ' '.repeat(widths[i]! - width(cell)))).join('  ').trimEnd())
}

/** Umbraco content can hold control characters. A terminal must show them, not obey them. */
export const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 3))}...` : flat
}
