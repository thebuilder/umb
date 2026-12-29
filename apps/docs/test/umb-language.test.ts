import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { umbLanguage } from '../umb-language.ts'

// Shiki comes with Blume.
const { createHighlighter } = await import(pathToFileURL(createRequire(import.meta.resolve('blume/package.json')).resolve('shiki')).href)
const highlighter = await createHighlighter({ langs: [umbLanguage], themes: ['github-dark'] })

/** The pieces of a text that get a colour of their own, by that colour in the dark theme. */
function coloured(text: string) {
  const lines = highlighter.codeToTokensBase(text, { lang: 'umb', theme: 'github-dark' })
  const plain = '#E1E4E8'
  return lines.flat().filter((t: { color: string }) => t.color !== plain).map((t: { content: string; color: string }) => [t.content.trim(), t.color])
}
const [purple, blue, string, orange, green, red] = ['#B392F0', '#79B8FF', '#9ECBFF', '#FFAB70', '#85E89D', '#FDAEB7']

test('a command shows its name, flags, placeholders and quoted text', () => {
  assert.deepEqual(coloured('umb set <id> title="A b" [--no-input]'), [['umb set', purple], ['<id>', orange], ['"A b"', string], ['--no-input', blue]])
})

test('a comment after a command is grey, and an address with a # is not', () => {
  assert.deepEqual(coloured('umb api redirect  # search "it"\numb get /a#b'), [['umb api', purple], ['# search "it"', '#6A737D'], ['umb get', purple]])
})

test('a change shows what goes and what comes', () => {
  assert.deepEqual(coloured('  - "Old"\n  + "New"'), [['- "Old"', red], ['+ "New"', green]])
})

test('a sentence that mentions umb stays plain, and so does a hyphen in a word', () => {
  assert.deepEqual(coloured('It is a draft until you run: umb publish 1-2--x'), [])
})
