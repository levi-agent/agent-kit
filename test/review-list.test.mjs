// The review list (rules/spec-review.md, rules/result-review.md, README "Review list"): how the pane reads
// a spec stop and a result stop from the board, what each row and detail shows, and what approve and send
// back say to the agent. The board is in memory or the fake CLI (fixtures/fake-board.mjs.txt); nothing here
// touches a real board, herdr or GitHub.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { keys, onKey } from '../src/lib/review-pane.mjs'
import {
  allLinks,
  approve,
  briefDoc,
  changeOf,
  collect,
  kindOf,
  linkType,
  merge,
  oneLine,
  paneSpot,
  productOf,
  render,
  sendBack,
  toNotify,
} from '../src/lib/review.mjs'

const KIT = fileURLToPath(new URL('../bin/agent-kit.mjs', import.meta.url))
const FAKE = fileURLToPath(new URL('./fixtures/fake-board.mjs.txt', import.meta.url))
const NOW = 1_800_000_000_000
const MIN = 60 * 1000
const ART = 'https://claude.ai/artifact/HKpUksSNb363h5bRM9hZty'
const PR = 'https://github.com/acme/app/pull/88'
const VIDEO = 'https://media.example.com/tinybreath/bowl/flow-desktop.mp4'
const DESK = 'https://media.example.com/tinybreath/bowl/desktop.png'
const PHONE = 'https://media.example.com/tinybreath/bowl/phone.png'

const SPEC_BRIEF = `# Spec: a singing bowl at the end of a session

Product: tinybreath
Change: openspec/changes/singing-bowl

## Why
People stop the timer by hand.

- Design A, one bowl: ${ART}
`

const PITCH = `# Result: the singing bowl ships

Product: tinybreath

- Video, the changed flow: ${VIDEO}
- Screenshot, desktop: ${DESK}
- Screenshot, phone: ${PHONE}
- Pull request: ${PR}.
`

function memBoard({ list = [], details = {} } = {}) {
  const calls = []
  return {
    calls,
    list: () => list,
    details: (id) => structuredClone(details[id]),
    tell: (id, text) => (calls.push(['tell', id, text]), { ok: true }),
    approve: (id) => (calls.push(['approve', id]), { ok: true }),
    stop: (id) => (calls.push(['stop', id]), { ok: true }),
    delegate: (id, extra) => (calls.push(['delegate', id, ...extra]), { ok: true }),
  }
}
const io = (files = {}, times = {}) => ({ readFile: (p) => files[p] ?? null, mtime: (p) => (p in files ? times[p] ?? NOW : null) })

describe('reading a stop', () => {
  it('knows a spec, a result and a design stop by the report message', () => {
    assert.equal(kindOf('Spec ready for review: a singing bowl'), 'spec')
    assert.equal(kindOf('Result ready for review: the bowl ships'), 'result')
    assert.equal(kindOf('Design ready: two variants'), 'design')
    assert.equal(kindOf('  spec READY'), 'spec')
    for (const m of ['', 'Need a GitHub login', 'The spec is ready', 'Results ready']) assert.equal(kindOf(m), null, m)
  })

  it('takes the one line after the opening, else the title', () => {
    assert.equal(oneLine('Spec ready for review: a singing bowl', 'T'), 'a singing bowl')
    assert.equal(oneLine('Result ready: the bowl ships', 'T'), 'the bowl ships')
    assert.equal(oneLine('Design ready for you - two variants', 'T'), 'two variants')
    assert.equal(oneLine('Spec ready for review', 'The title'), 'The title')
  })

  it('reads the product from a line of its own, else the repo', () => {
    assert.equal(productOf(['x\nProduct: tinybreath\n'], 'maelstrom'), 'tinybreath')
    assert.equal(productOf(['- **Product:** tinybreath'], 'maelstrom'), 'tinybreath')
    assert.equal(productOf(['no line', 'Product: wavedance'], 'maelstrom'), 'wavedance', 'the description, when the brief has none')
    assert.equal(productOf(['the product: is great, inline'], 'maelstrom'), 'maelstrom', 'only a line of its own')
    assert.equal(productOf([], 'agent-kit'), 'agent-kit')
  })

  it('finds the OpenSpec change, never the archive folder', () => {
    assert.equal(changeOf('Change: openspec/changes/singing-bowl/proposal.md'), 'singing-bowl')
    assert.equal(changeOf('see openspec/changes/archive/2026-01-01-old and openspec/changes/new-one.'), 'new-one')
    assert.equal(changeOf('nothing'), '')
  })
})

describe('links', () => {
  it('types every link: artifact, PR, video, screenshot, other', () => {
    assert.equal(linkType(ART), 'artifact')
    assert.equal(linkType('https://claude.ai/code/artifact/0b7c4a52-5e1d-4a3f-9d4e-6f0e2b1a9c11'), 'artifact')
    assert.equal(linkType(PR), 'pr')
    assert.equal(linkType(`${PR}/files`), 'pr')
    assert.equal(linkType(VIDEO), 'video')
    assert.equal(linkType('https://x.example/a.webm?v=2'), 'video')
    assert.equal(linkType(DESK), 'image')
    assert.equal(linkType('https://x.example/a.JPG'), 'image')
    assert.equal(linkType('https://github.com/acme/app/issues/3'), 'link')
  })

  it('reads each link whole, once, without the sentence’s punctuation, with its label', () => {
    const links = allLinks(PITCH)
    assert.deepEqual(links.map((l) => [l.type, l.url]), [['video', VIDEO], ['image', DESK], ['image', PHONE], ['pr', PR]])
    assert.deepEqual(links.map((l) => l.label), ['Video, the changed flow', 'Screenshot, desktop', 'Screenshot, phone', 'Pull request'])
    assert.deepEqual(allLinks(`a (${VIDEO}), and **${PR}**; again ${VIDEO}`).map((l) => l.url), [VIDEO, PR])
  })
})

describe('which tasks wait (spec and result)', () => {
  const data = '/data'
  const list = [
    { id: 'mb/1', state: 'blocked', kind: 'permission', stage: 'working', title: 'feat(tinybreath): singing bowl', msg: 'Spec ready for review: a singing bowl ends a session' },
    { id: 'mb/2', state: 'blocked', kind: 'permission', stage: 'approval', title: 'feat(tinybreath): bowl build', msg: 'Review passed', pr: PR },
    { id: 'mb/3', state: 'blocked', kind: 'permission', stage: 'working', title: 'no marker', msg: 'Design ready: needs the marker' },
    { id: 'mb/4', state: 'working', stage: 'working', title: 'still working', msg: 'Spec ready for review: an old message' },
    { id: 'mb/5', state: 'blocked', kind: 'question', stage: 'working', title: 'a question', msg: 'Should the old settings file be removed' },
  ]
  const details = {
    'mb/1': { task: { id: 'MB-1', title: 'feat(tinybreath): singing bowl', stage: 'working', description: 'Spec review: yes' }, worktree: '/wt/mb-1' },
    'mb/2': { task: { id: 'MB-2', title: 'feat(tinybreath): bowl build', stage: 'approval', description: '' }, pr: PR, worktree: '/wt/mb-2' },
    'mb/3': { task: { id: 'MB-3', title: 'no marker', stage: 'working', description: 'nothing' } },
  }
  const files = {
    '/data/tasks/mb/1/closing-note.md': SPEC_BRIEF,
    '/data/tasks/mb/2/closing-note.md': PITCH.replace(`- Pull request: ${PR}.\n`, ''),
  }
  files['/data/tasks/mb/2/task.json'] = JSON.stringify({ since: NOW - 5 * MIN })
  const times = { '/data/tasks/mb/1/closing-note.md': NOW - 90 * MIN, '/data/tasks/mb/2/closing-note.md': NOW - 5 * MIN }
  const items = collect({ board: memBoard({ list, details }), data, ...io(files, times), now: NOW })

  it('takes a spec stop and a ready-to-approve result without a marker; a design stop still needs one', () => {
    assert.deepEqual(items.map((i) => [i.id, i.kind]), [['mb/2', 'result'], ['mb/1', 'spec']], 'newest first')
  })

  it('gives each row its product, one line and age', () => {
    const [result, spec] = items
    assert.equal(spec.product, 'tinybreath')
    assert.equal(spec.line, 'a singing bowl ends a session')
    assert.equal(spec.at, NOW - 90 * MIN)
    assert.equal(result.line, 'the singing bowl ships', 'a result row reads its pitch title: no report message')
    assert.equal(result.ready, true)
  })

  it('a spec names its OpenSpec change in its worktree and its brief file; a result gets its PR from the board', () => {
    const [result, spec] = items
    assert.equal(spec.change, '/wt/mb-1/openspec/changes/singing-bowl')
    assert.equal(spec.briefFile, '/data/tasks/mb/1/closing-note.md')
    assert.deepEqual(spec.links.map((l) => l.type), ['artifact'])
    assert.deepEqual(result.links.map((l) => l.type), ['video', 'image', 'image', 'pr'])
    assert.equal(result.links.at(-1).url, PR)
    assert.equal(result.prUrl, PR)
  })

  it('announces a spec and a result once each', () => {
    assert.equal(toNotify(items, {}).length, 2)
    assert.equal(toNotify(items, Object.fromEntries(items.map((i) => [i.id, i.hash]))).length, 0)
  })
})

describe('the list: every kind, newest first', () => {
  const task = (over) => ({ id: 'mb/1', key: 'MB-1', repo: 'maelstrom', product: 'tinybreath', kind: 'spec', title: 'feat: bowl', line: 'a singing bowl', at: NOW - 2 * 60 * MIN, msg: '', brief: SPEC_BRIEF, links: allLinks(SPEC_BRIEF), planLink: '', reportLink: '', ...over })
  const prRow = { kind: 'pr', id: `pr:acme/app#88`, key: 'app#88', repo: 'app', title: 'feat(app): refund button', url: PR, links: [{ url: PR, label: 'Pull request' }], why: ['review required'], ci: 'passing', ciFailing: [], sentences: '', at: NOW - 3 * 60 * MIN, brief: '' }

  it('merges tasks and PRs newest first; a result and its PR are one row', () => {
    const result = task({ id: 'mb/2', key: 'MB-2', kind: 'result', line: 'the bowl ships', at: NOW - 5 * MIN, prUrl: PR })
    const design = task({ id: 'mb/3', key: 'MB-3', kind: 'design', line: 'two variants', at: NOW - 30 * MIN })
    const all = merge([task(), design, result], [prRow])
    assert.deepEqual(all.map((i) => i.key), ['MB-2', 'MB-3', 'MB-1'], 'the PR is folded into its result')
    assert.equal(all[0].github, 'app#88')
    assert.equal(all[0].pr.key, 'app#88')
    const alone = merge([task(), design], [prRow])
    assert.equal(alone.at(-1).key, 'app#88', 'a PR with no result in the list keeps its own row')
    assert.equal(alone.at(-1).product, 'app', 'a PR row is its repo')
    assert.equal(alone.at(-1).line, 'feat(app): refund button')
  })

  it('each row: kind, product, age, one line', () => {
    const all = merge([task(), task({ id: 'mb/2', key: 'MB-2', kind: 'result', line: 'the bowl ships', at: NOW - 5 * MIN })], [prRow])
    const t = render({ items: all, sel: 0, now: NOW }, 80, 40).map((l) => l.t).join('\n')
    assert.match(t, /Review list · 3 waiting \(1 on GitHub\)/)
    assert.match(t, /▸ \? MB-2 result tinybreath +5m  the bowl ships/)
    assert.match(t, /  \? MB-1 spec   tinybreath +2h  a singing bowl/)
    assert.match(t, /  [?◐✗] {6}GitHub app +3h  feat\(app\): refund button/)
  })

  it('a result: the approve key merges, and the question says what that means', () => {
    const r = task({ kind: 'result', line: 'the bowl ships', brief: PITCH, links: allLinks(PITCH) })
    const list = render({ items: [r], sel: 0, now: NOW }, 100, 40).map((l) => l.t).join('\n')
    assert.match(list, /a approve \+ merge/)
    const ask = render({ items: [r], sel: 0, now: NOW, mode: 'confirm' }, 100, 40).map((l) => l.t).join('\n')
    assert.match(ask, /Approve MB-1: the board merges it, then the drafts post\? y \/ n/)
    const spec = render({ items: [task()], sel: 0, now: NOW }, 100, 40).map((l) => l.t).join('\n')
    assert.match(spec, /a approve \+ build/)
  })

  for (const cols of [36, 60, 120]) {
    it(`the detail shows every link, the brief file and the change whole at ${cols} columns`, () => {
      const r = task({ kind: 'result', brief: PITCH, links: allLinks(PITCH), briefFile: '/data/tasks/mb/2/closing-note.md', change: '/wt/mb-2/openspec/changes/singing-bowl' })
      const lines = render({ items: [r], sel: 0, now: NOW }, cols, 80)
      assert.ok(lines.every((l) => l.t.length <= cols), 'no line wider than the pane')
      for (const url of [VIDEO, DESK, PHONE, PR]) {
        // Shown in Links and again in the brief: each time whole, nothing added or cut.
        const joined = lines.filter((l) => l.url === url).map((l) => l.t).join('')
        assert.ok(joined.length >= url.length && joined === url.repeat(joined.length / url.length), `${url} whole`)
      }
      const brief = lines.filter((l) => l.url === 'file:///data/tasks/mb/2/closing-note.md')
      assert.equal(brief.map((l) => l.t).join(''), '/data/tasks/mb/2/closing-note.md')
      const text = lines.map((l) => l.t).join('\n')
      assert.match(text, /\[1\] Video/)
      assert.match(text, /\[3\] Screenshot/)
      assert.match(text, /OpenSpec change/)
    })
  }

  it('a result whose PR also waits on GitHub says both are needed', () => {
    const r = task({ kind: 'result', github: 'app#88', pr: { ...prRow, head: 'abcdef1234' } })
    const t = render({ items: [r], sel: 0, now: NOW }, 120, 40).map((l) => l.t).join('\n').replace(/\s+/g, ' ')
    assert.match(t, /Its PR app#88 also needs your approval on GitHub \(review required; CI green\)\. a approves both: the PR on GitHub as you, at abcdef1, then the board merges it\./)
  })
})

describe('approve and send back (spec and result)', () => {
  it('a spec approve: one tell that says build it now, from the change', async () => {
    const board = memBoard()
    const r = await approve({ id: 'mb/1', kind: 'spec' }, { board, sleep: async () => {} })
    assert.deepEqual(r, { ok: true, how: 'told' })
    assert.equal(board.calls.length, 1)
    assert.match(board.calls[0][2], /^Spec approved\. Build it now, in this conversation/)
    assert.match(board.calls[0][2], /archive the change \(node vendor\/agent-kit\/bin\/agent-kit\.mjs spec archive <name>\) and commit it/)
    assert.match(board.calls[0][2], /end your turn normally\. Do not report "Result ready"/)
  })

  it('a result approve: the board’s approve (it merges), no message to the agent', async () => {
    const board = memBoard()
    const r = await approve({ id: 'mb/2', kind: 'result', ready: true, brief: PITCH }, { board, sleep: async () => {} })
    assert.deepEqual(r, { ok: true, how: 'merging' })
    assert.deepEqual(board.calls, [['approve', 'mb/2']], 'no tell: the PR head does not move')
  })

  it('a PR is never approved from here', async () => {
    const board = memBoard()
    const r = await approve({ id: 'pr:x', kind: 'pr' }, { board, sleep: async () => {} })
    assert.equal(r.ok, false)
    assert.deepEqual(board.calls, [])
  })

  it('send back: the owner’s line goes to the same agent, with what to do next', () => {
    const board = memBoard()
    assert.ok(sendBack(board, { id: 'mb/1', kind: 'spec' }, 'Drop the second bowl.').ok)
    assert.ok(sendBack(board, { id: 'mb/2', kind: 'result' }, 'The phone shot is cut off.').ok)
    assert.match(board.calls[0][2], /^Spec sent back\.[\s\S]*Drop the second bowl\.[\s\S]*Spec ready for review[\s\S]*Change no code yet/)
    assert.match(board.calls[1][2], /^Result sent back\.[\s\S]*The phone shot is cut off\.[\s\S]*git revert[\s\S]*end your turn normally[\s\S]*Do not report "Result ready", merge or post/)
    assert.equal(sendBack(board, { id: 'mb/2', kind: 'result' }, '  ').ok, false)
  })

  it('keys on a result: ⏎ copies its first link, p opens Plannotator, a asks, y approves; b takes one line', () => {
    const it0 = { id: 'mb/2', key: 'MB-2', kind: 'result', links: allLinks(PITCH) }
    const s = { items: [it0], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    const log = []
    const act = { review: () => (log.push('review'), { ok: true }), approve: (i) => log.push(['approve', i.id]), back: (i, t) => (log.push(['back', i.id, t]), { ok: true }), open: (u) => log.push(['open', u]), copy: (u) => log.push(['copy', u]), skip() {}, board() {}, refresh() {}, quit() {} }
    const press = (...ks) => ks.flatMap((k) => keys(k)).forEach((k) => onKey(s, k, act))
    press('\r')
    assert.deepEqual(log, [['copy', VIDEO]])
    assert.equal(s.status, `Copied ${VIDEO}`)
    log.length = 0
    press('p')
    press('a')
    assert.equal(s.mode, 'confirm')
    press('y')
    press('b', 'n', 'o', '\r')
    press('1')
    assert.deepEqual(log, ['review', ['approve', 'mb/2'], ['back', 'mb/2', 'no'], ['open', VIDEO]])
  })
})

describe('the brief in Plannotator and where the pane opens', () => {
  it('one document: what it is, the product, the change, every link typed, then the brief', () => {
    const doc = briefDoc({ kind: 'spec', key: 'MB-1', repo: 'maelstrom', product: 'tinybreath', line: 'a singing bowl', title: 'T', change: '/wt/openspec/changes/singing-bowl', links: allLinks(SPEC_BRIEF), brief: SPEC_BRIEF })
    assert.match(doc, /^# Spec for review: a singing bowl\n\nMB-1 · tinybreath \(maelstrom\)/)
    assert.match(doc, /OpenSpec change: \/wt\/openspec\/changes\/singing-bowl/)
    assert.match(doc, new RegExp(`- Artifact: Design A, one bowl: ${ART}`))
    assert.ok(doc.endsWith(`${SPEC_BRIEF.trim()}\n`))
  })

  it('opens below the work board in the caller’s workspace, else beside the focused pane', () => {
    const panes = [
      { pane_id: 'w1:p1', workspace_id: 'w1', agent: 'claude', cwd: '/repo' },
      { pane_id: 'w2:p3', workspace_id: 'w2', label: 'Work board', cwd: '/plugins/herdr-projects/checkout' },
      { pane_id: 'w1:p6', workspace_id: 'w1', label: 'Work board', cwd: '/plugins/herdr-projects/checkout' },
    ]
    assert.deepEqual(paneSpot(panes, { focused: 'w1:p1', workspace: 'w1' }), { target: 'w1:p6', direction: 'down' })
    assert.deepEqual(paneSpot(panes, { focused: 'w3:p1', workspace: 'w3' }), { target: 'w2:p3', direction: 'down' })
    assert.deepEqual(paneSpot([panes[0]], { focused: 'w1:p1', workspace: 'w1' }), { target: 'w1:p1', direction: 'right' })
  })
})

describe('agent-kit review with a spec and a result (the CLI against a fake board)', () => {
  function setup(t) {
    const dir = mkdtempSync(join(tmpdir(), 'review-list-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'bin'))
    copyFileSync(FAKE, join(dir, 'board.mjs'))
    chmodSync(join(dir, 'board.mjs'), 0o755)
    writeFileSync(
      join(dir, 'board.json'),
      JSON.stringify({
        list: [
          { id: 'mb/1', state: 'blocked', kind: 'permission', stage: 'working', title: 'feat(tinybreath): singing bowl', msg: 'Spec ready for review: a singing bowl' },
          { id: 'mb/2', state: 'blocked', kind: 'permission', stage: 'approval', title: 'feat(tinybreath): bowl build', msg: 'Review passed', pr: PR },
        ],
        details: {
          'mb/1': { task: { id: 'MB-1', title: 'feat(tinybreath): singing bowl', stage: 'working', description: 'Spec review: yes' }, worktree: join(dir, 'wt') },
          'mb/2': { task: { id: 'MB-2', title: 'feat(tinybreath): bowl build', stage: 'approval', description: '' }, pr: PR },
        },
      }),
    )
    writeFileSync(join(dir, 'bin', 'herdr'), `#!/usr/bin/env bash\necho "$*" >> "${dir}/herdr.log"\n[ "$1" = status ] && { echo "status: running"; exit 0; }\necho '{"result":{}}'\n`)
    chmodSync(join(dir, 'bin', 'herdr'), 0o755)
    const data = join(dir, 'data')
    for (const [n, text] of [['1', SPEC_BRIEF], ['2', PITCH]]) {
      mkdirSync(join(data, 'tasks', 'mb', n), { recursive: true })
      writeFileSync(join(data, 'tasks', 'mb', n, 'closing-note.md'), text)
    }
    const run = (...a) => {
      const r = spawnSync(process.execPath, [KIT, 'review', ...a], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HERDR_PROJECTS_BIN: join(dir, 'board.mjs'), HERDR_PROJECTS_DATA_DIR: data, XDG_STATE_HOME: join(dir, 'state'), FAKE_BOARD_DIR: dir },
      })
      return { ...r, calls: existsSync(join(dir, 'calls.log')) ? readFileSync(join(dir, 'calls.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [] }
    }
    return { dir, run }
  }

  it('list --json: one list, with kind, product, line and typed links', (t) => {
    const { run } = setup(t)
    const r = run('list', '--json')
    assert.equal(r.status, 0, r.stderr)
    const { items } = JSON.parse(r.stdout)
    assert.deepEqual(items.map((i) => i.kind).sort(), ['result', 'spec'])
    const spec = items.find((i) => i.kind === 'spec')
    assert.equal(spec.product, 'tinybreath')
    assert.match(spec.change, /wt\/openspec\/changes\/singing-bowl$/)
    const result = items.find((i) => i.kind === 'result')
    assert.deepEqual(result.links.map((l) => l.type), ['video', 'image', 'image', 'pr'])
  })

  it('list --repos: GitHub is asked about those repos only (a company\'s), --all about every repo the board knows', (t) => {
    const { dir, run } = setup(t)
    // Two repos on the board, of two companies; gh logs what it is asked and finds no PR.
    const repos = {}
    for (const name of ['web', 'leverage']) {
      const root = join(dir, 'repos', name)
      mkdirSync(root, { recursive: true })
      spawnSync('git', ['init', '-q', root])
      spawnSync('git', ['-C', root, 'remote', 'add', 'origin', `https://github.com/acme/${name}.git`])
      repos[name] = root
    }
    writeFileSync(join(dir, 'data', 'repos.json'), JSON.stringify(repos))
    writeFileSync(join(dir, 'bin', 'gh'), `#!/usr/bin/env bash\necho "$*" >> "${dir}/gh.log"\necho '[]'\n`)
    chmodSync(join(dir, 'bin', 'gh'), 0o755)
    const asked = () => {
      const log = existsSync(join(dir, 'gh.log')) ? readFileSync(join(dir, 'gh.log'), 'utf8') : ''
      rmSync(join(dir, 'gh.log'), { force: true })
      return [...new Set([...log.matchAll(/-R (\S+)/g)].map((m) => m[1]))].sort()
    }
    const one = run('list', '--json', '--repos', 'web')
    assert.equal(one.status, 0, one.stderr)
    assert.deepEqual(asked(), ['acme/web'])
    assert.deepEqual(JSON.parse(one.stdout).repos, ['web'])
    const all = run('list', '--json', '--all')
    assert.equal(all.status, 0, all.stderr)
    assert.deepEqual(asked(), ['acme/leverage', 'acme/web'])
  })

  it('the text list says kind, product, age and the one line', (t) => {
    const { run } = setup(t)
    const r = run('list')
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /^MB-1 {10}spec {4}tinybreath +\d+m {2}a singing bowl$/m)
    assert.match(r.stdout, /^MB-2 #88 {6}result {2}tinybreath +\d+m {2}the singing bowl ships$/m)
    assert.match(r.stdout, new RegExp(`video: Video, the changed flow: ${VIDEO.replace(/[.]/g, '\\.')}`))
  })

  it('approve a result: the board approves (merges); back a spec: the tell carries the line', (t) => {
    const { dir, run } = setup(t)
    const a = run('approve', 'MB-2')
    assert.equal(a.status, 0, a.stderr)
    assert.match(a.stdout, /Approved: the board merges it\./)
    assert.equal(JSON.parse(readFileSync(join(dir, 'state', 'agent-kit', 'review', 'status', 'mb-2.json'), 'utf8')).short, 'merge', 'the row says merge')
    assert.ok(a.calls.some((c) => c[0] === 'approve' && c[1] === 'mb/2'), 'the board’s approve')
    assert.ok(!a.calls.some((c) => c[0] === 'tell'), 'nothing told: the PR head stays')
    const b = run('back', 'mb/1', 'Drop', 'the', 'second', 'bowl')
    assert.equal(b.status, 0, b.stderr)
    const tells = b.calls.filter((c) => c[0] === 'tell')
    assert.match(tells.find((c) => c[1] === 'mb/1')[2], /^Spec sent back\.[\s\S]*Drop the second bowl/)
  })
})

describe('the brief and pitch check (agent-kit review check)', async () => {
  const { check, passes, section, summaryOf, wordCount } = await import('../src/lib/review-check.mjs')
  const { memoSummary } = await import('../src/lib/review.mjs')
  const goodSpec = `# Spec: a singing bowl ends a session

Product: tinybreath

Change: openspec/changes/singing-bowl

## Ask
Approve the singing bowl that ends a session, with one decision.

## What it earns
- Customer: one tap on a bowl ends the session, calm instead of a hard stop.
- Company: the end of a session is where people quit; this should lift day 7 return.

## Decide
1. **One bowl sound or three to pick from?** Recommended: one, because a choice is a screen we keep. Or: three (one more screen). Two-way door: a second sound is a later PR.

## Cost and risk
- Cost: 1 agent day, 1 PR, $0 a month, 2 of your minutes.
- Risk: the sound plays twice on old phones. Undo: revert the PR.

## If you say nothing
Nothing is built; the task waits.

---

## Decided for you (veto any)
- The bowl glows when sound is off (two-way: a setting later).

## See it
- Design A, one bowl: ${ART}
`
  const goodPitch = `# Result: a singing bowl ends a session

Product: tinybreath

## Ask
Ship it: small, tested, and it ends the quit moment.

## What it earns
- Customer: one tap on the bowl ends the session.
- Company: people quit at the end of a session; this makes the end calm.

## Decide
Nothing to decide beyond the ship.

## Cost and risk
- Built as approved: yes. Adds one component and 1 sound file.
- Risk: the sound could play twice on old phones. Undo: revert the PR.

## If you say nothing
It waits: nothing merges and nothing is posted.

---

## Decided for you (veto any)
- The bowl rings once, not twice (two-way: one line to change).

## See it
- Video, the changed flow: ${VIDEO}
- Screenshot, desktop: ${DESK}
- Screenshot, phone: ${PHONE}
- Pull request: ${PR}

## Distribution
X post on the brand account, draft below.
`
  it('passes a complete spec brief and a complete pitch', () => {
    assert.deepEqual(check('spec', goodSpec), [])
    assert.deepEqual(check('result', goodPitch), [])
    assert.equal(section(goodPitch, 'Cost and risk'), '- Built as approved: yes. Adds one component and 1 sound file.\n- Risk: the sound could play twice on old phones. Undo: revert the PR.')
    assert.equal(section(goodSpec, 'Decide').startsWith('1. **One bowl'), true, 'Decide is not Decided for you')
  })

  it('names each gap in a spec brief', () => {
    const bad = goodSpec.replace(`- Design A, one bowl: ${ART}`, '- later').replace('Change: openspec/changes/singing-bowl\n', '').replace(/## If you say nothing[\s\S]*?---\n/, '---\n')
    const what = check('spec', bad).map((f) => f.what)
    assert.ok(what.includes('no "## If you say nothing" section'), what.join('; '))
    assert.ok(what.some((w) => w.startsWith('no design artifact link')))
    assert.ok(what.some((w) => w.startsWith('no \`Change: openspec/changes/<name>\`')))
    assert.ok(!passes(check('spec', bad)))
    assert.deepEqual(check('spec', goodSpec.replace(`- Design A, one bowl: ${ART}`, 'No screen changes.')).filter((f) => f.level === 'error'), [], 'a spec without screens says so')
  })

  it('a decision memo: a recommendation and a door for every decision, a hard stop, a word limit', () => {
    const errs = (text, kind = 'spec') => check(kind, text).filter((f) => f.level === 'error').map((f) => f.what)
    assert.ok(errs(goodSpec.replace('Recommended: one, because', 'One, because')).includes('decision 1 has no recommendation ("Recommended: …")'))
    assert.ok(errs(goodSpec.replace(' Two-way door: a second sound is a later PR.', '')).includes('decision 1 does not say one-way or two-way door'))
    assert.ok(check('spec', goodSpec.replace(' Or: three (one more screen).', '')).some((f) => f.level === 'warn' && f.what === 'decision 1 names no option left out'))
    assert.ok(errs(goodSpec.replace('\n---\n', '\n')).some((w) => w.startsWith('no hard stop')))
    const long = goodSpec.replace('Nothing is built; the task waits.', 'Nothing is built. '.repeat(80))
    assert.ok(errs(long).some((w) => /^the summary above the hard stop is \d+ words; at most 300/.test(w)))
    assert.ok(errs(goodSpec.replace('with one decision.', 'with one decision, '.repeat(10))).some((w) => w.startsWith('the ask is')))
    assert.ok(errs(goodSpec.replace('## Decide\n1.', '## Decide\nWe could.\n1.').replace(/1\. \*\*One[^\n]*\n/, '')).some((w) => w.startsWith('Decide has no numbered decision')))
    assert.ok(errs(goodSpec.replace('Cost: 1 agent day, 1 PR, $0 a month, 2 of your minutes.', 'Cost: small.')).includes('Cost and risk names no number (agent days, money a month, your minutes)'))
    // Nothing to decide is a valid Decide.
    assert.ok(passes(check('spec', goodSpec.replace(/## Decide\n[^\n]*\n/, '## Decide\nNothing to decide: the ask is the decision.\n'))))
  })

  it('a technical detail above the decisions fails; in the rest of the summary it is a note', () => {
    const above = goodSpec.replace('- Company: the end', '- Company: \`SessionEnd.tsx\` plays it; the end')
    assert.ok(check('spec', above).some((f) => f.level === 'error' && f.what.startsWith('a technical detail above the decisions (')))
    for (const t of ['pnpm channels check', 'scripts/lib/channels.mjs', 'useSessionEnd hook', 'end_session column']) {
      assert.ok(check('spec', goodSpec.replace('one tap on a bowl', `one tap (${t}) on a bowl`)).some((f) => f.level === 'error' && /technical detail above/.test(f.what)), t)
    }
    const later = goodSpec.replace('Undo: revert the PR.', 'Undo: revert the PR (\`git revert\`).')
    const f = check('spec', later)
    assert.ok(passes(f))
    assert.ok(f.some((x) => x.level === 'warn' && x.what.startsWith('a technical detail in the summary')))
    // Below the hard stop it is allowed.
    assert.deepEqual(check('spec', goodSpec.replace('(two-way: a setting later)', '(two-way: \`glow\` setting later)')), [])
  })

  it('product names are words, not technical detail; anything above the decisions is scanned (review findings)', () => {
    const errs = (text) => check('spec', text).filter((f) => f.level === 'error').map((f) => f.what)
    for (const w of ['iPhone and macOS users', 'iOS developers', 'iPad owners', 'eBay sellers']) {
      assert.deepEqual(errs(goodSpec.replace('one tap on a bowl', `${w}: one tap on a bowl`)), [], w)
    }
    assert.ok(errs(goodSpec.replace('one tap on a bowl', 'useSessionEnd: one tap on a bowl')).some((w) => /technical detail above.*useSessionEnd/.test(w)))
    const howItWorks = goodSpec.replace('## Decide\n', '## How it works\nA \`mini-keeper\` cron runs \`node cli.mjs clean\` over ~/worktrees.\n\n## Decide\n')
    assert.ok(errs(howItWorks).some((w) => w.startsWith('a technical detail above the decisions')), errs(howItWorks).join('; '))
    const title = goodSpec.replace('# Spec: a singing bowl ends a session', '# Spec: \`pnpm channels check\` in src/channels/runner.ts')
    assert.ok(errs(title).some((w) => w.startsWith('a technical detail above the decisions')))
    assert.deepEqual(check('spec', goodSpec), [], 'the Change line is metadata, not technical detail')
  })

  it('a door call that contradicts the rule gets a note (review finding: platform accounts are one-way)', () => {
    const notes = (text) => check('spec', text).filter((f) => f.level === 'warn').map((f) => f.what)
    const business = goodSpec.replace('**One bowl sound or three to pick from?**', '**Switch the account to a Business account?**')
    assert.ok(notes(business).some((w) => /decision 1 is called a two-way door but names business account/i.test(w)), notes(business).join('; '))
    assert.ok(notes(goodSpec.replace('The bowl glows when sound is off', 'A bio that points at the link')).some((w) => /names bio/.test(w)))
    assert.deepEqual(notes(goodSpec.replace('The bowl glows when sound is off', 'A complete profile before the first post')), [], 'the word profile alone is not a profile change')
  })

  it('order: summary sections above the stop, Decided for you below, no one-way door decided for him', () => {
    const errs = (text) => check('spec', text).filter((f) => f.level === 'error').map((f) => f.what)
    const swapped = goodSpec.replace(/(## What it earns[\s\S]*?)(## Decide\n[\s\S]*?)(## Cost and risk)/, '$2$1$3')
    assert.ok(errs(swapped).some((w) => w.startsWith("the summary's sections are out of order")), errs(swapped).join('; '))
    const moved = goodSpec.replace(/## If you say nothing\nNothing is built; the task waits.\n\n---\n/, '---\n\n## If you say nothing\nNothing is built; the task waits.\n')
    assert.ok(errs(moved).includes('"## If you say nothing" is below the hard stop: it belongs in the summary'), errs(moved).join('; '))
    const oneWay = goodSpec.replace('(two-way: a setting later)', '(one-way door: a new table)')
    assert.ok(errs(oneWay).some((w) => w.startsWith('a one-way door under Decided for you')))
    assert.ok(check('spec', goodSpec.replace('The bowl glows when sound is off', 'The price is $4')).some((f) => f.level === 'warn' && /names price: if it cannot be undone/.test(f.what)))
    const long = goodSpec.replace('- The bowl glows when sound is off (two-way: a setting later).', `- ${'The bowl glows softly when sound is off. '.repeat(6)}`)
    assert.ok(check('spec', long).some((f) => f.level === 'warn' && f.what.startsWith('a line under Decided for you is')))
  })

  it('the summary: words counted without links and metadata, shown in Plannotator first', () => {
    assert.equal(wordCount('Product: x\nSee https://a.example/b **bold** \`c\`'), 3)
    const s = summaryOf(goodSpec)
    assert.equal(s.stopped, true)
    assert.ok(s.words > 80 && s.words < 160, String(s.words))
    assert.doesNotMatch(s.text, /Decided for you/)
    const doc = briefDoc({ kind: 'spec', key: 'MB-1', repo: 'maelstrom', product: 'tinybreath', line: 'a bowl', brief: goodSpec, links: [{ type: 'artifact', label: 'Design A', url: ART }] })
    assert.ok(doc.indexOf('## Ask') < doc.indexOf('Links:'), 'the summary comes before the links')
    assert.ok(doc.indexOf('## Decided for you') > doc.indexOf('Links:'))
    assert.equal(doc.match(/## Ask/g).length, 1, 'nothing is read twice')
    assert.doesNotMatch(memoSummary(goodSpec), /^# |Product:|Change:/m)
    assert.equal(memoSummary('# Spec: old\n\n## Why\nx\n'), '', 'an older brief has no summary')
  })

  it('a design row gets the summary first too (review finding)', () => {
    const list = [{ id: 'mb/4', state: 'blocked', kind: 'permission', stage: 'working', title: 't', msg: 'Design ready: the bowl' }]
    const details = { 'mb/4': { task: { id: 'MB-4', title: 't', stage: 'working', description: 'Design review: yes' } } }
    const [item] = collect({ board: memBoard({ list, details }), data: '/d', ...io({ '/d/tasks/mb/4/closing-note.md': goodSpec.replace('# Spec:', '# Design:') }), now: NOW })
    assert.equal(item.kind, 'design')
    assert.match(item.summary, /^## Ask/)
    assert.ok(briefDoc(item).indexOf('## Ask') < briefDoc(item).indexOf('Links:'))
  })

  it('the pane shows the summary first, above the links', () => {
    const list = [{ id: 'mb/3', state: 'blocked', kind: 'permission', stage: 'working', title: 't', msg: 'Spec ready for review: the bowl' }]
    const details = { 'mb/3': { task: { id: 'MB-3', title: 't', stage: 'working', description: '' } } }
    const [item] = collect({ board: memBoard({ list, details }), data: '/d', ...io({ '/d/tasks/mb/3/closing-note.md': goodSpec }), now: NOW })
    assert.match(item.summary, /^## Ask\nApprove the singing bowl/)
    const t = render({ items: [item], sel: 0, now: NOW }, 100, 80).map((l) => l.t).join('\n')
    assert.ok(t.indexOf(' Summary') > -1 && t.indexOf(' Summary') < t.indexOf(' Links'), t)
    assert.match(t, /Recommended: one, because/)
    assert.ok(t.indexOf('The bowl glows when sound is off') > t.indexOf(' Below the summary'), 'below the hard stop comes after')
    assert.equal(t.match(/Recommended: one, because/g).length, 1, 'nothing is read twice')
  })

  it('a pitch: the ask says ship, hold or cut; Cost and risk says how to undo', () => {
    const errs = (text) => check('result', text).filter((f) => f.level === 'error').map((f) => f.what)
    assert.ok(errs(goodPitch.replace('Ship it: small', 'Up to you: small')).includes('the ask does not say ship, hold or cut'))
    assert.ok(errs(goodPitch.replace('Undo: revert the PR.', 'Low.')).includes('Cost and risk does not say how to undo it'))
  })

  it('names each gap in a pitch: media, placeholders; an em dash is a note', () => {
    const bad = goodPitch.replace(`- Screenshot, phone: ${PHONE}\n`, '').replace(`- Video, the changed flow: ${VIDEO}\n`, '').replace('one tap on the bowl', 'one tap — <what the user gets>')
    const f = check('result', bad)
    const what = f.map((x) => x.what)
    assert.ok(what.some((w) => w.startsWith('no video link')), what.join('; '))
    assert.ok(what.includes('no phone screenshot (label it "phone")'))
    assert.ok(what.some((w) => w.startsWith('a placeholder is left')))
    assert.equal(f.find((x) => /em dash/.test(x.what))?.level, 'warn')
    const noUi = goodPitch.replace(/## See it[\s\S]*?## Distribution/, `## See it\nNo screen changes.\n- Pull request: ${PR}\n\n## Distribution`)
    assert.ok(passes(check('result', noUi)), 'no media needed when no screen changes')
  })

  it('"No screen changes." lifts the media check only as its own line under See it (review finding)', () => {
    const sneaky = goodPitch.replace(/## See it[\s\S]*?## Distribution/, `## See it\n- Pull request: ${PR}\n\n## Distribution`).replace('Undo: revert the PR.', 'No UI changes to the admin screens, only the end screen. Undo: revert the PR.')
    const what = check('result', sneaky).map((f) => f.what)
    assert.ok(what.some((w) => w.startsWith('no video link')), what.join('; '))
    assert.ok(what.includes('no desktop screenshot (label it "desktop")'))
    assert.ok(what.includes('no phone screenshot (label it "phone")'))
    assert.ok(!passes(check('result', sneaky)))
    const onward = goodPitch.replace(/## See it[\s\S]*?## Distribution/, `## See it\nNo UI changes to the admin screens, only the end screen.\n- Pull request: ${PR}\n\n## Distribution`)
    assert.ok(!passes(check('result', onward)))
    const elsewhere = goodPitch.replace(/## See it[\s\S]*?## Distribution/, `## See it\n- Pull request: ${PR}\n\n## Distribution\nNo screen changes.`)
    assert.ok(!passes(check('result', elsewhere)))
    const spec = goodSpec.replace(`- Design A, one bowl: ${ART}`, '- later').replace('Nothing is built; the task waits.', 'No screen changes.')
    assert.ok(check('spec', spec).some((f) => f.what.startsWith('no design artifact link')))
  })

  it('the pane shows what a pitch still lacks', () => {
    const list = [{ id: 'mb/2', state: 'blocked', kind: 'permission', stage: 'working', title: 't', msg: 'Result ready for review: the bowl ships' }]
    const details = { 'mb/2': { task: { id: 'MB-2', title: 't', stage: 'working', description: '' } } }
    const [item] = collect({ board: memBoard({ list, details }), data: '/d', ...io({ '/d/tasks/mb/2/closing-note.md': '# Result: x\n\n## See it\n- nothing\n' }), now: NOW })
    const t = render({ items: [item], sel: 0, now: NOW }, 100, 40).map((l) => l.t).join('\n')
    assert.match(t, /Not complete: no "## Ask" section/)
  })

  it('the CLI: exit 1 with the gaps, exit 0 on a complete pitch, the kind from the title', (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'review-check-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'good.md'), goodPitch)
    writeFileSync(join(dir, 'bad.md'), '# Spec: x\n')
    const ok = spawnSync(process.execPath, [KIT, 'review', 'check', join(dir, 'good.md')], { encoding: 'utf8' })
    assert.equal(ok.status, 0, ok.stdout + ok.stderr)
    assert.match(ok.stdout, /ok: the pitch has what the owner needs/)
    const no = spawnSync(process.execPath, [KIT, 'review', 'check', join(dir, 'bad.md')], { encoding: 'utf8' })
    assert.equal(no.status, 1)
    assert.match(no.stdout, /missing {2}no "## Ask" section/)
    assert.match(ok.stdout, /summary {2}\d+ of 300 words above the hard stop/)
  })
})

describe('the rules, the skills and the README name the same reports', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
  it('spec: marker, report, OpenSpec as a devDependency, archive', () => {
    for (const f of ['rules/spec-review.md', 'skills/spec/SKILL.md', 'skills/dev-loop/SKILL.md']) {
      assert.match(read(f), /Spec review: yes/, f)
      assert.match(read(f), /Spec ready for review/, f)
    }
    assert.match(read('rules/spec-review.md'), /--msg "Spec ready for review: <one line>"/)
    assert.match(read('rules/spec-review.md'), /agent-kit\.mjs spec archive <name>/)
    assert.match(read('skills/spec/SKILL.md'), /-D -E @fission-ai\/openspec@/)
    assert.doesNotMatch(read('skills/spec/SKILL.md') + read('rules/spec-review.md'), /^\s*curl [^\n]*\|\s*(?:ba)?sh/m, 'never an installer piped to a shell')
  })
  it('result: no report by hand, media, screenshots at both widths, brand accounts only', () => {
    for (const f of ['rules/result-review.md', 'skills/result-pitch/SKILL.md']) {
      assert.match(read(f), /Result ready/, f)
      assert.doesNotMatch(read(f), /--msg "Result ready/, f)
      assert.match(read(f), /1440/, f)
      assert.match(read(f), /390/, f)
      assert.match(read(f), /review\.media/, f)
    }
    assert.match(read('skills/distribution-reuse/SKILL.md'), /Never as the owner/)
  })
  it('the README lists the rules and the skills, and no rule or skill has an em dash', () => {
    const readme = read('README.md')
    for (const f of ['rules/decision-memo.md', 'rules/spec-review.md', 'rules/result-review.md']) assert.match(readme, new RegExp(`\\[\`${f.replace('.', '\\.')}\`\\]\\(${f.replace('.', '\\.')}\\)`))
    for (const s of ['`spec`', '`result-pitch`', '`distribution-reuse`']) assert.ok(readme.includes(s), s)
    for (const f of ['rules/decision-memo.md', 'templates/spec-brief.md', 'templates/result-pitch.md', 'rules/spec-review.md', 'rules/result-review.md', 'skills/spec/SKILL.md', 'skills/result-pitch/SKILL.md', 'skills/distribution-reuse/SKILL.md']) assert.doesNotMatch(read(f), /—/, f)
  })
})

describe('the decision memo: rule, templates, skills agree', async () => {
  const { SECTIONS, SUMMARY_WORDS, check } = await import('../src/lib/review-check.mjs')
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
  it('each template has the sections the check needs, in order, with the hard stop between', () => {
    for (const [kind, file] of [['spec', 'templates/spec-brief.md'], ['result', 'templates/result-pitch.md']]) {
      const t = read(file)
      const at = SECTIONS[kind].map((n) => t.indexOf(`## ${n}`))
      assert.ok(at.every((v, i) => v !== -1 && (!i || v > at[i - 1])), `${file}: ${at}`)
      assert.ok(t.indexOf('\n---\n') > t.indexOf('## If you say nothing') && t.indexOf('\n---\n') < t.indexOf('## Decided for you'), file)
      // Only placeholders stand between the template and a passing memo.
      assert.ok(check(kind, t).filter((f) => f.level === 'error').every((f) => /placeholder|shortened|no video|screenshot|no design|Change: openspec|names no number/.test(f.what)), check(kind, t).map((f) => f.what).join('; '))
    }
  })
  it('the rule, the skills and the OpenSpec config name the same limit and doors', () => {
    for (const f of ['rules/decision-memo.md', 'skills/spec/SKILL.md', 'skills/result-pitch/SKILL.md', 'rules/spec-review.md', 'rules/result-review.md']) {
      assert.match(read(f), new RegExp(`\\b${SUMMARY_WORDS} words`), f)
      if (f !== 'rules/decision-memo.md') assert.match(read(f), /decision-memo\.md/, f)
    }
    assert.match(read('templates/openspec/config.yaml'), /one-way door/)
    assert.match(read('rules/decision-memo.md'), /## 3\. The guardrails[\s\S]*\*\*Gaps\*\*/)
  })
})

describe('shots.mjs', async () => {
  const { nameOf, parseArgs, VIEWPORTS } = await import('../skills/result-pitch/scripts/shots.mjs')
  it('names a file per path and takes desktop and phone widths', () => {
    assert.equal(nameOf('/'), 'home')
    assert.equal(nameOf('/settings/sound?x=1'), 'settings-sound')
    assert.equal(VIEWPORTS.desktop.viewport.width, 1440)
    assert.equal(VIEWPORTS.phone.viewport.width, 390)
    assert.deepEqual(parseArgs(['--base=http://x', '/a']).paths, ['/a'])
    assert.equal(parseArgs([]).out, 'shots')
  })
})
