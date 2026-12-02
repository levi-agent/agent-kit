/**
 * The owner's review list (rules/spec-review.md, rules/result-review.md, rules/design-review.md): which
 * tasks on the herdr-projects work board wait for the owner's decision, what the pane shows for each, and
 * what approve and send back do.
 *
 * Pure: the board, the files, the clock and sleep come in as arguments, so every rule here is tested
 * without a board (test/review.test.mjs, test/review-list.test.mjs). The board is used only through its
 * CLI (list --json, details, approve, tell, stop, delegate), never patched; its task files are only read.
 *
 * The kinds of task that wait here:
 *   spec    "Spec ready": the planning agent wrote the OpenSpec change (and the designs, when screens
 *           change) and stopped. Approve is a `tell`: build it now, in the same conversation.
 *   design  "Design ready": the agent made the artifacts with its usual access and stopped with a report
 *           whose message starts with "Design ready". Approve and send back are a `tell`.
 *   result  the board's "ready to approve" for work the owner reviews (a result pitch in the closing note,
 *           or a task flagged for a spec or design review): the agent wrote the pitch and ended its turn, the
 *           board opened the PR and ran its reviewer. Approve is the board's `approve` (it merges); the
 *           distribution drafts go out as a task of their own after the merge. Every other ready-to-approve
 *           (a fix, an SEO page, content, a chore) is the CEO's and does not show here.
 * A spec or design stop that the board then marked an error (an idle compaction read as a turn without a
 * summary) keeps its row: its last real report is read from the task's own file (lastReport).
 *   plan    "Plan ready" (stage plan, plan.approve you) whose plan is a design brief. Approve is the
 *           board's approve, then a check that the build really starts.
 *   stuck   approved, but no build runs: the yes was given, `plan.built` never came, the worktree is still
 *           locked. The repair is stop, then delegate, which builds the approved plan.
 * The PRs that wait for the owner's approval on GitHub come from waiting-prs.mjs (kind pr).
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { confirmLine } from './pr-review.mjs'
import { check, section, summaryOf } from './review-check.mjs'
import { MARKS, current, markOf } from './review-marks.mjs'

/** A Claude Artifact link, matched whole: https://claude.ai/artifact/<id> (or /code/artifact/<id>). */
export const ARTIFACT = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/g

/** The description line that marks a task as UI work with a design review first. */
export const MARKER = /^\s*[-*]?\s*design review:\s*yes\b/im

/** The report message a design stage ends with. */
export const READY = /^design ready\b/i

/** The report messages a spec stage and a finished build end with (rules/spec-review.md, rules/result-review.md). */
export const SPEC_READY = /^spec ready\b/i
export const RESULT_READY = /^result ready\b/i

/** The kind a blocked task's report message asks for, or null: spec, result or design. */
export function kindOf(msg = '') {
  const m = String(msg).trim()
  if (SPEC_READY.test(m)) return 'spec'
  if (RESULT_READY.test(m)) return 'result'
  if (READY.test(m)) return 'design'
  return null
}

/**
 * Where a note, a report or a PR body asks for the owner (KIT-20's memo keyword, maelstrom's concise output style:
 * "Open with 'Ready for review:' or 'Needs you:'"): a paragraph that opens with `Needs you`, `Needs the owner` or
 * `Needs <one of his names>` (a heading or bold counts: `## Needs Christoph`), or a sentence that opens with it in a
 * one-line message (the board's "Approve to merge? Review: Pass. Needs you: …"). Fenced code does not count, and
 * neither does a "Needs you: nothing". Answers { line: its first sentence, text: the paragraph } or null; both are
 * '' when it says no more than "Needs you".
 */
export function needsYou(text = '', names = []) {
  const who = ['you', 'the owner', ...names.map((n) => String(n).trim()).filter(Boolean).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))].join('|')
  const re = new RegExp(`^[\\s>#*_-]*(?:\\*\\*|__)?needs\\s+(?:${who})(?![\\w'’])(?:\\s*\\([^)]*\\))?(?:\\*\\*|__)?(?:\\s*[:–—-]\\s*(?:\\*\\*|__)?\\s*(.*)|\\s*)$`, 'i')
  const lines = String(text ?? '').split('\n')
  let fenced = false
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:```|~~~)/.test(lines[i])) fenced = !fenced
    if (fenced) continue
    // The line itself, then each sentence after the first (a one-line report the board put words in front of).
    // An abbreviation ("e.g. Needs you: …") ends no sentence.
    const chunks = lines[i].split(/(?<=[.!?])\s+/)
    const starts = [lines[i], ...chunks.slice(1).filter((_, n) => !/\b(?:e\.g|i\.e|etc|vs|cf|z\.B)\.$/i.test(chunks[n]))]
    const m = starts.map((s) => s.match(re)).find(Boolean)
    if (!m) continue
    m[1] = m[1] ?? ''
    const part = [m[1]]
    // A heading or a bare "Needs you:" line: its words are the paragraph (or list) below it. A list item of its own
    // ("- **Needs you (decision 1):** …") ends where the next item starts.
    const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/
    const item = ITEM.test(lines[i]) && m[1].trim()
    let j = i + 1
    if (!m[1].trim()) while (j < lines.length && !lines[j].trim()) j++
    for (; j < lines.length && lines[j].trim() && !/^\s*#/.test(lines[j]) && !(item && ITEM.test(lines[j])); j++) {
      // A list's items read as one line: "approve the pack; say yes", unless an item ends its own sentence.
      const prev = part.join(' ').replace(/[*_`\s]+$/, '')
      part.push(`${ITEM.test(lines[j]) && prev && !/[.!?;:]$/.test(prev) ? '; ' : ''}${lines[j].replace(ITEM, '')}`)
    }
    const clean = part.join(' ').replace(/\s+;/g, ';').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim()
    // "Needs you: nothing." says no; "nothing urgent, but approve the PR" still asks.
    if (/^(?:nothing|none|no(?:thing)?(?: action| decision)?(?: needed| for you)?|n\/a)\s*[.!]?$/i.test(clean)) continue
    const first = clean.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? clean
    const line = first.length <= 280 ? first : `${first.slice(0, 279).replace(/\s+\S*$/, '')}…`
    return { line, text: clean }
  }
  return null
}

/** What a "Needs you" row asks of him, where a would approve: nothing here approves it, he answers it. */
export const NEEDS_HOW = 'nothing to approve here: answer it (b sends your words to its agent, g opens the board), or do what it asks'

/** The board's words for a task blocked on the owner (stage `asks`), by the kind of answer it waits for. */
export const ASKS = { question: 'asks you', auth: 'needs a login or a key from you', permission: 'needs your OK' }

/** The one line of a report: the message without its "Spec ready for review:" opening. */
export function oneLine(msg = '', fallback = '') {
  const line = String(msg)
    .split('\n')[0]
    .replace(/^\s*(?:spec|result|design)\s+ready(?:\s+for\s+(?:review|you))?\s*[:,.\-–—]?\s*/i, '')
    .trim()
  return line || fallback
}

/** The product a brief or a description names on a line of its own (`Product: tinybreath`), else the repo. */
export function productOf(texts = [], repo = '') {
  for (const t of texts) {
    const m = /^\s*[-*]?\s*\**product\**\s*:\s*\**\s*([^\n*]+?)\s*\**\s*$/im.exec(String(t ?? ''))
    if (m) return m[1].trim()
  }
  return repo
}

/** The OpenSpec change a brief names (`openspec/changes/<name>`), or ''. The archive folder does not count. */
export function changeOf(text = '') {
  for (const m of String(text).matchAll(/openspec\/changes\/([a-z0-9][a-z0-9._-]*)/gi)) if (m[1] !== 'archive') return m[1].replace(/[.]+$/, '')
  return ''
}

/** Any web link, matched whole: up to a space, a quote, a bracket or an angle; trailing punctuation is not part of it. */
export const URL_RE = /https?:\/\/[^\s<>()[\]"'`]+/g
const trimUrl = (u) => u.replace(/[.,;:!?*_]+$/, '')

/** What a link is, for its label in the pane: artifact, pr, video, image or link. */
export function linkType(url) {
  if (new RegExp(`^${ARTIFACT.source}$`).test(url)) return 'artifact'
  if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+(?:[/?#]|$)/.test(url)) return 'pr'
  if (/\.(?:mp4|webm|mov|m4v)(?:[?#]|$)/i.test(url)) return 'video'
  if (/\.(?:png|jpe?g|webp|gif|avif)(?:[?#]|$)/i.test(url)) return 'image'
  return 'link'
}

/** Every web link in a text, in order, once each, typed, with the words on its line as its label. */
export function allLinks(text = '') {
  const seen = new Set()
  const links = []
  for (const line of String(text).split('\n')) {
    for (const m of line.matchAll(URL_RE)) {
      const url = trimUrl(m[0])
      if (seen.has(url)) continue
      seen.add(url)
      links.push({ url, type: linkType(url), label: labelOf(line.slice(0, m.index), line.slice(m.index + m[0].length)) })
    }
  }
  return links
}

/** A GitHub repo's slug (owner/name) from a PR, blob or repo URL, or ''. */
export function ghSlug(url = '') {
  const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+)/.exec(String(url))
  return m ? `${m[1]}/${m[2].replace(/\.git$/, '')}` : ''
}

/** A file (blob) or a folder (tree) of a repo on GitHub at a branch or a commit; each part of the ref and path kept whole. */
export function ghLink(slug, ref, path, what = 'blob') {
  const enc = (s) => String(s).split('/').map(encodeURIComponent).join('/')
  return `https://github.com/${slug}/${what}/${enc(ref)}/${enc(path)}`
}

/**
 * Where a spec's brief is in its repo: an `openspec/changes/<name>/….md` file the report or the brief names
 * (outside a link), else the change's folder. Answers { path, file: true|false } or null.
 */
export function briefPath(text = '', change = changeOf(text)) {
  const plain = String(text).replace(URL_RE, ' ')
  const m = /(?:^|[^\w/.-])(openspec\/changes\/(?!archive\/)[a-z0-9][\w.-]*\/(?:[\w.-]+\/)*[\w.-]+\.md)\b/i.exec(plain)
  if (m) return { path: m[1], file: true }
  return change ? { path: `openspec/changes/${change}`, file: false } : null
}

/**
 * Every link of a waiting item, in the order 1-9 opens them: for a spec, its brief on GitHub at the PR's head
 * branch first (the kit's brief is the closing note, p opens it in Plannotator; the change's files are on
 * GitHub); then every link in the text (artifacts, videos, screenshots), the board's report page, the PR.
 * in: { kind, text, prUrl, reportLink, branch, head (a commit, when there is no branch), slug (when there is no PR) }
 */
export function linksFor({ kind = '', text = '', prUrl = '', reportLink = '', branch = '', head = '', slug = '' } = {}) {
  const links = allLinks(text)
  const has = (url) => links.some((l) => l.url === url)
  if (kind === 'spec') {
    // A link the agent already wrote to its change on GitHub (a file before the folder) comes first, as the brief.
    const onGh = (l, file) => new RegExp(`^https://github\\.com/[^/]+/[^/]+/(?:blob|tree)/.+/openspec/changes/(?!archive/)[^/]+${file ? '/.+\\.md' : '/?'}(?:[#?].*)?$`).test(l.url)
    const own = [true, false].map((file) => links.findIndex((l) => onGh(l, file))).find((i) => i >= 0) ?? -1
    const where = briefPath(text)
    const repo = ghSlug(prUrl) || slug
    const ref = branch || head
    if (own >= 0) {
      const [l] = links.splice(own, 1)
      links.unshift({ ...l, type: 'brief', label: /\.md(?:[#?].*)?$/.test(l.url) ? 'Spec brief on GitHub' : 'OpenSpec change on GitHub' })
    } else if (where && repo && ref)
      links.unshift({ url: ghLink(repo, ref, where.path, where.file ? 'blob' : 'tree'), type: 'brief', label: `${where.file ? 'Spec brief' : 'OpenSpec change'} on GitHub, at the PR's head` })
  }
  if (reportLink && !has(reportLink)) links.push({ url: reportLink, type: 'report', label: 'Report page' })
  if (prUrl && !has(prUrl)) links.push({ url: prUrl, type: 'pr', label: 'Pull request' })
  return links
}

/**
 * The links of a row of the board's `list --json`, from the row, its task.json and its closing note alone (no
 * details call, no GitHub): what the review list shows for it, for a panel that lists every task that needs
 * the owner. The first is the one to open.
 */
export function boardRowLinks(row = {}, task = {}, note = '') {
  const msg = String(row?.msg ?? '')
  const kind = kindOf(msg) ?? (specInNote(note) ? 'spec' : '')
  return linksFor({
    kind,
    text: `${msg}\n${note ?? ''}`,
    prUrl: row?.pr || task?.pr || '',
    reportLink: task?.report?.link ?? '',
    branch: task?.branch ?? '',
    head: task?.prHead ?? '',
  })
}

const MINUTE = 60 * 1000

/** Every artifact link in a text, in order, once each, with the words on its line as its label. */
export function artifactLinks(text = '') {
  const seen = new Set()
  const links = []
  for (const line of String(text).split('\n')) {
    for (const m of line.matchAll(ARTIFACT)) {
      const url = m[0]
      if (seen.has(url)) continue
      seen.add(url)
      links.push({ url, label: labelOf(line.slice(0, m.index), line.slice(m.index + url.length)) })
    }
  }
  return links
}

const LABEL_MAX = 60
const clean = (s) =>
  s
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(URL_RE, '')
    .replace(/[`*_#>|[\]]/g, '')
    .replace(/^\s*(?:[-+]|\d+[.)])\s+/, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** A link's label: the last clause before it on its line (else the first after it), short. */
function labelOf(before, after) {
  const tail = (s) => clean(s).split(/[.;!?]\s+|\s[–—-]\s/).pop().replace(/[\s:,;(\-–—]+$/, '').trim()
  const head = (s) => clean(s.replace(/^[\s).,;:]+/, '')).split(/[.;!?](?:\s|$)/)[0].replace(/^[\s:,;)\-–—]+/, '').trim()
  let label = tail(before) || head(after)
  // A clause cut out of a parenthesis: from its closing bracket on.
  const close = label.lastIndexOf(')')
  if (close !== -1 && !label.slice(0, close).includes('(')) label = label.slice(close + 1).replace(/^[\s,;:\-–—]+/, '')
  // A link inside a parenthesis ("Variant B (see <link>)"): the words before the bracket.
  const open = label.lastIndexOf('(')
  if (open !== -1 && !label.slice(open).includes(')')) label = label.slice(0, open).replace(/[\s:,;\-–—]+$/, '')
  return label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1).trimEnd()}…` : label
}

/** True when the task's description carries the `Design review: yes` line. */
export const isDesign = (description = '') => MARKER.test(String(description))

/** "4m", "2h 5m", "3d": how long ago `at` (epoch ms) was. */
export function age(at, now = Date.now()) {
  if (!at) return ''
  const m = Math.max(0, Math.floor((now - at) / MINUTE))
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`
  return `${Math.floor(h / 24)}d`
}

/** A short hash of a brief: a skip or a notification holds until the brief changes. */
export const briefHash = (text = '') => createHash('sha256').update(String(text)).digest('hex').slice(0, 12)

/** The board's program: HERDR_PROJECTS_BIN, else its launcher in the data folder, else herdr-projects on PATH. */
export function boardBin(env, home, exists) {
  if (env.HERDR_PROJECTS_BIN) return env.HERDR_PROJECTS_BIN
  const launcher = join(dataDir(env, home), 'bin', 'herdr-projects')
  return exists(launcher) ? launcher : 'herdr-projects'
}

/** The board's data folder, as the board itself finds it (HERDR_PROJECTS_DATA_DIR, HERDR_PROJECTS_HOME/data). */
export function dataDir(env, home) {
  if (env.HERDR_PROJECTS_DATA_DIR) return env.HERDR_PROJECTS_DATA_DIR
  return join(env.HERDR_PROJECTS_HOME || join(home, '.herdr-projects'), 'data')
}

/**
 * A board client over a runner: `run(bin, args)` → { status, stdout, stderr }. Each call answers
 * { ok, json, out, error } and never throws; only `list` throws, when the board does not answer, so an
 * unreachable board is never shown as "nothing waits".
 */
export function boardClient(bin, run) {
  const call = (args) => {
    const r = run(bin, args)
    const out = (r.stdout ?? '').trim()
    const ok = r.status === 0 && !r.error
    let json = null
    try {
      json = out ? JSON.parse(out) : null
    } catch {}
    return { ok, json, out, error: ok ? '' : (r.stderr || r.error?.message || out || `exit ${r.status}`).trim() }
  }
  return {
    call,
    list: () => {
      const r = call(['list', '--json'])
      if (!r.ok || !Array.isArray(r.json)) throw new Error(`the work board did not answer (${bin} list --json): ${r.error || 'no list'}`)
      return r.json
    },
    details: (id) => call(['details', id]).json,
    approve: (id) => call(['approve', id]),
    tell: (id, text) => call(['tell', id, text]),
    stop: (id) => call(['stop', id]),
    delegate: (id, extra = []) => call(['delegate', id, ...extra]),
    add: (title, extra = []) => call(['add', title, ...extra]),
    finish: (id) => call(['finish', id]),
    // The repo's short key (KIT, MB), as `show --repo` prints its repo.key; asked once per repo.
    repoKey: (() => {
      const known = new Map()
      return (repo) => {
        if (!known.has(repo)) {
          const r = call(['show', '--repo', repo])
          known.set(repo, r.ok ? (/^\W*repo\.key\s+([A-Za-z][A-Za-z0-9]*)\b/m.exec(r.out)?.[1] ?? '') : '')
        }
        return known.get(repo)
      }
    })(),
  }
}

/** A result's one line: its pitch's title after `# Result:`, else the task's title. */
export function pitchLine(brief = '', fallback = '') {
  const m = /^#\s+result\s*[:\-–—]?\s*(.+)$/im.exec(String(brief))
  return m?.[1]?.trim() || fallback
}

/**
 * The stages a lost build sits in. From the board's source (herdr-projects 1.2.12): approve sets the stage
 * to `starting` (crates/flow/src/actions/plan.rs, approve_plan); the build waits as `queued` while the disk is
 * full (leftovers/room.rs); it unlocks the worktree (`plan.locked` false) before it starts the agent or
 * moves the stage on, and only then sets `plan.built` (plan/build.rs, start_build_by). So a healthy start
 * is never "locked" in any stage but those two. A message between the yes and the start moves the task to
 * `working` (actions/talk.rs, rearm) and the build runner quits; the agent's next turn can end it in
 * `asks` or `nosummary`. Only those count as stuck: an unknown stage is never repaired.
 */
export const LOST = ['working', 'asks', 'nosummary']

/** True when the plan was approved but its build never started (the stuck case). */
export function stuck(details) {
  const p = details?.plan
  return Boolean(p?.approvedAt && !p?.built && p?.locked && LOST.includes(details?.task?.stage))
}

/** The task folder on disk for a board id (`repo/n`). */
const folder = (data, id) => join(data, 'tasks', ...String(id).split('/'))

/**
 * The board's "ready to approve" (herdr-projects 1.2.12, crates/flow/src/shown/states.rs, awaits_yes): the agent
 * ended its turn, the board ran its check, pushed, opened the PR and ran its reviewer, and the merge waits for one
 * yes. A list row shows it as stage `approval`, state `blocked`, kind `permission`.
 */
export const readyToApprove = (row) => row?.stage === 'approval' && row?.state === 'blocked'

/** A closing note that is a result pitch (`# Result: …`, rules/result-review.md §2). */
export const isPitch = (text = '') => /^#\s+result\b/im.test(String(text))

/**
 * A spec brief as a closing note (`# Spec: …`, or a note that says "Spec ready for review"), never a result pitch:
 * the report line it stands for ("Spec ready for review: <line>"), else ''.
 */
export function specInNote(note = '') {
  const n = String(note)
  if (!n.trim() || isPitch(n)) return ''
  const said = /\bspec ready for review\s*[:\-–—]\s*(.+)/i.exec(n)?.[1]?.trim()
  const title = /^#\s+spec\s*[:\-–—]\s*(.+)$/im.exec(n)?.[1]?.trim()
  if (!said && !title && !/\bspec ready\b/i.test(n)) return ''
  return `Spec ready for review: ${title || said || 'the spec'}`
}

/** The line that marks a task whose result the owner reviews before it merges (rules/spec-review.md §1). */
export const SPEC_MARKER = /^\s*[-*]?\s*spec review:\s*yes\b/im

/**
 * Does this finished work wait for the owner's result review, or is it the CEO's to approve? The owner's: a
 * result pitch, a task flagged `Spec review: yes` or `Design review: yes`, or one that wrote an OpenSpec change.
 * Everything else (a fix, an SEO page, content, a chore) is the CEO's (rules/result-review.md §1).
 */
export function ownersResult({ note = '', description = '', said = '' } = {}) {
  return isPitch(note) || SPEC_MARKER.test(description) || isDesign(description) || Boolean(changeOf(`${note}\n${said}`))
}

/** The router's asks (asks.jsonl, one JSON object a line) as a list: the newest of each task. */
export function routedAsks(text = '') {
  const latest = new Map()
  for (const line of String(text).split('\n')) {
    try {
      const a = JSON.parse(line)
      if (a?.id) latest.set(a.id, a)
    } catch {}
  }
  return [...latest.values()]
}

/** The board's PR for a task: `details` gives it as a URL (1.2.12), older ones as { url }. */
export const prOf = (d) => (typeof d?.pr === 'string' ? d.pr : d?.pr?.url) || ''

/**
 * The agent's own last report, kept in its task.json as `blocked: { at, kind, msg }` (actions/filing.rs) until the
 * next message to it (actions/talk.rs). It outlives a turn end the board then reads wrong: an idle compaction
 * after the stop ("Conversation compacted") is taken as a turn that ended without a summary, so the row reads
 * state `error`, stage `nosummary`, with the screen's last lines as its message (finish/turn_ended.rs).
 */
export function lastReport(task) {
  const b = task?.blocked
  return b && typeof b.msg === 'string' && b.msg.trim() ? { at: b.at ?? null, kind: b.kind ?? '', msg: b.msg } : null
}

/**
 * The board row for `repo/n` or `KEY-n` (any case), or null. A key is the board's own (details answers it as
 * `task.id`), so a row with the same number is asked which key it has.
 */
export function findRow(board, id, rows = board.list()) {
  const want = String(id ?? '').trim().toLowerCase()
  if (!want) return null
  const direct = rows.find((r) => String(r.id).toLowerCase() === want)
  if (direct) return direct
  const n = /^[a-z][a-z0-9]*-(\d+)$/i.exec(want)?.[1]
  if (!n) return null
  for (const r of rows.filter((r) => String(r.id).endsWith(`/${n}`))) if (String(board.details(r.id)?.task?.id ?? '').toLowerCase() === want) return r
  return null
}

/**
 * Who approves a task's finished work: 'owner' (a result review, rules/result-review.md §1) or 'ceo'.
 * io: { board, data, readFile }. Throws when the task is not on the board.
 */
export function approverOf(id, { board, data, readFile }) {
  const row = findRow(board, id)
  if (!row) throw new Error(`${id} is not on the work board`)
  const dir = folder(data, row.id)
  let task = {}
  try {
    task = JSON.parse(readFile(join(dir, 'task.json')) ?? '{}') ?? {}
  } catch {}
  const note = readFile(join(dir, 'closing-note.md')) ?? ''
  return { id: row.id, who: ownersResult({ note, description: task.description ?? '', said: task.said ?? '' }) ? 'owner' : 'ceo' }
}

/**
 * Which board review a task's result is at: the head it saw and when. A send back is recorded against it
 * (`backAt`), and the board's next review gives a new one.
 */
export const reviewToken = (task) => (task?.reviewedHead ? `${task.reviewedHead}@${task.review?.at ?? ''}` : '')

/**
 * Is a result that the board marked an error still the work its reviewer saw? The board's own test
 * (herdr-projects 1.2.12, hook.rs missed_turn): the worktree's HEAD is the reviewed commit and nothing is
 * uncommitted. A send back since that review (recorded by the kit when it sent one, `backAt`) means the
 * agent's turn is unfinished even when nothing changed yet. Unknown (no worktree, git fails) is not unchanged.
 */
export function unchangedSinceReview(task, worktree, { headOf = () => null, backAt = '' } = {}) {
  const token = reviewToken(task)
  if (!token || (backAt && backAt === token)) return false
  const at = worktree ? headOf(worktree) : null
  return Boolean(at?.head) && at.head === task.reviewedHead && !at.dirty
}

/** A time the board wrote: epoch ms, or an ISO date; 0 when there is none. */
const ms = (v) => (typeof v === 'number' ? v : Date.parse(v ?? '') || 0)

/** A task whose agent is at work: its note is from an earlier turn, and nothing waits for him yet. */
const AT_WORK = ['working', 'queued', 'starting']

/**
 * A task that needs the owner although it is no spec, design, result or plan of his (KIT-25): it is blocked on him
 * (the board's stage `asks`: a question, a login, his OK), or its report or closing note says "Needs you" (needsYou).
 * Its report is the board's message while it is blocked, the last report in its task file, the report file.
 * io: { dir: its task folder, task: its task.json, readFile, mtime, names: his names, now, details() → the board's }
 * Answers { item, d } (the row's own fields, the details they came with) or null.
 */
export function needsItem(row, { dir, task = {}, readFile, mtime = () => null, names = [], now = Date.now(), details }) {
  if (!row?.id || row.stage === 'done' || row.archivedAt || AT_WORK.includes(row.state)) return null
  const asks = row.state === 'blocked' && row.stage === 'asks'
  const notePath = join(dir, 'closing-note.md')
  const note = readFile(notePath) ?? ''
  const said = row.state === 'blocked' ? String(row.msg ?? '') : ''
  const files = ['report.md', 'report.txt'].map((f) => join(dir, 'artifacts', 'report', f))
  const sources = [
    [said, 'its report'],
    [note, 'its closing note'],
    [lastReport(task)?.msg ?? '', 'its report'],
    ...files.map((f) => [readFile(f) ?? '', 'its report']),
  ]
  let found = null
  let from = ''
  for (const [text, where] of sources) {
    found = needsYou(text, names)
    if (found) {
      from = where
      break
    }
  }
  if (!asks && !found) return null
  const d = details()
  if (!d?.task) return null
  const why = []
  if (asks) why.push(`${ASKS[row.kind] ?? 'asks you'}: ${String(row.msg ?? '').trim() || 'see the board'}`)
  if (found) why.push(`needs you${found.line ? `: ${found.line}` : ''} (${from})`)
  const reportFile = files.find((f) => readFile(f))
  const brief = note || (reportFile ? readFile(reportFile) : '') || said
  return {
    d,
    item: {
      kind: 'needs',
      asks,
      needs: found ? found.text || found.line || 'Needs you' : '',
      ready: readyToApprove(row),
      msg: '',
      why,
      line: (asks ? String(row.msg ?? '').trim() : found.line) || d.task.title || row.title || '',
      brief,
      briefFile: note ? notePath : reportFile && brief ? reportFile : '',
      at: Math.max(mtime(notePath) || 0, ms(task.at), ms(task.blocked?.at)) || now,
    },
  }
}

/**
 * Every task waiting for the owner's decision, newest first.
 * io: { board, data, readFile(path) → string|null, mtime(path) → ms|null, exists(path) → bool, list(dir) → names,
 *       headOf(worktree) → { head, dirty }|null, backAt(id) → the reviewToken a result was sent back at, or '',
 *       slugOf(checkout) → its GitHub owner/name (for a spec with no PR yet), now }
 * Every item has at least one link (links[0] is the one to open), else a finding says it has none.
 */
export function collect({ board, data, readFile, mtime, exists = () => false, list = () => [], headOf = () => null, backAt = () => '', slugOf = () => '', names = [], now = Date.now(), asks = [] }) {
  const items = []
  // What the event router (docs/router.md) held for the owner: a ready task the CEO may not merge (user-facing, a gate path).
  const routed = new Map(asks.filter((a) => a?.id && a.kind === 'approve').map((a) => [a.id, a]))
  /** The fields every task row has, from the board's details and its task file. */
  const fieldsOf = (row, d, task) => ({
    id: row.id,
    key: d.task.id || row.id,
    repo: String(row.id).split('/')[0],
    title: d.task.title || row.title || '',
    description: d.task.description ?? '',
    reportLink: d.report?.link ?? '',
    planLink: d.plan?.link ?? '',
    prUrl: prOf(d) || row.pr || '',
    worktree: d.worktree ?? '',
    branch: task.branch ?? '',
    head: task.prHead ?? '',
    root: task.root ?? '',
  })
  // Tasks the board has done (merged): a row that left the pane after his yes shows ✓ once its task is here.
  const finished = []
  for (const row of board.list()) {
    if (row?.id && row.stage === 'done' && !row.archivedAt) finished.push({ id: row.id, pr: row.pr || '' })
    if (!row?.id || row.stage === 'done' || row.archivedAt) continue
    const dir = folder(data, row.id)
    let task = null
    const taskFile = () => {
      if (task) return task
      try {
        task = JSON.parse(readFile(join(dir, 'task.json')) ?? 'null') ?? {}
      } catch {
        task = {}
      }
      return task
    }
    // Every other task that waits for him (needsOf): one he must answer on the board, or one whose note says "Needs you".
    const needsOf = (d0 = null) => {
      const it = needsItem(row, { dir, task: taskFile(), readFile, mtime, names, now, details: () => d0 ?? board.details(row.id) })
      if (it) items.push({ ...fieldsOf(row, it.d, taskFile()), ...it.item })
      return Boolean(it)
    }
    let msg = row.msg ?? ''
    let stopped = row.state === 'blocked' && !readyToApprove(row) ? kindOf(msg) : null
    // A stop the board then marked an error: its last real report still stands (see lastReport).
    let boardSays = ''
    if (!stopped && row.state === 'error') {
      const r = lastReport(taskFile())
      const k = r ? kindOf(r.msg) : null
      if (k) {
        stopped = k
        boardSays = msg
        msg = r.msg
      }
    }
    // Finished work the board brought as "ready to approve", then marked an error: an idle compaction after
    // the result was ready reads as a turn without a summary (stage nosummary). No report was filed (the agent
    // ended normally), but the board's own review is in its file: reviewedHead and the PR. The board keeps both
    // after a send back too (actions/talk.rs), so this is only a candidate, confirmed below by the worktree.
    const lost = !stopped && row.state === 'error' && row.stage === 'nosummary' && Boolean(taskFile().reviewedHead) && Boolean(taskFile().pr || row.pr)
    // Finished work the board brings as "ready to approve": a result when the owner reviews it, else the CEO's.
    let ready = !stopped && readyToApprove(row)
    // A spec stage whose agent ended its turn instead of stopping: the board opened a PR and brings it as ready
    // to approve, but its approve would merge a spec without the build. It is a spec row: a tells it to build.
    let specEnded = false
    if (ready) {
      const s = specInNote(readFile(join(dir, 'closing-note.md')) ?? '')
      if (s) {
        ready = false
        stopped = 'spec'
        msg = s
        specEnded = true
      }
    }
    const planReady = !stopped && !ready && row.stage === 'plan'
    let maybeStuck = false
    if (!stopped && !ready && !lost && !planReady) {
      // Only a task whose own file says "approved, not built" is worth a details call.
      const p = taskFile().plan
      maybeStuck = Boolean(p?.approvedAt && !p?.built && p?.locked)
      if (!maybeStuck) {
        needsOf()
        continue
      }
    }
    const note = join(dir, 'closing-note.md')
    const d = board.details(row.id)
    if (!d?.task) continue
    // The CEO's to approve, unless its note or report says it needs him (MB-669: "Needs you: approve this PR on GitHub").
    if ((ready || lost) && !ownersResult({ note: readFile(note) ?? '', description: `${taskFile().description ?? ''}\n${d.task.description ?? ''}`, said: taskFile().said ?? '' })) {
      if (ready && !needsOf(d) && routed.has(row.id)) {
        const a = routed.get(row.id)
        const note = readFile(join(dir, 'closing-note.md')) ?? ''
        items.push({
          ...fieldsOf(row, d, taskFile()),
          kind: 'needs',
          asks: false,
          needs: a.why?.join('; ') || 'The router holds it for you',
          ready: true,
          msg: '',
          why: [`held for you by the router: ${(a.why ?? []).join('; ')}`],
          line: d.task.title || row.title || '',
          brief: a.memo || note,
          briefFile: !a.memo && note ? join(dir, 'closing-note.md') : '',
          at: Math.max(ms(a.at), mtime(join(dir, 'closing-note.md')) || 0) || now,
        })
      }
      continue
    }
    // Still the work the board reviewed, and not sent back since: else it is the agent's unfinished turn, and
    // the board's finish would ship it half done. It stays with the agent (the board shows its error).
    if (lost && !unchangedSinceReview(taskFile(), d.worktree || taskFile().worktree, { headOf, backAt: backAt(row.id) })) continue
    const base = {
      ...fieldsOf(row, d, taskFile()),
      msg,
      ...(boardSays ? { boardSays } : {}),
      ...(specEnded ? { specEnded } : {}),
    }
    if (maybeStuck) {
      if (stuck(d)) items.push({ ...base, kind: 'stuck', brief: d.plan?.text ?? '', at: d.plan?.approvedAt })
      continue
    }
    if (lost) {
      const brief = readFile(note) ?? ''
      items.push({ ...base, kind: 'result', lost: true, reviewToken: reviewToken(taskFile()), msg: '', boardSays: row.msg ?? '', prUrl: base.prUrl || taskFile().pr || '', brief, briefFile: brief ? note : '', at: taskFile().since || mtime(note) || now })
      continue
    }
    if (ready) {
      const brief = readFile(note) ?? ''
      // The board's own words when the review failed or a check is red: shown, never hidden.
      items.push({ ...base, kind: 'result', ready: true, reviewToken: reviewToken(taskFile()), msg: '', boardSays: row.msg ?? '', brief, briefFile: brief ? note : '', at: taskFile().since || mtime(note) || now })
      continue
    }
    if (planReady) {
      // Only a written plan that still waits for its yes (the board's approvable plan: actions/plan.rs).
      const brief = d.plan?.text ?? ''
      if (!d.plan?.at || !brief.trim() || d.plan?.approvedAt) continue
      if (!isDesign(base.description) && artifactLinks(brief).length === 0) continue
      items.push({ ...base, kind: 'plan', brief, at: d.plan?.at || d.plan?.asked })
      continue
    }
    // A design stop counts only on a task flagged for a design review; a spec or a result stop always does.
    if (stopped === 'design' && !isDesign(base.description)) {
      needsOf(d)
      continue
    }
    let brief = readFile(note)
    let at = mtime(note)
    let briefFile = brief ? note : ''
    if (!brief && d.report?.file) {
      const file = join(dir, 'artifacts', 'report', d.report.file)
      brief = readFile(file)
      at = d.report.at || mtime(file)
      if (brief) briefFile = file
    }
    // The report is the newer word when the note was not rewritten (a send back, then Design ready again).
    const reported = taskFile().at ?? null
    items.push({ ...base, kind: stopped, byHand: stopped === 'result', brief: brief || base.msg, briefFile, at: Math.max(at || 0, reported || 0) || now })
  }
  for (const it of items) {
    // The PR the board knows for the task comes last: the board opens it after the agent ends, so the pitch cannot link it.
    // A spec's brief on GitHub comes first (its repo from the PR, else the checkout's remote).
    it.links = linksFor({
      kind: it.kind,
      text: `${it.brief}\n${it.msg}`,
      prUrl: it.prUrl,
      reportLink: it.reportLink,
      branch: it.branch,
      head: it.head,
      slug: it.kind === 'spec' && !it.prUrl && it.root ? slugOf(it.root) : '',
    })
    if (it.kind !== 'needs') it.line = ['spec', 'design'].includes(it.kind) || (it.kind === 'result' && it.msg) ? oneLine(it.msg, it.title) : it.kind === 'result' ? pitchLine(it.brief, it.title) : it.title
    // A link to a file on GitHub reads as its path in the row (the whole link is [1] below).
    it.line = it.line.replace(/https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/(?:blob|tree)\/[^\s]*?\/(openspec\/[^\s)]+)/g, '$1')
    it.product = productOf([it.brief, it.description], it.repo)
    const change = changeOf(it.brief)
    const open = change && it.worktree ? join(it.worktree, 'openspec', 'changes', change) : ''
    // Archived (spec-review.md §5): the folder moved to changes/archive/<date>-<name>; point there.
    const archive = open ? join(it.worktree, 'openspec', 'changes', 'archive') : ''
    const archived = open && !exists(open) ? list(archive).filter((n) => n === change || n.endsWith(`-${change}`)).sort().pop() : ''
    it.change = change ? (archived ? join(archive, archived) : open || `openspec/changes/${change}`) : ''
    // The decision memo's summary (rules/decision-memo.md), shown first on the detail and in Plannotator.
    it.summary = ['spec', 'result', 'design', 'needs'].includes(it.kind) ? memoSummary(it.brief) : ''
    // What the brief or the pitch still lacks (review-check.mjs), shown on the detail.
    it.findings = it.kind === 'spec' || it.kind === 'result' ? check(it.kind, it.brief, { unarchived: it.kind === 'result' && Boolean(open) && exists(open) }) : []
    if (it.kind === 'result' && !it.links.some((l) => l.type === 'pr'))
      it.findings.push({ level: 'error', what: 'no pull request yet: the board opens it once the agent ends its turn' })
    // rules/result-review.md §2: nothing reports "Result ready" by hand; the board brings the result once its PR is open.
    if (it.byHand) it.findings.push({ level: 'error', what: 'stopped by hand with "Result ready": send it back so it ends its turn normally and the board opens the PR' })
    // Every row opens somewhere: a row without a link is a bug of the list (or of the report), and is said.
    // A task that needs him: its PR first (⏎ copies it); one with no link is answered on the board (g), not a bug.
    if (it.kind === 'needs' && it.prUrl) it.links = [...it.links.filter((l) => l.type === 'pr'), ...it.links.filter((l) => l.type !== 'pr')]
    if (!it.links.length && it.kind !== 'needs') it.findings.push({ level: 'error', what: 'no link to open (no artifact, report page, PR or brief on GitHub): p still opens the brief in Plannotator', nolink: true })
    // The brief and the report together: a new "Design ready" with the same note is a new round.
    it.hash = briefHash(`${it.brief}\n${it.msg}`)
  }
  const out = newestFirst(items)
  // Not a row: beside the list, unseen by a comparison of the rows.
  Object.defineProperty(out, 'finished', { value: finished })
  return out
}

/**
 * The repos a pane shows: AGENT_KIT_REVIEW_PANE_REPOS (comma list), else `review.repos` in the agent-kit.config.json
 * the pane runs under, else that repo and the kit itself. No config (the kit's own checkout): every repo ([]).
 * in: { env, config: the parsed config or null, own: the board's name for the config's repo }
 */
export function paneRepos({ env = {}, config = null, own = '' } = {}) {
  const list = (v) => [...new Set((Array.isArray(v) ? v : String(v ?? '').split(',')).map((s) => String(s).trim()).filter(Boolean))]
  if (String(env.AGENT_KIT_REVIEW_PANE_REPOS ?? '').trim()) return list(env.AGENT_KIT_REVIEW_PANE_REPOS)
  if (!config) return []
  if (config.review?.repos) return list(config.review.repos)
  return list([own || config.name, 'agent-kit'])
}

/** The items of these repos (none named: all), and how many others there are. */
export function forRepos(items = [], repos = []) {
  if (!repos.length) return { items, hidden: 0 }
  const want = new Set(repos.map((r) => r.toLowerCase()))
  const shown = items.filter((it) => want.has(String(it.repo ?? '').toLowerCase()))
  return { items: shown, hidden: items.length - shown.length }
}

/** Grouped by repo, the repo with the newest item first, newest first within each; one repo: as it is. */
export function byRepo(items = []) {
  const order = []
  for (const it of items) if (!order.includes(it.repo)) order.push(it.repo)
  if (order.length < 2) return items
  return order.flatMap((r) => items.filter((it) => it.repo === r))
}

/** Newest first; a tie keeps its order. */
export const newestFirst = (items) => [...items].sort((a, b) => (b.at || 0) - (a.at || 0))

/**
 * The whole list for the pane: the tasks and the PRs, newest first. A result and the PR it names are one row (its
 * `pr`); every other PR keeps a row of its own. A task whose note says "Needs you" and whose PR waits for him is that
 * PR's row (its why says so); once he has answered that PR on GitHub (`answered`: the PR URLs he approved at the head
 * or sent back, from collectPrs) a note about the PR no longer waits for him. A task blocked on him always keeps its row.
 */
export function merge(tasks = [], prs = [], { keyOf = () => '' , answered = [] } = {}) {
  const done = new Set(answered.map(sameUrl))
  const byUrl = new Map(prs.map((p) => [sameUrl(p.url), { ...p }]))
  prs = [...byUrl.values()]
  const out = []
  for (const t of tasks) {
    const url = t.kind === 'needs' && !t.asks && t.prUrl ? sameUrl(t.prUrl) : ''
    const p = url ? byUrl.get(url) : null
    if (p) {
      // One row: the PR's, with the task's words among its reasons.
      const asked = (w) => /^needs you\b/.test(w)
      p.why = [...p.why, ...t.why.filter((w) => !(asked(w) && p.why.some(asked)))]
      if (!p.task) p.task = t.id
      if (!p.summary && t.summary) p.summary = t.summary
      continue
    }
    if (url && done.has(url) && /\bapprov|\bPR\b|pull request|GitHub|\bmerge/i.test(t.needs)) continue
    out.push({ ...t })
  }
  const folded = new Set()
  for (const t of out) {
    if (t.kind !== 'result') continue
    // A task's result and its PR are one row: approving the result is the GitHub approval when the PR needs one.
    // The PR the result names: its report was reviewed on that one, and a approves it on GitHub (src/review.mjs finds
    // it by this URL too). Only a result that names none takes the waiting PR tagged with its task; one that names
    // another PR leaves that PR its own row, so a never approves a PR the result did not name.
    const free = (x) => !folded.has(x.id)
    const want = sameUrl(t.prUrl)
    const p = want ? prs.find((x) => free(x) && sameUrl(x.url) === want) : prs.find((x) => free(x) && x.task && x.task === t.id)
    if (!p) continue
    folded.add(p.id)
    t.pr = p
    t.github = p.key
    if (!t.prUrl) t.prUrl = p.url
    // Its CI is the PR's: the row's mark says when it runs or fails; a push past his approval makes it "approve again".
    if (p.ci && !t.ci) t.ci = p.ci
    if (p.headMoved) t.headMoved = true
  }
  const rest = prs.filter((p) => !folded.has(p.id)).map((p) => ({ product: p.repo, line: p.title, ...p }))
  return newestFirst([...out, ...rest].map((it) => ({ ...it, ref: refOf(it, keyOf) })))
}

/** A PR URL to compare: no trailing slash, query or fragment, GitHub's owner and repo in any case. */
const sameUrl = (url = '') => String(url).trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase()

/** A board task id as the owner says it: `agent-kit/23` → KIT-23 (keyOf: repo → its key); a KEY-n stays. */
export function taskRef(id = '', keyOf = () => '') {
  const m = /^([^/]+)\/(\d+)$/.exec(String(id))
  if (!m) return String(id)
  const k = keyOf(m[1])
  return k ? `${k}-${m[2]}` : String(id)
}

/** A row's id column: its board task (KIT-23) and its PR number (#47) when it has them, else what it has. */
export function refOf(it = {}, keyOf = () => '') {
  const task = it.kind === 'pr' ? it.task : /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(String(it.key ?? '')) ? it.key : it.id
  const n = it.kind === 'pr' ? it.number : it.pr?.number ?? /\/pull\/(\d+)/.exec(String(it.prUrl ?? ''))?.[1]
  return [task ? taskRef(task, keyOf) : '', n ? `#${n}` : ''].filter(Boolean).join(' ')
}

/** What the agent hears on a design approve (kind design), and on a send back of one. */
export const approvedWords = (notes = '') =>
  `Design approved. Build it now, from your brief and the approved artifacts.${notes.trim() ? `\n\nNotes from the review (guidance, not a send back):\n\n${notes.trim()}` : ''}`
export const backWords = (text) =>
  `Design sent back. The owner reviewed it and wrote:\n\n${text.trim()}\n\nRevise the design (update the same artifact URLs where you can), then stop again with a report whose message starts "Design ready".`

/** What the agent hears on a spec approve and send back (rules/spec-review.md §4). */
export const specApprovedWords = (notes = '') =>
  `Spec approved. Build it now, in this conversation, from the OpenSpec change and its tasks.md (tick each task as it is done). When it is built: record the video and screenshots, write the result pitch in your closing note (rules/result-review.md), archive the change (node vendor/agent-kit/bin/agent-kit.mjs spec archive <name>) and commit it, run agent-kit review check on the pitch, then end your turn normally. Do not report "Result ready": the board opens the PR, reviews it and brings the result to the owner.${notes.trim() ? `\n\nNotes from the review (guidance, not a send back):\n\n${notes.trim()}` : ''}`
export const specBackWords = (text) =>
  `Spec sent back. The owner reviewed it and wrote:\n\n${text.trim()}\n\nRevise the same OpenSpec change (and the same artifact URLs where you can), write the brief again, run the checks, then stop again with a report whose message starts "Spec ready for review". Change no code yet.`

/** What the agent hears on a result send back (rules/result-review.md §5). An approve is the board's merge, no message. */
export const resultBackWords = (text) =>
  `Result sent back. The owner reviewed the pitch and wrote:\n\n${text.trim()}\n\nChange the work on the same branch. If the change to make touches its OpenSpec change, undo the archive commit first (git revert <its sha>), revise the change, tick its tasks and archive it again. Record the video and screenshots again where the change shows, write the pitch again, run agent-kit review check on it, then end your turn normally: the board updates the PR, reviews it and brings it back. Do not report "Result ready", merge or post anything.`

/**
 * The task that posts a result's distribution drafts once its PR is merged (rules/result-review.md §4): added on the
 * owner's approve, `--after` the result, research only (it changes nothing in the repo). Null when there is nothing
 * to post (no Distribution section, or "Not live yet").
 */
export function postTask(it, notes = '') {
  const dist = section(it.brief ?? '', 'Distribution') ?? ''
  if (!dist.trim() || /\bnot live\b|\bno post\b/i.test(dist)) return null
  const title = cut(`post: ${it.line || it.title}`.replace(/\s+/g, ' '), 60)
  const desc = [
    `Post the distribution drafts of ${it.key} (${it.product || it.repo}) on the product's brand accounts, as approved by the owner in the review list. Never as the owner: his own accounts are his to post.`,
    `Start only once ${it.key} is merged${it.prUrl ? ` (${it.prUrl})` : ''}, and once the change is live where the post sends people. Change nothing in the repo. Report each post's link.`,
    `## Distribution (from the pitch)\n\n${dist}`,
    notes.trim() ? `## Notes from the review\n\n${notes.trim()}` : '',
    `Product: ${it.product || it.repo}`,
  ].filter(Boolean)
  return { title, description: desc.join('\n\n') }
}

const APPROVED = { design: approvedWords, spec: specApprovedWords }
const BACK = { design: backWords, spec: specBackWords, result: resultBackWords }

/** Send the work back with the owner's words. The board turns a plan-ready task back to its plan step itself. */
export function sendBack(board, item, text) {
  if (!String(text ?? '').trim()) return { ok: false, error: 'nothing to send' }
  const r = board.tell(item.id, BACK[item.kind] ? BACK[item.kind](text) : text.trim())
  return r.ok ? { ok: true, how: 'sent back' } : { ok: false, error: r.error }
}

/**
 * Approve and see the build start.
 *
 * design: one `tell`, the agent goes on in the same conversation with its usual access.
 * plan:   `approve`, then nothing is sent until `plan.built` is set: a message that arrives between the yes
 *         and the build's start ends the build before it starts (the board moves the task back to working,
 *         its build runner quits) and leaves the agent in its plan mode on a read-only worktree. If that
 *         happens anyway (stuck), repair: `stop`, then `delegate --now --plan.approve none`, which builds
 *         the approved plan with the agent's usual access.
 * stuck:  the repair straight away.
 * Notes (approved with notes) are told only once the build runs.
 *
 * io: { board, sleep(ms) → Promise, now() → ms, log(line), timeoutMs, pollMs }
 */
export async function approve(item, { board, sleep, now = Date.now, log = () => {}, notes = '', timeoutMs = 4 * MINUTE, pollMs = 3000 }) {
  if (item.kind === 'result') return approveResult(item, { board, log, notes })
  if (APPROVED[item.kind]) {
    const r = board.tell(item.id, APPROVED[item.kind](notes))
    if (!r.ok) return { ok: false, error: r.error }
    log('approved: told the agent to build')
    return { ok: true, how: 'told' }
  }
  if (item.kind === 'pr') return { ok: false, error: 'a PR is approved on GitHub, not here' }
  if (item.kind === 'needs') return { ok: false, error: NEEDS_HOW }
  let repaired = false
  const repair = () => {
    log('the build did not start: stop, then delegate')
    const s = board.stop(item.id)
    if (!s.ok) return s
    const d = board.delegate(item.id, ['--now', '--plan.approve', 'none'])
    repaired = true
    return d
  }
  if (item.kind === 'stuck') {
    const r = repair()
    if (!r.ok) return { ok: false, error: r.error }
  } else {
    const r = board.approve(item.id)
    if (!r.ok) return { ok: false, error: r.error }
    log('approved: waiting for the build to start')
  }
  const until = now() + timeoutMs
  while (now() < until) {
    await sleep(pollMs)
    const d = board.details(item.id)
    if (d?.plan?.built) {
      if (notes.trim()) {
        const t = board.tell(item.id, `Notes from the design review (guidance, not a send back):\n\n${notes.trim()}`)
        if (!t.ok) log(`notes not sent: ${t.error}`)
      }
      log(repaired ? 'building (repaired)' : 'building')
      return { ok: true, how: repaired ? 'repaired' : 'built' }
    }
    if (d?.task?.stage === 'failed') return { ok: false, error: d.failure?.msg || d.task.msg || 'the build failed to start' }
    if (!repaired && stuck(d)) {
      const r = repair()
      if (!r.ok) return { ok: false, error: r.error }
    }
  }
  return { ok: false, error: 'the build did not start in time: look at the task on the board' }
}

/**
 * A result's approve is the board's own yes on its ready-to-approve: the board merges the PR under its rules
 * (the reviewed head, its checks). Nothing is told to the agent, so the PR head does not move. Before: a PR that
 * still waits for the owner's approval on GitHub (a CODEOWNERS path, a new runtime dependency) is approved there
 * first, or the board's merge would fail. After: the drafts go out as a task of their own, after the merge.
 */
export function approveResult(item, { board, log = () => {}, notes = '' }) {
  // Marked an error after it was ready (an idle compaction): the board's finish takes the work as it is, runs
  // its finish line again and brings it back as ready to approve. Nothing merges until the owner's next yes.
  if (item.lost) {
    const f = board.finish(item.id)
    if (!f.ok) return { ok: false, error: f.error }
    log('back on the board: it returns as ready to approve, then approve it')
    return { ok: true, how: 'finishing' }
  }
  if (!item.ready) return { ok: false, error: 'the board has not brought it as ready to approve yet (its PR, check or review is not done): send it back so it ends its turn' }
  if (item.github) return { ok: false, error: `approve its PR on GitHub first (${item.github}), then here` }
  const r = board.approve(item.id)
  if (!r.ok) return { ok: false, error: r.error }
  log('approved: the board merges it')
  const post = postTask(item, notes)
  if (!post) return { ok: true, how: 'merging' }
  const a = board.add(post.title, ['--desc', post.description, '--repo', item.repo, '--after', item.id, '--research', '--delegate'])
  if (!a.ok) {
    log(`the post task was not added: ${a.error}`)
    return { ok: true, how: 'merging', warn: `post the drafts by hand: ${a.error}` }
  }
  log('the drafts go out after the merge (a task of their own)')
  return { ok: true, how: 'merging', posts: true }
}

/**
 * What a Plannotator result asks for. Its JSON: {"decision":"approved"} (maybe with "feedback", the
 * notes of an approve with notes), {"decision":"annotated","feedback":"…"}, {"decision":"dismissed"}.
 */
export function fromAnnotation(result) {
  if (!result || typeof result !== 'object') return { action: 'none' }
  const feedback = typeof result.feedback === 'string' ? result.feedback.trim() : ''
  if (result.decision === 'approved') return { action: 'approve', notes: feedback }
  if (result.decision === 'annotated' && feedback) return { action: 'back', text: feedback }
  return { action: 'none' }
}

/** The CEO's herdr workspace for a repo: AGENT_KIT_REVIEW_WORKSPACE (id or label), else the "ceo" one of that repo, else any "ceo", else the fallback. */
export function ceoWorkspace(workspaces = [], repo, { env = {}, fallback = null } = {}) {
  const want = env.AGENT_KIT_REVIEW_WORKSPACE
  if (want) {
    const w = workspaces.find((w) => w.workspace_id === want || w.label === want)
    if (w) return w.workspace_id
  }
  const ceo = workspaces.filter((w) => String(w.label).toLowerCase() === 'ceo')
  const own = ceo.find((w) => w.worktree?.repo_name === repo || w.tokens?.repo === repo)
  return (own ?? ceo[0])?.workspace_id ?? fallback
}

/**
 * A decision memo's summary for the pane and Plannotator: the text above its hard stop without the title and the
 * Product, Platform and Change lines. Empty when the brief has no hard stop (an older brief): then nothing is
 * shown as a summary and the check says what is missing.
 */
export function memoSummary(brief = '') {
  const s = summaryOf(brief)
  if (!s.stopped) return ''
  return s.text
    .split('\n')
    .filter((l) => !/^#\s/.test(l) && !/^\s*[-*]?\s*\**(?:product|platform|change)\**\s*:/i.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** A decision memo below its hard stop (the decisions taken for him, the links), trimmed; the whole text when it has none. */
export function belowStop(brief = '') {
  const lines = String(brief).split('\n')
  const at = lines.findIndex((l) => /^[ \t]*-{3,}[ \t]*$/.test(l))
  return (at === -1 ? lines : lines.slice(at + 1)).join('\n').trim()
}

/**
 * The one document the owner reads in Plannotator: the decision memo's summary first (rules/decision-memo.md),
 * a hard stop, then what it is, every link whole and typed, where the OpenSpec change is, and the rest of the
 * brief or the pitch as the agent wrote it.
 */
export function briefDoc(it) {
  const what = { spec: 'Spec', design: 'Design', result: 'Result', plan: 'Plan', stuck: 'Plan' }[it.kind] ?? 'Review'
  const links = (it.links ?? []).map((l) => `- ${linkName(l)}: ${l.url}`).join('\n')
  const title = `# ${what} for review: ${it.line || it.title}`
  const where = `${it.key} · ${it.product && it.product !== it.repo ? `${it.product} (${it.repo})` : it.repo}`
  const summary = it.summary ?? memoSummary(it.brief)
  const head = summary ? [title, '', summary, '', '---', '', where] : [title, '', where]
  if (it.change) head.push('', `OpenSpec change: ${it.change}`)
  if (links) head.push('', 'Links:', '', links)
  // With a summary on top, the brief below starts after its own hard stop: nothing is read twice.
  const rest = summary ? belowStop(it.brief) : String(it.brief ?? '').trim()
  return `${head.join('\n')}\n\n---\n\n${rest}\n`
}

/**
 * Where the pane opens: below the work board (the herdr-projects plugin's "Work board" pane), preferring
 * one in the caller's workspace; with no board open, to the right of the focused pane.
 * panes: herdr's `pane list`. Answers { target, direction }.
 */
export function paneSpot(panes = [], { focused, workspace } = {}) {
  const isBoard = (p) => p?.label === 'Work board' || (/herdr-projects/.test(String(p?.cwd ?? '')) && !p?.agent)
  const boards = panes.filter(isBoard)
  const board = boards.find((p) => p.workspace_id === workspace) ?? boards[0]
  return board ? { target: board.pane_id, direction: 'down' } : { target: focused, direction: 'right' }
}

/** Tasks to announce: new to `seen` (id → brief hash), every kind but stuck. */
export function toNotify(items, seen = {}) {
  // A task blocked on him is the board's own notification already; a "Needs you" in a note is not.
  return items.filter((it) => it.kind !== 'stuck' && !(it.kind === 'needs' && it.asks) && seen[it.id] !== it.hash)
}

// ---------- the screen ----------

/** Word-wrap one paragraph to `width`; a word longer than the line is broken. */
export function wrap(text, width) {
  const w = Math.max(1, width)
  const out = []
  for (const para of String(text).split('\n')) {
    let line = ''
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > w) {
        if (line) {
          out.push(line)
          line = ''
        }
        out.push(word.slice(0, w))
        word = word.slice(w)
      }
      if (!line) line = word
      else if (line.length + 1 + word.length <= w) line += ` ${word}`
      else {
        out.push(line)
        line = word
      }
    }
    out.push(line)
  }
  return out
}

/** A URL as lines of its own: whole when it fits, else broken hard at `width` with nothing added. */
export function urlLines(url, width) {
  const w = Math.max(1, width)
  const out = []
  for (let i = 0; i < url.length; i += w) out.push(url.slice(i, i + w))
  return out
}

/** The kind column of a row. */
export const KIND = { spec: 'spec', design: 'design', result: 'result', plan: 'plan', stuck: 'stuck', pr: 'GitHub', needs: 'needs' }

/** What a link is called in the detail. */
const TYPE = { artifact: 'Artifact', pr: 'PR', video: 'Video', image: 'Screenshot', link: 'Link', brief: 'Brief', report: 'Report' }
const SAYS = { pr: /^(?:pr|pull request)\b/i, brief: /^(?:spec brief|brief|openspec change)\b/i }

/** A link's name: its type, then its label; the label alone when it already says the type ("Video, desktop"). */
export function linkName(link) {
  const type = TYPE[link.type ?? 'artifact'] ?? 'Link'
  if (!link.label) return type
  const says = SAYS[link.type] ?? new RegExp(`^${type}\\b`, 'i')
  return says.test(link.label) ? link.label : `${type}: ${link.label}`
}

/** What approve does, by kind, for the footer and the question before it. */
const APPROVES = { spec: 'approve + build', design: 'approve + build', plan: 'approve + build', result: 'approve + merge' }

/** The CI state of a PR, in a word. */
const CI = { passing: 'CI green', failing: 'CI failing', pending: 'CI running', none: 'no CI' }
const cut = (s, n) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1))}…`)

/** The keys, in the order the footer shows them (the approve label follows the selected kind). */
export const KEYS = [
  ['⏎', 'copy link'],
  ['p', 'review in Plannotator'],
  ['a', 'approve'],
  ['b', 'send back'],
  ['1-9', 'open link'],
  ['o', 'open all'],
  ['y1-9', 'copy link'],
  ['s', 'skip'],
  ['S', 'skipped'],
  ['f', 'repair'],
  ['R', 'all repos'],
  ['g', 'board'],
  ['?', 'keys'],
  ['q', 'quit'],
]

/** The keys for a PR: it opens in the browser, nothing approves from here (approval stays on GitHub). */
export const PR_KEYS = [
  ['⏎', 'copy the URL'],
  ['a', 'approve on GitHub'],
  ['c', 'comment'],
  ['b', 'request changes'],
  ['1/o/p', 'open in the browser'],
  ['y1', 'copy the URL'],
  ['s', 'skip'],
  ['S', 'skipped'],
  ['r', 'refresh'],
  ['g', 'board'],
  ['?', 'keys'],
  ['q', 'quit'],
]

/**
 * The pane as lines: [{ t: text, s: style, url? }], `rows` of them at most, none longer than `cols`.
 * Styles: head, sel, dim, link, warn, ok, ''. A line with `url` is (part of) that link.
 *
 * state: { items, sel, scroll, now, mode: 'list'|'confirm'|'input'|'help', input, status, statusOf(id),
 *          skipped (count hidden), showSkipped, prNote (why the PR rows are not complete: loading, errors) }
 * items: one list, newest first (merge()): kind spec, design, result, plan, stuck, pr. Each row is
 * kind, product, age and one line; the detail below has the key and every link whole.
 */
export function render(state, cols, rows) {
  const W = Math.max(20, cols)
  const H = Math.max(8, rows)
  const { items = [], sel = 0, now = Date.now(), mode = 'list' } = state
  const sep = { t: '─'.repeat(W), s: 'dim' }
  const top = []
  const count = items.length
  const left = items.filter((it) => it.left).length
  const hidden = state.skipped ? ` · ${state.skipped} skipped` : ''
  const nPr = items.filter((it) => (it.kind === 'pr' || it.pr) && !it.left).length
  const counts = `${count - left} waiting${nPr ? ` (${nPr} on GitHub)` : ''}${left ? ` · ${left} approved here` : ''}`
  const repos = state.repos ?? []
  const scope = !repos.length ? '' : state.allRepos ? ` · all repos (R: ${repos.join(', ')})` : ` · ${repos.join(', ')}${state.otherRepos ? ` (R: all repos, ${state.otherRepos} more)` : ' (R: all repos)'}`
  top.push({ t: cut(` Review list · ${counts}${hidden}${state.showSkipped ? ' (showing skipped)' : ''}${scope}`, W), s: 'head' })
  top.push(sep)
  if (!count) top.push({ t: cut(state.prNote ? ' Nothing on the board waits for you.' : ' Nothing waits for you: no spec, design, result or PR.', W), s: 'dim' })
  const listRows = Math.min(count, Math.max(1, Math.min(8, Math.floor(H / 4))))
  const first = Math.min(Math.max(0, sel - listRows + 1), Math.max(0, count - listRows))
  // The product column is as wide as the longest product shown, up to 14.
  const pw = Math.min(14, Math.max(7, ...items.slice(first, first + listRows).map((it) => String(it.product ?? it.repo ?? '').length)))
  // The id column (KIT-23 #47, MB-655 #765, #1646): one width for every row of the list, so it never shifts.
  const rw = Math.min(20, Math.max(0, ...items.map((it) => String(it.ref ?? '').length)))
  const grouped = new Set(items.map((it) => it.repo)).size > 1
  for (let i = first; i < first + listRows && i < count; i++) {
    const it = items[i]
    // More than one repo: a line naming the repo where its rows begin (and atop the window).
    if (grouped && (i === first || items[i - 1].repo !== it.repo)) top.push({ t: cut(` ── ${it.repo} ${'─'.repeat(Math.max(0, W - String(it.repo).length - 5))}`, W), s: 'dim' })
    const st = current(it, state.statusOf?.(it.id))
    // One leading state mark per row, in one column (review-marks.mjs): the work board's glyph and colour.
    const m = markOf(it, st)
    // A PR to approve again says so in its tag too, not "GitHub" as one he never approved.
    const tag = st?.short || (m.state === 'again' && it.kind === 'pr' ? 'again' : KIND[it.kind] ?? it.kind)
    const product = cut(String(it.product ?? it.repo ?? ''), pw).padEnd(pw)
    const ref = rw ? `${cut(String(it.ref ?? ''), rw).padEnd(rw)} ` : ''
    const head = `${i === sel ? '▸' : ' '} ${m.mark} ${ref}${tag.padEnd(6)} ${product} ${age(it.at, now).padStart(6)}  `
    top.push({ t: cut(head + (it.line || it.title || ''), W), s: i === sel ? 'sel' : it.left ? 'dim' : it.kind === 'stuck' ? 'warn' : '', mark: { at: 2, ink: m.ink, state: m.state } })
  }
  if (count > listRows) top.push({ t: cut(` ${first + 1}-${Math.min(count, first + listRows)} of ${count} (↑↓)`, W), s: 'dim' })
  if (state.prNote) top.push({ t: cut(` ${state.prNote}`, W), s: 'warn' })
  const bare = items.filter((it) => !(it.links ?? []).length && !(it.kind === 'pr' && it.url) && it.kind !== 'needs')
  if (bare.length) top.push({ t: cut(` No link: ${bare.map((it) => it.key).join(', ')} (a bug: the list should give every row one)`, W), s: 'warn' })
  top.push(sep)

  const foot = [sep]
  // A confirm or a field speaks of the row it was opened on (state.target), not of the selection.
  const cur = (mode === 'confirm' || mode === 'input') && state.target ? items.find((it) => it.id === state.target) ?? items[sel] : items[sel]
  if (mode === 'confirm' && cur?.kind === 'pr') for (const l of wrap(` ${confirmLine(cur, state.owner)}`, W)) foot.push({ t: l, s: 'warn' })
  else if (mode === 'confirm' && cur?.kind === 'result' && cur?.pr && !cur?.lost) for (const l of wrap(` ${resultConfirmLine(cur, state.owner)}`, W)) foot.push({ t: l, s: 'warn' })
  else if (mode === 'confirm')
    foot.push({ t: cut(cur?.kind === 'result' && cur?.lost ? ` Put ${cur?.key} back on the board's finish line (it returns as ready to approve)? y / n` : cur?.kind === 'result' ? ` Approve ${cur?.key}: the board merges it, then the drafts post? y / n` : ` Approve ${cur?.key} and start the build? y / n`, W), s: 'warn' })
  else if (mode === 'input') {
    const ask = cur?.kind === 'pr' ? (state.inputFor === 'comment' ? ` Comment on ${cur.key} on GitHub, as ${state.owner || 'you'} (Enter posts, Esc cancels):` : ` Request changes on ${cur.key} on GitHub, as ${state.owner || 'you'} (Enter posts, Esc cancels):`) : ' Send back (Enter sends, Esc cancels):'
    foot.push({ t: cut(ask, W), s: 'warn' })
    for (const l of wrap(`> ${state.input ?? ''}▏`, W)) foot.push({ t: l, s: '' })
  } else if (mode === 'help') {
    // The legend in the footer, a few lines whatever the pane's height: the detail above it stays on screen.
    foot.push(...legendLines(W))
  } else {
    const keys = cur?.kind === 'pr' ? PR_KEYS : cur?.kind === 'needs' ? KEYS.filter(([k]) => k !== 'a' && k !== 'f').map(([k, v]) => [k, k === 'b' ? 'answer its agent' : v]) : KEYS.map(([k, v]) => [k, k === 'a' ? APPROVES[cur?.kind] ?? v : v])
    const parts = keys.map(([k, v]) => `${k} ${v}`)
    let line = ''
    for (const p of parts) {
      if (line && line.length + 2 + p.length > W - 1) {
        foot.push({ t: ` ${line}`, s: 'dim' })
        line = p
      } else line = line ? `${line}  ${p}` : p
    }
    if (line) foot.push({ t: ` ${line}`, s: 'dim' })
  }
  // A copied link is shown whole (broken over lines when the pane is narrower), so he sees what he pasted.
  if (state.status) for (const l of wrap(state.status, W - 1).slice(0, 3)) foot.push({ t: ` ${l}`, s: state.statusStyle || 'ok' })

  const room = H - top.length - foot.length
  // The legend never hides the detail: with ? open, the marks stand in the footer (legendLines), and the detail comes
  // first in the body, then what each mark says in full, then the keys.
  const body = mode === 'help' ? helpBlocks(W, detailBlocks(items[sel], state, W, now)) : detailBlocks(items[sel], state, W, now)
  const shown = []
  const total = body.reduce((n, b) => n + b.length, 0)
  let skip = Math.max(0, state.scroll ?? 0)
  let used = 0
  let more = false
  for (const block of body) {
    if (skip >= block.length) {
      skip -= block.length
      continue
    }
    // A link is never cut: a block that does not fit whole waits for the next scroll (unless nothing is
    // shown yet: then it is shown as far as the pane goes, which only a pane too short for one URL does).
    const part = block.atomic ? block : block.slice(skip)
    skip = 0
    if (used + part.length > room - 1 && !(block.atomic && used === 0)) {
      if (!block.atomic) {
        const fit = Math.max(0, room - 1 - used)
        shown.push(...part.slice(0, fit))
        used += fit
      }
      more = true
      break
    }
    shown.push(...part)
    used += part.length
  }
  if (more) shown.push({ t: cut(` ↓ more (J/K or PgDn/PgUp scroll) ${Math.min(total, (state.scroll ?? 0) + used)}/${total}`, W), s: 'dim' })
  while (top.length + shown.length + foot.length < H) shown.push({ t: '', s: '' })
  return [...top, ...shown, ...foot].slice(0, H)
}

/** The row's mark and what it says, for the detail; a row that left the list says why it still shows. */
function stateLines(it, st, W) {
  const m = markOf(it, st)
  // Approve again names both commits in the one line, so the decision below it stays on a short pane.
  const says = it.kind === 'needs' && m.state === 'decide' ? 'needs you: answer it, or do what it asks' : m.state === 'again' ? againSays(it.kind === 'pr' ? it : it.pr ?? it) : it.left ? `${MARKS[m.state].says} (approved here, it left the list${it.done ? ' and its task is done' : ''}; it shows for a while)` : MARKS[m.state].says
  const s = m.state === 'again' ? 'warn' : 'dim'
  return wrap(says, W - 4).map((l, n) => (n ? { t: `   ${l}`, s } : { t: ` ${m.mark} ${l}`, s, mark: { at: 1, ink: m.ink, state: m.state } }))
}

/** Approve again, with both commits: what he approved, the head now, and why the merge gate does not count it. */
export function againSays(p = {}) {
  return `approve again: you approved ${String(p.approvedAt ?? '').slice(0, 7) || 'an older commit'}, the head is ${String(p.head ?? '').slice(0, 7) || 'newer'} now, and more than a base merge came since: the merge gate does not count it.`
}

function detailBlocks(it, state, W, now) {
  if (!it) return []
  if (it.kind === 'pr') return prBlocks(it, state, W, now)
  const blocks = []
  const st = current(it, state.statusOf?.(it.id))
  const what = { spec: 'spec ready', design: 'design ready', result: 'result ready', plan: 'plan ready', stuck: 'approved, not building', needs: it.asks ? 'blocked on you' : 'needs you' }[it.kind]
  const product = it.product && it.product !== it.repo ? `${it.product} (${it.repo})` : it.repo
  const head = [{ t: cut(` ${it.ref || it.key} · ${product} · ${what} ${age(it.at, now)} ago`, W), s: it.kind === 'stuck' ? 'warn' : 'head' }]
  for (const l of wrap(it.title, W - 1)) head.push({ t: ` ${l}`, s: '' })
  head.push(...stateLines(it, st, W))
  if (it.line && it.line !== it.title) for (const l of wrap(it.line, W - 1)) head.push({ t: ` ${l}`, s: 'dim' })
  if (st?.line) for (const l of wrap(st.line, W - 1)) head.push({ t: ` ${l}`, s: st.ok === false ? 'warn' : 'ok' })
  if (it.kind === 'stuck') for (const l of wrap('Its plan was approved, but the build never started (the agent may still be in plan mode, its worktree read-only). f repairs: stop, then delegate.', W - 1)) head.push({ t: ` ${l}`, s: 'warn' })
  // A row without a link says so under Links, in its own words.
  const errors = (it.findings ?? []).filter((f) => f.level === 'error' && !f.nolink)
  if (errors.length) {
    const shown = errors.slice(0, 3).map((f) => f.what).join('; ')
    for (const l of wrap(`Not complete: ${shown}${errors.length > 3 ? `; and ${errors.length - 3} more` : ''}. Send it back or ask the agent.`, W - 1)) head.push({ t: ` ${l}`, s: 'warn' })
  }
  if (it.pr) {
    const p = it.pr
    for (const l of wrap(`Its PR ${p.key} also needs your approval on GitHub${p.headMoved ? ' again' : ''} (${[...p.why.filter((w) => !/^approve again\b/.test(w)), CI[p.ci] ?? p.ci].join('; ')}). a approves both: the PR on GitHub as you, at ${String(p.head).slice(0, 7)}, then the board merges it.`, W - 1)) head.push({ t: ` ${l}`, s: 'warn' })
  }
  if (it.kind === 'needs') {
    head.push({ t: ' Why it needs you', s: 'head' })
    for (const w of it.why ?? []) for (const [n, l] of wrap(`- ${w}`, W - 3).entries()) head.push({ t: `${n ? '   ' : ' '}${l}`, s: '' })
    for (const l of wrap(`${it.asks ? 'Answer it: b sends your words to its agent, g opens the board.' : 'Do what it asks (its links are below); b sends your words to its agent, g opens the board.'} Nothing here approves it.`, W - 1)) head.push({ t: ` ${l}`, s: 'ok' })
  }
  if (it.ready && it.kind !== 'needs') for (const l of wrap(`Ready to approve on the board${it.boardSays ? `: ${it.boardSays}` : ''}`, W - 1)) head.push({ t: ` ${l}`, s: 'dim' })
  else if (it.lost) for (const l of wrap(`The board marked it an error after it was ready to approve (${it.boardSays || 'no message'}). a puts it back on the board's finish line (herdr-projects finish): it returns as ready to approve, and nothing merges before your next a.`, W - 1)) head.push({ t: ` ${l}`, s: 'warn' })
  else if (it.specEnded) for (const l of wrap(`Its agent ended its turn instead of stopping, so the board opened a PR for the spec alone. a tells it to build (nothing merges), b sends the spec back.`, W - 1)) head.push({ t: ` ${l}`, s: 'warn' })
  else if (it.boardSays) for (const l of wrap(`The board marked it an error (${it.boardSays}), but its last report stands: approve or send back as usual.`, W - 1)) head.push({ t: ` ${l}`, s: 'warn' })
  blocks.push(head)
  // The decision memo's summary first: the ask, the decisions, cost and risk, what happens on silence.
  if (it.summary) blocks.push(summaryBlock(it.summary, ' Summary', W))
  else if (it.pr) blocks.push(prDecision(it.pr, W))
  const links = it.links ?? []
  if (links.length) {
    blocks.push([{ t: ' Links', s: 'head' }])
    links.forEach((link, i) => {
      // The label with its link, as one block: never a label at the bottom edge and its URL off screen.
      const block = []
      for (const l of wrap(`[${i + 1}] ${linkName(link)}`, W - 1)) block.push({ t: ` ${l}`, s: '' })
      for (const l of urlLines(link.url, W)) block.push({ t: l, s: 'link', url: link.url })
      block.atomic = true
      blocks.push(block)
    })
  } else if (it.kind === 'needs') blocks.push(wrap('No link: it is answered on the board (g opens it).', W - 1).map((t) => ({ t: ` ${t}`, s: 'dim' })))
  else blocks.push(wrap('No link to open: a bug of the list or the report (no artifact, report page, PR or brief on GitHub). p still opens the brief in Plannotator.', W - 1).map((t) => ({ t: ` ${t}`, s: 'warn' })))
  const files = [
    it.briefFile && ['Brief file (p opens it in Plannotator)', it.briefFile],
    it.change && ['OpenSpec change', it.change],
  ].filter(Boolean)
  for (const [name, path] of files) {
    const url = path.startsWith('/') ? `file://${path}` : ''
    const block = [{ t: cut(` ${name}`, W), s: 'dim' }, ...urlLines(path, W).map((t) => ({ t, s: url ? 'link' : '', ...(url ? { url } : {}) }))]
    block.atomic = true
    blocks.push(block)
  }
  // The report page is one of the links (1-9); the plan's page is not a link of the brief.
  const other = [it.planLink && ['Plan', it.planLink]].filter(Boolean)
  for (const [name, url] of other) {
    const block = [{ t: ` ${name}`, s: 'dim' }, ...urlLines(url, W).map((t) => ({ t, s: 'link', url }))]
    block.atomic = true
    blocks.push(block)
  }
  // The brief, with every link in it on lines of its own, whole, as in Links above; under a summary, only what
  // is below its hard stop.
  let text = [{ t: it.summary ? ' Below the summary' : ' Brief', s: 'head' }]
  const words = (part) => {
    for (const l of wrap(part, W - 1)) text.push({ t: ` ${l}`, s: '' })
  }
  for (const line of String((it.summary ? belowStop(it.brief) : it.brief) || '(no brief)').split('\n')) {
    // split() with a capturing group keeps the links: text, link, text, link, …, text.
    const parts = line.split(new RegExp(`(${URL_RE.source})`))
    if (parts.length === 1) {
      words(line)
      continue
    }
    parts.forEach((raw, i) => {
      if (i % 2 === 0) {
        const clean = raw.replace(/^[\s).,;:*_]+|[\s(:*_]+$/g, '')
        if (clean) words(clean)
        return
      }
      // Punctuation after a link ("…/pull/7.") is the sentence's, not the link's.
      const part = trimUrl(raw)
      if (part !== raw) parts[i + 1] = raw.slice(part.length) + (parts[i + 1] ?? '')
      blocks.push(text)
      const link = urlLines(part, W).map((t) => ({ t, s: 'link', url: part }))
      link.atomic = true
      blocks.push(link)
      text = []
    })
  }
  blocks.push(text)
  return blocks
}

/** A decision memo's summary as a block: its section names dim, its lines wrapped, Markdown bold dropped. */
function summaryBlock(summary, title, W) {
  const sum = [{ t: title, s: 'head' }]
  for (const line of String(summary).split('\n')) {
    const h = /^##\s+(.*)$/.exec(line)
    if (h) sum.push({ t: cut(` ${h[1]}`, W), s: 'dim' })
    else if (line.trim()) for (const l of wrap(line.replace(/\*\*/g, ''), W - 1)) sum.push({ t: ` ${l}`, s: '' })
  }
  return sum
}

/** The confirm before `a` on a result whose PR needs his GitHub approval: both, in one line. */
export function resultConfirmLine(it, owner) {
  const p = it.pr
  return `Approve ${it.ref || it.key}: its PR ${p.slug ?? p.repo}#${p.number} at ${String(p.head ?? '').slice(0, 7) || '(head unknown)'} on GitHub as ${owner || '(no owner set)'}, then the board merges it? y / n`
}

/** When a PR carries no decision memo and no gate-reviewer sentences: said plainly, never "open the PR". */
export const NO_MEMO = 'No memo: ask the CEO. The PR body and its task report carry no decision memo and no gate-reviewer sentences (what changes, what could go wrong, how to undo).'

/**
 * What the owner decides on a PR, as the detail's first block after the head: the decision memo at the top of its
 * body (or its task's closing note), else the gate-reviewer's three sentences, else NO_MEMO.
 */
export function prDecision(it, W) {
  if (it.summary) return summaryBlock(it.summary, ' Your decision', W)
  if (it.sentences) return [{ t: ' Your decision (the gate reviewer)', s: 'head' }, ...wrap(it.sentences, W - 1).map((t) => ({ t: ` ${t}`, s: '' }))]
  return [{ t: ' Your decision', s: 'head' }, ...wrap(NO_MEMO, W - 1).map((t) => ({ t: ` ${t}`, s: 'warn' }))]
}

/** The detail of a PR: the decision first, then the whole URL, why, CI. Nothing here approves but a, in his name. */
function prBlocks(it, state, W, now) {
  const blocks = []
  const st = current(it, state.statusOf?.(it.id))
  const head = [{ t: cut(` ${it.key} · ${it.repo} · open ${age(it.at, now)} · approve on GitHub`, W), s: 'head' }]
  for (const l of wrap(it.title, W - 1)) head.push({ t: ` ${l}`, s: '' })
  head.push(...stateLines(it, st, W))
  if (st?.line) for (const l of wrap(st.line, W - 1)) head.push({ t: ` ${l}`, s: st.ok === false ? 'warn' : 'ok' })
  if (it.result) for (const l of wrap(`Its result pitch waits in this list too (${it.result}).`, W - 1)) head.push({ t: ` ${l}`, s: 'dim' })
  blocks.push(head)
  // The decision before anything else: above the keys, the link, why and CI.
  blocks.push(prDecision(it, W))
  // The board opens every PR as a draft: that is its way, not a step for him. GitHub takes his approval on a draft.
  blocks.push(wrap(`${it.headMoved ? 'Look again, then a approves the head. ' : ''}Approve it on GitHub: a approves it here as you (it asks first), c comments, b requests changes; ⏎ copies its link, o opens it.${it.draft ? ' GitHub shows it as a draft; approve it all the same.' : ''}${it.agentWorking ? ' Its task still reads "working" on the board.' : ''}`, W - 1).map((t) => ({ t: ` ${t}`, s: 'ok' })))
  const link = [{ t: ' Pull request', s: 'dim' }, ...urlLines(it.url, W).map((t) => ({ t, s: 'link', url: it.url }))]
  link.atomic = true
  blocks.push(link)
  blocks.push([{ t: ' Why it needs you', s: 'head' }, ...it.why.flatMap((w) => wrap(`- ${w}`, W - 1).map((t) => ({ t: ` ${t}`, s: '' })))])
  const ci = [{ t: cut(` ${CI[it.ci] ?? it.ci}${it.ciFailing?.length ? `: ${it.ciFailing.join(', ')}` : ''}`, W), s: it.ci === 'failing' ? 'warn' : it.ci === 'passing' ? 'ok' : 'dim' }]
  blocks.push(ci)
  // With a memo on top, the gate reviewer's sentences (when there are some) follow as a second opinion.
  if (it.summary && it.sentences) blocks.push([{ t: ' The gate reviewer', s: 'head' }, ...wrap(it.sentences, W - 1).map((t) => ({ t: ` ${t}`, s: '' }))])
  return blocks
}

/** Each mark in a word or two, for the footer's legend while ? is open. */
export const MARK_WORDS = { decide: 'your decision', again: 'approve again', approved: 'approved by you', back: 'sent back', failing: 'failing', running: 'CI running', draft: 'draft', done: 'done' }

/** What closes the legend and scrolls under it: the legend's last words, on its last line when there is room. */
export const LEGEND_KEYS = '· ? or Esc closes, J/K scroll'

/**
 * The legend as a few footer lines: "? your decision  ! approve again  ◇ approved by you … · ? or Esc closes, J/K
 * scroll", each mark in its ink. The keys share the marks' last line, so the legend costs no line of the detail.
 */
export function legendLines(W) {
  const out = []
  let line = { t: ' ', s: 'dim', marks: [] }
  const put = (part, mark) => {
    if (line.t.length > 1 && line.t.length + 2 + part.length > W - 1) {
      out.push(line)
      line = { t: ' ', s: 'dim', marks: [] }
    }
    if (line.t.length > 1) line.t += '  '
    if (mark) line.marks.push({ at: line.t.length, ...mark })
    line.t += part
  }
  for (const [state, m] of Object.entries(MARKS)) put(`${m.mark} ${MARK_WORDS[state] ?? state}`, { ink: m.ink, state })
  put(LEGEND_KEYS)
  out.push(line)
  return out.map((l) => ({ ...l, t: cut(l.t, W) }))
}

function helpBlocks(W, detail = []) {
  // The detail first (the footer holds the legend in short), then what each mark says, then the keys.
  const legend = [{ t: ' Row marks', s: 'head' }]
  for (const [state, m] of Object.entries(MARKS)) for (const [n, l] of wrap(m.says, W - 4).entries()) legend.push(n ? { t: `   ${l}`, s: '' } : { t: ` ${m.mark} ${l}`, s: '', mark: { at: 1, ink: m.ink, state } })
  const lines = [{ t: ' Keys', s: 'head' }]
  const help = [
    ['↑↓ j k', 'choose a row (newest first)'],
    ['J K PgDn PgUp space', 'scroll the details'],
    ['⏎', 'copy the row\'s link (a spec: its brief on GitHub; a PR: its URL) to your clipboard, also on a herdr client elsewhere (OSC 52)'],
    ['GitHub rows', 'a approves the PR on GitHub as you (it asks first, showing repo#n, title and head commit), c posts a comment, b requests changes; 1, o or p open it in the browser. Only a key here posts: agents cannot'],
    ['p', 'open the brief or the pitch for review in Plannotator, in a new tab of the CEO workspace: A approves, E sends the comments back'],
    ['a', 'approve (asks first): a spec or a design starts the build; a result is the board\'s approve, which merges it, and its drafts go out on the brand accounts after the merge'],
    ['b', 'send back with a one-line comment, to the same agent'],
    ['1-9 / o', 'open one link (artifact, video, screenshot, PR) / all of them in the browser'],
    ['y then 1-9', 'copy a link, whole'],
    ['s / S', 'skip until the brief changes / show skipped'],
    ['f', 'repair a task approved but not building'],
    ['R', 'all repos, or back to this pane\'s repos (review.repos in agent-kit.config.json)'],
    ['g', 'open the work board'],
    ['r', 'refresh now'],
    ['q', 'quit'],
  ]
  for (const [k, v] of help) {
    lines.push({ t: cut(` ${k}`, W), s: 'head' })
    for (const l of wrap(v, W - 4)) lines.push({ t: `    ${l}`, s: '' })
  }
  const gap = [{ t: '', s: '' }]
  return [...detail, gap, legend, gap, lines]
}
