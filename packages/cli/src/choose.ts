import { addToProject, defaultAccess, homeChoice, inHomeFolder, isPerson, NoSite, type ProjectSite, projectSites, readCredentials, resolveSite, saveChoice, saveHomeChoice, type Site } from './config.ts'
import { CliError } from './errors.ts'
import { login } from './login.ts'
import { select } from './prompt.ts'
import { clean } from './style.ts'

const another = 'Sign in to another site'

/** Asks for one of the project's sites. Undefined means another one. */
async function pick(sites: ProjectSite[], current?: string): Promise<string | undefined> {
  const room = Math.max(...sites.map((s) => s.name.length))
  const rows = sites.map((s) => `${clean(s.name).padEnd(room)}  ${[clean(s.address), s.isDefault ? 'default' : '', s.signedIn ? '' : 'not signed in'].filter(Boolean).join(', ')}`)
  const index = await select('Which site?', [...rows, another], Math.max(0, sites.findIndex((s) => s.name === current)))
  return sites[index]?.name
}

/** The site to use. A person is asked when nothing says which, and the answer is kept. An agent gets the error. */
export async function chooseSite(requested?: string, options: { noInput?: boolean } = {}): Promise<Site> {
  try {
    return resolveSite(requested)
  } catch (error) {
    if (!(error instanceof NoSite) || !isPerson() || options.noInput) throw error
    const sites = projectSites()
    if (sites.length) {
      const name = await pick(sites)
      if (name) saveChoice(name)
      else await login(undefined, undefined)
      return resolveSite(name)
    }
    return setUp()
  }
}

/** Without an umb.json a person picks from the sites they are signed in to. It is kept in a new umb.json, or in the home folder just for them. */
async function setUp(requested?: string): Promise<Site> {
  const saved = Object.keys(readCredentials())
  const home = inHomeFolder()
  let origin: string | undefined
  if (requested) {
    const address = URL.canParse(requested) ? new URL(requested).origin : undefined
    origin = saved.find((s) => s === address || new URL(s).host === requested)
    if (!origin) throw new CliError(`You are not signed in to "${requested}". ${saved.length ? `Signed in to: ${saved.join(', ')}. ` : ''}Run "umb login" to sign in.`)
  } else {
    // Without a site to pick this says how to sign in.
    if (!saved.length) return resolveSite()
    const current = homeChoice()
    origin = saved[await select(home ? 'Which site?' : 'No site is set up here. Which one is this project for?', [...saved, another], current ? saved.indexOf(current) : 0)]
    if (!origin) return resolveSite(await login(undefined, undefined, home))
  }
  if (home) saveHomeChoice(origin)
  else console.error(`Saved in ${addToProject(defaultAccess(origin) === 'read' ? 'live' : 'local', origin)}.\n`)
  return resolveSite(origin)
}

function envWins() {
  if (process.env.UMBRACO_BASE_URL?.trim()) console.error('UMBRACO_BASE_URL is set in this terminal and wins over this.')
}

/** Switches the site for this person in this project. */
export async function use(requested?: string) {
  if (!isPerson()) throw new CliError(`"umb use" is for a person at a terminal, and changes nothing for agents. Add --site ${requested ?? '<name>'} to each command instead.`)
  let sites = projectSites()
  if (!sites.length) {
    const site = await setUp(requested)
    console.log(`Using ${site.name} (${site.origin}).`)
    return envWins()
  }
  let name = requested
  if (!name) {
    let current: string | undefined
    try {
      current = resolveSite().name
    } catch (error) {
      if (!(error instanceof NoSite)) throw error
    }
    name = await pick(sites, current)
    if (!name) {
      name = await login(undefined, undefined)
      sites = projectSites()
    }
  }
  const site = sites.find((s) => s.name === name)
  if (!site) throw new CliError(`No site "${name}" in umb.json. Known sites: ${sites.map((s) => s.name).join(', ')}.`)
  saveChoice(site.name)
  const main = sites.find((s) => s.isDefault)
  console.log(`Using ${clean(site.name)} (${clean(site.address)}).${main && main !== site ? ` Agents stay on ${clean(main.name)}, the default in umb.json.` : ''}`)
  if (!site.signedIn) console.error(`You are not signed in to it. Run "umb login ${clean(site.address)}".`)
  envWins()
}
