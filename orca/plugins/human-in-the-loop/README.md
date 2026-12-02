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

MB-681 adds the board's `You:` tasks and agent asks (`herdr-projects list --json`) as the Do group, Done
and feedback buttons, the status bar count, cached rows first, and `sshHost` (run the commands on the mini
from another Mac). Groups and ranking: the company repo's docs/orca.md, "Panels".

## Repos and refresh

With `repos` in the company's `orca` block (`agent-kit.config.json`), the panel and the status bar count show
those repos' PRs by default; the "All repos (+n)" button shows every repo. Empty `repos`: no filter. The
worker and an open panel read again every minute, and right after a Done or send back.
