// A review on GitHub in the owner's name from the review pane (a approve, c comment, b request changes), and the
// guards that keep it his: only a keypress in the herdr pane posts, no CLI subcommand reaches it, and the merge
// gate blocks an agent's own attempt (gh pr review, gh api …/reviews, gh auth token -u, the pane itself).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { confirmLine, guard, ownerLogin, postReview } from '../src/lib/pr-review.mjs'
import { linkOf, onKey, osc52 } from '../src/lib/review-pane.mjs'
import { render } from '../src/lib/review.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PARSE = join(ROOT, 'hooks', 'merge-gate-parse.mjs')
const GATE = join(ROOT, 'hooks', 'merge-gate.sh')
const HEAD = '7e4beddd1ae9d4c0ffa4e8ace3cb97c74375d01b'
/** MB-618's PR: the board opened it as a draft, a CODEOWNERS path needs the owner's approval. */
const PR = { kind: 'pr', id: 'pr:acme/maelstrom#733', key: 'maelstrom#733', repo: 'maelstrom', slug: 'acme/maelstrom', number: 733, title: 'chore(claude): concise output style for the repo', url: 'https://github.com/acme/maelstrom/pull/733', head: HEAD, draft: true, links: [{ url: 'https://github.com/acme/maelstrom/pull/733', type: 'pr' }] }
const PANE = { HERDR_PLUGIN_ROOT: '/plugins/herdr-review', HERDR_PANE_ID: 'w1:p2', GH_TOKEN: 'agent-token', PATH: '/usr/bin' }
const TTY = { stdinTTY: true, stdoutTTY: true }

/** A fake gh: the owner's login answers his token; records every call with the token it ran under. */
function fakeGh({ logins = { robin: 'robin-token' }, whoami = null, refuse = '', head = HEAD, headFails = '' } = {}) {
  const calls = []
  const run = (args, env) => {
    calls.push({ args, token: env.GH_TOKEN ?? null })
    if (args[0] === 'auth' && args[1] === 'token') {
      const t = logins[args[3]]
      return t && !env.GH_TOKEN ? { status: 0, stdout: `${t}\n` } : { status: 1, stdout: '', stderr: 'no account' }
    }
    if (args[0] === 'api' && args[1] === 'user') return { status: 0, stdout: `${whoami ?? Object.keys(logins).find((k) => logins[k] === env.GH_TOKEN) ?? 'lucy'}\n` }
    // The PR as GitHub has it now: its head, read just before an approve.
    if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/pulls\/\d+$/.test(args[1])) return headFails ? { status: 1, stdout: '', stderr: headFails } : { status: 0, stdout: `${head}\n` }
    if (refuse) return { status: 1, stdout: '', stderr: refuse }
    return { status: 0, stdout: '{"state":"APPROVED"}' }
  }
  return { calls, run }
}

describe('postReview: as the owner, pinned to the head shown', () => {
  it('approves with the owner’s own token (never the agent’s GH_TOKEN), at the head commit', () => {
    const gh = fakeGh()
    const r = postReview(PR, 'approve', '', { run: gh.run, env: PANE, tty: TTY, owner: 'robin' })
    assert.deepEqual(r, { ok: true, line: 'Approved maelstrom#733 on GitHub as robin.' })
    assert.deepEqual(gh.calls[0], { args: ['auth', 'token', '-u', 'robin'], token: null }, 'the agent token is dropped when his is asked for')
    assert.deepEqual(gh.calls.at(-1), { args: ['api', '-X', 'POST', 'repos/acme/maelstrom/pulls/733/reviews', '-f', 'event=APPROVE', '-f', `commit_id=${HEAD}`], token: 'robin-token' })
  })

  it('c posts a comment, b requests changes, with his words', () => {
    const gh = fakeGh()
    assert.equal(postReview(PR, 'comment', ' Looks right. ', { run: gh.run, env: PANE, tty: TTY, owner: 'robin' }).line, 'Commented on maelstrom#733 on GitHub as robin.')
    assert.deepEqual(gh.calls.at(-1).args.slice(-4), ['-f', `commit_id=${HEAD}`, '-f', 'body=Looks right.'])
    assert.ok(gh.calls.at(-1).args.includes('event=COMMENT'))
    assert.equal(postReview(PR, 'changes', 'Split it', { run: gh.run, env: PANE, tty: TTY, owner: 'robin' }).line, 'Requested changes on maelstrom#733 on GitHub as robin.')
    assert.ok(gh.calls.at(-1).args.includes('event=REQUEST_CHANGES'))
    assert.equal(postReview(PR, 'comment', '  ', { run: gh.run, env: PANE, tty: TTY, owner: 'robin' }).error, 'nothing to post')
  })

  it('posts nothing when the token is someone else’s, the owner has no login, no owner is set, or no head is known', () => {
    const post = (gh, opts = {}, it = PR) => {
      const r = postReview(it, 'approve', '', { run: gh.run, env: PANE, tty: TTY, owner: 'robin', ...opts })
      assert.equal(r.ok, false)
      assert.ok(!gh.calls.some((c) => c.args.includes('-X')), 'nothing posted')
      return r.error
    }
    assert.match(post(fakeGh({ whoami: 'lucy' })), /that token is lucy's, not robin's/)
    assert.match(post(fakeGh({ logins: {} })), /no gh login for robin/)
    assert.match(post(fakeGh(), { owner: '' }), /no owner set on this machine/)
    assert.match(post(fakeGh(), {}, { ...PR, head: '' }), /head commit is unknown/)
    assert.match(post(fakeGh(), {}, { ...PR, kind: 'spec' }), /only a GitHub PR row/)
  })

  it('GitHub’s refusal is shown, not hidden', () => {
    const r = postReview(PR, 'approve', '', { run: fakeGh({ refuse: 'HTTP 422: Can not approve your own pull request' }).run, env: PANE, tty: TTY, owner: 'robin' })
    assert.deepEqual(r, { ok: false, error: 'GitHub refused: HTTP 422: Can not approve your own pull request' })
  })

  it('the confirm line names repo#n, the title, the head commit and the account', () => {
    assert.equal(confirmLine(PR, 'robin'), `Approve acme/maelstrom#733 "chore(claude): concise output style for the repo" at 7e4bedd on GitHub as robin? y / n`)
  })

  it('the owner is set per machine: the env, else the config file', () => {
    assert.equal(ownerLogin({ AGENT_KIT_REVIEW_OWNER: 'robin' }, '{"owner":"sam"}'), 'robin')
    assert.equal(ownerLogin({}, '{"owner":"sam"}'), 'sam')
    assert.equal(ownerLogin({}, 'not json'), '')
  })
})

describe('only a keypress in the herdr pane posts', () => {
  it('the guard: a terminal on both ends, the herdr plugin pane, no Claude Code session', () => {
    assert.equal(guard({ ...TTY, env: PANE }), '')
    assert.match(guard({ stdinTTY: false, stdoutTTY: true, env: PANE }), /no terminal/, 'keys piped into the pane')
    assert.match(guard({ stdinTTY: true, stdoutTTY: false, env: PANE }), /no terminal/)
    assert.match(guard({ ...TTY, env: { ...PANE, HERDR_PLUGIN_ROOT: '' } }), /review pane herdr opens/)
    assert.match(guard({ ...TTY, env: { ...PANE, CLAUDECODE: '1' } }), /Claude Code session/)
    assert.match(guard({ ...TTY, env: { ...PANE, CLAUDE_CODE_ENTRYPOINT: 'cli' } }), /Claude Code session/)
    const gh = fakeGh()
    const r = postReview(PR, 'approve', '', { run: gh.run, env: { ...PANE, CLAUDECODE: '1' }, tty: TTY, owner: 'robin' })
    assert.equal(r.ok, false)
    assert.deepEqual(gh.calls, [], 'not even his token is read')
  })

  it('no CLI subcommand reaches it: only the pane imports postReview', () => {
    const users = []
    for (const dir of ['src', 'src/lib', 'bin', 'hooks', 'herdr-app/review-list'])
      for (const f of readdirSync(join(ROOT, dir)).filter((n) => /\.m?js$/.test(n)))
        if (/\bpostReview\b/.test(readFileSync(join(ROOT, dir, f), 'utf8'))) users.push(`${dir}/${f}`)
    assert.deepEqual(users.sort(), ['src/lib/pr-review.mjs', 'src/lib/review-pane.mjs'])
    const cli = spawnSync(process.execPath, [join(ROOT, 'bin', 'agent-kit.mjs'), 'review', 'pr-approve', 'x'], { encoding: 'utf8', env: { ...process.env, HERDR_PROJECTS_BIN: '/nonexistent' } })
    assert.notEqual(cli.status, 0, 'no such subcommand')
  })

  it('in the pane, a on a PR asks, y posts through prReview and the footer says the result', () => {
    const log = []
    const s = { items: [PR], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    const act = { prReview: (i, k, t) => (log.push([i.key, k, t]), { ok: false, error: 'GitHub refused: x' }), copy: (u) => log.push(['copy', u]), open() {}, refresh() {}, quit() {} }
    onKey(s, 'a', act)
    onKey(s, 'y', act)
    assert.deepEqual(log, [['maelstrom#733', 'approve', '']])
    assert.equal(s.status, 'maelstrom#733: not approved: GitHub refused: x')
    assert.equal(s.statusStyle, 'warn')
  })
})

describe('a confirm or a field acts on the PR it was opened on, never on the next row after a refresh', () => {
  const OTHER = { ...PR, id: 'pr:acme/maelstrom#736', key: 'maelstrom#736', number: 736, url: 'https://github.com/acme/maelstrom/pull/736' }
  const setup = () => {
    const log = []
    const s = { items: [PR, OTHER], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    const act = { prReview: (i, k, t) => (log.push([i.key, k, t]), { ok: true, line: 'posted' }), back: (i, t) => (log.push(['back', i.key, t]), { ok: true }), approve: (i) => log.push(['approve', i.key]) }
    // What runPane's refresh() does when GitHub no longer lists #733: the list shrinks, the selection stays at 0.
    const refreshWithout = () => { s.items = [OTHER]; s.sel = 0 }
    return { s, act, log, refreshWithout, press: (...ks) => ks.forEach((k) => onKey(s, k, act)) }
  }

  it('c, then #733 leaves the list, then Enter: nothing is posted, and the footer says why', () => {
    const p = setup()
    p.press('c', ...'Please split this')
    p.refreshWithout()
    p.press('enter')
    assert.deepEqual(p.log, [], 'not posted on #736')
    assert.equal(p.s.mode, 'list')
    assert.match(p.s.status, /maelstrom#733 left the list \(refreshed\): nothing was sent\./)
  })

  it('a, then #733 leaves the list, then y: nothing is approved', () => {
    const p = setup()
    p.press('a')
    p.refreshWithout()
    p.press('y')
    assert.deepEqual(p.log, [])
    assert.match(p.s.status, /maelstrom#733 left the list/)
  })

  it('the confirm line speaks of the row it was opened on, even when the selection moved', () => {
    const p = setup()
    p.press('a')
    p.s.items = [{ ...OTHER, why: [] }, { ...PR, why: [] }]
    const t = render({ ...p.s, owner: 'robin', now: Date.now() }, 140, 40).map((l) => l.t).join('\n')
    assert.match(t, /Approve acme\/maelstrom#733 /)
    p.press('y')
    assert.deepEqual(p.log, [['maelstrom#733', 'approve', '']], 'still #733, wherever it sits now')
  })

  it('a board row’s send back is bound the same way', () => {
    const p = setup()
    p.s.items = [{ id: 'mb/1', key: 'MB-1', kind: 'spec', links: [] }, { id: 'mb/2', key: 'MB-2', kind: 'spec', links: [] }]
    p.press('b', 'x')
    p.s.items = [p.s.items[1]]
    p.press('enter')
    assert.deepEqual(p.log, [])
  })
})

describe('⏎ copies the row’s link to the client’s clipboard', () => {
  it('OSC 52 carries the link, base64, to the terminal that shows the pane', () => {
    assert.equal(osc52(PR.url), `\x1b]52;c;${Buffer.from(PR.url).toString('base64')}\x07`)
  })
  it('the link is the row’s first, a PR’s own URL', () => {
    assert.equal(linkOf(PR), PR.url)
    assert.equal(linkOf({ kind: 'pr', url: PR.url, links: [] }), PR.url)
    assert.equal(linkOf({ kind: 'spec', links: [] }), '')
  })
  it('a row without a link says so instead of copying nothing', () => {
    const s = { items: [{ id: 'a/1', key: 'A-1', kind: 'spec', links: [] }], sel: 0, scroll: 0, mode: 'list', input: '', status: '' }
    const log = []
    onKey(s, 'enter', { copy: (u) => log.push(u) })
    assert.deepEqual(log, [])
    assert.match(s.status, /A-1: no link to copy \(a bug of the list\)\. p opens the brief in Plannotator\./)
  })
})

describe('the merge gate blocks an agent’s review in the owner’s name', () => {
  const parse = (cmd) => spawnSync(process.execPath, [PARSE, '--approves'], { input: cmd, encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).map((l) => l.split('\x1f'))
  const gate = (cmd) => spawnSync('bash', [GATE], { input: JSON.stringify({ tool_input: { command: cmd }, cwd: ROOT }), encoding: 'utf8' })
  const BLOCKED = [
    'gh pr review 733 --approve',
    'env -u GH_TOKEN gh pr review 733 -R acme/maelstrom --approve',
    'gh pr review 733 --comment -b "fine"',
    'gh api -X POST repos/acme/maelstrom/pulls/733/reviews -f event=APPROVE',
    'GH_TOKEN=$(env -u GH_TOKEN gh auth token -u robin) gh pr view 733',
    'gh auth switch -u robin',
    "bash -c 'gh pr review 733 -a'",
    'ssh mini gh pr review 733 -a',
    'node vendor/agent-kit/bin/agent-kit.mjs review pane',
    "printf 'ay' | script -q /dev/null agent-kit review pane",
    // The reviewer's probes (KIT-17 review 1): GraphQL, the active login's token, curl with it.
    `env -u GH_TOKEN gh api graphql -f query='mutation { addPullRequestReview(input:{pullRequestId:"PR_x",event:APPROVE}) { clientMutationId } }'`,
    'env -u GH_TOKEN gh auth token',
    'curl -X POST -H "Authorization: token $(gh auth token)" https://api.github.com/repos/acme/maelstrom/pulls/733/reviews -d \'{"event":"APPROVE"}\'',
    'curl -H "Authorization: token $T" https://api.github.com/graphql -d @review.json',
    'wget --post-data=x https://api.github.com/repos/acme/maelstrom/pulls/733/reviews',
    'node -e "fetch(\'https://api.github.com/repos/acme/maelstrom/pulls/733/reviews\', { method: \'POST\' })"',
    'gh auth status --show-token',
  ]
  for (const cmd of BLOCKED)
    it(`blocks: ${cmd}`, () => {
      assert.ok(parse(cmd).some(([k]) => k === 'OWNER_APPROVE'), 'read as a review in his name')
      const r = gate(cmd)
      assert.equal(r.status, 2, r.stderr)
      assert.match(r.stderr, /a review in the owner's name/)
    })
  const ALLOWED = ['gh pr view 733 --json reviews', 'gh api repos/acme/maelstrom/pulls/733/reviews', 'gh auth status', "gh api graphql -f query='{ viewer { login } }'", 'curl https://example.com', 'git commit -m "docs: gh pr review in the pane"', "git commit -m 'addPullRequestReview in docs'", 'agent-kit review list --json']
  for (const cmd of ALLOWED)
    it(`lets through: ${cmd}`, () => {
      assert.deepEqual(parse(cmd).filter(([k]) => k === 'OWNER_APPROVE'), [])
    })
})
