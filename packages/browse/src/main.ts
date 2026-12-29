#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { chooseSite, CliError, Client, loadCatalog, projectSites, resolveSite, type Site as Address } from '@thebuilder/umbraco-cli'
import { runApp } from 'tui'
import { createBrowser } from './app.ts'
import { Site } from './site.ts'

const usage = `umb-browse [--site <name or address>]

Browse an Umbraco site in the terminal: the content tree, pages, media and search. Change simple values
and publish, if your access level allows it.
It uses the site and sign-in of the umb command. Sign in with "npx @thebuilder/umbraco-cli login <address>".`

/** Opens a page in the person's browser. False when there is none, for example over SSH. */
function openUrl(url: string): Promise<boolean> {
  const [command, args] = { darwin: ['open', [url]] as const, win32: ['rundll32', ['url.dll,FileProtocolHandler', url]] as const }[process.platform as string] ?? (['xdg-open', [url]] as const)
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true })
    child.on('error', () => resolve(false))
    child.on('exit', (code) => resolve(code === 0))
    child.unref()
  })
}

/** macOS's own terminal ignores the terminal's way to copy. Over SSH only that way reaches the person. */
const copy = (text: string) => process.platform === 'darwin' && !process.env.SSH_CONNECTION && spawnSync('pbcopy', { input: text }).status === 0

async function main() {
  let options: { site?: string; help?: boolean; version?: boolean }
  try {
    options = parseArgs({ options: { site: { type: 'string', short: 's' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' } } }).values
  } catch (error) {
    throw new CliError(`${(error as Error).message}\n\n${usage}`)
  }
  if (options.help) return console.log(usage)
  if (options.version) return console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new CliError('This needs a person at a terminal. In a script, use "umb tree", "umb get" and "umb find".')

  const connect = async (address: Address) => {
    const client = new Client(address, { quiet: true })
    const [catalog, server] = await Promise.all([loadCatalog(client), client.get('server/information')])
    return () =>
      (browser = createBrowser(new Site(client, catalog), {
        title: `${address.name}  Umbraco ${server.version.split('+')[0]}`,
        open: openUrl,
        copy,
        exit: () => app.exit(0),
        redraw: () => app.redraw(),
        sites: projectSites,
        connect: (name) => connect(resolveSite(name)),
      }))
  }
  const first = await chooseSite(options.site)
  process.stderr.write(`Reading ${first.origin}...`)
  const enter = await connect(first).finally(() => process.stderr.write('\r\x1b[K'))
  // Another site gets a browser of its own, so nothing from the last one stays behind.
  let browser: ReturnType<typeof createBrowser>
  enter()
  const app = runApp({ view: (frame) => browser.view(frame), keys: (key, frame) => browser.keys!(key, frame) })
  process.exitCode = await app.done()
}

if (Number.parseInt(process.versions.node, 10) < 24) {
  console.error(`umb-browse needs Node.js 24 or later. This is ${process.version}.`)
  process.exitCode = 2
} else {
  try {
    await main()
  } catch (error) {
    if (!(error instanceof CliError)) throw error
    console.error(error.message)
    process.exitCode = error.exitCode
  }
}
