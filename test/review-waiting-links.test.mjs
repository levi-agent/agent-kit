// Every item that waits for the owner is in one list, each with a link to open (KIT-17). MB-613 stopped with
// "Spec ready for review: openspec/changes/…/brief.md (PR #729)": a repo path, no artifact. Its row must open
// the brief on GitHub at the PR's head, then the report page and the PR. The board opens every PR as a draft,
// so a PR that waits for the owner's GitHub approval says "approve on GitHub", never "mark it ready".
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { boardRowLinks, briefPath, byRepo, collect, forRepos, ghLink, ghSlug, linksFor, merge, paneRepos, render } from '../src/lib/review.mjs'
import { onKey } from '../src/lib/review-pane.mjs'
import { judge } from '../src/lib/waiting-prs.mjs'

const NOW = 1_800_000_000_000
const MIN = 60 * 1000
const PR = 'https://github.com/acme/maelstrom/pull/729'
const BRANCH = 'work/feat-channels-account-system-f-613'
const HEAD = '2dc9d3f47269ec538fa18f09ff0d57dd5143a35f'
const REPORT = 'https://board.example.ts.net:8750/maelstrom/613/report/report.md'
const BRIEF = `https://github.com/acme/maelstrom/blob/${BRANCH}/openspec/changes/add-channel-account-system/brief.md`

/** MB-613 as the board listed it when the owner looked (2026-11-28): its exact message. */
const ROW = {
  id: 'maelstrom/613',
  state: 'blocked',
  kind: 'permission',
  app: 'claude',
  title: 'feat(channels): account system for TikTok and Instagram',
  msg: 'Spec ready for review: openspec/changes/add-channel-account-system/brief.md (PR #729)',
  stage: 'asks',
  pr: PR,
}
/** Its task.json, the fields the list reads. */
const TASK = { id: 'maelstrom/613', root: '/repos/maelstrom', worktree: '/wt/613', branch: BRANCH, prHead: HEAD, pr: PR, report: { file: 'report.md', link: REPORT, at: NOW - 60 * MIN }, at: NOW - 20 * MIN }
/** Its closing note's opening: local paths only, no link. */
const NOTE = `MB-613: research done, spec written. Nothing built, and nothing posted, followed, liked or created on any platform.

Spec ready for review: openspec/changes/add-channel-account-system/ (brief.md for Plannotator). Branch ${BRANCH}, commits a47b1eb37 and 82cf61005. pnpm gates and verify:docs are green.

Full report with sources: ~/.herdr-projects/reports/maelstrom/613/report.md
`
const DETAILS = {
  task: { id: 'MB-613', title: ROW.title, stage: 'asks', msg: ROW.msg, description: 'Phase 2, the spec, not the build.' },
  worktree: '/wt/613',
  report: { file: 'report.md', link: REPORT, at: NOW - 60 * MIN },
  pr: PR,
}

const DATA = '/data'
const files = (extra = {}) => ({
  [`${DATA}/tasks/maelstrom/613/task.json`]: JSON.stringify(TASK),
  [`${DATA}/tasks/maelstrom/613/closing-note.md`]: NOTE,
  ...extra,
})
const board = (rows, details) => ({ list: () => rows, details: (id) => structuredClone(details[id]) })
const listOf = ({ rows = [ROW], details = { 'maelstrom/613': DETAILS }, disk = files(), slugOf = () => '' } = {}) =>
  collect({
    board: board(rows, details),
    data: DATA,
    readFile: (p) => disk[p] ?? null,
    mtime: (p) => (p in disk ? NOW - 20 * MIN : null),
    slugOf,
    now: NOW,
  })
const text = (state, cols = 100, rows = 60) => render({ now: NOW, sel: 0, ...state }, cols, rows).map((l) => l.t).join('\n')

describe('MB-613: a spec stop with a repo path and no artifact', () => {
  it('is in the list as a spec, its first link the brief on GitHub at the PR head branch, then the report page and the PR', () => {
    const items = listOf()
    assert.deepEqual(items.map((i) => [i.key, i.kind]), [['MB-613', 'spec']])
    const [it] = items
    assert.deepEqual(it.links.map((l) => [l.type, l.url]), [['brief', BRIEF], ['report', REPORT], ['pr', PR]])
    assert.equal(it.line, 'openspec/changes/add-channel-account-system/brief.md (PR #729)')
    assert.ok(!it.findings.some((f) => f.nolink), 'it has links')
  })

  it('the pane shows the brief as link [1], whole and a terminal hyperlink, ⏎ copies it, p opens the brief in Plannotator', () => {
    const items = merge(listOf())
    const lines = render({ items, sel: 0, now: NOW }, 80, 60)
    const t = lines.map((l) => l.t).join('\n')
    assert.match(t, /\[1\] Spec brief on GitHub, at the PR's head/)
    assert.equal(lines.filter((l) => l.url === BRIEF).map((l) => l.t).join(''), BRIEF, 'the whole URL, a hyperlink')
    assert.match(t, /\[2\] Report page/)
    assert.match(t, /\[3\] Pull request/)
    assert.match(t, /⏎ copy link  p review in Plannotator/)
    assert.doesNotMatch(t, /No link/)
  })

  it('the panel gets the same links from the board row, its task.json and its note alone', () => {
    const [it] = listOf()
    assert.deepEqual(boardRowLinks(ROW, TASK, NOTE), it.links)
    assert.equal(boardRowLinks(ROW, TASK, NOTE)[0].url, BRIEF)
  })

  it('the report naming only the change folder links the folder (tree), and a link the agent wrote itself comes first, once', () => {
    const folder = { ...ROW, msg: 'Spec ready for review: openspec/changes/add-channel-account-system (PR #729)' }
    assert.equal(boardRowLinks(folder, TASK, '')[0].url, `https://github.com/acme/maelstrom/tree/${BRANCH}/openspec/changes/add-channel-account-system`)
    const own = { ...ROW, msg: `Spec ready for review: ${BRIEF} (PR #729)` }
    const links = boardRowLinks(own, TASK, NOTE)
    assert.deepEqual(links.map((l) => [l.type, l.url]), [['brief', BRIEF], ['report', REPORT], ['pr', PR]])
  })

  it('no PR yet: the repo comes from the checkout, the ref from the branch; no branch: the PR head commit', () => {
    const noPr = { ...ROW, pr: undefined, msg: 'Spec ready for review: openspec/changes/add-channel-account-system/brief.md' }
    const items = listOf({ rows: [noPr], details: { 'maelstrom/613': { ...DETAILS, pr: undefined } }, disk: files({ [`${DATA}/tasks/maelstrom/613/task.json`]: JSON.stringify({ ...TASK, pr: undefined }) }), slugOf: (root) => (root === '/repos/maelstrom' ? 'acme/maelstrom' : '') })
    assert.equal(items[0].links[0].url, BRIEF)
    assert.equal(linksFor({ kind: 'spec', text: noPr.msg, prUrl: PR, head: HEAD })[0].url, BRIEF.replace(BRANCH, HEAD))
  })

  it('a branch with odd characters is kept whole in the URL', () => {
    assert.equal(ghLink('acme/web', 'work/a b#1', 'openspec/changes/x/brief.md'), 'https://github.com/acme/web/blob/work/a%20b%231/openspec/changes/x/brief.md')
    assert.equal(ghSlug(PR), 'acme/maelstrom')
    assert.deepEqual(briefPath('see openspec/changes/archive/2026-x/brief.md'), null, 'the archive is not the change')
  })
})

describe('a row without a link is a bug the list reports', () => {
  it('a spec with no PR, no remote, no report and no link: a finding, and the header names it', () => {
    const bare = { ...ROW, pr: undefined, msg: 'Spec ready for review: the plan' }
    const items = listOf({
      rows: [bare],
      details: { 'maelstrom/613': { ...DETAILS, pr: undefined, report: undefined } },
      disk: files({ [`${DATA}/tasks/maelstrom/613/task.json`]: JSON.stringify({ ...TASK, pr: undefined, report: undefined, branch: undefined }), [`${DATA}/tasks/maelstrom/613/closing-note.md`]: '# Spec: the plan\n\nNo links here.' }),
    })
    assert.equal(items[0].links.length, 0)
    assert.ok(items[0].findings.some((f) => f.nolink && f.level === 'error'))
    const t = text({ items })
    assert.match(t, /No link: MB-613 \(a bug: the list should give every row one\)/)
    assert.match(t.replace(/\s+/g, ' '), /No link to open: a bug of the list or the report/)
  })
})

describe('a PR that waits for the owner’s approval on GitHub', () => {
  const repo = { name: 'maelstrom', slug: 'acme/maelstrom' }
  // MB-618's PR as GitHub has it: the board opened it as a draft; a CODEOWNERS path needs his approval.
  const pr = {
    number: 733,
    title: 'chore(claude): concise output style for the repo',
    url: 'https://github.com/acme/maelstrom/pull/733',
    isDraft: true,
    reviewDecision: '',
    createdAt: new Date(NOW - 3 * 60 * MIN).toISOString(),
    author: { login: 'agent-bot' },
    reviews: [],
    statusCheckRollup: [{ name: 'gates', status: 'COMPLETED', conclusion: 'SUCCESS' }],
    body: '',
    headRefOid: 'abc',
    files: [{ path: '.claude/settings.json' }],
  }
  const codeowners = [{ pattern: '/.claude/', re: /^\.claude(?:\/.*)?$/, owners: ['robin'], catchAll: false }]
  const item = judge(pr, repo, { owner: 'robin', agents: ['agent-bot'], codeowners, task: { id: 'maelstrom/618', state: 'blocked', stage: 'approval' } })

  it('is listed, its row reads GitHub and its detail says plainly: approve on GitHub', () => {
    assert.ok(item, 'it waits for him')
    assert.equal(item.draft, true)
    assert.deepEqual(item.links.map((l) => l.url), [pr.url])
    const t = text({ items: merge([], [item], { keyOf: (r) => ({ maelstrom: 'MB' })[r] ?? '' }) })
    assert.match(t, /▸ \? MB-618 #733 GitHub maelstrom/, 'its board task and its PR number in the id column')
    assert.match(t, /maelstrom#733 · maelstrom · open 3h · approve on GitHub/)
    assert.match(t.replace(/\s+/g, ' '), /Approve it on GitHub: a approves it here as you \(it asks first\), c comments, b requests changes; ⏎ copies its link, o opens it\./)
    assert.doesNotMatch(t, /DRAFT|[Mm]ark it ready|gh pr ready/)
  })

  it('sits in the one list with MB-613, newest first, each row with a link', () => {
    const items = merge(listOf(), [item])
    assert.deepEqual(items.map((i) => i.key), ['MB-613', 'maelstrom#733'])
    for (const i of items) assert.ok(i.links.length > 0, `${i.key} has a link`)
  })
})

describe('the pane shows its own repos (review.repos), R shows all, rows grouped by repo', () => {
  const row = (repo, key, at, kind = 'pr') => ({ id: key, key, repo, product: repo, kind, at, line: key, title: key, url: `https://github.com/acme/${repo}/pull/1`, links: [{ url: `https://github.com/acme/${repo}/pull/1`, type: 'pr' }], why: [] })
  const ALL = [row('maelstrom', 'maelstrom#740', NOW - 1 * MIN), row('leverage', 'leverage#1866', NOW - 2 * MIN), row('agent-kit', 'agent-kit#41', NOW - 3 * MIN), row('maelstrom', 'MB-613', NOW - 4 * MIN, 'spec')]

  it('which repos: the env, else review.repos, else the config’s repo and the kit; no config: all', () => {
    assert.deepEqual(paneRepos({ config: { name: 'maelstrom' }, own: 'maelstrom' }), ['maelstrom', 'agent-kit'])
    assert.deepEqual(paneRepos({ config: { name: 'x', review: { repos: ['maelstrom', 'leverage'] } } }), ['maelstrom', 'leverage'])
    assert.deepEqual(paneRepos({ env: { AGENT_KIT_REVIEW_PANE_REPOS: 'leverage, agent-kit' }, config: { name: 'maelstrom' } }), ['leverage', 'agent-kit'])
    assert.deepEqual(paneRepos({}), [])
  })

  it('the Leverage PRs leave the maelstrom pane; grouped, the repo of the newest row first', () => {
    const { items, hidden } = forRepos(ALL, ['maelstrom', 'agent-kit'])
    assert.equal(hidden, 1)
    assert.deepEqual(byRepo(items).map((i) => i.key), ['maelstrom#740', 'MB-613', 'agent-kit#41'])
    assert.deepEqual(forRepos(ALL, []).items, ALL, 'no repos named: all')
  })

  it('the header names the scope and R; a line names each repo where its rows begin', () => {
    const items = byRepo(forRepos(ALL, ['maelstrom', 'agent-kit']).items)
    const t = text({ items, repos: ['maelstrom', 'agent-kit'], otherRepos: 1 }, 100, 60)
    assert.match(t, /Review list · 3 waiting \(2 on GitHub\) · maelstrom, agent-kit \(R: all repos, 1 more\)/)
    assert.match(t, /── maelstrom ─+\n▸ . GitHub maelstrom[^\n]*maelstrom#740\n  \? spec   maelstrom[^\n]*MB-613\n ── agent-kit ─+\n  . GitHub agent-kit/)
    assert.match(text({ items: byRepo(ALL), repos: ['maelstrom', 'agent-kit'], allRepos: true }, 120, 60), /· all repos \(R: maelstrom, agent-kit\)/)
    assert.doesNotMatch(text({ items: [ALL[0]] }, 100, 60), /── maelstrom/, 'one repo: no group line')
  })

  it('R toggles all repos and refreshes; with no repos set it says so', () => {
    const s = { items: [], sel: 0, scroll: 0, mode: 'list', input: '', status: '', repos: ['maelstrom', 'agent-kit'], allRepos: false }
    const log = []
    const act = { refresh: (local) => log.push(['refresh', local]) }
    onKey(s, 'R', act)
    assert.equal(s.allRepos, true)
    assert.equal(s.status, 'All repos.')
    onKey(s, 'R', act)
    assert.equal(s.status, 'Only maelstrom, agent-kit.')
    assert.deepEqual(log, [['refresh', true], ['refresh', true]])
    const none = { ...s, repos: [], allRepos: false, status: '' }
    onKey(none, 'R', act)
    assert.equal(none.allRepos, false)
    assert.match(none.status, /every repo already/)
  })

  it('MB-613’s row reads its brief’s repo path, not the long link', () => {
    const own = { ...ROW, msg: `Spec ready for review: ${BRIEF} (PR #729)` }
    const [it] = listOf({ rows: [own], details: { 'maelstrom/613': { ...DETAILS, task: { ...DETAILS.task, msg: own.msg } } } })
    assert.equal(it.line, 'openspec/changes/add-channel-account-system/brief.md (PR #729)')
    assert.equal(it.links[0].url, BRIEF)
  })
})
