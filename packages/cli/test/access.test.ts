import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accessFor, normalizePath } from '../src/access.ts'

const api = '/umbraco/management/api/v1'
const needs = (method: string, path: string) => accessFor(method, normalizePath(path))

test('reading needs read, changing needs write, deleting needs delete', () => {
  assert.equal(needs('GET', `${api}/document/1`), 'read')
  assert.equal(needs('PUT', `${api}/document/1`), 'write')
  assert.equal(needs('PUT', `${api}/document/1/move-to-recycle-bin`), 'write')
  assert.equal(needs('DELETE', `${api}/recycle-bin/document`), 'delete')
})

test('questions asked with POST or PUT need only read', () => {
  assert.equal(needs('POST', `${api}/document/validate`), 'read')
  assert.equal(needs('PUT', '/umbraco/management/api/v1.1/document/1/validate'), 'read')
  assert.equal(needs('POST', `${api}/install/validate-database`), 'admin')
})

test('writes to users and the installation need admin, however the path is written', () => {
  assert.equal(needs('POST', `${api}/user`), 'admin')
  assert.equal(needs('POST', `${api}/%75ser`), 'admin')
  assert.equal(needs('POST', '/UMBRACO/Management/API/v1/User-Group'), 'admin')
  assert.equal(needs('GET', `${api}/user/current`), 'read')
})

test('paths that leave /umbraco/ or could be read two ways are refused', () => {
  for (const path of ['/other', 'https://evil.example/umbraco/x', '/umbraco/../x', '/umbraco/%2e%2e/x', `${api}//user`, '/umbraco/a\\b', '/umbraco/%zz', '/umbraco/x?a=1']) {
    assert.throws(() => normalizePath(path), /path/, path)
  }
})

test('a slash inside a parameter stays escaped', () => {
  assert.equal(normalizePath(`${api}/partial-view/blocks%2FHero.cshtml`), `${api}/partial-view/blocks%2FHero.cshtml`)
})
