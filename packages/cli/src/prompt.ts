import { createInterface } from 'node:readline/promises'
import { CliError } from './errors.ts'

export async function ask(question: string, fallback = ''): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return (await prompt.question(`${question}${fallback ? ` [${fallback}]` : ''}: `)).trim() || fallback
  } finally {
    prompt.close()
  }
}

/** Yes only for y or yes. Enter alone means no. */
export const confirm = async (question: string) => /^y(es)?$/i.test(await ask(`${question} [y/N]`))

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
        if (char === '\u0003') return finish(new CliError('Cancelled.'))
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1)
        else if (char >= ' ') value += char
      }
    }
    stdin.on('data', read)
  })
}
