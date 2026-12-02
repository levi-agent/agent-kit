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

export function toRows(data: unknown): Row[] {
  const items = (data && typeof data === 'object' ? (data as Json).items : null) as Json[] | null
  if (!Array.isArray(items)) return []
  return items
    .filter((it) => it && typeof it === 'object' && str(it.id))
    .map((it) => {
      const kind = str(it.kind) || 'result'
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
      } satisfies Row
    })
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
  msg?: string
  description?: string
  /** When the task last changed, ms (from its task.json). */
  at?: number | string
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
    const you = /^you:/i.test(title)
    const asks = t.state === 'blocked' && t.stage === 'asks'
    if (t.state === 'done' || t.stage === 'done') continue
    if (!you && !asks) continue
    const kind = str(t.kind)
    let group: Row['group'] = 'do'
    let unblocks = 'Lets the CEO carry on with the next step'
    if (you) {
      if (DECIDE.test(title)) group = 'decide'
    } else if (kind === 'auth') {
      unblocks = 'Gives an agent the login or key it waits for'
    } else {
      group = kind === 'permission' ? 'approve' : 'decide'
      unblocks = 'Lets a stopped agent continue'
    }
    const n = t.id.split('/').pop() ?? t.id
    const repo = t.id.split('/')[0]
    const desc = str(t.description) || str(t.msg)
    out.push({
      id: `task:${t.id}`,
      ref: COMPANY.refPrefix[repo] ? `${COMPANY.refPrefix[repo]}-${n}` : t.id,
      kind: you ? 'you' : kind === 'permission' ? 'permission' : 'ask',
      group,
      unblocks,
      rank: (you ? 60 : 85) + (URGENT.test(title + ' ' + str(t.msg)) ? 15 : 0),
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

/** The https links in a task's description: the pages the step-by-step points to. */
export function linksIn(text: string): Row['links'] {
  const out: Row['links'] = []
  for (const m of text.matchAll(/https?:\/\/[^\s)>\]"'`]+/g)) {
    const url = m[0].replace(/[.,;:]+$/, '')
    if (!out.some((l) => l.url === url)) out.push({ url, label: new URL(url).host })
  }
  return out.slice(0, 6)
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
