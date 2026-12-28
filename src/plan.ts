import { createHash } from 'node:crypto'
import type { Client, Reply, RequestOptions } from './client.ts'
import { CliError } from './errors.ts'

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
}

export interface WriteOptions {
  yes?: boolean
  plan?: string
}

const fingerprint = (plan: Plan) =>
  createHash('sha256')
    .update(JSON.stringify([plan.method, plan.path, plan.fingerprint ?? [plan.options?.query, plan.options?.json]]))
    .digest('hex')
    .slice(0, 8)

/**
 * Shows a write, and sends it only with --yes. The plan's id covers the whole request, so
 * `--yes --plan <id>` fails when the content changed after somebody looked at the plan.
 */
export async function apply(client: Client, plan: Plan, options: WriteOptions): Promise<Reply | undefined> {
  client.assertAccess(plan.method, plan.path)
  const id = fingerprint(plan)
  if (options.plan && options.plan !== id) {
    throw new CliError(`The plan is now ${id}, not ${options.plan}. Something changed since. Run it without --yes and look again.`)
  }
  if (!options.yes) {
    console.log([`Plan ${id} for ${client.site.name} (${client.site.origin})`, plan.title, ...(plan.details ?? []), '', `Nothing is changed yet. To do it, add: --yes --plan ${id}`].join('\n'))
    return undefined
  }
  return client.request(plan.method, plan.path, plan.options)
}
