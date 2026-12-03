#!/usr/bin/env node
/**
 * The Orca HQ of a repo, from the kit (docs/orca.md).
 *
 *   agent-kit orca install [--folder]   this Mac: HQ config, the plugins and the repo's theme (from the kit's catalog,
 *                                       or --folder from the kit's folders; a theme not in the catalog yet is built here). Orca asks you to approve each code
 *                                       plugin; this passes the fingerprint Orca printed for exactly that plugin.
 *   agent-kit orca update               rebuild the theme, rewrite the HQ config, update every installed plugin
 *   agent-kit orca init [--force]       write orca.yaml and the run rules (the epilogue) into the repo
 *   agent-kit orca theme [--out dir] [--check] [--publish <kit checkout>]   build the repo's theme plugin; --check only
 *                                       checks contrast; --publish writes it into a kit checkout (orca/themes/<name>),
 *                                       for a catalog release that keeps every Mac's copy current
 *   agent-kit orca config               print this Mac's HQ config
 *   agent-kit orca release [--check]    kit checkout, on main: add a catalog release for every new plugin version
 *   agent-kit orca ceo <up|send|reset|status|apply|jobs>   the CEO session in Orca (orca.ceo; src/lib/orca-ceo.mjs):
 *                                       up creates or finds its terminal and focuses it; send puts one line in while it
 *                                       is idle (exit 3 busy, 4 absent); reset is the daily /clear + kickoff;
 *                                       close ends it, only while idle (exit 3 busy; --force);
 *                                       apply names the worktree, shows non-Orca worktrees, checks the pin;
 *                                       jobs install|remove [up|reset|all] are its launchd jobs
 *
 * Everything company-specific comes from the repo's agent-kit.config.json "orca" block (src/lib/orca-hq.mjs).
 * The catalog is `biering/agent-kit` (orca-catalog.json): it is small, Orca clones it shallowly, so the
 * download limit that a large product repo hits does not apply.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addRelease, emptyCatalog } from './lib/orca-catalog.mjs'
import { CATALOG, PLUGINS, PUBLISHER, epilogue, hqConfig, orcaOf, orcaYaml, themePlugin } from './lib/orca-hq.mjs'
import * as ceoLib from './lib/orca-ceo.mjs'
import { activeFile } from './lib/orca-ceo-active.mjs'
import { approve, publishTheme, writeTheme } from './lib/orca-install.mjs'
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
const ceo = own ? null : ceoLib.ceoOf(orca.ceo, { agent: config.ceo?.agent, main, board: orca.board })

/** Runs the Orca CLI; never throws. */
function run(args) {
  const r = spawnSync(ORCA, args, { encoding: 'utf8' })
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` }
}

/** The Orca CLI with --json: { code, out, json: its `result` }; never throws. */
function orcaJson(a) {
  const r = run([...a, '--json'])
  let json
  try {
    json = JSON.parse(r.out).result
  } catch {}
  return { ...r, json }
}

const ceoDir = join(hqDir, 'ceo')
const stateFile = join(ceoDir, 'state.json')
const readState = () => {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'))
  } catch {
    return {}
  }
}
const ceoLog = (event) => {
  mkdirSync(ceoDir, { recursive: true })
  const line = { at: new Date().toISOString(), ...event }
  appendFileSync(join(ceoDir, 'log.jsonl'), `${JSON.stringify(line)}\n`)
  console.log(`${line.at} ${event.event}${event.why ? `: ${event.why}` : ''}`)
}
const label = () => ceo.launchd ?? (config.ceo?.launchd ? `${config.ceo.launchd}-orca` : `com.${config.name}.orca-ceo`)
const agentsDir = join(homedir(), 'Library/LaunchAgents')

/** The kit path launchd should run: the repo's main checkout, which outlives any worktree. */
function stableKitBin() {
  const here = join(kitRoot, 'bin/agent-kit.mjs')
  const root = execFileSync('git', ['-C', kitRoot, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  const rel = here.slice(root.length)
  const main_ = join(main, rel)
  return root !== main && existsSync(main_) ? main_ : here
}

function ceoJobs(action, which) {
  const set = ceoLib.jobs({ label: label(), node: process.execPath, kitBin: stableKitBin(), home: homedir(), resetEvery: ceo.reset.every })
  const names = which === 'all' ? ['up', 'reset'] : [which]
  for (const n of names) {
    if (!set[n]) throw new Error('jobs install|remove [up|reset|all]')
    const file = join(agentsDir, `${set[n].name}.plist`)
    const domain = `gui/${process.getuid()}`
    // ORCA_CEO_NO_LAUNCHD: tests write the plist and leave the real launchd alone.
    const launchd = !process.env.ORCA_CEO_NO_LAUNCHD
    if (launchd) spawnSync('launchctl', ['bootout', `${domain}/${set[n].name}`], { stdio: 'ignore' })
    if (n === 'up') {
      if (action === 'remove') rmSync(activeFile(), { force: true })
      else {
        mkdirSync(ceoDir, { recursive: true })
        writeFileSync(activeFile(), `${new Date().toISOString()}\n`)
      }
    }
    if (action === 'remove') {
      rmSync(file, { force: true })
      console.log(`${set[n].name}: removed`)
      continue
    }
    mkdirSync(agentsDir, { recursive: true })
    writeFileSync(file, set[n].text)
    const r = launchd ? spawnSync('launchctl', ['bootstrap', domain, file], { encoding: 'utf8' }) : { status: 0 }
    if (r.status !== 0) throw new Error(`${set[n].name}: launchctl bootstrap failed: ${r.stderr.trim()}`)
    console.log(`${set[n].name}: installed (${file})`)
  }
}

async function ceoCommand() {
  if (!ceo) throw new Error('agent-kit.config.json has no orca.ceo block (src/lib/orca-ceo.mjs)')
  const [sub, ...rest] = args
  const has = (f) => rest.includes(f)
  const val = (f) => rest[rest.indexOf(f) + 1]
  const runner = (a) => orcaJson(a)
  switch (sub) {
    case 'up': {
      needOrca()
      const resume = has('--resume') ? val('--resume') : ceoLib.hasSession(ceo.worktree, homedir())
      const r = ceoLib.up(runner, ceo, { resume, focus: !has('--no-focus') })
      if (r.action === 'created') ceoLog({ event: 'up', why: `created ${r.handle}${resume ? ' (resuming the last session)' : ''}` })
      else if (!has('--quiet')) console.log(`CEO terminal ${r.handle} found${has('--no-focus') ? '' : ', focused'}`)
      break
    }
    case 'send': {
      needOrca()
      const text = val('--text')
      if (!text) throw new Error('ceo send --text "<line>"')
      const r = ceoLib.send(runner, ceo, text)
      console.log(r)
      process.exit({ sent: 0, busy: 3, absent: 4 }[r])
      break
    }
    case 'reset': {
      needOrca()
      const now = process.env.ORCA_CEO_NOW ? new Date(process.env.ORCA_CEO_NOW) : new Date()
      const state = readState()
      const plan = has('--force') ? 'run' : ceoLib.resetPlan(now, state, ceo)
      const save = (stage) => {
        mkdirSync(ceoDir, { recursive: true })
        writeFileSync(stateFile, `${JSON.stringify({ date: ceoLib.dayOf(now), stage })}\n`)
      }
      if (plan === 'wait' || plan === 'idle') break
      if (plan === 'skip') {
        const present = Boolean(ceoLib.findCeo(ceoLib.terminals(runner, ceo), ceo))
        save('skipped')
        // No CEO terminal means the CEO does not live in Orca (yet): nothing was skipped.
        if (!present) return ceoLog({ event: 'reset-none', why: `no terminal titled ${ceo.title}` })
        ceoLog({ event: 'reset-skipped', why: `the CEO was busy until ${ceo.reset.until}` })
        if (ceo.inbox) {
          mkdirSync(dirname(ceo.inbox), { recursive: true })
          appendFileSync(ceo.inbox, `${JSON.stringify({ at: now.toISOString(), id: 'orca-ceo', kind: 'reset skipped', event: 'reset skipped', title: 'Daily fresh start skipped', msg: `The CEO terminal was busy from ${ceo.reset.at} to ${ceo.reset.until}, so /clear was not sent today. Run /clear yourself when this turn ends.` })}\n`)
        }
        break
      }
      // A fresh start begins from origin/main (ops/CEO.md); only while the CEO is idle, never under a working turn.
      const live = ceoLib.findCeo(ceoLib.terminals(runner, ceo), ceo)
      if (live && state?.stage !== 'cleared' && ceoLib.idle(runner, live.handle)) {
        try {
          ;(await import('./lib/ceo.mjs')).prepareTree()
        } catch (e) {
          ceoLog({ event: 'reset-prepare-failed', why: String(e.message ?? e).split('\n')[0] })
        }
      }
      const r = ceoLib.reset(runner, ceo, state, now)
      if (r.result === 'done') {
        save('done')
        ceoLog({ event: 'reset', why: 'sent /clear and the kickoff line' })
      } else if (r.result === 'absent') {
        ceoLog({ event: 'reset-none', why: r.why })
      } else {
        if (r.stage) save(r.stage)
        ceoLog({ event: `reset-${r.result}`, why: `${r.why}; trying again at the next tick until ${ceo.reset.until}` })
      }
      break
    }
    case 'close': {
      needOrca()
      const r = ceoLib.close(runner, ceo, { force: has('--force') })
      if (r === 'closed') ceoLog({ event: 'close', why: 'closed the CEO terminal' })
      else console.log(r)
      process.exit({ closed: 0, busy: 3, absent: 0 }[r])
      break
    }
    case 'status': {
      needOrca()
      const t = ceoLib.findCeo(ceoLib.terminals(runner, ceo), ceo)
      console.log(`worktree ${ceo.worktree} (${ceo.displayName}), pinned: ${ceoLib.pinned(runner, ceo)}`)
      console.log(t ? `terminal ${t.handle}, ${ceoLib.idle(runner, t.handle, 2000) ? 'idle' : 'busy'}` : `no terminal titled ${ceo.title}`)
      console.log(`state ${JSON.stringify(readState())}`)
      break
    }
    case 'apply': {
      needOrca()
      for (const l of ceoLib.apply(runner, ceo, ceo.repo)) console.log(l)
      break
    }
    case 'jobs':
      ceoJobs(rest[0] ?? 'install', rest[1] ?? 'reset')
      break
    default:
      throw new Error('agent-kit orca ceo <up [--quiet] [--no-focus] [--resume <session id>]|send --text <line>|close [--force]|reset [--force]|status|apply|jobs install|remove [up|reset|all]>')
  }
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

/** Is this plugin installed in this Mac's Orca? */
const installed = (key) => (orcaJson(['plugin', 'list']).json?.plugins ?? []).some((p) => p.pluginKey === key)

/**
 * The repo's theme. From the catalog (`biering.<name>-theme`): Orca keeps it current by itself, on every Mac.
 * With --folder, or while the catalog has no release of it yet, built here from the repo's tokens.
 * A theme from before (`local.<name>-theme`) stays until the person picked the catalog's in Appearance (Orca's
 * CLI can neither pick one nor say which is picked); this prints the step that removes it then.
 */
function installTheme(folder) {
  const tp = themePlugin(orca)
  if (!tp) return
  if (!folder) {
    try {
      approve(run, tp.catalogId, ['plugin', 'install', tp.catalogId])
      console.log(`theme ${tp.catalogId}: from the catalog, kept current by Orca`)
      if (installed(tp.localId))
        console.log(
          `theme: ${tp.localId} (built here before) is still installed. In Orca, Settings, Appearance, pick the ${orca.theme.name ?? orca.company} themes of ${tp.catalogId}; then remove the old one: orca plugin uninstall ${tp.localId}`,
        )
      return
    } catch (e) {
      console.log(`theme: ${tp.catalogId} is not in the catalog yet (${e.message.split('\n')[0]}); built here meanwhile. Publish it: agent-kit orca theme --publish <kit checkout>, then a release`)
    }
  }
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
      installTheme(flag('--folder'))
      if (ceo) {
        for (const l of ceoLib.apply(orcaJson, ceo, ceo.repo)) console.log(l)
        ceoJobs('install', 'reset')
      }
      console.log(run(['plugin', 'list']).out.trim())
      break
    }
    case 'update': {
      needOrca()
      writeHq()
      // A catalog theme is updated with the other plugins; one built here is built again (or replaced by the
      // catalog's once it has a release).
      const tp = themePlugin(orca)
      if (tp && !installed(tp.catalogId)) installTheme(false)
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
      if (flag('--publish')) {
        const kit = resolve(value('--publish') ?? '')
        if (!existsSync(join(kit, 'orca-catalog.json'))) throw new Error('theme --publish <the kit checkout>: a folder with orca-catalog.json')
        const p = publishTheme(kitRoot, kit, orca.theme, orca.company)
        console.log(
          p.changed
            ? `wrote ${p.dir} (${p.id}-theme ${p.version}). In the kit: a PR with it, merge, then agent-kit orca release`
            : `${p.dir}: ${p.id}-theme ${p.version} is current`,
        )
        break
      }
      const t = writeTheme(kitRoot, value('--out') ?? join(hqDir, 'theme', 'plugin'), orca.theme, orca.company)
      console.log(`wrote ${t.dir} (${t.pairs} contrast pairs hold)`)
      break
    }
    case 'config':
      console.log(JSON.stringify(hqConfig(orca, { repoPath: main, home: homedir() }), null, 2))
      break
    case 'ceo':
      await ceoCommand()
      break
    case 'release': {
      needOrca()
      const root = execFileSync('git', ['-C', kitRoot, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
      if (root !== kitRoot) throw new Error('release runs from the kit’s own checkout (a vendored copy has no history)')
      const file = join(root, 'orca-catalog.json')
      let catalog = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : emptyCatalog()
      let changed = false
      const missing = []
      // The kit's plugins, and each company's published theme (orca/themes, agent-kit orca theme --publish).
      const folders = ['orca/plugins', 'orca/themes'].flatMap((d) =>
        existsSync(join(root, d)) ? readdirSync(join(root, d)).sort().map((dir) => ({ dir, path: join(root, d, dir) })) : [],
      )
      for (const { dir, path } of folders) {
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
      console.error('agent-kit orca <install [--folder]|update|init [--force]|theme [--out dir] [--check] [--publish <kit>]|config|ceo …|release [--check]>')
      process.exit(cmd ? 1 : 0)
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
}
