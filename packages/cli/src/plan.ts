import { createHash } from 'node:crypto'
import type { Client, Reply, RequestOptions } from './client.ts'
import { isAgent } from './config.ts'
import { CliError } from './errors.ts'
import { confirm } from './prompt.ts'
import { bold, clean, diffLine, dim } from './style.ts'

export interface Plan {
  /** What happens, as an instruction: "Update document ...". */
  title: string
  method: string
  path: string
  options?: RequestOptions
  /** Lines that show the change. */
  details?: string[]
  /** What the fingerprint covers, when the request holds something random such as a new id. */
  fingerprint?: unknown
  /** Runs once the write is accepted, just before it, for something the request needs such as an uploaded file. */
  prepare?: () => Promise<unknown>
  /** Takes back what `prepare` made when the write fails. */
  undo?: () => Promise<unknown>
}

export interface WriteOptions {
  yes?: boolean
  plan?: string
  noInput?: boolean
  /** Prints the plan and the result as JSON, and never asks. */
  json?: boolean
  /** For a program that draws the screen itself, such as umb browse: it gets the plan with its id, and nothing is printed. */
  show?: (plan: Plan, id: string) => void
}

/** The plan somebody agreed to is not what would happen now. */
export class PlanChanged extends CliError {}

/** Prints how a write ended, unless another program shows it. */
export const say = (options: WriteOptions, message: string, result: { applied: boolean; [more: string]: unknown } = { applied: true }) => {
  if (!options.show) console.log(options.json ? JSON.stringify({ ...result, message }) : message)
}

const fingerprint = (client: Client, plan: Plan) =>
  createHash('sha256')
    .update(JSON.stringify([client.site.origin, plan.method, plan.path, plan.fingerprint ?? [plan.options?.query, plan.options?.json]]))
    .digest('hex')
    .slice(0, 8)

/**
 * Shows a write, and sends it only with --yes or --plan, or when a person at the terminal says yes. The plan's id covers the site and the
 * whole request, so `--plan <id>` fails on another site, and when the content changed after somebody looked at the plan.
 */
export async function apply(client: Client, plan: Plan, options: WriteOptions): Promise<Reply | undefined> {
  client.assertAccess(plan.method, plan.path)
  const id = fingerprint(client, plan)
  const send = async () => {
    await plan.prepare?.()
    try {
      return await client.request(plan.method, plan.path, plan.options)
    } catch (error) {
      await plan.undo?.()
      throw error
    }
  }
  if (options.plan !== undefined && options.plan !== id) {
    throw new PlanChanged(`The plan is now ${id}, not ${options.plan}. The content or the command is not the same as in that plan. Run it without --plan and look again.`)
  }
  if (!options.yes) {
    if (options.show) return void options.show(plan, id)
    if (options.json) {
      console.log(JSON.stringify({ applied: false, plan: id, title: plan.title, site: client.site.name, address: client.site.origin, method: plan.method, path: plan.path, details: plan.details ?? [] }))
      return undefined
    }
    console.log([bold(clean(plan.title)), `on ${client.site.name} (${client.site.origin})`, '', ...(plan.details ?? []).map((line) => diffLine(clean(line))), ...(plan.details?.length ? [''] : [])].join('\n'))
    if (!options.noInput && process.stdin.isTTY && process.stdout.isTTY && !isAgent()) {
      if (await confirm('Do it?')) return send()
      console.log(dim('Nothing is changed.'))
      return undefined
    }
    console.log(`Nothing is changed yet. To do it, add: --plan ${id}`)
    return undefined
  }
  return send()
}
