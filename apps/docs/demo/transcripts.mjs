// Output of the real umb for the landing page: the terminal's first screen as HTML, for before its script has
// run, and what an agent sees when it makes a change.
import { spawn } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { first } from './first.ts'
import { split } from './line.ts'
import { createSite, emptyState } from './server.ts'
import { theme } from './theme.ts'

const cli = fileURLToPath(import.meta.resolve('@thebuilder/umbraco-cli/package.json')).replace(/package\.json$/, 'dist/cli.js')
const terminal = 'data:text/javascript,for (const s of [process.stdin, process.stdout, process.stderr]) s.isTTY = true'
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const styles = { 1: 'font-weight:700', 2: 'opacity:.6', 31: `color:${theme.red}`, 32: `color:${theme.green}`, 33: `color:${theme.yellow}` }

/** The colours umb uses, as spans. It never puts one inside another. */
const toHtml = (text) => escape(text.replace(/\x1b\[\d*[A-LN-Za-ln-z]/g, '')).replace(/\x1b\[(\d+)m([^\x1b]*)\x1b\[\d+m/g, (_, code, inside) => `<span style="${styles[code]}">${inside}</span>`)

export async function transcripts() {
  const content = JSON.parse(readFileSync(new URL('site.json', import.meta.url), 'utf8'))
  const site = createSite(content, emptyState())
  const server = createServer(async (request, response) => {
    const body = Buffer.concat(await request.toArray()).toString()
    const answer = site.handle(request.method, new URL(request.url, 'http://localhost'), body.startsWith('{') ? JSON.parse(body) : undefined)
    response.writeHead(answer.status, { ...answer.headers, 'content-type': 'application/json' }).end(answer.data === undefined ? '' : JSON.stringify(answer.data))
  })
  await new Promise((done) => server.listen(0, 'localhost', done))
  const origin = `http://localhost:${server.address().port}`
  const home = mkdtempSync(join(tmpdir(), 'umb-demo-'))
  const run = (command, person = true) =>
    new Promise((resolve, reject) => {
      // Only what a program needs to run: the variables of an agent that builds this would change what umb shows.
      const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot ?? '', NO_UPDATE_NOTIFIER: '1', HOME: home, LOCALAPPDATA: home, ...(person ? { FORCE_COLOR: '1' } : { NO_COLOR: '1' }), UMBRACO_BASE_URL: origin, UMBRACO_CLIENT_ID: 'demo', UMBRACO_CLIENT_SECRET: 'demo' }
      const child = spawn(process.execPath, [...(person ? ['--import', terminal] : []), cli, ...split(command).slice(1)], { env, cwd: home })
      let output = ''
      const add = (data) => {
        output += data
        // It waits for an answer, and the page shows it waiting.
        if (output.includes('[y/N]')) child.kill()
      }
      child.stdout.on('data', add)
      child.stderr.on('data', add)
      child.on('close', (code) => (code && !output.includes('[y/N]') ? reject(new Error(`${command} failed:\n${output}`)) : resolve(output)))
    })
  try {
    const local = (text) => text.replaceAll(new RegExp(`localhost:\\d+ \\(${origin}\\)`, 'g'), 'local (https://localhost:44300)')
    let screen = ''
    for (const command of first) screen += `$ ${escape(command)}\n${toHtml(await run(command))}`
    const change = first.at(-1)
    const plan = await run(change, false)
    const go = `${change} --plan ${/--plan (\w+)/.exec(plan)[1]}`
    return { screen: local(screen), agent: local(`$ ${change}\n${plan}\n$ ${go}\n${await run(go, false)}`).trimEnd() }
  } finally {
    server.close()
    rmSync(home, { recursive: true, force: true })
  }
}
