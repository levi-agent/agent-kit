import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { writeTheme } from '../src/lib/orca-install.mjs'
import { DEFAULT_PALETTES, buildTheme, slug, themeManifest } from '../src/lib/orca-theme.mjs'

const kit = new URL('..', import.meta.url).pathname

test('the neutral palettes hold every contrast floor', () => {
  const t = buildTheme({}, 'Acme')
  assert.deepEqual(t.failures, [])
  assert.ok(t.pairs.length > 100)
  assert.equal(t.id, 'acme')
})

test('brand tokens from the config reach the app and terminal themes, the rest stays default', () => {
  const t = buildTheme({ name: 'Orange Co', dark: { accent: '#ff9a62' }, terminal: { dark: { foreground: '#eeeeee' } } })
  assert.equal(t.id, 'orange-co')
  const dark = t.files.get('themes/orange-co-dark.json')
  assert.equal(dark.tokens['--primary'], '#ff9a62')
  assert.equal(dark.tokens['--background'], DEFAULT_PALETTES.dark.ground)
  const term = t.files.get('terminal/orange-co-dark.json').terminal
  assert.equal(term.foreground, '#eeeeee')
  assert.equal(term.cursor, '#ff9a62')
})

test('a colour that fails contrast is reported, a malformed one is refused', () => {
  const bad = buildTheme({ dark: { accent: '#101010' } })
  assert.ok(bad.failures.some((f) => f.includes('--primary on --background')))
  assert.throws(() => buildTheme({ dark: { accent: 'orange' } }), /not a #rrggbb colour/)
})

test('the plugin folder has manifest, themes, icons and fonts, and refuses a failing theme', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'theme-')), 'p')
  const t = writeTheme(kit, dir, { name: 'Acme' }, 'Acme')
  assert.equal(t.id, 'acme')
  const m = JSON.parse(readFileSync(join(dir, 'orca-plugin.json'), 'utf8'))
  assert.equal(m.id, 'acme-theme')
  assert.equal(m.execution, 'data')
  for (const p of ['themes/acme-light.json', 'terminal/acme-dark.json', 'icons/acme.json', 'icons/folder.svg', 'fonts/hanken-grotesk-latin-wght-normal.woff2']) {
    assert.ok(existsSync(join(dir, p)), p)
  }
  for (const k of ['themes', 'terminalThemes']) assert.equal(m.contributes[k].length, 2)
  // the icon theme is named for the company; no other company's file rides along
  assert.deepEqual(readdirSync(join(dir, 'icons')).filter((f) => f.endsWith('.json')), ['acme.json'])
  // the version moves with the content
  const again = join(dir, '..', 'q')
  writeTheme(kit, again, { name: 'Acme', dark: { accent: '#9ab4ff' } }, 'Acme')
  assert.notEqual(JSON.parse(readFileSync(join(again, 'orca-plugin.json'), 'utf8')).version, m.version)
  assert.throws(() => writeTheme(kit, join(dir, 'x'), { dark: { accent: '#101010' } }, 'Acme'), /contrast/)
  assert.equal(themeManifest({ id: 'a', name: 'A' }, '1.0.1').id, 'a-theme')
  assert.equal(slug('Leverage HQ!'), 'leverage-hq')
})
