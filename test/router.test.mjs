// KIT-29: the event router. Each rule is a pure function (src/lib/router.mjs); the CLI (src/router.mjs) is run for real
// against a fake `gh` and a fake board, in the three modes: off, shadow, live.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  autoMerge, decide, dedupe, digest, digestDue, escalate, fingerprint, humanApprove, needsYou, pending, remember,
  retryMechanical, reviewOf, routerOf, table, tally, userFacingReasons,
} from '../src/lib/router.mjs'
import { collect, routedAsks } from '../src/lib/review.mjs'

const cfg = routerOf({ mode: 'live', digest: { from: 8, to: 22, everyHours: 2 } })
const ready = (over = {}) => ({ at: '2026-12-02T10:00:00Z', id: 'acme/5', kind: 'ready to approve', event: 'ready to approve', title: 'fix(api): retry on 502', msg: 'Approve to merge? Review: Pass · 1 minor. Pull request: https://github.com/acme/app/pull/9', ...over })
const pr = (over = {}) => ({ url: 'https://github.com/acme/app/pull/9', state: 'OPEN', draft: false, head: 'abc', ci: 'passing', ciFailing: [], ciLog: '', files: ['src/api/retry.ts'], gates: [], deps: [], needsYou: false, reviewRequired: false, sentences: '', memo: '', media: [], ...over })
const facts = (over = {}, prOver = {}) => ({ pr: pr(prOver), noteHash: 'n1', review: 'pass', ...over })
const failed = (msg, over = {}) => ({ at: '2026-12-02T10:00:00Z', id: 'acme/5', kind: 'error', event: 'failed', title: 'x', msg, ...over })
const blocked = (msg, over = {}) => ({ at: '2026-12-02T10:00:00Z', id: 'acme/5', kind: 'blocked', event: 'needs you', title: 'x', msg, ...over })

describe('rule 2: merge the routine', () => {
  it('merges review Pass + green CI + nothing gated + not user-facing', () => {
    const d = decide(ready(), facts(), {}, cfg)
    assert.equal(d.route, 'merge')
    assert.equal(d.rule, 2)
    assert.deepEqual(d.actions, [{ type: 'merge', id: 'acme/5', pr: 'https://github.com/acme/app/pull/9' }])
  })
  it('never passes --anyway, and marks a draft ready first', () => {
    const d = decide(ready(), facts({}, { draft: true }), {}, cfg)
    assert.deepEqual(d.actions.map((a) => a.type), ['ready', 'merge'])
    assert.ok(!JSON.stringify(d).includes('anyway'))
  })
  for (const [name, f] of [
    ['no PR facts', { pr: null, review: 'pass' }],
    ['review not Pass', facts({ review: 'other' })],
    ['CI red', facts({}, { ci: 'failing' })],
    ['CI pending', facts({}, { ci: 'pending' })],
    ['no checks at all', facts({}, { ci: 'none' })],
    ['PR already merged', facts({}, { state: 'MERGED' })],
    ['files unknown', facts({}, { files: [] })],
  ]) {
    it(`does not merge: ${name} (the CEO decides)`, () => {
      assert.equal(autoMerge({ event: ready(), facts: f, cfg }), null)
      assert.equal(decide(ready(), f, {}, cfg).route, 'ceo')
    })
  }
  it('acts only on the repos it is given', () => {
    const only = routerOf({ repos: ['other'] })
    assert.equal(autoMerge({ event: ready(), facts: facts(), cfg: only }), null)
  })
  it('reads the verdict from the message when facts do not have it', () => {
    assert.equal(reviewOf('Approve? Review: Pass · 2 minor'), 'pass')
    assert.equal(reviewOf('Review: Fail'), 'other')
    assert.equal(reviewOf('no verdict'), null)
  })
})

describe('rule 3: gated and user-facing go to the owner', () => {
  it('a CODEOWNERS path', () => {
    const d = decide(ready(), facts({}, { gates: ['gate path: .github/CODEOWNERS'] }), {}, cfg)
    assert.equal(d.route, 'christoph')
    assert.equal(d.rule, 3)
    assert.equal(d.item.kind, 'approve')
    assert.equal(d.item.gated, true)
  })
  it('a new runtime dependency, an owner-kept path, a body that asks for him', () => {
    assert.equal(decide(ready(), facts({}, { deps: ['left-pad'] }), {}, cfg).route, 'christoph')
    assert.equal(decide(ready(), facts({}, { files: ['db/migrations/001.sql'] }), {}, cfg).route, 'christoph')
    assert.equal(decide(ready(), facts({}, { needsYou: true }), {}, cfg).route, 'christoph')
    assert.equal(decide(ready(), facts({}, { reviewRequired: true }), {}, cfg).route, 'christoph')
  })
  it('user-facing: paths, and words in the title', () => {
    assert.equal(decide(ready(), facts({}, { files: ['apps/web/src/Hero.tsx'] }), {}, cfg).route, 'christoph')
    assert.equal(decide(ready({ title: 'feat(landing): new hero' }), facts(), {}, cfg).route, 'christoph')
    const own = routerOf({ userFacing: { paths: ['^shop/'], words: 'checkout flow' } })
    assert.equal(userFacingReasons(ready(), pr({ files: ['shop/cart.ts'] }), own).length, 1)
    assert.equal(userFacingReasons(ready({ title: 'new landing' }), pr(), own).length, 0)
  })
  it('a test or a doc next to UI code is not user-facing', () => {
    assert.equal(userFacingReasons(ready(), pr({ files: ['src/Panel.test.tsx', 'docs/shot.png', 'tests/a.css'] }), cfg).length, 0)
  })
  it('carries the memo, the media and the three sentences; asks the agent for them once when a gated PR has none', () => {
    const d = humanApprove({ event: ready(), facts: facts({}, { gates: ['gate path: x'], memo: 'MEMO', media: ['https://x/a.png'], sentences: '' }), cfg })
    assert.equal(d.item.memo, 'MEMO')
    assert.deepEqual(d.item.media, ['https://x/a.png'])
    assert.equal(d.actions[0].type, 'tell')
    assert.match(d.actions[0].text, /what changes, what could go wrong, how to undo/)
    assert.deepEqual(pending(d, { asked: { [d.actions[0].once]: 1 } }), [])
    const has = humanApprove({ event: ready(), facts: facts({}, { gates: ['gate path: x'], sentences: 'It changes a. It could break b. Revert c.' }), cfg })
    assert.deepEqual(has.actions, [])
  })
  it('never merges what rule 3 holds, even called on its own', () => {
    assert.equal(autoMerge({ event: ready(), facts: facts({}, { gates: ['gate path: x'] }), cfg }), null)
    assert.equal(autoMerge({ event: ready({ title: 'feat(video): clip' }), facts: facts(), cfg }), null)
  })
})

describe('rule 1: dedupe', () => {
  const f = facts()
  it('drops the same task and state when nothing is new', () => {
    const d1 = decide(ready(), f, {}, cfg)
    const state = remember({}, ready(), d1, f, 't1', true)
    const again = decide(ready({ msg: 'Approve to merge? Review: Pass. Re-merged with main, tests pass.' }), f, state, cfg)
    assert.equal(again.route, 'drop')
    assert.equal(again.rule, 1)
  })
  it('is new with a new commit, a closing note change or a check change', () => {
    const state = remember({}, ready(), decide(ready(), f, {}, cfg), f, 't1', true)
    for (const g of [facts({}, { head: 'def' }), facts({ noteHash: 'n2' }), facts({}, { ci: 'failing', ciFailing: ['test'] })])
      assert.equal(dedupe({ event: ready(), facts: g, state }), null)
  })
  it('does not drop on a guess: without facts a different message is a different event', () => {
    const none = { pr: null, noteHash: '' }
    assert.notEqual(fingerprint(blocked('a'), none), fingerprint(blocked('b'), none))
    assert.equal(fingerprint(blocked('a'), none), fingerprint(blocked('a'), none))
  })
  it('is another task or another state, not a repeat', () => {
    const state = remember({}, ready(), decide(ready(), f, {}, cfg), f, 't1', true)
    assert.equal(dedupe({ event: ready({ id: 'acme/6' }), facts: f, state }), null)
    assert.equal(dedupe({ event: failed('x'), facts: f, state }), null)
  })
  it('does not count an action that failed as handled', () => {
    const state = remember({}, ready(), decide(ready(), f, {}, cfg), f, 't1', false)
    assert.equal(dedupe({ event: ready(), facts: f, state }), null)
  })
})

describe('rule 4: retry once', () => {
  const mech = failed('Review failed: review timed out after 60m (review.timeout). Retry the task to review again')
  it('retries a mechanical failure once, then the second goes to the CEO', () => {
    const first = decide(mech, null, {}, cfg)
    assert.equal(first.route, 'retry')
    assert.deepEqual(first.actions, [{ type: 'retry', id: 'acme/5' }])
    const state = remember({}, mech, first, null, 't1', true)
    const second = decide(mech, null, state, cfg) // the same message again: a second failure, not a repeat
    assert.equal(second.route, 'ceo')
    assert.equal(second.rule, 4)
    assert.match(second.reason, /failed again/)
  })
  it('covers a locked index, a failed push, a conflict with main', () => {
    for (const m of ['Could not commit the work: the Git index is locked', 'Could not push the branch', 'merge conflict with main in 3 files'])
      assert.equal(decide(failed(m), null, {}, cfg).route, 'retry', m)
  })
  it('a flaky or infra CI failure: a tell with the check log; a code failure goes to the CEO', () => {
    const ci = blocked('Local checks passed; pull request still blocked: Pull request checks failed.')
    const infra = decide(ci, { pr: pr({ ci: 'failing', ciLog: 'npm ERR! network ETIMEDOUT registry' }) }, {}, cfg)
    assert.equal(infra.route, 'retry')
    assert.equal(infra.actions[0].type, 'tell')
    assert.match(infra.actions[0].text, /ETIMEDOUT/)
    assert.equal(decide(ci, { pr: pr({ ci: 'failing', ciLog: 'AssertionError: expected 1 to equal 2' }) }, {}, cfg).route, 'ceo')
    assert.equal(decide(ci, { pr: null }, {}, cfg).route, 'ceo')
  })
  it('a spent budget or an unknown error is not a glitch', () => {
    assert.equal(retryMechanical({ event: failed('stopped at 50m tokens', { kind: 'cap reached' }), facts: null, state: {}, cfg }), null)
    assert.equal(decide(failed('UserPromptSubmit 3 1 2 When the user submits a prompt'), null, {}, cfg).route, 'ceo')
  })
  it('a task that gets through starts over with a first failure', () => {
    const s1 = remember({}, mech, decide(mech, null, {}, cfg), null, 't1', true)
    assert.equal(s1.retries['acme/5'].n, 1)
    const s2 = remember(s1, ready(), decide(ready(), facts(), s1, cfg), facts(), 't2', true)
    assert.equal(s2.retries['acme/5'], undefined)
  })
})

describe('rule 5: needs you', () => {
  it('a login, a key, an account, a step on his machine: a Do item', () => {
    for (const m of ['Classifier denied typing the saved TinyLaunch password', 'I have no Polar token', 'Needs creating in the account', 'please run  sh ops/orca/install-plugins.sh  on the mini', 'The reviewer shows a dialog: open it and answer']) {
      const d = decide(blocked(m), null, {}, cfg)
      assert.equal(d.route, 'christoph', m)
      assert.equal(d.item.kind, 'do')
    }
  })
  it('a decision the CEO can take goes to the CEO', () => {
    const d = decide(blocked('OK to add a --publish-at path, or should we cut scope to 1 Short a day?'), null, {}, cfg)
    assert.equal(d.route, 'ceo')
    assert.equal(d.rule, 5)
  })
  it('a decision beats a keyword: "which account" is the CEO’s', () => {
    assert.equal(needsYou({ event: blocked('which account should we use? scope question'), cfg }).route, 'ceo')
  })
})

describe('rule 6: when in doubt, escalate', () => {
  it('unknown events and unknown needs go to the CEO with the reason', () => {
    assert.equal(decide(blocked('Tell me live after 09:01'), null, {}, cfg).route, 'ceo')
    const d = escalate({ event: ready(), facts: facts({}, { ci: 'pending' }) })
    assert.match(d.reason, /CI pending/)
    assert.match(escalate({ event: ready(), facts: { pr: null } }).reason, /facts unavailable/)
  })
  it('a rule that throws is a rule that is unsure', () => {
    const d = decide(ready(), { pr: { files: 'not a list', ci: 'passing' }, review: 'pass' }, {}, cfg)
    assert.equal(d.route, 'ceo')
  })
  it('every decision carries a rule and a reason', () => {
    for (const [e, f] of [[ready(), facts()], [ready(), null], [failed('index is locked'), null], [blocked('password'), null], [blocked('?'), null]]) {
      const d = decide(e, f, {}, cfg)
      assert.ok(d.rule >= 1 && d.rule <= 6 && d.reason.length > 5, JSON.stringify(d))
    }
  })
})

describe('delivery: the digest and the table', () => {
  const at = (h, m = 0) => new Date(2026, 11, 2, h, m)
  it('is due inside 08:00 to 22:00, every 2 hours', () => {
    assert.equal(digestDue(at(7, 59), null, cfg), false)
    assert.equal(digestDue(at(8), null, cfg), true)
    assert.equal(digestDue(at(22), null, cfg), true)
    assert.equal(digestDue(at(23), null, cfg), false)
    assert.equal(digestDue(at(10), at(8).toISOString(), cfg), true)
    assert.equal(digestDue(at(9), at(8).toISOString(), cfg), false)
  })
  it('lists what the rules did, and is null when nothing happened', () => {
    assert.equal(digest([]), null)
    assert.equal(digest([{ route: 'ceo', id: 'a/1', rule: 6, reason: 'x' }]), null) // the CEO already heard of it
    const text = digest([
      { route: 'merge', id: 'a/1', title: 'fix: a', rule: 2, reason: 'review Pass' },
      { route: 'retry', id: 'a/2', title: 'b', rule: 4, reason: 'timeout' },
      { route: 'christoph', id: 'a/3', title: 'c', rule: 3, reason: 'gate path' },
      { route: 'drop', id: 'a/3', title: 'c', rule: 1, reason: 'repeat' },
      { route: 'drop', id: 'a/3', title: 'c', rule: 1, reason: 'repeat' },
    ])
    assert.match(text, /merged \(1\):\n- a\/1/)
    assert.match(text, /retried \(1\)/)
    assert.match(text, /sent to Christoph \(1\)/)
    assert.match(text, /dropped \(repeat\) \(2\):\n- a\/3 .*\n(?!- )/) // one line for the same repeat
    assert.match(text, /Veto/)
    assert.match(digest([{ route: 'merge', id: 'a/1', rule: 2, reason: 'r' }], { shadow: true }), /SHADOW/)
  })
  it('a table row per event and a tally', () => {
    const rows = [{ event: ready(), decision: decide(ready(), facts(), {}, cfg) }, { event: failed('x|y'), decision: decide(failed('x|y'), null, {}, cfg) }]
    assert.deepEqual(tally(rows), { drop: 0, merge: 1, christoph: 0, retry: 0, ceo: 1, total: 2 })
    assert.equal(table(rows).split('\n').length, 4)
    assert.match(table(rows), /\| merge \| 2 \|/)
  })
})

describe('config', () => {
  it('defaults: off, digest 08:00 to 22:00 every 2 hours; a company adds its own patterns', () => {
    const d = routerOf({})
    assert.equal(d.mode, 'off')
    assert.deepEqual(d.digest, { from: 8, to: 22, everyHours: 2 })
    assert.equal(routerOf({ mode: 'nonsense' }).mode, 'off')
    assert.ok(routerOf({ mechanical: ['disk full'] }).mechanical.some((r) => r.test('disk full')))
  })
})

// ---------- the CLI, for real ----------

const KIT = fileURLToPath(new URL('../bin/agent-kit.mjs', import.meta.url))

function world({ mode, router = {}, prJson, boardFail = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'router-'))
  const repo = join(dir, 'repo')
  const data = join(dir, 'data')
  const bin = join(dir, 'bin')
  for (const d of [repo, data, bin]) mkdirSync(d, { recursive: true })
  spawnSync('git', ['init', '-q'], { cwd: repo })
  writeFileSync(join(repo, 'agent-kit.config.json'), JSON.stringify({ name: 'acme', linear: { owner: 'Pat' }, router: { mode, ...router } }))
  const calls = join(dir, 'calls.log')
  writeFileSync(join(dir, 'pr.json'), JSON.stringify(prJson ?? {}))
  const script = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
    chmodSync(join(bin, name), 0o755)
  }
  script('gh', `echo "gh $*" >> "${calls}"\ncase "$1 $2" in\n  "pr view") cat "${join(dir, 'pr.json')}";;\n  "pr ready"|"pr merge") ;;\n  *) exit 1;;\nesac`)
  script('board', `echo "board $*" >> "${calls}"\ncase "$1" in\n  list) echo '[{"id":"acme/5"}]';;\n  *) ${boardFail ? 'echo "refused" >&2; exit 1' : 'exit 0'};;\nesac`)
  script('gate', `cat >> "${join(dir, 'gate-input.log')}"\necho >> "${join(dir, 'gate-input.log')}"\nif [ -f "${join(dir, 'gate-says')}" ]; then cat "${join(dir, 'gate-says')}" >&2; exit 2; fi`)
  const env = { ...process.env, AGENT_KIT_MERGE_GATE: join(bin, 'gate'), AGENT_KIT_ROOT: repo, HERDR_PROJECTS_DATA_DIR: data, HERDR_PROJECTS_BIN: join(bin, 'board'), PATH: `${bin}:${process.env.PATH}`, AGENT_KIT_ROUTER: '' }
  const decideOn = (event, extra = []) => {
    const r = spawnSync('node', [KIT, 'router', 'decide', '--json', '--event', JSON.stringify(event), ...extra], { env, encoding: 'utf8' })
    return { ...r, json: r.stdout.trim() ? JSON.parse(r.stdout.trim().split('\n').pop()) : null }
  }
  const log = () => (existsSync(join(data, 'router', 'decisions.jsonl')) ? readFileSync(join(data, 'router', 'decisions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) : [])
  const called = () => (existsSync(calls) ? readFileSync(calls, 'utf8') : '')
  const run = (...a) => spawnSync('node', [KIT, 'router', ...a], { env, encoding: 'utf8' })
  const decideAsync = (event) => new Promise((res) => { const p = spawn('node', [KIT, 'router', 'decide', '--json', '--event', JSON.stringify(event)], { env }); let out = ''; p.stdout.on('data', (d) => (out += d)); p.on('close', () => res(JSON.parse(out.trim().split('\n').pop()))) })
  return { dir, data, decideOn, decideAsync, log, called, run, env }
}

const GREEN = { number: 9, state: 'OPEN', isDraft: false, headRefOid: 'abc', baseRefName: 'main', reviewDecision: '', statusCheckRollup: [{ name: 'check', conclusion: 'SUCCESS', status: 'COMPLETED' }], files: [{ path: 'src/api/retry.ts' }], body: '' }

describe('the CLI, as the board runs it', () => {
  it('off: every event goes to the CEO, nothing is read, run or written', () => {
    const w = world({ mode: 'off', prJson: GREEN })
    const r = w.decideOn(ready())
    assert.equal(r.json.deliver, 'ceo')
    assert.equal(w.called(), '')
    assert.deepEqual(w.log(), [])
  })
  it('shadow: the CEO still gets everything, the decision is logged, nothing is done', () => {
    const w = world({ mode: 'shadow', prJson: GREEN })
    const r = w.decideOn(ready())
    assert.equal(r.json.deliver, 'ceo')
    assert.equal(w.log()[0].route, 'merge')
    assert.equal(w.log()[0].mode, 'shadow')
    assert.ok(!/board approve|pr merge|pr ready/.test(w.called()), w.called())
  })
  it('live: merges through the board path, never with --anyway, and does not wake the CEO', () => {
    const w = world({ mode: 'live', prJson: { ...GREEN, isDraft: true } })
    const r = w.decideOn(ready())
    assert.equal(r.json.deliver, 'skip')
    const calls = w.called()
    assert.match(calls, /gh pr ready https:\/\/github.com\/acme\/app\/pull\/9/)
    assert.match(calls, /board approve acme\/5\n/)
    assert.ok(!calls.includes('anyway'))
    assert.ok(calls.indexOf('pr ready') < calls.indexOf('board approve'), 'draft is marked ready first')
    assert.deepEqual(w.log()[0].executed.map((x) => [x.type, x.ok]), [['ready', true], ['merge', true]])
  })
  it('live: a repeat is dropped without touching anything', () => {
    const w = world({ mode: 'live', prJson: GREEN })
    w.decideOn(ready())
    const before = w.called()
    const r = w.decideOn(ready({ at: '2026-12-02T11:00:00Z' }))
    assert.equal(r.json.deliver, 'skip')
    assert.equal(w.log()[1].route, 'drop')
    assert.equal(w.called().replace(before, '').includes('board approve'), false)
  })
  it('live: an action that fails wakes the CEO with the reason', () => {
    const w = world({ mode: 'live', prJson: GREEN, boardFail: true })
    const r = w.decideOn(ready())
    assert.equal(r.json.deliver, 'ceo')
    assert.match(r.json.reason, /action failed: refused/)
  })
  it('live: red CI is an exception for the CEO', () => {
    const w = world({ mode: 'live', prJson: { ...GREEN, statusCheckRollup: [{ name: 'check', conclusion: 'FAILURE', status: 'COMPLETED' }] } })
    assert.equal(w.decideOn(ready()).json.deliver, 'ceo')
    assert.ok(!w.called().includes('approve'))
  })
  it('live: a gated PR is held for the owner, an ask is written for his panel, and the agent is asked for the sentences', () => {
    const w = world({ mode: 'live', prJson: { ...GREEN, files: [{ path: 'apps/web/src/Hero.tsx' }] } })
    const r = w.decideOn(ready())
    assert.equal(r.json.deliver, 'skip')
    assert.ok(!w.called().includes('board approve'))
    const ask = JSON.parse(readFileSync(join(w.data, 'router', 'asks.jsonl'), 'utf8').trim())
    assert.equal(ask.kind, 'approve')
    assert.equal(ask.pr, 'https://github.com/acme/app/pull/9')
  })
  it('live: retry once, the second failure reaches the CEO', () => {
    const w = world({ mode: 'live' })
    const e = failed('Review failed: review timed out after 60m (review.timeout)')
    assert.equal(w.decideOn(e).json.deliver, 'skip')
    assert.match(w.called(), /board retry acme\/5/)
    assert.equal(w.decideOn(e).json.deliver, 'ceo')
  })
  it('a broken event never loses the event: the CEO gets it', () => {
    const w = world({ mode: 'live' })
    const r = spawnSync('node', [KIT, 'router', 'decide'], { env: w.env, encoding: 'utf8', input: 'not json' })
    assert.equal(r.stdout.trim(), 'ceo')
  })
  it('shadow and live keep their own state: a shadow day does not make live drop anything', () => {
    const w = world({ mode: 'shadow', prJson: GREEN })
    w.decideOn(ready())
    w.run('mode', 'live')
    const r = w.decideOn(ready({ at: '2026-12-02T11:00:00Z' }))
    assert.equal(w.log().at(-1).route, 'merge')
    assert.equal(r.json.deliver, 'skip')
  })
  it('the switch is one file: mode off turns everything back to the CEO', () => {
    const w = world({ mode: 'live', prJson: GREEN })
    assert.match(w.run('mode').stdout, /^live/)
    w.run('mode', 'off')
    assert.equal(w.decideOn(ready()).json.deliver, 'ceo')
    assert.equal(w.called(), '')
    assert.equal(w.run('mode', 'sideways').status, 1)
  })
  it('replay: a day of events, nothing done', () => {
    const w = world({ mode: 'live', prJson: GREEN })
    writeFileSync(join(w.data, 'ceo-inbox.jsonl'), [ready(), ready({ at: '2026-12-02T11:00:00Z' }), failed('Could not push the branch'), ready({ at: '2026-12-01T09:00:00Z' })].map((e) => JSON.stringify(e)).join('\n'))
    const r = w.run('replay', '--day', '2026-12-02')
    assert.match(r.stdout, /3 events: 0 to the CEO, 1 dropped, 1 merged, 0 to Christoph, 1 retried/)
    assert.ok(!/board (approve|retry)|pr (merge|ready)/.test(w.called()), w.called())
    assert.deepEqual(w.log(), [])
  })
  it('digest: nothing, then what happened; shadow prints but does not send', () => {
    const w = world({ mode: 'live', prJson: GREEN })
    assert.match(w.run('digest', '--force').stdout, /nothing happened/)
    w.decideOn(ready())
    const out = w.run('digest', '--force', '--send').stdout
    assert.match(out, /merged \(1\)/)
    const inbox = readFileSync(join(w.data, 'ceo-inbox.jsonl'), 'utf8')
    assert.match(inbox, /router digest/)
    assert.match(w.run('digest', '--force').stdout, /nothing happened/) // already sent
  })
  it('digest through the repo’s notify command sets the event the CEO wakes on', () => {
    const w = world({ mode: 'live', prJson: GREEN, router: { notify: 'notify.sh' } })
    writeFileSync(join(w.dir, 'repo', 'notify.sh'), `#!/bin/sh\necho "$HERDR_PROJECTS_EVENT|$AGENT_KIT_ROUTED" > "${join(w.dir, 'notified')}"\n`)
    chmodSync(join(w.dir, 'repo', 'notify.sh'), 0o755)
    w.decideOn(ready())
    w.run('digest', '--force', '--send')
    assert.equal(readFileSync(join(w.dir, 'notified'), 'utf8').trim(), 'router digest|1')
  })
})

describe('review fixes', () => {
  it('the merge goes through the merge gate with the commands it would run; a refusal for the owner holds it for him', () => {
    const w = world({ mode: 'live', prJson: GREEN })
    writeFileSync(join(w.dir, 'gate-says'), 'BLOCKED: acme/5 is a result: the owner approves it in the review list (rules/result-review.md). Leave it there.')
    const r = w.decideOn(ready())
    assert.equal(r.json.route, 'christoph')
    assert.match(r.json.reason, /merge gate/)
    assert.ok(!w.called().includes('board approve') && !w.called().includes('pr merge'))
    const gate = readFileSync(join(w.dir, 'gate-input.log'), 'utf8')
    assert.match(gate, /herdr-projects approve acme\/5/)
    assert.match(readFileSync(join(w.data, 'router', 'asks.jsonl'), 'utf8'), /"kind":"approve"/)
  })
  it('a clean gate is asked about both commands, then the merge happens', () => {
    const w = world({ mode: 'live', prJson: GREEN })
    assert.equal(w.decideOn(ready()).json.deliver, 'skip')
    const gate = readFileSync(join(w.dir, 'gate-input.log'), 'utf8')
    assert.match(gate, /herdr-projects approve acme\/5/)
    assert.match(gate, /gh pr merge https:\/\/github.com\/acme\/app\/pull\/9 --squash/)
    assert.match(w.called(), /board approve acme\/5/)
  })
  it('a gate that cannot tell sends it to the CEO', () => {
    const w = world({ mode: 'live', prJson: GREEN })
    writeFileSync(join(w.dir, 'gate-says'), 'BLOCKED: could not read the files of PR acme/app#9 (gh offline).')
    assert.equal(w.decideOn(ready()).json.deliver, 'ceo')
    assert.ok(!w.called().includes('board approve'))
  })
  it('shadow asks the gate too, so its log says what live would do', () => {
    const w = world({ mode: 'shadow', prJson: GREEN })
    writeFileSync(join(w.dir, 'gate-says'), 'BLOCKED: PR acme/app#9 is one the owner merges (ops/CEO.md): prices and payments')
    w.decideOn(ready())
    assert.equal(w.log()[0].route, 'christoph', JSON.stringify(w.log()[0]))
  })
  it('events that arrive together do not overwrite each other’s state', async () => {
    const w = world({ mode: 'live', prJson: GREEN })
    const events = [1, 2, 3, 4, 5, 6].map((n) => ready({ id: `acme/${n}` }))
    await Promise.all(events.map((e) => w.decideAsync(e)))
    const state = JSON.parse(readFileSync(join(w.data, 'router', 'state-live.json'), 'utf8'))
    assert.equal(Object.keys(state.handled).length, 6)
    const before = w.called().split('board approve').length
    // the same event, twice at once: one merge, one drop
    await Promise.all([w.decideAsync(ready({ id: 'acme/5' })), w.decideAsync(ready({ id: 'acme/5' }))])
    assert.equal(w.called().split('board approve').length, before, 'acme/5 was merged already: no second approve')
    assert.equal(w.log().filter((l) => l.route === 'drop').length, 2)
  })
  it('the owner’s panel lists what the router holds, with its memo', () => {
    const row = { id: 'acme/5', state: 'blocked', kind: 'permission', title: 'feat(ui): hero', msg: 'Approve to merge? Review: Pass.', stage: 'approval', pr: 'https://github.com/acme/app/pull/9' }
    const run = (asks) => collect({ board: { list: () => [row], details: () => ({ task: { id: 'KIT-5', title: row.title, stage: 'approval' }, pr: row.pr }) }, data: '/d', readFile: (p) => (p.endsWith('closing-note.md') ? 'A plain note.' : null), mtime: () => 1, now: Date.parse('2026-12-02T12:00:00Z'), asks })
    assert.equal(run([]).length, 0)
    const ask = { at: '2026-12-02T10:00:00Z', id: 'acme/5', kind: 'approve', why: ['user-facing path: apps/web/src/Hero.tsx'], memo: 'MEMO' }
    const items = run(routedAsks(JSON.stringify(ask)))
    assert.equal(items.length, 1)
    assert.equal(items[0].kind, 'needs')
    assert.equal(items[0].ready, true)
    assert.equal(items[0].brief, 'MEMO')
    assert.match(items[0].why[0], /held for you by the router/)
    assert.equal(routedAsks('junk\n' + JSON.stringify(ask) + '\n' + JSON.stringify({ ...ask, memo: 'NEW' })).length, 1)
  })
  it('rule 4 does not retry a human-only ask or a plain "502" in a test result; rule 5 knows env var names', () => {
    assert.equal(decide(blocked('Need your 2FA code to log in to the infra dashboard'), null, {}, cfg).route, 'christoph')
    assert.equal(decide(failed('tests failed: expected 502 got 200 in src/infra/x.ts'), null, {}, cfg).route, 'ceo')
    assert.equal(decide(failed('upstream HTTP 503 from the registry'), null, {}, cfg).route, 'retry')
    assert.equal(decide(blocked('Review wants a STRIPE_TEST_SECRET_KEY in main .env'), null, {}, cfg).route, 'christoph')
  })
  it('the digest window ends at 22:00', () => {
    assert.equal(digestDue(new Date(2026, 11, 2, 22, 0), null, cfg), true)
    assert.equal(digestDue(new Date(2026, 11, 2, 22, 45), null, cfg), false)
  })
  it('a digest whose notify command fails is not marked sent', () => {
    const w = world({ mode: 'live', prJson: GREEN, router: { notify: 'notify.sh' } })
    writeFileSync(join(w.dir, 'repo', 'notify.sh'), '#!/bin/sh\nexit 1\n')
    chmodSync(join(w.dir, 'repo', 'notify.sh'), 0o755)
    w.decideOn(ready())
    w.run('digest', '--force', '--send')
    assert.match(w.run('digest', '--force').stdout, /merged \(1\)/)
  })
})
