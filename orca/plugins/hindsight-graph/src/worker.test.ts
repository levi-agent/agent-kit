// The worker over a mock host with a fake gateway; the answers follow Hindsight's recall schema.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The machine's HQ config, as agent-kit orca install writes it: the plugin reads the company from it.
process.env.ORCA_HQ_CONFIG = join(mkdtempSync(join(tmpdir(), 'hq-')), 'config.json')
writeFileSync(
  process.env.ORCA_HQ_CONFIG,
  JSON.stringify({ hindsight: { banks: ['personal', 'acme'], keychainService: 'acme brain' } }),
)
import { toEntities } from './graph'
import { activateWith, type Http, rpcResult } from './worker'

const RESULTS = [
  { id: '1', text: 'Christoph runs Maelstrom with agents.', entities: ['Christoph', 'Maelstrom'] },
  { id: '2', text: 'Maelstrom ships Wavedance.', entities: ['Maelstrom', { name: 'Wavedance' }] },
  { id: '3', text: 'Christoph decided on Orca.', entities: ['Christoph', 'Orca', 'Christoph'] },
]

function gateway(calls: string[], missing = new Set<string>()): Http {
  return async (url, init) => {
    const bank = /\/mcp\/([a-z]+)\//.exec(url)?.[1] ?? ''
    const msg = JSON.parse(init.body)
    calls.push(`${bank}:${msg.method}${msg.params?.name ? `:${msg.params.name}` : ''}`)
    const sse = (result: unknown) =>
      `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`
    if (msg.method === 'initialize') return { status: 200, sessionId: 's1', text: sse({}) }
    if (msg.method === 'notifications/initialized') return { status: 202, sessionId: '', text: '' }
    const name = msg.params.name
    if (missing.has(bank))
      return {
        status: 200,
        sessionId: '',
        text: sse({ structuredContent: { error: `Bank '${bank}' not found`, results: [] } }),
      }
    return {
      status: 200,
      sessionId: '',
      text: sse({
        structuredContent:
          name === 'recall'
            ? { results: RESULTS }
            : { items: [{ id: 'm1', name: 'Weekly profit' }] },
      }),
    }
  }
}

test('entities count mentions once per fact and link what appears together', () => {
  const { facts, entities } = toEntities(RESULTS)
  assert.equal(facts, 3)
  const christoph = entities.find((e) => e.name === 'Christoph')
  assert.equal(christoph?.mentions, 2)
  assert.deepEqual(christoph?.links.map((l) => l.name).sort(), ['Maelstrom', 'Orca'])
  assert.equal(entities[0].name, 'Christoph')
  assert.deepEqual(toEntities(null), { facts: 0, entities: [] })
})

test('rpcResult reads an event stream and a plain JSON answer, and throws a JSON-RPC error', () => {
  assert.deepEqual(rpcResult('event: message\ndata: {"result":{"a":1}}\n\n'), { a: 1 })
  assert.deepEqual(rpcResult('{"result":{"b":2}}'), { b: 2 })
  assert.throws(() => rpcResult('{"error":{"message":"nope"}}'), /nope/)
})

test('reads each bank through its own session, only recall and list_mental_models', async () => {
  const calls: string[] = []
  const worker = await mountWorker(
    {
      default: (o: Parameters<typeof activateWith>[0]) =>
        activateWith(o, gateway(calls), async () => 'k'),
    },
    { host: mockHost({ settings: { banks: 'personal,maelstrom' } }) },
  )
  const snap = await worker.request('brain.get', { fresh: true })
  assert.deepEqual(
    snap.banks.map((b) => [b.bank, b.facts, b.models]),
    [
      ['personal', 3, ['Weekly profit']],
      ['maelstrom', 3, ['Weekly profit']],
    ],
  )
  const tools = new Set(calls.filter((c) => c.includes(':tools/call:')).map((c) => c.split(':')[2]))
  assert.deepEqual([...tools].sort(), ['list_mental_models', 'recall'])
  await worker.deactivate()
})

test('a bank that does not exist is a note on that bank, not a failed read', async () => {
  const worker = await mountWorker(
    {
      default: (o: Parameters<typeof activateWith>[0]) =>
        activateWith(o, gateway([], new Set(['personal'])), async () => ''),
    },
    { host: mockHost({ settings: { banks: 'personal,interests' } }) },
  )
  const snap = await worker.request('brain.get', { fresh: true })
  assert.match(snap.banks[0].error, /not found/)
  assert.equal(snap.banks[1].facts, 3)
  assert.equal(snap.error, '')
  await worker.deactivate()
})

test('a refused key says which bank and why', async () => {
  const http: Http = async () => ({ status: 403, sessionId: '', text: '{"error":"banks"}' })
  const worker = await mountWorker(
    { default: (o: Parameters<typeof activateWith>[0]) => activateWith(o, http, async () => 'k') },
    { host: mockHost({ settings: { banks: 'leverage' } }) },
  )
  const snap = await worker.request('brain.get', { fresh: true })
  assert.match(snap.banks[0].error, /refused leverage \(403\): banks/)
  await worker.deactivate()
})

test('without settings the banks come from the HQ config', async () => {
  const calls: string[] = []
  const worker = await mountWorker(
    {
      default: (o: Parameters<typeof activateWith>[0]) =>
        activateWith(o, gateway(calls), async () => 'k'),
    },
    { host: mockHost({ settings: {} }) },
  )
  const snap = await worker.request('brain.get', { fresh: true })
  assert.deepEqual(
    snap.banks.map((b) => b.bank),
    ['personal', 'acme'],
  )
})
