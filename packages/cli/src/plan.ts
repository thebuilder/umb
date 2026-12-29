import { createHash } from 'node:crypto'
import type { Client, Reply, RequestOptions } from './client.ts'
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
}

export interface WriteOptions {
  yes?: boolean
  plan?: string
  noInput?: boolean
  /** For a program that draws the screen itself, such as umb browse: it gets the plan with its id, and nothing is printed. */
  show?: (plan: Plan, id: string) => void
}

/** The plan somebody agreed to is not what would happen now. */
export class PlanChanged extends CliError {}

/** Prints what was done, unless another program shows it. */
export const say = (options: WriteOptions, text: string) => {
  if (!options.show) console.log(text)
}

const fingerprint = (client: Client, plan: Plan) =>
  createHash('sha256')
    .update(JSON.stringify([client.site.origin, plan.method, plan.path, plan.fingerprint ?? [plan.options?.query, plan.options?.json]]))
    .digest('hex')
    .slice(0, 8)

/**
 * Shows a write, and sends it only with --yes, or when a person at the terminal says yes. The plan's id covers the site and the
 * whole request, so `--yes --plan <id>` fails on another site, and when the content changed after somebody looked at the plan.
 */
export async function apply(client: Client, plan: Plan, options: WriteOptions): Promise<Reply | undefined> {
  client.assertAccess(plan.method, plan.path)
  const id = fingerprint(client, plan)
  const send = async () => {
    await plan.prepare?.()
    return client.request(plan.method, plan.path, plan.options)
  }
  if (options.plan !== undefined && options.plan !== id) {
    throw new PlanChanged(`The plan is now ${id}, not ${options.plan}. Something changed since. Run it without --yes and look again.`)
  }
  if (!options.yes) {
    if (options.show) return void options.show(plan, id)
    console.log([bold(clean(plan.title)), `on ${client.site.name} (${client.site.origin})`, '', ...(plan.details ?? []).map((line) => diffLine(clean(line))), ...(plan.details?.length ? [''] : [])].join('\n'))
    if (!options.noInput && process.stdin.isTTY && process.stdout.isTTY) {
      if (await confirm('Do it?')) return send()
      console.log(dim('Nothing is changed.'))
      return undefined
    }
    console.log(`Nothing is changed yet. To do it, add: --yes --plan ${id}`)
    return undefined
  }
  return send()
}
