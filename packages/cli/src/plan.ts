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
  /** The part of the fingerprint that is about the item itself, when the rest is about others. Another change in a batch can change those. */
  own?: unknown
  /** The item it changes, when the path does not say so. */
  item?: string
  /** The items it starts or stops pointing at. Without it, the ones in the request. */
  uses?: string[]
  /** What goes along with it, such as the pages below: their ids, and how many there are in all. */
  along?: { ids: string[]; total: number }
  /** The lines in the details that nobody should miss, also when the rest is too long to show. */
  warnings?: string[]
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
  /** For a batch: whether to go ahead with this change. Nothing is printed or asked, and the result goes to `result`. */
  decide?: (plan: Plan, ids: { id: string; own: string }) => boolean
  result?: (result: Result) => void
  /** Called when Umbraco took the write. What comes after it, such as publishing, can still fail. */
  sent?: () => void
}

/** The plan somebody agreed to is not what would happen now. */
export class PlanChanged extends CliError {}

export type Result = { applied: boolean; message: string; [more: string]: unknown }

/** Prints how a write ended, unless another program shows it. */
export const say = (options: WriteOptions, message: string, result: { applied: boolean; [more: string]: unknown } = { applied: true }) => {
  if (options.result) options.result({ ...result, message })
  else if (!options.show) console.log(options.json ? JSON.stringify({ ...result, message }) : message)
}

const fingerprint = (client: Client, plan: Plan, covers = plan.fingerprint) =>
  createHash('sha256')
    .update(JSON.stringify([client.site.origin, plan.method, plan.path, covers ?? [plan.options?.query, plan.options?.json]]))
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
      const reply = await client.request(plan.method, plan.path, plan.options)
      options.sent?.()
      return reply
    } catch (error) {
      await plan.undo?.()
      throw error
    }
  }
  if (options.decide) return options.decide(plan, { id, own: fingerprint(client, plan, plan.own ?? plan.fingerprint) }) ? send() : undefined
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
