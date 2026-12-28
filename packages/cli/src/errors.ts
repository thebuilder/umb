/** Exit codes, so a script can tell what went wrong without reading the message. */
export const Exit = { refused: 1, usage: 2, auth: 3, network: 4, access: 5 } as const

export class CliError extends Error {
  readonly exitCode: number
  constructor(message: string, exitCode: number = Exit.usage) {
    super(message)
    this.exitCode = exitCode
  }
}
