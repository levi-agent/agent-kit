# Human in the loop

The Orca sidebar panel that shows what waits for the owner (agent-kit `docs/orca.md`). Company values (owner, ref prefix, board, stage command, the CEO) come from `~/.orca-hq/config.json`, written by `agent-kit orca install` on the Orca host (the mini). Another Mac reads the mini's copy over ssh ("On a MacBook" below), and one MacBook can show several companies, one at a time ("Two companies on one MacBook"). A panel shows one company's repos only ("One company's repos" at the end).

## On a MacBook

Install the plugin from the catalog, set two settings, nothing else: no checkout, no `agent-kit` command, no
config file.

1. `orca plugin catalog add biering/agent-kit` and `orca plugin install biering.human-in-the-loop` (each
   asks once: run it again with `--approve <fingerprint>` as printed). Git needs credentials for the
   private kit repository: `gh auth setup-git`.
2. Orca, Settings, Plugins, Human in the loop: "Run on another Mac over ssh" (`sshHost`) = the mini's ssh
   name (`user@mini` over Tailscale, key login) and "Company checkout" (`repoPath`) = the checkout's path on
   the mini.

Every command then runs on the mini over ssh, and the worker reads the mini's HQ config the same way
(`cat ~/.orca-hq/config.json`), at most every 5 minutes. It keeps the last copy in plugin storage (`hq`) and
uses it while the mini cannot be reached, trying again after a minute. Order, last wins: neutral defaults,
a local `~/.orca-hq/config.json` if one is there, the mini's HQ config, the plugin settings. `sshHost` comes
only from this Mac (a setting or its own file). Orca updates the plugin itself (startup and every 6 hours),
and a new field in the mini's config (the `ceo` block) arrives within 5 minutes, so the MacBook needs no
command to stay current. The theme's amber and blue come the same way (the HQ config's `tones`); the theme
itself is a catalog plugin too (`biering.<company>-theme`, agent-kit `docs/orca.md`).

## Two companies on one MacBook (KIT-35)

One Orca app paired with two minis (Maelstrom's and Leverage's) sets one setting, "Companies" (`companies`): one
company per line or between semicolons, `Name | ssh host | checkout path` (the path may be left out: the host's
HQ config names it), for example

    Maelstrom | lucy@maelstrom-mini; Leverage | chris@leverage-mini

or the same as JSON (`[{"name": "Maelstrom", "sshHost": "lucy@maelstrom-mini", "repoPath": "…"}]`). The panel
then shows one company at a time with a switcher at the top (Maelstrom | Leverage); the pick is kept in plugin
storage, so this Orca opens on it next time. Each company is read from its own host's HQ config only (nothing of
another company is left over: neutral values, then its config), keeps its own rows, wait log, last-looked mark
and copy of its host's config (storage keys `<key>:last`, `<key>:hq`, …), and is read only while it is shown.
A read of the company shown before a switch is dropped. The status bar count is the shown company's, with its
name. A company without an ssh host is this Mac (its own `~/.orca-hq/config.json`). With a list, the
single-company fields (sshHost, repoPath, boardPath, …) do not apply; without one (a mini, or a MacBook paired with
one mini) they work as before, with no switcher and the storage keys of before. Moving from those to a list, the
company whose ssh host the panel read before takes over its wait log, last-looked mark and last read, once.

## How it is built

- `src/worker.ts` runs on the Orca host (the mini). It reads two sources: agent-kit's review list
  (`node vendor/agent-kit/bin/agent-kit.mjs review list --json` in `repoPath`: herdr board specs and
  results, and PRs that wait for his GitHub approval) and Orca's own worktrees that ask for him
  (`src/orca-rows.ts`). It runs the actions: agent-kit's `approve` and `back` for board rows, a message to
  the worktree's agent for Orca rows.
- `panel/index.html` and `panel/panel.css` are the panel: Orca's frame panel (`ui: "html"`) with our own
  HTML, the handoff list of KIT-31's variant C. `src/frame.ts` is its script (Orca transpiles it as the
  frame loads it, no build step): it draws `src/render.ts` (pure HTML strings) from `src/view.ts` (what
  is shown and what a key means) and runs `src/app.ts` (state, buttons, keys, the calls to the worker).
  `src/md.ts` turns a memo into the panel's HTML, `src/icons.ts` holds the 25 Lucide icons inline
  (`THIRD_PARTY.md`). A result whose PR waits on GitHub shows "1. Approve on GitHub" (opens the PR's
  changed files, he approves as himself) and keeps "2. Approve and merge" off until a Refresh shows GitHub
  has his approval. The plugin never posts a GitHub review.
- `src/facts.ts`, `src/handoff.ts`: who holds a task and how it got there ("Whose turn it is" below).
- `src/config.ts`: the `COMPANY` object with neutral defaults, filled from the HQ config (this Mac's file and, with `sshHost`, the host's: `mergeHq`); settings still win. `companiesOf` reads the companies list. `src/hq.test.ts` tests the host read, `src/company.test.ts` the company scope and the switcher.
- `src/stages.ts`, `src/log.ts`: the stage an ask unblocks (from `pnpm loop stages`) and the open/close log with the last-looked mark (MB-702); pure, tested in `src/lanes.test.ts`.
- `src/fixtures.ts`: a busy and an empty day at a made-up company, for the tests and the panel shots.
- `src/rows.ts`, `src/orca-rows.ts`: pure mapping from the sources to `Row`s (`src/protocol.ts`).

```sh
ORCA=/Applications/Orca.app/Contents/Resources/bin/orca
$ORCA plugin validate .
$ORCA plugin test .      # src/*.test.ts, Node with orca/testing
$ORCA plugin check .     # the manifest; a frame panel has no scenarios to render
$ORCA plugin dev load .  # a development copy beside the installed one; `dev unload` when done
$ORCA plugin shot local.human-in-the-loop --theme dark --width 380   # the live panel; --theme needs Orca's window hidden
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

- 2026-12-03, KIT-31, Christoph picked variant C ("Next up and queue"), built in KIT-32 (0.10.0): [Orca Human in the loop: handoff list](https://claude.ai/artifact/3mkxYZqEk8LfHsZ1rinZrr)
  (private Design canvas). A Linear-style list built on whose turn it is: Your turn (do, decide, approve),
  Agents working, Agents stuck (with what the CEO does about each), Handed back today. Every row has a
  handoff marker (who holds it, an arrow when it just changed hands); the views are tabs (Your turn, Agents,
  Results, All). Three list variants (A dense one-line rows, B two-line inbox, C next up and queue) and one
  detail view (the ask, numbered steps with links, Done / Answer / Open, Approve only where something can be
  approved, the handoff history), sidebar (360 px) and full tab, dark and light. It replaces the look of the
  MB-700 design and keeps its data model (the stage an ask unblocks, the wait log, last looked).
- KIT-32 builds it as Orca's frame panel with our own HTML, not the components UI: a components panel
  can draw 8 of the design's 25 Lucide icons, takes no key events and cannot hold a control inside a row.
  As a frame it has all 25 icons, the handoff arrow and the keys.

MB-681 adds the board's `You:` tasks and agent asks (`herdr-projects list --json`) as the Do group, Done
and feedback buttons, the status bar count, cached rows first, and `sshHost` (run the commands on the mini
from another Mac). Groups and ranking: the company repo's docs/orca.md, "Panels".

## The handoff list (KIT-32)

One list of whose turn every task is. Four views (tabs): **Your turn**, **Agents**, **Results**, **All**. The
sidebar opens on Your turn with the agents' sections as one-line headers (a press opens one); a tab of 900 px
or more opens on All and splits into his column and the agents' column. A row never grows wider than its
column: a long title is cut first, and what a column has no room for stays in the row's detail (in the
agents' column of the split view that is the model and why a task is stuck; a column of 1000 px or more, the
Agents view in a wide tab, also shows what an agent is doing and the CEO's plan in words). The id column
is as wide as the longest id on screen.

- **Your turn**: the first task in the ranking stands in full as "Next for you" with its buttons; the rest
  are one line each (who handed it over, id, kind: do, decide or approve, the action verb first, minutes,
  PR, review verdict, product, how long it waits; amber from 7 days).
- **Agents working**: the board's working tasks and Orca worktrees whose agent works, with the agent's own
  progress line, a bar only where it reported a percentage, and the model.
- **Agents stuck**: failed, stopped at a limit, waiting behind another task, or waiting at a prompt in Orca,
  each with what the CEO does about it.
- **Handed back today**: what agents finished since midnight, as the board says it ended: merged (its PR),
  "No change needed.", or closed with words (replaced, superseded). Mark seen clears the Results count.
- A press on a row opens its detail: the ask, the memo or his steps (a numbered list becomes steps, links
  open outside Orca), the buttons, the answer box, the handoff history and the links. Beside the list in a
  wide panel, in its place in the sidebar.

Keys (outside a text box): `j` and `k` or the arrows move, `Enter` opens the row, `Esc` goes back,
`d` is Done (pressed twice: it asks once more; on a one-line row the question, "Yes, mark done" and
Cancel, shows under the row, and so does the board's answer when a Done fails), `a` puts the cursor in the answer box (Answer, or Send
back on a result), `o` opens the row's links, `Cmd+Enter` in the box sends it. Approve has no key and asks
once more.

Every action of the earlier panel is here: Done / Grant it, Answer, Approve (spec, design, result; the
GitHub step first where a PR needs his own approval), Send back, Open, Refresh, Mark seen. (All repos went in
KIT-35: a panel holds its company's repos only.)

Colours are Orca's own: a frame gets the active theme as `--orca-*` variables and a `light` or `dark`
class, so the panel follows Orca's theme live. Amber and blue are not among those variables: the worker
reads them from the company's HQ config (`tones`, from its `orca.theme`; over ssh on a MacBook), else from a
theme agent-kit built on this Mac (`~/.orca-hq/theme/plugin/themes/`, the chart tokens), and `panel.css` holds
the kit's neutral defaults (never a company's colours) for a Mac without either.

Limits: the panel is for the desktop app. Orca's browser clients (`orca serve`) load a frame as one
sandboxed document without files beside it, so the panel does not load there. `o` and the link buttons
need Orca's `shell.openExternal`, which asks once per new web host.

## Whose turn it is

Nothing is guessed: a time, a plan or a percentage that no source states is left out.

| Shown | From |
| --- | --- |
| His rows | as before: agent-kit's review list, the board's You: tasks and asks, Orca worktrees marked "Needs you" |
| Who handed him a row | a You: task: the CEO; anything else: an agent. Both parties show for 24 hours, then only who holds it |
| Agents working, stuck | `herdr-projects list --json` (state and stage) and `orca worktree ps --json` (the agent's state per worktree; not the main checkouts, the CEO's worktree or a board task's worktree) |
| Since when, the model, progress | the board's `task.json` per task, read in one run of `src/facts.ts`'s script on the Orca host (over ssh from another Mac) |
| Handoff history | the task's start, what was said to its agent (`said-by.jsonl`), its reviews, the board's lines about it in `ceo-inbox.jsonl`, his own Done and Answer from this panel, and the wait log (when an ask came onto his list and left it) |
| The CEO's plan for a stuck task | waits behind another task: the board's rule ("Starts by itself once MB-587 is done"); else the CEO's last words to its agent since it got stuck; else "CEO looks at it", with the day the board told the CEO, in amber after 12 hours |
| Minutes | the ask in the run rules' shape (`<minutes> min: <verb> <what>`, KIT-30). A row without minutes shows none, and the section's sum says how many rows it covers |

Two rules stand in for what the board does not record:

- **Who said a line to an agent.** The board keeps that a line was typed in, not by whom. A line signed
  with the owner's name ("Christoph: …", as this panel signs his answers) is his; one signed "CEO" is the
  CEO's; an unsigned one counts as the CEO's on a board with a CEO inbox, else as his.
- **Who an ask went to.** The CEO inbox is the board telling the CEO. An ask counts as his when the task
  holds it now, or when the wait log had it on his list at that time; else it went to the CEO.

The HQ config's `ceo` block (`agent-kit orca install` writes it from `orca.ceo`) names the CEO for its
marker and keeps its worktree out of the agents' rows.

## A board task that waits for him (KIT-30)

A You: task (title starts "You:", no agent on it) and an agent's ask (blocked, kind question, permission or auth)
are never approved here: agent-kit's review list holds them as `needs`, and the worker shows the board's own row
for them (it knows the agent and the description). Their row says only what he does:

- the line: one action, verb first, from the board's msg in the run rules' shape
  (`<minutes> min: <verb> <what>`, `rules/decision-memo.md`, "The ask line"), else the description's `Ask:` line,
  else the title;
- beside it: the minutes when stated, what it unblocks, how long it waits; the task and its PR;
- buttons: Open (the description's links, all in one press) and Done lead, Answer is quiet. A permission
  has Grant it in place of Done; an agent's question has Answer in its place. In the detail, where he has
  read the steps, Done leads.

An Orca worktree marked "Needs you: …" (run rules step 7) gets the same row; its Answer starts a fresh agent in
that worktree with his words.

Done: a You: task is reported done on the board and the CEO inbox gets a line; an agent hears "done, carry on"
(a permission: "Yes, go ahead."). Answer: a You: task gets his words appended to its description
(`herdr-projects describe`) and the CEO inbox a line; an agent gets them with `herdr-projects tell`.

## One company's repos, and refresh (KIT-35)

`repos` in the company's `orca` block (`agent-kit.config.json`, so the HQ config) is the company: the panel reads and
shows those repos only. GitHub is asked about no other repo (`agent-kit review list --repos a,b`), and the board's
tasks, Orca's worktrees and agents of another repo are left out, so a board or an Orca host that also holds
another company's repo shows none of it, warns about none of it and spends no read on it. An error of another
repo from an older agent-kit is dropped too. "Only the first 100 files were read" (gh cut a PR's file list) is a
quiet line in that PR's detail, never the warning over the list. Empty `repos`: every repo. The worker and an
open panel read again every minute, and right after a Done or send back.
