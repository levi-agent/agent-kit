// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { Snapshot } from './protocol'

const SNAP: Snapshot = {
  at: Date.now(),
  error: '',
  partial: [],
  rows: [
    {
      id: 'maelstrom/671',
      ref: 'MB-671 #779',
      kind: 'result',
      group: 'approve',
      unblocks: 'Merges the work and frees its agent',
      rank: 80,
      task: 'maelstrom/671',
      github: null,
      product: 'ops',
      line: 'the loop is built',
      why: 'Result to ship',
      summary: '## Ask\nShip it.',
      links: [{ url: 'https://github.com/biering/maelstrom/pull/779', label: 'Pull request' }],
      ci: 'passing',
      at: Date.now() - 60_000,
      canApprove: true,
    },
  ],
}

test('approve asks once more before it runs', async () => {
  const approved: string[] = []
  const host = mockHost({
    requests: {
      'review.list': () => SNAP,
      'review.approve': ({ id }) => {
        approved.push(id)
        return { ok: true, message: 'Approving…' }
      },
    },
  })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ text: 'Human in the loop' }))
  await view.press({ text: 'Approve and merge' })
  assert.deepEqual(approved, [])
  await view.press({ text: 'Yes, approve MB-671' })
  assert.deepEqual(approved, ['maelstrom/671'])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('an empty list says nothing waits', async () => {
  const host = mockHost({ requests: { 'review.list': () => ({ ...SNAP, rows: [] }) } })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.summary().some((line) => line.includes('Nothing to approve')))
  await view.unmount()
})

test('done on a You: task asks once more, then sends it', async () => {
  const done: string[] = []
  const you = {
    ...SNAP.rows[0],
    id: 'task:maelstrom/454',
    kind: 'you',
    group: 'do' as const,
    task: 'maelstrom/454',
    github: null,
    canApprove: false,
    line: 'launch the ads',
  }
  const host = mockHost({
    requests: {
      'review.list': () => ({ ...SNAP, rows: [you] }),
      'task.done': ({ task }) => {
        done.push(task)
        return { ok: true, message: 'Marked done; the CEO is told.' }
      },
    },
  })
  const view = await mount(panel, { host })
  await view.settled()
  await view.press({ text: 'Done' })
  assert.deepEqual(done, [])
  await view.press({ text: 'Yes, mark done' })
  assert.deepEqual(done, ['maelstrom/454'])
  await view.unmount()
})

/** A board task as the worker shapes it (rows.ts boardRows), of one kind. */
const task = (kind: string, extra: Record<string, unknown> = {}) => ({
  ...SNAP.rows[0],
  id: `task:maelstrom/${kind}`,
  ref: 'MB-490',
  kind,
  group: (kind === 'you' || kind === 'auth' ? 'do' : kind === 'permission' ? 'approve' : 'decide') as
    | 'do'
    | 'approve'
    | 'decide',
  unblocks: kind === 'you' ? 'Lets the CEO carry on with the next step' : 'Lets a stopped agent continue',
  task: `maelstrom/${kind}`,
  canApprove: false,
  summary: '',
  links: [],
  line: 'a step',
  ...extra,
})

/** The panel with one row, its requests recorded. */
async function one(row: ReturnType<typeof task>) {
  const sent: { what: string; input: Record<string, unknown> }[] = []
  const host = mockHost({
    requests: {
      'review.list': () => ({ ...SNAP, rows: [row] }),
      'review.approve': (input) => {
        sent.push({ what: 'approve', input })
        return { ok: true, message: '' }
      },
      'task.done': (input) => {
        sent.push({ what: 'done', input })
        return { ok: true, message: 'ok' }
      },
      'task.answer': (input) => {
        sent.push({ what: 'answer', input })
        return { ok: true, message: 'ok' }
      },
    },
  })
  const view = await mount(panel, { host })
  await view.settled()
  // The Do lane opens by itself when nothing waits to approve.
  if (row.group === 'do') await view.select({ type: 'Tabs' }, 'do')
  return { view, sent, host }
}

const NO_APPROVE = /Approve, build it|Approve and merge|Yes, approve|Merges the work|frees its agent|Read the memo/

test('a You: task card says what he does: You: and the action, minutes and wait, Open and Done first', async () => {
  const { view, sent, host } = await one(
    task('you', {
      ref: 'MB-490',
      repo: 'maelstrom',
      line: '3 console clicks: Validate fix, PerplexityBot, 4…',
      action: 'Request indexing for 4 wave.dance pages',
      minutes: 3,
      ask: '4 Request indexing clicks for wave.dance (3 minutes).',
      why: 'Waits for you: 3 console clicks',
      at: Date.now() - 7 * 86_400_000,
      summary: 'Ask: 4 Request indexing clicks for wave.dance (3 minutes).\n\n1. https://search.google.com/a',
      links: [
        { url: 'https://search.google.com/a', label: 'search.google.com · a' },
        { url: 'https://search.google.com/b', label: 'search.google.com · b' },
      ],
    }),
  )
  const text = view.summary().join('\n')
  assert.equal(NO_APPROVE.test(text), false)
  assert.equal(/Waits for you/.test(text), false)
  assert.ok(view.find({ text: 'You: Request indexing for 4 wave.dance pages' }))
  assert.ok(view.find({ text: '3 min · Lets the CEO carry on with the next step · waiting 7 d' }))
  assert.ok(view.find({ text: 'MB-490 · maelstrom' }))
  await view.press({ text: 'Open' })
  assert.equal(JSON.stringify(host.callsOf('shell.openExternal')).includes('https://search.google.com/a'), true)
  assert.ok(view.find({ text: 'Done' }))
  assert.ok(view.find({ text: 'Read the memo' }))
  // Answer opens the task: its Ask, its steps, its links as buttons, the box for his words.
  await view.press({ text: 'Answer' })
  assert.equal(NO_APPROVE.test(view.summary().join('\n')), false)
  assert.ok(view.find({ text: '4 Request indexing clicks for wave.dance (3 minutes).' }))
  assert.ok(view.find({ text: 'search.google.com · b' }))
  await view.type({ type: 'Textarea' }, 'skipped part C')
  await view.press({ text: 'Answer' })
  assert.deepEqual(sent, [
    { what: 'answer', input: { task: 'maelstrom/you', kind: 'you', title: '3 console clicks: Validate fix, PerplexityBot, 4…', text: 'skipped part C' } },
  ])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('MB-427, a login an agent waits for: You: and the action, Done and Answer, no Open without a link', async () => {
  const { view, sent } = await one(
    task('auth', {
      ref: 'MB-427',
      repo: 'maelstrom',
      line: 'chore(wavedance): sandbox licence for dev builds on the mini',
      action: 'Raise the wavedance License Keys activation limit to 5 on sandbox.polar.sh (org cbiering)',
      minutes: 5,
      unblocks: 'Gives an agent the login or key it waits for',
    }),
  )
  assert.equal(NO_APPROVE.test(view.summary().join('\n')), false)
  assert.ok(view.find({ text: 'You: Raise the wavedance License Keys activation limit to 5 on sandbox.polar.sh (org cbiering)' }))
  assert.equal(view.find({ text: 'Open' }), null)
  await view.press({ text: 'Done' })
  await view.press({ text: 'Yes, it is set' })
  assert.deepEqual(sent.map((s) => s.what), ['done'])
  await view.unmount()
})

test("an agent's question is answered: Answer sends its words, no Done, no Approve", async () => {
  const { view, sent } = await one(task('ask'))
  assert.equal(NO_APPROVE.test(view.summary().join('\n')), false)
  assert.equal(view.find({ text: 'Done' }), null)
  await view.press({ text: 'Answer' })
  await view.type({ type: 'Textarea' }, 'use plan B')
  await view.press({ text: 'Answer' })
  assert.deepEqual(sent.map((s) => [s.what, s.input.kind, s.input.text]), [['answer', 'ask', 'use plan B']])
  await view.unmount()
})

test("an Orca worktree's 'Needs you' gets the You: card: its action, Answer first, the answer goes to its agent", async () => {
  const backs: { id: string; text: string }[] = []
  const orcaAsk = {
    ...SNAP.rows[0],
    id: 'orca:/o/maelstrom/lic',
    ref: 'lic',
    kind: 'question',
    group: 'decide' as const,
    task: '',
    canApprove: false,
    repo: 'maelstrom',
    line: '5 min: raise the licence limit to 5 on sandbox.polar.sh',
    action: 'Raise the licence limit to 5 on sandbox.polar.sh',
    minutes: 5,
    unblocks: 'Its agent goes on',
    links: [],
    summary: '',
  }
  const host = mockHost({
    requests: {
      'review.list': () => ({ ...SNAP, rows: [orcaAsk] }),
      'review.back': (input) => {
        backs.push(input)
        return { ok: true, message: 'Sending back…' }
      },
    },
  })
  const view = await mount(panel, { host })
  await view.settled()
  assert.equal(NO_APPROVE.test(view.summary().join('\n')), false)
  assert.ok(view.find({ text: 'You: Raise the licence limit to 5 on sandbox.polar.sh' }))
  assert.ok(view.find({ text: 'lic · maelstrom' }))
  await view.press({ text: 'Answer' })
  await view.type({ type: 'Textarea' }, 'done, limit is 5')
  await view.press({ text: 'Send answer' })
  assert.deepEqual(backs, [{ id: 'orca:/o/maelstrom/lic', text: 'done, limit is 5' }])
  await view.unmount()
})

test('a permission is granted with its confirm step; a login ask is done when it is set', async () => {
  const perm = await one(task('permission'))
  assert.equal(NO_APPROVE.test(perm.view.summary().join('\n')), false)
  await perm.view.press({ text: 'Grant it' })
  assert.equal(perm.sent.length, 0)
  await perm.view.press({ text: 'Yes, grant it' })
  assert.deepEqual(perm.sent.map((s) => [s.what, s.input.kind, s.input.text]), [['done', 'ask', 'Yes, go ahead.']])
  await perm.view.unmount()
  const auth = await one(task('auth'))
  assert.equal(NO_APPROVE.test(auth.view.summary().join('\n')), false)
  await auth.view.press({ text: 'Done' })
  await auth.view.press({ text: 'Yes, it is set' })
  assert.deepEqual(auth.sent.map((s) => s.what), ['done'])
  await auth.view.unmount()
})

test('a lane shows its count and its oldest wait; the sidebar opens on the first lane with asks', async () => {
  const you = { ...SNAP.rows[0], id: 'task:maelstrom/9', group: 'do' as const, kind: 'you', canApprove: false, task: 'maelstrom/9' }
  const host = mockHost({ requests: { 'review.list': () => ({ ...SNAP, rows: [SNAP.rows[0], you] }) } })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ type: 'Tab', label: 'Approve 1' }))
  assert.ok(view.find({ type: 'Tab', label: 'Do 1' }))
  assert.ok(view.find({ text: /oldest/ }))
  await view.unmount()
})

test('the Results lane lists what closed since he last looked', async () => {
  const closed = { id: 'x', ref: 'MB-5', line: 'pick the logo', product: 'maelstrom', kind: 'you', opened: 0, seen: 0, closed: Date.now() }
  const host = mockHost({
    requests: { 'review.list': () => ({ ...SNAP, rows: [], results: [closed], looked: Date.now() - 1000 }) },
  })
  const view = await mount(panel, { host })
  await view.settled()
  await view.select({ type: 'Tabs' }, 'results')
  assert.ok(view.find({ text: /MB-5 · pick the logo/ }))
  await view.unmount()
})

test('the stage grid puts an ask under the product it unblocks', async () => {
  const host = mockHost({
    requests: {
      'review.list': () => ({
        ...SNAP,
        rows: [{ ...SNAP.rows[0], stage: 'launch', productKey: 'wavedance' }],
        stages: [{ product: 'wavedance', stage: 'build', blocker: '' }],
      }),
    },
  })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ text: 'wavedance' }))
  assert.ok(view.find({ text: 'in build' }))
  await view.unmount()
})
