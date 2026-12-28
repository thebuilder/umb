/** One line of typing, for the prompt and for the questions a command asks. */
export class LineEditor {
  text = ''
  #at = 0
  #drawn = 0
  readonly #prompt: string
  readonly #write: (data: string) => void
  readonly #columns: () => number

  constructor(prompt: string, write: (data: string) => void, columns: () => number) {
    this.#prompt = prompt
    this.#write = write
    this.#columns = columns
  }

  set(text: string) {
    this.text = text
    this.#at = text.length
    this.draw()
  }

  draw() {
    const columns = this.#columns()
    // The colours in the prompt take no room.
    const start = this.#prompt.replace(/\x1b\[[\d;]*m/g, '').length
    const end = start + this.text.length
    const cursor = start + this.#at
    const up = (rows: number) => (rows > 0 ? `\x1b[${rows}A` : '')
    this.#write(`${up(this.#drawn)}\r\x1b[J${this.#prompt}${this.text}${end % columns === 0 ? '\r\n' : ''}${up(Math.floor(end / columns) - Math.floor(cursor / columns))}\r${cursor % columns ? `\x1b[${cursor % columns}C` : ''}`)
    this.#drawn = Math.floor(cursor / columns)
  }

  /** Takes what was typed or pasted. Answers with the line when Enter ends it, and with what came after it. */
  input(data: string): { line: string; rest: string } | undefined {
    for (let i = 0; i < data.length; i++) {
      const escape = /^\x1b(?:\[|O)([\d;]*[A-Za-z~])/.exec(data.slice(i))
      if (escape) {
        i += escape[0].length - 1
        const key = escape[1]!
        if (key === 'D') this.#at = Math.max(0, this.#at - 1)
        else if (key === 'C') this.#at = Math.min(this.text.length, this.#at + 1)
        else if (key === 'H') this.#at = 0
        else if (key === 'F') this.#at = this.text.length
        else if (key === '3~') this.text = this.text.slice(0, this.#at) + this.text.slice(this.#at + 1)
        continue
      }
      const char = data[i]!
      if (char === '\r' || char === '\n') {
        this.#at = this.text.length
        this.draw()
        this.#write('\r\n')
        return { line: this.text, rest: data.slice(i + 1) }
      }
      if (char === '\x7f' || char === '\b') {
        if (this.#at > 0) {
          this.text = this.text.slice(0, this.#at - 1) + this.text.slice(this.#at)
          this.#at--
        }
      } else if (char === '\x01') this.#at = 0
      else if (char === '\x05') this.#at = this.text.length
      else if (char === '\x15') {
        this.text = this.text.slice(this.#at)
        this.#at = 0
      } else if (char >= ' ') {
        this.text = this.text.slice(0, this.#at) + char + this.text.slice(this.#at)
        this.#at++
      }
    }
    this.draw()
    return undefined
  }
}

/** The words of a command, with quotes and backslashes read as a shell does. */
export function split(command: string): string[] {
  const words: string[] = []
  for (const match of command.matchAll(/(?:[^\s"'\\]|\\.|"(?:[^"\\]|\\.)*"?|'[^']*'?)+/g)) {
    words.push(
      match[0].replace(/\\(.)|"((?:[^"\\]|\\.)*)"?|'([^']*)'?/g, (_, escaped?: string, double?: string, single?: string) => escaped ?? double?.replace(/\\(["\\])/g, '$1') ?? single ?? ''),
    )
  }
  return words
}
