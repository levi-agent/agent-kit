// KIT-23: the Waiting-for-you pane shows the decision on a PR that waits for the owner's GitHub approval, says why an
// approve was refused, marks a PR whose head moved past his approval as his to approve again, and keeps the detail on
// screen while the legend is open. GitHub is a fake runner; nothing here touches a real repo or board.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkBody } from '../skills/pr/scripts/pr-body-check.mjs'
import { postReview } from '../src/lib/pr-review.mjs'
import { check, passes } from '../src/lib/review-check.mjs'
import { MARKS, current, markOf } from '../src/lib/review-marks.mjs'
import { declined, keys, onKey } from '../src/lib/review-pane.mjs'
import { NO_MEMO, render } from '../src/lib/review.mjs'
import { judge, parseCodeowners, prMemo } from '../src/lib/waiting-prs.mjs'

const KIT = fileURLToPath(new URL('../bin/agent-kit.mjs', import.meta.url))
const NOW = Date.parse('2026-11-30T12:00:00Z')
const HEAD = '5e38425b83162b39430de226530ca9843e7a3688'
const OLD = '90fb4370ff6274002ba851d173faf609599ef0e6'
const PR_URL = 'https://github.com/acme/maelstrom/pull/762'
const OWNERS = parseCodeowners('* @robin\n/.claude/settings.json @robin\n/vendor/agent-kit/hooks/ @robin\n')
const repo = { name: 'maelstrom', slug: 'acme/maelstrom' }
const ctx = (over = {}) => ({ owner: 'robin', agents: ['lucy-bot'], codeowners: OWNERS, deps: [], repoNeeds: false, task: null, ...over })

const MEMO = `## Ask
Approve: approved posts go out on their own, one channel at a time.

## What it earns
Posts leave the queue without you running a command.

## Decide
1. Let the board post approved rows? **Recommended:** yes. Or: you post each by hand. One-way door: the brand.

## Cost and risk
1 agent day, $0 a month. Risk: a wrong video on a channel. Undo: delete the post, revert the PR.

## If you say nothing
It waits: nothing posts.
`
const BODY = `${MEMO}
---

## Benefit
Approved rows post themselves.

## Review focus
- \`scripts/channels.mjs:40\`: the row check
`

const pr = (over = {}) => ({
  number: 762,
  title: 'feat(social): YouTube per channel',
  url: PR_URL,
  isDraft: true,
  reviewDecision: 'APPROVED',
  createdAt: new Date(NOW - 5 * 3600 * 1000).toISOString(),
  author: { login: 'lucy-bot' },
  reviews: [],
  statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  body: '',
  headRefOid: HEAD,
  baseRefName: 'main',
  files: [{ path: '.claude/settings.json' }],
  ...over,
})
const approvedAt = (oid) => [{ author: { login: 'robin' }, state: 'APPROVED', commit: { oid }, submittedAt: '2026-11-30T10:24:32Z' }]
const text = (lines) => lines.map((l) => l.t).join('\n')
const flat = (lines) => text(lines).replace(/\s+/g, ' ')

describe('1. the decision on a PR that waits for his GitHub approval', () => {
  it('reads the memo at the top of the body: its summary above the hard stop, the title and metadata left out', () => {
    const m = prMemo(`# Result: posts post themselves\n\nProduct: wavedance\n\n${BODY}`)
    assert.match(m, /^## Ask\nApprove: approved posts/)
    assert.match(m, /## If you say nothing\nIt waits: nothing posts\.$/)
    assert.doesNotMatch(m, /Benefit|Product:|# Result/)
  })

  it('a `---` in a plain body is no memo', () => {
    assert.equal(prMemo('Ready for review: it works.\n\n---\n\nDetails'), '')
    assert.equal(prMemo(''), '')
  })

  it('the row carries the memo: the body first, else the task’s closing note', () => {
    assert.match(judge(pr({ body: BODY }), repo, ctx()).summary, /^## Ask/)
    assert.match(judge(pr({ body: 'Ready for review.' }), repo, ctx({ report: BODY })).summary, /^## Ask/)
    assert.equal(judge(pr({ body: 'Ready for review.' }), repo, ctx()).summary, '')
  })

  it('the detail shows the memo first: above the keys, the link, why and CI', () => {
    for (const cols of [50, 100]) {
      const lines = render({ items: [judge(pr({ body: BODY }), repo, ctx())], sel: 0, now: NOW }, cols, 60)
      const t = text(lines)
      const at = (re) => t.search(re)
      assert.ok(at(/Your decision/) > 0, `${cols}: the decision is shown`)
      assert.ok(at(/Approve: approved posts/) > at(/Your decision/))
      for (const later of [/Approve it on GitHub: a approves/, / Pull request\n/, /Why it needs you/, /CI green/]) assert.ok(at(/Your decision/) < at(later), `${cols}: the decision before ${later}`)
      assert.ok(lines.every((l) => l.t.length <= cols))
    }
  })

  it('no memo: the gate reviewer’s sentences, or plainly "No memo: ask the CEO", never "Open the PR"', () => {
    const withSentences = flat(render({ items: [judge(pr({ body: 'for robin: Adds a rule. A post could go out. Revert it.' }), repo, ctx())], sel: 0, now: NOW }, 100, 60))
    assert.match(withSentences, /Your decision \(the gate reviewer\) Adds a rule\. A post could go out\. Revert it\./)
    const none = render({ items: [judge(pr({ body: 'Ready for review.' }), repo, ctx())], sel: 0, now: NOW }, 100, 60)
    assert.match(flat(none), /Your decision No memo: ask the CEO\./)
    assert.ok(none.some((l) => /No memo: ask the CEO/.test(l.t) && l.s === 'warn'))
    assert.doesNotMatch(flat(none), /Open the PR/)
    assert.ok(text(none).indexOf('No memo') < text(none).indexOf(' Pull request'))
    assert.match(NO_MEMO, /^No memo: ask the CEO\./)
  })

  it('a memo and the gate reviewer’s sentences: the memo first, the sentences after', () => {
    const t = text(render({ items: [judge(pr({ body: `${BODY}\nfor robin: Adds a rule. A post could go out. Revert it.\n` }), repo, ctx())], sel: 0, now: NOW }, 120, 80))
    assert.ok(t.indexOf('Your decision') < t.indexOf(' The gate reviewer'))
  })

  it('review check --kind pr: the memo an owner-gated PR opens with', () => {
    assert.ok(passes(check('pr', BODY)), JSON.stringify(check('pr', BODY)))
    const noUndo = check('pr', BODY.replace('Undo: delete the post, revert the PR.', ''))
    assert.ok(noUndo.some((f) => f.level === 'error' && /how to undo/.test(f.what)))
    assert.ok(check('pr', 'Ready for review: it works.').some((f) => /no "## Ask"/.test(f.what)))
    const dir = mkdtempSync(join(tmpdir(), 'memo-'))
    try {
      writeFileSync(join(dir, 'note.md'), BODY)
      const r = spawnSync(process.execPath, [KIT, 'review', 'check', join(dir, 'note.md'), '--kind', 'pr'], { encoding: 'utf8' })
      assert.equal(r.status, 0, r.stdout + r.stderr)
      assert.match(r.stdout, /ok: the memo has what the owner needs to decide/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the pr skill’s body check: --owner-gated asks for the memo on top; its words do not count against the PR’s budget', () => {
    assert.deepEqual(checkBody(BODY, { ownerGated: true }), [])
    assert.deepEqual(checkBody(BODY), [], 'a body that opens with ## Ask is read the same way')
    const plain = BODY.slice(BODY.indexOf('## Benefit'))
    assert.deepEqual(checkBody(plain), [])
    assert.match(checkBody(plain, { ownerGated: true }).join('\n'), /no decision memo on top/)
    assert.match(checkBody(BODY.replace('\n---\n', '\n'), { ownerGated: true }).join('\n'), /no hard stop/)
    assert.match(checkBody(BODY.replace('## Decide', '## Choose'), { ownerGated: true }).join('\n'), /no "## Decide"/)
  })
})

describe('2. a refused approve always says why', () => {
  const PANE = { HERDR_PLUGIN_ROOT: '/plugins/herdr-review', PATH: '/usr/bin' }
  const TTY = { stdinTTY: true, stdoutTTY: true }
  const PR = { kind: 'pr', id: `pr:acme/maelstrom#762`, key: 'maelstrom#762', repo: 'maelstrom', slug: 'acme/maelstrom', number: 762, title: 't', url: PR_URL, head: HEAD, links: [] }
  const gh = ({ head = HEAD, headFails = '', post = { status: 0, stdout: '{}' } } = {}) => {
    const calls = []
    const run = (args, env) => {
      calls.push(args)
      if (args[0] === 'auth') return { status: 0, stdout: 'robin-token\n' }
      if (args[1] === 'user') return { status: 0, stdout: 'robin\n' }
      if (/^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(args[1])) return headFails ? { status: 1, stdout: '', stderr: headFails } : { status: 0, stdout: `${head}\n` }
      return post
    }
    return { calls, run, posted: () => calls.some((a) => a.includes('-X')) }
  }
  const approve = (g, it = PR, owner = 'robin') => postReview(it, 'approve', '', { run: g.run, env: PANE, tty: TTY, owner })

  it('the head moved since you looked: nothing posted, both commits named', () => {
    const g = gh({ head: 'c'.repeat(40) })
    const r = approve(g)
    assert.equal(r.ok, false)
    assert.equal(r.error, 'the head moved since you looked: you saw 5e38425, GitHub has ccccccc now. r reads it again, then a')
    assert.equal(g.posted(), false)
  })

  it('GitHub’s error text when it cannot read the head, and when it refuses with no message', () => {
    const g = gh({ headFails: 'HTTP 404: Not Found' })
    assert.equal(approve(g).error, 'GitHub did not answer: HTTP 404: Not Found')
    assert.equal(g.posted(), false)
    assert.equal(approve(gh({ post: { status: 1, stdout: '', stderr: '' } })).error, 'GitHub refused: no message (gh exited 1)')
    assert.equal(approve(gh({ post: { status: 1, stdout: '', stderr: 'HTTP 422: Review cannot be requested\nmore' } })).error, 'GitHub refused: HTTP 422: Review cannot be requested')
  })

  it('no owner set: said, nothing asked of GitHub', () => {
    const g = gh()
    assert.match(approve(g, PR, '').error, /no owner set on this machine/)
    assert.deepEqual(g.calls, [])
  })

  it('a confirm answered with anything but y names the key, never a bare "Not approved."', () => {
    const act = { prReview: () => assert.fail('nothing posts'), approve: () => assert.fail('nothing approves'), open() {}, copy() {}, refresh() {}, quit() {} }
    for (const [key, says] of [['n', /you answered n\./], ['\r', /you pressed Enter; only y approves/], ['\x1b', /you pressed Esc; only y approves/], ['a', /you pressed a; only y approves \(a asks again\)/]]) {
      for (const row of [PR, { id: 'mb/1', key: 'MB-1', kind: 'spec', title: 's', links: [] }]) {
        const s = { items: [row], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
        onKey(s, 'a', act)
        assert.equal(s.mode, 'confirm')
        for (const k of keys(key)) onKey(s, k, act)
        assert.match(s.status, new RegExp(`^${row.key}: not approved: `))
        assert.match(s.status, says)
        assert.notEqual(s.status, 'Not approved.')
      }
    }
    assert.equal(declined('ctrl-c'), 'you pressed Ctrl-C; only y approves (a asks again).')
  })

  it('a refusal from GitHub reaches the footer with its reason', () => {
    const s = { items: [PR], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    onKey(s, 'a', { prReview: () => ({ ok: false, error: 'that token is lucy\'s, not robin\'s: nothing posted' }) })
    onKey(s, 'y', { prReview: () => ({ ok: false, error: 'that token is lucy\'s, not robin\'s: nothing posted' }) })
    assert.equal(s.status, "maelstrom#762: not approved: that token is lucy's, not robin's: nothing posted")
    assert.equal(s.statusStyle, 'warn')
  })

  it('a refusal also stays on the row’s detail, in warning colour, and the row stays his to decide', () => {
    const it0 = judge(pr({ reviews: [], reviewDecision: 'REVIEW_REQUIRED' }), repo, ctx())
    const st = { ok: false, short: '', line: 'Not approved: the head moved since you looked', head: HEAD, at: NOW }
    const lines = render({ items: [it0], sel: 0, now: NOW, statusOf: () => st }, 100, 60)
    assert.ok(lines.some((l) => l.t.includes('Not approved: the head moved') && l.s === 'warn'))
    assert.equal(markOf(it0, st).state, 'decide')
  })
})

describe('3. a PR whose head moved past his approval: ! approve again', () => {
  // maelstrom#762: his approval is at 90fb437, the agent pushed a commit of its own since; the merge gate refuses it.
  const moved = () => judge(pr({ reviews: approvedAt(OLD) }), repo, ctx())

  it('the row says approve again, with both commits, unless the carry rule keeps his approval', () => {
    const it0 = moved()
    assert.equal(it0.headMoved, true)
    assert.equal(it0.approvedAt, OLD)
    assert.equal(it0.why[0], 'approve again: you approved 90fb437, the head is 5e38425 now')
    assert.equal(judge(pr({ reviews: approvedAt(OLD) }), repo, ctx({ carried: true })), null, 'KIT-21: only base merges since, his approval holds')
    assert.equal(judge(pr({ reviews: approvedAt(HEAD) }), repo, ctx()), null, 'approved at the head')
    assert.equal(judge(pr({ reviewDecision: 'REVIEW_REQUIRED' }), repo, ctx()).headMoved, false, 'never approved: a plain decision')
  })

  it('its mark is ! and its tag "again", its words name both commits, never ◇ approved by you', () => {
    const it0 = moved()
    assert.deepEqual(markOf(it0, null), { state: 'again', mark: '!', ink: 'red' })
    const t = text(render({ items: [it0], sel: 0, now: NOW }, 100, 60))
    assert.match(t, /▸ ! again /, 'the row: its own mark and tag, not "? GitHub" as a PR he never approved')
    assert.match(t.replace(/\s+/g, ' '), / ! approve again: you approved 90fb437, the head is 5e38425 now, and more than a base merge came since: the merge gate does not count it\./)
    assert.doesNotMatch(t, /◇|approved by you/)
  })

  it('the pane’s own "approved" status from before the push does not make it ◇', () => {
    const it0 = moved()
    const old = { ok: true, short: 'apprvd', line: 'Approved maelstrom#762 on GitHub as robin.', at: NOW }
    assert.equal(markOf(it0, old).state, 'again', 'a status saved without a head (before this change)')
    assert.equal(markOf(it0, { ...old, head: OLD }).state, 'again', 'a status at the old head')
    assert.equal(current(it0, { ...old, head: OLD }), null)
    const t = text(render({ items: [it0], sel: 0, now: NOW, statusOf: () => old }, 100, 60))
    assert.doesNotMatch(t, /apprvd|◇/, 'nor its tag or its line')
  })

  it('approved here at the head shown: ◇ until GitHub reads the PR again', () => {
    const it0 = moved()
    const now = { ok: true, short: 'apprvd', line: 'Approved', head: HEAD, at: NOW }
    assert.equal(markOf(it0, now).state, 'approved')
    const plain = judge(pr({ reviewDecision: 'REVIEW_REQUIRED' }), repo, ctx())
    assert.equal(markOf(plain, { ...now, head: OLD }).state, 'decide', 'a status from an older head is an earlier round')
    assert.equal(markOf(plain, { short: 'apprvd', at: NOW }).state, 'approved', 'a status without a head still counts while the head has not moved past his approval')
  })

  it('a refused re-approve leaves it "approve again"', () => {
    const st = { ok: false, short: '', line: 'Not approved: no gh login for robin', head: HEAD, at: NOW }
    assert.equal(markOf(moved(), st).state, 'again')
  })

  it('the legend lists it', () => {
    assert.equal(MARKS.again.mark, '!')
    const lines = render({ items: [moved()], sel: 0, now: NOW, mode: 'help' }, 120, 80)
    assert.ok(lines.some((l) => l.t.startsWith(` ! ${MARKS.again.says}`)))
  })
})

describe('4. the legend keeps the detail on screen', () => {
  it('? keeps the decision on screen, also on a 24-row pane: the legend in the footer, the detail first', () => {
    const items = [judge(pr({ reviews: approvedAt(OLD), body: 'Ready.' }), repo, ctx()), judge(pr({ number: 765, url: `${PR_URL}5`, body: BODY }), repo, ctx())]
    items[1].id = 'pr:acme/maelstrom#765'
    for (const [cols, rows] of [[80, 24], [80, 30], [120, 60]]) {
      for (const [sel, says] of [[0, /No memo: ask the CEO/], [1, /Approve: approved posts/]]) {
        const lines = render({ items, sel, now: NOW, mode: 'help' }, cols, rows)
        const t = text(lines)
        assert.ok(t.includes('Your decision'), `${cols}x${rows} row ${sel}: the decision heading`)
        assert.match(t, says, `${cols}x${rows} row ${sel}: the decision's text`)
        for (const m of Object.values(MARKS)) assert.ok(lines.some((l) => l.marks?.some((x) => l.t[x.at] === m.mark && x.ink === m.ink)), `${cols}x${rows}: ${m.mark} in the footer legend`)
        assert.match(t, /\? or Esc closes/)
        assert.ok(lines.every((l) => l.t.length <= cols))
      }
    }
    const t = text(render({ items, sel: 1, now: NOW, mode: 'help' }, 120, 300))
    assert.ok(t.indexOf('Your decision') < t.indexOf('Row marks') && t.indexOf('Row marks') < t.indexOf(' Keys'), 'in full: the detail, what each mark says, the keys')
  })

  it('with ? open, J/K and PgDn/PgUp scroll and keep it open; ? or Esc closes', () => {
    const s = { items: [judge(pr({ body: BODY }), repo, ctx())], sel: 0, scroll: 0, mode: 'help', input: '', status: '' }
    for (const k of ['J', 'J', 'K']) onKey(s, k, {})
    assert.deepEqual([s.mode, s.scroll], ['help', 3])
    onKey(s, 'pgdn', {}, 10)
    onKey(s, 'pgup', {}, 10)
    assert.deepEqual([s.mode, s.scroll], ['help', 3])
    onKey(s, 'esc', {})
    assert.equal(s.mode, 'list')
    s.mode = 'help'
    onKey(s, '?', {})
    assert.equal(s.mode, 'list')
  })

  it('paint gives each mark of the footer legend its own ink', async () => {
    const { paint } = await import('../src/lib/review-pane.mjs')
    const { legendLines } = await import('../src/lib/review.mjs')
    const out = legendLines(80).map((l) => paint(l, { red: '<R>', check: '<C>' })).join('')
    assert.match(out, /<R>\?/)
    assert.match(out, /<C>◇/)
  })

  it('a spec’s detail stays too', () => {
    const spec = { id: 'mb/1', key: 'MB-1', kind: 'spec', repo: 'maelstrom', title: 'A singing bowl', line: 'A singing bowl', at: NOW, links: [{ url: 'https://example.com/a', type: 'artifact' }], summary: '## Ask\nApprove the bowl.', brief: '' }
    const t = text(render({ items: [spec], sel: 0, now: NOW, mode: 'help' }, 100, 50))
    assert.ok(t.includes('Row marks') && t.includes('Approve the bowl.'))
  })
})

describe('5. every row shows its id; a result and its PR are one row', async () => {
  const { boardClient, merge, refOf, resultConfirmLine, taskRef } = await import('../src/lib/review.mjs')
  const keyOf = (r) => ({ 'agent-kit': 'KIT', maelstrom: 'MB' })[r] ?? ''
  const kitPr = { ...judge(pr({ number: 47, url: 'https://github.com/acme/agent-kit/pull/47', reviewDecision: 'REVIEW_REQUIRED', body: BODY }), { name: 'agent-kit', slug: 'acme/agent-kit' }, ctx({ task: { id: 'agent-kit/23', state: 'blocked', stage: 'approval' } })) }
  const result = { id: 'agent-kit/23', key: 'agent-kit/23', repo: 'agent-kit', product: 'agent-kit', kind: 'result', title: 'fix(review): show the decision', line: 'the pane shows the decision', at: NOW - 60000, links: [{ url: kitPr.url, type: 'pr' }], brief: '', summary: '## Ask\nShip it.', ready: true, prUrl: kitPr.url }
  const lone = { ...judge(pr({ number: 765, url: 'https://github.com/acme/maelstrom/pull/765', reviewDecision: 'REVIEW_REQUIRED' }), repo, ctx({ task: { id: 'maelstrom/655', state: 'blocked', stage: 'approval' } })) }
  const foreign = { ...judge(pr({ number: 1646, url: 'https://github.com/acme/leverage/pull/1646', reviewDecision: 'REVIEW_REQUIRED' }), { name: 'leverage', slug: 'acme/leverage' }, ctx()) }

  it('the id: the board task as KEY-n and the PR number', () => {
    assert.equal(taskRef('agent-kit/23', keyOf), 'KIT-23')
    assert.equal(taskRef('KIT-23', keyOf), 'KIT-23')
    assert.equal(taskRef('tmp/4', keyOf), 'tmp/4', 'no key: the board id as it is')
    assert.equal(refOf(result, keyOf), 'KIT-23 #47')
    assert.equal(refOf(lone, keyOf), 'MB-655 #765')
    assert.equal(refOf(foreign, keyOf), '#1646')
    assert.equal(refOf({ id: 'mb/1', key: 'MB-1', kind: 'spec' }, keyOf), 'MB-1')
  })

  it('KIT-23 and agent-kit#47 are one row, by the PR URL or by its task; a PR without a waiting result keeps its row', () => {
    const all = merge([result], [kitPr, lone, foreign], { keyOf })
    assert.deepEqual(all.map((i) => i.ref), ['KIT-23 #47', 'MB-655 #765', '#1646'].sort((a, b) => all.findIndex((i) => i.ref === a) - all.findIndex((i) => i.ref === b)))
    assert.equal(all.length, 3)
    const row = all.find((i) => i.kind === 'result')
    assert.equal(row.pr.key, 'agent-kit#47')
    const byTask = merge([{ ...result, prUrl: '' }], [kitPr], { keyOf })
    assert.equal(byTask.length, 1, 'matched by its board task')
    assert.equal(byTask[0].prUrl, kitPr.url)
  })

  it('the id column is one width for every row, before the kind', () => {
    const all = merge([result], [lone, foreign], { keyOf })
    const rows = render({ items: all, sel: 0, now: NOW }, 100, 40).filter((l) => l.mark?.at === 2)
    assert.equal(rows.length, 3)
    for (const r of rows) assert.match(r.t, /^[▸ ] \S (KIT-23 #47 |MB-655 #765|#1646 {6}) (result|GitHub) /)
    const kinds = rows.map((r) => r.t.search(/result|GitHub/))
    assert.equal(new Set(kinds).size, 1, 'the kind starts in one column')
  })

  it('the folded row says both, and a approves the PR on GitHub as him, then the board’s approve', () => {
    const [row] = merge([result], [kitPr], { keyOf })
    const t = flat(render({ items: [row], sel: 0, now: NOW }, 100, 60))
    assert.match(t, /Its PR agent-kit#47 also needs your approval on GitHub \(review required; gate path: \.claude\/settings\.json; CI green\)\. a approves both: the PR on GitHub as you, at 5e38425, then the board merges it\./)
    assert.match(resultConfirmLine(row, 'robin'), /^Approve KIT-23 #47: its PR acme\/agent-kit#47 at 5e38425 on GitHub as robin, then the board merges it\? y \/ n$/)
    const s = { items: [row], sel: 0, scroll: 0, mode: 'list', input: '', status: '', owner: 'robin' }
    const log = []
    const act = { prReview: (i, k) => (log.push(['github', i.key, k]), { ok: true, line: 'Approved agent-kit#47 on GitHub as robin.' }), approve: (i, o) => log.push(['board', i.id, o.githubAt]) }
    onKey(s, 'a', act)
    assert.match(text(render({ ...s, now: NOW }, 120, 40)), /Approve KIT-23 #47: its PR/)
    onKey(s, 'y', act)
    assert.deepEqual(log, [['github', 'agent-kit#47', 'approve'], ['board', 'agent-kit/23', HEAD]])
    assert.match(s.status, /^Approved agent-kit#47 on GitHub as robin\. KIT-23 #47: approving, the board merges it/)
  })

  it('GitHub refuses: no board approve, and the reason', () => {
    const [row] = merge([result], [kitPr], { keyOf })
    const s = { items: [row], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    const log = []
    const act = { prReview: () => ({ ok: false, error: 'no gh login for robin on this machine' }), approve: () => log.push('board') }
    onKey(s, 'a', act)
    onKey(s, 'y', act)
    assert.deepEqual(log, [])
    assert.equal(s.status, 'KIT-23 #47: not approved: no gh login for robin on this machine')
  })

  it('c comments on its PR; b sends the result back to its agent', () => {
    const [row] = merge([result], [kitPr], { keyOf })
    const s = { items: [row], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    const log = []
    const act = { prReview: (i, k, t) => (log.push([i.key, k, t]), { ok: true, line: 'ok' }), back: (i, t) => (log.push(['back', i.id, t]), { ok: true }) }
    for (const k of ['c', ...'Nice', '\r', 'b', ...'Redo', '\r']) for (const key of keys(k)) onKey(s, key, act)
    assert.deepEqual(log, [['agent-kit#47', 'comment', 'Nice'], ['back', 'agent-kit/23', 'Redo']])
  })

  it('the board’s key for a repo is asked once (show --repo)', () => {
    const calls = []
    const b = boardClient('hp', (bin, a) => (calls.push(a), { status: 0, stdout: '* repo.key               KIT                       your entry for agent-kit\n' }))
    assert.equal(b.repoKey('agent-kit'), 'KIT')
    assert.equal(b.repoKey('agent-kit'), 'KIT')
    assert.deepEqual(calls, [['show', '--repo', 'agent-kit']])
    const none = boardClient('hp', () => ({ status: 1, stdout: '', stderr: 'no' }))
    assert.equal(none.repoKey('x'), '')
  })
})
