/**
 * The event router (docs/router.md): between the board's events and the CEO. Rules handle the routine, the
 * owner's own asks go to his Human in the loop panel, the CEO is woken for exceptions only (plus a digest).
 *
 * Pure: facts about a PR come in as plain data, nothing is read or written here; src/router.mjs does that.
 * Each rule is a function `(ctx) => decision | null`; the first that answers wins, and rule 6 always answers.
 * A decision is { route, rule, reason, actions, item? } with route one of:
 *
 *   drop       a repeat: nothing to do                           (rule 1)
 *   merge      merge through the existing path                   (rule 2)
 *   christoph  an Approve or Do item in the owner's panel        (rules 3, 5)
 *   retry      one automatic retry                               (rule 4)
 *   ceo        wake the CEO: an exception                        (rules 4 second failure, 5, 6)
 *
 * Whenever a fact a rule needs is missing (null/undefined), the rule does not answer "yes": when in doubt,
 * escalate. Config is the repo's `router` block of agent-kit.config.json (routerOf).
 *
 * An event is the board's inbox line: { at, id, kind, event, title, msg }.
 * Facts: { pr: { url, state, draft, head, ci: 'passing'|'failing'|'pending'|'none', ciLog, files: [paths],
 *                gates: [why], deps: [names], needsYou, reviewRequired, sentences, memo } | null,
 *          noteHash, review: 'pass'|'other'|null }
 */
import { createHash } from 'node:crypto'

// ---------- config ----------

const rx = (list, flags = 'i') => list.map((s) => (s instanceof RegExp ? s : new RegExp(s, flags)))

/** Paths and words that make a change visible to people; a company replaces them (router.userFacing). */
const USER_FACING_PATHS = [
  String.raw`\.(?:tsx|jsx|vue|svelte|css|scss|html|mp4|mov|webm|lottie)$`,
  String.raw`(?:^|/)(?:landing|screens?|ui|components|pages|public|assets|app-store|screenshots|design)/`,
]
const USER_FACING_WORDS = String.raw`\b(?:ui|ux|landing|screens?|video|design|wallpapers?|creative|ads?|app ?store|screenshots?|animation|theme|frontend|front-end|website|web ?site|reel|clip)\b`

/** Paths the merge gate keeps for the owner (hooks/merge-gate.sh): data structure, prices and payments. */
const OWNER_KEPT_PATHS = [
  String.raw`(?:^|/)migrations?/`,
  String.raw`\.sql$`,
  String.raw`(?:^|/)supabase/`,
  String.raw`convex/schema`,
  String.raw`(?:entitlement|stripe|polar|revenuecat|storekit|checkout|billing|paywall)`,
  String.raw`(?:^|/)wrangler\.jsonc?$`,
]

/** The router's folder: AGENT_KIT_ROUTER_DIR, else <board data>/router. */
export const routerDir = (env, data) => env.AGENT_KIT_ROUTER_DIR || `${data}/router`

const MECHANICAL = [
  String.raw`review timed out|review\.timeout`,
  String.raw`index is locked|index\.lock`,
  String.raw`could not push|failed to push|non-fast-forward`,
  String.raw`merge conflict|conflicts? (?:with|in) (?:main|origin)|CONFLICT \(`,
  String.raw`ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|\bHTTP 50[234]\b|50[234] (?:Bad Gateway|Service Unavailable|Gateway)|runner (?:lost|offline)|lost communication with the server|\bflaky (?:test|check|ci|build)s?\b|infrastructure (?:error|failure|issue|problem)`,
]
/** What a failed CI log has to show for the failure to count as infrastructure, not the code. */
const INFRA_LOG = [
  String.raw`ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network (?:error|timeout)`,
  String.raw`\b50[234]\b|Bad Gateway|Service Unavailable|Gateway Time-?out`,
  String.raw`runner (?:lost|offline)|lost communication|The operation was canceled|runner has received a shutdown signal`,
  String.raw`rate limit exceeded|registry\.npmjs\.org.*(?:timeout|ECONN)|Unable to (?:resolve|download) action`,
]
const HUMAN_ONLY = [
  String.raw`[A-Z0-9]_(?:KEY|TOKEN|SECRET|PASSWORD)\b`,
  String.raw`\b(?:log ?in|logged[- ]in|password|passcode|2fa|totp|captcha|credentials?|api key|secret key|access token|token|account|sign ?up|signups|purchase|payment|credit card|invoice)\b`,
  String.raw`by hand|\bon the mini\b|\bsh \S+\.sh\b|\bdialog\b`,
]
const CEO_DECISION = [String.raw`\b(?:scope|priorit\w*|should (?:we|i)|which (?:one|option)|OK to add|decide|either|or should)\b`]

/** The router block with every default filled in. @param {object} raw */
export function routerOf(raw = {}) {
  const digest = { from: 8, to: 22, everyHours: 2, ...(raw.digest ?? {}) }
  const uf = raw.userFacing ?? {}
  return {
    mode: ['off', 'shadow', 'live'].includes(raw.mode) ? raw.mode : 'off',
    repos: raw.repos ?? [], // board repos the rules may act on; empty: every repo
    userFacingPaths: rx(uf.paths ?? USER_FACING_PATHS),
    userFacingWords: new RegExp(uf.words ?? USER_FACING_WORDS, 'i'),
    ownerKept: rx(raw.ownerKept ?? OWNER_KEPT_PATHS),
    mechanical: rx([...MECHANICAL, ...(raw.mechanical ?? [])]),
    infraLog: rx([...INFRA_LOG, ...(raw.infraLog ?? [])]),
    humanOnly: rx([...HUMAN_ONLY, ...(raw.humanOnly ?? [])]),
    ceoDecision: rx([...CEO_DECISION, ...(raw.ceoDecision ?? [])]),
    digest,
    notify: raw.notify ?? null, // a command (relative to the repo) that delivers a message to the CEO, e.g. scripts/board-notify.sh
  }
}

// ---------- reading an event ----------

export const PR_URL = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/

export const prUrlOf = (event) => PR_URL.exec(`${event.pr ?? ''} ${event.msg ?? ''}`)?.[0] ?? ''

/** "Review: Pass · 1 minor" → 'pass'; any other verdict word → 'other'; no verdict → null. */
export function reviewOf(msg = '') {
  const m = /\bReview:\s*([A-Za-z]+)/i.exec(msg)
  return m ? (m[1].toLowerCase() === 'pass' ? 'pass' : 'other') : null
}

const hash = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 12)

/** The task of an event: the part of `maelstrom/679` or `MB-679` that names it. */
export const taskOf = (event) => String(event.id ?? '')

/** The state of an event, as the board names it: what "the same state" means for dedupe. */
export const stateOf = (event) => `${event.event ?? ''}|${event.kind ?? ''}`

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 400)

/**
 * What would make a repeat new: a commit, a closing note, a check change (ready to approve); for the other
 * events also their own words, since an agent asking something else is not the same ask. Facts missing:
 * the words of the event itself, so nothing is dropped on a guess.
 */
export function fingerprint(event, facts) {
  const ready = event.event === 'ready to approve'
  const pr = facts?.pr
  if (ready && pr?.head) return hash(`${pr.head}|${facts.noteHash ?? ''}|${pr.ci}|${(pr.ciFailing ?? []).join(',')}`)
  return hash(`msg|${squash(event.msg)}|${facts?.noteHash ?? ''}`)
}

// ---------- the rules ----------

const dec = (route, rule, reason, extra = {}) => ({ route, rule, reason, actions: [], ...extra })

/** Does any pattern match any of the strings? Answers the first hit as `pattern: string` or null. */
function hit(patterns, strings) {
  for (const s of strings) for (const re of patterns) if (re.test(s)) return s
  return null
}

/** The reasons a PR is not the routine kind: gates the merge path would stop on. */
export function gateReasons(pr, cfg) {
  const why = []
  const files = pr.files ?? []
  why.push(...(pr.gates ?? []))
  const kept = hit(cfg.ownerKept, files)
  if (kept) why.push(`owner-kept path: ${kept}`)
  if (pr.reviewRequired) why.push('the repo needs the owner’s review')
  if (pr.needsYou) why.push('its body asks for him')
  if ((pr.deps ?? []).length) why.push(`new dependency: ${pr.deps.slice(0, 3).join(', ')}`)
  return why
}

/** Tests and docs show nothing to a user, whatever their extension. */
const TESTS_AND_DOCS = /\.(?:test|spec)\.|(?:^|\/)(?:tests?|__tests__|docs?)\//i

/** The reasons a PR is user-facing (UI, landing, app screens, video, design). */
export function userFacingReasons(event, pr, cfg) {
  const why = []
  const path = hit(cfg.userFacingPaths, (pr.files ?? []).filter((f) => !TESTS_AND_DOCS.test(f)))
  if (path) why.push(`user-facing path: ${path}`)
  const words = cfg.userFacingWords.exec(event.title ?? '')
  if (words) why.push(`user-facing title: "${words[0]}"`)
  return why
}

const isReady = (event) => event.event === 'ready to approve'
const allowed = (event, cfg) => !cfg.repos.length || cfg.repos.includes(String(event.id).split('/')[0])

/** Rule 1. The same task and state already handled, and nothing new since. */
export function dedupe({ event, facts, state }) {
  const seen = state.handled?.[`${taskOf(event)}|${stateOf(event)}`]
  if (!seen) return null
  // A repeat after an automatic retry is the second failure, not a repeat: rule 4 escalates it.
  if (seen.route === 'retry') return null
  if (seen.fp !== fingerprint(event, facts)) return null
  return dec('drop', 1, `repeat of ${stateOf(event).replace('|', ' / ')} already handled (${seen.route}) at ${seen.at}, nothing new since`)
}

/** Rule 3. User-facing, or a gate path / new dependency / owner-kept class: no merge, an Approve item for the owner. */
export function humanApprove({ event, facts, cfg }) {
  const pr = facts?.pr
  if (!isReady(event) || !pr) return null
  const gates = gateReasons(pr, cfg)
  const ui = userFacingReasons(event, pr, cfg)
  if (!gates.length && !ui.length) return null
  const gated = gates.length > 0
  const actions = []
  if (gated && !pr.sentences) actions.push({ type: 'tell', id: taskOf(event), once: `sentences|${taskOf(event)}|${pr.head}`, text: GATE_ASK })
  return dec('christoph', 3, [...gates, ...ui].join('; '), {
    actions,
    item: {
      kind: 'approve',
      id: taskOf(event),
      title: event.title,
      pr: pr.url,
      why: [...gates, ...ui],
      memo: pr.memo || '',
      sentences: pr.sentences || '',
      media: pr.media ?? [],
      gated,
    },
  })
}

/** What the agent is told when a gated PR has no three sentences yet. */
export const GATE_ASK =
  'Run the gate-reviewer on this PR and put its three sentences (what changes, what could go wrong, how to undo) ' +
  'in the PR body or your closing note, as a "For <owner>:" paragraph. The owner approves it in his panel.'

/** Rule 2. Review Pass, CI green, nothing gated, not user-facing: merge through the existing path. */
export function autoMerge({ event, facts, cfg }) {
  const pr = facts?.pr
  if (!isReady(event) || !pr || !allowed(event, cfg)) return null
  const review = facts.review ?? reviewOf(event.msg)
  if (review !== 'pass') return null
  if (pr.state && pr.state !== 'OPEN') return null
  if (pr.ci !== 'passing') return null
  if (!Array.isArray(pr.files) || !pr.files.length) return null // unknown files: unsure
  if (gateReasons(pr, cfg).length || userFacingReasons(event, pr, cfg).length) return null // rule 3's, kept here as the last guard
  const actions = []
  if (pr.draft) actions.push({ type: 'ready', pr: pr.url })
  actions.push({ type: 'merge', id: taskOf(event), pr: pr.url }) // never --anyway
  return dec('merge', 2, `review Pass, CI green, no gate path, no new dependency, not user-facing${pr.draft ? ' (draft marked ready first)' : ''}`, { actions })
}

/** Rule 4. Failed or blocked for a mechanical reason: one automatic retry; the second failure goes to the CEO. */
export function retryMechanical({ event, facts, state, cfg }) {
  const failed = event.event === 'failed'
  const ciBlocked = event.event === 'needs you' && /checks? failed/i.test(event.msg ?? '')
  if (!failed && !ciBlocked && event.event !== 'needs you') return null
  if (/rate limited|cap reached/.test(event.kind ?? '')) return null // the budget, not a glitch
  const text = squash(event.msg)
  if (hit(cfg.humanOnly, [text])) return null // a login or a key is not a glitch
  let why = hit(cfg.mechanical, [text]) && 'mechanical reason in its message'
  if (ciBlocked) {
    const log = facts?.pr?.ciLog
    why = log && hit(cfg.infraLog, [log]) ? 'CI failed for an infrastructure reason (check log)' : null
  }
  if (!why) return null
  if (!allowed(event, cfg)) return null
  const tries = state.retries?.[taskOf(event)]?.n ?? 0
  if (tries >= 1) return dec('ceo', 4, `failed again after one automatic retry (${why}): ${text.slice(0, 120)}`)
  const action = ciBlocked
    ? { type: 'tell', id: taskOf(event), text: `Pull request checks failed for an infrastructure reason. Re-run them or push again. The check log:\n${String(facts.pr.ciLog).slice(-1500)}` }
    : { type: 'retry', id: taskOf(event) }
  return dec('retry', 4, `${why}; first failure, retry once`, { actions: [action] })
}

/** Rule 5. An agent needs you: his (a login, a key, an account, a purchase) as a Do item, a decision for the CEO. */
export function needsYou({ event, cfg }) {
  if (event.event !== 'needs you') return null
  const text = squash(`${event.msg}`)
  if (hit(cfg.ceoDecision, [text])) return dec('ceo', 5, 'a decision the CEO can take')
  if (!hit(cfg.humanOnly, [text])) return null
  return dec('christoph', 5, 'only the owner can do it (login, key, account, purchase or a step on his machine)', {
    item: { kind: 'do', id: taskOf(event), title: event.title, why: [text.slice(0, 200)], memo: '', sentences: '', media: [], gated: false },
  })
}

/** Rule 6. Everything else, and anything a rule is unsure about. */
export function escalate({ event, facts }) {
  const bits = []
  if (isReady(event)) {
    if (!facts?.pr) bits.push('PR facts unavailable')
    else {
      if ((facts.review ?? reviewOf(event.msg)) !== 'pass') bits.push('review is not a clear Pass')
      if (facts.pr.ci !== 'passing') bits.push(`CI ${facts.pr.ci ?? 'unknown'}`)
      if (facts.pr.state && facts.pr.state !== 'OPEN') bits.push(`PR ${String(facts.pr.state).toLowerCase()}`)
      if (!(facts.pr.files ?? []).length) bits.push('changed files unknown')
    }
  }
  return dec('ceo', 6, bits.length ? `unsure: ${bits.join(', ')}` : `no rule covers ${stateOf(event).replace('|', ' / ')}`)
}

export const RULES = [dedupe, humanApprove, autoMerge, retryMechanical, needsYou, escalate]

/** The first rule that answers. A rule that throws is a rule that is unsure: the event goes on to the CEO. */
export function decide(event, facts, state = {}, cfg = routerOf()) {
  for (const rule of RULES) {
    try {
      const d = rule({ event, facts, state, cfg })
      if (d) return d
    } catch (e) {
      return dec('ceo', 6, `${rule.name} failed (${String(e.message ?? e).slice(0, 80)}): escalated`)
    }
  }
  return escalate({ event, facts })
}

// ---------- state ----------

/**
 * The state after an event was handled. `ok`: the decision's actions went through (an action that failed is not
 * "handled": the next event decides again, and the CEO hears of it through the caller).
 */
export function remember(state, event, d, facts, now, ok = true) {
  const next = { handled: { ...state.handled }, retries: { ...state.retries }, asked: { ...state.asked } }
  const id = taskOf(event)
  if (ok && d.route !== 'drop') next.handled[`${id}|${stateOf(event)}`] = { fp: fingerprint(event, facts), route: d.route, at: now }
  if (ok && d.route === 'retry') next.retries[id] = { n: (next.retries[id]?.n ?? 0) + 1, at: now }
  if (isReady(event) && d.route !== 'ceo') delete next.retries[id] // it got through: the next failure is a first one
  for (const a of d.actions ?? []) if (ok && a.once) next.asked[a.once] = now
  return next
}

/** The actions of a decision minus the ones that were already done (a `once` key in state.asked). */
export const pending = (d, state) => (d.actions ?? []).filter((a) => !(a.once && state.asked?.[a.once]))

// ---------- the table and the digest ----------

const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()

const ACTS = { drop: 'dropped', merge: 'merge', christoph: 'to Christoph', retry: 'retry', ceo: 'CEO' }

/** Rows of { event, decision } as a Markdown table (the dry-run replay shown in the PR). */
export function table(rows) {
  const head = '| # | time | task | event | → | rule | why |\n|--:|---|---|---|---|--:|---|'
  const body = rows.map(({ event: e, decision: d }, i) => `| ${i + 1} | ${cell(e.at.slice(5, 16).replace('T', ' '))} | ${cell(e.id)} | ${cell(e.event)} | ${ACTS[d.route]} | ${d.rule} | ${cell(d.reason)} |`)
  return [head, ...body].join('\n')
}

/** How many events went where, as { drop, merge, christoph, retry, ceo, total }. */
export function tally(rows) {
  const t = { drop: 0, merge: 0, christoph: 0, retry: 0, ceo: 0, total: rows.length }
  for (const { decision } of rows) t[decision.route]++
  return t
}

/** `at` (a Date) in the digest window (cfg.digest from..to hours, local time), and `everyHours` since the last. */
export function digestDue(now, last, cfg) {
  const h = now.getHours()
  if (h < cfg.digest.from || now.getHours() * 60 + now.getMinutes() > cfg.digest.to * 60) return false
  return !last || now - new Date(last) >= (cfg.digest.everyHours * 60 - 5) * 60000
}

/** The digest the CEO gets: what the rules did since the last one, so it can veto. null when nothing happened. */
export function digest(entries, { shadow = false } = {}) {
  const did = entries.filter((e) => e.route !== 'ceo')
  if (!did.length) return null
  const lines = []
  const label = { merge: 'merged', retry: 'retried', drop: 'dropped (repeat)', christoph: 'sent to Christoph' }
  for (const route of ['merge', 'retry', 'christoph', 'drop']) {
    const mine = did.filter((e) => e.route === route)
    if (!mine.length) continue
    lines.push(`${label[route]} (${mine.length}):`)
    const seen = new Set()
    for (const e of mine) {
      const k = `${e.id}|${e.reason}`
      if (seen.has(k)) continue
      seen.add(k)
      lines.push(`- ${e.id} ${e.title ? `“${String(e.title).slice(0, 60)}”` : ''} (rule ${e.rule}: ${e.reason})`.replace(/ +/g, ' '))
    }
  }
  const head = shadow ? 'Router digest (SHADOW: nothing below was done, this is what the rules would have done)' : 'Router digest: what the rules did since the last one'
  return `${head}\n${lines.join('\n')}\nVeto: tell me which one was wrong. A merge cannot be undone by the router; revert it as usual.`
}
