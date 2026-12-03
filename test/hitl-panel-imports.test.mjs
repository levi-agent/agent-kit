// The panel runs in a browser frame (panel/index.html loads src/frame.ts): nothing it imports (transitively)
// may import a node: module at the top level. One did in 0.7.0 (config.ts), and the panel failed to load with
// "Failed to fetch dynamically imported module".
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const src = join(dirname(fileURLToPath(import.meta.url)), '../orca/plugins/human-in-the-loop/src')

function graph(entry, seen = new Set()) {
  if (seen.has(entry)) return seen
  seen.add(entry)
  const text = readFileSync(join(src, entry), 'utf8')
  for (const m of text.matchAll(/^import\s[^'"]*from\s+'\.\/([\w-]+)'/gm)) {
    for (const ext of ['.ts', '.tsx']) {
      try {
        graph(m[1] + ext, seen)
        break
      } catch {}
    }
  }
  return seen
}

test('the panel imports no node: module at the top level', () => {
  const page = readFileSync(join(src, '../panel/index.html'), 'utf8')
  assert.match(page, /<script type="module" src="\.\.\/src\/frame\.ts">/)
  const files = [...graph('frame.ts')]
  assert.ok(files.length > 6, files.join(', '))
  // Nothing from the network: the frame has none.
  assert.doesNotMatch(page + readFileSync(join(src, '../panel/panel.css'), 'utf8'), /https?:\/\/|@import/)
  for (const f of files) {
    const text = readFileSync(join(src, f), 'utf8')
    assert.doesNotMatch(text, /^import\s[^'"]*from\s+'node:/m, `${f} imports a node: module`)
  }
})
