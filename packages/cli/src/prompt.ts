import { createInterface } from 'node:readline/promises'
import { CliError } from './errors.ts'

class Cancelled extends CliError {
  constructor() {
    super('Cancelled.')
  }
}

export async function ask(question: string, fallback = ''): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stderr })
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

/** Yes only for y or yes. Enter alone, Ctrl+C and Ctrl+D mean no. */
export async function confirm(question: string): Promise<boolean> {
  try {
    return /^y(es)?$/i.test(await ask(`${question} [y/N]`))
  } catch (error) {
    if (!(error instanceof Cancelled)) throw error
    process.stderr.write('\n')
    return false
  }
}

export function askHidden(question: string): Promise<string> {
  process.stderr.write(`${question}: `)
  const { stdin } = process
  stdin.setRawMode(true)
  stdin.resume()
  stdin.setEncoding('utf8')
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
    const read = (chunk: string) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') return finish()
        if (char === '\u0003' || char === '\u0004') return finish(new Cancelled())
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
        else if (char >= ' ') value += char
      }
    }
    stdin.on('data', read)
  })
}
