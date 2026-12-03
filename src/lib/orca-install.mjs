/** Orca install helpers with no side effects on import, so tests can drive them with a fake Orca. */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { buildTheme, iconTheme, themeManifest } from './orca-theme.mjs'

/** The fingerprint Orca asks for in an approval_required answer, or ''. */
export function fingerprintOf(text) {
  try {
    return JSON.parse(text).error?.data?.approvalFingerprint ?? ''
  } catch {
    return ''
  }
}

/** An Orca command, then once more with --approve when Orca asked for one. Throws when it fails for another reason. */
export function approve(exec, label, args) {
  const first = exec([...args, '--json'])
  const fp = fingerprintOf(first.out)
  if (fp) {
    console.log(`${label}: approving ${fp}`)
    const again = exec([...args, '--approve', fp, '--json'])
    if (again.code !== 0) throw new Error(`${label}: ${again.out.trim().split('\n').slice(-2).join(' ')}`)
  } else if (first.code !== 0) {
    throw new Error(`${label}: ${first.out.trim().split('\n').slice(-2).join(' ')}`)
  } else console.log(`${label}: done (no approval asked)`)
}

/**
 * Writes the theme plugin folder: the JSON from the brand tokens plus the shared fonts and icons. Returns its folder.
 * `version`: the manifest's version; default `1.0.<content hash>` (a local build, which Orca sees as changed when it is).
 */
export function writeTheme(kitRoot, dir, theme, company, version = null) {
  const built = buildTheme(theme, company)
  if (built.failures.length) throw new Error(`theme: ${built.failures.join('\n')}`)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const hash = createHash('sha256')
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
    hash.update(path).update(text)
  }
  for (const [path, json] of built.files) put(path, `${JSON.stringify(json, null, 2)}\n`)
  put(`icons/${built.id}.json`, `${JSON.stringify(iconTheme(), null, 2)}\n`)
  cpSync(join(kitRoot, 'orca/theme/fonts'), join(dir, 'fonts'), { recursive: true })
  // Only the shared outlines: the icon theme file is written above, named for the company.
  cpSync(join(kitRoot, 'orca/theme/icons'), join(dir, 'icons'), { recursive: true, filter: (src) => !src.endsWith('.json') })
  cpSync(join(kitRoot, 'orca/theme/THIRD_PARTY.md'), join(dir, 'THIRD_PARTY.md'))
  // The version moves with the content, so Orca sees a changed theme as an update.
  const v = version ?? `1.0.${Number.parseInt(hash.copy().digest('hex').slice(0, 7), 16)}`
  put('orca-plugin.json', `${JSON.stringify(themeManifest(built, v), null, 2)}\n`)
  return { dir, id: built.id, pairs: built.pairs.length, version: v }
}


/** Every file of a folder but its manifest, by path: what a theme release is, apart from its version. */
export function folderHash(dir) {
  const hash = createHash('sha256')
  const walk = (d) =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))
  for (const file of walk(dir).map((f) => relative(dir, f)).filter((f) => f !== 'orca-plugin.json').sort())
    hash.update(file).update('\0').update(readFileSync(join(dir, file))).update('\0')
  return hash.digest('hex')
}

/** 1.2.3 → 1.2.4. */
export const nextPatch = (v) => {
  const [a = 1, b = 0, c = 0] = String(v).split('.').map((n) => Number.parseInt(n, 10) || 0)
  return `${a}.${b}.${c + 1}`
}

/**
 * The company's theme as a catalog plugin: writes `<kit>/orca/themes/<id>` from the repo's brand tokens, so
 * `agent-kit orca release` in the kit releases it like the other plugins and every Orca that added the catalog
 * keeps it current by itself. The version goes up by one patch when anything but the manifest changed (a release
 * is never rebuilt), and stays when nothing did. Returns { dir, id, version, changed }.
 */
export function publishTheme(kitRoot, kitCheckout, theme, company) {
  const tmp = mkdtempSync(join(tmpdir(), 'orca-theme-'))
  try {
    const t = writeTheme(kitRoot, join(tmp, 'theme'), theme, company, '0.0.0')
    const dest = join(kitCheckout, 'orca', 'themes', t.id)
    const manifest = join(dest, 'orca-plugin.json')
    const old = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).version : null
    if (old && folderHash(dest) === folderHash(t.dir)) return { dir: dest, id: t.id, version: old, changed: false }
    const version = old ? nextPatch(old) : '1.0.0'
    rmSync(dest, { recursive: true, force: true })
    writeTheme(kitRoot, dest, theme, company, version)
    return { dir: dest, id: t.id, version, changed: true }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
