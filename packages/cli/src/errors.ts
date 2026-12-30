/** Exit codes, so a script can tell what went wrong without reading the message. */
export const Exit = { refused: 1, usage: 2, auth: 3, network: 4, access: 5 } as const

export class CliError extends Error {
  readonly exitCode: number
  /** Commands that help from here and that an agent may run as they are. For --json. Never from what a site answered. */
  readonly next?: string[]
  /** Commands that only the person may run. */
  readonly askPerson?: string[]
  /** More fields for the error with --json. */
  readonly data?: Record<string, unknown>
  constructor(message: string, exitCode: number = Exit.usage, more: { next?: string[]; askPerson?: string[]; data?: Record<string, unknown> } = {}) {
    super(message)
    this.exitCode = exitCode
    this.next = more.next
    this.askPerson = more.askPerson
    this.data = more.data
  }
}
