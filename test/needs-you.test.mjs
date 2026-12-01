// KIT-25: every "Needs you" reaches the Waiting-for-you list, not only the PRs the merge gate holds. Christoph could
// not find maelstrom PR 777 although its task MB-669 said "Needs you: approve this PR on GitHub": the PR needed him
// for the channels post rule, which no CODEOWNERS path or new dependency shows. The fixture is MB-669's closing note
// as the board kept it, word for word but for its public R2 bucket's host (this repo is public).
// Also: `agent-kit review list` shows the pane's repos, as the pane does.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { footer, keyAction, NEEDS_HOW as APP_NEEDS_HOW, notes, row } from '../herdr-app/review-list/rows.js'
import { onKey } from '../src/lib/review-pane.mjs'
import { approve, collect, merge, needsYou, NEEDS_HOW, render, toNotify } from '../src/lib/review.mjs'
import { collectPrs, judge, parseCodeowners } from '../src/lib/waiting-prs.mjs'

const KIT = fileURLToPath(new URL('../bin/agent-kit.mjs', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-board.mjs.txt', import.meta.url))
const NOTE = readFileSync(new URL('./fixtures/mb-669-closing-note.md', import.meta.url), 'utf8')
const NOW = Date.parse('2026-12-01T12:00:00Z')
const HEAD = '4bba574e0fb0425353dec184b2a45d9ce1f8874a'
const PR777 = 'https://github.com/acme/maelstrom/pull/777'
const MB = { name: 'maelstrom', slug: 'acme/maelstrom' }
const keyOf = (r) => ({ 'agent-kit': 'KIT', maelstrom: 'MB' })[r] ?? ''
const flat = (lines) => lines.map((l) => l.t).join('\n').replace(/\s+/g, ' ')

/** MB-669 on the board as it was on 2026-12-01: ready to approve (the CEO's kind), its PR open. */
const MB669 = {
  id: 'maelstrom/669',
  state: 'blocked',
  kind: 'permission',
  title: 'chore(channels): daily wavedance content',
  msg: 'Approve to merge? Review: Pass · 1 minor. Needs you: approve PR 777 on GitHub to let all 13 YouTube rows post: Sound on Shorts 01 to 10, plus the long videos Rain (5 Dec), Fire (12 Dec) and Hum (2 Jan).',
  stage: 'approval',
  pr: PR777,
}
/** PR 777's body opens with the keyword too. */
const BODY777 = `Needs you: approving this PR on GitHub lets all 13 YouTube rows in \`apps/wavedance/distribution/youtube/batch-01.md\` post: Sound on Shorts 01 to 10, plus the long videos 01 Rain (3 h, Sat 5 Dec), 02 Fire (1 h, Sat 12 Dec) and 03 Hum (1 h, Sat 2 Jan). No limited-reach alarm: too few posts to judge.

- **YouTube:** nothing posted today, because \`pnpm channels post\` only uploads rows you approved on GitHub.

Task: MB-669 (maelstrom/669)
`

function memBoard({ list = [], details = {} } = {}) {
  const calls = []
  return {
    calls,
    list: () => list,
    details: (id) => (calls.push(['details', id]), structuredClone(details[id])),
    tell: (id, text) => (calls.push(['tell', id, text]), { ok: true }),
    approve: (id) => (calls.push(['approve', id]), { ok: true }),
  }
}
const io = (files = {}) => ({ readFile: (p) => files[p] ?? null, mtime: (p) => (p in files ? NOW - 60000 : null) })
const detailsOf = (row, extra = {}) => ({ task: { id: `${{ maelstrom: 'MB', leverage: 'LEV' }[row.id.split('/')[0]] ?? 'KIT'}-${row.id.split('/')[1]}`, title: row.title, stage: row.stage }, pr: row.pr, report: { link: `https://board.example.com/${row.id}/report.html` }, ...extra })
const collectOf = (rows, files = {}, names = []) => collect({ board: memBoard({ list: rows, details: Object.fromEntries(rows.map((r) => [r.id, detailsOf(r)])) }), data: '/d', ...io(files), names, now: NOW })

const gh = (over = {}) => ({
  number: 777,
  title: 'chore(channels): daily wavedance content',
  url: PR777,
  isDraft: true,
  reviewDecision: '',
  createdAt: new Date(NOW - 3600000).toISOString(),
  author: { login: 'lucy-bot' },
  reviews: [],
  statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  body: '',
  headRefOid: HEAD,
  baseRefName: 'main',
  files: [{ path: 'apps/wavedance/distribution/youtube/batch-01.md' }],
  ...over,
})
const OWNERS = parseCodeowners('* @robin\n/supabase/ @robin\n')
const ctx = (over = {}) => ({ owner: 'robin', agents: ['lucy-bot'], codeowners: OWNERS, deps: [], repoNeeds: false, task: null, ...over })

describe('needsYou: the KIT-20 memo keyword', () => {
  it("finds MB-669's exact note: the paragraph after the digest that opens with Needs you", () => {
    const n = needsYou(NOTE)
    assert.equal(n.line, 'approve this PR on GitHub so the YouTube rows can post.')
    assert.match(n.text, /^approve this PR on GitHub so the YouTube rows can post\. pnpm channels post turned down today's Short because no row was approved on main\./)
  })

  it('in a one-line report the board put words in front of, and when it says no more than "Needs you"', () => {
    assert.equal(needsYou(MB669.msg).line, 'approve PR 777 on GitHub to let all 13 YouTube rows post: Sound on Shorts 01 to 10, plus the long videos Rain (5 Dec), Fire (12 Dec) and Hum (2 Jan).')
    assert.deepEqual(needsYou('Needs you'), { line: '', text: '' })
    assert.equal(needsYou('**Needs you:** pick a price.').line, 'pick a price.')
  })

  it('a heading with his name or "the owner", its words the list below it', () => {
    const body = '## Needs Christoph\n\n- Approve the pack, including the short.\n- No offer is open.\n\n## Details\n- x'
    assert.equal(needsYou(body), null, 'a name counts only when it is his')
    assert.deepEqual(needsYou(body, ['Christoph']), { line: 'Approve the pack, including the short.', text: 'Approve the pack, including the short. No offer is open.' })
    assert.equal(needsYou('## Needs the owner\nHis OK on the domain.').line, 'His OK on the domain.')
  })

  it('a reason in brackets, a numbered list below, list items of their own (MB-663, maelstrom PR 780)', () => {
    const mb663 = 'Digest.\n\nNeeds you (both one-way doors, details in the memo `content-plan.md`):\n1. YouTube series from Sat 5 Dec: watch the private uploads first, then say yes.\n2. TikTok: set the bio link.\n\nReport: x'
    assert.deepEqual(needsYou(mb663), { line: 'YouTube series from Sat 5 Dec: watch the private uploads first, then say yes.', text: 'YouTube series from Sat 5 Dec: watch the private uploads first, then say yes. TikTok: set the bio link.' })
    const pr780 = '- **Needs you (decision 1):** TikTok lists it as not acceptable. I recommend it.\n- **Needs you (decision 2):** a new terms page.\n- **Your part:** the sheet.'
    assert.deepEqual(needsYou(pr780), { line: 'TikTok lists it as not acceptable.', text: 'TikTok lists it as not acceptable. I recommend it.' })
  })

  it('the review’s awkward cases: a reason that starts with "nothing", a question, an example, a list by name', () => {
    assert.equal(needsYou('Needs you: nothing urgent, but approve the PR when you can.').line, 'nothing urgent, but approve the PR when you can.')
    for (const t of ['Needs you? No.', 'e.g. Needs you: example in prose.', 'An example, i.e. Needs you: this.', 'Needs you. Really.']) assert.equal(needsYou(t), null, t)
    assert.deepEqual(needsYou('## Needs Christoph\n- approve the pack\n- say yes', ['Christoph']), { line: 'approve the pack; say yes', text: 'approve the pack; say yes' })
  })

  it('not inside a sentence, a fence, "Needs your …", or a "Needs you: nothing"', () => {
    for (const t of ['Needs you: nothing for you.', 'Needs you: no action needed.', 'The job needs you to log in.', '```\nNeeds you: x\n```', 'Needs your go-ahead: the plan', 'Needs you: nothing.', 'Needs you: none', '']) assert.equal(needsYou(t), null, t)
  })
})

describe('board tasks that need him become rows', () => {
  const files = { '/d/tasks/maelstrom/669/closing-note.md': NOTE }

  it('MB-669: the CEO’s ready-to-approve, listed because its report and note say Needs you', () => {
    const [it0, ...rest] = collectOf([MB669], files)
    assert.equal(rest.length, 0)
    assert.equal(it0.kind, 'needs')
    assert.equal(it0.key, 'MB-669')
    assert.equal(it0.prUrl, PR777)
    assert.equal(it0.asks, false)
    assert.ok(it0.ready)
    assert.match(it0.line, /^approve PR 777 on GitHub to let all 13 YouTube rows post/)
    assert.deepEqual(it0.why, [`needs you: ${it0.line} (its report)`])
    assert.equal(it0.briefFile, '/d/tasks/maelstrom/669/closing-note.md')
    assert.ok(it0.links.some((l) => l.url === PR777), 'its PR is a link')
  })

  it('from the closing note alone (the board’s message without the keyword)', () => {
    const [it0] = collectOf([{ ...MB669, msg: 'Approve to merge? Review: Pass · 1 minor.' }], files)
    assert.deepEqual(it0.why, ['needs you: approve this PR on GitHub so the YouTube rows can post. (its closing note)'])
  })

  it('from the report file, and from a bare "Needs you" report', () => {
    const report = { ...MB669, id: 'maelstrom/671', state: 'error', stage: 'nosummary', msg: 'Conversation compacted', pr: '' }
    const [a] = collectOf([report], { '/d/tasks/maelstrom/671/artifacts/report/report.md': '# Weekly\n\nNeeds you: say yes to the 40 EUR test.\n' })
    assert.equal(a.line, 'say yes to the 40 EUR test.')
    const [b] = collectOf([{ id: 'maelstrom/672', state: 'blocked', title: 'docs(ops): loop', msg: 'Needs you', stage: 'working' }])
    assert.equal(b.kind, 'needs')
    assert.deepEqual(b.why, ['needs you (its report)'])
    assert.equal(b.line, 'docs(ops): loop', 'the title when the report says no more')
  })

  it('a task blocked on a question, a login or his OK: a row with the board’s message', () => {
    const rows = [
      { id: 'maelstrom/454', state: 'blocked', kind: 'question', title: 'You: launch the X ads', msg: 'BF window ends 1 Dec. Recommend: skip it.', stage: 'asks' },
      { id: 'maelstrom/646', state: 'blocked', kind: 'auth', title: 'spec(ops): brain', msg: 'Need an Anthropic API key', stage: 'asks' },
      { id: 'maelstrom/700', state: 'blocked', kind: 'permission', title: 'chore: x', msg: 'Delete the test data?', stage: 'asks' },
    ]
    const items = collectOf(rows)
    const by = (id) => items.find((i) => i.id === id)
    assert.deepEqual(by('maelstrom/454').why, ['asks you: BF window ends 1 Dec. Recommend: skip it.'])
    assert.equal(by('maelstrom/454').line, 'BF window ends 1 Dec. Recommend: skip it.')
    assert.ok(by('maelstrom/454').asks)
    assert.deepEqual(by('maelstrom/646').why, ['needs a login or a key from you: Need an Anthropic API key'])
    assert.deepEqual(by('maelstrom/700').why, ['needs your OK: Delete the test data?'])
  })

  it('not while its agent works, once it is done, or when another row covers it', () => {
    const working = { ...MB669, state: 'working', stage: 'working' }
    assert.deepEqual(collectOf([working], files), [], 'the note is from an earlier turn')
    assert.deepEqual(collectOf([{ ...MB669, stage: 'done', state: 'done' }], files), [])
    assert.deepEqual(collectOf([{ ...MB669, msg: 'stopped at its 4h limit', state: 'blocked', stage: 'stopped' }], { '/d/tasks/maelstrom/669/closing-note.md': 'Digest: all fine.' }), [])
    const spec = collectOf([{ id: 'maelstrom/1', state: 'blocked', title: 'spec', msg: 'Spec ready for review: a bowl. Needs you: approve it.', stage: 'asks' }])
    assert.deepEqual(spec.map((i) => i.kind), ['spec'], 'a spec stays a spec row')
    const pitch = { '/d/tasks/maelstrom/669/closing-note.md': `# Result: the YouTube rows post\n\n${NOTE}` }
    assert.deepEqual(collectOf([MB669], pitch).map((i) => i.kind), ['result'], 'a result of his stays a result row')
  })

  it('a task that needs nothing costs no details call', () => {
    const board = memBoard({ list: [{ id: 'maelstrom/5', state: 'blocked', kind: 'permission', title: 'x', msg: 'Approve to merge? Review: Pass.', stage: 'approval' }], details: { 'maelstrom/5': detailsOf({ id: 'maelstrom/5', title: 'x' }) } })
    assert.deepEqual(collect({ board, data: '/d', ...io(), now: NOW }), [])
    assert.deepEqual(board.calls.filter((c) => c[0] === 'details').length, 1, 'only the ready-to-approve check it always had')
  })
})

describe('PRs whose body or task asks for him', () => {
  it('PR 777: no gate path, no dependency, listed because its body opens with Needs you', () => {
    assert.equal(judge(gh(), MB, ctx()), null, 'without the keyword it does not wait for him (the bug)')
    const p = judge(gh({ body: BODY777 }), MB, ctx())
    assert.deepEqual(p.why, ['needs you: approving this PR on GitHub lets all 13 YouTube rows in apps/wavedance/distribution/youtube/batch-01.md post: Sound on Shorts 01 to 10, plus the long videos 01 Rain (3 h, Sat 5 Dec), 02 Fire (1 h, Sat 12 Dec) and 03 Hum (1 h, Sat 2 Jan).'])
  })

  it('from its task’s closing note when the body does not say it; his name in a heading counts', () => {
    const p = judge(gh(), MB, ctx({ report: NOTE, task: { id: 'maelstrom/669', state: 'blocked', stage: 'approval' } }))
    assert.deepEqual(p.why, ['needs you (its task): approve this PR on GitHub so the YouTube rows can post.'])
    const named = judge(gh({ body: '## Needs Christoph\n\n- Approve the pack.\n' }), MB, ctx({ names: ['christoph'] }))
    assert.deepEqual(named.why, ['needs you: Approve the pack.'])
  })

  it('his approval at the head answers it; an older one does not; changes requested hand it back', () => {
    const at = (oid, state = 'APPROVED') => [{ author: { login: 'robin' }, state, commit: { oid }, submittedAt: '2026-12-01T10:00:00Z' }]
    assert.equal(judge(gh({ body: BODY777, reviews: at(HEAD) }), MB, ctx()), null)
    const old = judge(gh({ body: BODY777, reviews: at('9'.repeat(40)) }), MB, ctx())
    assert.match(old.why[0], /^approve again: you approved 9999999/)
    assert.equal(judge(gh({ body: BODY777, reviews: at(HEAD, 'CHANGES_REQUESTED') }), MB, ctx()), null)
  })

  it('collectPrs: the body’s keyword, his name from AGENT_KIT_REVIEW_OWNER_NAME, and the PRs he answered', async () => {
    const prs = [
      gh({ body: BODY777 }),
      gh({ number: 778, url: 'https://github.com/acme/maelstrom/pull/778', body: '## Needs Christoph\n\n- Approve the pack.\n' }),
      gh({ number: 779, url: 'https://github.com/acme/maelstrom/pull/779', body: 'Needs you: approve it.', reviews: [{ author: { login: 'robin' }, state: 'APPROVED', commit: { oid: HEAD }, submittedAt: '2026-12-01T10:00:00Z' }] }),
    ]
    const run = async (a) => {
      if (a[0] === 'pr') return JSON.stringify(prs)
      throw new Error('404')
    }
    const r = await collectPrs({ gh: run, repos: [{ name: 'maelstrom', root: '/m' }], remote: () => 'https://github.com/acme/maelstrom.git', env: { AGENT_KIT_REVIEW_OWNER: 'robin', AGENT_KIT_REVIEW_OWNER_NAME: 'Christoph' }, agents: ['lucy-bot'] })
    assert.deepEqual(r.items.map((i) => i.number).sort(), [777, 778])
    assert.deepEqual(r.answered, ['https://github.com/acme/maelstrom/pull/779'])
    const viaArg = await collectPrs({ gh: run, repos: [{ name: 'maelstrom', root: '/m' }], remote: () => 'https://github.com/acme/maelstrom.git', env: { AGENT_KIT_REVIEW_OWNER: 'robin' }, agents: ['lucy-bot'], ownerNames: ['Christoph'] })
    assert.deepEqual(viaArg.items.map((i) => i.number).sort(), [777, 778])
  })
})

describe('one list: a task and its PR are one row', () => {
  const files = { '/d/tasks/maelstrom/669/closing-note.md': NOTE }
  const task = () => collectOf([MB669], files)

  it('MB-669 folds into PR 777’s row: MB-669 #777, the PR’s why once, a approves it on GitHub', () => {
    const p = judge(gh({ body: BODY777 }), MB, ctx({ task: { id: 'maelstrom/669' } }))
    const items = merge(task(), [p], { keyOf })
    assert.equal(items.length, 1)
    assert.equal(items[0].kind, 'pr')
    assert.equal(items[0].ref, 'MB-669 #777')
    assert.equal(items[0].why.filter((w) => w.startsWith('needs you')).length, 1, 'one "needs you", the body’s')
    const t = flat(render({ items, sel: 0, now: NOW }, 100, 60))
    assert.match(t, /Why it needs you - needs you: approving this PR on GitHub lets all 13 YouTube rows/)
  })

  it('a PR row with another reason gets the task’s words beside it', () => {
    const p = judge(gh({ reviewDecision: 'REVIEW_REQUIRED' }), MB, ctx())
    const [row0] = merge(task(), [p], { keyOf })
    assert.deepEqual(row0.why, ['review required', `needs you: approve PR 777 on GitHub to let all 13 YouTube rows post: Sound on Shorts 01 to 10, plus the long videos Rain (5 Dec), Fire (12 Dec) and Hum (2 Jan). (its report)`])
    assert.equal(row0.task, 'maelstrom/669')
  })

  it('once he approved PR 777 at its head the task leaves the list; until GitHub answers it shows on its own', () => {
    assert.deepEqual(merge(task(), [], { keyOf, answered: [`${PR777}/`] }), [])
    const alone = merge(task(), [], { keyOf })
    assert.deepEqual(alone.map((i) => [i.kind, i.ref]), [['needs', 'MB-669 #777']])
  })

  it('a Needs you that is not about the PR, and a task blocked on him, stay after he answered the PR', () => {
    const key = collectOf([{ ...MB669, msg: 'Needs you: set the YouTube API key in the vault.' }], {})
    assert.equal(merge(key, [], { keyOf, answered: [PR777] }).length, 1)
    const asks = collectOf([{ ...MB669, stage: 'asks', kind: 'question', msg: 'Which channel first?' }], {})
    assert.equal(merge(asks, [], { keyOf, answered: [PR777] }).length, 1)
  })
})

describe('what the row does', () => {
  const [item] = merge(collectOf([MB669], { '/d/tasks/maelstrom/669/closing-note.md': NOTE }), [], { keyOf })

  it('the pane: kind "needs", why in the detail, a explains instead of approving', async () => {
    const lines = render({ items: [item], sel: 0, now: NOW }, 100, 50)
    assert.match(lines.find((l) => l.mark?.at === 2).t, /MB-669 #777 needs\s+maelstrom/)
    const t = flat(lines)
    assert.match(t, /MB-669 #777 · maelstrom · needs you/)
    assert.match(t, /Why it needs you - needs you: approve PR 777 on GitHub/)
    assert.match(t, /Nothing here approves it\./)
    const keys = lines.slice(-3).map((l) => l.t).join(' ')
    assert.ok(!/a approve/.test(keys), 'no a in its keys')
    assert.ok(!/f repair/.test(keys), 'no f in its keys')
    assert.match(t, /\? needs you: answer it, or do what it asks/, 'its state in its own words, not "approve, or send back"')
    assert.doesNotMatch(t, /approve, or send back/)
    const s = { items: [item], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    const log = []
    onKey(s, 'a', { approve: () => log.push('approve') })
    assert.deepEqual(log, [])
    assert.equal(s.mode, 'list')
    assert.equal(s.status, `MB-669: ${NEEDS_HOW}.`)
    const board = memBoard()
    assert.deepEqual(await approve(item, { board, sleep: async () => {} }), { ok: false, error: NEEDS_HOW })
    assert.deepEqual(board.calls, [], 'never the board’s approve: that would merge the CEO’s task')
  })

  it('its PR is the first link (⏎ copies it); a question with no link is no bug of the list', () => {
    assert.equal(item.links[0].url, PR777)
    assert.ok(item.links.length > 1, 'the note’s links follow')
    const [q] = collectOf([{ id: 'maelstrom/454', state: 'blocked', kind: 'question', title: 'You: ads', msg: 'Skip the ads?', stage: 'asks' }])
    const bare = { ...q, links: [] }
    assert.deepEqual(q.findings, [])
    const t = flat(render({ items: [bare], sel: 0, now: NOW }, 100, 30))
    assert.doesNotMatch(t, /a bug/)
    assert.match(t, /No link: it is answered on the board \(g opens it\)\./)
  })

  it('b answers its agent with his words as they are', () => {
    const s = { items: [item], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    const sent = []
    onKey(s, 'b', {})
    for (const ch of 'Approved on GitHub.') onKey(s, ch, {})
    onKey(s, 'enter', { back: (it, text) => (sent.push([it.id, text]), { ok: true }) })
    assert.deepEqual(sent, [['maelstrom/669', 'Approved on GitHub.']])
  })

  it('the herdr app: kind "needs", its why, no a', () => {
    assert.equal(row(item, NOW).kind, 'needs')
    assert.deepEqual(keyAction('a', item), { do: 'say', text: `MB-669: ${APP_NEEDS_HOW}.` }, 'a says why, as in the pane')
    assert.deepEqual(keyAction('b', item), { do: 'back' })
    assert.ok(notes(item).some((n) => /^Why it needs you: needs you: approve PR 777/.test(n.text)))
    assert.doesNotMatch(footer(item), /\ba approve/)
  })

  it('a herdr notification for a Needs you note; none for a task the board already shows as blocked on him', () => {
    const asks = { ...item, id: 'maelstrom/454', asks: true }
    assert.deepEqual(toNotify([item, asks], {}).map((i) => i.id), ['maelstrom/669'])
  })
})

describe('agent-kit review list: the pane’s repos', () => {
  function setup(t, { prs = null } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'needs-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const data = join(dir, 'data')
    const here = join(dir, 'maelstrom')
    mkdirSync(join(data, 'tasks', 'maelstrom', '669'), { recursive: true })
    mkdirSync(join(here, 'bin'), { recursive: true })
    writeFileSync(join(data, 'tasks', 'maelstrom', '669', 'closing-note.md'), NOTE)
    writeFileSync(join(data, 'repos.json'), JSON.stringify({ maelstrom: here }))
    writeFileSync(join(here, 'agent-kit.config.json'), JSON.stringify({ name: 'maelstrom', linear: { owner: 'Christoph' }, review: { repos: ['maelstrom', 'agent-kit'] } }))
    const leverage = { id: 'leverage/9', state: 'blocked', kind: 'question', title: 'You: pick a name', msg: 'Pick a name for the app', stage: 'asks' }
    const list = [MB669, leverage]
    writeFileSync(join(dir, 'board.json'), JSON.stringify({ list, details: Object.fromEntries(list.map((r) => [r.id, detailsOf(r)])) }))
    copyFileSync(FAKE, join(dir, 'board.mjs'))
    chmodSync(join(dir, 'board.mjs'), 0o755)
    // GitHub only when asked: a fake gh, and maelstrom's remote. Else the PRs are none, and the list is the board's.
    mkdirSync(join(dir, 'bin'))
    if (prs) {
      spawnSync('git', ['init', '-q'], { cwd: here })
      spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/maelstrom.git'], { cwd: here })
      writeFileSync(join(dir, 'prs.json'), JSON.stringify(prs))
      writeFileSync(join(dir, 'bin', 'gh'), `#!/bin/sh\nif [ "$1" = pr ]; then cat "${dir}/prs.json"; exit 0; fi\nexit 1\n`)
      chmodSync(join(dir, 'bin', 'gh'), 0o755)
    }
    return (a, { cwd = here } = {}) =>
      spawnSync(process.execPath, [KIT, 'review', ...a], {
        cwd,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HERDR_PROJECTS_BIN: join(dir, 'board.mjs'), HERDR_PROJECTS_DATA_DIR: data, XDG_STATE_HOME: join(dir, 'state'), XDG_CONFIG_HOME: join(dir, 'config'), AGENT_KIT_REVIEW_OWNER: 'robin', AGENT_KIT_REVIEW_OWNER_NAME: '', AGENT_KIT_REVIEW_PANE_REPOS: '', FAKE_BOARD_DIR: dir },
      })
  }

  it('only review.repos, as the pane; --all every repo; the row says why', (t) => {
    const run = setup(t)
    const r = run(['list'])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /MB-669 #777\s+needs\s+maelstrom\s+.*approve PR 777 on GitHub/)
    assert.match(r.stdout, /why: needs you: approve PR 777 on GitHub/)
    assert.ok(!r.stdout.includes('Pick a name'), 'leverage is not one of this pane’s repos')
    assert.match(r.stdout, /1 more in other repos than maelstrom, agent-kit: agent-kit review list --all/)
    const all = run(['list', '--all'])
    assert.match(all.stdout, /LEV-9\s+needs\s+leverage\s+.*Pick a name for the app/)
    assert.match(all.stdout, /why: asks you: Pick a name for the app/)
    const json = JSON.parse(run(['list', '--json']).stdout)
    assert.deepEqual([json.items.map((i) => i.id), json.repos, json.hidden], [['maelstrom/669'], ['maelstrom', 'agent-kit'], 1])
  })

  it('a PR that asks by his name shows wherever the list runs: from the repo, from elsewhere, with no config above', (t) => {
    const run = setup(t, { prs: [gh({ number: 778, url: 'https://github.com/acme/maelstrom/pull/778', body: '## Needs Christoph\n\n- Approve the pack.\n' })] })
    const elsewhere = mkdtempSync(join(tmpdir(), 'home-'))
    t.after(() => rmSync(elsewhere, { recursive: true, force: true }))
    for (const cwd of [undefined, elsewhere]) {
      const json = JSON.parse(run(['list', '--json', '--all'], cwd ? { cwd } : {}).stdout)
      const p = json.items.find((i) => i.number === 778)
      assert.ok(p, `#778 from ${cwd ?? 'the repo'}`)
      assert.deepEqual(p.why, ['needs you: Approve the pack.'])
    }
  })
})
