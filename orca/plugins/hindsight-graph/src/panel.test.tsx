import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { Snapshot } from './protocol'

const SNAP: Snapshot = {
  at: Date.now(),
  error: '',
  banks: [
    {
      bank: 'maelstrom',
      error: '',
      facts: 3,
      models: ['Weekly profit'],
      entities: [
        {
          name: 'Maelstrom',
          mentions: 2,
          links: [{ name: 'Wavedance', shared: 1 }],
          facts: ['Maelstrom ships Wavedance.'],
        },
      ],
    },
  ],
}

test('shows banks with their entities', async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'brain.get': () => SNAP } }) })
  await view.settled()
  assert.ok(view.find({ text: 'Brain' }))
  assert.ok(view.summary().some((l) => l.includes('maelstrom entities')))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('an empty brain says why', async () => {
  const empty: Snapshot = {
    at: Date.now(),
    error: '',
    banks: [
      { bank: 'personal', error: "Bank 'personal' not found", facts: 0, models: [], entities: [] },
    ],
  }
  const view = await mount(panel, { host: mockHost({ requests: { 'brain.get': () => empty } }) })
  await view.settled()
  assert.ok(view.summary().some((l) => l.includes('The brain holds nothing yet')))
  await view.unmount()
})
