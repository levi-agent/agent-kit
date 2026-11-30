/**
 * Checks for the two texts the owner reads (rules/decision-memo.md): the spec brief (step A, before the build)
 * and the result pitch (step B, before it ships). Both are decision memos: a summary he reads in under two
 * minutes (the ask, what it earns, the decisions with a recommendation and a door each, cost and risk, what
 * happens if he says nothing), a hard stop (`---`), then the decisions the agent took for him, one line each,
 * and the links. Each check names what is missing in words the agent can act on. The agent runs them before it
 * stops (`agent-kit review check <file> --kind spec|result`); the review list shows the same findings on the
 * row's detail, so a gap is visible before the owner opens the brief.
 *
 * Pure: a text in, findings out (test/review-list.test.mjs).
 */
import { allLinks } from './review.mjs'

/** The summary's sections, in order, above the hard stop. The same for both kinds. */
export const SUMMARY = ['Ask', 'What it earns', 'Decide', 'Cost and risk', 'If you say nothing']

/** The sections each text needs: the summary, then (below the hard stop) the rest. */
export const SECTIONS = {
  spec: [...SUMMARY, 'Decided for you', 'See it'],
  result: [...SUMMARY, 'Decided for you', 'See it', 'Distribution'],
  // A PR that waits for his approval on GitHub (a CODEOWNERS path, a new dependency, a repo that needs him): the
  // summary on top of its body, then the hard stop; below it the PR's own Benefit and Review focus.
  pr: [...SUMMARY],
}

/** The summary's word limit: about two minutes on a phone, read between other work. */
export const SUMMARY_WORDS = 300

/** The ask's: one line. */
export const ASK_WORDS = 35

/** A line of "Decided for you": one line, so he can veto, not read. */
export const DECIDED_WORDS = 30

/**
 * "No screen changes." (or "No UI change", "Nothing visible changes") lifts the media check of a pitch and the design
 * check of a brief, but only as a line of its own under See it: a sentence elsewhere, or one that goes on
 * ("No UI changes to the admin screens, only …"), never counts.
 */
export const NO_SCREENS = /^[ \t]*[-*]?[ \t]*(?:no (?:screens?|ui|visible|user-visible) changes?|nothing (?:a user sees|visible) changes)[ \t]*[.!]?[ \t]*$/im

/** "Nothing to decide" on a line that starts the Decide section: the ask is the only decision. */
export const NOTHING_TO_DECIDE = /^[ \t]*nothing (?:else )?to decide\b/im

/**
 * What the app is, from a `Platform: <kind>` line in the pitch (rules/result-review.md §2, "Native apps"), and
 * the screenshots each kind needs. Default web.
 *   web      a Playwright recording of the branch; screenshots at desktop and phone width
 *   ios      an Expo, React Native or Swift app: the simulator (xcrun simctl io <udid> recordVideo); phone screenshots
 *   desktop  a Tauri or Electron app: its frontend in the browser (IPC mocked); desktop screenshots, and a still
 *            of the real window ("window") or the line "No window still: <why>"
 *   menubar  a menu bar app: the video skill's product-ui recorder of its real components; the same stills as desktop
 */
export const PLATFORMS = {
  web: ['desktop', 'phone'],
  ios: ['phone'],
  desktop: ['desktop', 'window'],
  menubar: ['desktop', 'window'],
}
const SHOT = {
  desktop: [/desktop|1440|wide/i, 'no desktop screenshot (label it "desktop")'],
  phone: [/phone|mobile|390|iphone/i, 'no phone screenshot (label it "phone")'],
  window: [/window/i, 'no still of the real window (label it "window"), or the line "No window still: <why>" under See it'],
}
const ALIASES = { expo: 'ios', 'react-native': 'ios', iphone: 'ios', tauri: 'desktop', electron: 'desktop', mac: 'desktop', macos: 'desktop', 'menu-bar': 'menubar', tray: 'menubar' }

/** The platform a pitch names (`Platform: tauri` → desktop), or web. An unknown name is returned as it is. */
export function platformOf(text = '') {
  const m = /^\s*[-*]?\s*\**platform\**\s*:\s*\**\s*([a-z][a-z-]*)/im.exec(String(text))
  if (!m) return 'web'
  const k = m[1].toLowerCase()
  return ALIASES[k] ?? k
}

/** "No window still: <why>" on a line of its own: the session could not capture the real window. */
export const NO_WINDOW = /^[ \t]*[-*]?[ \t]*no window still[ \t]*:[ \t]*\S.*$/im

/** Whether a `## ` heading names `want`: its text is the name, or the name followed by a non-letter ("Decided for you (veto any)"). */
const names = (line, want) => {
  const h = line.replace(/^##\s+/, '').trim().toLowerCase()
  return h.startsWith(want) && !/[a-z]/.test(h.charAt(want.length))
}

/** The body of a `## name` section, up to the next heading of the same or a higher level, or the hard stop. */
export function section(text, name) {
  const lines = String(text).split('\n')
  const want = name.toLowerCase()
  const start = lines.findIndex((l) => /^##\s+/.test(l) && names(l, want))
  if (start === -1) return null
  const out = []
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,2}\s+/.test(l) || HARD_STOP.test(l)) break
    out.push(l)
  }
  return out.join('\n').trim()
}

/** The hard stop under the summary: a line of three or more dashes (a thematic break). */
export const HARD_STOP = /^[ \t]*-{3,}[ \t]*$/

/** The index of the hard stop's line outside code fences, or -1. */
function stopLine(lines) {
  let fence = false
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) fence = !fence
    else if (!fence && HARD_STOP.test(lines[i])) return i
  }
  return -1
}

/**
 * The summary: the text from the title to the hard stop (the whole text when there is none), and its words.
 * The `Product:`, `Platform:` and `Change:` lines, links, HTML comments and Markdown marks do not count.
 */
export function summaryOf(text = '') {
  const lines = String(text).split('\n')
  const at = stopLine(lines)
  const head = (at === -1 ? lines : lines.slice(0, at)).join('\n').trim()
  return { text: head, words: wordCount(head), stopped: at !== -1 }
}

/** The words a reader reads: no URLs, no comments, no metadata lines, no Markdown marks. */
export function wordCount(text = '') {
  const plain = String(text)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s*[-*]?\s*\**(?:product|platform|change)\**\s*:.*$/gim, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#*_`>|[\]()]/g, ' ')
  return plain.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

/**
 * A technical detail: what belongs behind the link, not in the summary. Code spans and fences, file paths,
 * commands, function calls, identifiers in snake_case or camelCase (useSessionEnd; product names such as iPhone,
 * iOS, iPad or macOS are words, not identifiers). Returns the first one found, or null.
 */
export function technical(text = '') {
  const t = String(text)
  const found = [
    /```/,
    /`[^`\n]+`/,
    /\b[\w.-]+\/[\w./-]*\.[a-z]{1,5}\b/,
    /\b[\w-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|ya?ml|toml|sql|sh|py|swift|rs|go)\b/i,
    /(?:^|[\s(])(?:pnpm|npm|npx|yarn|git|gh|node|curl|brew|wrangler)\s+[a-z-]+/m,
    /\b[a-z]\w*\(\)/i,
    /\b[a-z]+_[a-z_]+\b/,
    /\b[a-z]{2,}[A-Z][a-z]\w*\b/,
  ]
    .map((re) => re.exec(t)?.[0])
    .filter(Boolean)
  return found.length ? found[0].trim() : null
}

/** The numbered decisions of a Decide section: each item with its continuation lines, as one string. */
export function decisions(body = '') {
  const out = []
  for (const line of String(body).split('\n')) {
    if (/^\s*\d+[.)]\s+/.test(line)) out.push(line.replace(/^\s*\d+[.)]\s+/, ''))
    else if (out.length && line.trim()) out[out.length - 1] += ` ${line.trim()}`
  }
  return out
}

/** The Product, Platform and Change lines: metadata, not prose. */
const META = /^\s*[-*]?\s*\**(?:product|platform|change)\**\s*:/i

const DOOR = /\b(?:one|two)-way door\b/i
const ONE_WAY = /\bone-way door\b/i
const RECOMMEND = /\brecommend(?:ed|ation)?\b/i
const ALTERNATIVE = /\b(?:or|instead|otherwise|alternatives?|options?|against|versus|vs)\b/i
/** What is a one-way door by kind (rules/decision-memo.md, "Doors"): a line under Decided for you that names one gets a note. */
export const ONE_WAY_KINDS = /\b(?:prices?|pricing|paywall|payments?|subscriptions?|migrations?|drop (?:a |the )?(?:table|column)|delete[sd]? (?:data|rows|users?)|secrets?|tokens?|oauth|scopes?|permissions?|public api|webhook|domain|new service|runtime dependency|licen[cs]e|terms|privacy|business account|account type|(?:create|new) (?:an? )?(?:\w+ )?account|public profile|profile (?:name|picture|photo)|bio|display name|paid (?:plan|service|subscription|api|tier)|a month)\b/i
const NUMBER = /\d/
const UNDO = /\b(?:revert|undo|roll ?back|flag|switch off|turn off|restore)\b/i
const SHIP = /\b(?:ship|hold|wait|cut|drop|don't|do not)\b/i

/**
 * Findings for a brief (kind spec) or a pitch (kind result): [{ level: 'error'|'warn', what }].
 * error: the owner cannot decide from it (a missing section, no recommendation, a summary too long, a missing link).
 * warn: it reads worse than it should (an em dash, a decision with no option left out).
 */
export function check(kind, text = '', { unarchived = false } = {}) {
  const t = String(text)
  const out = []
  const err = (what) => out.push({ level: 'error', what })
  const warn = (what) => out.push({ level: 'warn', what })
  if (!SECTIONS[kind]) return [{ level: 'error', what: `unknown kind "${kind}" (spec, result or pr)` }]
  if (!t.trim()) return [{ level: 'error', what: 'the text is empty' }]
  // A PR body has its title on GitHub; a closing note that becomes one may still have its own.
  if (kind !== 'pr' && !/^#\s+\S/m.test(t)) err('no title line (`# Spec: …` or `# Result: …`)')
  for (const name of SECTIONS[kind]) {
    const body = section(t, name)
    if (body === null) err(`no "## ${name}" section`)
    else if (!body.replace(/<!--[\s\S]*?-->/g, '').trim()) err(`"## ${name}" is empty`)
  }

  // The summary: the decisions on top, a hard stop under it, short enough for a phone.
  const summary = summaryOf(t)
  if (!summary.stopped) err('no hard stop: a line `---` under "## If you say nothing", before "## Decided for you"')
  else {
    const below = t.split('\n').slice(stopLine(t.split('\n')) + 1).join('\n')
    for (const name of SUMMARY) if (section(below, name) !== null && section(summary.text, name) === null) err(`"## ${name}" is below the hard stop: it belongs in the summary`)
    if (section(summary.text, 'Decided for you') !== null) err('"## Decided for you" is above the hard stop: it goes under the `---`')
  }
  if (summary.words > SUMMARY_WORDS) err(`the summary above the hard stop is ${summary.words} words; at most ${SUMMARY_WORDS} (cut, or move detail behind a link)`)
  const order = SUMMARY.map((n) => summary.text.split('\n').findIndex((l) => /^##\s+/.test(l) && names(l, n.toLowerCase()))).filter((i) => i !== -1)
  if (order.some((v, i) => i && v < order[i - 1])) err(`the summary's sections are out of order: ${SUMMARY.join(', ')}`)

  const ask = section(t, 'Ask') ?? ''
  if (ask && wordCount(ask) > ASK_WORDS) err(`the ask is ${wordCount(ask)} words; one line, at most ${ASK_WORDS}`)
  // Technical detail: never above the decisions (the title and every line before "## Decide", whatever its
  // section); in the rest of the summary, a note.
  const sumLines = summary.text.split('\n')
  const decideAt = sumLines.findIndex((l) => /^##\s+/.test(l) && names(l, 'decide'))
  const above = (decideAt === -1 ? sumLines : sumLines.slice(0, decideAt)).filter((l) => !META.test(l)).join('\n')
  const tech = technical(above)
  if (tech) err(`a technical detail above the decisions (${tech}): say it in the owner's words, or put it behind the link`)
  else {
    const rest = ['Decide', 'Cost and risk', 'If you say nothing'].map((n) => section(summary.text, n) ?? '').join('\n')
    const later = technical(rest)
    if (later) warn(`a technical detail in the summary (${later}): the owner reads it on a phone; put it behind the link if he does not need it to decide`)
  }

  const decide = section(t, 'Decide') ?? ''
  if (decide && !NOTHING_TO_DECIDE.test(decide)) {
    const items = decisions(decide)
    if (!items.length) err('Decide has no numbered decision (or the line "Nothing to decide." when the ask is the only one)')
    items.forEach((d, i) => {
      if (!RECOMMEND.test(d)) err(`decision ${i + 1} has no recommendation ("Recommended: …")`)
      if (!DOOR.test(d)) err(`decision ${i + 1} does not say one-way or two-way door`)
      if (/\btwo-way door\b/i.test(d) && !ONE_WAY.test(d) && ONE_WAY_KINDS.test(d)) warn(`decision ${i + 1} is called a two-way door but names ${ONE_WAY_KINDS.exec(d)[0]}: a one-way door until a guardrail covers it (rules/decision-memo.md §2)`)
      if (!ALTERNATIVE.test(d.replace(/^\*\*[^*]+\*\*/, '').replace(RECOMMEND, ''))) warn(`decision ${i + 1} names no option left out`)
    })
  }
  const cost = section(t, 'Cost and risk') ?? ''
  if (cost && !NUMBER.test(cost)) err('Cost and risk names no number (agent days, money a month, your minutes)')
  if (cost && !/\brisk\b/i.test(cost)) warn('Cost and risk names no risk')

  const decided = section(t, 'Decided for you') ?? ''
  for (const line of decided.split('\n').filter((l) => /^\s*[-*]\s+/.test(l))) {
    if (ONE_WAY.test(line)) err(`a one-way door under Decided for you is the owner's to decide: move it to Decide (${line.trim().slice(0, 60)})`)
    else if (ONE_WAY_KINDS.test(line)) warn(`a line under Decided for you names ${ONE_WAY_KINDS.exec(line)[0]}: if it cannot be undone inside the guardrails it is a one-way door, and his (${line.trim().slice(0, 60)})`)
    else if (wordCount(line) > DECIDED_WORDS) warn(`a line under Decided for you is ${wordCount(line)} words; one line each, at most ${DECIDED_WORDS}`)
  }

  const links = allLinks(t)
  const see = section(t, 'See it') ?? ''
  if (kind === 'spec') {
    if (!/openspec\/changes\/[a-z0-9][a-z0-9._-]*/i.test(t)) err('no `Change: openspec/changes/<name>` line')
    if (see && !links.some((l) => l.type === 'artifact') && !NO_SCREENS.test(see)) err('no design artifact link (or "No screen changes." on a line of its own under See it)')
  }
  if (kind === 'pr') {
    // The gate reviewer's three sentences, in the memo: what changes (Ask, What it earns), what could go wrong and
    // how to undo it (Cost and risk).
    if (ask && !/\b(?:approve|hold|wait|merge|don't|do not)\b/i.test(ask)) err('the ask does not say approve, hold or merge')
    if (cost && !UNDO.test(cost)) err('Cost and risk does not say how to undo it')
  }
  if (kind === 'result') {
    if (ask && !SHIP.test(ask)) err('the ask does not say ship, hold or cut')
    // No pull request link is needed: the board opens the PR after the agent ends, and the review list adds it.
    const noScreens = NO_SCREENS.test(see)
    const platform = platformOf(t)
    if (!PLATFORMS[platform]) err(`unknown Platform "${platform}" (web, ios, desktop or menubar)`)
    if (!noScreens) {
      if (!links.some((l) => l.type === 'video')) err('no video link (an .mp4 of the changed flow); with no screen change, put "No screen changes." on a line of its own under See it')
      const shots = links.filter((l) => l.type === 'image')
      for (const need of PLATFORMS[platform] ?? PLATFORMS.web) {
        const [re, what] = SHOT[need]
        if (need === 'window' && NO_WINDOW.test(see)) continue
        if (!shots.some((l) => re.test(`${l.label} ${l.url}`))) err(what)
      }
    }
    if (unarchived) err('its OpenSpec change is not archived yet: run agent-kit spec archive <name> and commit it before you end the turn')
    if (cost && !UNDO.test(cost)) err('Cost and risk does not say how to undo it')
    const dist = section(t, 'Distribution') ?? ''
    if (dist && !/not live|no post|draft|post|clip|changelog|launch/i.test(dist)) warn('Distribution names no reuse and does not say the product is not live')
  }
  // Common to both: whole links, no placeholders, no em dashes.
  if (/https:\/\/claude\.ai\/(?:code\/)?artifact\/(?:<id>|…|\.\.\.)/.test(t) || /…\/(?:artifact|pull)\b|\/pull\/<n>/.test(t)) err('a shortened or placeholder link: every link is the whole URL')
  const ph = t.match(/\[PLACEHOLDER[^\]]*\]|<(?:id|n|name|product|one line|what [^>]*|the [^>]*)>/i)
  if (ph) err(`a placeholder is left: ${ph[0]}`)
  if (/—/.test(t)) warn('an em dash: use a colon, a comma or a full stop')
  return out
}

/** True when nothing blocks: no error (warnings allowed). */
export const passes = (findings) => !findings.some((f) => f.level === 'error')
