import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { writePrivate } from '../src/config.ts'

test('a file is replaced while another umb reads it', async () => {
  // Windows refuses to replace a file that is open at that moment.
  const folder = mkdtempSync(join(tmpdir(), 'umb-config-'))
  const file = join(folder, 'choices.json')
  writePrivate(file, '0')
  const reader = spawn(process.execPath, ['-e', `const { readFileSync } = require('node:fs'); console.log('reading'); for (;;) try { readFileSync(${JSON.stringify(file)}) } catch {}`])
  try {
    await new Promise((resolve) => reader.stdout.once('data', resolve))
    for (let i = 1; i <= 300; i++) writePrivate(file, String(i))
    assert.equal(readFileSync(file, 'utf8'), '300')
    assert.deepEqual(readdirSync(folder), ['choices.json'])
  } finally {
    reader.kill()
  }
})
