import { type Access, levels, parseAccess } from './access.ts'
import { Client } from './client.ts'
import { addToProject, type Credentials, defaultAccess, isPerson, parseOrigin, projectSite, readProject, saveCredentials, saveHomeChoice, type Site, suggestedOrigin } from './config.ts'
import { CliError, Exit } from './errors.ts'
import { ask, askHidden, confirm } from './prompt.ts'

const clientIdPrefix = 'umbraco-back-office-'

function needTerminal(command: string) {
  if (!isPerson()) {
    throw new CliError(`"${command}" needs a person at a terminal. Ask them to run it, and do not ask for the secret in chat. In CI, set UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET.`, Exit.auth, { askPerson: [command] })
  }
}

/** What to call a site in umb.json. A name that another address has is only taken over when the person says so. */
async function nameFor(origin: string, asked: string | undefined): Promise<string> {
  const known = projectSite(origin)
  if (known && (asked === undefined || asked === known)) return known
  const sites = readProject().file.sites ?? {}
  const usual = defaultAccess(origin) === 'read' ? 'live' : 'local'
  const free = [usual, new URL(origin).hostname, new URL(origin).host].find((n) => !sites[n]) ?? origin
  for (let name = asked ?? (await ask('Name for this site in umb.json', free)); ; name = await ask('Another name', free)) {
    if (!sites[name] || (await confirm(`"${name}" is ${sites[name]} now. Use the name for ${origin} instead?`))) return name
  }
}

/** Gives the name of the site in umb.json. With forHome it is kept as the choice in the home folder instead, and this gives the address. */
export async function login(address: string | undefined, siteName: string | undefined, forHome = false): Promise<string> {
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
  if (forHome) {
    saveHomeChoice(origin)
    console.error(`\nSigned in to Umbraco ${version}.\nThe credentials are in ${store}.`)
    return origin
  }
  const name = await nameFor(origin, siteName)
  const project = addToProject(name, origin)
  console.error(`\nSigned in to Umbraco ${version}.\nThe credentials are in ${store}, outside the project.\n${project} holds the address and is safe to commit.`)
  return name
}

export async function setAccess(site: Site, level: Access) {
  if (site.fromEnv) throw new CliError(`The credentials for ${site.origin} come from UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET. Set UMBRACO_ACCESS=${level} next to them instead.`)
  needTerminal(`umb access ${level} --site ${projectSite(site.origin) ?? site.origin}`)
  if (!site.credentials) throw new CliError(`Run "umb login ${site.origin}" first.`, Exit.auth)
  if ((await ask(`Give agents "${level}" access to ${site.origin}? Type yes`)) !== 'yes') throw new CliError('Nothing changed.')
  saveCredentials(site.origin, { ...site.credentials, access: level })
  console.error(`${site.name} now has "${level}" access.`)
}
