import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { Snapshot } from './protocol'

const SNAP: Snapshot = {
  at: Date.now(),
  error: '',
  company: 'Acme',
  numbers: {
    days: 7,
    range: '2026-11-25 to 2026-12-01',
    generatedAt: Date.now(),
    kpis: [
      { label: 'Visitors', value: '181', change: '-26%', note: '' },
      { label: 'Revenue', value: '€4.90', change: 'new', note: '1 sale' },
    ],
    score: 176.24,
    counts: '14 of 21 sites with visitors',
    traffic: 'direct 81%',
    sites: [
      {
        id: 's1',
        name: 'wavedance',
        domain: 'wave.dance',
        visitors: 57,
        change: '-12%',
        pageviews: 74,
        days: [9, 7, 12],
        dr: 17.5,
        aeo: 93,
        eurWeek: 16.78,
      },
    ],
    quiet: 7,
  },
}

test('shows the numbers and the sites', async () => {
  const host = mockHost({ requests: { 'numbers.get': () => SNAP } })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ text: 'agentsgym · Acme' }))
  assert.ok(view.summary().some((l) => l.includes('€4.90')))
  assert.ok(view.summary().some((l) => l.includes('Table "Sites": 1 row')))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a failed read says so', async () => {
  const host = mockHost({
    requests: {
      'numbers.get': () => {
        throw new Error('HTTP 401')
      },
    },
  })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.summary().some((l) => l.includes('Could not read agentsgym')))
  await view.unmount()
})
