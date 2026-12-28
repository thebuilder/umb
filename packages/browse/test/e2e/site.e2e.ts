// Opens every page near the top of a real site, and only reads.
// UMBRACO_BASE_URL, UMBRACO_CLIENT_ID and UMBRACO_CLIENT_SECRET, or the site in umb.json.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Client, loadCatalog, resolveSite } from '@thebuilder/umbraco-cli'
import { createTestApp } from 'tui'
import { createBrowser } from '../../src/app.ts'
import { Site } from '../../src/site.ts'

const client = new Client(resolveSite(), { quiet: true })
const site = new Site(client, await loadCatalog(client))

for (const kind of site.kinds) {
  test(`every ${kind} page reads as text`, async () => {
    const browser = createBrowser(site, { title: 'test', open: async () => true, exit: () => {}, redraw: () => app.frame.redraw() })
    const app = createTestApp({ ...browser, columns: 160, rows: 120 })
    const press = async (key: string) => {
      app.press(key)
      await browser.idle()
      app.settle()
      return app.screen().map((row) => row.split('││')[1]?.replace(/│$/, '').trim() ?? '').join('\n').trim()
    }
    await browser.idle()
    for (let i = 0; i < site.kinds.indexOf(kind); i++) await press('m')
    let seen = 0
    let last = ''
    for (let i = 0; i < 60; i++) {
      // Right opens an item with children, and goes to the page of any other.
      const page = await press('right')
      if (app.screen().at(-1)!.includes('← tree')) await press('left')
      if (page === last) break
      last = page
      seen++
      assert.doesNotMatch(page, /returned \d{3}|Reading\.\.\.|→ \.\.\.|▣ \.\.\./, 'it was read, and every name was found')
      assert.doesNotMatch(page, /[{[]"|": |<\/?[a-z]+[ >]|umb:\/\//, 'no JSON or markup is left')
      await press('down')
    }
    if (kind !== 'element') assert.ok(seen > 3, `${seen} pages`)
  })
}
