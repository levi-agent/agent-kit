// Who holds a task and how it got there: the board's facts (the script that reads them, on a board folder
// made for the test), the handoff history, the agents' rows, the CEO's plan and what was handed back.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { applyHq } from './config'
import { FACTS_SCRIPT, type Facts, type InboxEvent, NO_FACTS, parseFacts, type TaskFacts } from './facts'
import {
  agentRows,
  ceoPlan,
  firstSentence,
  handOfRow,
  handedRows,
  historyOf,
  idleOf,
  modelLabel,
  orcaAgentRows,
  plainTitle,
  scopeOf,
  teller,
  verdictOf,
} from './handoff'
import type { LogEntry } from './protocol'
import type { BoardTask } from './rows'

applyHq({ owner: 'Christoph', refPrefix: { maelstrom: 'MB' }, ceo: { name: 'Lucy', worktree: '/w/ceo' } })

const MIN = 60_000
const H = 60 * MIN
const NOW = Date.parse('2026-12-03T12:00:00Z')

const fact = (id: string, over: Partial<TaskFacts> = {}): TaskFacts => ({
  id,
  title: 'feat(shop): a thing',
  stage: 'working',
  created: NOW - 50 * H,
  at: NOW - H,
  since: 0,
  startedAt: NOW - 48 * H,
  mergedAt: 0,
  blocked: null,
  after: [],
  pr: '',
  prState: '',
  model: 'claude-fable-5-2',
  worktree: `/w/${id}`,
  said: '',
  report: '',
  watch: null,
  saidBy: [],
  reviews: [],
  ...over,
})
const facts = (tasks: TaskFacts[], inbox: InboxEvent[] = [], ceo = true): Facts => ({
  tasks: Object.fromEntries(tasks.map((t) => [t.id, t])),
  inbox,
  ceo,
})
const event = (id: string, at: number, event: string, msg: string, from = ''): InboxEvent => ({ at, id, kind: '', event, msg, from })
const task = (id: string, over: Partial<BoardTask> = {}): BoardTask =>
  ({ id, state: 'working', stage: 'working', app: 'agent', title: 'feat(shop): a thing', msg: '', ...over }) as BoardTask
const logged = (id: string, opened: number, closed = 0): LogEntry => ({
  id,
  ref: id,
  line: 'fix(ops): a result',
  product: 'ops',
  kind: 'result',
  opened,
  seen: opened,
  closed,
})

const sh = (file: string, args: string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, { cwd: tmpdir(), timeout: 20_000, maxBuffer: 1 << 24, env: process.env }, (e, out, err) =>
      e ? reject(new Error(err || e.message)) : resolve(out),
    ),
  )

test('the facts script reads tasks, what was said, reviews and the CEO inbox from a board folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hitl-board-'))
  try {
    const put = async (id: string, t: object, said: object[] = []) => {
      await mkdir(join(dir, 'tasks', id), { recursive: true })
      await writeFile(join(dir, 'tasks', id, 'task.json'), JSON.stringify(t))
      if (said.length) await writeFile(join(dir, 'tasks', id, 'said-by.jsonl'), `${said.map((s) => JSON.stringify(s)).join('\n')}\n`)
    }
    await put(
      'acme/1',
      {
        title: 'feat(shop): one',
        stage: 'working',
        created: 100,
        at: 900,
        since: 500,
        startedAgentAt: 200,
        model: 'claude-fable-5-2',
        worktree: '/w/one',
        watch: { msg: 'Testing', progress: 40, at: 880 },
        after: ['acme/2'],
        report: { link: 'https://reports.example.com/1' },
        reviews: [{ round: 1, at: 700, meets: false, findings: [{ severity: 'major' }, { severity: 'minor' }, { severity: 'minor' }] }],
      },
      [
        { by: 'board', head: 'Work board task acme/1', at: 200 },
        { by: 'you', head: 'CEO: go on', at: 300, typed: true },
        { by: 'you', head: 'CEO: go on', at: 301 },
        { by: 'you', head: 'Christoph: yes', at: 400 },
      ],
    )
    await put('acme/2', { title: 'old', stage: 'done', at: 50, mergedAt: 60 })
    await put('acme/3', { title: 'today', stage: 'done', at: 5000, prState: 'merged', pr: 'https://github.com/acme/acme/pull/3' })
    await put('acme/4', { title: 'gone', stage: 'working', archivedAt: 10 })
    await writeFile(
      join(dir, 'ceo-inbox.jsonl'),
      [
        { at: '2026-12-01T10:00:00Z', id: 'acme/1', kind: 'blocked', event: 'needs you', msg: 'needs a key' },
        { at: '2026-12-01T11:00:00Z', id: 'acme/2', kind: 'error', event: 'failed', msg: 'old task' },
        { at: '2026-12-01T12:00:00Z', id: 'acme/1', kind: 'done', event: 'done', msg: 'did it', from: 'orca/human-in-the-loop' },
        'not json',
      ]
        .map((l) => (typeof l === 'string' ? l : JSON.stringify(l)))
        .join('\n'),
    )
    const f = parseFacts(await sh(process.execPath, ['-e', FACTS_SCRIPT, dir, '1000']))
    assert.deepEqual(Object.keys(f.tasks).sort(), ['acme/1', 'acme/3'])
    assert.equal(f.ceo, true)
    const one = f.tasks['acme/1']
    assert.equal(one.startedAt, 200)
    assert.equal(one.since, 500)
    assert.equal(one.worktree, '/w/one')
    assert.equal(one.report, 'https://reports.example.com/1')
    assert.deepEqual(one.after, ['acme/2'])
    assert.deepEqual(one.watch, { msg: 'Testing', progress: 40, eta: 0, at: 880 })
    // The same line twice in a row (typed, then recorded) is one line.
    assert.deepEqual(
      one.saidBy.map((s) => s.head),
      ['Work board task acme/1', 'CEO: go on', 'Christoph: yes'],
    )
    assert.deepEqual(one.reviews, [{ round: 1, at: 700, meets: false, counts: { major: 1, minor: 2 } }])
    assert.equal(f.tasks['acme/3'].prState, 'merged')
    // Only lines about the tasks that are kept.
    assert.deepEqual(
      f.inbox.map((e) => [e.id, e.event, e.from]),
      [
        ['acme/1', 'needs you', ''],
        ['acme/1', 'done', 'orca/human-in-the-loop'],
      ],
    )
    assert.equal(f.inbox[0].at, Date.parse('2026-12-01T10:00:00Z'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('facts that are not JSON are an error; a board without a CEO inbox has no CEO', async () => {
  let threw = ''
  try {
    parseFacts('zsh: command not found')
  } catch (e) {
    threw = (e as Error).message
  }
  assert.equal(threw, 'the board facts are not JSON')
  assert.deepEqual(parseFacts('{"v":1,"tasks":[{"title":"no id"}],"inbox":[]}'), NO_FACTS)
})

test('who told an agent a line: signed by the owner, signed CEO, or unsigned', () => {
  assert.deepEqual(teller('CEO: stop and commit', true), { from: 'ceo', text: 'stop and commit' })
  assert.deepEqual(teller('CEO, from Christoph: go', true), { from: 'ceo', text: 'from Christoph: go' })
  assert.deepEqual(teller('Christoph: yes, go ahead', true), { from: 'you', text: 'yes, go ahead' })
  // Unsigned: the CEO's where a CEO drives the board, else his.
  assert.equal(teller('The limit is 50M now. Continue.', true).from, 'ceo')
  assert.equal(teller('The limit is 50M now. Continue.', false).from, 'you')
  // "Christoph (date): …" is the CEO passing his words on.
  assert.equal(teller('Christoph (2026-10-24): use the root key', true).from, 'ceo')
})

test('a task handoff history: start, words to its agent, reviews, the CEO inbox, his own answers', () => {
  const id = 'maelstrom/427'
  const f = fact(id, {
    stage: 'asks',
    blocked: { at: NOW - 2 * H, kind: 'auth', msg: 'needs the sandbox login' },
    saidBy: [
      { by: 'board', head: 'Work board task maelstrom/427', at: NOW - 48 * H },
      { by: 'you', head: 'OK: activate the dev build.', at: NOW - 40 * H },
      { by: 'you', head: 'Christoph: use the sandbox card', at: NOW - 30 * H },
      { by: 'you', head: `CEO: ${'word '.repeat(45)}`.slice(0, 200), at: NOW - 20 * H },
    ],
    reviews: [{ round: 1, at: NOW - 10 * H, meets: false, counts: { major: 1 } }],
  })
  const inbox = [
    event(id, NOW - 41 * H, 'needs you', 'Need your OK to activate the dev build'),
    event(id, NOW - 10 * H + 1000, 'failed', 'Review failed: 1 major.'),
    event(id, NOW - 9 * H, 'failed', "Agent's model is rate limited, trying again in 8m"),
    event(id, NOW - 8 * H, 'failed', 'Could not push the branch'),
    event(id, NOW - 7 * H, 'ready to approve', 'Approve to merge? Review: Pass · 1 minor. It works.'),
    event(id, NOW - 6 * H, 'feedback', 'Christoph answered (Orca): the key is set', 'orca/human-in-the-loop'),
    event(id, NOW - 2 * H + 5000, 'needs you', 'needs the sandbox login'),
    event('maelstrom/999', NOW - H, 'needs you', 'another task'),
  ]
  const log = [logged(`task:${id}`, NOW - 41 * H, NOW - 40 * H), logged(`task:${id}`, NOW - 7 * H, NOW - 6 * H + 1000), logged(`task:${id}`, NOW - 2 * H + 30_000)]
  const h = historyOf(`task:${id}`, task(id, { title: 'feat(shop): sandbox licence' }), facts([{ ...f, title: 'feat(shop): sandbox licence' }], inbox), log)
  assert.deepEqual(
    h.map((e) => `${e.from}>${e.to}: ${e.text.slice(0, 44)}`),
    [
      'ceo>agent: Sandbox licence',
      // The wait log had this ask on his list.
      'agent>you: Need your OK to activate the dev build',
      'ceo>agent: OK: activate the dev build.',
      // The log saw the first ask leave his list; who answered it, it does not know.
      'you>: Left your list: answered, approved or done.',
      'you>agent: use the sandbox card',
      `ceo>agent: ${'word '.repeat(45).slice(0, 44)}`,
      'reviewer>: Fail in round 1: 1 major.',
      'agent>ceo: Could not push the branch',
      'agent>ceo: Ready to approve. Review: Pass · 1 minor.',
      'agent>you: A result',
      'you>ceo: Christoph answered (Orca): the key is set',
      // The ask the task holds now is his.
      'agent>you: needs the sandbox login',
    ],
  )
  // A line the board cut at its 200 characters says so.
  assert.ok(h[5].text.endsWith('…'), h[5].text)
  assert.ok(h.every((e, i) => i === 0 || h[i - 1].at <= e.at))
})

test('a You: task starts with the CEO handing it to him; a row without a board task has only the log', () => {
  const id = 'maelstrom/490'
  const mine = historyOf(`task:${id}`, task(id, { app: '', title: 'You: request indexing' }), facts([fact(id, { title: 'You: request indexing', startedAt: 0, created: NOW - 9 * H })]), [
    logged(`task:${id}`, NOW - 5 * H),
  ])
  assert.deepEqual(mine, [{ at: NOW - 9 * H, from: 'ceo', to: 'you', text: 'Request indexing' }])
  const pr = historyOf('pr:acme/site#12', null, NO_FACTS, [logged('pr:acme/site#12', NOW - 3 * H)])
  assert.deepEqual(pr, [{ at: NOW - 3 * H, from: 'agent', to: 'you', text: 'A result' }])
})

test('a long history keeps its first event and the newest', () => {
  const id = 'maelstrom/5'
  const saidBy = Array.from({ length: 30 }, (_, i) => ({ by: 'you', head: `CEO: step ${i}`, at: NOW - (40 - i) * H }))
  const h = historyOf(id, task(id), facts([fact(id, { saidBy })]), [])
  assert.equal(h.length, 12)
  assert.equal(h[0].text, 'A thing')
  assert.equal(h[11].text, 'step 29')
})

test('his rows: a You: task comes from the CEO, anything else from an agent', () => {
  assert.deepEqual(handOfRow({ kind: 'you', at: 5 }), { holder: 'you', from: 'ceo', since: 5 })
  assert.deepEqual(handOfRow({ kind: 'result', at: 7 }), { holder: 'you', from: 'agent', since: 7 })
})

test('agent rows: working ones first, then stuck; his own rows and tasks nobody runs stay out', () => {
  const tasks = [
    task('maelstrom/1', { title: 'feat(shop): build it', msg: 'Writing tests', progress: 60 }),
    task('maelstrom/2', { title: 'fix(ops): no progress said', msg: '' }),
    task('maelstrom/3', { state: 'error', stage: 'nosummary', msg: 'UserPromptSubmit        3 1 2 · esc to interrupt' }),
    task('maelstrom/4', { state: 'blocked', stage: 'stopped', msg: 'stopped at its 4h limit' }),
    task('maelstrom/5', { state: 'blocked', stage: 'after', msg: '' }),
    task('maelstrom/6', { state: 'blocked', stage: 'asks', kind: 'question', msg: 'which one?' }),
    task('maelstrom/7', { state: 'blocked', stage: 'asks', app: '', title: 'You: sign in' }),
    task('maelstrom/8', { state: 'idle', stage: 'todo' }),
    task('maelstrom/9', { state: 'done', stage: 'done' }),
    task('maelstrom/10', { title: 'feat: his row' }),
  ]
  const f = facts([
    fact('maelstrom/1', { since: NOW - 30 * MIN, startedAt: NOW - 5 * H, watch: { msg: 'x', progress: 10, eta: 12, at: NOW } }),
    fact('maelstrom/2', { since: 0, startedAt: NOW - 3 * H, model: 'codex/gpt-5.5' }),
    fact('maelstrom/3', { since: NOW - 20 * H }),
    fact('maelstrom/4', { since: NOW - 5 * 24 * H, model: 'sonnet' }),
    fact('maelstrom/5', { since: NOW - 6 * 24 * H, startedAt: 0, after: ['maelstrom/4'] }),
  ])
  // His ask on task 1 left his list 31 minutes ago, and its agent has worked since.
  const log = [logged('task:maelstrom/1', NOW - 2 * H, NOW - 31 * MIN)]
  const rows = agentRows(tasks, f, log, new Set(['maelstrom/10']), NOW)
  assert.deepEqual(
    rows.map((r) => [r.ref, r.state, r.why, r.now]),
    [
      ['MB-1', 'working', '', 'Writing tests'],
      ['MB-2', 'working', '', ''],
      ['MB-5', 'stuck', 'waits', 'waits on MB-4'],
      ['MB-4', 'stuck', 'limit', 'stopped at its 4h limit'],
      // A terminal's leftovers are no reason: the board's stage says it.
      ['MB-3', 'stuck', 'error', 'stopped without a summary'],
    ],
  )
  const [one, two] = rows
  assert.equal(one.line, 'Build it')
  assert.equal(one.product, 'shop')
  assert.equal(one.model, 'Fable 5.2')
  // The board's own number wins over the watcher's; minutes left only when reported.
  assert.equal(one.progress, 60)
  assert.equal(one.eta, 12)
  assert.deepEqual(one.hand, { holder: 'agent', from: 'you', since: NOW - 31 * MIN })
  // No progress reported: none shown.
  assert.equal('progress' in two, false)
  assert.equal(two.model, 'GPT 5.5')
  assert.deepEqual(two.hand, { holder: 'agent', from: 'ceo', since: NOW - 3 * H })
  assert.equal(one.ceo, undefined)
  assert.equal(rows[2].ceo?.kind, 'queued')
})

test("the CEO's plan for a stuck task: the board's rule, the CEO's last words, or none yet", () => {
  const since = NOW - 20 * H
  const stuck = new Set(['maelstrom/4', 'maelstrom/5'])
  const waits = ceoPlan(task('maelstrom/5', { state: 'blocked', stage: 'after' }), facts([fact('maelstrom/5', { after: ['maelstrom/4'] })]), stuck, since, NOW)
  assert.deepEqual(waits, {
    kind: 'queued',
    text: 'Starts by itself once MB-4 is done, and that is stuck too.',
    short: 'after 4',
    at: since,
    late: false,
  })
  const free = ceoPlan(task('maelstrom/5', { state: 'blocked', stage: 'after' }), facts([fact('maelstrom/5', { after: ['maelstrom/9'] })]), stuck, since, NOW)
  assert.equal(free.text, 'Starts by itself once MB-9 is done.')

  const t = task('maelstrom/4', { state: 'error', stage: 'error' })
  const said = [
    { by: 'you', head: 'CEO: before it got stuck', at: since - H },
    { by: 'you', head: 'Christoph: his own words do not count', at: since + H },
    { by: 'board', head: 'Review round 2', at: since + 2 * H },
    { by: 'you', head: 'continue where you stopped and finish the task. Then report.', at: since + 3 * H },
  ]
  const told = ceoPlan(t, facts([fact('maelstrom/4', { saidBy: said })]), stuck, since, NOW)
  assert.deepEqual(told, {
    kind: 'told',
    text: 'Continue where you stopped and finish the task.',
    short: 'told its agent',
    at: since + 3 * H,
    late: false,
  })
  // On a board without a CEO an unsigned line is the owner's: no plan from it.
  assert.equal(ceoPlan(t, facts([fact('maelstrom/4', { saidBy: said.slice(1) })], [], false), stuck, since, NOW).kind, 'none')

  const inbox = [event('maelstrom/4', since + 5000, 'failed', 'stopped'), event('maelstrom/4', since + H, 'done', 'his line', 'orca/human-in-the-loop')]
  const none = ceoPlan(t, facts([fact('maelstrom/4', { saidBy: said.slice(0, 1) })], inbox), stuck, since, NOW)
  assert.equal(none.kind, 'none')
  assert.match(none.text, /^CEO looks at it\. In the CEO inbox since \d+ \w+\.$/)
  assert.equal(none.at, since + 5000)
  // The CEO has known for over 12 hours.
  assert.equal(none.late, true)
  const fresh = ceoPlan(t, facts([fact('maelstrom/4')]), stuck, NOW - H, NOW)
  assert.deepEqual([fresh.text, fresh.late], ['CEO looks at it.', false])
})

test('Orca agents: a worktree whose agent works or waits at a prompt, never the CEO or a board task', () => {
  const wt = (path: string, agents: object[], over: object = {}) => ({ path, displayName: path.split('/').pop(), repo: 'acme', agents, ...over })
  const rows = orcaAgentRows(
    [
      wt('/w/landing', [{ state: 'working', taskTitle: 'Redo the hero', lastAssistantMessage: 'Cutting the image. Then the copy.', stateStartedAt: 50 }], { linkedPR: 12 }),
      wt('/w/docs', [{ state: 'waiting', conversationName: 'Install guide' }], { lastActivityAt: 70 }),
      wt('/w/sub', [{ state: 'working', parentPaneKey: 'p1' }]),
      wt('/w/quiet', [{ state: 'done' }]),
      wt('/w/main', [{ state: 'working' }], { isMainWorktree: true }),
      wt('/w/old', [{ state: 'working' }], { isArchived: true }),
      wt('/w/ceo', [{ state: 'working' }]),
      wt('/w/ceo2', [{ state: 'working', conversationName: 'CEO' }]),
      wt('/w/task', [{ state: 'working' }]),
      wt('/w/asks', [{ state: 'blocked' }]),
    ],
    new Set(['/w/task']),
    new Set(['orca:/w/asks']),
  )
  assert.deepEqual(
    rows.map((r) => [r.id, r.ref, r.state, r.why, r.line, r.now, r.since]),
    [
      ['orca:/w/landing', 'landing #12', 'working', '', 'Redo the hero', 'Cutting the image. Then the copy.', 50],
      ['orca:/w/docs', 'docs', 'stuck', 'prompt', 'Install guide', 'waits at a prompt in Orca', 70],
    ],
  )
  assert.equal(rows[0].ceo, undefined)
  assert.equal(rows[1].ceo?.text, 'CEO looks at it.')
  assert.deepEqual(orcaAgentRows(null, new Set(), new Set()), [])
})

test('handed back today: merged, without a change, or closed with words, newest first', () => {
  const day = NOW - 12 * H
  const done = (id: string, over: Partial<BoardTask>) => task(id, { state: 'done', stage: 'done', ...over })
  const tasks = [
    done('maelstrom/1', { title: 'docs(ops): four agents', msg: 'Merged: https://github.com/a/b/pull/818. Freed 3 MB of temporary files.', pr: 'https://github.com/a/b/pull/818' }),
    done('maelstrom/2', { title: 'repo-janitor', msg: 'Janitor pass is done and nothing was removed. No code changed. No change needed.' }),
    done('maelstrom/3', { title: 'feat: records', msg: 'Replaced by MB-699 (adds TikTok records)' }),
    done('maelstrom/4', { title: 'feat: yesterday', msg: 'Merged' }),
    done('maelstrom/5', { title: 'You: submit it', app: '', msg: 'Christoph did it' }),
    task('maelstrom/6', { title: 'feat: still working' }),
    done('maelstrom/7', { title: 'chore: ready', msg: 'Ready for review: the link was never lost. I sent nothing. No change needed.' }),
  ]
  const f = facts([
    fact('maelstrom/1', { at: NOW - H, mergedAt: NOW - 2 * H, prState: 'merged' }),
    fact('maelstrom/2', { at: NOW - 3 * H }),
    fact('maelstrom/3', { at: NOW - 4 * H }),
    fact('maelstrom/4', { at: day - H, mergedAt: day - H }),
    fact('maelstrom/5', { at: NOW - H }),
    fact('maelstrom/6'),
    fact('maelstrom/7', { at: NOW - 5 * H }),
  ])
  const rows = handedRows(tasks, f, [], day)
  assert.deepEqual(
    rows.map((r) => [r.ref, r.kind, r.note, r.link?.label ?? '']),
    [
      ['MB-1', 'merged', 'PR #818', 'PR #818'],
      ['MB-2', 'none', 'Janitor pass is done and nothing was removed.', ''],
      ['MB-3', 'closed', 'Replaced by MB-699 (adds TikTok records)', ''],
      ['MB-7', 'none', 'The link was never lost. I sent nothing.', ''],
    ],
  )
  assert.equal(rows[0].line, 'Four agents')
  assert.equal(rows[0].product, 'ops')
  assert.equal(rows[0].at, NOW - 2 * H)
})

test('tasks on nobody’s desk, verdicts, model names and titles', () => {
  const tasks = [
    task('a/1', { state: 'idle', stage: 'todo' }),
    task('a/2', { state: 'idle', stage: 'todo', app: '', title: 'You: his own' }),
    task('a/3', { state: 'idle', stage: 'stopped' }),
    task('a/4', { state: 'idle', stage: 'todo' }),
    task('a/5'),
  ]
  assert.deepEqual(idleOf(tasks, new Set(['a/4'])), { todo: 1, stopped: 1 })

  assert.equal(verdictOf({ meets: true, findings: [{ severity: 'minor' }, { severity: 'minor' }] }), 'pass, 2 minor')
  assert.equal(verdictOf({ meets: false, findings: [{ severity: 'minor' }, { severity: 'major' }] }), 'fail, 1 major, 1 minor')
  assert.equal(verdictOf({ meets: true }), 'pass')
  assert.equal(verdictOf(null), '')
  assert.equal(verdictOf({ findings: [] }), '')

  assert.equal(modelLabel('claude-fable-5-2'), 'Fable 5.2')
  assert.equal(modelLabel('claude-opus-5-5'), 'Opus 5.5')
  assert.equal(modelLabel('codex/gpt-5.5'), 'GPT 5.5')
  assert.equal(modelLabel('sonnet'), 'Sonnet')
  assert.equal(modelLabel(''), '')

  assert.equal(plainTitle('You: feat(wavedance): request indexing'), 'Request indexing')
  assert.equal(plainTitle('repo-janitor'), 'Repo-janitor')
  assert.equal(scopeOf('feat(Wavedance): x', 'maelstrom'), 'wavedance')
  assert.equal(scopeOf('chore: x', 'maelstrom'), 'maelstrom')
  assert.equal(firstSentence('Stop now. Then commit.', 200), 'Stop now. Then commit.')
  assert.equal(firstSentence('This is the first sentence of it. And a second one.', 200), 'This is the first sentence of it.')
  assert.equal(firstSentence('one two three four five six seven', 20), 'one two three four…')
})
