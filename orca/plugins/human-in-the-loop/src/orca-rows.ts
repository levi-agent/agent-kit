// Orca's own tasks that wait for the owner, as panel rows. The run rules (the epilogue,
// step 7 and 8) mark such a worktree: status in-review with a comment "Spec: …" or "Result: …", or status
// todo with "Needs you: …"; the memo is the newest ~/.orca-hq/notes/<date>-<name>.md. Pure: the worker
// reads `orca worktree list`, `orca repo list` and the notes and passes them in.
import { COMPANY } from './config'
import type { Row } from './protocol'
import { actionOf, placeOf } from './rows'

type Json = Record<string, unknown>

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** Row ids of Orca tasks: `orca:<worktree path>`, so approve and back know where to send. */
export const ORCA_ID = 'orca:'

const KINDS: { prefix: string; kind: string; why: string }[] = [
  { prefix: 'Spec:', kind: 'spec', why: 'Spec to approve before the build (Orca)' },
  { prefix: 'Result:', kind: 'result', why: 'Result to ship (Orca)' },
  { prefix: 'Needs you:', kind: 'question', why: 'Needs your answer (Orca)' },
]

function kindOf(w: Json): { kind: string; why: string; line: string } | null {
  const comment = str(w.comment).trim()
  const status = str(w.workspaceStatus)
  for (const k of KINDS) {
    if (!comment.startsWith(k.prefix)) continue
    // A spec or result waits while in review; a question while todo. Anything else moved on.
    if (k.kind === 'question' ? status !== 'todo' : status !== 'in-review') return null
    return { kind: k.kind, why: k.why, line: comment.slice(k.prefix.length).trim() }
  }
  return null
}

/**
 * worktrees: `orca worktree list --json` result.worktrees; repos: `orca repo list --json` result.repos;
 * notes: memo text by worktree display name; prs: agent-kit's waiting PR rows, so a result whose PR also
 * waits for his GitHub approval gets the same GitHub-first step as a board result.
 */
export function orcaRows(
  worktrees: unknown,
  repos: unknown,
  notes: Record<string, { text: string; at: number }>,
  prs: Row[] = [],
): Row[] {
  const slugOf = new Map<string, string>()
  for (const r of Array.isArray(repos) ? (repos as Json[]) : []) {
    const key = str((r.gitRemoteIdentity as Json | undefined)?.canonicalKey)
    const m = /^github\.com\/([^/]+\/[^/]+)$/.exec(key)
    if (m) slugOf.set(str(r.id), m[1])
  }
  const out: Row[] = []
  for (const w of Array.isArray(worktrees) ? (worktrees as Json[]) : []) {
    if (!w || w.isMainWorktree || w.isArchived) continue
    const k = kindOf(w)
    const path = str(w.path)
    if (!k || !path) continue
    const name = str(w.displayName) || path.split('/').pop() || path
    const slug = slugOf.get(str(w.repoId)) ?? ''
    const pr = typeof w.linkedPR === 'number' && slug ? w.linkedPR : 0
    const prUrl = pr ? `https://github.com/${slug}/pull/${pr}` : ''
    const waiting = prUrl ? prs.find((p) => p.links.some((l) => l.url === prUrl)) : undefined
    const note = notes[name]
    // "Needs you: 5 min: raise the limit …" (the run rules' ask line): the card's "You: …" and its minutes.
    const ask = k.kind === 'question' ? actionOf(k.line, '', name, 'ask') : null
    out.push({
      id: `${ORCA_ID}${path}`,
      ref: pr ? `${name} #${pr}` : name,
      kind: k.kind,
      group: k.kind === 'result' ? 'approve' : 'decide',
      unblocks:
        k.kind === 'spec'
          ? placeOf('spec').unblocks
          : k.kind === 'result'
            ? placeOf('result').unblocks
            : 'Its agent goes on',
      rank: k.kind === 'spec' ? 100 : k.kind === 'result' ? 80 : 85,
      task: '',
      product: slug.split('/')[1] ?? '',
      repo: slug.split('/')[1] ?? '',
      line: k.line,
      ...(ask ?? {}),
      why: k.why,
      summary: note?.text ?? '',
      links: prUrl ? [{ url: prUrl, label: 'Pull request' }] : [],
      ci: '',
      at: note?.at || (typeof w.lastActivityAt === 'number' ? w.lastActivityAt : 0),
      // A question has no approve: his answer is the send back.
      canApprove: k.kind !== 'question',
      github: waiting ? { key: waiting.ref || waiting.id, url: prUrl } : null,
    })
  }
  return out
}

/** The decision, in words the worktree's next agent acts on (it starts fresh, so it says where to look). */
export function orcaPrompt(
  row: Pick<Row, 'kind' | 'ref'>,
  what: 'approve' | 'back',
  text = '',
): string {
  const rules =
    `Read your note in ~/.orca-hq/notes/ and the branch, then follow ${COMPANY.epilogue}.`
  if (what === 'back')
    return `${COMPANY.owner} sent this back (${row.ref}): ${text.trim()}\n\nDo what is asked, then hand it back the same way. ${rules}`
  if (row.kind === 'spec')
    return `${COMPANY.owner} approved the spec (${row.ref}): build it as specified. ${rules}`
  return `${COMPANY.owner} approved the result (${row.ref}): merge its PR now as "Merge: itself" (epilogue step 5: CI green, gates passed), then mark the worktree completed. ${rules}`
}
