// The panel without a page: what it shows (view.ts, render.ts, md.ts) and what its buttons and keys do
// (app.ts) against a stand-in for the worker.
import { assert, test } from 'orca/testing'
import { type App, createApp, type Host } from './app'
import { busy, empty } from './fixtures'
import { ICONS } from './icons'
import { inline, md } from './md'
import type { Row, Snapshot } from './protocol'
import { renderApp } from './render'
import { buttonsOf, digestOf, keyIntent, linksOf, modelOf, sentenceOf, span, START, type Ui } from './view'

const NOW = new Date(2026, 11, 3, 12, 0, 0).getTime()
const ui = (over: Partial<Ui> = {}): Ui => ({ ...START, ...over })
const rowOf = (snap: Snapshot, id: string) => snap.rows.find((r) => r.id === id) as Row
const labels = (it: Row, state: Partial<Ui> = {}, inDetail = false) =>
  buttonsOf(it, ui(state), inDetail).map((b) => `${b.primary ? '*' : ''}${b.label}${b.key ? ` [${b.key}]` : ''}${b.disabled ? ' (off)' : ''}:${b.act}`)

/** A stand-in for window.orca: records every call and every page opened. */
function fake(snap: Snapshot, over: Partial<Host> = {}) {
  const calls: [string, unknown][] = []
  const opened: string[] = []
  let paints = 0
  const host: Host = {
    request: async (name, input) => {
      calls.push([name, input])
      if (name === 'review.list') return snap
      if (name === 'looked.mark') return { looked: NOW }
      return { ok: true, message: `${name} ok` }
    },
    open: async (url) => {
      opened.push(url)
      return { opened: true }
    },
    now: () => NOW,
    ...over,
  }
  const app: App = createApp(host, () => void paints++)
  return { app, calls, opened, acts: () => calls.filter(([n]) => n !== 'review.list'), paints: () => paints }
}

test('the view: Your turn in the sidebar, everything in a wide tab', () => {
  const snap = busy(NOW)
  const narrow = modelOf(snap, ui())
  assert.equal(narrow.tab, 'yours')
  // The other sections are there as one-line headers, shut.
  assert.deepEqual(narrow.shows, { yours: true, working: true, stuck: true, handed: true })
  assert.deepEqual(narrow.shut, { yours: false, working: true, stuck: true, handed: true })
  assert.equal(narrow.yours.length, 9)
  assert.equal(narrow.next?.id, snap.rows[0].id)
  assert.equal(narrow.queue.length, 8)
  assert.deepEqual(narrow.order, narrow.yours.map((r) => r.id))
  assert.equal(narrow.cur, narrow.order[0])

  const wide = modelOf(snap, ui({ wide: true }))
  assert.equal(wide.tab, 'all')
  assert.deepEqual(wide.shut, { yours: false, working: false, stuck: false, handed: false })
  assert.equal(wide.order.length, 9 + 2 + 4 + 3)
  assert.equal(wide.working.length, 2)
  assert.equal(wide.stuck.length, 4)
  // One result came back after his last look.
  assert.equal(wide.unseen, 1)

  // Only the company's repos: a row of another repo that still came is not shown, and there is no toggle for it.
  const own = modelOf({ ...snap, repos: ['acme'] }, ui())
  assert.equal(own.yours.length, 8)
  assert.equal(own.yours.some((r) => r.repo === 'site'), false)
  const agents = modelOf(snap, ui({ tab: 'agents' }))
  assert.deepEqual(agents.shows, { yours: false, working: true, stuck: true, handed: false })
  assert.equal(agents.order.length, 6)
  // A section he shut himself stays shut, and its rows leave the keys' path.
  const shut = modelOf(snap, ui({ tab: 'agents', shut: { 'agents:working': true } }))
  assert.equal(shut.order.length, 4)
  assert.equal(modelOf(null, ui()).next, null)
})

test('the digests count only what is stated', () => {
  const m = modelOf(busy(NOW), ui({ wide: true }))
  // 3 + 1 + 5 minutes on the three rows that state them; the other six are not guessed.
  assert.equal(digestOf('yours', m, NOW, false), '9 min stated on 3 of 9, oldest wait 15 d')
  assert.equal(digestOf('yours', m, NOW, true), 'oldest 15 d')
  assert.equal(digestOf('working', m, NOW, false), 'longest for 30 h')
  assert.equal(digestOf('stuck', m, NOW, false), 'The CEO has 1, 1 waits behind another task, 2 have no plan')
  assert.equal(digestOf('stuck', m, NOW, true), 'CEO has 1, 2 no plan')
  assert.equal(digestOf('handed', m, NOW, false), '1 merged, 1 without a change, 1 closed')
  assert.equal(digestOf('yours', modelOf(empty(NOW), ui()), NOW, false), '')
  assert.equal(span(89 * 60_000), '89 min')
  assert.equal(span(47 * 3_600_000), '47 h')
  assert.equal(span(8 * 24 * 3_600_000), '8 d')
})

test('each kind of row has its own buttons, and every action the old panel had', () => {
  const snap = busy(NOW)
  // A You: task with links: the place to do it leads, then Done, then Answer.
  const you = rowOf(snap, 'task:acme/490')
  assert.equal(sentenceOf(you), 'Request indexing for 4 acme.example pages')
  assert.deepEqual(labels(you), ['*Open the 2 links [O]:open', 'Done [D]:done', 'Answer [A]:answer'])
  // In the detail he has read the steps: Done leads, and Answer sends what the box holds.
  assert.deepEqual(labels(you, {}, true), ['*Done [D]:done', 'Answer [A]:send', 'Open the 2 links [O]:open'])
  // Done asks once more.
  assert.deepEqual(labels(you, { confirm: 'done:task:acme/490' }), [
    'Open the 2 links [O]:open',
    '*Yes, mark done [D]:done',
    'Cancel:cancel',
    'Answer [A]:answer',
  ])
  // An agent's question: no Done, the answer leads.
  assert.deepEqual(labels(rowOf(snap, 'task:acme/646')), ['*Answer [A]:answer'])
  // A permission is granted; a login is confirmed.
  assert.deepEqual(labels(rowOf(snap, 'task:acme/655')), ['*Grant it [D]:done', 'Answer [A]:answer'])
  assert.deepEqual(labels(rowOf(snap, 'task:acme/655'), { confirm: 'done:task:acme/655' })[0], '*Yes, grant it [D]:done')
  assert.deepEqual(labels(rowOf(snap, 'task:acme/427')), ['*Open sandbox.example.com [O]:open', 'Done [D]:done', 'Answer [A]:answer'])
  assert.deepEqual(labels(rowOf(snap, 'task:acme/427'), { confirm: 'done:task:acme/427' })[1], '*Yes, it is set [D]:done')
  // A result: approve (no key), send back, open its PR.
  const result = rowOf(snap, 'acme/671')
  assert.equal(sentenceOf(result), 'Approve and merge: Checkout accepts promotion codes')
  assert.deepEqual(labels(result), ['*Approve and merge:approve', 'Send back [A]:answer', 'Open PR [O]:open'])
  assert.deepEqual(labels(result, { confirm: 'approve:acme/671' }), [
    '*Yes, approve AC-671:approve',
    'Cancel:cancel',
    'Send back [A]:answer',
    'Open PR [O]:open',
  ])
  assert.deepEqual(labels(rowOf(snap, 'acme/688')), ['*Approve, build it:approve', 'Send back [A]:answer'])
  // A result whose PR waits for his own approval on GitHub: that first, the board's approve locked.
  assert.deepEqual(labels(rowOf(snap, 'acme/702')), [
    '*1. Approve AC-702 on GitHub:github',
    '2. Approve and merge (off):approve',
    'Send back [A]:answer',
    'Open PR [O]:open',
  ])
  assert.equal(buttonsOf(rowOf(snap, 'acme/702'), ui())[0].url, 'https://github.com/acme/acme/pull/801/files')
  // A PR is approved on GitHub only.
  const pr = buttonsOf(rowOf(snap, 'pr:acme/site#12'), ui())
  assert.deepEqual(pr.map((b) => [b.label, b.url]), [['Approve on GitHub', 'https://github.com/acme/site/pull/12/files']])
  // An Orca worktree's question is answered, never approved.
  assert.deepEqual(labels(rowOf(snap, 'orca:/work/acme-landing'), {}, true), ['*Send answer [A]:send'])
})

test('keys: j and k move, Enter opens, d is Done, a answers, o opens, and Approve has none', () => {
  const snap = busy(NOW)
  const state = ui({ wide: true })
  const m = modelOf(snap, state)
  const links = (id: string) => linksOf(m, id)
  const key = (k: string, cur = '', s: Partial<Ui> = {}) => {
    const u = { ...state, cur, ...s }
    return keyIntent(k, modelOf(snap, u), u, links)
  }
  assert.deepEqual(key('j'), { do: 'move', id: m.order[1] })
  assert.deepEqual(key('J'), { do: 'move', id: m.order[1] })
  assert.deepEqual(key('ArrowDown', m.order[1]), { do: 'move', id: m.order[2] })
  assert.deepEqual(key('k', m.order[2]), { do: 'move', id: m.order[1] })
  // The ends hold.
  assert.deepEqual(key('k'), { do: 'move', id: m.order[0] })
  assert.deepEqual(key('j', m.order[m.order.length - 1]), { do: 'move', id: m.order[m.order.length - 1] })
  assert.deepEqual(key('Enter', 'acme/671'), { do: 'open', id: 'acme/671' })
  // With a row open the detail follows the cursor.
  assert.deepEqual(key('j', '', { open: m.order[0] }), { do: 'open', id: m.order[1] })
  assert.deepEqual(key('Escape', '', { open: m.order[0] }), { do: 'close' })
  assert.deepEqual(key('Escape', '', { open: m.order[0], confirm: `done:${m.order[0]}` }), { do: 'cancel' })
  assert.equal(key('Escape'), null)
  // d only where Done exists.
  assert.deepEqual(key('d', 'task:acme/490'), { do: 'done', id: 'task:acme/490' })
  assert.equal(key('d', 'task:acme/646'), null)
  assert.equal(key('d', 'acme/671'), null)
  assert.equal(key('d', 'acme/716'), null)
  // a: an answer, or sending a result back; not on a PR or an agent's row.
  assert.deepEqual(key('a', 'task:acme/646'), { do: 'answer', id: 'task:acme/646' })
  assert.deepEqual(key('a', 'acme/671'), { do: 'answer', id: 'acme/671' })
  assert.equal(key('a', 'acme/716'), null)
  // o: every link of his step, a PR's changed files where he approves on GitHub, an agent's PR.
  assert.deepEqual(key('o', 'task:acme/490'), { do: 'link', urls: ['https://search.example.com/console', 'https://acme.example/pricing'] })
  assert.deepEqual(key('o', 'acme/702'), { do: 'link', urls: ['https://github.com/acme/acme/pull/801/files'] })
  assert.deepEqual(key('o', 'acme/587'), { do: 'link', urls: ['https://github.com/acme/acme/pull/790'] })
  assert.deepEqual(key('o', 'acme/725'), { do: 'link', urls: ['https://github.com/acme/acme/pull/818'] })
  // No link: o opens the row.
  assert.deepEqual(key('o', 'task:acme/646'), { do: 'open', id: 'task:acme/646' })
  // Nothing approves by key.
  for (const k of ['y', 'Enter', ' ', 'm']) assert.notEqual(key(k, 'acme/671')?.do, 'approve')
  assert.equal(key('x'), null)
})

test('Done on a You: task asks once more, then reports it with his note', async () => {
  const t = fake(busy(NOW))
  await t.app.load(false)
  await t.app.press('done', 'task:acme/490')
  assert.equal(t.app.ui.confirm, 'done:task:acme/490')
  assert.deepEqual(t.acts(), [])
  t.app.draft('task:acme/490', 'all four requested')
  await t.app.press('done', 'task:acme/490')
  assert.deepEqual(t.acts(), [
    ['task.done', { task: 'acme/490', kind: 'you', title: 'You: request indexing for 4 pages', text: 'all four requested' }],
  ])
  assert.equal(t.app.ui.confirm, '')
  assert.deepEqual(t.app.ui.outcome['task:acme/490'], { ok: true, message: 'task.done ok' })
  // What he wrote went out with it.
  assert.equal(t.app.ui.drafts['task:acme/490'], '')
})

test('the d key is Done pressed twice; Escape takes it back', async () => {
  const t = fake(busy(NOW))
  await t.app.load(false)
  await t.app.key('d')
  assert.equal(t.app.ui.confirm, 'done:task:acme/490')
  await t.app.key('Escape')
  assert.equal(t.app.ui.confirm, '')
  await t.app.key('d')
  // Moving on drops the question.
  await t.app.key('j')
  assert.equal(t.app.ui.confirm, '')
  assert.deepEqual(t.acts(), [])
  await t.app.key('k')
  await t.app.key('d')
  await t.app.key('d')
  assert.deepEqual(t.acts().map(([n]) => n), ['task.done'])
  // A key that is not the panel's is left alone.
  assert.equal(await t.app.key('x'), false)
})

test('d on a queue row shows its second press under the row, and a Done that fails says why', async () => {
  const snap = busy(NOW)
  const id = 'task:acme/655'
  const t = fake(snap, {
    request: async (name) => (name === 'review.list' ? snap : { ok: false, message: 'herdr-projects: task not found' }),
  })
  await t.app.load(false)
  // The permission is a queue row: one line, no buttons of its own.
  assert.equal(t.app.model().queue.some((r) => r.id === id), true)
  assert.equal(count(t.app.html(), 'hh-row-x'), 0)
  while (t.app.model().cur !== id) await t.app.key('j')
  await t.app.key('d')
  assert.equal(t.app.ui.confirm, `done:${id}`)
  let html = t.app.html()
  // The question is on the page, under that row, with the way back.
  assert.equal(count(html, 'hh-row-x'), 1)
  assert.match(html, /<div class="hh-row-x" data-row="task:acme\/655"><button class="hh-btn pri sure sm" data-act="done" data-id="task:acme\/655">.*?Yes, grant it<kbd class="hh-kbd">D<\/kbd><\/button><button class="hh-btn ghost sm" data-act="cancel" data-id="task:acme\/655">Cancel<\/button><\/div>/)
  // Moving on takes the question away with it.
  await t.app.key('k')
  assert.equal(count(t.app.html(), 'hh-row-x'), 0)
  await t.app.key('j')
  await t.app.key('d')
  await t.app.key('d')
  html = t.app.html()
  // The board refused: the row says so, in the list.
  assert.match(html, /<div class="hh-row-x" data-row="task:acme\/655"><p class="hh-out bad" role="status">herdr-projects: task not found<\/p><\/div>/)
  // With the row open, its detail says it and the list does not say it twice.
  await t.app.press('pick', id)
  html = t.app.html()
  assert.equal(count(html, 'hh-row-x'), 0)
  assert.equal(count(html, 'herdr-projects: task not found'), 1)
})

test('one id column for every row, as wide as the longest id on screen', () => {
  const snap = busy(NOW)
  assert.match(renderApp(snap, ui({ wide: true }), NOW), /class="hh-cols split" style="--hh-idw: 7ch"/)
  snap.agents = (snap.agents ?? []).map((a, i) => (i === 0 ? { ...a, ref: 'agent-kit/32' } : a))
  assert.match(renderApp(snap, ui({ wide: true }), NOW), /style="--hh-idw: 12ch"/)
  snap.agents = (snap.agents ?? []).map((a, i) => (i === 0 ? { ...a, ref: 'a-very-long-repo-name/1234' } : a))
  assert.match(renderApp(snap, ui({ wide: true }), NOW), /style="--hh-idw: 14ch"/)
})

test('a permission is granted with a plain yes; a login is confirmed', async () => {
  const t = fake(busy(NOW))
  await t.app.load(false)
  await t.app.press('done', 'task:acme/655')
  await t.app.press('done', 'task:acme/655')
  await t.app.press('done', 'task:acme/427')
  await t.app.press('done', 'task:acme/427')
  assert.deepEqual(t.acts(), [
    ['task.done', { task: 'acme/655', kind: 'ask', title: 'chore(ops): rotate the deploy key', text: 'Yes, go ahead.' }],
    ['task.done', { task: 'acme/427', kind: 'ask', title: 'feat(shop): sandbox licence', text: '' }],
  ])
  // An agent's question has no Done.
  await t.app.press('done', 'task:acme/646')
  await t.app.press('done', 'task:acme/646')
  assert.equal(t.acts().length, 2)
})

test('Answer opens the row with the cursor in its box, and sends his words', async () => {
  const t = fake(busy(NOW))
  await t.app.load(false)
  assert.deepEqual(await t.app.press('answer', 'task:acme/646'), { focusBox: true })
  assert.equal(t.app.ui.open, 'task:acme/646')
  // Nothing goes out empty.
  await t.app.press('send', 'task:acme/646')
  assert.deepEqual(t.acts(), [])
  assert.deepEqual(t.app.ui.outcome['task:acme/646'], { ok: false, message: 'Write your answer first.' })
  t.app.draft('task:acme/646', 'Markdown files')
  await t.app.press('send', 'task:acme/646')
  t.app.draft('task:acme/490', 'which property?')
  await t.app.press('send', 'task:acme/490')
  assert.deepEqual(t.acts(), [
    ['task.answer', { task: 'acme/646', kind: 'ask', title: 'feat(brain): fill the knowledge base', text: 'Markdown files' }],
    ['task.answer', { task: 'acme/490', kind: 'you', title: 'You: request indexing for 4 pages', text: 'which property?' }],
  ])
  // The a key does the same from the list.
  const k = fake(busy(NOW))
  await k.app.load(false)
  assert.deepEqual(await k.app.key('a'), { focusBox: true })
  assert.equal(k.app.ui.open, 'task:acme/490')
})

test('Approve asks once more and has no key; Send back goes to the agent in his words', async () => {
  const t = fake(busy(NOW))
  await t.app.load(false)
  await t.app.press('approve', 'acme/671')
  assert.equal(t.app.ui.confirm, 'approve:acme/671')
  assert.deepEqual(t.acts(), [])
  await t.app.press('cancel')
  assert.equal(t.app.ui.confirm, '')
  await t.app.press('approve', 'acme/671')
  await t.app.press('approve', 'acme/671')
  assert.deepEqual(t.acts(), [['review.approve', { id: 'acme/671' }]])
  // The worker answers "started" at once; how it ended comes later and replaces that.
  t.app.ended('acme/671', { ok: false, message: 'CI is red: not merged.' })
  assert.deepEqual(t.app.ui.outcome['acme/671'], { ok: false, message: 'CI is red: not merged.' })
  // A result whose PR waits on GitHub cannot be approved here, however often it is pressed.
  await t.app.press('approve', 'acme/702')
  await t.app.press('approve', 'acme/702')
  // A PR and a board task are never approved here.
  await t.app.press('approve', 'pr:acme/site#12')
  await t.app.press('approve', 'pr:acme/site#12')
  await t.app.press('approve', 'task:acme/490')
  await t.app.press('approve', 'task:acme/490')
  assert.equal(t.acts().length, 1)

  await t.app.press('send', 'acme/671')
  assert.deepEqual(t.app.ui.outcome['acme/671'], { ok: false, message: 'Write what should change first.' })
  t.app.draft('acme/671', 'the code field needs a label')
  await t.app.press('send', 'acme/671')
  // An Orca worktree's question is answered the same way: a fresh agent starts with his words.
  t.app.draft('orca:/work/acme-landing', 'the photo')
  await t.app.press('send', 'orca:/work/acme-landing')
  assert.deepEqual(t.acts().slice(1), [
    ['review.back', { id: 'acme/671', text: 'the code field needs a label' }],
    ['review.back', { id: 'orca:/work/acme-landing', text: 'the photo' }],
  ])
})

test('Open opens every link of his step in one press; a client that cannot open links says so', async () => {
  const t = fake(busy(NOW))
  await t.app.load(false)
  await t.app.press('open', 'task:acme/490')
  await t.app.key('o')
  await t.app.press('github', 'acme/702', 'https://github.com/acme/acme/pull/801/files')
  await t.app.press('link', '', 'https://acme.example/docs')
  assert.deepEqual(t.opened, [
    'https://search.example.com/console',
    'https://acme.example/pricing',
    'https://search.example.com/console',
    'https://acme.example/pricing',
    'https://github.com/acme/acme/pull/801/files',
    'https://acme.example/docs',
  ])
  // Only web pages leave the panel.
  await t.app.press('link', '', 'file:///etc/passwd')
  await t.app.press('link', '', 'javascript:alert(1)')
  assert.equal(t.opened.length, 6)
  // Orca refused one of two.
  let n = 0
  const half = fake(busy(NOW), { open: async () => ({ opened: n++ === 0 }) })
  await half.app.load(false)
  await half.app.press('open', 'task:acme/490')
  assert.deepEqual(half.app.ui.outcome['task:acme/490'], { ok: false, message: 'Opened 1 of 2 links. The rest are under Links.' })
  const none = fake(busy(NOW), { open: null })
  await none.app.load(false)
  await none.app.press('open', 'task:acme/490')
  assert.match(none.app.ui.outcome['task:acme/490'].message, /^This client cannot open links\. https:\/\/search/)
})

test('views, folds, the repo filter, refresh and Mark seen', async () => {
  const t = fake(busy(NOW))
  await t.app.load(false)
  assert.equal(t.app.model().tab, 'yours')
  t.app.resize(1200, 900)
  assert.equal(t.app.model().tab, 'all')
  await t.app.press('tab', 'agents')
  assert.equal(t.app.model().tab, 'agents')
  // The tab he picked stays when the panel gets narrow.
  t.app.resize(400, 900)
  assert.equal(t.app.model().tab, 'agents')
  await t.app.press('fold', 'working')
  assert.equal(t.app.model().shut.working, true)
  await t.app.press('fold', 'working')
  assert.equal(t.app.model().shut.working, false)
  await t.app.press('tab', 'yours')
  // In Your turn the agents' sections start shut; a press opens one.
  await t.app.press('fold', 'stuck')
  assert.equal(t.app.model().shut.stuck, false)
  await t.app.press('refresh')
  await t.app.press('seen')
  assert.deepEqual(t.calls.map(([n, i]) => [n, i]).slice(1), [
    ['review.list', { fresh: true }],
    ['looked.mark', {}],
    ['review.list', { fresh: false }],
  ])
  // Opening a row and going back.
  await t.app.press('pick', 'acme/671')
  assert.equal(t.app.model().open?.type, 'yours')
  await t.app.press('tab', 'agents')
  await t.app.press('pick', 'acme/587')
  assert.equal(t.app.model().open?.type, 'agent')
  await t.app.press('close')
  assert.equal(t.app.ui.open, '')
  assert.equal(t.app.ui.cur, 'acme/587')
})

test('a read that fails keeps the rows and says why; a row that left closes its detail', async () => {
  let fail = false
  let snap = busy(NOW)
  const t = fake(snap, {
    request: async (name) => {
      if (name !== 'review.list') return { ok: false, message: 'gh: not logged in' }
      if (fail) throw new Error('worker timed out')
      return snap
    },
  })
  await t.app.load(false)
  await t.app.press('pick', 'acme/671')
  await t.app.press('approve', 'acme/671')
  fail = true
  await t.app.load(true)
  assert.equal(t.app.snap?.error, 'worker timed out')
  assert.equal(t.app.snap?.rows.length, 9)
  assert.equal(t.app.ui.open, 'acme/671')
  // A refused action shows the worker's words.
  await t.app.press('approve', 'acme/671')
  assert.deepEqual(t.app.ui.outcome['acme/671'], { ok: false, message: 'gh: not logged in' })
  fail = false
  snap = { ...snap, rows: snap.rows.filter((r) => r.id !== 'acme/671') }
  await t.app.press('approve', 'acme/671')
  await t.app.load(true)
  assert.equal(t.app.ui.open, '')
  assert.equal(t.app.ui.confirm, '')
  assert.equal(t.app.ui.busy, false)
})

const count = (html: string, part: string) => html.split(part).length - 1
const rowsIn = (html: string) => (html.match(/<div class="hh-row[ "]/g) ?? []).length

test('the panel as HTML: the next task in full, then one line per row', () => {
  const snap = busy(NOW)
  const html = renderApp(snap, ui({ wide: true }), NOW)
  assert.equal(count(html, '<div class="hh-next '), 1)
  assert.match(html, /Next for you<\/span><span class="hh-chip t keep">.*?3 min<\/span><span class="hh-id">AC-490<\/span><span class="hh-age old">waiting 8 d/)
  assert.match(html, /Unblocks: Google can index the SEO pages \(launch stage\)/)
  // The queue, the agents' rows and the handed-back rows.
  assert.equal(rowsIn(html), 8 + 6 + 3)
  assert.equal(count(html, 'hh-cols split'), 1)
  // Minutes only where a row states them: three of nine.
  assert.equal(count(html, ICONS.timer), 3)
  // A progress bar only where the agent reported one: one of two working rows.
  assert.equal(count(html, 'class="hh-bar"'), 1)
  assert.match(html, /width: 60%/)
  // A fresh handoff shows both parties; an old one only who holds it.
  assert.match(html, /aria-label="An agent handed it to you"/)
  assert.match(html, /aria-label="You hold it"/)
  assert.match(html, /aria-label="You handed it to an agent"/)
  // The markers carry the names' first letters.
  assert.match(html, /<span class="hh-av you">R<\/span>/)
  assert.match(html, /<span class="hh-av ceo xs">S<\/span>/)
  // The CEO's plan: its words, the board's rule (no CEO marker), and none yet in amber.
  assert.match(html, /told its agent/)
  assert.match(html, /<span class="hh-chip nw keep">after 587<\/span>/)
  assert.match(html, /<span class="hh-chip nw keep warn"><span class="hh-av ceo xs">S<\/span>looks at it<\/span>/)
  assert.match(html, /On nobody's desk: 11 tasks not started, 3 stopped\./)
  assert.match(html, /pass, 2 minor/)
  assert.match(html, /Results<span class="hh-n">1<\/span>/)
  assert.match(html, />Mark seen</)
  // The row seen before his last look is dimmed.
  assert.equal(count(html, 'hh-row seen'), 2)
  // Lucide icons only, drawn inline: no image, no font, nothing from the network.
  assert.equal(/<img|https?:\/\/[^"]*\.(svg|woff|css|js)|@import|url\(/.test(html), false)
  assert.equal(Object.keys(ICONS).length, 25)

  const narrow = renderApp(snap, ui(), NOW)
  assert.equal(count(narrow, 'hh-cols split'), 0)
  assert.equal(count(narrow, 'hh-sec shut'), 3)
  assert.equal(rowsIn(narrow), 8)
  assert.equal(/All repos|data-act="repos"/.test(narrow), false)
})

test('the detail: the ask, the steps, the buttons, the box, the history and the links', () => {
  const snap = busy(NOW)
  const you = renderApp(snap, ui({ open: 'task:acme/490', drafts: { 'task:acme/490': 'a <b>draft</b>' } }), NOW)
  assert.match(you, /<div class="hh v-c open">/)
  assert.match(you, /<h2 class="hh-d-h">Request indexing for 4 acme\.example pages<\/h2>/)
  assert.match(you, /The ask<\/h3><p class="hh-ask">3 min: request indexing/)
  assert.match(you, /<ol class="hh-steps"><li class="hh-step"><span class="hh-num">1<\/span>/)
  assert.match(you, /data-act="done"[^>]*>.*?Done<kbd class="hh-kbd">D<\/kbd>/)
  assert.match(you, /<textarea class="hh-note" id="hh-box" data-box="task:acme\/490"[^>]*>a &lt;b&gt;draft&lt;\/b&gt;<\/textarea>/)
  assert.match(you, /Done marks the task done on the board and tells the CEO\./)
  assert.match(you, /<b>CEO to you\.<\/b> Request indexing for 4 pages/)
  assert.match(you, /Yours for 8 days\./)
  assert.equal(count(you, 'class="hh-link"'), 2)

  const result = renderApp(snap, ui({ open: 'acme/671', confirm: 'approve:acme/671', outcome: { 'acme/671': { ok: false, message: 'CI is red' } } }), NOW)
  assert.match(result, /Review pass, 2 minor\. CI passing/)
  assert.match(result, /class="hh-btn pri sure" data-act="approve"[^>]*>.*?Yes, approve AC-671</)
  assert.match(result, /<p class="hh-out bad" role="status">CI is red<\/p>/)
  assert.match(result, /Send back with/)
  assert.match(result, /<b>Reviewer\.<\/b> Pass in round 1: 2 minor\./)
  // No Approve on a board task, and no box on a PR.
  assert.equal(/data-act="approve"/.test(you), false)
  assert.equal(/<textarea/.test(renderApp(snap, ui({ open: 'pr:acme/site#12' }), NOW)), false)

  const stuck = renderApp(snap, ui({ tab: 'agents', open: 'acme/587' }), NOW)
  assert.match(stuck, /What the CEO does/)
  assert.match(stuck, /Continue where you stopped and finish the task\./)
  assert.match(stuck, /Not your turn/)
  assert.equal(/<textarea|data-act="done"|data-act="approve"/.test(stuck), false)
  const handed = renderApp(snap, ui({ tab: 'results', open: 'acme/725' }), NOW)
  assert.match(handed, /Merged: PR #818/)
})

test('empty, first read, errors, and text from outside is escaped', () => {
  const none = renderApp(empty(NOW), ui({ wide: true }), NOW)
  assert.match(none, /Nothing waits for you\./)
  assert.match(none, /No agent is working\./)
  assert.match(none, /No agent is stuck\./)
  assert.match(none, /Nothing was handed back today\./)
  assert.equal(/On nobody's desk|hh-row/.test(none), false)
  assert.match(renderApp(null, ui({ busy: true }), NOW), /Reading the list/)

  const snap = busy(NOW)
  const bad: Snapshot = {
    ...snap,
    error: 'gh: <not> logged in',
    partial: ['handoffs: no "node"'],
    rows: [{ ...snap.rows[0], action: '<img src=x onerror=alert(1)>', summary: '<script>alert(1)</script>\n\n[x](javascript:alert(1))' }],
  }
  const html = renderApp(bad, ui({ open: bad.rows[0].id }), NOW)
  assert.match(html, /Could not read the list\.<\/b> gh: &lt;not&gt; logged in/)
  assert.match(html, /Some sources were not read\.<\/b> handoffs: no &quot;node&quot;/)
  assert.equal(/<img|<script|href="javascript/.test(html), false)
})

test('a memo as HTML: steps, links that open outside, nothing raw', () => {
  const html = md('## Steps\n\n1. Open https://example.com/a?b=1.\n2. Press **Go** and `save`\n   then wait.\n\n- one\n- two\n\nSee [the docs](https://example.com/docs).\n\n```\n<b>raw</b>\n```')
  assert.match(html, /<h3 class="hh-h4">Steps<\/h3>/)
  assert.match(html, /<ol class="hh-steps"><li class="hh-step"><span class="hh-num">1<\/span><span class="hh-step-x">Open <a class="hh-lnk" href="https:\/\/example\.com\/a\?b=1" data-url="https:\/\/example\.com\/a\?b=1">/)
  // The sentence's full stop is not part of the link.
  assert.match(html, /<\/a>\.<\/span><\/li>/)
  assert.match(html, /Press <b>Go<\/b> and <code class="hh-code">save<\/code> then wait\./)
  assert.match(html, /<ul class="hh-find"><li>one<\/li><li>two<\/li><\/ul>/)
  assert.match(html, /data-url="https:\/\/example\.com\/docs">the docs/)
  assert.match(html, /<pre class="hh-pre">&lt;b&gt;raw&lt;\/b&gt;<\/pre>/)
  assert.equal(inline('a < b & "c"'), 'a &lt; b &amp; &quot;c&quot;')
  assert.equal(md(''), '')
})

test('two companies: a switcher, one company at a time; one company: none', async () => {
  const two = (company: string, rows: Row[]): Snapshot => ({
    ...busy(NOW),
    rows,
    companies: [
      { key: 'maelstrom', name: 'Maelstrom' },
      { key: 'leverage', name: 'Leverage' },
    ],
    company,
  })
  const m = two('maelstrom', busy(NOW).rows)
  const html = renderApp(m, ui(), NOW)
  assert.match(html, /<nav class="hh-cos" aria-label="Company"><button class="hh-co sel" data-act="company" data-id="maelstrom" aria-pressed="true">Maelstrom<\/button><button class="hh-co" data-act="company" data-id="leverage" aria-pressed="false">Leverage<\/button><\/nav>/)
  // One company (a mini, or the single-company settings): no switcher.
  assert.equal(/hh-cos/.test(renderApp(busy(NOW), ui(), NOW)), false)
  assert.equal(/hh-cos/.test(renderApp({ ...busy(NOW), companies: [{ key: 'acme', name: 'Acme' }], company: 'acme' }, ui(), NOW)), false)

  // A press asks the worker for that company and shows its answer at once; an answer about the company before,
  // asked before the switch, is not shown over it.
  const lev = two('leverage', [])
  let late: (s: Snapshot) => void = () => {}
  const calls: [string, unknown][] = []
  let lists = 0
  const app = createApp(
    {
      request: async (name, input) => {
        calls.push([name, input])
        if (name === 'company.pick') return lev
        if (name === 'review.list' && lists++ === 1) return new Promise<Snapshot>((r) => (late = r))
        return lists > 2 ? lev : m
      },
      open: null,
      now: () => NOW,
    },
    () => {},
  )
  await app.load(false)
  assert.equal(app.snap?.company, 'maelstrom')
  await app.press('pick', m.rows[0].id)
  const slow = app.load(false)
  await app.press('company', 'leverage')
  assert.deepEqual(calls.find(([n]) => n === 'company.pick'), ['company.pick', { key: 'leverage' }])
  assert.equal(app.snap?.company, 'leverage')
  assert.deepEqual(app.model().yours, [])
  assert.equal(app.ui.open, '')
  late(m)
  await slow
  assert.equal(app.snap?.company, 'leverage', 'the Maelstrom answer that came late is not shown')
  // Later answers are shown whatever company they are about: the worker serves the one it serves now (the companies
  // setting cleared or edited, or another panel of this Orca picked another one), also on a refresh.
  const single: Snapshot = { ...busy(NOW), at: NOW + 1 }
  const answers = [single, { ...m, at: NOW + 2 }]
  const later = createApp(
    {
      request: async (name) => (name === 'company.pick' ? lev : name === 'review.list' ? answers.shift() ?? m : null),
      open: null,
      now: () => NOW,
    },
    () => {},
  )
  await later.press('company', 'leverage')
  assert.equal(later.snap?.company, 'leverage')
  await later.load(false)
  assert.equal(later.snap?.company, undefined, 'the single-company answer after the setting was cleared')
  assert.equal(later.snap?.at, NOW + 1)
  await later.load(true)
  assert.equal(later.snap?.company, 'maelstrom', 'a company another panel picked')
  assert.equal(later.snap?.at, NOW + 2)
  // The same company again: nothing to do.
  const n = calls.length
  await app.press('company', 'leverage')
  assert.equal(calls.length, n)
})

test("a cut file list is a quiet word in its row's detail, never the panel's warning", () => {
  const snap = busy(NOW)
  const list = renderApp(snap, ui({ wide: true }), NOW)
  assert.equal(/first 100 files/.test(list), false)
  assert.equal(/hh-alert/.test(list), false)
  const open = renderApp(snap, ui({ open: 'pr:acme/site#12' }), NOW)
  assert.match(open, /<span class="hh-fact quiet">.*?Only the first 100 files were read<\/span>/)
  assert.equal(/hh-alert/.test(open), false)
})
