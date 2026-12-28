// Bundles tui into dist, so its compiler (587 MB) is not installed with this package. The CLI stays a dependency.
import { rmSync, readFileSync, writeFileSync } from 'node:fs'
import { build } from 'esbuild'

rmSync('dist', { recursive: true, force: true })
await build({ entryPoints: ['src/main.ts'], outdir: 'dist', bundle: true, platform: 'node', format: 'esm', target: 'node24', external: ['@thebuilder/umbraco-cli'] })

const tui = new URL('../node_modules/tui/', import.meta.url)
const { version } = JSON.parse(readFileSync(new URL('package.json', tui), 'utf8'))
writeFileSync('dist/THIRD_PARTY_NOTICES.txt', `dist/main.js contains tui ${version}, https://github.com/vercel-labs/tui\n\n${readFileSync(new URL('LICENSE', tui), 'utf8')}`)
