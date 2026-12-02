import assert from 'node:assert/strict'
import test from 'node:test'
import { addRelease, emptyCatalog } from '../src/lib/orca-catalog.mjs'

const manifest = { id: 'agentsgym-numbers', description: 'Numbers.' }
const entry = (version, contentHash) => ({ version, commit: 'a'.repeat(40), contentHash })
const args = (e) => ({ manifest, sourcePath: 'orca/plugins/agentsgym', entry: e })

test('a new plugin is listed under the owner with its path and first release', () => {
  const { catalog, changed } = addRelease(emptyCatalog(), args(entry('0.2.0', 'h1')))
  assert.equal(changed, true)
  assert.equal(catalog.plugins[0].id, 'biering.agentsgym-numbers')
  assert.equal(catalog.plugins[0].source.path, 'orca/plugins/agentsgym')
  assert.equal(catalog.plugins[0].releases[0].version, '0.2.0')
})

test('a new version goes first, the same version and bytes change nothing', () => {
  let { catalog } = addRelease(emptyCatalog(), args(entry('0.2.0', 'h1')))
  const again = addRelease(catalog, args(entry('0.2.0', 'h1')))
  assert.equal(again.changed, false)
  ;({ catalog } = addRelease(catalog, args(entry('0.3.0', 'h2'))))
  assert.deepEqual(
    catalog.plugins[0].releases.map((r) => r.version),
    ['0.3.0', '0.2.0'],
  )
})

test('the same version with other files is refused', () => {
  const { catalog } = addRelease(emptyCatalog(), args(entry('0.2.0', 'h1')))
  assert.throws(() => addRelease(catalog, args(entry('0.2.0', 'h9'))), /raise "version"/)
})
