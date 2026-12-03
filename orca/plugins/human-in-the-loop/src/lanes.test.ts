// Stages, the open/close log and the last-looked mark: pure code, no host.
import { assert, test } from 'orca/testing'
import { arrivalHours, heat, results, updateLog } from './log'
import type { LogEntry, ProductStage, Row } from './protocol'
import { inScope } from './rows'
import { gridOf, stageFor, stagesOf, withStages } from './stages'

const row = (over: Partial<Row>): Row => ({
  id: 'task:maelstrom/1',
  ref: 'MB-1',
  kind: 'you',
  group: 'do',
  unblocks: '',
  rank: 1,
  product: 'maelstrom',
  line: 'a thing',
  why: '',
  summary: '',
  links: [],
  ci: '',
  at: 1000,
  canApprove: false,
  task: 'maelstrom/1',
  github: null,
  ...over,
})

const STAGES: ProductStage[] = [
  { product: 'wavedance', stage: 'build', blocker: '' },
  { product: 'tinybreath', stage: 'launch', blocker: '' },
]

test('stagesOf keeps products with a known stage and drops sites', () => {
  const out = stagesOf([
    { product: 'wavedance', stage: 'build', blocker: 'a paid step' },
    { product: 'cbiering-com', kind: 'site', stage: null },
    { product: 'x', stage: 'nonsense' },
  ])
  assert.deepEqual(out, [{ product: 'wavedance', stage: 'build', blocker: 'a paid step' }])
  assert.deepEqual(stagesOf('nope'), [])
})

test('an ask sits in its product stage; words about ads or launch point further on', () => {
  assert.equal(stageFor(row({ line: 'feat(wavedance): fix the icon' }), STAGES), 'build')
  assert.equal(stageFor(row({ line: 'feat(wavedance): launch the X ads' }), STAGES), 'monetise')
  assert.equal(stageFor(row({ line: 'feat(wavedance): upload the video' }), STAGES), 'launch')
  // never earlier than the product's own stage
  assert.equal(stageFor(row({ line: 'feat(tinybreath): upload it' }), STAGES), 'launch')
  assert.equal(stageFor(row({ line: 'feat(ops): the loop' }), STAGES), '')
})

test('the grid puts asks under their stage and company asks in a line without one', () => {
  const rows = withStages(
    [
      row({ id: 'a', ref: 'MB-2', line: 'feat(wavedance): launch the ads' }),
      row({ id: 'b', ref: 'MB-3', line: 'feat(wavedance): fix it' }),
      row({ id: 'c', ref: 'MB-4', line: 'feat(ops): brain' }),
    ],
    STAGES,
  )
  const g = gridOf(rows, STAGES)
  assert.deepEqual(g.stages, ['build', 'launch', 'proof', 'monetise'])
  assert.deepEqual(g.lines.map((l) => l.name), ['wavedance', 'company'])
  assert.deepEqual(g.lines[0].cells, { monetise: ['a'], build: ['b'] })
  assert.deepEqual(g.lines[1].cells, { '': ['c'] })
})

test('a board ask the review list held (maelstrom/490) stays open as the board row (task:maelstrom/490)', () => {
  let log = updateLog([], [row({ id: 'maelstrom/490', at: 500 })], 2000, true)
  log = updateLog(log, [row({ id: 'task:maelstrom/490' })], 3000, true)
  assert.equal(log.length, 1)
  assert.equal(log[0].closed, 0)
  assert.equal(log[0].id, 'task:maelstrom/490')
  assert.equal(log[0].opened, 500)
  assert.deepEqual(results(log, 0), [])
  log = updateLog(log, [], 4000, true)
  assert.equal(log[0].closed, 4000)
})

test('the log opens an entry per new ask and closes it when the ask is gone', () => {
  const a = row({ id: 'a', at: 500 })
  let log = updateLog([], [a, row({ id: 'b' })], 2000, true)
  assert.equal(log.length, 2)
  assert.equal(log[0].opened, 500)
  assert.equal(log[1].closed, 0)
  log = updateLog(log, [a], 3000, true)
  assert.equal(log.find((e) => e.id === 'b')?.closed, 3000)
  assert.equal(log.find((e) => e.id === 'a')?.closed, 0)
  // an ask that comes back opens a new entry
  log = updateLog(log, [a, row({ id: 'b' })], 4000, true)
  assert.equal(log.filter((e) => e.id === 'b').length, 2)
})

test('a partial read closes nothing', () => {
  const log = updateLog([], [row({ id: 'a' })], 1000, true)
  const after = updateLog(log, [], 2000, false)
  assert.equal(after[0].closed, 0)
})

test('results are the asks closed after the mark, newest first; hours count first reads', () => {
  const e = (id: string, closed: number): LogEntry => ({
    id,
    ref: id,
    line: '',
    product: '',
    kind: 'you',
    opened: 0,
    seen: new Date(2026, 11, 2, 9, 30).getTime(),
    closed,
  })
  const log = [e('old', 100), e('new', 900), e('newer', 950), e('open', 0)]
  assert.deepEqual(results(log, 500).map((x) => x.id), ['newer', 'new'])
  assert.equal(arrivalHours(log)[9], 4)
})

test('heat counts an ask in every hour it was open and marks hours to come', () => {
  const noon = new Date(2026, 11, 2, 12, 30).getTime()
  const at = (h: number) => new Date(2026, 11, 2, h, 15).getTime()
  const e: LogEntry = { id: 'a', ref: 'a', line: '', product: '', kind: 'you', opened: at(9), seen: at(9), closed: at(11) }
  const g = heat([e, { ...e, id: 'b', closed: 0 }], noon)
  assert.equal(g.length, 7)
  const today = g[6]
  assert.equal(today[8], 0)
  assert.equal(today[9], 2)
  assert.equal(today[11], 2)
  assert.equal(today[12], 1)
  assert.equal(today[13], -1)
  assert.equal(g[5][9], 0)
})

test('the repo filter keeps the configured repos by default and shows all on request', () => {
  const rows = [
    row({ id: 'a', repo: 'maelstrom' }),
    row({ id: 'b', repo: 'agent-kit' }),
    row({ id: 'c', repo: 'leverage', product: 'leverage' }),
    row({ id: 'd', repo: undefined }),
  ]
  const repos = ['maelstrom', 'agent-kit']
  assert.deepEqual(inScope(rows, false, repos).map((r) => r.id), ['a', 'b', 'd'])
  assert.deepEqual(inScope(rows, true, repos).map((r) => r.id), ['a', 'b', 'c', 'd'])
  assert.deepEqual(inScope(rows, false, []).map((r) => r.id), ['a', 'b', 'c', 'd'])
})
