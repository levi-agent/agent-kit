// agent-kit's `review list --json` to the panel's rows. Pure, so src/rows.test.ts covers it.
import { COMPANY } from './config'
import type { Row } from './protocol'

type Json = Record<string, unknown>

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

const KIND_WORD: Record<string, string> = {
  spec: 'Spec to approve before the build',
  design: 'Design to approve before the build',
  plan: 'Design plan to approve',
  result: 'Result to ship',
  stuck: 'Stuck after approval: approve repairs it',
  pr: 'Needs your approval on GitHub',
}

function linksOf(it: Json): Row['links'] {
  const out: Row['links'] = []
  const seen = new Set<string>()
  const add = (url: string, label: string) => {
    if (!/^https?:\/\//.test(url) || seen.has(url)) return
    seen.add(url)
    out.push({ url, label: label || 'Open' })
  }
  for (const l of Array.isArray(it.links) ? (it.links as Json[]) : []) add(str(l.url), str(l.label))
  add(str(it.url), 'Pull request')
  add(str(it.prUrl), 'Pull request')
  return out
}

function whyOf(it: Json): string {
  const pr = (it.pr && typeof it.pr === 'object' ? it.pr : it) as Json
  const gate = Array.isArray(pr.why) ? (pr.why as unknown[]).map(str).filter(Boolean) : []
  const word = KIND_WORD[str(it.kind)] ?? 'Waits for you'
  return gate.length ? `${word}: ${gate.join('; ')}` : word
}

function summaryOf(it: Json): string {
  const own = str(it.summary)
  if (own) return own
  const pr = it.pr && typeof it.pr === 'object' ? (it.pr as Json) : null
  return str(pr?.summary) || str(it.sentences) || str(pr?.sentences)
}

/** Which group a review item sits in, and what its action unblocks. */
export function placeOf(kind: string): { group: Row['group']; unblocks: string; weight: number } {
  switch (kind) {
    case 'spec':
    case 'design':
    case 'plan':
      return { group: 'decide', unblocks: 'Starts the build', weight: 100 }
    case 'stuck':
      return {
        group: 'approve',
        unblocks: 'Repairs a build that stopped after your yes',
        weight: 90,
      }
    case 'pr':
      return { group: 'approve', unblocks: 'Lets the PR merge', weight: 70 }
    default:
      return { group: 'approve', unblocks: 'Merges the work and frees its agent', weight: 80 }
  }
}

/** The board kinds a task row can have: each has its own buttons (panel.tsx), none has Approve. */
export const TASK_KINDS = new Set(['you', 'ask', 'permission', 'auth'])

/** A You: task: its title starts "You:" and no agent works on it (the board shows an agent as `app`). */
export const isYou = (title: string, app = ''): boolean => /^you:/i.test(title) && !app

/** The row kind of a board task blocked on him, by the board's kind of ask. */
const askKind = (kind: string): string =>
  kind === 'permission' ? 'permission' : kind === 'auth' ? 'auth' : 'ask'

/** Group, what it unblocks and its weight, for a board task that waits for him (boardRows and needs rows). */
function taskPlace(kind: string, title: string): { group: Row['group']; unblocks: string; weight: number } {
  switch (kind) {
    case 'you':
      return {
        group: DECIDE.test(title) ? 'decide' : 'do',
        unblocks: 'Lets the CEO carry on with the next step',
        weight: 60,
      }
    case 'auth':
      return { group: 'do', unblocks: 'Gives an agent the login or key it waits for', weight: 85 }
    case 'permission':
      return { group: 'approve', unblocks: 'Lets a stopped agent continue', weight: 85 }
    default:
      return { group: 'decide', unblocks: 'Lets a stopped agent continue', weight: 85 }
  }
}

/**
 * A review list `needs` item (a board task that asks him; agent-kit review.mjs needsItem): never approved here
 * (agent-kit refuses it). Its kind comes from its title and the board's words in `why` (review.mjs ASKS); the
 * worker swaps it for the board's own row when it has one, which knows the agent and the description.
 */
function needsKind(it: Json): string {
  const why = (Array.isArray(it.why) ? (it.why as unknown[]).map(str) : [str(it.why)]).join(' ')
  if (/^you:/i.test(str(it.title)) && !str(it.app)) return 'you'
  if (/needs your OK/i.test(why)) return 'permission'
  if (/login or a key/i.test(why)) return 'auth'
  return 'ask'
}

export function toRows(data: unknown): Row[] {
  const items = (data && typeof data === 'object' ? (data as Json).items : null) as Json[] | null
  if (!Array.isArray(items)) return []
  return items
    .filter((it) => it && typeof it === 'object' && str(it.id))
    .map((it) => {
      const raw = str(it.kind) || 'result'
      if (raw === 'needs') return needsRow(it)
      const kind = raw
      const place = placeOf(kind)
      const gate = it.pr && typeof it.pr === 'object' ? (it.pr as Json) : null
      const ghUrl = str(gate?.url) || str(it.prUrl)
      const github =
        kind !== 'pr' && str(it.github) && /^https:\/\/github\.com\//.test(ghUrl)
          ? { key: str(it.github), url: ghUrl }
          : null
      return {
        id: str(it.id),
        ref: str(it.ref) || str(it.key) || str(it.id),
        kind,
        group: place.group,
        unblocks: place.unblocks,
        rank: place.weight,
        product: str(it.product) || str(it.repo),
        ...(str(it.repo) ? { repo: str(it.repo) } : {}),
        line: str(it.line) || str(it.title),
        why: whyOf(it),
        summary: summaryOf(it),
        links: linksOf(it),
        ci: str(it.ci),
        at: num(it.at),
        canApprove: kind !== 'pr',
        task: kind === 'pr' ? '' : str(it.id),
        github,
        ...(str(it.note) ? { note: str(it.note) } : {}),
      } satisfies Row
    })
}

function needsRow(it: Json): Row {
  const kind = needsKind(it)
  const title = str(it.title)
  const place = taskPlace(kind, title)
  const desc = str(it.description)
  const repo = str(it.repo) || str(it.id).split('/')[0]
  const why = Array.isArray(it.why) ? (it.why as unknown[]).map(str).filter(Boolean).join('; ') : str(it.why)
  const ask = kind === 'you' ? askLine(desc) : ''
  const msg = it.asks ? str(it.line) : ''
  return {
    id: str(it.id),
    ref: str(it.ref) || str(it.key) || str(it.id),
    kind,
    ...(ask ? { ask } : {}),
    ...actionOf(msg, ask, title, kind),
    group: place.group,
    unblocks: place.unblocks,
    rank: place.weight,
    product: str(it.product) || repo,
    ...(repo ? { repo } : {}),
    line: (kind === 'you' ? title : str(it.line) || title).replace(/^you:\s*/i, ''),
    why: why || (kind === 'you' ? 'Only you can do this' : 'An agent asked and waits'),
    summary: kind === 'you' ? desc || str(it.summary) : str(it.summary) || desc,
    links: [...linksOf(it), ...linksIn(desc)].filter(
      (l, i, all) => all.findIndex((o) => o.url === l.url) === i,
    ).slice(0, 8),
    ci: '',
    at: num(it.at),
    canApprove: false,
    task: str(it.id),
    github: null,
  }
}

/** Words in a You: task that put it on a clock or on revenue: it unblocks more. */
const URGENT =
  /\b(launch|go-live|stripe|ads?|revenue|deadline|today|tomorrow|ends?|by (mon|tue|wed|thu|fri|sat|sun))\b/i
// A You: task that is a choice, not a chore: it starts with the verb, or asks go or no, or to pick.
const DECIDE = /^you:\s*(yes|ok|pick|choose|decide|confirm)\b|\bgo or no\b|\bpick the\b|\bpick a\b/i

/** A board task as `herdr-projects list --json` shows it, with its description when read. */
export interface BoardTask {
  id: string
  state: string
  kind?: string
  stage?: string
  title: string
  /** The agent's program when one works on it (claude, codex); none for a You: task. */
  app?: string
  msg?: string
  description?: string
  /** When the task last changed, ms (from its task.json). */
  at?: number | string
  /** 0 to 100, when its agent reported how far it is. */
  progress?: number
  /** Its pull request's URL, when it has one. */
  pr?: string
  /** The board review of its work: `meets` and the findings. */
  review?: unknown
}

/** A board task id as people say it: `maelstrom/702` is `MB-702` where the company set a prefix. */
export function refOf(id: string): string {
  const [repo, n] = id.split('/')
  return COMPANY.refPrefix[repo] && n ? `${COMPANY.refPrefix[repo]}-${n}` : id
}

/**
 * Board tasks that wait for Christoph and that the review list does not hold: `You:` tasks that
 * are open (accounts, logins, keys, settings only he can do) and any agent's open ask (KIT-25:
 * every "needs you" counts). `skip` is the ids the review list already shows.
 */
export function boardRows(tasks: unknown, skip: Set<string>, now = Date.now()): Row[] {
  if (!Array.isArray(tasks)) return []
  const out: Row[] = []
  for (const t of tasks as BoardTask[]) {
    if (!t || typeof t !== 'object' || !str(t.id) || skip.has(t.id)) continue
    const title = str(t.title)
    const you = isYou(title, str(t.app))
    const asks = t.state === 'blocked' && t.stage === 'asks'
    if (t.state === 'done' || t.stage === 'done') continue
    if (!you && !asks) continue
    const kind = you ? 'you' : askKind(str(t.kind))
    const place = taskPlace(kind, title)
    const repo = t.id.split('/')[0]
    const desc = str(t.description) || str(t.msg)
    const ask = you ? askLine(desc) : ''
    out.push({
      id: `task:${t.id}`,
      ref: refOf(t.id),
      kind,
      ...(ask ? { ask } : {}),
      ...actionOf(str(t.msg), ask, title, kind),
      group: place.group,
      unblocks: place.unblocks,
      rank: place.weight + (URGENT.test(title + ' ' + str(t.msg)) ? 15 : 0),
      product: repo,
      repo,
      line: title.replace(/^you:\s*/i, ''),
      why: str(t.msg) || (you ? 'Only you can do this' : 'An agent asked and waits'),
      summary: desc,
      links: linksIn(desc),
      github: null,
      ci: '',
      at: num(Number(t.at)) || now,
      canApprove: false,
      task: t.id,
    })
  }
  return out
}

/**
 * A You: task's ask: the first line of its description's `Ask:` (agent-kit's You: task shape), without the
 * word; '' when it has none.
 */
export function askLine(text: string): string {
  const m = /^[\s>*_-]*\**ask\**\s*:\**\s*(\S.*)$/im.exec(text)
  if (!m) return ''
  const line = m[1].replace(/\*+$/, '').trim()
  return line.length <= 280 ? line : `${line.slice(0, 279).replace(/\s+\S*$/, '')}…`
}

/** A board msg that talks about the agent, not to him: no action to show ("Parked: …", "see closing note"). */
const AGENT_TALK = /^(parked|blocked|stuck|waiting|paused)\b|\bneeds \w+'s\b|\bsee (the )?closing note\b/i
const MINUTES = /^\s*(?:about\s+|~\s*)?(\d+)\s*(?:min|mins|minutes)\b\.?\s*[:,\-–—]?\s*/i

/**
 * His one action on a board task, verb first, and its minutes: from the msg in the run rules' shape
 * (`<minutes> min: <verb> <what>`, agent-kit rules/decision-memo.md §3b), else the description's Ask line, else
 * the title. A msg that opens with the place ("on sandbox.polar.sh (org x) raise …") gets the place moved to the end.
 */
/** An agent's ask whose msg says no action: the verb its kind asks for, then what the task is about. */
const KIND_VERB: Record<string, string> = {
  auth: 'Give the login or key for',
  permission: 'Say yes or no to',
  ask: 'Answer the question on',
}

export function actionOf(
  msg: string,
  ask: string,
  title: string,
  kind = 'you',
): { action: string; minutes?: number } {
  const timeIn = (t: string) => Number(/\(?(?:about\s+|~\s*)?(\d+)\s*min\b/i.exec(t)?.[1] ?? 0)
  const m = MINUTES.exec(msg)
  let minutes = m ? Number(m[1]) : 0
  const said = (m ? msg.slice(m[0].length) : msg).split('\n')[0].trim()
  // "Need AgentMail: widen the key's scope" is the agent's need; what he does follows the colon.
  // "Need an API key to fill the brain" names only the thing: he provides it.
  const need = /^(?:i\s+|we\s+)?needs?\s+(.+)$/i.exec(said)
  const asked = !need ? said : /^[^:]{1,80}:\s*(\S.*)$/.exec(need[1])?.[1] ?? `provide ${need[1]}`
  let action = asked && !AGENT_TALK.test(asked) ? asked : ''
  if (!action && ask) {
    const a = MINUTES.exec(ask)
    action = a ? ask.slice(a[0].length) : ask
  }
  if (!action) {
    // A Conventional Commits title ("chore(wavedance): sandbox licence") says what, not what to do.
    const what = title.replace(/^you:\s*/i, '').replace(/^[a-z]+(\([^)]*\))?!?:\s*/i, '')
    action = KIND_VERB[kind] ? `${KIND_VERB[kind]} ${what}` : what
  }
  // "on sandbox.polar.sh (org cbiering) raise the limit" → "raise the limit on sandbox.polar.sh (org cbiering)"
  const place = /^(on|in|at)\s+(\S+\.\S+(?:\s+\([^)]*\))?)[,:]?\s+([a-z].*)$/i.exec(action)
  if (place) action = `${place[3]} ${place[1].toLowerCase()} ${place[2]}`
  // "(links inside)": the card's Open button is that link.
  action = action.replace(/\s*\((?:links? inside|see (?:the )?(?:description|note|links?))\)/i, '').replace(/[.;:,\s]+$/, '')
  action = action.charAt(0).toUpperCase() + action.slice(1)
  minutes ||= timeIn(ask) || timeIn(title)
  return minutes ? { action, minutes } : { action }
}

/** What a link is called on its button: its host, and where several share a host, the page each opens. */
export function labelOf(url: URL, shared: boolean): string {
  if (!shared) return url.host
  // A link that carries the page it is about (a console's ?id=https://site/page/) is named by that page.
  const inner = /[?&][^=]+=(https?%3A[^&]+)/i.exec(url.search)?.[1]?.replace(/%3A/gi, ':').replace(/%2F/gi, '/')
  const path = (inner ? new URL(inner).pathname : url.pathname).split('/').filter(Boolean)
  return `${url.host} · ${path.pop() ?? (inner ? new URL(inner).host : '/')}`
}

/** The https links in a task's description: the pages the step-by-step points to. */
export function linksIn(text: string): Row['links'] {
  const found: { url: string; at: URL }[] = []
  for (const m of text.matchAll(/https?:\/\/[^\s)>\]"'`]+/g)) {
    const url = m[0].replace(/[.,;:]+$/, '')
    if (found.some((f) => f.url === url)) continue
    try {
      found.push({ url, at: new URL(url) })
    } catch {
      // Not a URL after all: no button.
    }
  }
  const shown = found.slice(0, 8)
  const shared = (host: string) => shown.filter((f) => f.at.host === host).length > 1
  return shown.map((f) => ({ url: f.url, label: labelOf(f.at, shared(f.at.host)) }))
}

/** Groups in the order he works them; inside, what unblocks most first, then the oldest. */
export function order(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => b.rank - a.rank || a.at - b.at)
}

/** The repos agent-kit could not read, as one line each. */
export function partialOf(data: unknown): string[] {
  const errors = data && typeof data === 'object' ? (data as Json).errors : null
  if (!Array.isArray(errors)) return []
  return errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).slice(0, 5)
}

/** The rows of the default repos (config `repos`), or all of them; rows with no repo always show. */
export function inScope(rows: Row[], all: boolean, repos: readonly string[] = COMPANY.repos): Row[] {
  if (all || !repos.length) return rows
  const want = new Set(repos.map((r) => r.toLowerCase()))
  return rows.filter((r) => {
    const repo = (r.repo ?? '').toLowerCase()
    return !repo || want.has(repo)
  })
}
