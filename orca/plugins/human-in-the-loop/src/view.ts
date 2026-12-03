// What the panel shows, worked out from the snapshot and the panel's own state: the views, whose turn each
// section is, the one task that is next for him, the buttons of each kind of row, and what a key does.
// Pure (no DOM, no host), so the tests cover it; render.ts turns it into HTML, frame.ts runs it.
import { COMPANY } from './config'
import { plainTitle, scopeOf } from './handoff'
import type { AgentRow, HandedRow, Row, Snapshot } from './protocol'
import { inScope, TASK_KINDS } from './rows'

export type Tab = 'yours' | 'agents' | 'results' | 'all'
export type Section = 'yours' | 'working' | 'stuck' | 'handed'

/** The panel's own state. */
export interface Ui {
  /** The view he picked; '' until he does: Your turn in the sidebar, All in a wide tab. */
  tab: Tab | ''
  /** The panel is at least COMPANY.wide across. */
  wide: boolean
  allRepos: boolean
  /** The row opened in the detail, '' for the list. */
  open: string
  /** The row the keys act on, '' for the first. */
  cur: string
  /** The action waiting for its second press: `approve:<id>` or `done:<id>`. */
  confirm: string
  /** Sections he opened or shut himself, by `<tab>:<section>`. */
  shut: Record<string, boolean>
  drafts: Record<string, string>
  outcome: Record<string, { ok: boolean; message: string }>
  busy: boolean
}

export const START: Ui = {
  tab: '',
  wide: false,
  allRepos: false,
  open: '',
  cur: '',
  confirm: '',
  shut: {},
  drafts: {},
  outcome: {},
  busy: false,
}

export type Item =
  | { type: 'yours'; id: string; row: Row }
  | { type: 'agent'; id: string; row: AgentRow }
  | { type: 'handed'; id: string; row: HandedRow }

export interface Model {
  tab: Tab
  /** His rows in scope, ranked: the first is next, the rest the queue. */
  yours: Row[]
  next: Row | null
  queue: Row[]
  working: AgentRow[]
  stuck: AgentRow[]
  handed: HandedRow[]
  /** Handed back after his last-looked mark. */
  unseen: number
  /** His rows in repos the default view hides. */
  hidden: number
  /** Which sections the view has, and which of them are shut to their header. */
  shows: Record<Section, boolean>
  shut: Record<Section, boolean>
  /** Row ids in the order the keys walk them: what is on screen, top to bottom. */
  order: string[]
  cur: string
  open: Item | null
}

export function span(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000))
  if (m < 90) return `${m} min`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`
}

const two = (n: number) => String(n).padStart(2, '0')
export const clock = (at: number) => `${two(new Date(at).getHours())}:${two(new Date(at).getMinutes())}`
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const dayTime = (at: number) => `${new Date(at).getDate()} ${MONTHS[new Date(at).getMonth()]} ${clock(at)}`

/** A board task that waits for him (a You: task, an agent's question, permission or login): never approved here. */
export const isTask = (it: Row) => Boolean(it.task) && TASK_KINDS.has(it.kind)
/** Anything that waits on him to do or answer, not to approve: a board task, or an Orca worktree's "Needs you". */
export const asksHim = (it: Row) => isTask(it) || it.kind === 'question'

const APPROVE_WORD: Record<string, string> = {
  spec: 'Approve the spec',
  design: 'Approve the design',
  plan: 'Approve the plan',
  result: 'Approve and merge',
  stuck: 'Approve the repair',
  pr: 'Approve on GitHub',
}

/** His row as one sentence, verb first: the action a task asks for, or what his approval is for. */
export function sentenceOf(it: Row): string {
  if (asksHim(it)) return it.action || plainTitle(it.line)
  return `${APPROVE_WORD[it.kind] ?? 'Approve'}: ${plainTitle(it.line)}`
}

/** The product chip: the loop's product, else the title's scope, else the repo. */
export function productOf(it: Row): string {
  return it.productKey || scopeOf(it.line, it.product || it.repo || '')
}

export const unblocksOf = (it: Row) => (it.unblocks ? `${it.unblocks}${it.stage ? ` (${it.stage} stage)` : ''}` : '')

/** The PR a row links to, as "#603"; '' when none. */
export function prOf(it: { links: { url: string }[] }): string {
  const n = it.links.map((l) => /\/pull\/(\d+)/.exec(l.url)?.[1]).find(Boolean)
  return n ? `#${n}` : ''
}

/** What Done means on a board task, by kind; null: the kind has no Done (an agent's question is answered). */
export function doneWords(it: Row): { press: string; sure: string; note: string } | null {
  if (!isTask(it)) return null
  switch (it.kind) {
    case 'you':
      return { press: 'Done', sure: 'Yes, mark done', note: 'Done marks the task done on the board and tells the CEO.' }
    case 'permission':
      return { press: 'Grant it', sure: 'Yes, grant it', note: 'Grant it tells the agent yes, go ahead.' }
    case 'auth':
      return { press: 'Done', sure: 'Yes, it is set', note: 'Done tells the agent the login or key is in place.' }
    default:
      return null
  }
}

export type Act = 'open' | 'done' | 'answer' | 'approve' | 'github' | 'send' | 'cancel' | 'pick'

export interface Button {
  act: Act
  label: string
  icon: 'external-link' | 'check' | 'message-square' | 'undo-2' | 'git-pull-request' | ''
  /** The key that presses it. */
  key: '' | 'O' | 'D' | 'A'
  primary: boolean
  /** In its second-press state: pressing again does it. */
  sure: boolean
  disabled: boolean
  /** For `open` and `github`: where it goes. */
  url: string
}

const btn = (over: Partial<Button> & Pick<Button, 'act' | 'label'>): Button => ({
  icon: '',
  key: '',
  primary: false,
  sure: false,
  disabled: false,
  url: '',
  ...over,
})

/** The label of the Open button: where it goes when there is one place, how many when several. */
function openLabel(links: Row['links']): string {
  if (links.length > 1) return `Open the ${links.length} links`
  const label = links[0].label
  return /pull request/i.test(label) ? 'Open PR' : `Open ${label.split(' · ')[0]}`
}

/**
 * The buttons of one of his rows, the one that leads first. `inDetail`: the answer box is on screen, so
 * Answer and Send back send what it holds; in the list they open the row with the box focused.
 */
export function buttonsOf(it: Row, ui: Pick<Ui, 'confirm'>, inDetail = false): Button[] {
  const out: Button[] = []
  const open = it.links.length
    ? btn({ act: 'open', label: openLabel(it.links), icon: 'external-link', key: 'O', url: it.links[0].url })
    : null
  if (asksHim(it)) {
    const words = doneWords(it)
    const sure = ui.confirm === `done:${it.id}`
    // In the list a step of his own leads with the place to do it, then Done. In the detail, where he has
    // read the steps, Done leads. An agent's question: the answer leads.
    const lead = open && !inDetail
    if (lead) out.push({ ...open, primary: Boolean(words) && !sure })
    if (words)
      out.push(btn({ act: 'done', label: sure ? words.sure : words.press, icon: 'check', key: 'D', primary: sure || !lead, sure }))
    if (sure) out.push(btn({ act: 'cancel', label: 'Cancel' }))
    out.push(
      btn({
        act: inDetail ? 'send' : 'answer',
        label: inDetail && it.kind === 'question' ? 'Send answer' : 'Answer',
        icon: inDetail || !words ? 'message-square' : '',
        key: 'A',
        primary: !words,
      }),
    )
    if (open && !lead) out.push(open)
    return out
  }
  if (it.github)
    out.push(
      btn({
        act: 'github',
        label: `1. Approve ${it.github.key} on GitHub`,
        icon: 'external-link',
        primary: true,
        url: `${it.github.url}/files`,
      }),
    )
  if (it.canApprove) {
    const sure = ui.confirm === `approve:${it.id}`
    const word = it.kind === 'result' ? 'Approve and merge' : it.kind === 'stuck' ? 'Approve the repair' : 'Approve, build it'
    out.push(
      btn({
        act: 'approve',
        label: sure ? `Yes, approve ${it.ref.split(' ')[0]}` : `${it.github ? '2. ' : ''}${word}`,
        icon: 'check',
        primary: !it.github,
        sure,
        disabled: Boolean(it.github),
      }),
    )
    if (sure) out.push(btn({ act: 'cancel', label: 'Cancel' }))
    out.push(btn({ act: inDetail ? 'send' : 'answer', label: 'Send back', icon: 'undo-2', key: 'A' }))
  } else if (!it.github && open && it.kind === 'pr') {
    // A PR that needs his own GitHub approval: nothing to approve from here.
    return [{ ...open, label: 'Approve on GitHub', primary: true, url: `${open.url}/files` }]
  }
  if (open) out.push(open)
  return out
}

/** The words under the answer box: what each button does with it. */
export function hintOf(it: Row): string {
  if (asksHim(it)) {
    const words = doneWords(it)
    const answer =
      it.kind === 'you'
        ? 'Answer writes your words into the task and tells the CEO.'
        : it.kind === 'question'
          ? 'Your answer starts a fresh agent in its worktree with your words.'
          : 'Answer sends your words to its agent.'
    return [words?.note, answer, 'Nothing here can be approved, so there is no Approve.'].filter(Boolean).join(' ')
  }
  if (it.github)
    return 'Its PR needs your own approval on GitHub first. Then press Refresh: step 2 unlocks. Send back goes to its agent in your words.'
  if (it.canApprove) return 'Approve asks once more before it acts, and has no single key. Send back goes to its agent in your words.'
  return 'Approve it on GitHub: the link opens its changed files.'
}

const SECTIONS: Section[] = ['yours', 'working', 'stuck', 'handed']
const IN_TAB: Record<Tab, Section[]> = {
  // Your turn keeps the others as one-line headers, so he sees that agents hold work without reading it.
  yours: ['yours', 'working', 'stuck', 'handed'],
  agents: ['working', 'stuck'],
  results: ['handed'],
  all: ['yours', 'working', 'stuck', 'handed'],
}

/** Everything the panel draws, from the last read and the panel's own state. */
export function modelOf(snap: Snapshot | null, ui: Ui): Model {
  const every = snap?.rows ?? []
  const repos = snap?.repos ?? []
  const yours = inScope(every, ui.allRepos, repos)
  const agents = snap?.agents ?? []
  const working = agents.filter((a) => a.state === 'working')
  const stuck = agents.filter((a) => a.state === 'stuck')
  const handed = snap?.handed ?? []
  const tab: Tab = ui.tab || (ui.wide ? 'all' : 'yours')
  const shows = Object.fromEntries(SECTIONS.map((s) => [s, IN_TAB[tab].includes(s)])) as Record<Section, boolean>
  const shut = Object.fromEntries(
    SECTIONS.map((s) => [s, ui.shut[`${tab}:${s}`] ?? (tab === 'yours' && s !== 'yours')]),
  ) as Record<Section, boolean>
  const on = (s: Section) => shows[s] && !shut[s]
  const order = [
    ...(on('yours') ? yours.map((r) => r.id) : []),
    ...(on('working') ? working.map((r) => r.id) : []),
    ...(on('stuck') ? stuck.map((r) => r.id) : []),
    ...(on('handed') ? handed.map((r) => r.id) : []),
  ]
  const find = (id: string): Item | null => {
    const y = yours.find((r) => r.id === id)
    if (y) return { type: 'yours', id, row: y }
    const a = agents.find((r) => r.id === id)
    if (a) return { type: 'agent', id, row: a }
    const h = handed.find((r) => r.id === id)
    return h ? { type: 'handed', id, row: h } : null
  }
  const open = ui.open ? find(ui.open) : null
  return {
    tab,
    yours,
    next: yours[0] ?? null,
    queue: yours.slice(1),
    working,
    stuck,
    handed,
    unseen: handed.filter((h) => h.at > (snap?.looked ?? 0)).length,
    hidden: every.length - inScope(every, false, repos).length,
    shows,
    shut,
    order,
    // The row the keys act on: the open one, else the one he moved to, else the first on screen.
    cur: open ? open.id : order.includes(ui.cur) ? ui.cur : (order[0] ?? ''),
    open,
  }
}

/** The one line beside a section's title. `short` is for the sidebar. */
export function digestOf(section: Section, m: Model, now: number, short: boolean): string {
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  switch (section) {
    case 'yours': {
      if (!m.yours.length) return ''
      const oldest = m.yours.reduce((a, r) => (r.at && (!a || r.at < a) ? r.at : a), 0)
      const wait = oldest ? `${short ? 'oldest' : 'oldest wait'} ${span(now - oldest)}` : ''
      const timed = m.yours.filter((r) => r.minutes)
      const sum = timed.reduce((a, r) => a + (r.minutes ?? 0), 0)
      // Only tasks that state their minutes count: the rest are not guessed.
      const minutes = timed.length ? `${sum} min stated on ${timed.length} of ${m.yours.length}` : ''
      return short ? wait : [minutes, wait].filter(Boolean).join(', ')
    }
    case 'working': {
      if (!m.working.length) return ''
      const day = new Date(now).setHours(0, 0, 0, 0)
      const known = m.working.filter((a) => a.since)
      if (known.length === m.working.length && known.every((a) => a.since >= day))
        return m.working.length === 1 ? 'started today' : m.working.length === 2 ? 'both started today' : 'all started today'
      const longest = known.reduce((a, r) => (!a || r.since < a ? r.since : a), 0)
      return longest ? `longest for ${span(now - longest)}` : ''
    }
    case 'stuck': {
      if (!m.stuck.length) return ''
      const n = (k: string) => m.stuck.filter((a) => a.ceo?.kind === k).length
      const told = n('told')
      const queued = n('queued')
      const none = n('none')
      if (short) return [told ? `CEO has ${told}` : '', none ? `${none} no plan` : ''].filter(Boolean).join(', ')
      return [
        told ? `The CEO has ${told}` : '',
        queued ? `${plural(queued, 'waits', 'wait')} behind another task` : '',
        none ? `${plural(none, 'has', 'have')} no plan` : '',
      ]
        .filter(Boolean)
        .join(', ')
    }
    case 'handed': {
      if (!m.handed.length) return ''
      const n = (k: string) => m.handed.filter((h) => h.kind === k).length
      const parts = [n('merged') ? `${n('merged')} merged` : '', n('none') ? `${n('none')} without a change` : '', n('closed') ? `${n('closed')} closed` : '']
      return parts.filter(Boolean).slice(0, short ? 2 : 3).join(', ')
    }
  }
}

/** What a key press means. `link`: open that URL. `box`: put the cursor in the answer box. */
export type Intent =
  | { do: 'move'; id: string }
  | { do: 'open'; id: string }
  | { do: 'close' }
  | { do: 'cancel' }
  | { do: 'done'; id: string }
  | { do: 'answer'; id: string }
  | { do: 'link'; urls: string[] }
  | null

/**
 * j and k (or the arrows) move, Enter opens the row, Escape goes back, d is Done (pressed twice: it asks once
 * more), a puts him in the answer box, o opens the row's links. Approve has no key on purpose.
 */
export function keyIntent(key: string, m: Model, ui: Pick<Ui, 'confirm'>, snapLinks: (id: string) => string[]): Intent {
  const k = key.length === 1 ? key.toLowerCase() : key
  const at = m.order.indexOf(m.cur)
  const item = m.cur
  switch (k) {
    case 'j':
    case 'ArrowDown':
    case 'k':
    case 'ArrowUp': {
      if (!m.order.length) return null
      const step = k === 'j' || k === 'ArrowDown' ? 1 : -1
      const to = m.order[Math.min(m.order.length - 1, Math.max(0, (at < 0 ? 0 : at) + step))]
      // With a row open the detail follows the cursor, as a mail client's reading pane does.
      return m.open ? { do: 'open', id: to } : { do: 'move', id: to }
    }
    case 'Enter':
      return item && !m.open ? { do: 'open', id: item } : null
    case 'Escape':
      return ui.confirm ? { do: 'cancel' } : m.open ? { do: 'close' } : null
    case 'd': {
      const row = m.yours.find((r) => r.id === item)
      return row && doneWords(row) ? { do: 'done', id: row.id } : null
    }
    case 'a': {
      const row = m.yours.find((r) => r.id === item)
      return row && (asksHim(row) || row.canApprove) ? { do: 'answer', id: row.id } : null
    }
    case 'o': {
      const urls = item ? snapLinks(item) : []
      return urls.length ? { do: 'link', urls } : item && !m.open ? { do: 'open', id: item } : null
    }
    default:
      return null
  }
}

/** The pages `o` opens for a row: his step's links, a PR's changed files where he approves on GitHub. */
export function linksOf(m: Model, id: string): string[] {
  const y = m.yours.find((r) => r.id === id)
  if (y) {
    if (y.github) return [`${y.github.url}/files`]
    if (y.kind === 'pr' && y.links[0]) return [`${y.links[0].url}/files`]
    return y.links.map((l) => l.url)
  }
  const a = [...m.working, ...m.stuck].find((r) => r.id === id)
  if (a) return a.links.slice(0, 1).map((l) => l.url)
  const h = m.handed.find((r) => r.id === id)
  return h?.link ? [h.link.url] : []
}

/** Is a wait long enough to show in amber. */
export const isOld = (at: number, now: number) => at > 0 && now - at >= COMPANY.oldMs
/** Did it change hands recently enough to show both parties. */
export const isFresh = (since: number, now: number) => since > 0 && now - since < COMPANY.freshMs
