import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply, ceoOf, close, tabTitles, dayOf, findCeo, hasSession, idle, jobs, pinned, reset, resetPlan, send, startCommand, up } from '../src/lib/orca-ceo.mjs'

const cfg = ceoOf({ worktree: '../acme-ceo', displayName: 'Lucy' }, { agent: 'acme-ceo', main: '/w/acme', board: '/w/board' })

/** A fake Orca: one terminal list, scriptable idleness, every call recorded. */
function fake({ terminals = [], busy = false, pin = true, idleAfterClear = true } = {}) {
  const calls = []
  let cleared = false
  const state = { terminals: [...terminals] }
  const orca = (args) => {
    calls.push(args)
    const [group, cmd] = args
    const ok = (json) => ({ code: 0, out: '', json })
    if (group === 'terminal' && cmd === 'list') return ok({ terminals: state.terminals })
    if (group === 'terminal' && cmd === 'create') {
      const t = { handle: 'term_new', paneTitle: args[args.indexOf('--title') + 1] }
      state.terminals.push(t)
      return ok({ terminal: t })
    }
    if (group === 'terminal' && cmd === 'wait') {
      const isIdle = !busy && (!cleared || idleAfterClear)
      return isIdle ? ok({ wait: { satisfied: true } }) : { code: 1, out: 'timeout', json: undefined }
    }
    if (group === 'terminal' && cmd === 'send') {
      if (args[args.indexOf('--text') + 1] === '/clear') cleared = true
      return ok({ send: { accepted: true } })
    }
    if (group === 'worktree' && cmd === 'show') return ok({ worktree: { isPinned: pin } })
    return ok({})
  }
  return { orca, calls, state }
}
const sent = (calls) => calls.filter((c) => c[1] === 'send').map((c) => c[c.indexOf('--text') + 1])

describe('ceoOf', () => {
  it('fills defaults and resolves the worktree against the main checkout', () => {
    assert.equal(cfg.worktree, '/w/acme-ceo')
    assert.equal(cfg.displayName, 'Lucy')
    assert.equal(cfg.title, 'CEO')
    assert.equal(cfg.command, 'claude --agent ceo --remote-control acme-ceo')
    assert.equal(cfg.inbox, '/w/board/ceo-inbox.jsonl')
    assert.deepEqual([cfg.reset.at, cfg.reset.until, cfg.reset.every], ['04:30', '06:30', 15])
    assert.match(cfg.reset.kickoff, /^New day: read ops\/CEO\.md/)
  })
  it('is null without a block and refuses a bad one', () => {
    assert.equal(ceoOf(undefined, { main: '/w' }), null)
    assert.throws(() => ceoOf({}, { main: '/w' }), /worktree/)
    assert.throws(() => ceoOf({ worktree: 'x', reset: { at: '7:00' } }, { main: '/w' }), /HH:MM/)
    assert.throws(() => ceoOf({ worktree: 'x', reset: { at: '06:00', until: '05:00' } }, { main: '/w' }), /later/)
  })
})

describe('up', () => {
  it('creates the terminal once, resuming when a session exists, and only focuses the second time', () => {
    const f = fake()
    assert.deepEqual(up(f.orca, cfg, { resume: true }), { action: 'created', handle: 'term_new' })
    const create = f.calls.find((c) => c[1] === 'create')
    assert.ok(create.includes('--focus') && create.includes('--keep-open'))
    assert.equal(create[create.indexOf('--command') + 1], 'claude --agent ceo --remote-control acme-ceo --continue')
    assert.equal(create[create.indexOf('--worktree') + 1], 'path:/w/acme-ceo')
    assert.deepEqual(up(f.orca, cfg), { action: 'found', handle: 'term_new' })
    assert.equal(f.calls.filter((c) => c[1] === 'create').length, 1)
    assert.ok(f.calls.some((c) => c[1] === 'switch' && c.includes('term_new')))
  })
  it('finds the terminal by its pane title, not the process title', () => {
    const t = { handle: 't1', title: 'Claude Code', paneTitle: 'CEO' }
    assert.equal(findCeo([{ handle: 'x', title: 'CEO' }, t], cfg), t)
  })
  it('reads the tab title from the visual layouts, also in a split tab', () => {
    const layouts = [{ root: { type: 'group', tabs: [
      { tabId: 'a', title: 'Shell', panes: { type: 'terminal', handle: 'h1', title: 'zsh' } },
      { tabId: 'b', title: 'CEO', panes: { type: 'split', first: { type: 'terminal', handle: 'h2', title: 'Claude Code' }, second: { type: 'terminal', handle: 'h3' } } },
    ] } }]
    assert.deepEqual(tabTitles(layouts), { h1: 'Shell', h2: 'CEO', h3: 'CEO' })
    assert.equal(findCeo([{ handle: 'h2', title: 'Claude Code', tabTitle: 'CEO' }], cfg).handle, 'h2')
  })
  it('does not add --continue twice', () => {
    assert.equal(startCommand({ command: 'claude --continue' }, true), 'claude --continue')
    assert.equal(startCommand(cfg, false), cfg.command)
    assert.equal(startCommand(cfg, 'abc-123'), `${cfg.command} --resume abc-123`)
  })
  it('resumes only when the folder has a Claude session', () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-ceo-'))
    assert.equal(hasSession('/w/acme-ceo', home), false)
    mkdirSync(join(home, '.claude/projects/-w-acme-ceo'), { recursive: true })
    assert.equal(hasSession('/w/acme-ceo', home), false)
    writeFileSync(join(home, '.claude/projects/-w-acme-ceo/s.jsonl'), '{}\n')
    assert.equal(hasSession('/w/acme-ceo', home), true)
  })
})

describe('send', () => {
  it('sends one line to an idle CEO', () => {
    const f = fake({ terminals: [{ handle: 't1', paneTitle: 'CEO' }] })
    assert.equal(send(f.orca, cfg, 'Board event: x'), 'sent')
    assert.deepEqual(sent(f.calls), ['Board event: x'])
  })
  it('never types over a busy CEO and says so', () => {
    const f = fake({ terminals: [{ handle: 't1', paneTitle: 'CEO' }], busy: true })
    assert.equal(send(f.orca, cfg, 'x'), 'busy')
    assert.deepEqual(sent(f.calls), [])
  })
  it('says absent when no terminal is titled CEO', () => {
    const f = fake({ terminals: [{ handle: 't1', paneTitle: 'other' }] })
    assert.equal(send(f.orca, cfg, 'x'), 'absent')
    assert.equal(idle(f.orca, 't1'), true)
  })
})

describe('close', () => {
  it('closes the tab only while the CEO is idle, unless forced', () => {
    const f = fake({ terminals: [{ handle: 't1', paneTitle: 'CEO' }] })
    assert.equal(close(f.orca, cfg), 'closed')
    assert.ok(f.calls.some((c) => c.join(' ') === 'terminal close --terminal t1 --tab'))
    const b = fake({ terminals: [{ handle: 't1', paneTitle: 'CEO' }], busy: true })
    assert.equal(close(b.orca, cfg), 'busy')
    assert.equal(close(b.orca, cfg, { force: true }), 'closed')
    assert.equal(close(fake().orca, cfg), 'absent')
  })
})

describe('daily reset', () => {
  const at = (hhmm, day = '2026-12-03') => new Date(`${day}T${hhmm}:00`)
  it('waits before 04:30, runs inside the window, skips once after 06:30, then idles', () => {
    assert.equal(resetPlan(at('04:29'), {}, cfg), 'wait')
    assert.equal(resetPlan(at('04:30'), {}, cfg), 'run')
    assert.equal(resetPlan(at('06:29'), {}, cfg), 'run')
    assert.equal(resetPlan(at('06:30'), {}, cfg), 'skip')
    assert.equal(resetPlan(at('06:45'), { date: '2026-12-03', stage: 'skipped' }, cfg), 'idle')
    assert.equal(resetPlan(at('05:00'), { date: '2026-12-03', stage: 'done' }, cfg), 'idle')
    assert.equal(resetPlan(at('05:00'), { date: '2026-12-02', stage: 'done' }, cfg), 'run', "yesterday's state does not count")
    assert.equal(dayOf(at('04:30')), '2026-12-03')
  })
  it('sends /clear, then the kickoff line, to an idle CEO', () => {
    const f = fake({ terminals: [{ handle: 't1', paneTitle: 'CEO' }] })
    assert.deepEqual(reset(f.orca, cfg, {}, at('04:30'), { settleMs: 10 }), { result: 'done', stage: 'done' })
    assert.deepEqual(sent(f.calls), ['/clear', cfg.reset.kickoff])
  })
  it('sends nothing to a busy CEO', () => {
    const f = fake({ terminals: [{ handle: 't1', paneTitle: 'CEO' }], busy: true })
    assert.equal(reset(f.orca, cfg, {}, at('04:30')).result, 'busy')
    assert.deepEqual(sent(f.calls), [])
  })
  it('sends only the kickoff on a retry after /clear', () => {
    const f = fake({ terminals: [{ handle: 't1', paneTitle: 'CEO' }], idleAfterClear: false })
    const first = reset(f.orca, cfg, {}, at('04:30'), { settleMs: 10 })
    assert.deepEqual([first.result, first.stage], ['failed', 'cleared'])
    assert.deepEqual(sent(f.calls), ['/clear'])
    const g = fake({ terminals: [{ handle: 't1', paneTitle: 'CEO' }] })
    const second = reset(g.orca, cfg, { date: '2026-12-03', stage: 'cleared' }, at('04:45'), { settleMs: 10 })
    assert.equal(second.result, 'done')
    assert.deepEqual(sent(g.calls), [cfg.reset.kickoff])
  })
  it('reports absent when there is no CEO terminal', () => {
    assert.equal(reset(fake().orca, cfg, {}, at('04:30')).result, 'absent')
  })
})

describe('apply and the pin check', () => {
  it('sets visibility and name through the CLI and prints the one click when the pin is missing', () => {
    const f = fake({ pin: false })
    const lines = apply(f.orca, cfg, 'path:/w/acme')
    assert.ok(f.calls.some((c) => c.join(' ') === 'repo set --repo path:/w/acme --external-worktree-visibility show'))
    assert.ok(f.calls.some((c) => c.join(' ') === 'worktree set --worktree path:/w/acme-ceo --display-name Lucy'))
    assert.match(lines.join('\n'), /not pinned: in Orca, right-click "Lucy"/)
    assert.equal(pinned(f.orca, cfg), false)
  })
  it('says pinned when it is, and never writes anything for the pin', () => {
    const f = fake({ pin: true })
    assert.match(apply(f.orca, cfg, 'path:/w/acme').join('\n'), /is pinned/)
    assert.ok(!f.calls.some((c) => c.includes('--pin') || c.includes('pin')))
  })
})

describe('review fixes', () => {
  it('the login job never takes focus', () => {
    const j = jobs({ label: 'l', node: '/n', kitBin: '/k', home: '/h' })
    assert.match(j.up.text, /<string>--no-focus<\/string>/)
  })
  it('apply keeps a name the owner fixed in Orca', () => {
    const f = fake()
    const orca = (a) => (a[0] === 'worktree' && a[1] === 'show' ? { code: 0, out: '', json: { worktree: { isPinned: true, displayName: '⚡ Lucy', displayNameMode: 'fixed' } } } : f.orca(a))
    const lines = apply(orca, cfg, 'path:/w/acme')
    assert.match(lines.join('\n'), /keeps its name ⚡ Lucy/)
    assert.ok(!f.calls.some((c) => c.includes('--display-name')))
  })
})

describe('jobs', () => {
  it('writes an up job that polls and a reset job on the configured interval', () => {
    const j = jobs({ label: 'com.acme.orca-ceo', node: '/n/node', kitBin: '/k/agent-kit.mjs', home: '/h', resetEvery: 15 })
    assert.equal(j.up.name, 'com.acme.orca-ceo.up')
    assert.match(j.up.text, /<string>orca<\/string>\s*<string>ceo<\/string>\s*<string>up<\/string>/)
    assert.match(j.reset.text, /<key>StartInterval<\/key><integer>900<\/integer>/)
    assert.match(j.reset.text, /<string>reset<\/string>/)
  })
})
