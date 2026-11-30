import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { paint } from '../src/lib/review-pane.mjs'
import { keepLeft, loadInks, MARKS, markOf, prUrlOf, stateOf } from '../src/lib/review-marks.mjs'
import { render } from '../src/lib/review.mjs'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const MIN = 60 * 1000
const task = (o = {}) => ({ id: 'mb/1', key: 'MB-1', kind: 'spec', repo: 'maelstrom', product: 'tinybreath', title: 'a singing bowl', line: 'a singing bowl', links: [{ url: 'https://example.com/a', type: 'artifact' }], at: NOW - 2 * MIN, ...o })
const pr = (o = {}) => ({ kind: 'pr', id: 'pr:acme/app#8', key: 'app#8', repo: 'app', title: 'feat: x', url: 'https://github.com/acme/app/pull/8', links: [], why: ['review required'], ci: 'passing', ciFailing: [], sentences: '', at: NOW - 3 * MIN, ...o })

describe('row state → mark', () => {
  it('every state has one mark and one ink, in the work board’s glyphs', () => {
    // herdr-projects crates/flow/src/board/theme/marks.rs: ? asks you, ◇ the board's step, ✗ went wrong,
    // ○ to do, ✓ done. ↺ (back with its agent) and ◷ (GitHub's checks run) are the board has no mark for; neither is a
    // moon, which on the board says an agent works.
    assert.deepEqual(Object.fromEntries(Object.entries(MARKS).map(([k, m]) => [k, `${m.mark} ${m.ink}`])), {
      decide: '? red',
      again: '? red',
      approved: '◇ check',
      back: '↺ yellow',
      failing: '✗ red',
      running: '◷ check',
      draft: '○ todo',
      done: '✓ teal',
    })
  })

  it('every mark is one terminal column: one BMP character, no emoji, no variation selector', () => {
    for (const { mark } of Object.values(MARKS)) {
      assert.equal([...mark].length, 1, mark)
      assert.equal(mark.length, 1, `${mark} is one UTF-16 unit`)
      // An emoji (or a character drawn as one by default) takes two columns, as the East Asian wide blocks do.
      assert.doesNotMatch(mark, /\p{Emoji_Presentation}|\p{Extended_Pictographic}/u, `${mark} is no emoji`)
      const c = mark.codePointAt(0)
      const wide = [[0x1100, 0x115f], [0x2e80, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60], [0xffe0, 0xffe6]]
      assert.ok(!wide.some(([lo, hi]) => c >= lo && c <= hi), `${mark} is not in a wide block`)
    }
    // "approve again" is a decision of his like any other: it shares ?, and says why in words.
    assert.equal(MARKS.again.mark, MARKS.decide.mark)
    const own = Object.entries(MARKS).filter(([k]) => k !== 'again').map(([, m]) => m.mark)
    assert.equal(new Set(own).size, own.length, 'each other state its own mark')
  })

  it('a row waiting for him: ?', () => {
    for (const kind of ['spec', 'design', 'result', 'plan']) assert.equal(stateOf(task({ kind })), 'decide', kind)
    assert.equal(stateOf(task({ kind: 'result', lost: true, boardSays: 'Stopped without a summary' })), 'decide')
    assert.equal(stateOf(pr()), 'decide')
    assert.equal(stateOf(pr({ ci: 'none' })), 'decide')
    // The board opens every PR as a draft and his yes counts on one: a draft that waits for him is his.
    assert.equal(stateOf(pr({ draft: true })), 'decide')
  })

  it('approved by him from the pane: ◇ while the board builds, waits for CI or merges', () => {
    for (const short of ['wait…', 'apprvd', 'merge', 'finish', 'build']) assert.equal(stateOf(task({ kind: 'result' }), { short }), 'approved', short)
    assert.equal(stateOf(pr(), { short: 'apprvd', ok: true }), 'approved')
  })

  it('changes requested or sent back: ↺', () => {
    assert.equal(stateOf(task(), { short: 'back', ok: true }), 'back')
    assert.equal(stateOf(pr(), { short: 'chngs', ok: true }), 'back')
    assert.equal(stateOf(pr(), { short: 'cmnt', ok: true }), 'decide', 'a comment decides nothing')
  })

  it('CI failing, a failed approve or a build that never started: ✗', () => {
    assert.equal(stateOf(pr({ ci: 'failing', ciFailing: ['tests'] })), 'failing')
    assert.equal(stateOf(task({ kind: 'result', ci: 'failing' })), 'failing', 'a result takes its PR’s CI')
    assert.equal(stateOf(task(), { short: 'fail', ok: false }), 'failing')
    assert.equal(stateOf(task({ kind: 'stuck' })), 'failing')
  })

  it('CI running: ◷, never the board’s moon of an agent at work', () => {
    assert.equal(stateOf(pr({ ci: 'pending' })), 'running')
    assert.equal(stateOf(pr({ ci: 'pending', draft: true, agentWorking: true })), 'running', 'CI says more than draft')
  })

  it('a draft whose agent still works on it: ○', () => {
    assert.equal(stateOf(pr({ draft: true, agentWorking: true })), 'draft')
  })

  it('merged or done: ✓; approved and gone from the list, not done yet: ◇', () => {
    assert.equal(stateOf(task({ left: true, done: true })), 'done')
    assert.equal(stateOf(task({ left: true })), 'approved')
  })

  it('what he did wins over what the row says: a sent-back PR with red CI is back with its agent', () => {
    assert.equal(stateOf(pr({ ci: 'failing' }), { short: 'chngs' }), 'back')
    assert.deepEqual(markOf(pr({ ci: 'failing' }), { short: 'chngs' }), { state: 'back', mark: '↺', ink: 'yellow' })
  })
})

describe('rows he approved here, after they leave the list', () => {
  const st = { 'mb/1': { short: 'merge', ok: true }, 'mb/2': { short: 'cmnt', ok: true } }
  const statusOf = (id) => st[id] ?? null
  const shown = [task(), task({ id: 'mb/2', key: 'MB-2' }), task({ id: 'mb/3', key: 'MB-3' })]

  it('keeps only the approved ones that left, marked left; ✓ once the board has the task done', () => {
    const kept = keepLeft(shown, [shown[2]], { statusOf, now: NOW })
    assert.deepEqual(kept.map((k) => [k.id, k.left, k.done, stateOf(k)]), [['mb/1', true, false, 'approved']])
    const later = keepLeft(kept, [shown[2]], { statusOf, finished: [{ id: 'mb/1', pr: '' }], now: NOW + 5 * MIN })
    assert.deepEqual(later.map((k) => [k.id, k.leftAt, stateOf(k)]), [['mb/1', NOW, 'done']])
  })

  it('a PR approved here is done when its task or its URL is', () => {
    const p = pr({ task: 'app/4' })
    assert.equal(keepLeft([p], [], { statusOf: () => ({ short: 'apprvd' }), finished: [{ id: 'app/4' }], now: NOW })[0].done, true)
    assert.equal(keepLeft([p], [], { statusOf: () => ({ short: 'apprvd' }), finished: [{ id: 'x/1', pr: p.url }], now: NOW })[0].done, true)
  })

  it('drops a kept row after a while, or when it is back in the list', () => {
    const kept = keepLeft(shown, [], { statusOf, now: NOW })
    assert.equal(keepLeft(kept, [], { statusOf, now: NOW + 31 * MIN }).length, 0)
    assert.equal(keepLeft(kept, [shown[0]], { statusOf, now: NOW + MIN }).length, 0)
  })
})

describe('the pane draws the marks', () => {
  const text = (lines) => lines.map((l) => l.t).join('\n')

  it('one mark per row, all in one column, before the kind', () => {
    const items = [task(), task({ id: 'mb/2', key: 'MB-2', kind: 'stuck' }), pr({ ci: 'pending' }), pr({ id: 'pr:acme/app#9', key: 'app#9', ci: 'failing' }), pr({ id: 'pr:acme/app#10', key: 'app#10', draft: true, agentWorking: true }), task({ id: 'mb/4', key: 'MB-4', left: true, done: true })]
    const st = { 'mb/1': { short: 'back', at: NOW } }
    const lines = render({ items, sel: 0, now: NOW, statusOf: (id) => st[id] ?? null }, 100, 60)
    const rows = lines.filter((l) => l.mark && l.mark.at === 2)
    assert.equal(rows.length, items.length)
    assert.deepEqual(rows.map((l) => l.t[2]), ['↺', '✗', '◷', '✗', '○', '✓'])
    assert.deepEqual(rows.map((l) => l.mark.ink), ['yellow', 'red', 'check', 'red', 'todo', 'teal'])
    assert.ok(rows.every((l) => l.t[1] === ' ' && l.t[3] === ' '), 'a space each side: one column')
    assert.match(text(lines), /Review list · 5 waiting \(3 on GitHub\) · 1 approved here/)
  })

  it('the detail says the selected row’s state in words', () => {
    assert.match(text(render({ items: [pr({ ci: 'pending' })], sel: 0, now: NOW }, 100, 40)), / ◷ CI running/)
    assert.match(text(render({ items: [task({ left: true })], sel: 0, now: NOW }, 100, 40)), /◇ approved by you[^\n]*\n?[^\n]*approved here, it left the list/)
  })

  it('? shows the legend: every mark and what it says, above the keys', () => {
    const lines = render({ items: [task()], sel: 0, now: NOW, mode: 'help' }, 100, 60)
    const t = text(lines)
    assert.ok(t.indexOf('Row marks') < t.indexOf(' Keys'))
    for (const m of Object.values(MARKS)) assert.ok(lines.some((l) => l.mark && l.t.startsWith(` ${m.mark} ${m.says}`) && l.mark.ink === m.ink), m.mark)
  })

  it('paint colours the mark alone, outside the row’s reverse video', () => {
    const line = { t: '▸ ? spec   x', s: 'sel', mark: { at: 2, ink: 'red' } }
    const out = paint(line, { red: '\x1b[38;2;255;90;31m' })
    assert.equal(out, '\x1b[7m▸ \x1b[0m\x1b[38;2;255;90;31m?\x1b[0m\x1b[7m spec   x\x1b[0m\x1b[K')
    assert.equal(paint(line), '\x1b[7m▸ \x1b[0m?\x1b[0m\x1b[7m spec   x\x1b[0m\x1b[K', 'no inks (NO_COLOR): the mark alone')
  })
})

describe('a PR approved here turns ✓ when GitHub says it merged', () => {
  it('GitHub’s merged PRs count as done, a PR row by its URL, a result by its PR', () => {
    const p = pr({ task: '' })
    const r = task({ id: 'mb/9', kind: 'result', prUrl: 'https://github.com/acme/app/pull/9' })
    const statusOf = (id) => ({ [p.id]: { short: 'apprvd' }, 'mb/9': { short: 'merge' } })[id]
    const kept = keepLeft([p, r], [], { statusOf, now: NOW })
    assert.deepEqual(kept.map(stateOf), ['approved', 'approved'], 'gone, not merged yet')
    assert.deepEqual(kept.map(prUrlOf), [p.url, r.prUrl])
    const later = keepLeft(kept, [], { statusOf, merged: [p.url, r.prUrl], now: NOW + MIN })
    assert.deepEqual(later.map(stateOf), ['done', 'done'])
    assert.deepEqual(keepLeft(later, [], { statusOf, now: NOW + 2 * MIN }).map(stateOf), ['done', 'done'], 'done stays done')
  })
})

describe('the pane’s inks: herdr’s theme as the board paints it', () => {
  const cfg = (toml) => () => toml
  it('his custom theme: red is the orange of ?; the greys the board’s readable ones', () => {
    const i = loadInks({ env: { HOME: '/h' }, read: cfg('[theme]\nname = "dracula"\n\n[theme.custom]\npanel_bg = "#0e0e0d"\ntext = "#edede8"\nred = "#ff5a1f"\noverlay0 = "#3a3a37"\noverlay1 = "#5a5a56"\nsubtext0 = "#8a8a85"\n') })
    assert.equal(i.red, '\x1b[38;2;255;90;31m')
    assert.notEqual(i.todo, '\x1b[38;2;90;90;86m', 'overlay1 #5a5a56 is under the floor on #0e0e0d: the board brightens it')
  })
  it('NO_COLOR paints nothing', () => assert.deepEqual(loadInks({ env: { NO_COLOR: '1' }, read: cfg('') }), {}))
  it('auto_switch follows what the terminal told, COLORFGBG where it told nothing', () => {
    const toml = cfg('[theme]\nname = "catppuccin"\nauto_switch = true\n')
    assert.equal(loadInks({ env: {}, read: toml, seen: { light: true } }).red, '\x1b[38;2;210;15;57m', 'light: latte')
    assert.equal(loadInks({ env: {}, read: toml }).red, '\x1b[38;2;243;139;168m', 'nothing said: dark')
    assert.equal(loadInks({ env: { COLORFGBG: '0;15' }, read: toml }).red, '\x1b[38;2;210;15;57m', 'COLORFGBG light')
  })
})

describe('the pane asks the terminal and GitHub', () => {
  it('the terminal’s answers are never taken for keys (g would open the board)', async () => {
    const { keys } = await import('../src/lib/review-pane.mjs')
    assert.deepEqual(keys('j\x1b]10;rgb:eded/eded/e8e8\x1b\\\x1b]11;rgb:0e0e/0e0e/0d0d\x07\x1b[?62;22ck\x1b[A'), ['j', 'k', 'up'])
    assert.deepEqual(keys('\x1b]11;rgb:0e0e/0e'), [], 'an answer cut off at the end of the read')
  })
  it('prStates: GitHub’s state per PR, each asked once; one it does not answer for is left out', async () => {
    const { prStates } = await import('../src/lib/waiting-prs.mjs')
    const asked = []
    const gh = async (a) => {
      asked.push(a.join(' '))
      if (a[2].endsWith('/2')) throw new Error('not found')
      return JSON.stringify({ state: a[2].endsWith('/1') ? 'MERGED' : 'OPEN' })
    }
    const u = (n) => `https://github.com/acme/app/pull/${n}`
    assert.deepEqual(await prStates(gh, [u(1), u(1), u(2), u(3), '']), { [u(1)]: 'MERGED', [u(3)]: 'OPEN' })
    assert.deepEqual(asked.sort(), [1, 2, 3].map((n) => `pr view ${u(n)} --json state`))
  })
})

describe('a terminal answer cut over two reads is never taken for keys', () => {
  // A light terminal's whole answer, as Ghostty sends it: OSC 10, OSC 11 (each ending ESC \ or BEL), then DA1.
  const REPLY = '\x1b]10;rgb:4c4c/4f4f/6969\x1b\\\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62;22c'
  const run = async (reads, awaiting = true) => {
    const { keys, onKey, takeInput, DA1 } = await import('../src/lib/review-pane.mjs')
    const { readAnswers } = await import('../src/lib/board-theme.mjs')
    const calls = []
    const act = new Proxy({}, { get: (_, name) => (...a) => (calls.push(name), { ok: true }) })
    const s = { items: [{ id: 'x/1', key: 'X-1', kind: 'stuck', links: [{ url: 'https://example.com' }] }], sel: 0, scroll: 0, mode: 'list', input: '' }
    let pending = ''
    let wait = awaiting
    const got = []
    let told = {}
    for (const chunk of reads) {
      const r = takeInput(pending, chunk, wait)
      pending = r.pending
      if (DA1.test(r.text)) wait = false
      told = { ...told, ...readAnswers(r.text) }
      for (const k of keys(r.text)) {
        got.push(k)
        onKey(s, k, act)
      }
    }
    return { got, calls, told, pending, mode: s.mode }
  }

  it('cut at every place, on a stuck row: no key, no act (f would repair with no confirm), and the colours are read', async () => {
    for (let i = 0; i <= REPLY.length; i++) {
      const r = await run([REPLY.slice(0, i), REPLY.slice(i)])
      assert.deepEqual(r.got, [], `cut at ${i}: ${JSON.stringify(REPLY.slice(i - 3, i + 3))}`)
      assert.deepEqual(r.calls, [], `cut at ${i}`)
      assert.equal(r.mode, 'list')
      assert.deepEqual([r.told.bg, r.told.light, r.pending], ['#ffffff', true, ''], `cut at ${i}`)
    }
  })

  it('cut in three, with keys typed before and after: only those keys', async () => {
    for (let i = 1; i < REPLY.length; i += 3) {
      const j = Math.min(REPLY.length, i + 7)
      const r = await run([`j${REPLY.slice(0, i)}`, REPLY.slice(i, j), `${REPLY.slice(j)}k`])
      assert.deepEqual(r.got, ['j', 'k'], `cut at ${i} and ${j}`)
    }
  })

  it('the Esc key and the arrows still go through at once when no answer is awaited', async () => {
    assert.deepEqual((await run(['\x1b'], false)).got, ['esc'])
    assert.deepEqual((await run(['\x1b[A', 'j'], false)).got, ['up', 'j'])
    // While awaited, a bare Esc at the end waits for the next read (the pane lets it go after 3 s).
    assert.equal((await run(['\x1b'], true)).pending, '\x1b')
  })
})
