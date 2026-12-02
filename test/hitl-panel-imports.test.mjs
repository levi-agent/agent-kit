// The panel runs in a browser frame: nothing it imports (transitively) may import a node: module at the top
// level. One did in 0.7.0 (config.ts), and the panel failed to load with "Failed to fetch dynamically imported module".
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
  const files = [...graph('panel.tsx')]
  assert.ok(files.length > 3, files.join(', '))
  for (const f of files) {
    const text = readFileSync(join(src, f), 'utf8')
    assert.doesNotMatch(text, /^import\s[^'"]*from\s+'node:/m, `${f} imports a node: module`)
  }
})
