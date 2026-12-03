import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { approve, fingerprintOf } from '../src/lib/orca-install.mjs'
import { epilogue, hqConfig, orcaOf, orcaYaml, render } from '../src/lib/orca-hq.mjs'

const config = { name: 'acme', linear: { owner: 'Pat' }, loop: { verify: 'pnpm verify' } }

test('defaults come from the repo name, the Linear owner and the loop check', () => {
  const o = orcaOf(config, {})
  assert.equal(o.company, 'Acme')
  assert.equal(o.owner, 'Pat')
  assert.equal(o.check, 'pnpm verify')
  assert.deepEqual(o.plugins, ['human-in-the-loop'])
  assert.throws(() => orcaOf(config, { plugins: ['nope'] }), /unknown plugin "nope"/)
  assert.equal(orcaOf(config, { theme: false }).theme, null)
})

test('the HQ config carries only what an enabled plugin reads', () => {
  const raw = {
    plugins: ['human-in-the-loop', 'agentsgym-numbers'],
    board: '/b',
    refPrefix: { acme: 'AC' },
    agentsgym: { host: 'https://t.example.test' },
    hindsight: { banks: ['acme'] },
    ssh: 'pat@mini',
    ceo: { worktree: '../r-ceo', displayName: 'Sam' },
  }
  const hq = hqConfig(orcaOf(config, raw), { repoPath: '/r', home: '/h' })
  // The CEO's checkout is resolved against the repo, as `orca ceo` does.
  assert.deepEqual(hq.ceo, { name: 'Sam', worktree: '/r-ceo', title: 'CEO' })
  assert.equal(hqConfig(orcaOf(config, {}), { repoPath: '/r', home: '/h' }).ceo, undefined)
  assert.equal(hq.repoPath, '/r')
  assert.equal(hq.notesDir, '/h/.orca-hq/notes')
  assert.equal(hq.boardPath, '/b')
  assert.equal(hq.sshHost, 'pat@mini')
  assert.equal(hq.agentsgym.host, 'https://t.example.test')
  assert.equal(hq.hindsight, undefined)
  assert.equal(hq.refPrefix.acme, 'AC')
})

test('templates fill every key and never leave one blank', () => {
  assert.throws(() => render('a {{b}}', {}), /needs "b"/)
  const o = orcaOf(config, { setup: 'sh setup.sh', watch: 'scripts/watch.sh' })
  const text = epilogue('{{owner}} {{check}} {{setupSentence}}{{watchSentence}} {{inbox}} {{epilogue}} {{prStep}} {{mergeGate}} {{branchRule}}', o, '/board')
  assert.match(text, /^Pat pnpm verify  and ran `sh setup.sh`/)
  assert.match(text, /\/board\/ceo-inbox.jsonl/)
  assert.match(text, /`scripts\/watch.sh` sees them/)
  assert.match(orcaYaml('{{setupBlock}}x {{epilogue}}', o), /^scripts:\n  setup: \|\n    sh setup.sh\nsetupAgentStartupPolicy: wait-for-setup\nx /)
  assert.equal(orcaYaml('{{setupBlock}}x', orcaOf(config, {})), 'x')
})

test('approve passes the fingerprint Orca printed, once, for exactly that command', () => {
  const calls = []
  const exec = (args) => {
    calls.push(args)
    return args.includes('--approve')
      ? { code: 0, out: '{}' }
      : { code: 3, out: JSON.stringify({ error: { code: 'approval_required', data: { approvalFingerprint: 'ap1-xyz' } } }) }
  }
  approve(exec, 'p', ['plugin', 'install', 'biering.p'])
  assert.deepEqual(calls, [
    ['plugin', 'install', 'biering.p', '--json'],
    ['plugin', 'install', 'biering.p', '--approve', 'ap1-xyz', '--json'],
  ])
  assert.equal(fingerprintOf('not json'), '')
  assert.throws(() => approve(() => ({ code: 1, out: 'git_auth_failed' }), 'p', ['x']), /p: git_auth_failed/)
  assert.doesNotThrow(() => approve(() => ({ code: 0, out: '{}' }), 'p', ['x']))
})

test('install writes the HQ config and theme and drives the Orca CLI in order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-'))
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  execFileSync('git', ['init', '-q', repo])
  writeFileSync(
    join(repo, 'agent-kit.config.json'),
    JSON.stringify({ name: 'acme', linear: { owner: 'Pat' }, orca: { plugins: ['human-in-the-loop', 'hindsight-graph'], theme: { name: 'Acme' }, hindsight: { banks: ['acme'] } } }),
  )
  const log = join(dir, 'calls.log')
  const fake = join(dir, 'orca')
  // The first install of a code plugin asks for approval; the second call carries the fingerprint.
  writeFileSync(
    fake,
    `#!/bin/sh\necho "$@" >> ${log}\ncase "$*" in *--approve*) exit 0;; *"plugin install biering."*) echo '{"error":{"data":{"approvalFingerprint":"fp-1"}}}'; exit 3;; esac\nexit 0\n`,
  )
  chmodSync(fake, 0o755)
  const env = { ...process.env, AGENT_KIT_ROOT: repo, ORCA: fake, ORCA_HQ_DIR: join(dir, 'hq'), HOME: dir }
  const kit = new URL('../bin/agent-kit.mjs', import.meta.url).pathname
  execFileSync('node', [kit, 'orca', 'install'], { env, encoding: 'utf8' })
  const hq = JSON.parse(readFileSync(join(dir, 'hq/config.json'), 'utf8'))
  assert.equal(hq.company, 'Acme')
  assert.deepEqual(hq.hindsight, { banks: ['acme'] })
  const calls = readFileSync(log, 'utf8').trim().split('\n')
  assert.ok(calls[0].startsWith('plugin catalog add biering/agent-kit'))
  assert.ok(calls.some((c) => c.startsWith('plugin install biering.human-in-the-loop --approve fp-1')))
  assert.ok(calls.some((c) => c.startsWith('plugin install biering.hindsight-graph --approve fp-1')))
  assert.ok(calls.some((c) => c.includes('plugin install') && c.includes('hq/theme/plugin')))
  assert.ok(calls.at(-1).startsWith('plugin list'))
  // a folder install uses the kit's own folders
  writeFileSync(log, '')
  execFileSync('node', [kit, 'orca', 'install', '--folder'], { env })
  assert.match(readFileSync(log, 'utf8'), /plugin install .*orca\/plugins\/human-in-the-loop/)
})

test('the example orca block in docs/orca.md builds a theme that passes the contrast gate', async () => {
  const { buildTheme } = await import('../src/lib/orca-theme.mjs')
  const doc = readFileSync(new URL('../docs/orca.md', import.meta.url), 'utf8')
  const block = doc.match(/```json\n("orca": \{[\s\S]*?\n\})\n```/)[1]
  const orca = JSON.parse(`{${block}}`).orca
  assert.deepEqual(buildTheme(orca.theme, orca.company).failures, [])
})

test('release runs from the kit checkout without a repo config and adds a release per plugin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rel-'))
  const kit = join(dir, 'kit')
  const here = new URL('..', import.meta.url).pathname
  mkdirSync(join(kit, 'orca/plugins/p'), { recursive: true })
  for (const d of ['bin', 'src']) execFileSync('cp', ['-R', join(here, d), join(kit, d)])
  writeFileSync(join(kit, 'orca/plugins/p/orca-plugin.json'), JSON.stringify({ id: 'p', version: '1.0.0', description: 'P.' }))
  const git = (...a) => execFileSync('git', ['-C', kit, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8' })
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'x')
  const sha = git('rev-parse', 'HEAD').trim()
  const fake = join(dir, 'orca')
  writeFileSync(
    fake,
    `#!/bin/sh\ncase "$2" in release-entry) echo '{"result":{"sourcePath":"orca/plugins/p","entry":{"version":"1.0.0","commit":"${sha}","contentHash":"h"}}}';; esac\nexit 0\n`,
  )
  chmodSync(fake, 0o755)
  const env = { ...process.env, ORCA: fake }
  const cli = join(kit, 'bin/agent-kit.mjs')
  // the commit is not on origin/main yet: refused, and the message is about that, not about a missing config
  assert.throws(() => execFileSync('node', [cli, 'orca', 'release'], { env, stdio: 'pipe' }), (e) => /not on origin\/main yet/.test(String(e.stderr)))
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  assert.throws(() => execFileSync('node', [cli, 'orca', 'release', '--check'], { env, stdio: 'pipe' }), (e) => /no catalog release for: p 1.0.0/.test(String(e.stderr)))
  execFileSync('node', [cli, 'orca', 'release'], { env, stdio: 'pipe' })
  const cat = JSON.parse(readFileSync(join(kit, 'orca-catalog.json'), 'utf8'))
  assert.equal(cat.plugins[0].id, 'biering.p')
  assert.equal(cat.plugins[0].releases[0].commit, sha)
  execFileSync('node', [cli, 'orca', 'release', '--check'], { env, stdio: 'pipe' })
})
