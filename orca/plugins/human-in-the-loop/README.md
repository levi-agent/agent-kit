# Human in the loop

The Orca sidebar panel that shows what waits for the owner (agent-kit `docs/orca.md`). Company values (owner, ref prefix, board, stage command) come from `~/.orca-hq/config.json`, written by `agent-kit orca install`.

- `src/worker.ts` runs on the Orca host (the mini). It reads two sources: agent-kit's review list
  (`node vendor/agent-kit/bin/agent-kit.mjs review list --json` in `repoPath`: herdr board specs and
  results, and PRs that wait for his GitHub approval) and Orca's own worktrees that ask for him
  (`src/orca-rows.ts`). It runs the actions: agent-kit's `approve` and `back` for board rows, a message to
  the worktree's agent for Orca rows.
- `src/panel.tsx` draws the groups, the memo, the links, a two-step approve and a send-back box.
  A result whose PR waits on GitHub shows "1. Approve on GitHub" (opens the PR's review page, he approves
  as himself) and keeps "2. Approve and merge" off until a Refresh shows GitHub has his approval. The
  plugin never posts a GitHub review.
- `src/config.ts`: the `COMPANY` object with neutral defaults, filled from the HQ config by `loadCompany` (settings still win).
- `src/stages.ts`, `src/log.ts`: the stage an ask unblocks (from `pnpm loop stages`) and the open/close log with the last-looked mark (MB-702); pure, tested in `src/lanes.test.ts`.
- `src/rows.ts`, `src/orca-rows.ts`: pure mapping from the sources to `Row`s (`src/protocol.ts`).

```sh
ORCA=/Applications/Orca.app/Contents/Resources/bin/orca
$ORCA plugin validate .
$ORCA plugin test .      # src/*.test.ts(x), Node with orca/testing
$ORCA plugin check .     # renders each scenario in src/panel.check.ts
$ORCA plugin shot . --scenario waiting --theme dark --width 440   # Orca's window must be hidden
$ORCA plugin install .   # needs the owner's approve: a code plugin (or: agent-kit orca install)
```

The kit's `scripts/gates.sh` runs test, check and validate for every plugin when the Orca CLI is on the machine.

## Designs

- 2026-12-02, MB-700, approved by Christoph with the product by stage grid leading: [Orca Human in the loop](https://claude.ai/artifact/GBicQuWtH12EXi5tUmmSKi)
  (private Design canvas, `docs/design-artifacts.md`). Three lanes with a count and the oldest wait
  (Approve or review, Do, Results), a card per lane, a product by stage grid and a 7 day by hour grid of
  his waits, one card opened with the decision memo first, sidebar (360 px) and full tab, dark and light,
  empty states. Colours are the tokens of the company's theme (`agent-kit orca theme`).
- The build needs three things the sources lack today: the stage an ask unblocks, a log of when an ask
  opened and was answered (the hour grid), and a "last looked" mark for the Results lane.

- 2026-12-03, KIT-31, waits for Christoph's pick of a variant: [Orca Human in the loop: handoff list](https://claude.ai/artifact/3mkxYZqEk8LfHsZ1rinZrr)
  (private Design canvas). A Linear-style list built on whose turn it is: Your turn (do, decide, approve),
  Agents working, Agents stuck (with what the CEO does about each), Handed back today. Every row has a
  handoff marker (who holds it, an arrow when it just changed hands); the views are tabs (Your turn, Agents,
  Results, All). Three list variants (A dense one-line rows, B two-line inbox, C next up and queue) and one
  detail view (the ask, numbered steps with links, Done / Answer / Open, Approve only where something can be
  approved, the handoff history), sidebar (360 px) and full tab, dark and light. It replaces the look of the
  MB-700 design and keeps its data model (the stage an ask unblocks, the wait log, last looked).
- Its build needs, beyond today's sources: who holds a task and when it changed hands (the handoff history),
  and the agents' own rows (working, stuck) with the CEO's plan per stuck task.
- The canvas is free HTML; a components panel cannot draw it as it stands. Three gaps to settle before the
  build (the canvas's last board, "For the build: the icons Orca can draw", maps each icon):
  - Icons: of the 25 Lucide icons in the design, 8 are in Orca's `IconName` list (56 names), 3 have a near
    match (`error`, `pause`, `remove`) and 14 are missing: hand (Do), circle-help (Decide), git-pull-request
    (Approve), arrow-right (the handoff arrow), user-round, timer, hourglass, git-merge, inbox,
    loader-circle, message-square, undo-2, arrow-left, corner-down-left. An icon fits only on a Button, an
    IconButton, a ListItem, a tree item, a Tab, a Callout and an EmptyState: not in a Badge, not in a
    Collapsible header, not free-standing. So a row gets one icon (its kind) and the handoff marker
    becomes letters with "→".
  - Keys (j/k, d, a, o): components panels get no key events today.
  - Rows: a ListItem with `onPress` cannot hold other controls, so variant B's button per row and links in
    a row need rows built from Row and Box, which take no icon.

MB-681 adds the board's `You:` tasks and agent asks (`herdr-projects list --json`) as the Do group, Done
and feedback buttons, the status bar count, cached rows first, and `sshHost` (run the commands on the mini
from another Mac). Groups and ranking: the company repo's docs/orca.md, "Panels".

## A board task that waits for him (KIT-30)

A You: task (title starts "You:", no agent on it) and an agent's ask (blocked, kind question, permission or auth)
are never approved here: agent-kit's review list holds them as `needs`, and the worker shows the board's own row
for them (it knows the agent and the description). Their card says only what he does:

- line 1, large: "You:" and one action, verb first, from the board's msg in the run rules' shape
  (`<minutes> min: <verb> <what>`, `rules/decision-memo.md`, "The ask line"), else the description's `Ask:` line,
  else the title;
- line 2, small: minutes, what it unblocks, how long it waits; the task, its repo and PR on the right;
- buttons: Open (the description's first link) and Done lead, Answer and Read the memo are quiet. A permission
  has Grant it in place of Done; an agent's question has Answer in its place.

An Orca worktree marked "Needs you: …" (run rules step 7) gets the same card; its Answer starts a fresh agent in
that worktree with his words.

Done: a You: task is reported done on the board and the CEO inbox gets a line; an agent hears "done, carry on"
(a permission: "Yes, go ahead."). Answer: a You: task gets his words appended to its description
(`herdr-projects describe`) and the CEO inbox a line; an agent gets them with `herdr-projects tell`.

## Repos and refresh

With `repos` in the company's `orca` block (`agent-kit.config.json`), the panel and the status bar count show
those repos' PRs by default; the "All repos (+n)" button shows every repo. Empty `repos`: no filter. The
worker and an open panel read again every minute, and right after a Done or send back.
