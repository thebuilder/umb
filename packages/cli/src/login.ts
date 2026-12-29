import { type Access, levels, parseAccess } from './access.ts'
import { Client } from './client.ts'
import { addToProject, type Credentials, defaultAccess, parseOrigin, saveCredentials, type Site, suggestedOrigin } from './config.ts'
import { CliError, Exit } from './errors.ts'
import { ask, askHidden } from './prompt.ts'

const clientIdPrefix = 'umbraco-back-office-'

function needTerminal(command: string) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new CliError(`"${command}" needs a person at a terminal. Ask them to run it, and do not ask for the secret in chat. In CI, set UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET.`, Exit.auth)
  }
}

/** Gives the name of the site in umb.json. */
export async function login(address: string | undefined, siteName: string | undefined): Promise<string> {
  needTerminal('umb login')
  console.error(`Create an API user first: Users > Create > API user, then add client credentials to it.
What its user group may do in Umbraco is what the agent may do.\n`)
  const origin = parseOrigin(address ?? (await ask('Site address', suggestedOrigin())))
  const id = await ask(`Client id (with or without ${clientIdPrefix})`)
  if (!id) throw new CliError('The client id is needed.')
  const clientSecret = await askHidden('Client secret')
  if (!clientSecret) throw new CliError('The client secret is needed.')
  const apiKey = (await askHidden('Delivery API key, for previews and private sites (empty to skip)')) || undefined
  const access = parseAccess(await ask(`Access for agents (${levels.join(', ')})`, defaultAccess(origin)))
  const credentials: Credentials = { clientId: id.startsWith(clientIdPrefix) ? id : clientIdPrefix + id, clientSecret, apiKey, access }

  const client = new Client({ name: origin, origin, credentials, access })
  const { version } = await client.get('server/information')
  const store = saveCredentials(origin, credentials)
  const name = siteName ?? (await ask('Name for this site in umb.json', defaultAccess(origin) === 'read' ? 'live' : 'local'))
  const project = addToProject(name, origin)
  console.error(`\nSigned in to Umbraco ${version}.\nThe credentials are in ${store}, outside the project.\n${project} holds the address and is safe to commit.`)
  return name
}

export async function setAccess(site: Site, level: Access) {
  needTerminal(`umb access ${level}`)
  if (site.fromEnv) throw new CliError(`The credentials for ${site.origin} come from UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET. Set UMBRACO_ACCESS=${level} next to them instead.`)
  if (!site.credentials) throw new CliError(`Run "umb login ${site.origin}" first.`, Exit.auth)
  if ((await ask(`Give agents "${level}" access to ${site.origin}? Type yes`)) !== 'yes') throw new CliError('Nothing changed.')
  saveCredentials(site.origin, { ...site.credentials, access: level })
  console.error(`${site.name} now has "${level}" access.`)
}
