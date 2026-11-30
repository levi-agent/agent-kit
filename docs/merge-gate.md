# Merge gate: the owner's approval across merges of the base branch

Some PRs merge only with the owner's GitHub approval: a CODEOWNERS path, a new runtime dependency, a repo
that needs every PR reviewed (README, "GitHub rows"; in Maelstrom its own `docs/merge-gate.md`). Until
2026-11-30 that approval counted only at the exact head commit. The board merges the base branch into a PR
that waits, to keep it mergeable, so the head moved and the gate asked him again: PRs 703, 742 and 762 each
needed 2 to 3 approvals of the same change.

## The rule

His approval at commit **A** holds at the head **B** when:

1. **A is an ancestor of B.** A rebase or a force-push voids it.
2. **Every commit after A is a merge from the base branch.** The commits in B that are neither in A nor on
   the base branch (`B ^A ^base`) are all merge commits. A commit with one parent there is work of the PR's
   own, also when a later merge hides it, and so is a merge of any branch that is not the base.
3. **The PR's own diff is the same at A and at B.** GitHub's three-dot compare `base...A` and `base...B`
   (merge-base to commit: the files and lines the PR changes) list the same files, each with the same status
   and old name and the same patch: every hunk with its `-`/`+` lines, its context lines and the function line
   of its header. A file GitHub shows without a patch (binary, too large, a mode change) counts as the same
   only with the same blob at head.
4. **Each hunk sits where main's own changes put it.** When main moved on between A's merge-base and B's, a
   fourth compare reads main's diff between the two. Each hunk's line in the file at A's merge-base, carried
   through main's exact edits of that file (lines main inserted or deleted above it), must be its line at B's
   merge-base, and main must have changed nothing inside the hunk. When the merge-base did not move, the line
   numbers must be the same. So line numbers move only as far as main's edits above them move them: a merge
   cannot put the approved change somewhere else, even between lines that read the same (repeated blocks in
   YAML, JSON, permission tables). A file main renamed or removed, or changed without a patch, voids it.

Anything else voids it, as before: a new commit, a conflict resolution or any edit inside a merge that changes
the PR's diff, a compare GitHub cuts (fewer commits listed than counted, 300 files or more). His latest
decisive review still decides: "changes requested" or a dismissal after the approval undoes it.

A conflict resolution that keeps the PR's diff exactly as approved keeps the approval. When main changed lines
within three lines of the PR's hunks, the context changes and the approval is voided; he approves again.

## Where it is applied

- `hooks/merge-gate-approval.mjs` is the check: `ownerApproval({ api, repo, pr, owner })` for a PR,
  `approvalCarries({ api, repo, base, approved, head })` for two commits, and a CLI:
  `node hooks/merge-gate-approval.mjs [HOST/]OWNER/REPO <pr> <owner login>` (exit 0 approved at head or
  carried, 1 not, 2 GitHub could not be read). It reads GitHub's REST API only (one PR, its reviews, three or four
  compares), so it runs in a hook, in a workflow that checks nothing out, and in the review list.
- **The review list** (`src/lib/waiting-prs.mjs`): an approval that carries lifts the gate reasons like one
  at the head, so a PR the board re-merged does not come back to him. When GitHub cannot answer, the PR waits.
- **A repo's own approval check** (Maelstrom: `scripts/lib/merge-gate.mjs` and the `new dependency` status
  of `scripts/lib/new-dependency.mjs`, which read `approvedAtHead` today) takes it over after the sync by
  calling `ownerApproval` from `vendor/agent-kit/hooks/merge-gate-approval.mjs` in place of the exact-head
  comparison. That change is the repo's, made in its sync PR.
- `hooks/merge-gate.sh` itself has no approval step: the kinds it gates (production data structure, prices
  and payments, a first public launch) the owner merges himself, so nothing there changes.
- **GitHub's own branch protection** is separate. With "dismiss stale pull request approvals when new
  commits are pushed" on, GitHub decides for itself whether a merge of the base dismisses his review
  (`reviewDecision` back to `REVIEW_REQUIRED`); this check does not lift that. Check that setting on the repo.

## Threat model

The question: can an agent get a change merged under an approval of something else, by putting it in or behind
a merge commit?

| Attempt | What stops it |
|---|---|
| A new commit after the approval | rule 2: a commit with one parent in `B ^A ^base` |
| A new commit, then a merge of main on top to hide it | rule 2: the hidden commit is still in `B ^A ^base` |
| An "evil merge": `git merge --no-commit main`, then an edit, committed as the merge | rule 3: the edit is in the PR's diff at B and not at A |
| A conflict resolution that changes what the PR does | rule 3 |
| A merge of another branch that is not on main | rule 2: that branch's commits are in `B ^A ^base` |
| A rebase or force-push onto a new history with the approved diff and one change more | rule 1, and rule 3 |
| Moving an approved line into another function inside a merge | rule 3: the context or the function line of the hunk differs |
| Moving an approved line inside a merge to another block with the same lines around it (deployer's `deploy:prod` to the viewer role in a roles file) | rule 4: the hunk is not where main's edits put it, also when main shifted the file meanwhile |
| Retargeting the PR to a branch that holds the change, merging it, retargeting back | the base is read when the gate runs: against main the change is a commit in `B ^A ^base` (rule 2) |
| A change that reached main by its own PR, then merged into this one | not a sneak: it is on main by its own gate, and it is outside this PR's diff (merge-base moved past it) |
| A PR so large GitHub cuts the compare | voided: what cannot be read in full does not carry |

**What it trusts:** the base branch itself (it assumes main takes no direct pushes, so whatever is on main got
there through its own gate), and GitHub's compare. The merge-base of B is a commit on main, and B's diff
from it is the approved diff, so B is "main as it is, plus what he approved".

**Limits.**
- The diff is compared as GitHub shows it: a patch. A mode change to a file the PR already patches (making
  an approved script executable inside a merge) does not show in GitHub's patch, so it would carry. A mode
  change to any other file adds a file to the diff and voids it.
- Positions are GitHub's diff alignment. Where lines repeat, the diff may align a change at either of two equal
  places only when both give the same file text, so no different content can hide there. An honest merge that
  GitHub aligns differently at B is voided (fail closed), and he approves again.
- It does not judge whether main's new code changes what the approved change means (main renames a function
  the PR calls). That is so for any approved PR the moment main moves, also without a merge; CI runs on B.
- It is a check in the agents' tools and the review list, not on GitHub's side. GitHub's own branch
  protection holds what it holds, independently.

## Tests

`test/merge-gate-approval.test.mjs` builds real git repos and plays GitHub's compare with git: kept across
a clean merge of main, two in a row, and main moving lines in the same file; voided by a new commit, a commit
hidden behind a merge, a merge of a side branch, an evil merge (an edit, a new file, a revert, a mode
change), a conflict resolution that changes the PR's diff or its context, a rebase, and a merge that moves the
approved line in a roles file to another role between the same lines (with main shifting the file and without);
kept when main shifts that file above the PR in a clean merge.
`test/waiting-prs.test.mjs` checks the review list: a carried approval leaves the list, and a new commit, a
changed diff or a GitHub error keeps the PR there.
