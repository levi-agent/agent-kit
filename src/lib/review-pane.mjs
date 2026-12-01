/**
 * The review list pane (specs, designs, results and PRs, newest first): the terminal part of `agent-kit review pane` (src/review.mjs). The rules and
 * the screen are in review.mjs; this file reads keys, draws, and watches the board's task folder, so the
 * list stays current while agents work. No dependencies: raw mode and ANSI, like the other kit panes.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { postReview } from './pr-review.mjs'
import { ASK_COLOURS, readAnswers } from './board-theme.mjs'
import { current, keepLeft, loadInks, prUrlOf } from './review-marks.mjs'
import { NEEDS_HOW, byRepo, forRepos, merge, newestFirst, render } from './review.mjs'

const ESC = '\x1b'
const STYLE = {
  head: `${ESC}[1m`,
  sel: `${ESC}[7m`,
  dim: `${ESC}[2m`,
  link: `${ESC}[4;36m`,
  warn: `${ESC}[33m`,
  ok: `${ESC}[32m`,
  '': '',
}

/** Split terminal input into keys: arrows, PgUp/PgDn, Enter, Esc, Backspace, Ctrl-C, characters. */
export function keys(chunk) {
  const out = []
  // The terminal's answers to the colour question (OSC 10/11, its kind) are no keys: matched whole, then dropped.
  for (const m of String(chunk).matchAll(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\x1b\[[?>0-9;]*[~A-Za-z]|\x1bO[A-Z]|\x1b|[\s\S]/gu)) {
    const k = m[0]
    out.push(
      {
        '\x1b[A': 'up', '\x1bOA': 'up', '\x1b[B': 'down', '\x1bOB': 'down',
        '\x1b[5~': 'pgup', '\x1b[6~': 'pgdn', '\r': 'enter', '\n': 'enter',
        '\x7f': 'backspace', '\b': 'backspace', '\x1b': 'esc', '\x03': 'ctrl-c',
      }[k] ?? (k.startsWith('\x1b') ? null : k),
    )
  }
  return out.filter(Boolean)
}

/** The terminal's answer to its kind (DA1): asked last, so every colour answer is in once it is. */
export const DA1 = /\x1b\[\?[\d;]*c/
/** The longest unfinished answer kept for the next read; longer is no answer, and is dropped. */
const HOLD_MAX = 512

/**
 * One read of the terminal, with what the last read left unfinished: { text, pending }. `text` holds only whole
 * answers (and keys), so keys() never sees part of one; `pending` is an answer cut off at the end of the read, kept
 * for the next, as the board keeps its buffer until DA1 is in (answers.rs). An unfinished OSC (`ESC ]…`) is always
 * kept: no key starts so. While the pane waits for its answers (`awaiting`), a bare `ESC` or `ESC [`… at the end is
 * kept too; else it is the Esc key or an arrow, and goes on as typed.
 */
export function takeInput(pending = '', chunk = '', awaiting = false) {
  let text = pending + String(chunk)
  const cut = text.match(/\x1b\][^\x07\x1b]*\x1b?$/) ?? (awaiting ? text.match(/\x1b(?:\[[?>0-9;]*)?$/) : null)
  if (!cut) return { text, pending: '' }
  text = text.slice(0, cut.index)
  return { text, pending: cut[0].length > HOLD_MAX ? '' : cut[0] }
}

/**
 * One key against the pane's state. `act` does the outside work:
 * { review(item), approve(item), back(item, text), prReview(item, kind, text), open(url), copy(url), skip(item), board(), refresh(), quit() }.
 * On a GitHub row, a (after y), c and b post a review in the owner's name (prReview: approve, comment, changes).
 * Returns nothing; changes `s`.
 */
export function onKey(s, key, act, page = 10) {
  const it = s.items[s.sel]
  const say = (status, style = 'ok') => Object.assign(s, { status, statusStyle: style })
  // While the legend is open the detail stays: the scroll keys scroll it, ? or Esc closes; any other key closes too.
  if (s.mode === 'help') {
    if (key === 'J' || key === 'pgdn' || key === ' ') s.scroll += key === 'J' ? 3 : page
    else if (key === 'K' || key === 'pgup') s.scroll = Math.max(0, s.scroll - (key === 'K' ? 3 : page))
    else s.mode = 'list'
    return
  }
  // A confirm or a field acts on the row it was opened on (s.target), never on whatever a refresh put under the
  // cursor since: if that row left the list, nothing is sent.
  if ((s.mode === 'confirm' || s.mode === 'input') && !targetOf(s)) {
    if (s.mode === 'confirm' || key === 'enter' || key === 'esc') return closeGone(s)
  }
  if (s.mode === 'confirm') {
    const it = targetOf(s)
    s.mode = 'list'
    s.target = null
    if ((key === 'y' || key === 'Y') && it?.kind === 'pr') {
      const r = act.prReview(it, 'approve', '')
      return r.ok ? say(r.line) : say(`${it.key}: not approved: ${r.error}`, 'warn')
    }
    // A result whose PR needs his GitHub approval: that approval first, as him; only then the board's approve.
    if ((key === 'y' || key === 'Y') && it?.kind === 'result' && it.pr && !it.lost) {
      const r = act.prReview(it.pr, 'approve', '')
      if (!r.ok) return say(`${it.ref || it.key}: not approved: ${r.error}`, 'warn')
      act.approve(it, { githubAt: it.pr.head })
      return say(`${r.line} ${it.ref || it.key}: approving, the board merges it…`)
    }
    if (key === 'y' || key === 'Y') {
      act.approve(it)
      say(`${it.key}: approving…`)
    } else say(`${it?.key ?? s.targetKey ?? 'It'}: not approved: ${declined(key)}`, 'dim')
    return
  }
  if (s.mode === 'input') {
    const it = targetOf(s)
    if (key === 'esc') Object.assign(s, { mode: 'list', input: '', target: null }) && say('Nothing sent.', 'dim')
    else if (key === 'enter') {
      const text = s.input.trim()
      s.mode = 'list'
      s.input = ''
      s.target = null
      if (!text) return say('Nothing sent.', 'dim')
      if (it?.kind === 'pr' || (it?.pr && s.inputFor === 'comment')) {
        const kind = s.inputFor === 'comment' ? 'comment' : 'changes'
        const r = act.prReview(it.kind === 'pr' ? it : it.pr, kind, text)
        return r.ok ? say(r.line) : say(`${it.key}: not posted: ${r.error}`, 'warn')
      }
      const r = act.back(it, text)
      r.ok ? say(`${it.key}: sent back to its agent.`) : say(`${it.key}: not sent: ${r.error}`, 'warn')
    } else if (key === 'backspace') s.input = s.input.slice(0, -1)
    else if (key.length === 1 && key >= ' ') s.input += key
    return
  }
  if (s.copying) {
    s.copying = false
    const link = it?.links[Number(key) - 1]
    if (link) {
      act.copy(link.url)
      say(`Copied [${key}], the whole link.`)
    } else say('No such link.', 'dim')
    return
  }
  const move = (d) => {
    s.sel = Math.max(0, Math.min(s.items.length - 1, s.sel + d))
    s.scroll = 0
  }
  switch (key) {
    case 'up':
    case 'k':
      return move(-1)
    case 'down':
    case 'j':
      return move(1)
    case 'J':
      s.scroll += 3
      return
    case 'K':
      s.scroll = Math.max(0, s.scroll - 3)
      return
    case 'pgdn':
    case ' ':
      s.scroll += page
      return
    case 'pgup':
      s.scroll = Math.max(0, s.scroll - page)
      return
    case 'q':
    case 'ctrl-c':
      return act.quit()
    case '?':
      s.mode = 'help'
      return
    case 'r':
      act.refresh()
      return say('Refreshed.', 'dim')
    case 'S':
      s.showSkipped = !s.showSkipped
      act.refresh(true)
      return
    case 'R':
      if (!s.repos?.length) return say('This pane shows every repo already (no review.repos).', 'dim')
      s.allRepos = !s.allRepos
      act.refresh(true)
      return say(s.allRepos ? 'All repos.' : `Only ${s.repos.join(', ')}.`, 'dim')
    case 'g':
      return act.board()
  }
  if (!it) return
  // A row he approved here that left the list shows what came of it; nothing on it is his to do any more.
  if (it.left && ['p', 'a', 'b', 'c', 'f', 's'].includes(key)) return say(`${it.key}: approved here, it left the list: nothing waits for you on it.`, 'dim')
  // Enter copies the row's link: the owner often works from a herdr client, away from the screen a browser
  // would open on. The copy reaches his clipboard by OSC 52 (act.copy).
  if (key === 'enter') {
    const url = linkOf(it)
    if (!url) return say(`${it.key}: no link to copy (a bug of the list).${it.kind === 'pr' ? '' : ' p opens the brief in Plannotator.'}`, 'warn')
    act.copy(url)
    return say(`Copied ${url}`)
  }
  if (it.kind === 'pr') {
    // A PR opens in the browser; nothing approves, sends back or repairs from here.
    if (key === 'p') {
      act.open(it.url)
      return say(`${it.key}: opened in the browser. Approve it on GitHub.`)
    }
    // A review in his name: a asks first; c and b take one line (comment, request changes).
    if (key === 'a') {
      Object.assign(s, { mode: 'confirm', target: it.id, targetKey: it.key })
      return
    }
    if (key === 'c' || key === 'b') {
      Object.assign(s, { mode: 'input', input: '', inputFor: key === 'c' ? 'comment' : 'changes', target: it.id, targetKey: it.key })
      return
    }
    if (key === 'f') return say('f repairs a task approved but not building.', 'dim')
  }
  // A result with its PR: c comments on the PR on GitHub; b sends the result back to its agent.
  if (key === 'c' && it.pr) {
    Object.assign(s, { mode: 'input', input: '', inputFor: 'comment', target: it.id, targetKey: it.key })
    return
  }
  if (key === 'c') return say('c comments on a GitHub PR; b sends this back to its agent.', 'dim')
  if (key === 'p') {
    const r = act.review(it)
    return r.ok ? say(`${it.key}: open for review in a new tab.`) : say(r.error, 'warn')
  }
  if (key === 'a') {
    if (it.kind === 'needs') return say(`${it.key}: ${NEEDS_HOW}.`, 'dim')
    if (it.kind === 'stuck') return say(`${it.key} is approved already: f repairs its build.`, 'warn')
    Object.assign(s, { mode: 'confirm', target: it.id, targetKey: it.key })
    return
  }
  if (key === 'f') {
    if (it.kind !== 'stuck') return say('f repairs a task approved but not building.', 'dim')
    act.approve(it)
    return say(`${it.key}: repairing (stop, then delegate)…`)
  }
  if (key === 'b') {
    if (it.kind === 'stuck') return say(`${it.key} is approved already: nothing to send back.`, 'warn')
    Object.assign(s, { mode: 'input', input: '', inputFor: 'back', target: it.id, targetKey: it.key })
    return
  }
  if (/^[1-9]$/.test(key)) {
    const link = it.links[Number(key) - 1]
    if (!link) return say('No such link.', 'dim')
    act.open(link.url)
    return say(`Opened [${key}] in the browser.`)
  }
  if (key === 'o') {
    for (const l of it.links) act.open(l.url)
    return say(it.links.length ? `Opened ${it.links.length} link(s).` : 'No links.', 'dim')
  }
  if (key === 'y') {
    s.copying = true
    return say('Copy which link? 1-9', 'warn')
  }
  if (key === 's') {
    act.skip(it)
    return say(`${it.key}: skipped until its brief changes (S shows skipped).`, 'dim')
  }
}

/** Why a confirm ended without a yes, in the words of the key he pressed: never a bare "Not approved." */
export function declined(key = '') {
  if (key === 'n' || key === 'N') return 'you answered n.'
  const name = { esc: 'Esc', enter: 'Enter', ' ': 'space', backspace: 'Backspace', 'ctrl-c': 'Ctrl-C', up: '↑', down: '↓', pgup: 'PgUp', pgdn: 'PgDn' }[key] ?? key
  return `you pressed ${name}; only y approves (a asks again).`
}

/** The row a confirm or a field was opened on, if it is still in the list (an older state without a target: the selected row). */
export const targetOf = (s) => (s.target ? s.items.find((x) => x.id === s.target) ?? null : s.items[s.sel] ?? null)

/** That row left the list (a refresh): close the confirm or the field, send nothing, say so. */
export function closeGone(s) {
  Object.assign(s, { mode: 'list', input: '', status: `${s.targetKey || 'That row'} left the list (refreshed): nothing was sent.`, statusStyle: 'warn', target: null })
}

/** The link Enter copies: a row's first link (for a spec, its brief on GitHub), a PR's own URL. */
export const linkOf = (it) => it?.links?.[0]?.url || (it?.kind === 'pr' ? it.url : '') || ''

/** OSC 52: the terminal (and a herdr client attached from elsewhere) puts the text on its own clipboard. */
export const osc52 = (text) => `${ESC}]52;c;${Buffer.from(String(text), 'utf8').toString('base64')}\x07`

/**
 * A line for the terminal: its style, a hyperlink (OSC 8) when it is part of a link, the rest cleared. A line with
 * a `mark` ({ at, ink }) paints the one character at `at` in that ink (inks: ink name → escape, review-marks.mjs),
 * outside the line's reverse video, so the selected row's mark keeps its colour.
 */
export function paint(line, inks = {}) {
  const style = STYLE[line.s] ?? ''
  let text = line.url ? `${ESC}]8;;${line.url}${ESC}\\${line.t}${ESC}]8;;${ESC}\\` : line.t
  // Several marks on one line (the legend in the footer): each its own ink.
  if (line.marks?.length && !line.url) {
    let out = ''
    let from = 0
    for (const m of [...line.marks].sort((a, b) => a.at - b.at)) {
      if (m.at >= line.t.length) break
      out += `${line.t.slice(from, m.at)}${ESC}[0m${inks[m.ink] ?? ''}${line.t[m.at]}${ESC}[0m${style}`
      from = m.at + 1
    }
    text = out + line.t.slice(from)
  }
  const m = line.mark
  if (m && !line.url && line.t.length > m.at) {
    const ch = line.t[m.at]
    text = `${line.t.slice(0, m.at)}${ESC}[0m${inks[m.ink] ?? ''}${ch}${ESC}[0m${style}${line.t.slice(m.at + 1)}`
  }
  return `${style}${text}${ESC}[0m${ESC}[K`
}

const readJson = (p, fallback) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'))
  } catch {
    return fallback
  }
}
const writeJson = (p, v) => {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`)
}

/** Run the pane until q. deps come from src/review.mjs. waitingPrs() is async: { items, errors }. */
export async function runPane({ keyOf = () => '', waiting, waitingPrs, prStates = async () => ({}), data, STATE, statusFile, skipsFile, approveDetached, openForReview, sendBack, board, owner = '', repos = [] }) {
  const out = process.stdout
  const s = { owner, repos, allRepos: false, otherRepos: 0, items: [], sel: 0, scroll: 0, mode: 'list', input: '', status: '', showSkipped: false, skipped: 0, prNote: waitingPrs ? 'PRs: loading from GitHub…' : '' }
  let statuses = {}
  // The board's colours for the row marks: herdr's theme, and the terminal's appearance and background as it tells
  // them (asked at the start and every minute, so a switch to light or dark follows; NO_COLOR: none).
  let seen = {}
  let inks = loadInks()
  const heard = (chunk) => {
    const told = readAnswers(chunk)
    if (!told.bg && !told.fg) return false
    seen = { ...seen, ...told }
    inks = loadInks({ seen })
    return true
  }
  // PRs GitHub says are merged: a row approved here that left the list turns ✓ (prStates).
  const merged = new Set()
  let mergedAt = 0
  const checkMerged = async () => {
    const urls = s.items.filter((it) => it.left && !it.done).map(prUrlOf).filter((u) => u && !merged.has(u))
    if (!urls.length) return
    mergedAt = Date.now()
    try {
      const states = await prStates(urls)
      let any = false
      for (const [url, state] of Object.entries(states)) if (state === 'MERGED' && !merged.has(url)) {
        merged.add(url)
        any = true
      }
      if (any) {
        refresh()
        draw()
      }
    } catch {}
  }
  const opener = process.platform === 'darwin' ? ['open'] : ['xdg-open']
  const copier = process.platform === 'darwin' ? ['pbcopy'] : ['xclip', '-selection', 'clipboard']

  // The PR section comes from GitHub, which takes seconds: it loads on its own, and the designs never wait for it.
  let prs = []
  let answered = []
  let prsAt = 0
  let prsBusy = false
  const prNote = (errors = []) =>
    prsBusy && !prsAt ? 'PRs: loading from GitHub…' : errors.length ? `PRs incomplete: ${errors.join('; ')}` : ''
  const loadPrs = async () => {
    if (prsBusy) return
    prsBusy = true
    s.prNote = prNote()
    try {
      const r = await waitingPrs()
      prs = r.items
      answered = r.answered ?? []
      prsAt = Date.now()
      prsBusy = false
      s.prNote = prNote(r.errors)
      checkMerged()
    } catch (e) {
      // Keep the last list; an unreachable GitHub is not "no PR waits".
      prsBusy = false
      s.prNote = `PRs not read: ${String(e.message ?? e).split('\n')[0]}`
    }
    refresh()
    draw()
  }
  const refresh = () => {
    const keep = s.items[s.sel]?.id
    let all = []
    let finished = []
    try {
      const tasks = waiting()
      finished = tasks.finished ?? []
      all = merge(tasks, prs, { keyOf, answered })
    } catch (e) {
      // Keep what was shown; an unreachable board is not an empty one.
      Object.assign(s, { status: e.message, statusStyle: 'warn' })
      return
    }
    // This pane's repos (R: all), grouped by repo when more than one shows.
    // A row he approved here and that left the list stays a while, its mark ◇ then ✓ (review-marks.mjs keepLeft).
    all = newestFirst([...all, ...keepLeft(s.items, all, { statusOf: s.statusOf, finished, merged: [...merged], now: Date.now() })])
    const scoped = forRepos(all, s.allRepos ? [] : s.repos)
    s.otherRepos = scoped.hidden
    all = scoped.items
    const skips = readJson(skipsFile, {})
    const shown = byRepo(s.showSkipped ? all : all.filter((it) => skips[it.id] !== it.hash))
    s.skipped = all.length - shown.length
    s.items = shown
    // An open confirm or field whose row is gone closes here, before it is drawn over another row.
    if ((s.mode === 'confirm' || s.mode === 'input') && s.target && !targetOf(s)) closeGone(s)
    const i = shown.findIndex((it) => it.id === (s.target ?? keep))
    s.sel = i >= 0 ? i : Math.min(s.sel, Math.max(0, shown.length - 1))
    readStatuses()
  }
  const readStatuses = () => {
    statuses = Object.fromEntries(s.items.map((it) => [it.id, readJson(statusFile(it.id), null)]))
  }
  // A status older than the brief belongs to an earlier round, and so does a PR's from before its head moved.
  s.statusOf = (id) => {
    const st = statuses[id]
    const it = s.items.find((x) => x.id === id)
    return st && (!it?.at || st.at >= it.at) ? current(it, st) : null
  }

  const draw = () => {
    s.now = Date.now()
    const rows = out.rows || 40
    // One column short of the edge: a clear-to-end at the last column would erase that character.
    const lines = render(s, (out.columns || 60) - 1, rows)
    out.write(`${ESC}[H${lines.map((l) => paint(l, inks)).join('\r\n')}${ESC}[J`)
  }

  const act = {
    review: (it) => openForReview(it),
    approve: (it, { githubAt = '' } = {}) => approveDetached(it.id, '', githubAt),
    back: (it, text) => {
      const r = sendBack(board, it, text)
      if (r.ok) writeJson(statusFile(it.id), { ok: true, short: 'back', line: 'Sent back to its agent.', at: Date.now() })
      readStatuses()
      return r
    },
    // A review in the owner's name: only from here, on his keypress (src/lib/pr-review.mjs says how it is guarded).
    prReview: (it, kind, text) => {
      s.status = 'Posting to GitHub…'
      draw()
      const r = postReview(it, kind, text, {
        owner,
        env: process.env,
        tty: { stdinTTY: Boolean(process.stdin.isTTY), stdoutTTY: Boolean(out.isTTY) },
        run: (a, env) => spawnSync('gh', a, { encoding: 'utf8', env, timeout: 60 * 1000 }),
      })
      // The status names the head it was made at: once the PR moves past it, the row is his to decide again.
      if (r.ok) writeJson(statusFile(it.id), { ok: true, short: { approve: 'apprvd', comment: 'cmnt', changes: 'chngs' }[kind], line: r.line, head: it.head ?? '', at: Date.now() })
      // A refusal stays on the row's detail with its reason, not only in the footer; the mark stays ?.
      else writeJson(statusFile(it.id), { ok: false, short: '', line: `${{ approve: 'Not approved', comment: 'Not posted', changes: 'Not posted' }[kind] ?? 'Not posted'}: ${r.error}`, head: it.head ?? '', at: Date.now() })
      readStatuses()
      // The row changes on GitHub: read the PRs again (an approved one leaves the list).
      if (r.ok) loadPrs()
      return r
    },
    open: (url) => spawnSync(opener[0], [...opener.slice(1), url], { stdio: 'ignore' }),
    // OSC 52 for the clipboard of whoever looks at the pane (a herdr client on another machine); the local
    // clipboard (pbcopy, xclip) as the fallback, for a terminal that drops OSC 52.
    copy: (url) => {
      out.write(osc52(url))
      spawnSync(copier[0], copier.slice(1), { input: url })
    },
    skip: (it) => {
      const skips = readJson(skipsFile, {})
      skips[it.id] = it.hash
      writeJson(skipsFile, skips)
      refresh()
    },
    board: () => spawnSync('herdr', ['plugin', 'action', 'invoke', 'open', '--plugin', 'herdr-projects'], { stdio: 'ignore' }),
    // `local`: only the board's list again; GitHub is asked for the PRs unless it is.
    refresh: (local) => {
      refresh()
      if (!local) loadPrs()
    },
    quit: () => {
      cleanup()
      process.exit(0)
    },
  }

  const paneFile = join(STATE, 'pane.json')
  const cleanup = () => {
    out.write(`${ESC}[?25h${ESC}[?1049l`)
    if (readJson(paneFile, {}).pane === process.env.HERDR_PANE_ID) rmSync(paneFile, { force: true })
  }
  if (process.env.HERDR_PANE_ID) writeJson(paneFile, { pane: process.env.HERDR_PANE_ID })
  out.write(`${ESC}[?1049h${ESC}[?25l`)
  process.on('SIGTERM', act.quit)
  process.on('SIGHUP', act.quit)
  process.on('exit', () => out.write(`${ESC}[?25h`))
  out.on('resize', draw)

  refresh()
  draw()
  loadPrs()
  if (process.stdin.isTTY) process.stdin.setRawMode(true)
  process.stdin.setEncoding('utf8')
  // The answers can come cut over two reads: what one read leaves unfinished waits for the next (takeInput), and
  // never reaches onKey. The wait for them ends with DA1, or after 3 s: then a held bare Esc is the Esc key, and the
  // rest of an answer that never ended is dropped.
  let pendingIn = ''
  let awaiting = false
  let waitTimer = null
  const handle = (text) => {
    heard(text)
    for (const k of keys(text)) onKey(s, k, act, Math.max(3, (out.rows || 40) - 16))
  }
  const ask = () => {
    if (!out.isTTY || !process.stdin.isTTY) return
    awaiting = true
    out.write(ASK_COLOURS)
    clearTimeout(waitTimer)
    waitTimer = setTimeout(() => {
      awaiting = false
      const held = pendingIn
      pendingIn = ''
      if (held === '\x1b') {
        handle(held)
        draw()
      }
    }, 3000)
  }
  ask()
  setInterval(ask, 60 * 1000)
  process.stdin.on('data', (chunk) => {
    const r = takeInput(pendingIn, chunk, awaiting)
    pendingIn = r.pending
    if (DA1.test(r.text)) {
      awaiting = false
      clearTimeout(waitTimer)
    }
    handle(r.text)
    draw()
  })
  process.stdin.resume()

  // Live: the board writes a task's file on every change (by rename), so watch the folder, not the files.
  let timer = null
  const soon = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      refresh()
      draw()
      // A task changed: its PR may have too. GitHub is asked at most every 20 s.
      if (Date.now() - prsAt > 20 * 1000) loadPrs()
    }, 400)
  }
  try {
    watch(join(data, 'tasks'), { recursive: true }, (_, file) => {
      if (!file || /task\.json$|plan\.md$|closing-note\.md$|report/.test(file)) soon()
    })
  } catch {}
  setInterval(() => {
    refresh()
    draw()
    // A row approved here waits for its merge: GitHub is asked at most every minute while one does.
    if (Date.now() - mergedAt > 60 * 1000) checkMerged()
  }, 30 * 1000)
  // GitHub changes without the board knowing (a review, a push): ask again every few minutes.
  setInterval(loadPrs, 3 * 60 * 1000)
  // Ages tick and an approve's progress shows (its status file) without a board call.
  setInterval(() => {
    readStatuses()
    draw()
  }, 2000)
  await new Promise(() => {})
}
