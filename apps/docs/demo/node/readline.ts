import { LineEditor } from '../line.ts'
import { machine, post } from './process.ts'

export const createInterface = () => ({
  question: (prompt: string) =>
    new Promise<string>((resolve) => {
      const editor = new LineEditor(prompt, (data) => process.stdout.write(data), () => machine.columns)
      editor.draw()
      post({ type: 'ask' })
      const read = (chunk: Uint8Array) => {
        const done = editor.input(new TextDecoder().decode(chunk))
        if (!done) return
        process.stdin.off('data', read)
        resolve(done.line)
      }
      process.stdin.on('data', read)
    }),
  /** Nothing closes the prompt here but an answer. */
  once: () => undefined,
  close: () => undefined,
})
