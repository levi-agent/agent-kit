// KIT-35: a panel reads only its company's repos, and one Orca can switch between companies (two minis paired
// with one MacBook). Each company's values come from its own HQ config; nothing of another is left over or mixed.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { COMPANY, companiesOf, resetCompany } from './config'
import { activateWith, companyErrors, type Run } from './worker'

async function fresh(): Promise<{ file: string; done: () => Promise<void> }> {
  resetCompany()
  const dir = await mkdtemp(join(tmpdir(), 'hitl-co-'))
  const file = join(dir, 'config.json')
  process.env.ORCA_HQ_CONFIG = file
  return { file, done: () => rm(dir, { recursive: true, force: true }) }
}

/** Maelstrom's HQ config on its mini. Its board also holds Leverage's repo (one board, two companies). */
const MAELSTROM = {
  company: 'Maelstrom',
  owner: 'Christoph',
  repoPath: '/m/maelstrom',
  boardPath: '/m/board',
  refPrefix: { maelstrom: 'MB' },
  repos: ['maelstrom', 'agent-kit'],
  ceo: { name: 'Lucy', worktree: '/m/maelstrom-ceo', title: 'CEO' },
  tones: { dark: { warn: '#eacc56', blue: '#6db0f4' }, light: { warn: '#7a5800', blue: '#1d5fa8' } },
}

/** Leverage's, on its own mini: other repos, other prefix, no CEO block. */
const LEVERAGE = {
  company: 'Leverage',
  owner: 'Christoph',
  repoPath: '/l/leverage',
  boardPath: '/l/board',
  refPrefix: { leverage: 'LV' },
  repos: ['leverage'],
}

const pr = (repo: string, n: number) => ({
  id: `pr:x/${repo}#${n}`,
  key: `${repo}#${n}`,
  ref: `#${n}`,
  kind: 'pr',
  repo,
  title: `fix: ${repo} ${n}`,
  url: `https://github.com/x/${repo}/pull/${n}`,
  why: ['owner gate'],
  ci: 'passing',
  at: n,
})

/** What an older agent-kit answers: every repo the board knows, a cut file list among the errors. */
const LIST_ALL = {
  items: [pr('maelstrom', 12), pr('agent-kit', 70), pr('leverage', 1866)],
  errors: [
    'leverage#1659: only the first 100 files were read',
    'leverage#1866: only the first 100 files were read',
    'leverage: HTTP 502',
    'maelstrom#12: only the first 100 files were read',
  ],
}

const BOARD = [
  { id: 'maelstrom/600', state: 'blocked', kind: 'question', stage: 'asks', title: 'You: go-live steps', msg: 'one word' },
  { id: 'leverage/77', state: 'blocked', kind: 'question', stage: 'asks', title: 'You: sign the lease', msg: 'today' },
  { id: 'maelstrom/701', state: 'working', stage: 'build', title: 'feat: the loop', msg: 'building' },
  { id: 'leverage/78', state: 'working', stage: 'build', title: 'feat: the lease form', msg: 'building' },
  { id: 'leverage/79', state: 'done', stage: 'done', title: 'fix: the import', msg: 'merged', at: Date.now() },
]

const WORKTREES = {
  worktrees: [
    { path: '/w/lev-agent', repo: 'leverage', displayName: 'lev agent', agents: [{ state: 'working' }] },
    { path: '/w/mb-agent', repo: 'maelstrom', displayName: 'mb agent', agents: [{ state: 'working' }] },
  ],
}

type Call = { host: string; cmd: string }

/** Each host by its ssh name: its own HQ config, review list and board. */
function hosts(calls: Call[], configs: Record<string, object>, gate?: Promise<void>): Run {
  return async (file, args) => {
    assert.equal(file, '/usr/bin/ssh')
    const host = args[args.length - 2]
    const cmd = args[args.length - 1]
    calls.push({ host, cmd })
    if (/\.orca-hq\}?\/config\.json/.test(cmd)) return JSON.stringify(configs[host] ?? {})
    if (cmd.includes("'worktree' 'ps'")) return JSON.stringify({ ok: true, result: WORKTREES })
    if (cmd.includes("/orca' ")) return JSON.stringify({ ok: true, result: { worktrees: [], repos: [] } })
    if (cmd.includes("' '-e' '")) return JSON.stringify({ v: 1, tasks: {}, inbox: [] })
    if (cmd.includes("herdr-projects' 'list'")) return JSON.stringify(BOARD)
    if (cmd.includes('task.json')) return '{}'
    if (cmd.includes("'review' 'list'")) {
      if (gate) await gate
      return JSON.stringify(LIST_ALL)
    }
    return ''
  }
}

const mount = (run: Run, host: ReturnType<typeof mockHost>) =>
  mountWorker(
    { default: (o: Parameters<typeof activateWith>[0]) => activateWith(o, run, undefined, undefined, false, undefined, async () => null) },
    { host },
  )

const repoOfId = (id: string) => /^(?:pr:[^/]+\/|task:)?([^/#]+)[/#]/.exec(id)?.[1] ?? ''

test("a company's panel holds only its repos: GitHub, the board, Orca's agents, and no other company's warning", async () => {
  const t = await fresh()
  try {
    const calls: Call[] = []
    const worker = await mount(hosts(calls, { 'lucy@mini': MAELSTROM }), mockHost({ settings: { sshHost: 'lucy@mini' } }))
    const snap = await worker.request('review.list', { fresh: true })
    // GitHub is asked about the company's repos only.
    const list = calls.find((c) => c.cmd.includes("'review' 'list'"))?.cmd ?? ''
    assert.match(list, /'review' 'list' '--json' '--repos' 'maelstrom,agent-kit'$/)
    // No row, agent or handed-back task of Leverage, even when an older agent-kit still sends them.
    assert.deepEqual(snap.rows.map((r) => r.id).sort(), ['pr:x/agent-kit#70', 'pr:x/maelstrom#12', 'task:maelstrom/600'])
    assert.equal(snap.agents?.some((a) => /lev/.test(a.id)), false)
    assert.ok(snap.agents?.some((a) => a.id === 'maelstrom/701'))
    assert.ok(snap.agents?.some((a) => a.id === 'orca:/w/mb-agent'))
    assert.equal(snap.handed?.length, 0)
    // No warning of another company's repo, and a cut file list is a quiet word on its own row only.
    assert.deepEqual(snap.partial, [])
    assert.equal(snap.rows.find((r) => r.id === 'pr:x/maelstrom#12')?.note, 'only the first 100 files were read')
    assert.equal(snap.rows.find((r) => r.id === 'pr:x/agent-kit#70')?.note, undefined)
    // The company's own amber and blue, from its HQ config.
    assert.deepEqual(snap.tones, MAELSTROM.tones)
    // The single-company settings: no switcher, and storage as before (no prefix).
    assert.deepEqual(snap.companies, [])
    assert.equal(snap.company, '')
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test('companyErrors: another company is dropped, a cut file list goes to its row, the rest stays', () => {
  const { partial, notes } = companyErrors([...LIST_ALL.errors, 'maelstrom: gh: rate limited'], ['maelstrom', 'agent-kit'])
  assert.deepEqual(partial, ['maelstrom: gh: rate limited'])
  assert.deepEqual([...notes], [['maelstrom#12', 'only the first 100 files were read']])
  // No repos list: every repo is the company's.
  assert.equal(companyErrors(LIST_ALL.errors, []).partial.length, 1)
})

test('two companies on one Orca: one at a time, each from its own host, the pick remembered', async () => {
  const t = await fresh()
  try {
    const calls: Call[] = []
    const configs = { 'lucy@maelstrom-mini': MAELSTROM, 'chris@leverage-mini': LEVERAGE }
    const host = mockHost({
      settings: {
        companies: 'Maelstrom | lucy@maelstrom-mini | /m/maelstrom; Leverage | chris@leverage-mini',
        // The single-company fields are left from before: with a list they do not apply.
        sshHost: 'old@mini',
        boardPath: '/old/board',
      },
    })
    const worker = await mount(hosts(calls, configs), host)
    const first = await worker.request('review.list', { fresh: true })
    assert.deepEqual(first.companies, [
      { key: 'maelstrom', name: 'Maelstrom' },
      { key: 'leverage', name: 'Leverage' },
    ])
    assert.equal(first.company, 'maelstrom')
    assert.ok(first.rows.every((r) => ['maelstrom', 'agent-kit'].includes(repoOfId(r.id))))
    assert.equal(calls.some((c) => c.host === 'old@mini'), false)
    assert.equal(calls.some((c) => c.host === 'chris@leverage-mini'), false, 'the other company is not read')

    // The switch answers Leverage's last read at once: never a Maelstrom row.
    calls.length = 0
    const picked = await worker.request('company.pick', { key: 'leverage' })
    assert.equal(picked.company, 'leverage')
    assert.deepEqual(picked.rows, [])
    assert.equal(host.data().storage.company, 'leverage')
    const lev = await worker.request('review.list', { fresh: true })
    assert.equal(lev.company, 'leverage')
    assert.ok(lev.rows.length > 0)
    assert.ok(lev.rows.every((r) => repoOfId(r.id) === 'leverage'), JSON.stringify(lev.rows.map((r) => r.id)))
    assert.ok(lev.agents?.every((a) => /lev|leverage/.test(a.id)))
    // Its commands ran on its own mini, in the checkout its HQ config names, with its board.
    assert.ok(calls.length > 0 && calls.every((c) => c.host === 'chris@leverage-mini'))
    assert.match(calls.find((c) => c.cmd.includes("'review' 'list'"))?.cmd ?? '', /cd '\/l\/leverage' && .*'--repos' 'leverage'$/)
    assert.ok(calls.some((c) => c.cmd.includes("'/l/board/bin/herdr-projects' 'list'")))
    // Nothing of Maelstrom's is left: its prefix, its CEO, its tones.
    assert.deepEqual(COMPANY.refPrefix, { leverage: 'LV' })
    assert.equal(lev.people?.ceo, 'CEO')
    assert.equal(lev.tones, undefined)
    // Each company keeps its own rows, log and copy of its host's config.
    const stored = host.data().storage
    assert.equal((stored['maelstrom:last'] as { company: string }).company, 'maelstrom')
    assert.equal((stored['leverage:last'] as { company: string }).company, 'leverage')
    assert.equal((stored['leverage:hq'] as { ssh: string }).ssh, 'chris@leverage-mini')
    assert.equal(stored.last, undefined)
    await worker.deactivate()

    // Orca restarts: it opens on Leverage again.
    resetCompany()
    const again = await mount(hosts(calls, configs), host)
    const back = await again.request('review.list', {})
    assert.equal(back.company, 'leverage')
    assert.ok(back.rows.every((r) => repoOfId(r.id) === 'leverage'))
    await again.deactivate()
  } finally {
    await t.done()
  }
})

test('from one company to a list: the company of the host read before keeps its log and "last looked" mark', async () => {
  const t = await fresh()
  try {
    const now = Date.now()
    const log = [{ id: 'task:maelstrom/599', kind: 'you', line: 'old ask', product: 'maelstrom', ref: 'MB-599', opened: now - 9000, closed: now - 1000, seen: now - 1000 }]
    const storage = { hq: { ssh: 'lucy@maelstrom-mini', at: 1, hq: MAELSTROM }, log, looked: 1234, last: { rows: [], at: 5, partial: [] } }
    const host = mockHost({
      settings: { companies: 'Leverage | chris@leverage-mini; Maelstrom | ssh://lucy@maelstrom-mini' },
      storage: storage as never,
    })
    const worker = await mount(hosts([], { 'lucy@maelstrom-mini': MAELSTROM, 'chris@leverage-mini': LEVERAGE }), host)
    await worker.request('review.list', { fresh: true })
    let stored = host.data().storage
    // Leverage (another host) gets nothing of it.
    assert.equal(((stored['leverage:log'] ?? []) as typeof log).some((e) => e.id === 'task:maelstrom/599'), false)
    assert.notEqual(stored['leverage:looked'], 1234)
    await worker.request('company.pick', { key: 'maelstrom' })
    await worker.request('review.list', { fresh: true })
    stored = host.data().storage
    assert.ok((stored['maelstrom:log'] as typeof log).some((e) => e.id === 'task:maelstrom/599'))
    assert.equal(stored['maelstrom:looked'], 1234)
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test('a switch while a read runs: the read of the company before is dropped, nothing of it is kept', async () => {
  const t = await fresh()
  try {
    const calls: Call[] = []
    let open: () => void = () => {}
    const gate = new Promise<void>((r) => {
      open = r
    })
    const host = mockHost({ settings: { companies: 'Maelstrom | m@mini\nLeverage | l@mini' } })
    const worker = await mount(hosts(calls, { 'm@mini': MAELSTROM, 'l@mini': LEVERAGE }, gate), host)
    const running = worker.request('review.list', { fresh: true })
    // Let the read reach the review list, then switch.
    for (let i = 0; i < 20 && !calls.some((c) => c.cmd.includes("'review' 'list'")); i++) await new Promise((r) => setTimeout(r, 5))
    await worker.request('company.pick', { key: 'leverage' })
    open()
    const dropped = await running
    assert.equal(dropped.company, 'maelstrom')
    assert.deepEqual(dropped.rows, [])
    assert.equal(host.data().storage['maelstrom:last'], undefined)
    assert.equal(host.data().storage['maelstrom:log'], undefined)
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test('a company without an ssh host is this Mac: its own HQ config file, and only that', async () => {
  const t = await fresh()
  try {
    await writeFile(t.file, JSON.stringify({ ...MAELSTROM, sshHost: 'never@used' }))
    const files: string[] = []
    const run: Run = async (file, args) => {
      files.push(file)
      if (file === '/usr/bin/ssh') return JSON.stringify(LEVERAGE)
      if (file.endsWith('/orca')) return JSON.stringify({ ok: true, result: { worktrees: [], repos: [] } })
      if (args[0] === '-e') return JSON.stringify({ v: 1, tasks: {}, inbox: [] })
      if (file.endsWith('herdr-projects')) return JSON.stringify(BOARD)
      return JSON.stringify(LIST_ALL)
    }
    const worker = await mount(run, mockHost({ settings: { companies: '[{"name":"Maelstrom"},{"name":"Leverage","sshHost":"l@mini"}]' } }))
    const snap = await worker.request('review.list', { fresh: true })
    assert.equal(snap.company, 'maelstrom')
    assert.equal(files.includes('/usr/bin/ssh'), false)
    assert.ok(files.includes('/m/board/bin/herdr-projects'))
    assert.ok(snap.rows.every((r) => ['maelstrom', 'agent-kit'].includes(repoOfId(r.id))))
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test('companiesOf: lines or JSON; a name is needed, the first of a name wins', () => {
  assert.deepEqual(companiesOf('Maelstrom | lucy@mini | /m ;  Leverage | ssh://chris@10.0.0.2:2222'), [
    { key: 'maelstrom', name: 'Maelstrom', sshHost: 'lucy@mini', repoPath: '/m' },
    { key: 'leverage', name: 'Leverage', sshHost: 'ssh://chris@10.0.0.2:2222', repoPath: '' },
  ])
  assert.deepEqual(companiesOf('[{"name":"Acme Labs","ssh":"a@b"},{"name":"acme labs"},{"sshHost":"x"}]'), [
    { key: 'acme-labs', name: 'Acme Labs', sshHost: 'a@b', repoPath: '' },
  ])
  assert.deepEqual(companiesOf(''), [])
  assert.deepEqual(companiesOf('[not json'), [])
  assert.deepEqual(companiesOf(undefined), [])
})
