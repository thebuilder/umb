import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { help } from '../../../packages/cli/src/help.ts'
// @ts-ignore A script without types.
import { reference } from '../scripts/generate-reference.mjs'

const page = readFileSync(new URL('../content/(reference)/commands.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n')

test('the command reference is up to date', () => {
  assert.equal(page, reference(), 'Run "pnpm --filter @thebuilder/umbraco-cli-docs generate:reference"')
})

test('the command reference has every command in the overview', () => {
  const listed = [...help().matchAll(/^ {2}([a-z]+(?:, [a-z]+)*)(?= )/gm)].flatMap((m) => m[1]!.split(', '))
  assert.ok(listed.length > 15)
  for (const command of listed) assert.match(page, new RegExp(`^### ${command}$`, 'm'))
})
