# Orca HQ kit

[Orca](https://github.com/stablyai/orca) is the agent HQ on a company's Mac mini: each task is an Orca
worktree with an agent in it, watched and steered from the Orca app on a laptop and the phone. The kit
holds everything about the HQ that is not company-specific, so Maelstrom and Leverage (and the next
company) set up their own HQ from the same code, each with its own config, theme and plugins.

| In the kit | What |
|---|---|
| `orca/plugins/human-in-the-loop` | the sidebar panel: whose turn every task is, for one company (its repos only; a MacBook paired with several minis switches between them). The owner's next task in full and his queue (decide, approve, do), the tasks agents work on or are stuck on with what the CEO does about each, and what was handed back today. A frame panel with its own HTML that follows Orca's theme; keys j/k, d, a, o (its README) |
| `orca/plugins/agentsgym` (id `agentsgym-numbers`) | the company's agentsgym numbers: visitors, sign-ups, revenue, Distribution Score |
| `orca/plugins/hindsight-graph` | the brain's entities and links per Hindsight bank, read-only |
| `orca/theme` + `src/lib/orca-theme.mjs` | the theme as a template: the kit maps colours to Orca's tokens, the repo gives brand colours |
| `orca/themes/<company>` | each company's built theme, published from its repo's tokens (`agent-kit orca theme --publish`) and released in the catalog as `biering.<company>-theme`. No kit code reads it: it is the catalog's output, like `orca-catalog.json` |
| `orca-catalog.json` | the catalog Orca clients subscribe to: `biering/agent-kit`. It starts empty: until the first `orca release` (below) the catalog install finds nothing and there are no automatic updates; use `install --folder` meanwhile |
| `orca/orca.yaml.tmpl`, `orca/automation-epilogue.md.tmpl` | the repo's `orca.yaml` and the run rules every Orca prompt ends with |
| `agent-kit orca …` | install, update, init, theme, config, release |

## Config: nothing company-specific lives in the kit

Each repo's `agent-kit.config.json` gets an `orca` block (all keys optional; the full list is in
`src/lib/orca-hq.mjs`):

```json
"orca": {
  "company": "Acme",
  "plugins": ["human-in-the-loop", "agentsgym-numbers", "hindsight-graph"],
  "board": "/Users/me/.herdr-projects/data",
  "refPrefix": { "acme": "AC" },
  "repos": ["acme", "agent-kit"],
  "stages": { "command": ["scripts/loop.mjs", "stages", "--json", "--no-scan"] },
  "agentsgym": { "host": "https://t.example.com", "title": "Acme" },
  "hindsight": { "gateway": "http://127.0.0.1:8890", "banks": ["acme"], "keychainService": "acme brain" },
  "theme": { "name": "Acme", "dark": { "accent": "#ff7a45" }, "light": { "accent": "#9a3412" } },
  "setup": "sh scripts/workspace-setup.sh",
  "check": "pnpm gates"
}
```

`repos` is the company: Human in the loop reads and shows those repos only (GitHub, the board's tasks, Orca's
worktrees), so a board or an Orca host that also holds another company's repo shows none of it. Empty: every
repo.

`agent-kit orca install` turns it into the machine's HQ config, `~/.orca-hq/config.json`. The plugins read
their company from that file at run time (plugin settings in Orca still win), which is why one plugin build,
shipped through one catalog, serves every company. One HQ per Mac: the file names the repo checkout on that
Mac. A MacBook needs no file: Human in the loop reads the mini's over ssh ("The MacBook" below).

## Setting up an HQ (a new Mac mini, or Leverage's)

Everything company-specific is the repo's `orca` block: the kit holds no company's name, repos, prefixes or
colours. The same steps set up Maelstrom's mini and Leverage's.

1. Vendor the kit into the repo (`agent-kit sync <repo>`) and write the `orca` block: `company`, `owner`,
   `board` (the work board's data folder on that mini), `repos` (the company's repos, as the board names them),
   `refPrefix`, `theme` (its brand colours), and `ceo` if its CEO lives in Orca. Commit.
2. `node vendor/agent-kit/bin/agent-kit.mjs orca init` writes `orca.yaml` and the run rules into the repo
   (it keeps files that exist; `--force` rewrites). Commit them.
3. Publish the theme to the catalog, once and after every colour change: in a checkout of the kit (any Mac),
   `node <repo>/vendor/agent-kit/bin/agent-kit.mjs orca theme --publish <kit checkout>`, run in the repo. It writes
   `orca/themes/<company>` there and raises its version when anything changed. A kit PR with that folder, merge,
   then `node bin/agent-kit.mjs orca release` on the kit's main and a catalog-only PR ("Updates reach every Mac").
   `theme --check` prints the contrast result first (a palette the derived terminal colours fail can set its
   own `orca.theme.terminal.dark|light` keys, as Maelstrom does); the kit holds each text pair to WCAG 4.5:1
   (3:1 for comments).
4. `node vendor/agent-kit/bin/agent-kit.mjs orca install` on the mini, by hand (Orca refuses agents the
   install of code plugins). It writes the HQ config, adds the catalog, installs each plugin (Orca asks
   for approval; the command passes the fingerprint Orca printed for exactly that plugin and files) and the
   theme from the catalog (a theme needs no approval). Before the theme has a release it is built on the Mac
   instead (`local.<company>-theme`), and the next `orca install` or `orca update` moves to the catalog's.
   Git needs credentials for the private kit repository on that Mac: `gh auth setup-git`.
5. In Orca, Settings, Appearance: pick the theme, icon theme and fonts. Orca's CLI cannot pick a theme, so
   this stays a click on every Mac, once. A theme built here before keeps its place until the catalog's is
   picked; then `orca plugin uninstall local.<company>-theme` (the install prints it). An Orca theme is named
   by its plugin, so the catalog's is a new pick even where the colours are the same.

`orca install --folder` installs from the kit's folders and builds the theme on the Mac (before the first
release, or offline); it gets no automatic updates.

**Leverage on its own mini.** Its repo's `orca` block, for example (its own values):

```
"orca": {
  "company": "Leverage", "owner": "Christoph",
  "plugins": ["human-in-the-loop"],
  "board": "/Users/<user>/.herdr-projects/data",
  "repos": ["leverage"], "refPrefix": { "leverage": "LV" },
  "theme": { "name": "Leverage", "dark": { "accent": "#…" }, "light": { "accent": "#…" } }
}
```

Then steps 2 to 5 on the Leverage mini; its panel holds only Leverage's repos. The MacBook adds it to its
companies list ("The MacBook"). Until Leverage has a `theme` block, `"theme": false` leaves it without one.

## A pinned CEO worktree

Any company can name its CEO's checkout in the `orca.ceo` block and have Orca show it, name it, check
that it is pinned and give it a daily fresh start (`src/lib/orca-ceo.mjs`):

```json
"orca": { "ceo": {
  "worktree": "../acme-ceo", "displayName": "Lucy", "pinned": true,
  "externalWorktreeVisibility": "show", "terminalTitle": "CEO",
  "reset": { "at": "04:30", "until": "06:30", "every": 15,
             "kickoff": "New day: read ops/CEO.md, run pnpm ceo, then act on ceo-inbox.jsonl" }
} }
```

| Command | What |
|---|---|
| `agent-kit orca install` | with the block: `orca repo set --external-worktree-visibility`, `orca worktree set --display-name`, a read-only pin check (prints the one click when it is missing; the pin is never written, Orca's CLI has no command for it) and the reset job |
| `agent-kit orca ceo up` | creates or finds the terminal whose pane title is `terminalTitle` in that worktree, starts the CEO in it (resumes the last Claude session of the folder when one exists) and focuses it; idempotent |
| `agent-kit orca ceo send --text <line>` | types one line while the CEO is idle (`orca terminal wait --for tui-idle`); exit 0 sent, 3 busy, 4 no CEO terminal |
| `agent-kit orca ceo reset` | the daily fresh start: inside `at` to `until` and only when the CEO is idle it sends `/clear`, waits for idle and sends the kickoff line; busy means the next tick (`every` minutes) tries again; a day it never got through is logged once and put in the inbox (`orca.ceo.inbox`, default `<orca.board>/ceo-inbox.jsonl`) |
| `agent-kit orca ceo status` / `apply` | what Orca shows now / the install step alone |
| `agent-kit orca ceo jobs install\|remove [up\|reset\|all]` | the launchd jobs: `reset` (every `every` minutes, keeps to the window itself) is installed by `orca install`; `up` (login and every 10 minutes) only when the CEO lives in Orca, so the company's cutover installs it |

State and the log of every reset: `~/.orca-hq/ceo/` (`state.json`, `log.jsonl`). Without a terminal
titled `terminalTitle` the reset does nothing and logs `reset-none`: a CEO that still lives somewhere
else is not a skipped day.

## Updates reach every Mac on their own

Orca checks a subscribed catalog at startup and every 6 hours. A plugin change reaches every Mac like this:

1. Change a plugin in the kit, raise `version` in its `orca-plugin.json`, merge.
2. On the kit's own checkout, on `main`, on a Mac with Orca: `node bin/agent-kit.mjs orca release` adds a release per new
   version (the commit and content hash come from `orca plugin release-entry`) and validates the file;
   commit `orca-catalog.json` in its own PR. A release pins a commit that is already on `origin/main`, so
   it runs after the merge. `orca release --check` fails while a version has no release.
3. Every subscribed Orca updates within about 6 hours; `agent-kit orca update` (or `orca plugin update`)
   does it now.

A company's theme takes the same road: `agent-kit orca theme --publish <kit checkout>` in the company's repo
(step 3 of "Setting up an HQ") puts the built theme in `orca/themes/<company>`, `orca release` releases it as
`biering.<company>-theme`, and every Mac that installed it (the mini and the MacBook) updates it with the
plugins, without a command. Only the pick in Appearance is a click, once per Mac.

**Why the catalog is agent-kit and not the product repo.** Orca clones a plugin's repository shallowly
(`git clone --depth 1`) into a temp folder and aborts when the folder passes its download limit (the largest
plugin size plus 16 MB). A product repo of several GB (Maelstrom is about 3 GB) fails with "plugin repository
exceeds the download size limit". agent-kit is about 3 MB, so the catalog and the plugin sources live here.
If the kit ever grows near that limit, publish `orca-catalog.json` and `orca/plugins` to a small repository
and point `REPO_URL` in `src/lib/orca-catalog.mjs` at it.

## The MacBook

The MacBook runs Human in the loop reading the minis, and the companies' themes. It needs no checkout, no
`agent-kit` command and no HQ config file, and nothing to keep current: Orca updates the plugin and the themes
from the catalog (startup and every 6 hours), and the plugin reads each company's settings from its mini.

1. `gh auth setup-git` (the kit repository is private), then `orca plugin catalog add biering/agent-kit` and
   `orca plugin install biering.human-in-the-loop` (it prints `approval_required` with a fingerprint the
   first time: run it again with `--approve <fingerprint>`). The themes: `orca plugin install
   biering.<company>-theme` for each company that has one (no approval), then pick it in Settings, Appearance.
2. Orca, Settings, Plugins, Human in the loop. One mini: "Run on another Mac over ssh" (`sshHost`) = the
   mini's ssh name (for example `user@mini` over Tailscale; key login, no password prompt) and "Company
   checkout" (`repoPath`) = the checkout's path on the mini. Several minis: "Companies" (`companies`) instead,
   one company per line or between semicolons as `Name | ssh host | checkout path`, for example
   `Maelstrom | lucy@maelstrom-mini; Leverage | chris@leverage-mini` (the path may be left out: each mini's HQ
   config names it). The panel then shows one company at a time with a switcher (Maelstrom | Leverage),
   remembered by this Orca; rows are never mixed.

The worker reads the mini's HQ config over ssh (`cat ~/.orca-hq/config.json` in a non-login shell,
Homebrew put on its PATH like every other command), at most every 5 minutes, and keeps the last copy in
plugin storage, one per company; while a mini cannot be reached it uses that copy (and tries again after a
minute). So a field the mini's `agent-kit orca install` adds, such as the `ceo` block or the theme's
`tones`, reaches the MacBook by itself. Which value wins with one mini: a plugin setting, then the mini's HQ
config, then a local `~/.orca-hq/config.json` if one is left from before (it can name `sshHost`; the mini's
config never does). With a companies list each company has its own HQ config only, and the single-company
fields do not apply. Everything the panel reads comes from the shown company's mini: the review list (its
repos only), the board, its task records and Orca's agents there (`orca worktree ps`). Install only this
plugin there: agentsgym and Hindsight read the mini's own key and Keychain item. The two theme colours a frame
does not get from Orca (amber, blue) come from the company's HQ config (`tones`).

## herdr to Orca

Native: Orca does it. Plugin: the kit builds it. Gap: nothing does it yet; the column says what stands in.

| herdr function | Orca | How |
|---|---|---|
| Task board and states | Native | the worktree sidebar; status `todo / in-progress / in-review / completed` (`orca worktree set --workspace-status`), comment line, unread dot |
| One agent per task in its own worktree | Native | `orca worktree create --repo name:<repo> --name <slug> --agent claude --prompt …` |
| Workspace setup and include | Native | `orca.yaml` (`agent-kit orca init`) and `.worktreeinclude` |
| Check command | Gap | no yaml key: step 3 of the run rules (`orca.check`) |
| Closing notes | Kit | run rules step 8: `~/.orca-hq/notes/` and a line in the CEO inbox; the panel shows the note as the memo |
| Merge gate | Native via GitHub | branch protection decides; the panel asks for the owner's GitHub approval first |
| Model per task | Native | `--model`, `--effort` on create |
| Waiting-for-you list | Plugin | Human in the loop: board rows (the review list) and Orca rows (worktrees marked by run rules step 7) |
| Whose turn a task is, the agents' own rows | Plugin | Human in the loop: the board's list and task records, the CEO inbox and `orca worktree ps`; the CEO's name and worktree come from `orca.ceo` through the HQ config |
| Approve, send back an Orca task | Plugin | the panel starts a fresh agent in that worktree with the owner's words (`orca agent launch`) |
| Company numbers | Plugin | agentsgym numbers: a native panel, since a protected dashboard cannot be framed |
| Brain graph | Plugin | Hindsight graph, read through the brain gateway |
| Event router: rules first, the CEO for exceptions | Kit | `agent-kit router` (`docs/router.md`); the watcher below passes each event to `router decide` and delivers to the CEO terminal only what comes back as `ceo` |
| Watchdog: needs you, error, rate limited, cap reached | Company | each repo's own watcher (Maelstrom: the mini-keeper's `orca-watch`); `orca.watch` names it in the run rules |

## Development

Each plugin has tests that run only through Orca's runner (`orca plugin test <folder>`; `check` renders
each scenario of a components panel, `validate` reads the manifest). Human in the loop is a frame panel
(its own HTML): `check` has nothing to render there, so its tests cover the HTML as strings and the
buttons and keys against a stand-in for the worker, and `orca plugin shot` shows the live panel. `scripts/gates.sh` runs all three for every plugin when
the Orca CLI is on the machine; CI has none. `npm test` covers the rest: the catalog, the theme, the HQ
config, the templates and the install flow against a fake Orca.
