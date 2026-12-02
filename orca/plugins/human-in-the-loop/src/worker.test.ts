// Runs the worker's activate over a mock host with a fake agent-kit, so no board or GitHub is read.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { applyHq } from './config'
import { orcaPrompt, orcaRows } from './orca-rows'
import { boardRows, linksIn, order, toRows } from './rows'
import { activateWith, type Run } from './worker'

// What agent-kit orca install writes for this company; the plugin reads the owner and the ref prefix from it.
applyHq({
  owner: 'Christoph',
  refPrefix: { maelstrom: 'MB' },
  stages: { command: ['scripts/loop.mjs', 'stages', '--json', '--no-scan'] },
})

const LIST = {
  items: [
    {
      id: 'maelstrom/671',
      ref: 'MB-671 #779',
      kind: 'result',
      product: 'ops',
      line: 'the loop is built',
      summary: '## Ask\nShip it.',
      links: [{ url: 'https://github.com/biering/maelstrom/pull/779', label: 'Pull request' }],
      prUrl: 'https://github.com/biering/maelstrom/pull/779',
      at: 10,
    },
    {
      id: 'pr:leverageimmo/leverage#1866',
      key: 'leverage#1866',
      ref: '#1866',
      kind: 'pr',
      repo: 'leverage',
      title: 'fix: check Access',
      url: 'https://github.com/x/leverage/pull/1866',
      why: ['new dependency: jose'],
      ci: 'passing',
      at: 5,
    },
  ],
  errors: [],
}

const BOARD = [
  {
    id: 'maelstrom/600',
    state: 'blocked',
    kind: 'question',
    stage: 'asks',
    title: 'You: agentsgym go-live steps',
    msg: 'step 1 is one word',
  },
  {
    id: 'maelstrom/420',
    state: 'idle',
    stage: 'todo',
    title: 'You: post the Reddit replies',
    msg: '',
  },
  {
    id: 'maelstrom/638',
    state: 'done',
    stage: 'done',
    title: 'You: submit on Product Hunt',
    msg: '',
  },
  {
    id: 'maelstrom/427',
    state: 'blocked',
    kind: 'auth',
    stage: 'asks',
    title: 'chore: sandbox licence',
    msg: 'needs a login',
  },
  {
    id: 'maelstrom/671',
    state: 'blocked',
    kind: 'permission',
    stage: 'asks',
    title: 'docs(ops): loop',
    msg: '',
  },
  { id: 'maelstrom/700', state: 'working', stage: 'working', title: 'feat: something', msg: '' },
]

function fakeKit(calls: string[][]): Run {
  return async (file, args) => {
    if (file.endsWith('herdr-projects')) return JSON.stringify(BOARD)
    if (file === '/bin/cat') return JSON.stringify({ description: 'Step 1. Do it.', at: 7 })
    calls.push(args.slice(1))
    if (args[2] === 'list') return JSON.stringify(LIST)
    return 'MB-671: approved.\n'
  }
}

// Orca's CLI with no task waiting for him.
const orcaEmpty = (args: string[]) =>
  JSON.stringify({ ok: true, result: args[0] === 'repo' ? { repos: [] } : { worktrees: [] } })

function activate(run: Run) {
  const wrapped: Run = (f, a, c, ms) =>
    f.endsWith('/orca') ? Promise.resolve(orcaEmpty(a)) : run(f, a, c, ms)
  return { default: (orca: Parameters<typeof activateWith>[0]) => activateWith(orca, wrapped) }
}

test('reads the review list once and keeps it', async () => {
  const calls: string[][] = []
  const host = mockHost({ settings: { repoPath: '/repo', nodePath: '/node' } })
  const worker = await mountWorker(activate(fakeKit(calls)), { host })
  // Nothing cached yet: the answer is empty at once and the read runs behind it.
  const cold = await worker.request('review.list', {})
  assert.equal(cold.rows.length, 0)
  const first = await worker.request('review.list', { fresh: true })
  // 2 review rows, You: 600 and 420, the auth ask 427; 671 is the review list's, 638 is done.
  assert.equal(first.rows.length, 5)
  assert.equal(first.rows.find((r) => r.id === 'maelstrom/671')?.canApprove, true)
  assert.equal(first.rows.find((r) => r.id === 'pr:leverageimmo/leverage#1866')?.group, 'approve')
  assert.equal(first.rows.find((r) => r.id === 'task:maelstrom/600')?.summary, 'Step 1. Do it.')
  assert.equal(first.error, '')
  // Cached: a plain read answers from the cache and does not run agent-kit again.
  const warm = await worker.request('review.list', {})
  assert.equal(warm.rows.length, 5)
  const lists = calls.filter((c) => c[1] === 'list').length
  assert.ok(lists >= 1 && lists <= 2)
  await worker.request('review.list', { fresh: true })
  assert.equal(calls.filter((c) => c[1] === 'list').length, lists + 1)
  await worker.deactivate()
})

test('a failed read keeps the last rows and says why', async () => {
  let fail = false
  const run: Run = async (f, args) => {
    if (f.endsWith('herdr-projects')) return '[]'
    if (fail) throw new Error('gh: not logged in')
    return args[2] === 'list' ? JSON.stringify(LIST) : ''
  }
  const worker = await mountWorker(activate(run), { host: mockHost({}) })
  await worker.request('review.list', { fresh: true })
  fail = true
  const snap = await worker.request('review.list', { fresh: true })
  assert.equal(snap.rows.length, 2)
  assert.equal(snap.error, 'gh: not logged in')
  await worker.deactivate()
})

test('send back refuses empty words and passes the text as one argument', async () => {
  const calls: string[][] = []
  const worker = await mountWorker(activate(fakeKit(calls)), { host: mockHost({}) })
  const empty = await worker.request('review.back', { id: 'maelstrom/671', text: '  ' })
  assert.equal(empty.ok, false)
  const sent = await worker.request('review.back', {
    id: 'maelstrom/671',
    text: 'shorter ask; one screen',
  })
  assert.equal(sent.ok, true)
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(
    calls.find((c) => c[1] === 'back'),
    ['review', 'back', 'maelstrom/671', 'shorter ask; one screen'],
  )
  await worker.deactivate()
})

test('rows: PRs are approved on GitHub, the gate reason is the why', () => {
  const rows = toRows(LIST)
  assert.equal(rows[1].canApprove, false)
  assert.equal(rows[1].group, 'approve')
  assert.match(rows[1].why, /new dependency: jose/)
  assert.equal(rows[1].links[0].url, 'https://github.com/x/leverage/pull/1866')
  assert.deepEqual(toRows(null), [])
})

test('board rows: You: tasks to do, asks to decide, auth to do, done and review ones left out', () => {
  const rows = boardRows(BOARD, new Set(['maelstrom/671']))
  assert.deepEqual(
    rows.map((r) => [r.task, r.group]),
    [
      ['maelstrom/600', 'do'],
      ['maelstrom/420', 'do'],
      ['maelstrom/427', 'do'],
    ],
  )
  const yes = boardRows(
    [{ id: 'maelstrom/9', state: 'idle', stage: 'todo', title: 'You: yes to the launch' }],
    new Set(),
  )
  assert.equal(yes[0].group, 'decide')
  const perm = boardRows(
    [{ id: 'maelstrom/8', state: 'blocked', kind: 'permission', stage: 'asks', title: 'x' }],
    new Set(),
  )
  assert.equal(perm[0].group, 'approve')
})

test('order: what unblocks most first, then the oldest', () => {
  const rows = order([
    ...toRows(LIST),
    ...boardRows(
      [{ id: 'maelstrom/3', state: 'idle', stage: 'todo', title: 'You: launch the ads', at: 1 }],
      new Set(),
    ),
  ])
  assert.equal(rows[0].kind, 'result')
  assert.ok(rows[0].rank > rows[rows.length - 1].rank)
})

test('done on a You: task reports it done on the board and writes the CEO inbox line', async () => {
  const calls: string[][] = []
  const lines: { f: string; l: string }[] = []
  const run: Run = async (f, args) => {
    if (f.endsWith('herdr-projects')) {
      calls.push(args)
      return args[0] === 'list' ? '[]' : ''
    }
    return JSON.stringify(LIST)
  }
  const worker = await mountWorker(
    {
      default: (o: Parameters<typeof activateWith>[0]) =>
        activateWith(
          o,
          run,
          async (f, l) => void lines.push({ f, l }),
          () => new Date('2026-12-01T10:00:00.123Z'),
        ),
    },
    { host: mockHost({ settings: { boardPath: '/board' } }) },
  )
  const r = await worker.request('task.done', {
    task: 'maelstrom/600',
    kind: 'you',
    title: 'go-live',
    text: 'schema applied',
  })
  assert.equal(r.ok, true)
  assert.deepEqual(calls[0], [
    'report',
    'maelstrom/600',
    '--state',
    'done',
    '--msg',
    'Christoph did it (Orca): schema applied',
  ])
  assert.equal(lines[0].f, '/board/ceo-inbox.jsonl')
  const row = JSON.parse(lines[0].l)
  assert.equal(row.event, 'done')
  assert.equal(row.id, 'maelstrom/600')
  assert.equal(row.at, '2026-12-01T10:00:00Z')
  assert.equal(
    (await worker.request('task.done', { task: 'x; rm', kind: 'you', title: '' })).ok,
    false,
  )
  await worker.deactivate()
})

test('feedback: a You: task goes to the CEO inbox, an ask to the agent with tell', async () => {
  const calls: string[][] = []
  const lines: string[] = []
  const run: Run = async (_f, args) => {
    calls.push(args)
    return args[0] === 'list' ? '[]' : ''
  }
  const worker = await mountWorker(
    {
      default: (o: Parameters<typeof activateWith>[0]) =>
        activateWith(o, run, async (_f, l) => void lines.push(l)),
    },
    { host: mockHost({}) },
  )
  assert.equal(
    (
      await worker.request('task.feedback', {
        task: 'maelstrom/600',
        kind: 'you',
        title: 't',
        text: ' ',
      })
    ).ok,
    false,
  )
  await worker.request('task.feedback', {
    task: 'maelstrom/600',
    kind: 'you',
    title: 't',
    text: 'use the other account',
  })
  assert.match(lines[0], /"event":"feedback"/)
  assert.equal(calls.filter((c) => c[0] === 'tell').length, 0)
  await worker.request('task.feedback', {
    task: 'maelstrom/427',
    kind: 'ask',
    title: 't',
    text: 'here is the login',
  })
  assert.deepEqual(
    calls.find((c) => c[0] === 'tell'),
    ['tell', 'maelstrom/427', 'Christoph: here is the login'],
  )
  await worker.deactivate()
})

test('links in a task description become the row links, once each, without trailing dots', () => {
  const rows = boardRows(
    [
      {
        id: 'maelstrom/5',
        state: 'idle',
        stage: 'todo',
        title: 'You: set up',
        description:
          'Open https://ads.x.com/home. Then https://ads.x.com/home and (https://example.org/a).',
      },
    ],
    new Set(),
  )
  assert.deepEqual(
    rows[0].links.map((l) => l.url),
    ['https://ads.x.com/home', 'https://example.org/a'],
  )
  assert.deepEqual(linksIn('no links'), [])
})

test('with an ssh host every command runs there, quoted, and the inbox line is appended there', async () => {
  const calls: { f: string; a: string[] }[] = []
  const run: Run = async (f, a) => {
    calls.push({ f, a })
    return f === '/usr/bin/ssh' && a[a.length - 1].includes('herdr-projects') ? '[]' : ''
  }
  const host = mockHost({
    settings: { sshHost: 'lucy@mini', boardPath: '/b', repoPath: '/r', nodePath: '/n' },
  })
  const worker = await mountWorker(activate(run), { host })
  await worker.request('task.done', {
    task: 'maelstrom/5',
    kind: 'you',
    title: "You: it's set",
    text: "it's done",
  })
  assert.ok(calls.length >= 2 && calls.every((c) => c.f === '/usr/bin/ssh'))
  assert.ok(calls.every((c) => c.a[c.a.length - 1].startsWith("PATH='/opt/homebrew/bin:")), 'Homebrew is on the remote PATH')
  const report = calls.find((c) => c.a[c.a.length - 1].includes('report'))
  assert.match(
    report?.a.at(-1) ?? '',
    /cd '\/b' && '\/b\/bin\/herdr-projects' 'report' 'maelstrom\/5'/,
  )
  assert.match(report?.a.at(-1) ?? '', /it'\\''s done/)
  assert.deepEqual(report?.a.slice(0, 7), [
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'StrictHostKeyChecking=accept-new',
    'lucy@mini',
  ])
  await worker.deactivate()
})

const GATED = {
  items: [
    {
      ...LIST.items[0],
      github: 'maelstrom#779',
      pr: {
        kind: 'pr',
        key: 'maelstrom#779',
        url: 'https://github.com/biering/maelstrom/pull/779',
      },
    },
  ],
  errors: [],
}

test('a result whose PR waits on GitHub: GitHub first, the board approve is not run', async () => {
  const rows = toRows(GATED)
  assert.deepEqual(rows[0].github, {
    key: 'maelstrom#779',
    url: 'https://github.com/biering/maelstrom/pull/779',
  })
  assert.equal(toRows(LIST)[0].github, null)
  const calls: string[][] = []
  const run: Run = async (f, args) => {
    if (f.endsWith('herdr-projects')) return '[]'
    calls.push(args.slice(1))
    return args[2] === 'list' ? JSON.stringify(GATED) : 'approved'
  }
  const worker = await mountWorker(activate(run), { host: mockHost({}) })
  await worker.request('review.list', { fresh: true })
  const r = await worker.request('review.approve', { id: 'maelstrom/671' })
  assert.equal(r.ok, false)
  assert.match(r.message, /maelstrom#779 on GitHub first/)
  await new Promise((res) => setTimeout(res, 10))
  assert.equal(calls.filter((c) => c[1] === 'approve').length, 0)
  await worker.deactivate()
})

const WORKTREES = [
  {
    path: '/r/maelstrom',
    isMainWorktree: true,
    comment: 'Result: no',
    workspaceStatus: 'in-review',
  },
  {
    path: '/o/maelstrom/fix-qr-cors',
    displayName: 'fix-qr-cors',
    repoId: 'R1',
    comment: 'Result: CORS preflight answered',
    workspaceStatus: 'in-review',
    linkedPR: 812,
    lastActivityAt: 7,
  },
  {
    path: '/o/maelstrom/spec-x',
    displayName: 'spec-x',
    repoId: 'R1',
    comment: 'Spec: new pricing',
    workspaceStatus: 'in-review',
  },
  {
    path: '/o/maelstrom/ask',
    displayName: 'ask',
    repoId: 'R1',
    comment: 'Needs you: which account?',
    workspaceStatus: 'todo',
  },
  {
    path: '/o/maelstrom/busy',
    displayName: 'busy',
    repoId: 'R1',
    comment: 'Result: later',
    workspaceStatus: 'in-progress',
  },
]
const REPOS = [{ id: 'R1', gitRemoteIdentity: { canonicalKey: 'github.com/biering/maelstrom' } }]

test('Orca tasks that ask for him become rows; the rest stay out', () => {
  const rows = orcaRows(WORKTREES, REPOS, { 'fix-qr-cors': { text: '## Ask\nShip it.', at: 9 } })
  assert.deepEqual(
    rows.map((r) => [r.id, r.kind, r.canApprove]),
    [
      ['orca:/o/maelstrom/fix-qr-cors', 'result', true],
      ['orca:/o/maelstrom/spec-x', 'spec', true],
      ['orca:/o/maelstrom/ask', 'question', false],
    ],
  )
  assert.equal(rows[0].ref, 'fix-qr-cors #812')
  assert.equal(rows[0].summary, '## Ask\nShip it.')
  assert.equal(rows[0].links[0].url, 'https://github.com/biering/maelstrom/pull/812')
  assert.equal(rows[0].github, null)
  // Its PR also waits for his GitHub approval: GitHub first, as for a board result.
  const pr = toRows({
    items: [
      {
        id: 'pr:biering/maelstrom#812',
        key: 'maelstrom#812',
        kind: 'pr',
        url: 'https://github.com/biering/maelstrom/pull/812',
      },
    ],
  })
  assert.equal(orcaRows(WORKTREES, REPOS, {}, pr)[0].github?.key, 'maelstrom#812')
})

test('approve on an Orca row starts its agent with the decision, never the board approve', async () => {
  const kit: string[][] = []
  const orcaCalls: string[][] = []
  const run: Run = async (f, args) => {
    if (f.endsWith('orca')) {
      orcaCalls.push(args)
      if (args[0] === 'repo') return JSON.stringify({ ok: true, result: { repos: REPOS } })
      if (args[0] === 'worktree' && args[1] === 'list')
        return JSON.stringify({ ok: true, result: { worktrees: WORKTREES } })
      return JSON.stringify({ ok: true, result: {} })
    }
    if (f.endsWith('herdr-projects')) return '[]'
    kit.push(args.slice(1))
    return JSON.stringify({ items: [], errors: [] })
  }
  const notes = async () => ({ 'spec-x': { text: '## Ask\nApprove the spec.', at: 1 } })
  const worker = await mountWorker(
    {
      default: (orca: Parameters<typeof activateWith>[0]) =>
        activateWith(orca, run, undefined, undefined, false, notes),
    },
    { host: mockHost({}) },
  )
  const snap = await worker.request('review.list', { fresh: true })
  assert.equal(snap.rows.length, 3)
  assert.equal(
    snap.rows.find((r) => r.id === 'orca:/o/maelstrom/spec-x')?.summary,
    '## Ask\nApprove the spec.',
  )
  const r = await worker.request('review.approve', { id: 'orca:/o/maelstrom/spec-x' })
  assert.equal(r.ok, true)
  await new Promise((res) => setTimeout(res, 20))
  const launch = orcaCalls.find((c) => c[0] === 'agent')
  assert.ok(launch)
  assert.deepEqual(launch?.slice(0, 6), [
    'agent',
    'launch',
    '--worktree',
    'path:/o/maelstrom/spec-x',
    '--agent',
    'claude',
  ])
  assert.match(launch?.[7] ?? '', /approved the spec \(spec-x\): build it/)
  assert.ok(
    orcaCalls.some((c) => c[0] === 'worktree' && c[1] === 'set' && c.includes('in-progress')),
  )
  assert.equal(kit.filter((c) => c[1] === 'approve').length, 0)
  await worker.deactivate()
})

test('a You: task that asks go or no, or to pick the look, is a decision', () => {
  const rows = boardRows(
    [
      {
        id: 'maelstrom/691',
        state: 'idle',
        stage: 'todo',
        title: 'You: Tinybreath build 19 on your iPhone, go or no (5 min)',
      },
      {
        id: 'maelstrom/418',
        state: 'idle',
        stage: 'todo',
        title: 'You: Unlockhours go-live: pick the look, 2 commands',
      },
      {
        id: 'maelstrom/458',
        state: 'idle',
        stage: 'todo',
        title: 'You: Wavedance YouTube API and X handle (20 min)',
      },
    ],
    new Set(),
  )
  assert.deepEqual(
    rows.map((r) => r.group),
    ['decide', 'decide', 'do'],
  )
})

test('stages, the open/close log and the last-looked mark', async () => {
  const board: unknown[] = BOARD
  const run: Run = async (f, args) => {
    if (f.endsWith('herdr-projects')) return JSON.stringify(board)
    if (f === '/bin/cat') return JSON.stringify({ description: '', at: 7 })
    if (args[0].endsWith('loop.mjs'))
      return JSON.stringify([{ product: 'ops', stage: 'launch', blocker: 'visits' }])
    return args[2] === 'list' ? JSON.stringify(LIST) : ''
  }
  const worker = await mountWorker(activate(run), {
    host: mockHost({ settings: { repoPath: '/repo', nodePath: '/node' } }),
  })
  const first = await worker.request('review.list', { fresh: true })
  assert.deepEqual(first.stages, [{ product: 'ops', stage: 'launch', blocker: 'visits' }])
  assert.equal(first.rows.find((r) => r.id === 'maelstrom/671')?.stage, 'launch')
  assert.equal(first.results?.length, 0)
  const mark = first.looked ?? 0
  assert.ok(mark > 0)
  // The PR row leaves the list: its entry closes and shows in Results.
  await new Promise((r) => setTimeout(r, 5))
  LIST.items.pop()
  const second = await worker.request('review.list', { fresh: true })
  assert.equal(second.results?.length, 1)
  assert.equal(second.results?.[0].ref, '#1866')
  assert.ok((second.hours ?? []).reduce((a, b) => a + b, 0) >= 5)
  // Looking moves the mark: nothing is new after it.
  await new Promise((r) => setTimeout(r, 5))
  await worker.request('looked.mark', {})
  // What the panel does after the mark: a plain read answers from the cache and must not bring the old results back.
  const cached = await worker.request('review.list', {})
  assert.equal(cached.results?.length, 0)
  const third = await worker.request('review.list', { fresh: true })
  assert.equal(third.results?.length, 0)
  assert.ok((third.looked ?? 0) > mark)
  await worker.deactivate()
})

test('without an HQ config the prompts and refs stay neutral', async () => {
  const { COMPANY } = await import('./config')
  const before = { owner: COMPANY.owner, prefix: COMPANY.refPrefix }
  COMPANY.owner = 'the owner'
  COMPANY.refPrefix = {}
  try {
    assert.equal(boardRows([{ id: 'acme/9', state: 'idle', stage: 'todo', title: 'You: pick' }], new Set())[0].ref, 'acme/9')
    assert.match(orcaPrompt({ kind: 'spec', ref: 'x' }, 'approve'), /^the owner approved the spec/)
  } finally {
    COMPANY.owner = before.owner
    COMPANY.refPrefix = before.prefix
  }
})
