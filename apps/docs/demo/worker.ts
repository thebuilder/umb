import { exit, input, machine, resize, type ToWorker } from './node/process.ts'
import cliPackage from '../../../packages/cli/package.json'
import browsePackage from '../../../packages/browse/package.json'
import catalog from '../../../packages/cli/catalog/18.json.gz'
import skill from '../../../packages/cli/skills/umbraco-cli/SKILL.md'

// Runs one command: the real one, over the stand-ins for Node in ./node.
self.addEventListener('message', async ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'input') return input(data.data)
  if (data.type === 'resize') return resize(data.columns, data.rows)
  const origin = 'https://localhost:44300'
  Object.assign(machine, {
    ...data,
    files: {
      '/umb/package.json': JSON.stringify(data.argv[0] === 'browse' ? browsePackage : cliPackage),
      '/umb/catalog/18.json.gz': catalog,
      '/umb/skills/umbraco-cli/SKILL.md': skill,
      '/home/you/site/umb.json': JSON.stringify({ default: 'local', sites: { local: origin } }, null, 2),
      '/home/you/.config/umb/credentials.json': JSON.stringify({ [origin]: { clientId: 'umbraco-back-office-agent', clientSecret: 'demo' } }),
      ...data.files,
    },
  })
  const browse = data.argv[0] === 'browse' && !data.argv.some((a) => a === '--help' || a === '-h')
  process.argv = ['node', 'umb', ...data.argv.slice(browse ? 1 : 0)]
  try {
    await (browse ? import('../../../packages/browse/src/main.ts') : import('../../../packages/cli/src/cli.ts'))
  } catch (error) {
    if ((error as Error).message === 'exit') return
    console.error(String((error as Error).stack ?? error))
  }
  exit()
})
