import { machine } from './process.ts'

// Node's fs over a few files in memory.
type Data = string | Uint8Array
const missing = (path: string) => Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: 'ENOENT' })

export const existsSync = (path: string) => path in machine.files
export function readFileSync(path: string, encoding?: string): any {
  const data = machine.files[path]
  if (data === undefined) throw missing(path)
  if (encoding) return typeof data === 'string' ? data : new TextDecoder().decode(data)
  return Buffer.from(data as any)
}
export const writeFileSync = (path: string, data: Data) => void (machine.files[path] = typeof data === 'string' ? data : new Uint8Array(data))
export const renameSync = (from: string, to: string) => {
  machine.files[to] = machine.files[from]!
  delete machine.files[from]
}
export const rmSync = (path: string) => void delete machine.files[path]
export const statSync = (path: string) => {
  if (!existsSync(path)) throw missing(path)
  return { mtimeMs: Date.now() }
}
export const realpathSync = (path: string) => path
export const fstatSync = () => ({ isFile: () => false })
export const mkdirSync = () => undefined
export const mkdtempSync = (prefix: string) => `${prefix}1`
export const chmodSync = () => undefined
/** tui turns pasting on and off through the terminal's own file. */
export const writeSync = (_file: number, data: Data) => {
  process.stdout.write(data as string)
  return data.length
}
export const openSync = (path: string) => {
  throw missing(path)
}
