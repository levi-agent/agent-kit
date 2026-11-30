// KIT-24: the review pane's follow-ups after KIT-23. A PR to approve again has its own mark in the list; a result
// folds the PR its report names, not the first PR of its task; the herdr app's list says "approve again" and the PR's
// why for a folded row; and on a 24-row pane the decision's text stays above the fold, with ? open too.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { again, header, notes, row } from '../herdr-app/review-list/rows.js'
import { MARKS, markOf } from '../src/lib/review-marks.mjs'
import { legendLines, merge, render } from '../src/lib/review.mjs'
import { judge, parseCodeowners } from '../src/lib/waiting-prs.mjs'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const HEAD = '5e38425b83162b39430de226530ca9843e7a3688'
const OLD = '90fb4370ff6274002ba851d173faf609599ef0e6'
const OWNERS = parseCodeowners('* @robin\n/.claude/settings.json @robin\n')
const MB = { name: 'maelstrom', slug: 'acme/maelstrom' }
const KIT = { name: 'agent-kit', slug: 'acme/agent-kit' }
const LEV = { name: 'leverage', slug: 'acme/leverage' }
const ctx = (over = {}) => ({ owner: 'robin', agents: ['lucy-bot'], codeowners: OWNERS, deps: [], repoNeeds: false, task: null, ...over })
const keyOf = (r) => ({ 'agent-kit': 'KIT', maelstrom: 'MB' })[r] ?? ''
const text = (lines) => lines.map((l) => l.t).join('\n')
const flat = (lines) => text(lines).replace(/\s+/g, ' ')

const gh = (repo, n, over = {}) => ({
  number: n,
  title: `feat: change ${n}`,
  url: `https://github.com/${repo.slug}/pull/${n}`,
  isDraft: true,
  reviewDecision: 'REVIEW_REQUIRED',
  createdAt: new Date(NOW - n * 60 * 1000).toISOString(),
  author: { login: 'lucy-bot' },
  reviews: [],
  statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  body: '',
  headRefOid: HEAD,
  baseRefName: 'main',
  files: [{ path: '.claude/settings.json' }],
  ...over,
})
const movedReviews = [{ author: { login: 'robin' }, state: 'APPROVED', commit: { oid: OLD }, submittedAt: '2026-11-30T10:24:32Z' }]
/** maelstrom#762 as it is live: approved at 90fb437, a push of the agent's own since, no memo. */
const moved = (over = {}) => judge(gh(MB, 762, { reviewDecision: 'APPROVED', reviews: movedReviews, title: 'feat(social): YouTube per channel, approved posts post themselves', ...over }), MB, ctx({ task: { id: 'maelstrom/651', state: 'blocked', stage: 'approval' } }))
const plain = (repo, n, task) => judge(gh(repo, n), repo, ctx(task ? { task: { id: task, state: 'blocked', stage: 'approval' } } : {}))
const result = (over = {}) => ({ id: 'agent-kit/23', key: 'agent-kit/23', repo: 'agent-kit', product: 'agent-kit', kind: 'result', title: 'fix(review): show the decision', line: 'the pane shows the decision', at: NOW - 60000, links: [], brief: '', summary: '', ready: true, prUrl: '', ...over })

describe('1. approve again has its own mark in the list', () => {
  it('! and "again" for a PR he approved at an older commit; ? and "GitHub" for one he never approved', () => {
    const items = merge([], [moved(), plain(MB, 765, 'maelstrom/655')], { keyOf })
    const rows = render({ items, sel: 0, now: NOW }, 100, 40).filter((l) => l.mark?.at === 2)
    const of = (ref) => rows.find((r) => r.t.includes(ref))
    assert.match(of('#762').t, /^▸ ! MB-651 #762 again  /)
    assert.match(of('#765').t, /^  \? MB-655 #765 GitHub /)
    assert.deepEqual([of('#762').mark.state, of('#765').mark.state], ['again', 'decide'])
    assert.notEqual(MARKS.again.mark, MARKS.decide.mark)
    assert.equal(MARKS.again.ink, 'red', 'still his to act on: the board’s red')
  })

  it('a result whose folded PR moved past his approval: ! too, its kind still "result"', () => {
    const p = moved({ number: 47, url: 'https://github.com/acme/agent-kit/pull/47' })
    p.task = 'agent-kit/23'
    const [r] = merge([result({ prUrl: p.url })], [p], { keyOf })
    assert.equal(markOf(r, null).state, 'again')
    const line = render({ items: [r], sel: 0, now: NOW }, 100, 40).find((l) => l.mark?.at === 2)
    assert.match(line.t, /^▸ ! KIT-23 #47 result /)
    const t = flat(render({ items: [r], sel: 0, now: NOW }, 100, 60))
    assert.match(t, / ! approve again: you approved 90fb437, the head is 5e38425 now/)
    assert.match(t, /Its PR maelstrom#47 also needs your approval on GitHub again \(gate path: \.claude\/settings\.json; CI green\)/, 'the PR’s why, without saying approve again twice')
  })

  it('the legend shows ! in red, with its words', () => {
    const lines = legendLines(100)
    const at = lines.flatMap((l) => l.marks.map((m) => ({ ...m, ch: l.t[m.at] }))).find((m) => m.state === 'again')
    assert.deepEqual([at.ch, at.ink], ['!', 'red'])
    assert.match(text(lines), /! approve again/)
  })
})

describe('2. merge() folds the PR the result names', () => {
  const p47 = { ...plain(KIT, 47, 'agent-kit/23'), at: NOW - 1000 }
  const p40 = { ...plain(KIT, 40, 'agent-kit/23'), at: NOW - 500 }

  it('the result’s PR URL wins over an earlier PR tagged with the same task; that one keeps its own row', () => {
    const all = merge([result({ prUrl: p47.url })], [p40, p47], { keyOf })
    const r = all.find((i) => i.kind === 'result')
    assert.equal(r.pr.number, 47)
    assert.equal(r.ref, 'KIT-23 #47')
    assert.deepEqual(all.filter((i) => i.kind === 'pr').map((i) => i.number), [40])
  })

  it('the URL as the report wrote it: a trailing slash, a fragment or another case still finds it', () => {
    for (const url of [`${p47.url}/`, `${p47.url}#issuecomment-1`, p47.url.replace('acme/agent-kit', 'Acme/Agent-Kit')]) {
      assert.equal(merge([result({ prUrl: url })], [p40, p47], { keyOf }).find((i) => i.kind === 'result').pr?.number, 47, url)
    }
  })

  it('a result that names no PR takes the one tagged with its task', () => {
    const [r] = merge([result()], [p47], { keyOf })
    assert.equal(r.pr.number, 47)
    assert.equal(r.prUrl, p47.url)
  })

  it('a result naming a PR that does not wait folds none: a never approves a PR it did not name', () => {
    const all = merge([result({ prUrl: 'https://github.com/acme/agent-kit/pull/48' })], [p40], { keyOf })
    const r = all.find((i) => i.kind === 'result')
    assert.equal(r.pr, undefined)
    assert.deepEqual(all.filter((i) => i.kind === 'pr').map((i) => i.number), [40])
  })

  it('two results never fold the same PR', () => {
    const all = merge([result({ prUrl: p47.url }), result({ id: 'agent-kit/24', key: 'agent-kit/24', prUrl: p47.url })], [p47], { keyOf })
    assert.deepEqual(all.filter((i) => i.pr).map((i) => i.id), ['agent-kit/23'])
  })
})

describe('3. the herdr app list: approve again and the PR’s why on a folded row', () => {
  const p = moved({ number: 47, url: 'https://github.com/acme/agent-kit/pull/47' })
  const [folded] = merge([result({ prUrl: p.url })], [p], { keyOf })
  // The app reads the CLI's JSON: the row as it comes out of it.
  const viaJson = JSON.parse(JSON.stringify(folded))

  it('the kind column says "again" for a folded result and a PR row alike', () => {
    assert.equal(again(viaJson), true)
    assert.equal(row(viaJson, NOW).kind, 'again')
    assert.equal(row(JSON.parse(JSON.stringify(moved())), NOW).kind, 'again')
    assert.equal(row(JSON.parse(JSON.stringify(plain(MB, 765))), NOW).kind, 'GitHub')
    assert.equal(row(result(), NOW).kind, 'result')
  })

  it('its notes say approve again with both commits, then the PR’s why', () => {
    const n = notes(viaJson)
    assert.ok(n.some((x) => x.level === 'warn' && /^Approve again: you approved 90fb437 of its PR maelstrom#47, the head is 5e38425 now, and more than a base merge came since/.test(x.text)), JSON.stringify(n))
    assert.ok(n.some((x) => /^Its PR maelstrom#47 also needs your approval on GitHub again \(gate path: \.claude\/settings\.json\)\. In the review pane/.test(x.text)))
    const fresh = JSON.parse(JSON.stringify(merge([result({ prUrl: plain(KIT, 47).url })], [plain(KIT, 47)], { keyOf })[0]))
    assert.ok(notes(fresh).some((x) => /^Its PR agent-kit#47 also needs your approval on GitHub \(review required; gate path: \.claude\/settings\.json\)\./.test(x.text)))
    assert.ok(!notes(fresh).some((x) => /^Approve again/.test(x.text)))
  })

  it('the header counts a folded result among the rows on GitHub', () => {
    assert.equal(header([viaJson, plain(MB, 765), result({ id: 'x/1' })]), 'Review list · 3 waiting (2 on GitHub)')
  })
})

describe('4. a 24-row pane keeps the decision’s text above the fold, with ? open too', () => {
  // The live list as it was at KIT-23's review: seven rows over two repos, #762 (approve again, no memo) among them.
  const items = merge([], [moved(), plain(MB, 765, 'maelstrom/655'), plain(MB, 770), plain(LEV, 1866), plain(LEV, 1659), plain(LEV, 1646), plain(LEV, 1800)], { keyOf })
  const sel = items.findIndex((i) => i.number === 762)

  for (const mode of ['list', 'help']) {
    for (const cols of [80, 100, 120]) {
      it(`${mode}, ${cols}x24: the moved PR's decision heading and its first words`, () => {
        const lines = render({ items, sel, now: NOW, mode }, cols, 24)
        assert.equal(lines.length, 24)
        const t = text(lines)
        assert.match(t, /\n Your decision\n No memo: ask the CEO\./, t)
        assert.ok(lines.every((l) => l.t.length <= cols))
        if (mode === 'help') {
          for (const m of Object.values(MARKS)) assert.ok(lines.some((l) => l.marks?.some((x) => l.t[x.at] === m.mark && x.ink === m.ink)), `${m.mark} in the footer legend`)
          assert.match(t, /\? or Esc closes, J\/K scroll/)
        }
      })
    }
  }

  it('the head-moved warning is one block, not the state line and a second paragraph saying it again', () => {
    const t = flat(render({ items, sel, now: NOW }, 100, 60))
    assert.equal(t.match(/merge gate does not count/g).length, 1)
    assert.match(t, /Look again, then a approves the head\. Approve it on GitHub/)
  })

  it('the legend costs no line of the detail: its key words share the marks’ last line', () => {
    for (const W of [60, 80, 100, 160]) {
      const lines = legendLines(W)
      assert.ok(lines.every((l) => l.t.length <= W), `${W}`)
      assert.match(lines.at(-1).t, /\? or Esc closes, J\/K scroll$/)
    }
    assert.equal(legendLines(80).length, 2)
  })
})
