#!/usr/bin/env node
/**
 * The Orca HQ of a repo, from the kit (docs/orca.md).
 *
 *   agent-kit orca install [--folder]   this Mac: HQ config, the plugins (from the kit's catalog, or --folder from
 *                                       the kit's folders), the repo's theme. Orca asks you to approve each code
 *                                       plugin; this passes the fingerprint Orca printed for exactly that plugin.
 *   agent-kit orca update               rebuild the theme, rewrite the HQ config, update every installed plugin
 *   agent-kit orca init [--force]       write orca.yaml and the run rules (the epilogue) into the repo
 *   agent-kit orca theme [--out dir] [--check]   build the repo's theme plugin; --check only checks contrast
 *   agent-kit orca config               print this Mac's HQ config
 *   agent-kit orca release [--check]    kit checkout, on main: add a catalog release for every new plugin version
 *
 * Everything company-specific comes from the repo's agent-kit.config.json "orca" block (src/lib/orca-hq.mjs).
 * The catalog is `biering/agent-kit` (orca-catalog.json): it is small, Orca clones it shallowly, so the
 * download limit that a large product repo hits does not apply.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addRelease, emptyCatalog } from './lib/orca-catalog.mjs'
import { CATALOG, PLUGINS, PUBLISHER, epilogue, hqConfig, orcaOf, orcaYaml } from './lib/orca-hq.mjs'
import { approve, writeTheme } from './lib/orca-install.mjs'
import { buildTheme } from './lib/orca-theme.mjs'

const ORCA = process.env.ORCA || '/Applications/Orca.app/Contents/Resources/bin/orca'
const hqDir = process.env.ORCA_HQ_DIR || join(homedir(), '.orca-hq')
const [cmd, ...args] = process.argv.slice(2)
// `release` runs in the kit's own checkout, which has no agent-kit.config.json: it must not load one.
const own = cmd === 'release'
const { config, kitRoot, main } = own
  ? { config: null, kitRoot: resolve(dirname(fileURLToPath(import.meta.url)), '..'), main: null }
  : await import('./config.mjs')
const orca = own ? null : orcaOf(config, config.orca)

/** Runs the Orca CLI; never throws. */
function run(args) {
  const r = spawnSync(ORCA, args, { encoding: 'utf8' })
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

const hqFile = join(hqDir, 'config.json')
function writeHq() {
  const hq = hqConfig(orca, { repoPath: main, home: homedir() })
  mkdirSync(hqDir, { recursive: true })
  mkdirSync(hq.notesDir, { recursive: true })
  writeFileSync(hqFile, `${JSON.stringify(hq, null, 2)}\n`)
  console.log(`HQ config: ${hqFile} (${orca.company})`)
  return hq
}

function installTheme() {
  if (!orca.theme) return
  const t = writeTheme(kitRoot, join(hqDir, 'theme', 'plugin'), orca.theme, orca.company)
  console.log(`theme ${t.id}: ${t.pairs} contrast pairs hold`)
  approve(run, `${t.id}-theme`, ['plugin', 'install', t.dir])
}

function installPlugins(folder) {
  if (folder) {
    for (const p of orca.plugins) approve(run, p, ['plugin', 'install', join(kitRoot, 'orca/plugins', PLUGINS[p].dir)])
    return
  }
  approve(run, `catalog ${CATALOG}`, ['plugin', 'catalog', 'add', CATALOG])
  for (const p of orca.plugins) {
    run(['plugin', 'uninstall', `local.${p}`]) // a folder install from before
    try {
      approve(run, p, ['plugin', 'install', `${PUBLISHER}.${p}`])
    } catch (e) {
      throw new Error(`${e.message}\n(the catalog has no release of ${p} yet? run agent-kit orca release in the kit, or install with --folder)`)
    }
  }
}

function needOrca() {
  if (!existsSync(ORCA)) {
    console.error(`No Orca CLI at ${ORCA} (ORCA=… overrides). Install Orca first.`)
    process.exit(1)
  }
}

const flag = (f) => args.includes(f)
const value = (f) => args[args.indexOf(f) + 1]

try {
  switch (cmd) {
    case 'install': {
      needOrca()
      writeHq()
      installPlugins(flag('--folder'))
      installTheme()
      console.log(run(['plugin', 'list']).out.trim())
      break
    }
    case 'update': {
      needOrca()
      writeHq()
      installTheme()
      approve(run, 'plugins', ['plugin', 'update']) // asks again when an update changes what a plugin may do
      break
    }
    case 'init': {
      const yaml = join(main, 'orca.yaml')
      const epi = join(main, orca.epilogue)
      for (const [file, text] of [
        [yaml, orcaYaml(readFileSync(join(kitRoot, 'orca/orca.yaml.tmpl'), 'utf8'), orca)],
        [epi, epilogue(readFileSync(join(kitRoot, 'orca/automation-epilogue.md.tmpl'), 'utf8'), orca, orca.board)],
      ]) {
        if (existsSync(file) && !flag('--force')) {
          console.log(`${file}: kept (--force rewrites it)`)
          continue
        }
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, text)
        console.log(`${file}: written`)
      }
      break
    }
    case 'theme': {
      if (!orca.theme) throw new Error('orca.theme is false: this repo has no Orca theme')
      if (flag('--check')) {
        const b = buildTheme(orca.theme, orca.company)
        for (const f of b.failures) console.error(f)
        console.log(`${b.pairs.length} contrast pairs checked, ${b.failures.length ? 'FAILED' : 'all pass'}`)
        process.exit(b.failures.length ? 1 : 0)
      }
      const t = writeTheme(kitRoot, value('--out') ?? join(hqDir, 'theme', 'plugin'), orca.theme, orca.company)
      console.log(`wrote ${t.dir} (${t.pairs} contrast pairs hold)`)
      break
    }
    case 'config':
      console.log(JSON.stringify(hqConfig(orca, { repoPath: main, home: homedir() }), null, 2))
      break
    case 'release': {
      needOrca()
      const root = execFileSync('git', ['-C', kitRoot, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
      if (root !== kitRoot) throw new Error('release runs from the kit’s own checkout (a vendored copy has no history)')
      const file = join(root, 'orca-catalog.json')
      let catalog = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : emptyCatalog()
      let changed = false
      const missing = []
      for (const dir of readdirSync(join(root, 'orca/plugins')).sort()) {
        const path = join(root, 'orca/plugins', dir)
        if (!existsSync(join(path, 'orca-plugin.json'))) continue
        const manifest = JSON.parse(readFileSync(join(path, 'orca-plugin.json'), 'utf8'))
        const { entry, sourcePath } = JSON.parse(
          execFileSync(ORCA, ['plugin', 'release-entry', path, '--json'], { encoding: 'utf8' }),
        ).result
        try {
          execFileSync('git', ['merge-base', '--is-ancestor', entry.commit, 'origin/main'], { cwd: root })
        } catch {
          throw new Error(`${dir}: its last commit ${entry.commit.slice(0, 9)} is not on origin/main yet; run this on main after the merge`)
        }
        const had = catalog.plugins.find((p) => p.id === `${PUBLISHER}.${manifest.id}`)?.releases.some((r) => r.version === entry.version)
        if (!had) missing.push(`${dir} ${entry.version}`)
        const r = addRelease(catalog, { manifest, sourcePath, entry })
        catalog = r.catalog
        changed ||= r.changed
      }
      if (flag('--check')) {
        if (missing.length) throw new Error(`no catalog release for: ${missing.join(', ')}. Run agent-kit orca release`)
        break
      }
      if (changed) writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`)
      execFileSync(ORCA, ['plugin', 'validate', file], { stdio: 'inherit' })
      console.log(changed ? `wrote ${file}: commit it in its own PR` : 'catalog is current')
      break
    }
    default:
      console.error('agent-kit orca <install [--folder]|update|init [--force]|theme [--out dir] [--check]|config|release [--check]>')
      process.exit(cmd ? 1 : 0)
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
}
