import { spawnSync } from 'node:child_process'
import { fstatSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from './style.ts'
import { pick } from './values.ts'

/** Agents' shells cut output at around 30,000 characters, usually without saying what is missing. */
const limit = 24_000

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

/** Shows long text in the pager, as git does. */
function page(text: string) {
  if (text.split('\n').length < (process.stdout.rows ?? 40)) return console.log(text)
  const pager = process.env.PAGER || 'less'
  const shown = spawnSync(pager, { input: `${text}\n`, stdio: ['pipe', 'inherit', 'inherit'], shell: true, env: { LESS: 'FIRX', ...process.env } })
  if (shown.error || shown.status === 127 || (shown.status && process.platform === 'win32')) console.log(text)
}

/**
 * Prints a result. `text` writes it for reading; without it, or with --json or --pick, it is JSON.
 * A person gets a pager for a long result. Anything else gets a file, with stdout left empty so nothing
 * downstream reads half of it.
 */
export function print(data: unknown, options: OutputOptions = {}, text?: () => string) {
  const asText = text && !options.json && !options.pick
  const value = options.pick ? pick(data, options.pick.split(',').map((p) => p.trim())) : data
  const output = asText ? text() : typeof value === 'string' ? value : json(JSON.stringify(value, null, process.stdout.isTTY ? 2 : undefined) ?? '')
  if (!output) return
  if (process.stdout.isTTY && !options.all) return page(output)
  if (output.length <= limit || options.all || isFile()) return console.log(output)

  const file = join(mkdtempSync(join(tmpdir(), 'umb-')), asText || typeof value === 'string' ? 'result.txt' : 'result.json')
  writeFileSync(file, output, { mode: 0o600 })
  console.error(`The result has ${output.length} characters, so it is in ${file}`)
  if (!asText && typeof value !== 'string') console.error(`Shape: ${outline(value).slice(0, 2000)}`)
  console.error('Narrow it with --pick a,b.c or a smaller take, or print it with --all.')
}
