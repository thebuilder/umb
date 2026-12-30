import { spawnSync } from 'node:child_process'
import { fstatSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isAgent } from './config.ts'
import { json } from './style.ts'
import { missing, pick } from './values.ts'

/** Agents' shells cut output at around 30,000 characters, usually without saying what is missing. */
export const limit = 24_000

/** Set while changes are made one after another: those go on when nobody reads the output anymore, as with "| head -1". */
export const pipe = { goOn: false }

export interface OutputOptions {
  json?: boolean
  pick?: string
  all?: boolean
}

/** An outline of a value: its keys, and how many items its lists have. */
function outline(value: any, depth = 3): string {
  if (Array.isArray(value)) return `[${value.length} x ${value.length ? outline(value[0], depth - 1) : 'nothing'}]`
  if (value && typeof value === 'object') return depth > 0 ? `{ ${Object.entries(value).map(([k, v]) => (v && typeof v === 'object' ? `${k}: ${outline(v, depth - 1)}` : k)).join(', ')} }` : '{ ... }'
  return typeof value
}

const isFile = () => {
  try {
    return fstatSync(1).isFile()
  } catch {
    return false
  }
}

/** JSON.stringify leaves these as they are, and some terminals take them as the start of a command. */
const escape = (text: string) => text.replace(/[\u007f-\u009f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
/** A text response goes to a file or a program unchanged, and to a terminal without control characters. */
const plain = (text: string) => (process.stdout.isTTY ? text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '') : text)

/** Shows long text in the pager, as git does. */
export function page(text: string) {
  if (text.split('\n').length < (process.stdout.rows ?? 40)) return console.log(text)
  const pager = process.env.PAGER || 'less'
  const shown = spawnSync(pager, { input: `${text}\n`, stdio: ['pipe', 'inherit', 'inherit'], shell: true, env: { LESS: 'FIRX', ...process.env } })
  // Leaving the pager before the end closes the pipe. That is not a failure.
  if ((shown.error && (shown.error as NodeJS.ErrnoException).code !== 'EPIPE') || shown.status === 127 || (shown.status && process.platform === 'win32')) console.log(text)
}

export function saveOutput(text: string, name: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'umb-')), name)
  writeFileSync(file, text, { mode: 0o600 })
  return file
}

/**
 * Prints a result. `text` writes it for reading; without it, or with --json or --pick, it is JSON.
 * A person gets a pager for a long result. Anything else gets a file, with stdout left empty so nothing
 * downstream reads half of it.
 */
export function print(data: unknown, options: OutputOptions = {}, text?: () => string) {
  const asText = text && !options.json && !options.pick
  const paths = options.pick?.split(',').map((p) => p.trim())
  const value = paths ? pick(data, paths) : data
  for (const path of paths ?? []) {
    const has = missing(data, path)
    if (has) console.error(`Nothing here has "${path}".${has.length ? ` There is: ${has.join(', ')}.` : ''}`)
  }
  const output = asText ? text() : typeof value === 'string' ? plain(value) : json(escape(JSON.stringify(value, null, process.stdout.isTTY ? 2 : undefined) ?? ''))
  if (!output) return
  if (process.stdout.isTTY && !options.all && !isAgent()) return page(output)
  if (output.length <= limit || options.all || isFile()) return console.log(output)

  const file = saveOutput(output, asText || typeof value === 'string' ? 'result.txt' : 'result.json')
  console.error(`The result has ${output.length} characters, so it is in ${file}`)
  if (!asText && typeof value !== 'string') console.error(`Shape: ${outline(value).slice(0, 2000)}`)
  console.error('Narrow it with --pick a,b.c or a smaller --take, or print it with --all.')
}
