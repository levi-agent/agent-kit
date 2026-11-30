/**
 * A review on GitHub in the owner's name, from the review pane (README "Review list"): `a` approves the selected
 * PR, `c` comments, `b` requests changes. In this kit, only his keypress in the pane posts one:
 *
 *   - No CLI subcommand reaches this file: only the pane's key handler does (src/lib/review-pane.mjs, runPane).
 *   - guard() refuses unless the pane runs as the herdr plugin's pane on a terminal: stdin and stdout are TTYs,
 *     HERDR_PLUGIN_ROOT is set (herdr starts the pane with it), and it is not inside a Claude Code session
 *     (CLAUDECODE, CLAUDE_CODE_ENTRYPOINT). Keys piped into `agent-kit review pane` post nothing.
 *   - hooks/merge-gate.sh blocks an agent's `gh pr review`, `gh api …/reviews` with fields, GraphQL review
 *     mutations, HTTP clients sent to a review endpoint, `gh auth token`, `gh auth switch` and
 *     `agent-kit review pane` (merge-gate-parse.mjs, OWNER_APPROVE).
 *   - A guard, not a wall: the agents run as the same macOS user as his gh login (README "GitHub rows").
 *
 * The owner's account is set per machine: AGENT_KIT_REVIEW_OWNER, else `owner` in
 * ~/.config/agent-kit/review.json. His token is his own gh login (`gh auth token -u <owner>`, with GH_TOKEN unset
 * so an agent's token never stands in), and GitHub is asked whose it is before anything is posted. An approve is
 * pinned to the head commit shown in the confirm (commit_id): a push after it is not approved.
 *
 * Pure: the runner, the environment and the TTY state come in as arguments (test/pr-review.test.mjs).
 */

/** What each key posts: the GitHub review event and the words for the footer. */
export const EVENTS = {
  approve: { event: 'APPROVE', done: 'Approved', body: false },
  comment: { event: 'COMMENT', done: 'Commented on', body: true },
  changes: { event: 'REQUEST_CHANGES', done: 'Requested changes on', body: true },
}

/** Why this process may not post a review in the owner's name, or '' when it may. */
export function guard({ stdinTTY = false, stdoutTTY = false, env = {} } = {}) {
  if (!stdinTTY || !stdoutTTY) return 'only a key pressed in the review pane posts a review (no terminal here)'
  if (!env.HERDR_PLUGIN_ROOT) return 'only the review pane herdr opens (prefix+y) posts a review'
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return 'not from a Claude Code session: the owner reviews, not an agent'
  return ''
}

/** The owner's GitHub login on this machine: AGENT_KIT_REVIEW_OWNER, else `owner` in the config file's JSON. */
export function ownerLogin(env = {}, configText = '') {
  const fromEnv = String(env.AGENT_KIT_REVIEW_OWNER ?? '').trim()
  if (fromEnv) return fromEnv
  try {
    return String(JSON.parse(configText || '{}')?.owner ?? '').trim()
  } catch {
    return ''
  }
}

/** The one line the owner confirms before an approve: repo#n, title, head commit, as whom. */
export const confirmLine = (it, owner) =>
  `Approve ${it.slug ?? it.repo}#${it.number} "${it.title}" at ${String(it.head ?? '').slice(0, 7) || '(head unknown)'} on GitHub as ${owner || '(no owner set)'}? y / n`

/** The first line gh said on a failure (stderr, else stdout), or ''. */
const firstLine = (r) => String(r?.stderr || r?.stdout || '').trim().split('\n')[0]

/** The environment for gh as the owner: an agent's token (GH_TOKEN, GITHUB_TOKEN) never stands in for his. */
const without = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN'].includes(k)))

/**
 * Post one review. kind: approve, comment or changes. io: { run(args, env) → { status, stdout, stderr },
 * env, tty: { stdinTTY, stdoutTTY }, owner }. Answers { ok, line } or { ok: false, error }; never throws.
 */
export function postReview(it, kind, body = '', { run, env = {}, tty = {}, owner = '' } = {}) {
  const what = EVENTS[kind]
  if (!what) return { ok: false, error: `no such review: ${kind}` }
  const no = guard({ ...tty, env })
  if (no) return { ok: false, error: no }
  if (it?.kind !== 'pr' || !it.slug || !it.number) return { ok: false, error: 'only a GitHub PR row takes a review here' }
  if (!owner) return { ok: false, error: 'no owner set on this machine: AGENT_KIT_REVIEW_OWNER, or "owner" in ~/.config/agent-kit/review.json' }
  if (kind === 'approve' && !it.head) return { ok: false, error: 'its head commit is unknown: r reads the PR again' }
  const text = String(body ?? '').trim()
  if (what.body && !text) return { ok: false, error: 'nothing to post' }
  const base = without(env)
  const t = run(['auth', 'token', '-u', owner], base)
  const token = String(t?.stdout ?? '').trim()
  if (t?.status !== 0 || !token) return { ok: false, error: `no gh login for ${owner} on this machine (gh auth login, then gh auth status)` }
  const as = { ...base, GH_TOKEN: token }
  const who = run(['api', 'user', '--jq', '.login'], as)
  if (who?.status !== 0) return { ok: false, error: `GitHub did not answer: ${firstLine(who) || `gh exited ${who?.status ?? 'without a status'}`}` }
  if (String(who.stdout).trim().toLowerCase() !== owner.toLowerCase()) return { ok: false, error: `that token is ${String(who.stdout).trim()}'s, not ${owner}'s: nothing posted` }
  // The head he saw is the head he approves: a push since the pane read the PR is not in what he looked at.
  if (kind === 'approve') {
    const now = run(['api', `repos/${it.slug}/pulls/${it.number}`, '--jq', '.head.sha'], as)
    if (now?.status !== 0) return { ok: false, error: `GitHub did not answer: ${firstLine(now) || `gh exited ${now?.status ?? 'without a status'}`}` }
    const head = String(now.stdout).trim()
    if (head && head !== it.head) return { ok: false, error: `the head moved since you looked: you saw ${it.head.slice(0, 7)}, GitHub has ${head.slice(0, 7)} now. r reads it again, then a` }
  }
  const args = ['api', '-X', 'POST', `repos/${it.slug}/pulls/${it.number}/reviews`, '-f', `event=${what.event}`]
  if (it.head) args.push('-f', `commit_id=${it.head}`)
  if (text) args.push('-f', `body=${text}`)
  const r = run(args, as)
  if (r?.status !== 0) return { ok: false, error: `GitHub refused: ${firstLine(r) || `no message (gh exited ${r?.status ?? 'without a status'})`}` }
  return { ok: true, line: `${what.done} ${it.key} on GitHub as ${owner}.` }
}
