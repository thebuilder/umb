// Rebuilds catalog/<major>.json.gz from two API documents.
// node scripts/catalog.mjs <version> <management.json> <delivery.json>
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

const [version, management, delivery] = process.argv.slice(2)
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const source = `the catalogue bundled for Umbraco ${version}, because the site serves no API documents. APIs from packages are not in it`
const data = JSON.stringify({ source, apis: { management: read(management), delivery: read(delivery) } })
writeFileSync(new URL(`../catalog/${version.split('.')[0]}.json.gz`, import.meta.url), gzipSync(data, { level: 9 }))
