/** Orca install helpers with no side effects on import, so tests can drive them with a fake Orca. */
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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

/** Writes the theme plugin folder: the JSON from the brand tokens plus the shared fonts and icons. Returns its folder. */
export function writeTheme(kitRoot, dir, theme, company) {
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
  const version = `1.0.${Number.parseInt(hash.copy().digest('hex').slice(0, 7), 16)}`
  put('orca-plugin.json', `${JSON.stringify(themeManifest(built, version), null, 2)}\n`)
  return { dir, id: built.id, pairs: built.pairs.length }
}

