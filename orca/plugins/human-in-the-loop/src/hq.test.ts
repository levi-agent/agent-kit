// KIT-34: a MacBook with an ssh host reads the HQ config from the host, keeps a copy in plugin storage and
// uses it while the host is away. This Mac's own settings still win where they are set.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { COMPANY, mergeHq } from './config'
import { activateWith, type Run } from './worker'

const NEUTRAL = structuredClone(COMPANY)

/** Each test starts from the neutral values and a temp folder for this Mac's HQ config (no file in it yet). */
async function fresh(): Promise<{ dir: string; file: string; done: () => Promise<void> }> {
  Object.assign(COMPANY, structuredClone(NEUTRAL))
  const dir = await mkdtemp(join(tmpdir(), 'hitl-hq-'))
  const file = join(dir, 'config.json')
  process.env.ORCA_HQ_CONFIG = file
  return { dir, file, done: () => rm(dir, { recursive: true, force: true }) }
}

/** The mini's HQ config, as `agent-kit orca install` writes it there. */
const MINI = {
  company: 'Maelstrom',
  owner: 'Christoph',
  repoPath: '/Users/lucy/maelstrom',
  boardPath: '/Users/lucy/board',
  refPrefix: { maelstrom: 'MB' },
  ceo: { name: 'Lucy', worktree: '/Users/lucy/maelstrom-ceo', title: 'CEO' },
}

type Call = { host: string; cmd: string }

/** The command that reads a host's HQ config (where agent-kit orca install writes it, or ORCA_HQ_CONFIG there). */
const HQ_CMD = /\.orca-hq\}?\/config\.json/

/** The mini over ssh: answers its HQ config (or is away) and an empty board; records every command. */
function mini(calls: Call[], state: { up: boolean; hq: object }): Run {
  return async (file, args) => {
    assert.equal(file, '/usr/bin/ssh')
    const host = args[args.length - 2]
    const cmd = args[args.length - 1]
    calls.push({ host, cmd })
    if (!state.up) throw new Error('ssh: connect to host mini port 22: Operation timed out')
    if (HQ_CMD.test(cmd)) return JSON.stringify(state.hq)
    if (cmd.includes("/orca' ")) return JSON.stringify({ ok: true, result: { worktrees: [], repos: [] } })
    if (cmd.includes("' '-e' '")) return JSON.stringify({ v: 1, tasks: [], inbox: [] })
    if (cmd.includes('herdr-projects')) return '[]'
    if (cmd.includes("'review' 'list'")) return JSON.stringify({ items: [], errors: [] })
    return ''
  }
}

const mount = (run: Run, host: ReturnType<typeof mockHost>) =>
  mountWorker(
    { default: (o: Parameters<typeof activateWith>[0]) => activateWith(o, run, undefined, undefined, false, undefined, async () => null) },
    { host },
  )

const hqReads = (calls: Call[]) => calls.filter((c) => HQ_CMD.test(c.cmd))
const listOn = (calls: Call[]) => calls.find((c) => c.cmd.includes("'review' 'list'"))?.cmd ?? ''
const boardOn = (calls: Call[]) => calls.find((c) => c.cmd.includes("herdr-projects' 'list'"))?.cmd ?? ''

test('no HQ config file on this Mac, only sshHost in the settings: the panel reads the host\'s and works', async () => {
  const t = await fresh()
  try {
    const calls: Call[] = []
    const host = mockHost({ settings: { sshHost: 'lucy@mini' } })
    const worker = await mount(mini(calls, { up: true, hq: MINI }), host)
    const snap = await worker.request('review.list', { fresh: true })
    assert.equal(snap.error, '')
    assert.deepEqual(snap.partial, [])
    // The host's config, read the way the review list runs: the non-login shell gets Homebrew on PATH.
    const read = hqReads(calls)[0]
    assert.equal(read.host, 'lucy@mini')
    assert.match(read.cmd, /^PATH='\/opt\/homebrew\/bin:.*cd '\/' && '\/bin\/sh' '-c' 'cat "\$\{ORCA_HQ_CONFIG:-\$\{ORCA_HQ_DIR:-\$HOME\/\.orca-hq\}\/config\.json\}"'$/)
    // Its paths are the ones the commands run with, and its ceo block names the CEO.
    assert.match(listOn(calls), /cd '\/Users\/lucy\/maelstrom' && '\/opt\/homebrew\/bin\/node' '\/Users\/lucy\/maelstrom\/vendor\/agent-kit/)
    assert.match(boardOn(calls), /'\/Users\/lucy\/board\/bin\/herdr-projects' 'list'/)
    assert.deepEqual(snap.people, { owner: 'Christoph', ceo: 'Lucy' })
    // A copy for when the host is away.
    const kept = host.data().storage.hq as { ssh: string; hq: typeof MINI }
    assert.equal(kept.ssh, 'lucy@mini')
    assert.deepEqual(kept.hq, MINI)
    // Read once, not once per command.
    assert.equal(hqReads(calls).length, 1)
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test("a field the host's config gained arrives without a new file here: the host's wins over this Mac's old one", async () => {
  const t = await fresh()
  try {
    // What an old `orca config >` left on the MacBook: its own checkout, no ceo block.
    await writeFile(t.file, JSON.stringify({ owner: 'Christoph', repoPath: '/Users/me/maelstrom', boardPath: '/old', sshHost: 'lucy@mini' }))
    const calls: Call[] = []
    const worker = await mount(mini(calls, { up: true, hq: MINI }), mockHost({}))
    const snap = await worker.request('review.list', { fresh: true })
    assert.equal(hqReads(calls)[0]?.host, 'lucy@mini', "the file's sshHost finds the host")
    assert.match(listOn(calls), /cd '\/Users\/lucy\/maelstrom' &&/)
    assert.match(boardOn(calls), /'\/Users\/lucy\/board\/bin\/herdr-projects'/)
    assert.equal(snap.people?.ceo, 'Lucy')
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test("the host away: the kept copy serves, and the host is not asked again on every command", async () => {
  const t = await fresh()
  try {
    const calls: Call[] = []
    const state = { up: true, hq: MINI }
    const host = mockHost({ settings: { sshHost: 'lucy@mini' } })
    const first = await mount(mini(calls, state), host)
    await first.request('review.list', { fresh: true })
    await first.deactivate()
    // Orca restarts while the mini is away: the copy in plugin storage is all there is.
    Object.assign(COMPANY, structuredClone(NEUTRAL))
    state.up = false
    calls.length = 0
    const stored = host.data().storage
    const again = mockHost({ settings: { sshHost: 'lucy@mini' }, storage: stored as never })
    const worker = await mount(mini(calls, state), again)
    const snap = await worker.request('review.list', { fresh: true })
    // The commands still go to the host's paths (and fail, since it is away), with the kept company values.
    assert.match(listOn(calls), /cd '\/Users\/lucy\/maelstrom' &&/)
    assert.match(snap.error, /Operation timed out/)
    assert.equal(COMPANY.ceo.name, 'Lucy')
    assert.equal(COMPANY.defaults.boardPath, '/Users/lucy/board')
    // One try, then the copy until the retry time: an away host costs no ssh timeout per command.
    assert.equal(hqReads(calls).length, 1)
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test("a kept copy of another host is not used", async () => {
  const t = await fresh()
  try {
    const calls: Call[] = []
    const host = mockHost({
      settings: { sshHost: 'lucy@studio' },
      storage: { hq: { ssh: 'lucy@mini', at: 1, hq: MINI } },
    })
    const worker = await mount(mini(calls, { up: false, hq: MINI }), host)
    await worker.request('review.list', { fresh: true })
    assert.equal(COMPANY.ceo.name, 'CEO')
    assert.equal(COMPANY.defaults.repoPath, '')
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test("this Mac's settings win where they are set: sshHost and repoPath", async () => {
  const t = await fresh()
  try {
    // The host's config names some other host; only this Mac says where its host is.
    const hq = { ...MINI, sshHost: 'someone@elsewhere' }
    await writeFile(t.file, JSON.stringify({ sshHost: 'file@mini' }))
    const calls: Call[] = []
    const host = mockHost({ settings: { sshHost: 'lucy@mini', repoPath: '/Users/lucy/maelstrom-2' } })
    const worker = await mount(mini(calls, { up: true, hq }), host)
    await worker.request('review.list', { fresh: true })
    assert.ok(calls.length > 1)
    assert.ok(calls.every((c) => c.host === 'lucy@mini'), 'the plugin setting picks the host')
    assert.match(listOn(calls), /cd '\/Users\/lucy\/maelstrom-2' && '\/opt\/homebrew\/bin\/node' '\/Users\/lucy\/maelstrom-2\/vendor/)
    // What the setting leaves empty still comes from the host.
    assert.match(boardOn(calls), /'\/Users\/lucy\/board\/bin\/herdr-projects'/)
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test('without an ssh host nothing is read over ssh: the Orca host uses its own file', async () => {
  const t = await fresh()
  try {
    await writeFile(t.file, JSON.stringify({ owner: 'Christoph', repoPath: '/r', boardPath: '/b', ceo: { name: 'Lucy' } }))
    const files: string[] = []
    const run: Run = async (file, args) => {
      files.push(file)
      if (file.endsWith('/orca')) return JSON.stringify({ ok: true, result: { worktrees: [], repos: [] } })
      if (args[0] === '-e') return JSON.stringify({ v: 1, tasks: [], inbox: [] })
      if (file.endsWith('herdr-projects')) return '[]'
      return JSON.stringify({ items: [], errors: [] })
    }
    const worker = await mount(run, mockHost({}))
    const snap = await worker.request('review.list', { fresh: true })
    assert.ok(!files.includes('/usr/bin/ssh'))
    assert.ok(files.includes('/b/bin/herdr-projects'))
    assert.equal(snap.people?.ceo, 'Lucy')
    await worker.deactivate()
  } finally {
    await t.done()
  }
})

test('mergeHq: the host wins, except sshHost; either side may be missing', () => {
  assert.deepEqual(mergeHq({ repoPath: '/mine', sshHost: 'a@mini', owner: 'C' }, { repoPath: '/mini', sshHost: 'x', ceo: { name: 'L' } }), {
    repoPath: '/mini',
    owner: 'C',
    ceo: { name: 'L' },
    sshHost: 'a@mini',
  })
  assert.deepEqual(mergeHq(null, { owner: 'C' }), { owner: 'C', sshHost: undefined })
  assert.deepEqual(mergeHq({ owner: 'C' }, null), { owner: 'C', sshHost: undefined })
})
