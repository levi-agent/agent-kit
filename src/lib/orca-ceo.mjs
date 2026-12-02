/**
 * The CEO session in Orca: one pinned worktree, one terminal titled for it, a daily fresh start.
 * Everything that touches Orca goes through an injected `orca(args)` runner, so tests drive it
 * with a fake terminal; src/orca.mjs (`orca install`, `orca ceo …`) supplies the real one.
 *
 *   "orca": { "ceo": {
 *     "worktree": "../acme-ceo",              // the CEO's checkout, relative to the repo's main checkout
 *     "displayName": "Lucy",                  // its name in Orca's sidebar (default "CEO")
 *     "pinned": true,                         // it must sit pinned at the top; Orca's CLI cannot set that
 *     "externalWorktreeVisibility": "show",   // `orca repo set`: Orca lists worktrees it did not create
 *     "terminalTitle": "CEO",                 // the pane title that finds the CEO terminal
 *     "command": "claude --agent ceo",        // default: claude --agent ceo --remote-control <ceo.agent>
 *     "inbox": "/path/ceo-inbox.jsonl",       // default: <orca.board>/ceo-inbox.jsonl; skipped days land here
 *     "reset": { "at": "04:30", "until": "06:30", "every": 15,
 *                "kickoff": "New day: read ops/CEO.md, run pnpm ceo, then act on ceo-inbox.jsonl" }
 *   } }
 */
import { existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** The `orca.ceo` block with every default filled in, or null when the repo names no CEO worktree. */
export function ceoOf(raw, { agent, main, board = null } = {}) {
  if (!raw) return null
  if (!raw.worktree) throw new Error('orca.ceo.worktree: the CEO checkout is required')
  const reset = {
    at: '04:30',
    until: '06:30',
    every: 15,
    kickoff: 'New day: read ops/CEO.md, run pnpm ceo, then act on ceo-inbox.jsonl',
    ...raw.reset,
  }
  for (const k of ['at', 'until']) if (!HHMM.test(reset[k])) throw new Error(`orca.ceo.reset.${k}: HH:MM, got "${reset[k]}"`)
  if (reset.until <= reset.at) throw new Error('orca.ceo.reset: until must be later than at (same day)')
  const visibility = raw.externalWorktreeVisibility ?? 'show'
  if (!['show', 'hide', 'inherit'].includes(visibility)) throw new Error('orca.ceo.externalWorktreeVisibility: show, hide or inherit')
  return {
    worktree: resolve(main ?? '.', raw.worktree),
    repo: raw.repo ?? `path:${main}`,
    launchd: raw.launchd ?? null,
    displayName: raw.displayName ?? 'CEO',
    pinned: raw.pinned !== false,
    visibility,
    title: raw.terminalTitle ?? 'CEO',
    command: raw.command ?? `claude --agent ceo --remote-control ${agent ?? 'ceo'}`,
    inbox: raw.inbox ?? (board ? join(board, 'ceo-inbox.jsonl') : null),
    reset,
  }
}

const sel = (cfg) => `path:${cfg.worktree}`

/** Handle to tab title, from the `visualLayouts` of `terminal list --include-visual-layouts`. */
export function tabTitles(layouts = []) {
  const out = {}
  const handles = (node, into) => {
    if (!node || typeof node !== 'object') return
    if (node.handle) into.push(node.handle)
    for (const v of Object.values(node)) if (v && typeof v === 'object') handles(v, into)
  }
  const tabs = (node) => {
    if (!node || typeof node !== 'object') return
    if (node.tabId && 'panes' in node) {
      const hs = []
      handles(node.panes, hs)
      for (const h of hs) out[h] = node.title
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') tabs(v)
  }
  tabs(layouts)
  return out
}

/** The terminals Orca has in the CEO worktree, each with its `tabTitle`. */
export function terminals(orca, cfg) {
  const r = orca(['terminal', 'list', '--worktree', sel(cfg), '--include-visual-layouts'])
  if (r.code !== 0) return []
  const titles = tabTitles(r.json?.visualLayouts)
  return (r.json?.terminals ?? []).map((t) => ({ ...t, tabTitle: titles[t.handle] ?? t.tabTitle }))
}

/**
 * The CEO terminal: the one whose tab (or pane) title is the configured one. `terminal create --title`
 * names the tab; the live `title` is the process's own ("Claude Code") and says nothing.
 */
export function findCeo(list, cfg) {
  return list.find((t) => t.tabTitle === cfg.title || t.paneTitle === cfg.title)
}

/** Claude Code keeps a session per folder under ~/.claude/projects; true when the CEO's folder has one. */
export function hasSession(worktree, home) {
  const dir = join(home, '.claude/projects', worktree.replace(/[^A-Za-z0-9]/g, '-'))
  try {
    return existsSync(dir) && readdirSync(dir).some((f) => f.endsWith('.jsonl'))
  } catch {
    return false
  }
}

/**
 * The command the CEO terminal starts. `resume` true resumes the last session of the folder; a string
 * resumes that session id (a cutover from another host passes the one it was running).
 */
export function startCommand(cfg, resume) {
  if (!resume || /--(continue|resume)\b/.test(cfg.command)) return cfg.command
  return typeof resume === 'string' ? `${cfg.command} --resume ${resume}` : `${cfg.command} --continue`
}

/**
 * Create or find the CEO terminal, and focus it. Idempotent: a second run finds it and only focuses.
 * @returns {{ action: 'found' | 'created', handle: string }}
 */
export function up(orca, cfg, { resume = false, focus = true } = {}) {
  const found = findCeo(terminals(orca, cfg), cfg)
  if (found) {
    if (focus) orca(['terminal', 'switch', '--terminal', found.handle])
    return { action: 'found', handle: found.handle }
  }
  const r = orca([
    'terminal', 'create', '--worktree', sel(cfg), '--title', cfg.title,
    '--command', startCommand(cfg, resume), '--keep-open', ...(focus ? ['--focus'] : []),
  ])
  const handle = r.json?.terminal?.handle
  if (r.code !== 0 || !handle) throw new Error(`orca could not create the CEO terminal: ${r.out?.trim().split('\n').slice(-2).join(' ')}`)
  return { action: 'created', handle }
}

/** True when the terminal's TUI is idle: Orca's `wait` answers ok and satisfied inside the timeout. */
export function idle(orca, handle, timeoutMs = 3000) {
  const r = orca(['terminal', 'wait', '--terminal', handle, '--for', 'tui-idle', '--timeout-ms', String(timeoutMs)])
  return r.code === 0 && r.json?.wait?.satisfied === true
}

/**
 * One line to the CEO, only while it is idle (never typed over a working CEO).
 * @returns {'sent' | 'busy' | 'absent'}
 */
export function send(orca, cfg, text, { timeoutMs = 3000 } = {}) {
  const t = findCeo(terminals(orca, cfg), cfg)
  if (!t) return 'absent'
  if (!idle(orca, t.handle, timeoutMs)) return 'busy'
  const r = orca(['terminal', 'send', '--terminal', t.handle, '--text', text, '--enter'])
  return r.code === 0 && r.json?.send?.accepted !== false ? 'sent' : 'busy'
}

/**
 * Close the CEO terminal's tab, only while it is idle unless `force` (closing ends the Claude session in it;
 * `up --resume <id>` or `up` with the folder's last session brings it back).
 * @returns {'closed' | 'busy' | 'absent'}
 */
export function close(orca, cfg, { force = false } = {}) {
  const t = findCeo(terminals(orca, cfg), cfg)
  if (!t) return 'absent'
  if (!force && !idle(orca, t.handle)) return 'busy'
  const r = orca(['terminal', 'close', '--terminal', t.handle, '--tab'])
  return r.code === 0 ? 'closed' : 'busy'
}

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))
const pad = (n) => String(n).padStart(2, '0')
/** Local calendar day and clock, the way the reset window is written. */
export const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const clockOf = (d) => d.getHours() * 60 + d.getMinutes()

/**
 * What the reset job does at `now`, given `state` ({ date, stage: 'cleared' | 'done' | 'skipped' }):
 * `wait` before the window, `run` inside it, `skip` once after it when the day never got its reset,
 * `idle` when there is nothing to do.
 */
export function resetPlan(now, state, cfg) {
  const today = dayOf(now)
  const mine = state?.date === today ? state.stage : undefined
  if (mine === 'done' || mine === 'skipped') return 'idle'
  const c = clockOf(now)
  if (c < minutes(cfg.reset.at)) return 'wait'
  if (c < minutes(cfg.reset.until)) return 'run'
  return 'skip'
}

/**
 * One reset attempt: `/clear`, then the kickoff line, only while the CEO is idle. A busy CEO is a
 * "busy" result; the job tries again at the next tick. After a `/clear` that did not get its
 * kickoff the state says so, and the retry sends only the kickoff.
 * @returns {{ result: 'done' | 'busy' | 'absent' | 'failed', stage?: string, why?: string }}
 */
export function reset(orca, cfg, state, now, { settleMs = 20000 } = {}) {
  const t = findCeo(terminals(orca, cfg), cfg)
  if (!t) return { result: 'absent', why: `no terminal titled ${cfg.title} in ${cfg.worktree}` }
  const today = dayOf(now)
  const cleared = state?.date === today && state.stage === 'cleared'
  if (!idle(orca, t.handle, 3000)) return { result: 'busy', why: 'the CEO is working' }
  if (!cleared) {
    const r = orca(['terminal', 'send', '--terminal', t.handle, '--text', '/clear', '--enter'])
    if (r.code !== 0) return { result: 'failed', why: `/clear not sent: ${r.out?.trim().split('\n').slice(-1)}` }
  }
  // /clear returns to the prompt a moment later; the kickoff goes in only once it is idle again.
  if (!idle(orca, t.handle, settleMs)) return { result: 'failed', stage: 'cleared', why: 'idle again after /clear: timed out' }
  const k = orca(['terminal', 'send', '--terminal', t.handle, '--text', cfg.reset.kickoff, '--enter'])
  if (k.code !== 0) return { result: 'failed', stage: 'cleared', why: `kickoff not sent: ${k.out?.trim().split('\n').slice(-1)}` }
  return { result: 'done', stage: 'done' }
}

/** The pin, read from `orca worktree show` (read-only). null when Orca cannot say. */
export function pinned(orca, cfg) {
  const r = orca(['worktree', 'show', '--worktree', sel(cfg)])
  const w = r.json?.worktree
  return r.code === 0 && w ? w.isPinned === true : null
}

/**
 * What `orca install` does for the CEO worktree: Orca's CLI where it can (visibility of the repo's
 * non-Orca worktrees, the display name), a read-only check for the pin it cannot set.
 * @returns {string[]} lines to print
 */
export function apply(orca, cfg, repo) {
  const out = []
  const v = orca(['repo', 'set', '--repo', repo, '--external-worktree-visibility', cfg.visibility])
  out.push(v.code === 0 ? `repo ${repo}: external worktrees ${cfg.visibility}` : `repo set failed: ${v.out?.trim().split('\n').slice(-1)}`)
  // A name the owner typed in Orca (a fixed name) is theirs: only an automatic name gets the configured one.
  const cur = orca(['worktree', 'show', '--worktree', sel(cfg)]).json?.worktree
  const n = cur?.displayNameMode === 'fixed'
    ? { code: 0, kept: cur.displayName }
    : orca(['worktree', 'set', '--worktree', sel(cfg), '--display-name', cfg.displayName])
  if (n.kept) out.push(`CEO worktree keeps its name ${n.kept}`)
  else out.push(n.code === 0 ? `CEO worktree named ${cfg.displayName}` : `worktree set failed (is ${cfg.worktree} listed in Orca?): ${n.out?.trim().split('\n').slice(-1)}`)
  if (cfg.pinned) {
    const p = pinned(orca, cfg)
    if (p === true) out.push('CEO worktree is pinned')
    else out.push(`${p === null ? 'Could not read the pin' : 'The CEO worktree is not pinned'}: in Orca, right-click "${cfg.displayName}" in the sidebar and choose Pin (Orca's CLI has no pin command; the pin is never written from here).`)
  }
  return out
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')

/**
 * The two launchd jobs of the CEO session, as plist text: `<label>.up` at login (and every 10 minutes,
 * which is a no-op while the terminal lives; it is what brings the CEO back after Orca restarts) and
 * `<label>.reset` every `reset.every` minutes (the job keeps to the window itself, so a Mac that slept
 * through 04:30 still resets at its first tick before `until`).
 */
export function jobs({ label, node, kitBin, home, resetEvery = 15 }) {
  const plist = (suffix, args, interval) => ({
    name: `${label}.${suffix}`,
    text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${esc(label)}.${suffix}</string>
  <key>ProgramArguments</key>
  <array>
${[node, kitBin, 'orca', 'ceo', ...args].map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOME</key><string>${esc(home)}</string>
  </dict>
  <key>StartInterval</key><integer>${interval}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${esc(home)}/Library/Logs/${esc(label)}.log</string>
  <key>StandardErrorPath</key><string>${esc(home)}/Library/Logs/${esc(label)}.log</string>
</dict>
</plist>
`,
  })
  return { up: plist('up', ['up', '--quiet', '--no-focus'], 600), reset: plist('reset', ['reset'], resetEvery * 60) }
}
