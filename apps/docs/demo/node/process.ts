import type { State } from '../server.ts'

/** What stands in for the computer a command runs on. The page starts a new one for each command. */
export interface Machine {
  argv: string[]
  /** Without the files that come with the packages. */
  files: Record<string, string | Uint8Array>
  state: State
  columns: number
  rows: number
}

export type ToPage =
  | { type: 'write'; data: string }
  /** The program reads the keys itself, so ctrl+c is its own to handle. */
  | { type: 'raw'; on: boolean }
  | { type: 'ask' }
  | { type: 'state'; state: State }
  | { type: 'exit'; files: Machine['files'] }
export type ToWorker = ({ type: 'run' } & Machine) | { type: 'input'; data: string } | { type: 'resize'; columns: number; rows: number }

export const machine: Machine = { argv: [], files: {}, state: { entities: {}, delivery: {} }, columns: 80, rows: 24 }
export const post = (message: ToPage) => self.postMessage(message)

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const write = (data: string | Uint8Array) => {
  post({ type: 'write', data: typeof data === 'string' ? data : decoder.decode(data) })
  return true
}

const readers = new Set<(chunk: any) => void>()
const resizers = new Set<() => void>()
let early: string[] = []
let asText = false

export function input(data: string) {
  if (!readers.size) return void early.push(data)
  for (const read of [...readers]) read(asText ? data : Buffer.from(encoder.encode(data) as any))
}

export function resize(columns: number, rows: number) {
  Object.assign(machine, { columns, rows })
  for (const listener of resizers) listener()
}

const stdin = {
  isTTY: true,
  fd: 0,
  on(event: string, listener: (chunk: any) => void) {
    if (event === 'data') {
      readers.add(listener)
      const waiting = early
      early = []
      for (const data of waiting) queueMicrotask(() => input(data))
    }
    return stdin
  },
  off(_event: string, listener: (chunk: any) => void) {
    readers.delete(listener)
    return stdin
  },
  setRawMode(on: boolean) {
    post({ type: 'raw', on })
    return stdin
  },
  setEncoding: () => void (asText = true),
  resume: () => stdin,
  pause: () => stdin,
}

const output = {
  isTTY: true,
  fd: 1,
  get columns() {
    return machine.columns
  },
  get rows() {
    return machine.rows
  },
  write,
  on(event: string, listener: () => void) {
    if (event === 'resize') resizers.add(listener)
    return output
  },
  off(_event: string, listener: () => void) {
    resizers.delete(listener)
    return output
  },
}

/** Ends the program: the page keeps what it left behind. */
export function exit(): never {
  post({ type: 'exit', files: Object.fromEntries(Object.entries(machine.files).filter(([path]) => !path.startsWith('/umb/'))) })
  self.close()
  throw new Error('exit')
}

class Bytes extends Uint8Array {
  override toString(encoding = 'utf8') {
    if (encoding === 'base64') return btoa(Array.from(this, (b) => String.fromCharCode(b)).join(''))
    return decoder.decode(this)
  }
}

Object.assign(globalThis, {
  process: {
    stdin,
    stdout: output,
    stderr: output,
    env: { HOME: '/home/you', TERM: 'xterm-256color', COLORTERM: 'truecolor', NO_UPDATE_NOTIFIER: '1' },
    argv: ['node', 'umb'],
    execArgv: [],
    execPath: 'node',
    pid: 1,
    platform: 'linux',
    version: 'v24.0.0',
    versions: { node: '24.0.0' },
    cwd: () => '/home/you/site',
    on: () => undefined,
    off: () => undefined,
    exit,
  },
  Buffer: {
    from: (data: string | ArrayBuffer | Uint8Array) => new Bytes(typeof data === 'string' ? encoder.encode(data) : new Uint8Array(data)),
    concat: (chunks: Uint8Array[]) => {
      const all = new Bytes(chunks.reduce((sum, c) => sum + c.length, 0))
      let at = 0
      for (const chunk of chunks) {
        all.set(chunk, at)
        at += chunk.length
      }
      return all
    },
  },
  setImmediate: (run: (...args: unknown[]) => void, ...args: unknown[]) => setTimeout(run, 0, ...args),
})
console.log = (...parts: unknown[]) => void write(`${parts.join(' ')}\n`)
console.error = console.log
