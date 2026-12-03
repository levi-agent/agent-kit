// Whose turn a task is, and how it got there. Pure: the worker reads the board (list and facts.ts), Orca and
// the wait log and passes them in. Nothing here guesses: a time, a plan or a progress no source states is
// left out, and the panel then shows none.
import { COMPANY } from './config'
import type { Facts, TaskFacts } from './facts'
import type { AgentRow, CeoPlan, Hand, HandedRow, Handoff, LogEntry, Row } from './protocol'
import { type BoardTask, isYou, refOf } from './rows'

type Json = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

const CC = /^([a-z]+)(?:\(([^)]*)\))?!?:\s*/i

/** A task title as a sentence: no "You:", no Conventional Commit prefix, capital first. */
export function plainTitle(title: string): string {
  const t = title.replace(/^you:\s*/i, '').replace(CC, '').trim()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** The product a title names as its Conventional Commit scope ("feat(wavedance): …"), else the repo. */
export function scopeOf(title: string, repo: string): string {
  return CC.exec(title.replace(/^you:\s*/i, ''))?.[2]?.toLowerCase() || repo
}

/** The first sentence of a text, at most `max` characters; an ellipsis says it was cut mid-sentence. */
export function firstSentence(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const end = /[.!?](?=\s|$)/.exec(flat.slice(24))
  const cut = end ? flat.slice(0, 24 + end.index + 1) : flat
  if (cut.length <= max) return cut
  return `${cut.slice(0, max - 1).replace(/\s+\S*$/, '')}…`
}

/** "claude-fable-5-2" as people say it: "Fable 5.2"; "codex/gpt-5.5": "GPT 5.5". */
export function modelLabel(model: string): string {
  const m = model.split('/').pop()?.replace(/^claude-/, '') ?? ''
  const parts = /^([a-z]+)[- ]?(.*)$/i.exec(m)
  if (!parts) return m
  const name = parts[1].length <= 3 ? parts[1].toUpperCase() : parts[1].charAt(0).toUpperCase() + parts[1].slice(1)
  const version = parts[2].replace(/-(?=\d)/g, '.').replace(/-/g, ' ')
  return version ? `${name} ${version}` : name
}

/** A board review as a few words: "pass, 2 minor", "fail, 1 major"; '' without a review. */
export function verdictOf(review: unknown): string {
  if (!review || typeof review !== 'object') return ''
  const r = review as Json
  if (typeof r.meets !== 'boolean') return ''
  const counts: Record<string, number> = {}
  for (const f of Array.isArray(r.findings) ? (r.findings as Json[]) : []) {
    const k = str(f?.severity) || 'finding'
    counts[k] = (counts[k] ?? 0) + 1
  }
  const order = ['blocker', 'critical', 'major', 'minor']
  const words = Object.keys(counts)
    .sort((a, b) => (order.indexOf(a) + 9) % 9 - (order.indexOf(b) + 9) % 9)
    .map((k) => `${counts[k]} ${k}`)
  return [r.meets ? 'pass' : 'fail', ...words].join(', ')
}

/** A You: task comes from the CEO; everything else that waits for him comes from an agent. */
export function handOfRow(row: Pick<Row, 'kind' | 'at'>): Hand {
  return { holder: 'you', from: row.kind === 'you' ? 'ceo' : 'agent', since: row.at || 0 }
}

const CEO_SAYS = /^\s*CEO\b[\s,:]*/i
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Who told an agent a line. The board only says it was typed in, not by whom, so the rule is: a line signed
 * with the owner's name ("Christoph: …", as this panel signs his answers) is his; one signed "CEO" is the
 * CEO's; an unsigned one is the CEO's where a CEO drives the board (`hasCeo`), else his.
 */
export function teller(head: string, hasCeo: boolean): { from: 'ceo' | 'you'; text: string } {
  if (CEO_SAYS.test(head)) return { from: 'ceo', text: head.replace(CEO_SAYS, '') }
  const own = new RegExp(`^\\s*${esc(COMPANY.owner)}\\s*[:,]\\s*`, 'i')
  if (own.test(head)) return { from: 'you', text: head.replace(own, '') }
  return { from: hasCeo ? 'ceo' : 'you', text: head }
}

/** The same ask under every id it had (log.ts askKey): `task:maelstrom/490` is `maelstrom/490`. */
const key = (id: string) => id.replace(/^task:/, '')

/** The board keeps the first 200 characters of a line said to an agent. */
const HEAD_MAX = 200

/** A line said to an agent as one sentence; one the board cut mid-sentence ends in an ellipsis. */
function saidLine(text: string, head: string): string {
  const line = firstSentence(text, 200)
  if (head.length < HEAD_MAX || /[.!?…]$/.test(line)) return line
  return `${line.replace(/\s+\S*$/, '')}…`
}

const MAX_EVENTS = 12

/**
 * A task's handoff history, oldest first: who gave it to whom (the board's start, the CEO's and the owner's
 * words to its agent, the agent's asks and failures from the CEO inbox, its reviews, his own answers) and
 * when an ask left his list (the wait log). The first event and the newest ones are kept.
 */
export function historyOf(
  id: string,
  task: Pick<BoardTask, 'title' | 'app'> | null,
  facts: Facts,
  log: LogEntry[],
): Handoff[] {
  const out: Handoff[] = []
  const taskId = key(id)
  const f = facts.tasks[taskId]
  const inbox = facts.inbox
  if (f) {
    const title = plainTitle(f.title || task?.title || '')
    if (isYou(f.title || task?.title || '', task?.app ?? (f.startedAt ? 'agent' : '')))
      out.push({ at: f.created, from: 'ceo', to: 'you', text: title })
    else if (f.startedAt) out.push({ at: f.startedAt, from: 'ceo', to: 'agent', text: title })
    for (const s of f.saidBy) {
      // The board's own prompts (the task, the reviewer's rounds) are not a handoff between people.
      if (s.by !== 'you' || !s.head.trim()) continue
      const who = teller(s.head, facts.ceo)
      out.push({ at: s.at, from: who.from, to: 'agent', text: saidLine(who.text, s.head) })
    }
    for (const r of f.reviews) {
      const counts = Object.entries(r.counts).map(([k, n]) => `${n} ${k}`)
      out.push({
        at: r.at,
        from: 'reviewer',
        to: '',
        text: `${r.meets ? 'Pass' : 'Fail'} in round ${r.round}${counts.length ? `: ${counts.join(', ')}` : ''}.`,
      })
    }
  }
  // The CEO inbox is the board telling the CEO about a task. An ask is his when the task holds it now, or
  // when the wait log shows it on his list at that time.
  const asksNow = f?.stage === 'asks' && f.blocked ? f.blocked.at : 0
  const listed = log.filter((e) => key(e.id) === taskId).map((e) => e.opened)
  const own: number[] = []
  for (const e of inbox) {
    if (e.id !== taskId || !e.at) continue
    if (e.from.startsWith('orca/')) {
      own.push(e.at)
      out.push({ at: e.at, from: 'you', to: 'ceo', text: firstSentence(e.msg, 200) })
    } else if (e.event === 'needs you') {
      const his =
        (asksNow > 0 && Math.abs(e.at - asksNow) < 2 * 60_000) || listed.some((at) => Math.abs(at - e.at) < 5 * 60_000)
      out.push({ at: e.at, from: 'agent', to: his ? 'you' : 'ceo', text: firstSentence(e.msg, 200) })
    } else if (e.event === 'ready to approve') {
      const review = /\bReview:[^.]*\./i.exec(e.msg)?.[0] ?? ''
      out.push({ at: e.at, from: 'agent', to: 'ceo', text: `Ready to approve.${review ? ` ${review}` : ''}` })
    } else if (e.event === 'failed') {
      // A retry that is under way is no handoff.
      if (/trying again/i.test(e.msg)) continue
      const review = /^review\b/i.test(e.msg)
      // The board's line about a failed review says what the review itself already says.
      if (review && f?.reviews.some((r) => Math.abs(r.at - e.at) < 2 * 60_000)) continue
      out.push({ at: e.at, from: review ? 'reviewer' : 'agent', to: review ? '' : 'ceo', text: firstSentence(e.msg, 200) })
    }
  }
  const mine = f ? isYou(f.title || task?.title || '', task?.app ?? '') : false
  for (const e of log) {
    if (key(e.id) !== taskId) continue
    // When it came onto his list, where nothing above says so (a PR, an Orca worktree, a result to approve).
    // A You: task came when the CEO made it.
    // The entry that is still open is the ask the task holds now, where the board gave that its own line.
    const current = !e.closed && asksNow > 0 && out.some((x) => x.to === 'you' && Math.abs(x.at - asksNow) < 2 * 60_000)
    if (!mine && !current && !out.some((x) => x.to === 'you' && Math.abs(x.at - e.opened) < 5 * 60_000))
      out.push({ at: e.opened, from: 'agent', to: 'you', text: firstSentence(plainTitle(e.line), 200) })
    // His own Done or Answer from this panel is already there as his words. Else the log only knows that
    // it left: he answered, approved or did it, or the CEO did.
    if (e.closed && !own.some((at) => Math.abs(at - e.closed) < 5 * 60_000))
      out.push({ at: e.closed, from: 'you', to: '', text: 'Left your list: answered, approved or done.' })
  }
  out.sort((a, b) => a.at - b.at)
  const tidy = out.filter(
    (e, i) => e.at > 0 && !(i > 0 && out[i - 1].from === e.from && out[i - 1].to === e.to && out[i - 1].text === e.text),
  )
  return tidy.length <= MAX_EVENTS ? tidy : [tidy[0], ...tidy.slice(-(MAX_EVENTS - 1))]
}

/** How a stuck board task is stuck, in the board's words. */
function stuckOf(t: BoardTask, f: TaskFacts | undefined): { why: AgentRow['why']; now: string } {
  const msg = str(t.msg).split('\n')[0].trim()
  // A terminal's leftovers (key hints, table rules) are no reason.
  const sane = msg.length > 0 && msg.length <= 160 && !/\s{4,}|·\s*esc\b/.test(msg)
  if (t.stage === 'after') {
    const on = (f?.after ?? []).map(refOf)
    return { why: 'waits', now: on.length ? `waits on ${on.join(', ')}` : sane ? msg : 'waits behind another task' }
  }
  if (t.state === 'error')
    return { why: 'error', now: t.stage === 'nosummary' ? 'stopped without a summary' : sane ? msg : 'failed' }
  if (/limit|cap\b|rate/i.test(msg)) return { why: 'limit', now: msg }
  return { why: 'limit', now: sane ? msg : t.stage === 'stopped' ? 'stopped' : 'blocked' }
}

const short = (ref: string) => ref.replace(/^[A-Za-z]+-/, '')

/**
 * What the CEO does about a stuck task. The board has no field for a plan, so: a task that waits behind
 * another says the board's own rule; else the CEO's last words to its agent since it got stuck; else none,
 * and since when the CEO knows (the board's event in its inbox).
 */
export function ceoPlan(
  t: BoardTask,
  facts: Facts,
  stuckIds: Set<string>,
  since: number,
  now: number,
): CeoPlan {
  const f = facts.tasks[t.id]
  const inbox = facts.inbox
  if (t.stage === 'after') {
    const on = f?.after ?? []
    const held = on.filter((id) => stuckIds.has(id))
    const refs = (held.length ? held : on).map(refOf)
    const name = refs.join(', ') || 'the task before it'
    return {
      kind: 'queued',
      text: held.length ? `Starts by itself once ${name} is done, and that is stuck too.` : `Starts by itself once ${name} is done.`,
      short: `after ${refs.map(short).join(', ') || 'another'}`,
      at: since,
      late: false,
    }
  }
  const told = [...(f?.saidBy ?? [])]
    .reverse()
    .find((s) => s.by === 'you' && s.head.trim() && teller(s.head, facts.ceo).from === 'ceo' && s.at >= since - 60_000)
  if (told) {
    const text = saidLine(teller(told.head, facts.ceo).text, told.head)
    return { kind: 'told', text: text.charAt(0).toUpperCase() + text.slice(1), short: 'told its agent', at: told.at, late: false }
  }
  const known = inbox
    .filter((e) => e.id === t.id && !e.from && e.at >= since - 10 * 60_000)
    .reduce((m, e) => (m && m < e.at ? m : e.at), 0)
  const day = known ? new Date(known).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''
  return {
    kind: 'none',
    text: known ? `CEO looks at it. In the CEO inbox since ${day}.` : 'CEO looks at it.',
    short: 'looks at it',
    at: known,
    late: now - (known || since) > COMPANY.lateMs && (known || since) > 0,
  }
}

/** Board links of a task: its PR and its report. */
function taskLinks(t: BoardTask, f: TaskFacts | undefined): Row['links'] {
  const out: Row['links'] = []
  const pr = str(t.pr) || f?.pr || ''
  if (/^https?:\/\//.test(pr)) out.push({ url: pr, label: `Pull request #${pr.split('/').pop()}` })
  if (f?.report && /^https?:\/\//.test(f.report)) out.push({ url: f.report, label: 'Report' })
  return out
}

/**
 * The tasks agents hold, from the board: working ones first (newest start first), then stuck ones (longest
 * first). `yours` is the board ids that already wait for him: those are his rows, not an agent's.
 */
export function agentRows(
  tasks: BoardTask[],
  facts: Facts,
  log: LogEntry[],
  yours: Set<string>,
  now: number,
): AgentRow[] {
  const open = tasks.filter((t) => t && str(t.id) && t.state !== 'done' && t.stage !== 'done' && !yours.has(t.id))
  const stuck = open.filter(
    (t) => t.state === 'error' || (t.state === 'blocked' && t.stage !== 'asks' && !isYou(str(t.title), str(t.app))),
  )
  const stuckIds = new Set(stuck.map((t) => t.id))
  const rowOf = (t: BoardTask, state: AgentRow['state']): AgentRow => {
    const f = facts.tasks[t.id]
    const repo = t.id.split('/')[0]
    const since = f?.since || f?.startedAt || f?.at || 0
    const how = state === 'stuck' ? stuckOf(t, f) : { why: '' as const, now: str(t.msg).split('\n')[0].trim() }
    // He answered, approved or did his step, and the agent went on: the wait log saw the ask close.
    const his = log
      .filter((e) => key(e.id) === t.id && e.closed && (!since || e.closed >= since - 10 * 60_000))
      .reduce((m, e) => Math.max(m, e.closed), 0)
    const hand: Hand =
      state === 'stuck'
        ? { holder: 'agent', from: '', since }
        : { holder: 'agent', from: his ? 'you' : f?.startedAt ? 'ceo' : '', since: his || since }
    const progress = typeof t.progress === 'number' ? t.progress : f?.watch?.progress
    return {
      id: t.id,
      ref: refOf(t.id),
      task: t.id,
      state,
      why: how.why,
      line: plainTitle(str(t.title)),
      product: scopeOf(str(t.title), repo),
      repo,
      now: how.now,
      ...(state === 'working' && typeof progress === 'number' && progress > 0 ? { progress } : {}),
      ...(state === 'working' && f?.watch?.eta ? { eta: f.watch.eta } : {}),
      model: modelLabel(f?.model ?? ''),
      since,
      hand,
      ...(state === 'stuck' ? { ceo: ceoPlan(t, facts, stuckIds, since, now) } : {}),
      links: taskLinks(t, f),
      history: historyOf(t.id, t, facts, log),
    }
  }
  const working = open
    .filter((t) => t.state === 'working')
    .map((t) => rowOf(t, 'working'))
    .sort((a, b) => b.since - a.since)
  const held = stuck.map((t) => rowOf(t, 'stuck')).sort((a, b) => a.since - b.since)
  return [...working, ...held]
}

/**
 * Orca's own agents, from `orca worktree ps --json`: a worktree with a working agent is a working row, one
 * whose agent waits at a prompt is stuck. Not the main checkouts, not the CEO's worktree, not a board task's
 * worktree (`skipPaths`: the board row already says it) and not a worktree that already asks him (`yours`).
 */
export function orcaAgentRows(worktrees: unknown, skipPaths: Set<string>, yours: Set<string>): AgentRow[] {
  const out: AgentRow[] = []
  for (const w of Array.isArray(worktrees) ? (worktrees as Json[]) : []) {
    const path = str(w?.path)
    if (!w || !path || w.isMainWorktree || w.isArchived || skipPaths.has(path)) continue
    if (yours.has(`orca:${path}`) || path === COMPANY.ceo.worktree) continue
    const agents = (Array.isArray(w.agents) ? (w.agents as Json[]) : []).filter((a) => a && !a.parentPaneKey)
    if (agents.some((a) => str(a.conversationName) === COMPANY.ceo.title)) continue
    const working = agents.find((a) => a.state === 'working')
    const waits = agents.find((a) => a.state === 'blocked' || a.state === 'waiting')
    const a = working ?? waits
    if (!a) continue
    const name = str(w.displayName) || path.split('/').pop() || path
    const repo = str(w.repo)
    const pr = typeof w.linkedPR === 'number' ? w.linkedPR : 0
    const since = num(a.stateStartedAt) || num(w.lastActivityAt)
    const said = firstSentence(str(a.lastAssistantMessage), 140)
    out.push({
      id: `orca:${path}`,
      ref: pr ? `${name} #${pr}` : name,
      task: '',
      state: working ? 'working' : 'stuck',
      why: working ? '' : 'prompt',
      line: plainTitle(str(a.taskTitle) || str(w.comment) || str(a.conversationName) || name),
      product: repo,
      ...(repo ? { repo } : {}),
      now: working ? said : 'waits at a prompt in Orca',
      model: modelLabel(str(a.model)),
      since,
      hand: { holder: 'agent', from: '', since },
      ...(working
        ? {}
        : { ceo: { kind: 'none' as const, text: 'CEO looks at it.', short: 'looks at it', at: 0, late: false } }),
      links: [],
      history: [],
    })
  }
  return out
}

const NO_CHANGE = /\s*No change needed\.?\s*$/i

/**
 * The tasks agents finished since `from` (local midnight), newest first, by how the board says they ended:
 * merged (its PR), without a change (the board's "No change needed."), or closed with words (replaced,
 * superseded, done by hand). A You: task he did himself is not handed back.
 */
export function handedRows(tasks: BoardTask[], facts: Facts, log: LogEntry[], from: number): HandedRow[] {
  const out: HandedRow[] = []
  for (const t of tasks) {
    if (!t || !str(t.id) || (t.state !== 'done' && t.stage !== 'done')) continue
    const f = facts.tasks[t.id]
    if (!f || isYou(str(t.title), str(t.app))) continue
    const at = f.mergedAt || f.at
    if (at < from) continue
    const repo = t.id.split('/')[0]
    const msg = str(t.msg)
    const pr = str(t.pr) || f.pr
    const end = msg.replace(/\s*Freed \d+ [KMG]?B of temporary files\.?\s*$/i, '').trim()
    const merged = f.prState === 'merged' || /^merged\b/i.test(msg)
    const none = !merged && NO_CHANGE.test(end)
    const words = end.replace(NO_CHANGE, '').replace(/^Ready for review:\s*/i, '').trim()
    out.push({
      id: t.id,
      ref: refOf(t.id),
      task: t.id,
      line: plainTitle(str(t.title)),
      product: scopeOf(str(t.title), repo),
      repo,
      kind: merged ? 'merged' : none ? 'none' : 'closed',
      note: merged && pr ? `PR #${pr.split('/').pop()}` : firstSentence(words.charAt(0).toUpperCase() + words.slice(1), 140),
      at,
      link: /^https?:\/\//.test(pr) ? { url: pr, label: `PR #${pr.split('/').pop()}` } : null,
      history: historyOf(t.id, t, facts, log),
    })
  }
  return out.sort((a, b) => b.at - a.at)
}

/** Board tasks nobody holds: not started (and not a You: task of his), and stopped by hand. */
export function idleOf(tasks: BoardTask[], yours: Set<string>): { todo: number; stopped: number } {
  let todo = 0
  let stopped = 0
  for (const t of tasks) {
    if (!t || t.state !== 'idle' || yours.has(t.id) || isYou(str(t.title), str(t.app))) continue
    if (t.stage === 'stopped') stopped++
    else if (t.stage === 'todo') todo++
  }
  return { todo, stopped }
}
