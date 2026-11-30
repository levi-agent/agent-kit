/**
 * The review pane's row marks: one leading state icon per row, in the work board's glyphs and colours
 * (herdr-projects: crates/flow/src/board/theme/marks.rs for the glyphs, shown/states.rs and view/menu.rs for which
 * colour each state takes). Where a row's state means what a board state means, it takes that state's mark:
 *
 *   ?  red     needs your decision          the board's "asks you" (a task blocked on a question)
 *   !  red     approve again: head moved    a PR he approved at an older commit; the push since is not one the
 *                                          carry rule keeps (KIT-21), so GitHub's "approved" does not pass the gate.
 *                                          The board's "a yes or no" (a task blocked on a permission): his yes once
 *                                          more, not a first decision, so the list tells it from ? at a glance
 *   ◇  check   approved by you, waits       the board's own step (it checks, waits for GitHub's checks, merges)
 *   ↺  yellow  changes requested / sent back  back with its agent; yellow is the board's "an agent works"
 *   ✗  red     CI failing, or went wrong    the board's "went wrong"
 *   ◷  check   CI running                   the board's grey of its own step (it waits for GitHub's checks); not a
 *                                          moon, which on the board says an agent works
 *   ○  todo    draft, its agent still on it the board's "to do", its dim readable grey
 *   ✓  teal    merged or done               the board's "done"
 *
 * Every mark is one terminal column, no emoji. The colours are herdr's theme as the board resolves it, the
 * terminal's appearance and background included (board-theme.mjs). NO_COLOR: no colour, the marks alone say it.
 */
import { fgbgLight, herdrConfig, readConfig, resolve, sgr } from './board-theme.mjs'

/** Each state: its mark, the board's ink for it, and what the legend says. In the legend's order. */
export const MARKS = {
  decide: { mark: '?', ink: 'red', says: 'needs your decision: approve, or send back' },
  again: { mark: '!', ink: 'red', says: 'approve again: head moved since your approval (the merge gate does not count it)' },
  approved: { mark: '◇', ink: 'check', says: 'approved by you: the board builds it, waits for CI or merges' },
  back: { mark: '↺', ink: 'yellow', says: 'changes requested or sent back: with its agent again' },
  failing: { mark: '✗', ink: 'red', says: 'CI failing, or went wrong' },
  running: { mark: '◷', ink: 'check', says: 'CI running: GitHub’s checks are not done yet' },
  draft: { mark: '○', ink: 'todo', says: 'draft: its agent still works on it' },
  done: { mark: '✓', ink: 'teal', says: 'merged or done: nothing more waits for you' },
}

/** The pane's own status words (src/review.mjs, review-pane.mjs) that say what he did to a row this round. */
const APPROVED = new Set(['wait…', 'apprvd', 'merge', 'finish', 'build'])
const BACK = new Set(['back', 'chngs'])

/**
 * A row's state. `st` is the pane's status for it this round (statusOf: null when older than the brief).
 * In order: what he did here (a yes, a send back, a failed approve), then what went wrong, then CI, then a draft
 * still with its agent; else it waits for his decision.
 */
export function stateOf(it = {}, st = null) {
  if (it.done) return 'done'
  if (it.left) return 'approved'
  st = current(it, st)
  // A refused re-approve leaves it as it was: his to approve again.
  if (it.headMoved && (!st || st.ok === false)) return 'again'
  const short = st?.short ?? ''
  if (short === 'fail') return 'failing'
  if (BACK.has(short)) return 'back'
  if (APPROVED.has(short)) return 'approved'
  if (it.kind === 'stuck') return 'failing'
  if (it.ci === 'failing') return 'failing'
  if (it.ci === 'pending') return 'running'
  // The board opens every PR as a draft, and his yes counts on one: only a draft whose agent still works is not his yet.
  if (it.draft && it.agentWorking) return 'draft'
  return 'decide'
}

/**
 * The pane's status for a row, when it still speaks of the row as it is: a PR's counts only at the head it was made
 * at (a push since makes it an earlier round's), and one saved without a head counts until GitHub says the head moved
 * past his approval. Answers st or null.
 */
export function current(it = {}, st = null) {
  if (!st || it.kind !== 'pr') return st
  return (st.head ? st.head !== it.head : it.headMoved) ? null : st
}

/** The mark of a row: { state, mark, ink }. */
export function markOf(it, st) {
  const state = stateOf(it, st)
  return { state, mark: MARKS[state].mark, ink: MARKS[state].ink }
}

/**
 * ink name → escape, for this machine's herdr and this terminal, as the board paints (board-theme.mjs): herdr's
 * config (`read` stands in for the file in tests), `seen` what the terminal told of itself (readAnswers), else
 * COLORFGBG's word on the appearance. NO_COLOR: no colour.
 */
export function loadInks({ env = process.env, home = env.HOME ?? '', read, seen = {} } = {}) {
  if (env.NO_COLOR) return {}
  const told = { ...seen, light: seen.light ?? fgbgLight(env) }
  const { pal } = resolve(readConfig(herdrConfig({ env, home, ...(read ? { read } : {}) })), told)
  return Object.fromEntries(['red', 'green', 'yellow', 'teal', 'check', 'todo', 'review'].map((k) => [k, sgr(pal[k])]))
}

/** How long a row he approved here stays after it left the list: long enough to see it go ◇, then ✓. */
export const LEFT_FOR_MS = 30 * 60 * 1000

/**
 * The rows he approved from this pane that are no longer in the list, kept for a while (LEFT_FOR_MS) so their
 * mark shows what came of his yes: ◇ while it waits for CI or the merge, ✓ once the board has its task done.
 * prev: the rows shown before (kept ones among them, `left: true`); next: the list now; statusOf(id): the pane's
 * status this round; finished: [{ id, pr }] the board's done tasks (collect().finished); merged: the PR URLs GitHub
 * says are merged (prStates). Answers the kept rows.
 */
export function keepLeft(prev = [], next = [], { statusOf = () => null, finished = [], merged = [], now = Date.now(), keepMs = LEFT_FOR_MS } = {}) {
  const here = new Set(next.map((it) => it.id))
  const done = new Set([...finished.flatMap((f) => [f.id, f.pr].filter(Boolean)), ...merged])
  const out = []
  for (const it of prev) {
    if (here.has(it.id)) continue
    const leftAt = it.left ? it.leftAt : now
    if (!it.left && stateOf(it, statusOf(it.id)) !== 'approved') continue
    if (now - leftAt > keepMs) continue
    const isDone = Boolean(it.done) || [it.id, it.task, it.url, it.prUrl].some((k) => k && done.has(k))
    out.push({ ...it, left: true, leftAt, done: isDone })
  }
  return out
}

/** The PR of a row, the one GitHub is asked whether it merged: a PR row's own, a result's. */
export const prUrlOf = (it) => (it?.kind === 'pr' ? it.url : it?.prUrl) || ''
