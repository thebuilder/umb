import { fstatSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pick } from './values.ts'

/** Agents' shells cut output at around 30,000 characters, usually without saying what is missing. */
const limit = 24_000

export interface OutputOptions {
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

/**
 * Prints data to stdout. A result too long for an agent goes to a file instead, and stdout stays empty
 * so nothing downstream reads half of it.
 */
export function print(data: unknown, options: OutputOptions = {}) {
  const value = options.pick ? pick(data, options.pick.split(',').map((p) => p.trim())) : data
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, process.stdout.isTTY ? 2 : undefined)
  if (!text) return
  if (text.length <= limit || options.all || isFile()) {
    console.log(text)
    return
  }
  const file = join(mkdtempSync(join(tmpdir(), 'umb-')), typeof value === 'string' ? 'result.txt' : 'result.json')
  writeFileSync(file, text, { mode: 0o600 })
  console.error(`The result has ${text.length} characters, so it is in ${file}`)
  if (typeof value !== 'string') console.error(`Shape: ${outline(value).slice(0, 2000)}`)
  console.error('Narrow it with --pick a,b.c or a smaller take, or print it with --all.')
}
