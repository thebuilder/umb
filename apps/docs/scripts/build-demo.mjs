// Builds the landing page's terminal: the real umb and umb browse, over the stand-ins for Node in demo/node.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { transcripts } from '../demo/transcripts.mjs'

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const outdir = path('../public/demo')
const node = (name) => path(`../demo/node/${name}.ts`)

rmSync(outdir, { recursive: true, force: true })
await build({
  entryPoints: { terminal: path('../demo/terminal.ts'), worker: path('../demo/worker.ts') },
  outdir,
  bundle: true,
  splitting: true,
  minify: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  loader: { '.gz': 'binary', '.md': 'text' },
  define: { global: 'globalThis' },
  alias: {
    '@thebuilder/umbraco-cli': path('../../../packages/cli/src/index.ts'),
    'node:child_process': node('child_process'),
    'node:crypto': node('crypto'),
    'node:fs': node('fs'),
    'node:http': node('http'),
    'node:https': node('http'),
    'node:os': node('os'),
    'node:path': 'path-browserify',
    'node:readline/promises': node('readline'),
    'node:tty': node('tty'),
    'node:url': node('url'),
    'node:util': node('util'),
    'node:zlib': node('zlib'),
  },
  plugins: [
    {
      name: 'package-files',
      setup({ onLoad }) {
        onLoad({ filter: /packages[\\/](cli|browse)[\\/]src[\\/].*\.ts$/ }, ({ path: file }) => {
          // Where the packages look for the files that come with them. demo/worker.ts puts them there.
          return { contents: readFileSync(file, 'utf8').replaceAll('import.meta.url', '"file:///umb/dist/cli.js"'), loader: 'ts' }
        })
      },
    },
  ],
})

mkdirSync(path('../.generated'), { recursive: true })
writeFileSync(path('../.generated/transcripts.json'), JSON.stringify(await transcripts()))
console.log('Built the terminal demo.')
