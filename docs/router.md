# Event router: rules first, the CEO for exceptions

On 2 Dec 2026 the board sent the CEO 59 events (38 ready to approve, 17 needs you, 4 failed); 29 were repeats
and most got a mechanical answer. The router sits between the board's events and the CEO: rules handle the
routine, the owner's asks go to his Human in the loop panel, the CEO is woken for exceptions and gets a digest.

`agent-kit router …` is generic HQ logic (`src/lib/router.mjs` pure rules, `src/router.mjs` the CLI). A company
only configures it. It works with the herdr board today and with Orca (below).

## The rules

First rule that answers wins; each is a pure function with tests (`test/router.test.mjs`) and every decision is
logged with its rule and reason. A fact a rule needs and cannot read (GitHub down, no checks, files unknown) is
"unsure", and unsure goes to the CEO.

| # | When | Does |
|--:|---|---|
| 1 | the same task and state was handled and no commit, closing note or check changed since | **drop** |
| 3 | ready to approve, and user-facing (UI, landing, app screens, video, design), or a CODEOWNERS path, a new runtime dependency, an owner-kept path (data structure, prices), or the body asks for him | **no merge**: an Approve item for the owner (memo, media, and for gated PRs the three sentences; when missing the agent is asked once to have the gate-reviewer write them) |
| 2 | ready to approve, review Pass, CI green, nothing of rule 3, PR open | **merge** through the board (`herdr-projects approve`; `gh pr merge --squash` for a task the board does not know), after the merge gate agrees (below). A draft is marked ready first. Never `--anyway` |
| 4 | failed, or blocked, for a mechanical reason: review timeout, locked git index, failed push, conflict with main, a CI failure whose log shows infrastructure | **retry once** (`herdr-projects retry`, or a `tell` with the check log). The second failure of that task goes to the CEO |
| 5 | an agent needs you: a login, key, account, purchase or a step on his machine | a **Do** item for the owner. A decision (scope, priority, a product choice) goes to the CEO |
| 6 | everything else, and anything a rule is unsure about | the **CEO**, one wake-up per exception |

**The merge gate.** The router calls the board in a subprocess, so the Claude hook that gates the CEO's merge never sees it. The router therefore puts the commands it is about to run (`herdr-projects approve <id>`, `gh pr merge <url> --squash`) to that same hook, `hooks/merge-gate.sh`, and merges only when it exits 0. The hook is the single source for the owner's results (result pitch, Spec or Design review: `agent-kit review owner`), data structure, prices and payments (including directory-core, plan and tier tables, database and price-id vars), first launches and red checks. A refusal that says the owner merges it (or that it is a result) holds the PR for him as an Approve item; a gate that could not tell sends it to the CEO. The dry run asks the gate too (read-only).

Rule 3 runs before rule 2, and rule 2 checks rule 3's conditions again before it merges. Events are handled one at a time (a lock folder in the router's folder), because the board may notify several in the same second. Rules apply per
event; a repeat after an automatic retry is the second failure, not a repeat.

The owner's items: a Do item is a blocked board row, which the Human in the loop panel already lists. An Approve item is
written to `<board data>/router/asks.jsonl` (kind, task, PR, why, memo, media, sentences), and `agent-kit review list`
(what the panel reads) lists a ready task with such an ask as a "needs you" row, memo first, "held for you by the router".
A PR that waits on a CODEOWNERS path or new dependency also shows as its GitHub row, as before. The router says `skip`
for an Approve item only after it wrote the ask. The router's folder can be moved with `AGENT_KIT_ROUTER_DIR`.

## Delivery

- **Exceptions**: `agent-kit router decide` prints `ceo` (go on as before: append to the inbox and wake the
  CEO) or `skip` (the rules handled it). In `off` and `shadow` it always prints `ceo`. If anything inside the
  router fails, it prints `ceo`: an event is never lost.
- **Digest**: `agent-kit router digest --send` lists what the rules did since the last one (merged, retried,
  sent to Christoph, dropped) so the CEO can veto, only between 08:00 and 22:00 (config) and at most every 2
  hours, and says nothing when nothing happened. Schedule it every 2 hours (`0 8-22/2 * * *`, launchd or a board
  automation). With `router.notify` it goes through the repo's own notify command (which appends to the inbox and
  wakes the CEO) with `HERDR_PROJECTS_EVENT="router digest"` and `AGENT_KIT_ROUTED=1`; without, into the inbox.

## Wiring it in a repo (Maelstrom: `scripts/board-notify.sh`)

The board runs `board.notify` once per event. Before the section "The CEO", ask the router (a few lines):

```sh
# The router: rules first. `skip` means they handled it; anything else (or no router) goes on to the CEO.
if [ -z "${AGENT_KIT_ROUTED:-}" ] && [ -f vendor/agent-kit/bin/agent-kit.mjs ]; then
  [ "$(node vendor/agent-kit/bin/agent-kit.mjs router decide 2>/dev/null | tail -1)" = skip ] && exit 0
fi
```

(The "Christoph" banner section above it stays as it is.) `router decide` reads `HERDR_PROJECTS_ID`, `_TITLE`,
`_EVENT`, `_MSG` as the board sets them, or one JSON line on stdin, or `--event '<json>'`; without a message it asks the
board for the task's, as board-notify does.

## Orca

Orca has no board events of its own; its watcher (MB-707) feeds `router decide` the same line shape
(`{at, id, kind, event, title, msg}`, `--event` or stdin) and sends to the Orca CEO terminal only what comes back as
`ceo`. The router does not touch the terminal: delivery stays with MB-707's watcher, so nothing is duplicated.
A PR URL in the message or on the task is enough for the rules; an event without one is unsure and goes to the CEO.

## Config

The repo's `agent-kit.config.json`, block `router` (all optional; `src/lib/router.mjs` lists them):

```json
"router": {
  "mode": "shadow",
  "repos": ["maelstrom", "agent-kit"],
  "userFacing": { "paths": ["^apps/[^/]+/(web|desktop|ios)/", "\\.(css|astro|mp4)$"], "words": "\\b(ui|landing|video)\\b" },
  "ownerKept": ["(^|/)migrations?/", "stripe"],
  "mechanical": ["disk full"], "infraLog": ["runner is out of space"],
  "humanOnly": ["captcha"], "ceoDecision": ["pick a name"],
  "digest": { "from": 8, "to": 22, "everyHours": 2 },
  "notify": "scripts/board-notify.sh"
}
```

`repos`: the board repos the rules may merge and retry for (empty: all). `userFacing.paths` and `ownerKept` replace the
defaults; `mechanical`, `infraLog`, `humanOnly`, `ceoDecision` add to them. Tests and docs never count as user-facing.
GitHub gates come from the PR itself: the repo's CODEOWNERS file (a catch-all `*` is a default owner, not a gate), a
changed `package.json` that gains a runtime dependency, or the repo's own `new dependency` check.

## Dry run, shadow, live: one switch

`agent-kit router mode off|shadow|live` writes one file (`<board data>/router/mode`; `AGENT_KIT_ROUTER` overrides it
for one process; the config's `mode` is the default; unset means `off`). No restart.

1. **Dry run**: `agent-kit router replay --day 2026-12-02 [--markdown]` runs a day of the inbox through the rules and
   prints what each event would have done. It does nothing; GitHub is only read, and the PR's state is taken as open.
2. **Shadow**: every event still reaches the CEO, the router logs what it would have done
   (`router/decisions.jsonl`; `agent-kit router report`, `router digest` print it). Shadow and live keep separate state,
   so a shadow day makes nothing look handled in live.
3. **Live**: the rules act. `router mode off` turns it all back.
