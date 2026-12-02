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
  await view.press({ text: 'Open' })
  await view.press({ text: 'Done' })
  assert.deepEqual(done, [])
  await view.press({ text: 'Yes, mark done' })
  assert.deepEqual(done, ['maelstrom/454'])
  await view.unmount()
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
