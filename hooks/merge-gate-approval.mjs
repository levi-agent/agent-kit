#!/usr/bin/env node
/**
 * Does the owner's GitHub approval still hold at the PR's head? (docs/merge-gate.md)
 *
 * His approval is given at a commit A. It holds at the head B when B is A, or when it carries:
 *   1. A is an ancestor of B (no force-push, no rebase);
 *   2. every commit after A that is not on the base branch is a merge commit: B ^A ^base holds no commit with
 *      one parent, so all new work came from the base branch (each merge's other side is on base, or is itself
 *      such a merge);
 *   3. the PR's own diff (merge-base..head, as GitHub's three-dot compare shows it) is the same at A and at B:
 *      the same files, the same status and old name, and the same patch, hunk by hunk with its context lines
 *      and the function line of its header;
 *   4. each hunk sits where main's own changes put it: its line in the file at A's merge-base, carried through
 *      main's diff from A's merge-base to B's (a fourth compare), is its line at B's merge-base, and main changed
 *      nothing inside the hunk. Line numbers move only as far as main's edits above them move them, so a merge
 *      cannot move an approved line to another place with the same lines around it.
 * Anything else voids it, as before: a new commit of the PR's own, a conflict resolution or an "evil merge" that
 * changes the PR's diff, a rebase, a diff GitHub does not show in full (a file without a patch whose content
 * changed, a compare listing fewer commits than it counts (GitHub lists 250), 300 files or more).
 *
 * The base is read at check time (`base.ref` of the PR), so a PR retargeted to a branch that holds a change
 * and back again is judged against its base of the moment, and the change shows as a commit of its own.
 *
 * `api(path)` answers GitHub's REST JSON for `repos/…` paths; it may answer a value or a promise.
 *
 *   node hooks/merge-gate-approval.mjs [HOST/]OWNER/REPO <pr> <owner login>
 *     exit 0: approved at head or carried; 1: not approved (reason on stderr); 2: GitHub could not be read.
 */
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** A compare lists at most 300 files: at that count the diff may be cut, so it voids. Commits: `total_commits`. */
const FILE_CAP = 300

/** A patch without its hunks' line numbers: `@@ -12,7 +14,8 @@ fn` → `@@ fn`. Context and +/- lines stay. */
export function normalizePatch(patch = '') {
  return String(patch)
    .split('\n')
    .map((l) => l.replace(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/, '@@'))
    .join('\n')
}

/** The hunks of a unified patch: [{ s, l, t, m }] from `@@ -s,l +t,m @@` (a missing count is 1). */
export function hunks(patch = '') {
  const out = []
  for (const line of String(patch).split('\n')) {
    const h = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)
    if (h) out.push({ s: +h[1], l: h[2] == null ? 1 : +h[2], t: +h[3], m: h[4] == null ? 1 : +h[4] })
  }
  return out
}

/**
 * The exact edits of a patch, context left out: [{ s, l, m }], l old lines from line s replaced by m new ones;
 * l = 0 is an insertion after line s.
 */
export function edits(patch = '') {
  const out = []
  let o = 0
  let run = null
  const close = () => {
    if (run) out.push(run.l ? run : { ...run, s: run.s - 1 })
    run = null
  }
  for (const line of String(patch).split('\n')) {
    const h = line.match(/^@@ -(\d+)(?:,(\d+))? /)
    if (h) {
      close()
      o = h[2] === '0' ? +h[1] + 1 : +h[1]
      continue
    }
    if (line.startsWith('-')) {
      run ??= { s: o, l: 0, m: 0 }
      run.l++
      o++
    } else if (line.startsWith('+')) {
      run ??= { s: o, l: 0, m: 0 }
      run.m++
    } else if (line.startsWith('\\')) {
      continue
    } else {
      close()
      o++
    }
  }
  close()
  return out
}

/**
 * Where old lines [s, s+l) (l = 0: the point just after line s) land after `changes` (edits() of main's diff of that file),
 * or null when an edit touches them or sits inside them.
 */
export function moveThrough(s, l, changes = []) {
  let offset = 0
  for (const e of changes) {
    const delta = e.m - e.l
    if (l > 0 && e.l > 0) {
      if (e.s + e.l <= s) offset += delta // wholly above
      else if (e.s >= s + l) continue // wholly below
      else return null
    } else if (l > 0) {
      // main inserts after its line e.s
      if (e.s < s) offset += delta
      else if (e.s >= s + l - 1) continue // after the hunk's last line or below: the hunk keeps its place
      else return null
    } else if (e.l > 0) {
      if (e.s + e.l - 1 <= s) offset += delta
      else if (e.s > s) continue
      else return null
    } else {
      if (e.s < s) offset += delta
      else if (e.s > s) continue
      else return null
    }
  }
  return s + offset
}

/**
 * { same, why } for rule 4: every hunk of each file of the PR's diff at B sits where main's diff from A's merge-base
 * to B's (`mainFiles`, a compare's files; [] when the merge-base did not move) puts the hunk of A.
 */
export function samePlace(filesA = [], filesB = [], mainFiles = []) {
  const byB = new Map(filesB.map((f) => [f.filename, f]))
  const main = new Map(mainFiles.map((f) => [f.previous_filename ?? f.filename, f]))
  for (const a of filesA) {
    const b = byB.get(a.filename)
    if (a.patch == null || !b) continue // compared by blob (rule 3)
    const old = a.previous_filename ?? a.filename
    const m = a.status === 'added' ? null : main.get(old)
    if (m && (m.status === 'renamed' || m.status === 'removed' || m.filename !== old)) return { same: false, why: `main moved or removed ${old} since the approval` }
    if (m && m.patch == null) return { same: false, why: `main changed ${old} in a way GitHub shows no patch for` }
    const moves = m ? edits(m.patch) : []
    const ha = hunks(a.patch)
    const hb = hunks(b.patch)
    if (ha.length !== hb.length) return { same: false, why: `the PR's change to ${a.filename} is not the one approved` }
    for (let i = 0; i < ha.length; i++) {
      const at = a.status === 'added' ? ha[i].s : moveThrough(ha[i].s, ha[i].l, moves)
      if (at == null) return { same: false, why: `main changed lines inside the PR's change to ${a.filename}` }
      if (at !== hb[i].s || ha[i].t - ha[i].s !== hb[i].t - hb[i].s) return { same: false, why: `the PR's change to ${a.filename} moved to another place (line ${hb[i].s}, not ${at})` }
    }
  }
  return { same: true, why: '' }
}

/** One file of a compare as the text that must match: name, status, old name, then the patch (or the blob). */
function fileKey(f) {
  const head = [f.status, f.previous_filename ?? '', f.filename].join('\t')
  // No patch (binary, too large, a mode change): only the very same content at head counts as the same change.
  return f.patch == null ? `${head}\nblob ${f.sha ?? '?'}` : `${head}\n${normalizePatch(f.patch)}`
}

/** { same, why } for two compares' file lists: is the PR's diff the same? */
export function sameDiff(filesA = [], filesB = []) {
  const map = (fs) => new Map(fs.map((f) => [f.filename, fileKey(f)]))
  const a = map(filesA)
  const b = map(filesB)
  for (const name of new Set([...a.keys(), ...b.keys()])) {
    if (!a.has(name)) return { same: false, why: `${name} is new in the PR's diff` }
    if (!b.has(name)) return { same: false, why: `${name} left the PR's diff` }
    if (a.get(name) !== b.get(name)) return { same: false, why: `the PR's change to ${name} is not the one approved` }
  }
  return { same: true, why: '' }
}

/** { ok, why } for the commits after A that are not on base (B ^A ^base): each must be a merge. */
export function onlyMerges(commits = []) {
  const own = commits.filter((c) => (c.parents ?? []).length < 2)
  if (own.length) return { ok: false, why: `commit ${String(own[0].sha).slice(0, 7)} after the approval is not a merge from the base branch` }
  return { ok: true, why: '' }
}

/**
 * Judge from the compares (all GitHub's `compare/X...Y` answers):
 *   between: compare A...B; atA: compare base...A; atB: compare base...B;
 *   main: compare mergeBase(A)...mergeBase(B), or null when the two merge-bases are one commit.
 * Answers { carried, why }.
 */
export function judgeCarry({ between, atA, atB, main = null }) {
  if (between?.status !== 'ahead') return { carried: false, why: `the head does not build on the approved commit (${between?.status ?? 'unknown'}): a rebase or force-push` }
  for (const [c, name] of [[atA, 'approved commit'], [atB, 'head']]) {
    if ((c.commits ?? []).length < (c.total_commits ?? 0)) return { carried: false, why: `too many commits at the ${name} to tell where they come from` }
    if ((c.files ?? []).length >= FILE_CAP) return { carried: false, why: `too many files at the ${name} to compare the diff` }
  }
  const before = new Set((atA.commits ?? []).map((c) => c.sha))
  const merges = onlyMerges((atB.commits ?? []).filter((c) => !before.has(c.sha)))
  if (!merges.ok) return { carried: false, why: merges.why }
  const diff = sameDiff(atA.files, atB.files)
  if (!diff.same) return { carried: false, why: diff.why }
  const mbA = atA.merge_base_commit?.sha
  const mbB = atB.merge_base_commit?.sha
  if (!mbA || !mbB) return { carried: false, why: 'GitHub did not name the merge-bases' }
  if (mbA !== mbB) {
    if (!main) return { carried: false, why: "main's changes since the approval were not read" }
    if (main.status !== 'ahead') return { carried: false, why: `main does not build on the approval's merge-base (${main.status ?? 'unknown'})` }
    if ((main.files ?? []).length >= FILE_CAP) return { carried: false, why: 'main changed too many files since the approval to place the PR in them' }
  }
  const place = samePlace(atA.files, atB.files, mbA === mbB ? [] : main.files)
  if (!place.same) return { carried: false, why: place.why }
  return { carried: true, why: '' }
}

/** Does an approval at `approved` carry to `head` on `base`? Answers { carried, why }; throws when GitHub fails. */
export async function approvalCarries({ api, repo, base, approved, head }) {
  if (approved === head) return { carried: true, why: '' }
  const cmp = (x, y) => api(`repos/${repo}/compare/${encodeURIComponent(x)}...${encodeURIComponent(y)}`)
  const [between, atA, atB] = await Promise.all([cmp(approved, head), cmp(base, approved), cmp(base, head)])
  const mbA = atA.merge_base_commit?.sha
  const mbB = atB.merge_base_commit?.sha
  const main = mbA && mbB && mbA !== mbB && between?.status === 'ahead' ? await cmp(mbA, mbB) : null
  return judgeCarry({ between, atA, atB, main })
}

/** The owner's latest decisive review (APPROVED, CHANGES_REQUESTED, DISMISSED; comments aside) as { state, commit }. */
export function latestVerdict(reviews = [], owner) {
  const who = String(owner ?? '').toLowerCase()
  const last = reviews
    .filter((r) => ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state))
    .filter((r) => String(r.user?.login ?? '').toLowerCase() === who)
    .sort((a, b) => String(a.submitted_at ?? '').localeCompare(String(b.submitted_at ?? '')))
    .at(-1)
  return last ? { state: last.state, commit: last.commit_id } : null
}

/**
 * The owner's approval of a PR at its head: { approved, head, at, carried, why }.
 * `at` is the commit he approved; `carried` is true when that is not the head but holds there (above).
 */
export async function ownerApproval({ api, repo, pr, owner }) {
  const info = await api(`repos/${repo}/pulls/${pr}`)
  const head = info.head.sha
  const reviews = []
  for (let page = 1; ; page++) {
    const batch = await api(`repos/${repo}/pulls/${pr}/reviews?per_page=100&page=${page}`)
    reviews.push(...batch)
    if (batch.length < 100) break
  }
  const v = latestVerdict(reviews, owner)
  if (!v) return { approved: false, head, at: null, carried: false, why: `${owner} has not approved it` }
  if (v.state !== 'APPROVED') return { approved: false, head, at: null, carried: false, why: `${owner}'s latest review is ${v.state.toLowerCase().replace('_', ' ')}` }
  if (v.commit === head) return { approved: true, head, at: head, carried: false, why: `approved by ${owner} at head ${head}` }
  const c = await approvalCarries({ api, repo, base: info.base.ref, approved: v.commit, head })
  if (c.carried) return { approved: true, head, at: v.commit, carried: true, why: `approved by ${owner} at ${v.commit.slice(0, 7)}; since then only merges from ${info.base.ref}, the PR's diff unchanged` }
  return { approved: false, head, at: v.commit, carried: false, why: `${owner} approved ${v.commit.slice(0, 7)}, not head ${head.slice(0, 7)}: ${c.why}` }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [slug, pr, owner] = process.argv.slice(2)
  if (!slug || !/^\d+$/.test(pr ?? '') || !owner) {
    console.error('usage: node hooks/merge-gate-approval.mjs [HOST/]OWNER/REPO <pr number> <owner login>')
    process.exit(2)
  }
  const parts = slug.split('/')
  const host = parts.length > 2 ? ['--hostname', parts[0]] : []
  const repo = parts.slice(-2).join('/')
  const api = (path) => JSON.parse(execFileSync('gh', ['api', ...host, path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }))
  ownerApproval({ api, repo, pr, owner }).then(
    (r) => {
      console.error(r.why)
      process.exit(r.approved ? 0 : 1)
    },
    (e) => {
      console.error(`could not read ${slug}#${pr} from GitHub: ${String(e.stderr || e.message).trim().split('\n')[0]}`)
      process.exit(2)
    },
  )
}
