// Records the demo's sample content from a real site into site.json: node demo/record.mjs
// Uses UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET. The site is the sample of
// thebuilder/umbraco-delivery-api-inspector on Umbraco 18. Only needed to change the content.
import { writeFileSync } from 'node:fs'
import { Client, resolveSite } from '@thebuilder/umbraco-cli'

const client = new Client(resolveSite())
/** Pages of the sample that only its own tests need. */
const leftOut = ['Second site', 'Reading list', 'Hidden courtyard', 'Photo essay']

async function walk(kind, keep = () => true) {
  const nodes = []
  const level = async (path, query) => {
    const { items } = await client.get(`tree/${kind}/${path}`, { ...query, take: 200 })
    for (const { ancestors, ...item } of items) {
      if (!keep(item)) continue
      nodes.push(item)
      if (item.hasChildren) await level('children', { parentId: item.id })
    }
  }
  await level('root', {})
  return nodes
}

const trees = {}
const entities = {}
const items = {}
const urls = {}
const delivery = {}
const keep = (item) => !leftOut.includes(item.variants?.[0]?.name)
for (const kind of ['document', 'media', 'element', 'document-type', 'media-type', 'data-type', 'template']) {
  trees[kind] = await walk(kind, keep)
  const ids = trees[kind].filter((n) => !n.isFolder).map((n) => n.id)
  entities[kind] = []
  items[kind] = []
  for (const id of ids) {
    entities[kind].push(await client.get(`${kind}/${id}`))
    items[kind].push(...(await client.get(`item/${kind}`, { id })))
    if (kind === 'document' || kind === 'media') urls[id] = (await client.get(`${kind}/urls`, { id }))[0]?.urlInfos ?? []
    if (kind === 'document') {
      const reply = await client.request('GET', `/umbraco/delivery/api/v2/content/item/${id}`, { tolerate: [404] })
      if (reply.status === 200) delivery[id] = reply.data
    }
  }
}

// The kept pages must not point at a page that is not there.
const known = new Set(Object.values(trees).flat().map((n) => n.id))
for (const page of entities.document) {
  for (const value of page.values) {
    if (Array.isArray(value.value)) value.value = value.value.filter((v) => !v?.unique || known.has(v.unique))
  }
}
// English first, because that is what "umb browse" starts with.
for (const list of [...Object.values(trees), ...Object.values(entities), ...Object.values(items)]) {
  for (const item of list) item.variants?.sort((a, b) => (b.culture ?? '').localeCompare(a.culture ?? ''))
}
const mornings = entities.document.find((d) => d.variants[0].name === 'Harbour mornings')
mornings.values.find((v) => v.alias === 'summary').value = 'Coffee by the water before the first ferry leaves.'

const user = await client.get('user/current')
const server = await client.get('server/information')
const site = {
  server: { ...server, version: server.version.split('+')[0] },
  user: { name: 'Agent', isAdmin: false, allowedSections: ['Umb.Section.Content', 'Umb.Section.Library', 'Umb.Section.Media', 'Umb.Section.Settings'], languageIsoCode: user.languageIsoCode },
  languages: (await client.get('language')).items,
  schemas: (await client.get('data-type/schemas/batch', { id: trees['data-type'].filter((n) => !n.isFolder).map((n) => n.id) })).items,
  trees,
  entities,
  items,
  urls,
  delivery,
}
const json = JSON.stringify(site)
  .replaceAll('Delivery API Inspector example', 'Harbour guide')
  .replaceAll('A small site with blocks, pickers and images, to see what the Delivery API returns for each page.', 'What to see, eat and do by the water.')
  .replaceAll('"Example ', '"')
writeFileSync(new URL('site.json', import.meta.url), `${json}\n`)
console.log(`${json.length} characters, ${trees.document.length} pages`)
