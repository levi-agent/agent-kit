import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

/** The kit's CLI against a fake Orca whose one terminal is titled CEO; `busy` makes `wait` time out. */
function setup({ busy = false, terminal = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ceo-'))
  const repo = join(dir, 'repo')
  mkdirSync(repo)
  execFileSync('git', ['init', '-q', repo])
  writeFileSync(
    join(repo, 'agent-kit.config.json'),
    JSON.stringify({ name: 'acme', orca: { board: join(dir, 'board'), ceo: { worktree: '../acme-ceo', displayName: 'Lucy' } } }),
  )
  const log = join(dir, 'calls.log')
  const fake = join(dir, 'orca')
  const list = terminal ? '{"ok":true,"result":{"terminals":[{"handle":"t1","paneTitle":"CEO"}]}}' : '{"ok":true,"result":{"terminals":[]}}'
  const wait = busy ? `echo '{"ok":false,"error":{"code":"timeout"}}'; exit 1` : `echo '{"ok":true,"result":{"wait":{"satisfied":true}}}'`
  writeFileSync(
    fake,
    `#!/bin/sh\necho "$@" >> ${log}\ncase "$*" in\n*"terminal list"*) echo '${list}';;\n*"terminal wait"*) ${wait};;\n*"terminal send"*) echo '{"ok":true,"result":{"send":{"accepted":true}}}';;\n*"worktree show"*) echo '{"ok":true,"result":{"worktree":{"isPinned":false}}}';;\n*) echo '{"ok":true,"result":{}}';;\nesac\n`,
  )
  chmodSync(fake, 0o755)
  const env = { ...process.env, AGENT_KIT_ROOT: repo, ORCA: fake, ORCA_HQ_DIR: join(dir, 'hq'), HOME: dir, ORCA_CEO_NO_LAUNCHD: '1' }
  const kit = new URL('../bin/agent-kit.mjs', import.meta.url).pathname
  const cli = (...a) => spawnSync('node', [kit, 'orca', ...a], { env, encoding: 'utf8' })
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
  return { dir, cli, calls, inbox: join(dir, 'board/ceo-inbox.jsonl'), hq: join(dir, 'hq/ceo') }
}

test('ceo send exits 0 when sent, 3 when busy, 4 when there is no CEO terminal', () => {
  const ok = setup()
  assert.equal(ok.cli('ceo', 'send', '--text', 'hello').status, 0)
  assert.ok(ok.calls().some((c) => c.startsWith('terminal send --terminal t1 --text hello --enter')))
  const busy = setup({ busy: true })
  assert.equal(busy.cli('ceo', 'send', '--text', 'hello').status, 3)
  assert.ok(!busy.calls().some((c) => c.startsWith('terminal send')))
  assert.equal(setup({ terminal: false }).cli('ceo', 'send', '--text', 'hello').status, 4)
})

test('ceo reset keeps to its window, logs the reset and does it once a day', () => {
  const s = setup()
  const at = (t) => ({ ORCA_CEO_NOW: `2026-12-03T${t}:00` })
  const run = (t) => {
    const env = { ...process.env, ...at(t) }
    return spawnSync('node', [new URL('../bin/agent-kit.mjs', import.meta.url).pathname, 'orca', 'ceo', 'reset'], {
      env: { ...env, AGENT_KIT_ROOT: join(s.dir, 'repo'), ORCA: join(s.dir, 'orca'), ORCA_HQ_DIR: join(s.dir, 'hq'), HOME: s.dir },
      encoding: 'utf8',
    })
  }
  run('04:00')
  assert.deepEqual(s.calls(), [], 'nothing before 04:30')
  run('04:30')
  const sent = s.calls().filter((c) => c.startsWith('terminal send'))
  assert.equal(sent.length, 2)
  assert.match(sent[0], /--text \/clear --enter/)
  assert.match(sent[1], /New day: read ops\/CEO\.md, run pnpm ceo, then act on ceo-inbox\.jsonl/)
  assert.match(readFileSync(join(s.hq, 'log.jsonl'), 'utf8'), /"event":"reset"/)
  run('04:45')
  assert.equal(s.calls().filter((c) => c.startsWith('terminal send')).length, 2, 'once a day')
})

test('a day the CEO was busy until the window closed is logged and put in the inbox, once', () => {
  const s = setup({ busy: true })
  const run = (t) =>
    spawnSync('node', [new URL('../bin/agent-kit.mjs', import.meta.url).pathname, 'orca', 'ceo', 'reset'], {
      env: { ...process.env, ORCA_CEO_NOW: `2026-12-03T${t}:00`, AGENT_KIT_ROOT: join(s.dir, 'repo'), ORCA: join(s.dir, 'orca'), ORCA_HQ_DIR: join(s.dir, 'hq'), HOME: s.dir },
      encoding: 'utf8',
    })
  run('04:30')
  run('06:15')
  assert.ok(!existsSync(s.inbox), 'still inside the window: only retrying')
  run('06:30')
  run('06:45')
  const lines = readFileSync(s.inbox, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  assert.equal(JSON.parse(lines[0]).kind, 'reset skipped')
  assert.match(readFileSync(join(s.hq, 'log.jsonl'), 'utf8'), /reset-skipped/)
})

test('install applies the CEO block through the CLI, checks the pin and writes the reset job', () => {
  const s = setup()
  const r = s.cli('install', '--folder')
  assert.ok(s.calls().some((c) => c.startsWith('repo set --repo path:') && c.includes('--external-worktree-visibility show')))
  assert.ok(s.calls().some((c) => c.includes('worktree set --worktree path:') && c.endsWith('--display-name Lucy --json')))
  assert.match(r.stdout, /not pinned: in Orca, right-click "Lucy"/)
  const plist = readFileSync(join(s.dir, 'Library/LaunchAgents/com.acme.ceo-orca.reset.plist'), 'utf8')
  assert.match(plist, /<integer>900<\/integer>/)
  assert.ok(!existsSync(join(s.dir, 'Library/LaunchAgents/com.acme.ceo-orca.up.plist')), 'the login job is the cutover’s, not install’s')
})

test('jobs install up marks the CEO as living in Orca; remove clears it; herdr ceo then hands over', () => {
  const s = setup()
  const marker = join(s.dir, 'hq/ceo/active')
  s.cli('ceo', 'jobs', 'install', 'up')
  assert.ok(existsSync(marker))
  assert.match(readFileSync(join(s.dir, 'Library/LaunchAgents/com.acme.ceo-orca.up.plist'), 'utf8'), /--no-focus/)
  const kit = new URL('../bin/agent-kit.mjs', import.meta.url).pathname
  const h = spawnSync('node', [kit, 'herdr', 'ceo'], { env: { ...process.env, AGENT_KIT_ROOT: join(s.dir, 'repo'), ORCA: join(s.dir, 'orca'), ORCA_HQ_DIR: join(s.dir, 'hq'), HOME: s.dir }, encoding: 'utf8' })
  assert.match(h.stdout, /CEO lives in Orca/)
  assert.ok(s.calls().some((c) => c.startsWith('terminal switch')))
  s.cli('ceo', 'jobs', 'remove', 'up')
  assert.ok(!existsSync(marker))
})

test('with the CEO in Orca the daily run sends its prompt to the Orca terminal and builds no second CEO', () => {
  const s = setup()
  s.cli('ceo', 'jobs', 'install', 'up')
  const kit = new URL('../bin/agent-kit.mjs', import.meta.url).pathname
  const env = { ...process.env, AGENT_KIT_ROOT: join(s.dir, 'repo'), ORCA: join(s.dir, 'orca'), ORCA_HQ_DIR: join(s.dir, 'hq'), HOME: s.dir }
  const r = spawnSync('node', [kit, 'ceo-schedule', 'run'], { env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const sent = s.calls().filter((c) => c.startsWith('terminal send'))
  assert.equal(sent.length, 1)
  assert.match(sent[0], /Scheduled run, .*Follow ops\/CEO\.md/)
  assert.ok(!existsSync(join(s.dir, 'acme-ceo')), 'no CEO checkout was built')
})
