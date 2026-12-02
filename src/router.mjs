#!/usr/bin/env node
/**
 * The event router (docs/router.md): rules first, the CEO for exceptions.
 *
 *   agent-kit router decide [--json] [--event JSON]   one event (the board's HERDR_PROJECTS_ID/_TITLE/_EVENT/_MSG,
 *                                  or --event, or one JSON line on stdin). Prints `ceo` (wake it) or `skip` (the rules
 *                                  handled it); --json prints the decision. In `off` and `shadow` it always says `ceo`.
 *   agent-kit router replay [--day YYYY-MM-DD] [--file inbox.jsonl] [--no-facts] [--markdown]
 *                                  what each event of a day would have done (dry run: nothing is done, GitHub is only read)
 *   agent-kit router digest [--send] [--force]   what the rules did since the last digest; prints it, --send gives it to the CEO
 *   agent-kit router mode [off|shadow|live]      the one switch: show it, or set it (a file, no restart)
 *   agent-kit router report [--hours 24]         what the rules did (or would have) in the last hours
 *
 * Every decision is one line in <board data>/router/decisions.jsonl with its rule and reason. Company values come from
 * the router block of agent-kit.config.json (src/lib/router.mjs, routerOf).
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { boardBin, dataDir, needsYou as noteNeedsYou } from './lib/review.mjs'
import { gateSentences, parseCodeowners, gatePaths, newRuntimeDeps, depGate, ciState, prMemo } from './lib/waiting-prs.mjs'
import { decide, digest, digestDue, pending, prUrlOf, remember, reviewOf, routerDir, routerOf, table, tally, taskOf } from './lib/router.mjs'

const [cmd = 'help', ...args] = process.argv.slice(2)
const flag = (n) => args.includes(`--${n}`)
const opt = (n, d = '') => (args.includes(`--${n}`) ? (args[args.indexOf(`--${n}`) + 1] ?? d) : d)

const { config, main } = await import('./config.mjs')
const cfg = routerOf(config.router ?? {})
const home = homedir()
const data = dataDir(process.env, home)
const dir = routerDir(process.env, data)
const board = boardBin(process.env, home, existsSync)
const owner = config.linear.owner

// ---------- the switch ----------

/** off | shadow | live: AGENT_KIT_ROUTER, else the switch file, else the config, else off. */
export function modeNow() {
  const env = process.env.AGENT_KIT_ROUTER
  if (['off', 'shadow', 'live'].includes(env)) return env
  try {
    const m = readFileSync(join(dir, 'mode'), 'utf8').trim()
    if (['off', 'shadow', 'live'].includes(m)) return m
  } catch {}
  return cfg.mode
}

// ---------- files ----------

const read = (file, fallback) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}
const write = (file, v) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(`${file}.tmp`, `${JSON.stringify(v, null, 1)}\n`)
  renameSync(`${file}.tmp`, file) // whole or not at all
}

/**
 * One event at a time: the board may run board.notify for several events in the same second, and the state is read,
 * changed and written back. A lock folder (mkdir is atomic); a lock older than 5 minutes is a dead process's.
 */
function lock() {
  const l = join(dir, 'lock')
  mkdirSync(dir, { recursive: true })
  const end = Date.now() + 120000
  for (;;) {
    try {
      mkdirSync(l)
      return () => rmSync(l, { recursive: true, force: true })
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      try {
        if (Date.now() - statSync(l).mtimeMs > 300000) rmSync(l, { recursive: true, force: true })
      } catch {}
      if (Date.now() > end) throw new Error('router lock busy')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
  }
}
// Shadow decisions never count as handled in live: each mode keeps its own state.
const stateFile = (mode) => join(dir, `state-${mode}.json`)
const logLine = (entry) => {
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, 'decisions.jsonl'), `${JSON.stringify(entry)}\n`)
}
const decisions = () => {
  try {
    return readFileSync(join(dir, 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}

// ---------- GitHub and the board ----------

const run = (bin, a, input) => {
  const r = spawnSync(bin, a, { encoding: 'utf8', input, timeout: 120000 })
  return { ok: r.status === 0, out: `${r.stdout ?? ''}`.trim(), err: `${r.stderr ?? ''}`.trim() || r.error?.message || '' }
}
const gh = async (a) => {
  const r = run('gh', a)
  if (!r.ok) throw new Error(r.err || `gh ${a[0]} failed`)
  return r.out
}

const prCache = new Map()

/** Everything the rules need to know about a PR, read from GitHub. Null when it cannot be read: then rules are unsure. */
async function prFacts(url, { log = false } = {}) {
  if (!prCache.has(url)) prCache.set(url, readPr(url, log).catch(() => null))
  return prCache.get(url)
}

async function readPr(url, wantLog) {
  const slug = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url)
  if (!slug) return null
  const fields = 'number,state,isDraft,headRefOid,baseRefName,reviewDecision,statusCheckRollup,files,body,title'
  const pr = JSON.parse(await gh(['pr', 'view', url, '--json', fields]))
  let files = (pr.files ?? []).map((f) => f.path)
  if (files.length >= 100) {
    const all = (await gh(['api', '--paginate', `repos/${slug[1]}/pulls/${pr.number}/files`, '--jq', '.[].filename'])).split('\n').filter(Boolean)
    if (all.length) files = all
  }
  const raw = async (path, ref) => {
    try {
      return await gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${slug[1]}/contents/${path}${ref ? `?ref=${encodeURIComponent(ref)}` : ''}`])
    } catch {
      return null
    }
  }
  let rules = []
  for (const p of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    const t = await raw(p, pr.baseRefName)
    if (t != null) {
      rules = parseCodeowners(t)
      break
    }
  }
  const gates = gatePaths(rules, files).map((g) => `gate path: ${g.path} (${g.pattern})`)
  const own = depGate(pr.statusCheckRollup)
  const deps = []
  if (own === 'red') gates.push("new dependency (the repo's check is not green)")
  else if (own === null)
    for (const path of files.filter((f) => /(?:^|\/)package\.json$/.test(f))) {
      const [head, base] = await Promise.all([raw(path, pr.headRefOid), raw(path, pr.baseRefName)])
      if (head != null) deps.push(...newRuntimeDeps(base, head))
    }
  const ci = ciState(pr.statusCheckRollup)
  const names = [owner]
  let ciLog = ''
  if (wantLog && ci.state === 'failing') ciLog = await failedLog(slug[1], pr.statusCheckRollup)
  const media = [...String(pr.body ?? '').matchAll(/https?:\/\/[^\s)>\]]+\.(?:png|jpe?g|gif|webp|mp4|mov|webm)\b|https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/g)].map((m) => m[0])
  return {
    url,
    state: String(pr.state).toUpperCase(),
    draft: Boolean(pr.isDraft),
    head: pr.headRefOid ?? '',
    ci: ci.state,
    ciFailing: ci.failing,
    ciLog,
    files,
    gates,
    deps: [...new Set(deps)],
    needsYou: Boolean(noteNeedsYou(pr.body, names)),
    reviewRequired: pr.reviewDecision === 'REVIEW_REQUIRED',
    sentences: gateSentences(pr.body, owner),
    memo: prMemo(pr.body),
    media: [...new Set(media)],
  }
}

/** The tail of the log of the first failing GitHub Actions run, or ''. */
async function failedLog(slug, rollup = []) {
  try {
    const bad = rollup.find((c) => /FAIL|ERROR|TIMED_OUT/i.test(String(c.conclusion || c.state)) && /actions\/runs\/(\d+)/.test(c.detailsUrl ?? ''))
    if (!bad) return ''
    const id = /actions\/runs\/(\d+)/.exec(bad.detailsUrl)[1]
    return (await gh(['run', 'view', id, '-R', slug, '--log-failed'])).slice(-4000)
  } catch {
    return ''
  }
}

function noteHash(event) {
  const [repo, n] = String(event.id).split('/')
  try {
    const note = readFileSync(join(data, 'tasks', repo, n, 'closing.md'), 'utf8')
    return `${note.length.toString(36)}${note.slice(-80)}`
  } catch {
    return ''
  }
}

/** The PR of the event's task, from the board's own record, when the message (cut short) does not carry its URL. */
function taskPr(event) {
  const [repo, n] = String(event.id).split('/')
  try {
    const t = JSON.parse(readFileSync(join(data, 'tasks', repo, n, 'task.json'), 'utf8'))
    return (typeof t.pr === 'string' ? t.pr : t.pr?.url) || ''
  } catch {
    return ''
  }
}

async function factsFor(event, { live = true } = {}) {
  const url = prUrlOf(event) || taskPr(event)
  const checks = /checks? failed/i.test(event.msg ?? '')
  const pr = url && (event.event === 'ready to approve' || checks) ? await prFacts(url, { log: live && checks }) : null
  return { pr, noteHash: noteHash(event), review: reviewOf(event.msg) }
}

// ---------- actions ----------

const onBoard = (id) => {
  const r = run(board, ['list', '--json'])
  try {
    return JSON.parse(r.out).some((t) => t.id === id)
  } catch {
    return false
  }
}

/** Does one action; answers { ok, note }. Never passes --anyway. */
function act(a) {
  switch (a.type) {
    case 'ready': {
      const r = run('gh', ['pr', 'ready', a.pr])
      return { ok: r.ok, note: r.err || 'marked ready' }
    }
    case 'merge': {
      // The board's own path (it holds the merge setting and the checks); gh pr merge only for a task it does not know.
      const r = onBoard(a.id) ? run(board, ['approve', a.id]) : run('gh', ['pr', 'merge', a.pr, '--squash'])
      return { ok: r.ok, note: r.err || r.out.split('\n')[0] }
    }
    case 'retry': {
      const r = run(board, ['retry', a.id])
      return { ok: r.ok, note: r.err || r.out.split('\n')[0] }
    }
    case 'tell': {
      const r = run(board, ['tell', a.id, a.text])
      return { ok: r.ok, note: r.err || 'told' }
    }
    default:
      return { ok: false, note: `unknown action ${a.type}` }
  }
}

// ---------- the merge gate ----------

const GATE = process.env.AGENT_KIT_MERGE_GATE || fileURLToPath(new URL('../hooks/merge-gate.sh', import.meta.url))

/**
 * The merge a rule is about to do, put to the same hook that gates the CEO's merge (hooks/merge-gate.sh), with the
 * commands it would run: it blocks a result the owner reviews, data, prices and payments, a first launch, and red
 * checks. The router calls the board in a subprocess, which the hook never sees, so it is asked here. Read-only.
 * Answers null when the gate lets it through, else the first line it printed.
 */
function gateBlock(a, onBoardToo) {
  const commands = [...(onBoardToo ? [`herdr-projects approve ${a.id}`] : []), `gh pr merge ${a.pr} --squash`]
  for (const command of commands) {
    const r = spawnSync('bash', [GATE], { encoding: 'utf8', input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: main }), timeout: 120000 })
    if (r.status !== 0) return `${r.stderr ?? ''}`.trim().split('\n')[0] || `the merge gate refused (exit ${r.status})`
  }
  return null
}

/** A merge decision after the merge gate: unchanged, or held for the owner (his to merge), or sent to the CEO (the gate could not tell). */
function throughGate(d, event) {
  const merge = d.actions?.find((a) => a.type === 'merge')
  if (d.route !== 'merge' || !merge) return d
  const said = gateBlock(merge, onBoard(merge.id))
  if (!said) return d
  const owners = /owner (?:merges|approves)|is a result/i.test(said)
  if (!owners) return { route: 'ceo', rule: 2, reason: `the merge gate would not let it through: ${said}`, actions: [] }
  return {
    route: 'christoph',
    rule: 3,
    reason: `merge gate: ${said}`,
    actions: [],
    item: { kind: 'approve', id: taskOf(event), title: event.title, pr: merge.pr, why: [`merge gate: ${said}`], memo: '', sentences: '', media: [], gated: true },
  }
}

// ---------- decide ----------

function eventFromEnv() {
  const given = opt('event')
  if (given) return JSON.parse(given)
  const e = process.env
  if (e.HERDR_PROJECTS_EVENT) {
    return {
      at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
      id: e.HERDR_PROJECTS_ID ?? '',
      kind: e.HERDR_PROJECTS_KIND ?? e.HERDR_PROJECTS_EVENT,
      event: e.HERDR_PROJECTS_EVENT,
      title: e.HERDR_PROJECTS_TITLE ?? '',
      msg: e.HERDR_PROJECTS_MSG ?? '',
    }
  }
  return JSON.parse(readFileSync(0, 'utf8').trim().split('\n').pop())
}

/** The board's message is not in the environment: ask the board, as board-notify.sh does. */
function withMsg(event) {
  if (event.msg || !event.id) return event
  const r = run(board, ['list', '--json'])
  try {
    const row = JSON.parse(r.out).find((t) => t.id === event.id)
    if (row?.msg) event.msg = String(row.msg).slice(0, 600)
    if (row?.pr) event.pr = row.pr
    if (event.kind === event.event) {
      const m = event.msg
      if (event.event === 'failed') event.kind = /rate limit|usage limit/.test(m) ? 'rate limited' : /tokens|stopped at/.test(m) ? 'cap reached' : 'error'
      else if (event.event === 'needs you') event.kind = 'blocked'
    }
  } catch {}
  return event
}

async function decideCmd() {
  const mode = modeNow()
  const say = (word, d) => console.log(flag('json') ? JSON.stringify({ deliver: word, mode, ...d }) : word)
  if (mode === 'off') return say('ceo', { reason: 'router is off' })
  let event
  let unlock = () => {}
  try {
    unlock = lock()
    event = withMsg(eventFromEnv())
    const facts = await factsFor(event)
    const state = read(stateFile(mode), {})
    let d = throughGate(decide(event, facts, state, cfg), event)
    let ok = true
    let executed = []
    if (mode === 'live') {
      for (const a of pending(d, state)) {
        const r = act(a)
        executed.push({ type: a.type, ok: r.ok, note: String(r.note).slice(0, 160) })
        if (!r.ok) ok = false
      }
      mkdirSync(dir, { recursive: true })
      if (d.item && ok) appendFileSync(join(dir, 'asks.jsonl'), `${JSON.stringify({ at: event.at, ...d.item })}\n`)
      if (!ok) d = { ...d, route: 'ceo', reason: `${d.reason}; action failed: ${executed.find((x) => !x.ok)?.note}` }
    }
    write(stateFile(mode), remember(state, event, d, facts, event.at, ok))
    logLine({ at: event.at, mode, id: event.id, event: event.event, kind: event.kind, title: event.title, route: d.route, rule: d.rule, reason: d.reason, executed })
    return say(mode === 'live' && d.route !== 'ceo' ? 'skip' : 'ceo', d)
  } catch (e) {
    // Never lose an event: whatever went wrong, the CEO gets it.
    try {
      logLine({ at: new Date().toISOString(), mode, id: event?.id, event: event?.event, route: 'ceo', rule: 6, reason: `router error: ${String(e.message ?? e).slice(0, 160)}` })
    } catch {}
    return say('ceo', { reason: 'router error' })
  } finally {
    unlock()
  }
}

// ---------- replay ----------

async function replayCmd() {
  const file = opt('file', join(data, 'ceo-inbox.jsonl'))
  const day = opt('day', '')
  let events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  if (day) events = events.filter((e) => e.at.startsWith(day))
  let state = {}
  const rows = []
  for (const event of events) {
    const facts = flag('no-facts') ? { pr: null, noteHash: '', review: reviewOf(event.msg) } : await factsFor(event, { live: false })
    // The PR has merged since: the replay asks what the rules would have done while it was open.
    if (facts.pr) facts.pr = { ...facts.pr, state: 'OPEN' }
    const d = throughGate(decide(event, facts, state, { ...cfg, mode: 'live' }), event)
    rows.push({ event, decision: d })
    state = remember(state, event, d, facts, event.at, true)
  }
  const t = tally(rows)
  if (flag('markdown')) console.log(table(rows))
  else for (const { event: e, decision: d } of rows) console.log(`${e.at.slice(11, 16)} ${e.id.padEnd(15)} ${e.event.padEnd(17)} → ${d.route.padEnd(9)} r${d.rule} ${d.reason}`)
  console.log(`\n${t.total} events: ${t.ceo} to the CEO, ${t.drop} dropped, ${t.merge} merged, ${t.christoph} to Christoph, ${t.retry} retried`)
}

// ---------- digest, report, mode ----------

function digestCmd() {
  const mode = modeNow()
  const st = read(join(dir, 'digest.json'), {})
  const now = new Date()
  if (!flag('force') && !digestDue(now, st.last, cfg)) return console.log('no digest due')
  const since = st.last ?? '0'
  const mine = decisions().filter((e) => e.at > since && e.mode === mode && (mode === 'shadow' || !(e.executed ?? []).some((x) => !x.ok)))
  const text = digest(mine, { shadow: mode === 'shadow' })
  if (!text) return console.log('nothing happened: no digest')
  console.log(text)
  if (!flag('send') || mode === 'off') return
  if (mode === 'live') {
    // Through the repo's own notify command (it appends to the inbox and wakes the CEO), else into the inbox.
    if (cfg.notify) {
      const r = spawnSync(resolve(main, cfg.notify), [], { env: { ...process.env, AGENT_KIT_ROUTED: '1', HERDR_PROJECTS_EVENT: 'router digest', HERDR_PROJECTS_ID: 'router', HERDR_PROJECTS_TITLE: 'Router digest', HERDR_PROJECTS_MSG: text } })
      if (r.status !== 0) return console.error('digest: the notify command failed; it stays unsent')
    } else
      appendFileSync(join(data, 'ceo-inbox.jsonl'), `${JSON.stringify({ at: now.toISOString().replace(/\.\d+Z$/, 'Z'), id: 'router', kind: 'router digest', event: 'router digest', title: 'Router digest', msg: text })}\n`)
  }
  write(join(dir, 'digest.json'), { last: now.toISOString().replace(/\.\d+Z$/, 'Z') })
}

function reportCmd() {
  const hours = Number(opt('hours', '24'))
  const since = new Date(Date.now() - hours * 3600000).toISOString()
  const rows = decisions().filter((e) => e.at >= since).map((e) => ({ event: e, decision: { route: e.route, rule: e.rule, reason: e.reason } }))
  const t = tally(rows)
  console.log(`router (${modeNow()}), last ${hours}h: ${t.total} events: ${t.ceo} to the CEO, ${t.drop} dropped, ${t.merge} merged, ${t.christoph} to Christoph, ${t.retry} retried`)
  if (flag('markdown')) console.log(table(rows))
}

function modeCmd() {
  const to = args[0]
  if (!to) return console.log(`${modeNow()} (switch: ${join(dir, 'mode')}; AGENT_KIT_ROUTER overrides)`)
  if (!['off', 'shadow', 'live'].includes(to)) {
    console.error('agent-kit router mode off|shadow|live')
    process.exit(1)
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'mode'), `${to}\n`)
  console.log(`router: ${to}`)
}

const commands = { decide: decideCmd, replay: replayCmd, digest: digestCmd, report: reportCmd, mode: modeCmd }
if (!commands[cmd]) {
  console.error('agent-kit router <decide|replay|digest|mode|report> …')
  process.exit(cmd === 'help' ? 0 : 1)
}
await commands[cmd]()
