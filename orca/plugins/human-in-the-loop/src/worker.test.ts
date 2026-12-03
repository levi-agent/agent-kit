// Runs the worker's activate over a mock host with a fake agent-kit, so no board or GitHub is read.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { applyHq } from './config'
import { orcaPrompt, orcaRows } from './orca-rows'
import { actionOf, askLine, boardRows, linksIn, order, toRows } from './rows'
import { activateWith, type Run } from './worker'

// The tests never read this Mac's own HQ config: they hand in what it says.
process.env.ORCA_HQ_CONFIG = join(tmpdir(), 'hitl-test-no-hq-config', 'config.json')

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

// The board's facts (facts.ts): none, unless a test hands some in.
const NO_BOARD_FACTS = JSON.stringify({ v: 1, tasks: [], inbox: [] })

function activate(run: Run, boardFacts = NO_BOARD_FACTS, ps: unknown[] = []) {
  const wrapped: Run = (f, a, c, ms) =>
    f.endsWith('/orca')
      ? Promise.resolve(a[1] === 'ps' ? JSON.stringify({ ok: true, result: { worktrees: ps } }) : orcaEmpty(a))
      : a[0] === '-e'
        ? Promise.resolve(boardFacts)
        : run(f, a, c, ms)
  return {
    default: (orca: Parameters<typeof activateWith>[0]) =>
      // No theme of this machine in a test.
      activateWith(orca, wrapped, undefined, undefined, false, undefined, async () => TONES),
  }
}
const TONES = { dark: { warn: '#eacc56', blue: '#6db0f4' }, light: { warn: '#7a5800', blue: '#1d5fa8' } }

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

test('answer: a You: task gets his words in its description and a CEO inbox line, an ask a tell', async () => {
  const calls: string[][] = []
  const lines: string[] = []
  const run: Run = async (f, args) => {
    if (f === '/bin/cat') return JSON.stringify({ description: 'You: clicks\n\nAsk: 4 clicks.' })
    calls.push(args)
    return args[0] === 'list' ? '[]' : ''
  }
  const worker = await mountWorker(
    {
      default: (o: Parameters<typeof activateWith>[0]) =>
        activateWith(o, run, async (_f, l) => void lines.push(l), () => new Date('2026-12-03T09:00:00Z')),
    },
    { host: mockHost({ settings: { boardPath: '/board' } }) },
  )
  const answer = (task: string, kind: 'you' | 'ask', text: string) =>
    worker.request('task.answer', { task, kind, title: 't', text })
  assert.equal((await answer('maelstrom/490', 'you', ' ')).ok, false)
  assert.equal((await answer('x; rm', 'you', 'hi')).ok, false)
  const r = await answer('maelstrom/490', 'you', 'skipped part C')
  assert.equal(r.ok, true)
  assert.deepEqual(
    calls.find((c) => c[0] === 'describe'),
    [
      'describe',
      'maelstrom/490',
      'You: clicks\n\nAsk: 4 clicks.\n\nAnswer from Christoph (2026-12-03, Orca): skipped part C',
    ],
  )
  assert.match(lines[0], /"event":"feedback"/)
  assert.match(lines[0], /answered/)
  assert.equal(calls.filter((c) => c[0] === 'tell' || c[0] === 'report').length, 0)
  await answer('maelstrom/427', 'ask', 'here is the login')
  assert.deepEqual(
    calls.find((c) => c[0] === 'tell'),
    ['tell', 'maelstrom/427', 'Christoph: here is the login'],
  )
  await worker.deactivate()
})

test('answer on a You: task whose description cannot be read writes nothing', async () => {
  const calls: string[][] = []
  const run: Run = async (f, args) => {
    if (f === '/bin/cat') throw new Error('No such file')
    calls.push(args)
    return '[]'
  }
  const worker = await mountWorker(
    { default: (o: Parameters<typeof activateWith>[0]) => activateWith(o, run, async () => {}) },
    { host: mockHost({}) },
  )
  const r = await worker.request('task.answer', { task: 'maelstrom/490', kind: 'you', title: 't', text: 'x' })
  assert.equal(r.ok, false)
  assert.equal(calls.filter((c) => c[0] === 'describe').length, 0)
  await worker.deactivate()
})

// MB-490 as the board and the review list showed it on 2026-12-03: a You: task blocked with kind question.
const MB490_DESC = [
  'You: Search Console: request indexing for 4 wave.dance pages',
  '',
  'Ask: 4 Request indexing clicks for wave.dance (3 minutes). Mark done, or write which part you skipped.',
  '',
  'Why it matters: 8 of 9 pages are not indexed.',
  '1. https://search.google.com/search-console/inspect?resource_id=sc-domain%3Awave.dance&id=https%3A%2F%2Fwave.dance%2Ffree-live-wallpaper-mac%2F',
  '2. https://search.google.com/search-console/inspect?resource_id=sc-domain%3Awave.dance&id=https%3A%2F%2Fwave.dance%2Flive-wallpaper-mac%2F',
  'In https://search.google.com/search-console : Add property.',
].join('\n')
const MB490_BOARD = {
  id: 'maelstrom/490',
  state: 'blocked',
  kind: 'question',
  title: 'You: 3 console clicks: Validate fix, PerplexityBot, 4…',
  msg: '3 min: Request indexing for 4 wave.dance pages (links inside)',
  stage: 'asks',
  description: MB490_DESC,
}
const MB490_NEEDS = {
  id: 'maelstrom/490',
  key: 'MB-490',
  repo: 'maelstrom',
  kind: 'needs',
  asks: true,
  title: MB490_BOARD.title,
  description: MB490_DESC,
  line: MB490_BOARD.msg,
  why: [`asks you: ${MB490_BOARD.msg}`],
  summary: '',
  links: [],
  at: 20,
}

test('MB-490, a You: task blocked with a question, is a do-item: its Ask line, its links, no approve', () => {
  const [row] = boardRows([MB490_BOARD], new Set())
  assert.equal(row.kind, 'you')
  assert.equal(row.group, 'do')
  assert.equal(row.canApprove, false)
  assert.equal(row.unblocks, 'Lets the CEO carry on with the next step')
  assert.equal(row.ask, '4 Request indexing clicks for wave.dance (3 minutes). Mark done, or write which part you skipped.')
  assert.equal(row.line, '3 console clicks: Validate fix, PerplexityBot, 4…')
  assert.deepEqual(
    row.links.map((l) => l.label),
    ['search.google.com · free-live-wallpaper-mac', 'search.google.com · live-wallpaper-mac', 'search.google.com · search-console'],
  )
  // The review list's own row for it (kind needs) is no approve either, and reads the same.
  const [needs] = toRows({ items: [MB490_NEEDS] })
  assert.equal(needs.kind, 'you')
  assert.equal(needs.group, 'do')
  assert.equal(needs.canApprove, false)
  assert.equal(needs.task, 'maelstrom/490')
  assert.equal(needs.ask, row.ask)
  assert.equal(/Merges|frees its agent/.test(needs.unblocks), false)
  assert.equal(needs.links.length, 3)
})

test("needs rows: an agent's question, permission and login keep their kind; none is approved here", () => {
  const rows = toRows({
    items: [
      { ...MB490_NEEDS, id: 'maelstrom/1', title: 'fix: x', app: 'claude', why: ['asks you: which one'] },
      { ...MB490_NEEDS, id: 'maelstrom/2', title: 'chore: y', why: ['needs your OK: delete branches'] },
      { ...MB490_NEEDS, id: 'maelstrom/3', title: 'fix: z', why: ['needs a login or a key from you: the key'] },
      { ...MB490_NEEDS, id: 'maelstrom/4', title: 'You: post replies', app: 'claude', why: ['asks you: post'] },
    ],
  })
  assert.deepEqual(
    rows.map((r) => [r.kind, r.group, r.canApprove]),
    [
      ['ask', 'decide', false],
      ['permission', 'approve', false],
      ['auth', 'do', false],
      ['ask', 'decide', false],
    ],
  )
})

test('board rows: each kind of ask, and a You: task an agent works on is that agent\'s ask', () => {
  const rows = boardRows(
    [
      { id: 'm/1', state: 'blocked', kind: 'question', stage: 'asks', title: 'fix: a', app: 'claude' },
      { id: 'm/2', state: 'blocked', kind: 'permission', stage: 'asks', title: 'fix: b', app: 'claude' },
      { id: 'm/3', state: 'blocked', kind: 'auth', stage: 'asks', title: 'fix: c', app: 'claude' },
      { id: 'm/4', state: 'blocked', kind: 'question', stage: 'asks', title: 'You: post 5 replies', app: 'claude' },
      { id: 'm/5', state: 'working', stage: 'working', title: 'You: an agent at work', app: 'claude' },
      { id: 'm/6', state: 'idle', stage: 'todo', title: 'You: renew the token', description: 'no ask line' },
    ],
    new Set(),
  )
  assert.deepEqual(
    rows.map((r) => [r.task, r.kind, r.group, r.ask ?? '']),
    [
      ['m/1', 'ask', 'decide', ''],
      ['m/2', 'permission', 'approve', ''],
      ['m/3', 'auth', 'do', ''],
      ['m/4', 'ask', 'decide', ''],
      ['m/6', 'you', 'do', ''],
    ],
  )
})

// MB-427 as the board holds it on 2026-12-03: an agent waits for his login, its msg in the run rules' shape.
const MB427_BOARD = {
  id: 'maelstrom/427',
  state: 'blocked',
  kind: 'auth',
  app: 'claude',
  title: 'chore(wavedance): sandbox licence for dev builds on the mini',
  msg: '5 min: on sandbox.polar.sh (org cbiering) raise the wavedance License Keys activation limit to 5',
  stage: 'asks',
  description: "Christoph said OK (2026-11-18, MB-350): run the Polar SANDBOX checkout …",
}

test('MB-427 and MB-490 as they are now: You: and one action, verb first, with its minutes', () => {
  const [mb427, mb490] = boardRows([MB427_BOARD, MB490_BOARD], new Set())
  assert.equal(mb427.kind, 'auth')
  assert.equal(mb427.group, 'do')
  assert.equal(mb427.action, 'Raise the wavedance License Keys activation limit to 5 on sandbox.polar.sh (org cbiering)')
  assert.equal(mb427.minutes, 5)
  assert.equal(mb490.kind, 'you')
  assert.equal(mb490.action, 'Request indexing for 4 wave.dance pages')
  assert.equal(mb490.minutes, 3)
  assert.match(mb490.links[0].url, /^https:\/\/search\.google\.com\/search-console\/inspect/)
})

test('actionOf: agent talk is no action; the Ask line, then the title stand in', () => {
  // MB-427's msg before the run rules said how to write one.
  const parked = actionOf(
    "Parked: sandbox.polar.sh benefit activation limit needs Christoph's sandbox login (back in ~5 days); see closing note",
    '',
    'chore(wavedance): sandbox licence for dev builds on the mini',
    'auth',
  )
  assert.equal(parked.action, 'Give the login or key for sandbox licence for dev builds on the mini')
  assert.deepEqual(actionOf('', '2 min: create the code in Polar.', 'You: x'), { action: 'Create the code in Polar', minutes: 2 })
  assert.deepEqual(actionOf('', '', 'You: renew the Polar token (5 min)'), { action: 'Renew the Polar token (5 min)', minutes: 5 })
  assert.deepEqual(actionOf('Post 5 Reddit replies', '', 'You: x'), { action: 'Post 5 Reddit replies' })
})

test("an agent's need is no action; what follows its colon is, else he provides the thing", () => {
  // MB-555, MB-637 and MB-646 as the board holds them on 2026-12-03.
  assert.equal(
    actionOf("Need AgentMail: widen the main .env key's scope to inbox@example.org", '', 'fix(mail): x', 'auth').action,
    "Widen the main .env key's scope to inbox@example.org",
  )
  assert.equal(
    actionOf('Need the Notion MCP in a new session to push the 4 reviewed X drafts (committed on the branch)', '', 'docs: x', 'auth').action,
    'Provide the Notion MCP in a new session to push the 4 reviewed X drafts (committed on the branch)',
  )
  assert.equal(
    actionOf('Need an Anthropic API key and your OK on about 1 USD to fill the brain', '', 'spec: x', 'auth').action,
    'Provide an Anthropic API key and your OK on about 1 USD to fill the brain',
  )
  const rows = boardRows(
    [{ id: 'maelstrom/646', state: 'blocked', kind: 'auth', app: 'claude', stage: 'asks', title: 'spec(ops): brain', msg: 'Need an API key' }],
    new Set(),
  )
  assert.equal(/^Need/.test(rows[0].action ?? ''), false)
})

test("an Orca worktree's 'Needs you:' is a You: card's action, with its minutes", () => {
  const [row] = orcaRows(
    [{ path: '/o/m/lic', displayName: 'lic', repoId: 'R1', workspaceStatus: 'todo', comment: 'Needs you: 5 min: raise the licence limit to 5 on sandbox.polar.sh' }],
    REPOS,
    {},
  )
  assert.equal(row.kind, 'question')
  assert.equal(row.canApprove, false)
  assert.equal(row.action, 'Raise the licence limit to 5 on sandbox.polar.sh')
  assert.equal(row.minutes, 5)
})

test('askLine: the first Ask: line, bold or not; none without one', () => {
  assert.equal(askLine('x\n**Ask:** pick one.\nAsk: later'), 'pick one.')
  assert.equal(askLine('- Ask: two clicks'), 'two clicks')
  assert.equal(askLine('Task: no'), '')
})

test('a read: the board row replaces the review list\'s needs row of the same task', async () => {
  const run: Run = async (f, args) => {
    if (f.endsWith('herdr-projects')) return JSON.stringify([{ ...MB490_BOARD, description: undefined }])
    if (f === '/bin/cat') return JSON.stringify({ description: MB490_DESC, at: 30 })
    if (args[2] === 'list') return JSON.stringify({ items: [MB490_NEEDS, LIST.items[0]], errors: [] })
    return ''
  }
  const worker = await mountWorker(activate(run), {
    host: mockHost({ settings: { repoPath: '/repo', nodePath: '/node', boardPath: '/b' } }),
  })
  const snap = await worker.request('review.list', { fresh: true })
  const mine = snap.rows.filter((r) => r.task === 'maelstrom/490')
  assert.equal(mine.length, 1)
  assert.equal(mine[0].id, 'task:maelstrom/490')
  assert.equal(mine[0].kind, 'you')
  assert.equal(mine[0].canApprove, false)
  assert.equal(snap.rows.find((r) => r.id === 'maelstrom/671')?.canApprove, true)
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

test("the list says whose turn every task is: his rows, the agents' rows, the CEO's plan, what came back", async () => {
  const now = Date.now()
  const H = 3_600_000
  const fact = (id: string, over: object) => ({ id, title: '', stage: 'working', created: now - 50 * H, at: now - H, startedAt: now - 40 * H, ...over })
  const boardFacts = JSON.stringify({
    v: 1,
    ceo: true,
    tasks: [
      fact('maelstrom/427', {
        title: 'chore: sandbox licence',
        stage: 'asks',
        blocked: { at: now - 5 * H, kind: 'auth', msg: 'needs a login' },
        saidBy: [{ by: 'you', head: 'CEO: use the sandbox, never production.', at: now - 30 * H }],
      }),
      fact('maelstrom/700', { title: 'feat: something', since: now - 2 * H, model: 'claude-fable-5-2', worktree: '/w/700', watch: { msg: 'Testing', progress: 40, at: now } }),
      fact('maelstrom/638', { title: 'You: submit on Product Hunt', stage: 'done', startedAt: 0 }),
      fact('maelstrom/710', { title: 'fix(ops): the janitor', stage: 'done', mergedAt: now - 1000, prState: 'merged', pr: 'https://github.com/biering/maelstrom/pull/810' }),
      fact('maelstrom/711', { title: 'feat(ops): router', since: now - 20 * H }),
    ],
    inbox: [
      { at: now - 5 * H, id: 'maelstrom/427', kind: 'blocked', event: 'needs you', msg: 'needs a login', from: '' },
      { at: now - 20 * H, id: 'maelstrom/711', kind: 'error', event: 'failed', msg: 'Could not push the branch', from: '' },
    ],
  })
  const board = [
    ...BOARD,
    { id: 'maelstrom/710', state: 'done', stage: 'done', app: 'agent', title: 'fix(ops): the janitor', msg: 'Merged: https://github.com/biering/maelstrom/pull/810.', pr: 'https://github.com/biering/maelstrom/pull/810' },
    { id: 'maelstrom/711', state: 'error', stage: 'error', app: 'agent', title: 'feat(ops): router', msg: 'Could not push the branch' },
    { id: 'maelstrom/712', state: 'idle', stage: 'todo', app: 'agent', title: 'feat: later', msg: '' },
  ]
  const run: Run = async (file, args) => {
    if (file.endsWith('herdr-projects')) return JSON.stringify(board)
    if (file === '/bin/cat') return JSON.stringify({ description: 'Step 1. Do it.', at: 7 })
    return args[2] === 'list' ? JSON.stringify(LIST) : ''
  }
  const ps = [
    { path: '/w/700', displayName: 'task', repo: 'maelstrom', agents: [{ state: 'working' }] },
    { path: '/w/landing', displayName: 'landing', repo: 'maelstrom', agents: [{ state: 'waiting', taskTitle: 'Redo the hero' }] },
  ]
  const worker = await mountWorker(activate(run, boardFacts, ps), { host: mockHost({ settings: { boardPath: '/board' } }) })
  const snap = await worker.request('review.list', { fresh: true })
  // The fake has no loop to read stages from; nothing else may be missing.
  assert.deepEqual(snap.partial.filter((p) => !p.startsWith('stages:')), [])
  // His rows: who handed each to him.
  const auth = snap.rows.find((r) => r.id === 'task:maelstrom/427')
  assert.deepEqual(auth?.hand, { holder: 'you', from: 'agent', since: auth?.at ?? 0 })
  assert.deepEqual(
    auth?.history?.map((e) => `${e.from}>${e.to}: ${e.text}`),
    ['ceo>agent: Sandbox licence', 'ceo>agent: use the sandbox, never production.', 'agent>you: needs a login'],
  )
  assert.equal(snap.rows.find((r) => r.id === 'task:maelstrom/600')?.hand?.from, 'ceo')
  // The agents: the board's working task (its Orca worktree is not a second row), a stuck one with the
  // CEO's plan, and an Orca worktree that waits at a prompt. His own rows are not among them.
  assert.deepEqual(
    snap.agents?.map((a) => [a.ref, a.state, a.why, a.now]),
    [
      ['MB-700', 'working', '', ''],
      ['MB-711', 'stuck', 'error', 'Could not push the branch'],
      ['landing', 'stuck', 'prompt', 'waits at a prompt in Orca'],
    ],
  )
  assert.equal(snap.agents?.[0].progress, 40)
  assert.equal(snap.agents?.[0].model, 'Fable 5.2')
  assert.equal(snap.agents?.[1].ceo?.kind, 'none')
  assert.equal(snap.agents?.[1].ceo?.late, true)
  // Handed back today: the merged task, not the You: task he did himself.
  assert.deepEqual(snap.handed?.map((h) => [h.ref, h.kind, h.note]), [['MB-710', 'merged', 'PR #810']])
  assert.deepEqual(snap.idle, { todo: 1, stopped: 0 })
  assert.deepEqual(snap.people, { owner: 'Christoph', ceo: 'CEO' })
  assert.deepEqual(snap.tones, TONES)
  // The panels are told to ask again, not sent the list: a post holds a quarter of what an answer does.
  const post = worker.posts.filter((p) => p.event === 'review.changed').pop()
  assert.deepEqual(Object.keys(post?.payload as object), ['at'])
  await worker.deactivate()
})

test('without the board facts the rows still show, and nothing closes in the wait log', async () => {
  const calls: string[][] = []
  const worker = await mountWorker(activate(fakeKit(calls), 'zsh: no such file: node'), {
    host: mockHost({ settings: { repoPath: '/repo', nodePath: '/node' } }),
  })
  const snap = await worker.request('review.list', { fresh: true })
  assert.ok(snap.rows.some((r) => r.id === 'maelstrom/671') && snap.rows.some((r) => r.id === 'task:maelstrom/600'))
  assert.deepEqual(snap.partial.filter((p) => !p.startsWith('stages:')), ['handoffs: the board facts are not JSON'])
  assert.equal(snap.error, '')
  // Every row still says who holds it; the history is what the wait log knows.
  assert.ok(snap.rows.every((r) => r.hand?.holder === 'you'))
  // The board's list alone still gives the agents' rows, without times.
  assert.deepEqual(snap.agents?.map((a) => [a.ref, a.since]), [['MB-700', 0]])
  await worker.deactivate()
})

test('over ssh the board facts script reaches the other Mac whole: a real shell runs what ssh would send', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hitl-ssh-'))
  try {
    await mkdir(join(dir, 'tasks/maelstrom/700'), { recursive: true })
    await writeFile(
      join(dir, 'tasks/maelstrom/700/task.json'),
      JSON.stringify({ title: "feat: it's a thing", stage: 'working', startedAgentAt: 5, since: 9, model: 'claude-opus-5-5' }),
    )
    const sent: string[] = []
    const run: Run = (f, a) => {
      const cmd = a[a.length - 1]
      assert.equal(f, '/usr/bin/ssh')
      sent.push(cmd)
      if (cmd.includes("herdr-projects' 'list'"))
        return Promise.resolve(JSON.stringify([{ id: 'maelstrom/700', state: 'working', stage: 'working', app: 'agent', title: "feat: it's a thing", msg: 'Building' }]))
      if (cmd.includes("/orca' ")) return Promise.resolve(JSON.stringify({ ok: true, result: { worktrees: [], repos: [] } }))
      if (!cmd.includes("' '-e' '")) return Promise.resolve('{}')
      // The remote side: sshd hands the one string to the account's shell.
      return new Promise((resolve, reject) =>
        execFile('/bin/sh', ['-c', cmd], { cwd: '/', timeout: 20_000, maxBuffer: 1 << 24, env: process.env }, (e, out, err) =>
          e ? reject(new Error(err || e.message)) : resolve(out),
        ),
      )
    }
    const host = mockHost({ settings: { sshHost: 'lucy@mini', boardPath: dir, repoPath: '/r', nodePath: process.execPath } })
    const worker = await mountWorker(
      { default: (o: Parameters<typeof activateWith>[0]) => activateWith(o, run, undefined, undefined, false, undefined, async () => null) },
      { host },
    )
    const snap = await worker.request('review.list', { fresh: true })
    assert.deepEqual(snap.partial.filter((p) => p.startsWith('handoffs:')), [])
    assert.deepEqual(
      snap.agents?.map((a) => [a.ref, a.line, a.now, a.model, a.since]),
      [['MB-700', "It's a thing", 'Building', 'Opus 5.5', 9]],
    )
    // Orca's agents are asked on the other Mac too.
    assert.ok(sent.some((c) => c.includes("/orca' 'worktree' 'ps'")))
    assert.equal(snap.tones, undefined)
    await worker.deactivate()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
