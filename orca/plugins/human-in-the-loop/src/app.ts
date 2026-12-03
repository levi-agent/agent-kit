// The panel's behaviour without a page: its state, what a button or a key does, and the calls to the worker.
// frame.ts gives it the real host (window.orca) and paints after each change; the tests give it a fake one.
import type { ActionResult, Row, Snapshot } from './protocol'
import { renderApp } from './render'
import { asksHim, doneWords, isTask, keyIntent, linksOf, type Model, modelOf, START, type Tab, type Ui } from './view'

export interface Host {
  request(name: string, input: unknown, options?: { timeoutMs?: number }): Promise<unknown>
  /** Opens a page outside Orca. Null: this client cannot (a browser client). */
  open: ((url: string) => Promise<{ opened: boolean; reason?: string }>) | null
  now(): number
}

/** What the page must do after a change that the HTML alone does not say. */
export interface Effect {
  /** Put the cursor in the answer box of the open row. */
  focusBox?: boolean
  /** Bring the cursor row into view. */
  reveal?: boolean
}

export interface App {
  readonly ui: Ui
  readonly snap: Snapshot | null
  model(): Model
  html(): string
  load(fresh: boolean): Promise<void>
  /** A button or a link: `act` is its data-act, `id` its data-id, `url` its data-url. */
  press(act: string, id?: string, url?: string): Promise<Effect>
  /** A key outside a text box; false: not ours, leave it to the page. */
  key(key: string): Promise<Effect | false>
  draft(id: string, text: string): void
  /** How an approve or a send back ended: the worker answers "started" at once and posts this later. */
  ended(id: string, result: { ok: boolean; message: string }): void
  resize(width: number, wideAt: number): void
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function createApp(host: Host, paint: () => void): App {
  let snap: Snapshot | null = null
  const ui: Ui = { ...START, shut: {}, drafts: {}, outcome: {} }
  const model = () => modelOf(snap, ui)
  const rowOf = (id: string): Row | undefined => model().yours.find((r) => r.id === id)
  const say = (id: string, r: { ok: boolean; message: string }) => {
    ui.outcome = { ...ui.outcome, [id]: { ok: r.ok, message: r.message } }
  }

  let reading = 0
  /** Counts switcher presses: an answer to a read asked before a press is about the company before, and is not shown.
   * Every other answer is: the worker answers for the company it serves now, whatever the panel picked before
   * (the companies setting changed, or another panel of this Orca picked another one). */
  let picks = 0
  const load = async (fresh: boolean): Promise<void> => {
    const asked = picks
    reading++
    ui.busy = true
    paint()
    try {
      const got = (await host.request('review.list', { fresh }, { timeoutMs: 120_000 })) as Snapshot
      if (asked === picks) snap = got
    } catch (e) {
      snap = { ...(snap ?? { rows: [], at: 0, partial: [] }), error: message(e) }
    } finally {
      if (--reading === 0) ui.busy = false
      // A row that left the list cannot stay open or wait for a second press.
      if (ui.open && !model().open) ui.open = ''
      if (ui.confirm && !rowOf(ui.confirm.replace(/^[a-z]+:/, ''))) ui.confirm = ''
      paint()
    }
  }

  /** One call to the worker for a row: its outcome shows under the row's buttons. */
  const send = async (id: string, name: string, input: unknown, clearDraft: boolean): Promise<void> => {
    ui.confirm = ''
    say(id, { ok: true, message: 'Sending…' })
    paint()
    try {
      const r = (await host.request(name, input, { timeoutMs: 120_000 })) as ActionResult
      say(id, r)
      if (r.ok && clearDraft) ui.drafts = { ...ui.drafts, [id]: '' }
    } catch (e) {
      say(id, { ok: false, message: message(e) })
    }
    paint()
  }

  const taskInput = (it: Row) => ({
    task: it.task,
    kind: it.kind === 'you' ? ('you' as const) : ('ask' as const),
    title: it.line,
  })

  /** Done, Grant it or "it is set", after its second press. */
  const done = async (it: Row): Promise<void> => {
    if (!doneWords(it)) return
    if (ui.confirm !== `done:${it.id}`) {
      ui.confirm = `done:${it.id}`
      paint()
      return
    }
    const text = ui.drafts[it.id] ?? ''
    await send(it.id, 'task.done', { ...taskInput(it), text: it.kind === 'permission' && !text.trim() ? 'Yes, go ahead.' : text }, true)
  }

  /** What the box holds goes out: an answer on a board task, else back to the row's agent. */
  const sendBox = async (it: Row): Promise<void> => {
    const text = ui.drafts[it.id] ?? ''
    if (!text.trim()) {
      say(it.id, { ok: false, message: asksHim(it) ? 'Write your answer first.' : 'Write what should change first.' })
      paint()
      return
    }
    if (isTask(it)) await send(it.id, 'task.answer', { ...taskInput(it), text }, true)
    else await send(it.id, 'review.back', { id: it.id, text }, true)
  }

  const approve = async (it: Row): Promise<void> => {
    if (!it.canApprove || it.github) return
    if (ui.confirm !== `approve:${it.id}`) {
      ui.confirm = `approve:${it.id}`
      paint()
      return
    }
    await send(it.id, 'review.approve', { id: it.id }, false)
  }

  /** Opens pages outside Orca, in the one click or key press that asked for them. */
  const open = async (all: string[], id = ''): Promise<void> => {
    // Web pages only: a memo is text from outside, and no other kind of link leaves the panel.
    const urls = all.filter((u) => /^https?:\/\//i.test(u))
    if (!urls.length) return
    if (!host.open) {
      if (id) say(id, { ok: false, message: `This client cannot open links. ${urls[0]}` })
      paint()
      return
    }
    const results = await Promise.all(
      urls.map((u) => host.open?.(u).then((r) => r.opened, () => false) ?? Promise.resolve(false)),
    )
    const opened = results.filter(Boolean).length
    if (id && opened < urls.length) {
      say(id, {
        ok: false,
        message: opened ? `Opened ${opened} of ${urls.length} links. The rest are under Links.` : 'Orca did not open the link.',
      })
      paint()
    }
  }

  const show = (id: string): Effect => {
    ui.open = id
    ui.cur = id
    if (ui.confirm && !ui.confirm.endsWith(`:${id}`)) ui.confirm = ''
    paint()
    return { reveal: true }
  }

  const press = async (act: string, id = '', url = ''): Promise<Effect> => {
    const it = id ? rowOf(id) : undefined
    switch (act) {
      case 'tab':
        ui.tab = id as Tab
        ui.open = ''
        ui.confirm = ''
        paint()
        return {}
      case 'fold': {
        const m = model()
        const key = `${m.tab}:${id}`
        ui.shut = { ...ui.shut, [key]: !m.shut[id as keyof Model['shut']] }
        paint()
        return {}
      }
      case 'pick':
        return show(id)
      case 'close':
        ui.open = ''
        ui.confirm = ''
        paint()
        return { reveal: true }
      case 'company': {
        // Another company: its last read shows at once (never a row of the one before), a new read follows.
        if (!id || id === snap?.company) return {}
        picks++
        ui.open = ''
        ui.cur = ''
        ui.confirm = ''
        reading++
        ui.busy = true
        paint()
        try {
          // The worker shows the one it knows: a key no longer in the list keeps the company it had.
          snap = (await host.request('company.pick', { key: id }, { timeoutMs: 120_000 })) as Snapshot
        } catch (e) {
          snap = { ...(snap ?? { rows: [], at: 0, partial: [] }), error: message(e) }
        } finally {
          if (--reading === 0) ui.busy = false
          paint()
        }
        return {}
      }
      case 'refresh':
        await load(true)
        return {}
      case 'seen':
        try {
          await host.request('looked.mark', {})
          await load(false)
        } catch {
          // The mark stays where it was; the next press tries again.
        }
        return {}
      case 'cancel':
        ui.confirm = ''
        paint()
        return {}
      case 'link':
        await open([url], ui.open || id)
        return {}
      case 'github':
        await open([url], id)
        return {}
      case 'open': {
        const urls = linksOf(model(), id)
        await open(urls.length ? urls : url ? [url] : [], id)
        return {}
      }
      case 'done':
        if (it) await done(it)
        return {}
      case 'approve':
        if (it) await approve(it)
        return {}
      case 'answer':
        // From the list: the row opens with the cursor in its box.
        if (!it) return {}
        show(id)
        return { focusBox: true }
      case 'send':
        if (it) await sendBox(it)
        return {}
      default:
        return {}
    }
  }

  const key = async (k: string): Promise<Effect | false> => {
    const m = model()
    const intent = keyIntent(k, m, ui, (id) => linksOf(m, id))
    if (!intent) return false
    switch (intent.do) {
      case 'move':
        ui.cur = intent.id
        ui.confirm = ''
        paint()
        return { reveal: true }
      case 'open':
        return show(intent.id)
      case 'close':
        return press('close')
      case 'cancel':
        return press('cancel')
      case 'done':
        return press('done', intent.id)
      case 'answer':
        return press('answer', intent.id)
      case 'link':
        await open(intent.urls, m.cur)
        return {}
    }
  }

  return {
    ui,
    get snap() {
      return snap
    },
    model,
    html: () => renderApp(snap, ui, host.now()),
    load,
    press,
    key,
    draft(id, text) {
      ui.drafts = { ...ui.drafts, [id]: text }
    },
    ended(id, result) {
      say(id, result)
      paint()
    },
    resize(width, wideAt) {
      const wide = width >= wideAt
      if (wide === ui.wide) return
      ui.wide = wide
      paint()
    },
  }
}
