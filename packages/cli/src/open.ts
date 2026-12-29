import { spawn } from 'node:child_process'
import type { Client } from './client.ts'
import { isPerson } from './config.ts'
import { editorUrl, type Target } from './content.ts'
import { CliError } from './errors.ts'
import { clean } from './style.ts'

/** How long an opener gets to fail. Some stay until the browser closes, so one that still runs has worked. */
const patience = 2000

/** Opens a page in the person's browser. False when there is none, for example over SSH. */
export function openUrl(url: string): Promise<boolean> {
  const [command, args] = { darwin: ['open', [url]] as const, win32: ['rundll32', ['url.dll,FileProtocolHandler', url]] as const }[process.platform as string] ?? (['xdg-open', [url]] as const)
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    const finish = (opened: boolean) => {
      clearTimeout(timer)
      child.unref()
      resolve(opened)
    }
    const timer = setTimeout(() => finish(true), patience)
    child.on('error', () => finish(false))
    child.on('exit', (code) => finish(code === 0))
  })
}

/** Where visitors see an item. In several languages, the first one unless a culture is given. */
async function published(client: Client, { kind, id }: Target, culture?: string): Promise<string> {
  const infos: any[] = kind === 'element' ? [] : ((await client.get(`${kind}/urls`, { id }))[0]?.urlInfos ?? [])
  const { url } = infos.find((u) => u.url && (!culture || !u.culture || u.culture.toLowerCase() === culture.toLowerCase())) ?? {}
  const address = url && URL.canParse(url, client.site.origin) ? new URL(url, client.site.origin) : undefined
  if (!address || !/^https?:$/.test(address.protocol)) throw new CliError(`It has no address for visitors${culture ? ` in ${culture}` : ''}. Leave out --published to open it in the backoffice.`)
  return address.href
}

/** Opens the backoffice, or the published page. An agent gets the address, and no window opens on the person's screen. */
export async function open(client: Client, target: Target | undefined, options: { published?: boolean; culture?: string }) {
  if (!target && options.culture) throw new CliError('--culture is for a page. Name one: umb open <id or path> --published --culture da-DK')
  const url = options.published ? (target ? await published(client, target, options.culture) : client.site.origin) : target ? editorUrl(client, target.kind, target.id) : `${client.site.origin}/umbraco`
  console.log(clean(url))
  if (isPerson() && !(await openUrl(url))) console.error('No browser opened. Copy the address above.')
}
