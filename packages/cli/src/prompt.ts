import { openSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { ReadStream } from 'node:tty'
import { CliError } from './errors.ts'

class Cancelled extends CliError {
  constructor() {
    super('Cancelled.')
  }
}

export async function ask(question: string, fallback = '', input: NodeJS.ReadStream = process.stdin): Promise<string> {
  const prompt = createInterface({ input, output: process.stderr })
  // Ctrl+C rejects the question, and Ctrl+D closes the prompt and leaves the question waiting.
  const closed = new Promise<never>((_, reject) => prompt.once('close', () => reject(new Cancelled())))
  try {
    const answer = prompt.question(`${question}${fallback ? ` [${fallback}]` : ''}: `).catch(() => Promise.reject(new Cancelled()))
    return (await Promise.race([answer, closed])).trim() || fallback
  } finally {
    closed.catch(() => undefined)
    prompt.close()
  }
}

/** Where a person types: stdin, or the terminal itself when something is piped into stdin. */
export function keyboard(): NodeJS.ReadStream | undefined {
  if (process.stdin.isTTY) return process.stdin
  if (!process.stdout.isTTY || !process.stderr.isTTY) return undefined
  try {
    return new ReadStream(openSync(process.platform === 'win32' ? '\\\\.\\CONIN$' : '/dev/tty', 'r'))
  } catch {
    return undefined
  }
}

/** Yes only for y or yes. Enter alone, Ctrl+C and Ctrl+D mean no. */
export async function confirm(question: string, input?: NodeJS.ReadStream): Promise<boolean> {
  try {
    return /^y(es)?$/i.test(await ask(`${question} [y/N]`, '', input))
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error
    process.stderr.write('\n')
    return false
  } finally {
    // An open terminal keeps the program running.
    if (input && input !== process.stdin) input.destroy()
  }
}

export function askHidden(question: string): Promise<string> {
  process.stderr.write(`${question}: `)
  const { stdin } = process
  stdin.setRawMode(true)
  stdin.resume()
  return new Promise((resolve, reject) => {
    let value = ''
    const finish = (error?: Error) => {
      stdin.off('data', read)
      stdin.setRawMode(false)
      stdin.pause()
      process.stderr.write('\n')
      if (error) reject(error)
      else resolve(value.trim())
    }
    const read = (chunk: Uint8Array | string) => {
      for (const char of chunk.toString()) {
        if (char === '\r' || char === '\n') return finish()
        if (char === '\u0003' || char === '\u0004') return finish(new Cancelled())
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
        else if (char >= ' ') value += char
      }
    }
    stdin.on('data', read)
  })
}

/** A menu for the arrow keys. Gives the index of the option. */
export function select(question: string, options: string[], at = 0): Promise<number> {
  const { stdin, stderr } = process
  // A line that wraps would break the redrawing.
  const row = (option: string, i: number) => `${i === at ? '›' : ' '} ${option}`.slice(0, (stderr.columns || 80) - 1)
  const draw = () => stderr.write(options.map((option, i) => `\x1b[2K${i === at ? `\x1b[1m${row(option, i)}\x1b[22m` : row(option, i)}\n`).join(''))
  stderr.write(`${question}\n`)
  draw()
  stdin.setRawMode(true)
  stdin.resume()
  return new Promise((resolve, reject) => {
    const finish = (error?: Error) => {
      stdin.off('data', read)
      stdin.setRawMode(false)
      stdin.pause()
      // The menu makes room for the answer.
      stderr.write(`\x1b[${options.length}A\x1b[J`)
      if (error) return reject(error)
      stderr.write(`› ${options[at]}\n\n`)
      resolve(at)
    }
    const read = (chunk: Uint8Array | string) => {
      const keys = chunk.toString()
      if (keys === '\u001b') return finish(new Cancelled())
      for (const key of keys.match(/\u001b[[O]?.|[^]/g) ?? []) {
        if (key === '\r' || key === '\n') return finish()
        if (key === '\u0003' || key === '\u0004') return finish(new Cancelled())
        if (/^\u001b[[O]A$/.test(key)) at = (at + options.length - 1) % options.length
        else if (/^\u001b[[O]B$/.test(key)) at = (at + 1) % options.length
      }
      stderr.write(`\x1b[${options.length}A`)
      draw()
    }
    stdin.on('data', read)
  })
}
