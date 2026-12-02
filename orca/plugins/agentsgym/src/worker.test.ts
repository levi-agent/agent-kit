// The worker over a mock host with a fake HTTP call and .env; no network, no key.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The machine's HQ config, as agent-kit orca install writes it: the plugin reads the company from it.
process.env.ORCA_HQ_CONFIG = join(mkdtempSync(join(tmpdir(), 'hq-')), 'config.json')
writeFileSync(
  process.env.ORCA_HQ_CONFIG,
  JSON.stringify({ company: 'Acme', repoPath: '/repo', agentsgym: { host: 'https://t.example.test', title: 'Acme' } }),
)
import { change, money, shape } from './shape'
import { activateWith, type Http, keyOf, parseNumbers, type ReadEnv } from './worker'

const CONTROL = {
  generated_at: '2026-12-01T09:46:28.117Z',
  range: { from: '2026-11-25', to: '2026-12-01', days: 7 },
  kpis: {
    visitors: { value: 181, previous: 245 },
    signups: { value: 7, previous: 0 },
    revenue: { currency: 'eur', cents: 490, sales: 1, previous_cents: 0 },
    search_clicks: { value: 3, previous: 1 },
  },
  counts: { sites: 21, sites_active: 14, brief_open: 45, feedback_new: 15 },
  score: { eur_per_week: 176.24 },
  mix: {
    groups: [
      { label: 'Search', share: 3 },
      { label: 'Direct', share: 81 },
    ],
  },
  sites: [
    {
      id: 's1',
      name: 'wavedance',
      domain: 'wave.dance',
      visitors: 57,
      visitors_previous: 65,
      pageviews: 74,
      sparkline: [9, 7, 7, 12, 7, 5, 10],
      authority: { domain_rating: 17.5 },
      aeo: { score: 93 },
      score: { eur_per_week: 16.78 },
    },
    { id: 's2', name: 'quiet', visitors: 0, visitors_previous: 0, sparkline: [] },
  ],
}

function activate(run: Run) {
  return { default: (orca: Parameters<typeof activateWith>[0]) => activateWith(orca, run) }
}

test('shape: KPIs with change, money, traffic sorted, quiet sites counted apart', () => {
  const n = shape(CONTROL, 7)
  assert.deepEqual(
    n.kpis.map((k) => [k.label, k.value, k.change]),
    [
      ['Visitors', '181', '-26%'],
      ['Sign-ups', '7', 'new'],
      ['Revenue', '€4.90', 'new'],
      ['Google clicks', '3', '+200%'],
    ],
  )
  assert.equal(n.score, 176.24)
  assert.equal(n.traffic, 'direct 81% · search 3%')
  assert.equal(n.sites.length, 1)
  assert.equal(n.quiet, 1)
  assert.equal(n.sites[0].change, '-12%')
  assert.equal(change(0, 0), '')
  assert.equal(money(1234, 'chf'), '12.34 CHF')
  assert.equal(shape(null, 7).kpis[0].value, 'n/a')
})

const ENV = 'FOO=1\nAGENTSGYM_API_KEY="ak_read"\nAGENTSGYM_WRITE_KEY=ak_write\n'
const readEnv: ReadEnv = async () => ENV

test('keyOf takes the write key first, strips quotes, and is empty without a key', () => {
  assert.equal(keyOf(ENV), 'ak_write')
  assert.equal(keyOf('AGENTSGYM_API_KEY="ak_read"'), 'ak_read')
  assert.equal(keyOf('FOO=1'), '')
})

test('reads once, keeps the answer five minutes, asks the control API with the key and the window', async () => {
  const calls: string[] = []
  const http: Http = async (url, key) => {
    calls.push(`${url} ${key}`)
    return { status: 200, text: JSON.stringify(CONTROL) }
  }
  const worker = await mountWorker(
    { default: (o: Parameters<typeof activateWith>[0]) => activateWith(o, http, readEnv) },
    { host: mockHost({ settings: { repoPath: '/repo' } }) },
  )
  const first = await worker.request('numbers.get', { days: 30 })
  assert.equal(first.numbers?.days, 30)
  assert.equal(calls[0], 'https://t.example.test/api/v1/control?days=30 ak_write')
  await worker.request('numbers.get', { days: 30 })
  assert.equal(calls.length, 1)
  await worker.request('numbers.get', { days: 30, fresh: true })
  assert.equal(calls.length, 2)
  // An unknown window falls back to 7.
  await worker.request('numbers.get', { days: 5 })
  assert.match(calls[2], /days=7 /)
  await worker.deactivate()
})

test('a failed read keeps the last numbers and says why', async () => {
  let status = 200
  const http: Http = async () => ({ status, text: status === 200 ? JSON.stringify(CONTROL) : 'no' })
  const worker = await mountWorker(
    { default: (o: Parameters<typeof activateWith>[0]) => activateWith(o, http, readEnv) },
    { host: mockHost({}) },
  )
  await worker.request('numbers.get', { days: 7, fresh: true })
  status = 401
  const snap = await worker.request('numbers.get', { days: 7, fresh: true })
  assert.equal(snap.numbers?.kpis[0].value, '181')
  assert.match(snap.error, /HTTP 401 from agentsgym/)
  await worker.deactivate()
})

test('no key in the .env is a readable error', async () => {
  const worker = await mountWorker(
    {
      default: (o: Parameters<typeof activateWith>[0]) =>
        activateWith(
          o,
          async () => ({ status: 200, text: '{}' }),
          async () => 'FOO=1',
        ),
    },
    { host: mockHost({}) },
  )
  const snap = await worker.request('numbers.get', { days: 7, fresh: true })
  assert.match(snap.error, /no AGENTSGYM_API_KEY/)
  await worker.deactivate()
})

test('a text answer becomes a readable error with its first line', async () => {
  const text =
    'agentsgym · Maelstrom  last 7 days (2026-11-26 to 2026-12-02) against the 7 before · read 08:39 UTC\n\nvisitors 156 -27%\n'
  assert.throws(() => parseNumbers(text), /first line: "agentsgym · Maelstrom/)
  assert.throws(() => parseNumbers(''), /\(empty answer\)/)
  assert.deepEqual(parseNumbers('{"a":1}'), { a: 1 })
})
