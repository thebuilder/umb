import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { join } from 'node:path'
import { cacheDir, isPerson, writePrivate } from './config.ts'

const day = 24 * 60 * 60 * 1000
const path = () => join(cacheDir(), 'update.json')

interface Known {
  /** When npm was last asked, and what it said. */
  checked?: number
  latest?: string
  /** When the person was last told. */
  told?: number
}

function known(): Known {
  try {
    return JSON.parse(readFileSync(path(), 'utf8'))
  } catch {
    return {}
  }
}

/** The newest version on npm, or on the registry npm is set to. Undefined when it does not answer. */
export function latestVersion(): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      const url = new URL('@thebuilder%2fumbraco-cli/latest', `${(process.env.npm_config_registry || 'https://registry.npmjs.org').replace(/\/+$/, '')}/`)
      const module = url.protocol === 'http:' ? http : https
      const request = module.request(url, { method: 'GET', headers: { accept: 'application/json' }, timeout: 3000, agent: new module.Agent({ proxyEnv: process.env } as https.AgentOptions) }, (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('error', () => resolve(undefined))
        response.on('end', () => {
          try {
            const { version } = JSON.parse(Buffer.concat(chunks).toString())
            resolve(/^\d+\.\d+\.\d+$/.test(version) ? version : undefined)
          } catch {
            resolve(undefined)
          }
        })
      })
      request.on('timeout', () => request.destroy(new Error('timeout')))
      request.on('error', () => resolve(undefined))
      request.end()
    } catch {
      resolve(undefined)
    }
  })
}

export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((v) => v.split(/[.-]/).map(Number)) as [number[], number[]]
  const at = [0, 1, 2].find((i) => a[i] !== b[i])
  return at !== undefined && a[at]! > b[at]!
}

/** Asks npm and keeps the answer for the next command. Runs on its own, so no command waits for it. */
export async function checkForUpdate() {
  const latest = await latestVersion()
  if (latest) writePrivate(path(), JSON.stringify({ ...known(), latest }))
}

export const installCommand = (withBrowse: boolean) => `npm install --global @thebuilder/umbraco-cli${withBrowse ? ' @thebuilder/umbraco-browse' : ''}`

/** Tells a person about a new version, at most once a day. Never an agent, CI or npx, and it installs nothing. */
export function updateNotice(version: string, browse: () => boolean) {
  const script = process.argv[1]
  if (!isPerson() || process.env.CI || process.env.NO_UPDATE_NOTIFIER || !script || !existsSync(script) || import.meta.url.includes('/_npx/')) return
  try {
    const now = Date.now()
    const state = known()
    const old = (at = 0) => now - at > day
    const tell = state.latest !== undefined && isNewer(state.latest, version) && old(state.told)
    if (tell) console.error(`\numb ${state.latest} is out. This is ${version}. To update: ${installCommand(browse())}`)
    const check = old(state.checked)
    if (tell || check) writePrivate(path(), JSON.stringify({ ...state, ...(tell ? { told: now } : {}), ...(check ? { checked: now } : {}) }))
    if (check) {
      const child = spawn(process.execPath, [...process.execArgv, script], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, UMB_CHECK_UPDATE: '1' } })
      child.on('error', () => undefined)
      child.unref()
    }
  } catch {
    // The command itself is done. A cache that cannot be written is no reason to fail it.
  }
}
