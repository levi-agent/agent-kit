/**
 * The Orca HQ of a company, from its agent-kit.config.json "orca" block. Pure: reads nothing, writes
 * nothing; src/orca.mjs does that.
 *
 *   "orca": {
 *     "company": "Acme", "owner": "Pat",                 // default: the repo name, linear.owner
 *     "plugins": ["human-in-the-loop", "agentsgym-numbers", "hindsight-graph"],   // default: the first
 *     "board": "/Users/me/.herdr-projects/data",         // the work board's data folder
 *     "refPrefix": { "acme": "AC" },                     // board task acme/12 shown as AC-12
 *     "repos": ["acme", "agent-kit"],                     // the company: the HITL panel reads and shows only these (empty: all)
 *     "stages": { "command": ["scripts/loop.mjs", "stages", "--json"], "order": [...], "none": "company",
 *                 "hints": [{ "stage": "monetise", "words": "\\b(ads?|paid)\\b" }] },
 *     "agentsgym": { "host": "https://t.example.com", "title": "Acme", "keys": ["AGENTSGYM_API_KEY"] },
 *     "hindsight": { "gateway": "http://127.0.0.1:8890", "banks": ["acme"], "keychainService": "acme brain" },
 *     "theme": { "name": "Acme", "dark": { "accent": "#ff7a45" } },     // src/lib/orca-theme.mjs
 *     "ssh": "user@mini",                                // set on a MacBook that reads the mini's board
 *     "setup": "sh scripts/workspace-setup.sh",          // orca.yaml scripts.setup
 *     "check": "pnpm gates", "epilogue": "ops/orca/automation-epilogue.md",
 *     "prStep": "Open it with the `pr` skill.", "mergeGate": "`docs/merge-gate.md`",
 *     "branchRule": "...", "watch": "scripts/orca-watch.sh",
 *     "ceo": { "worktree": "../acme-ceo", "displayName": "Lucy", "pinned": true }   // src/lib/orca-ceo.mjs
 *   }
 */
import { isAbsolute, resolve } from 'node:path'
import { slug, themeTones } from './orca-theme.mjs'

/** Every plugin the kit ships: its folder under orca/plugins and its manifest id. */
export const PLUGINS = {
  'human-in-the-loop': { dir: 'human-in-the-loop' },
  'agentsgym-numbers': { dir: 'agentsgym' },
  'hindsight-graph': { dir: 'hindsight-graph' },
}

export const CATALOG = 'biering/agent-kit'
export const PUBLISHER = 'biering'

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)

/** The "orca" block with every default filled in. @param {{ name: string, linear?: { owner?: string }, loop?: { verify?: string } }} config @param {object} raw */
export function orcaOf(config, raw = {}) {
  const plugins = raw.plugins ?? ['human-in-the-loop']
  for (const p of plugins) if (!PLUGINS[p]) throw new Error(`orca.plugins: unknown plugin "${p}" (${Object.keys(PLUGINS).join(', ')})`)
  return {
    company: raw.company ?? cap(config.name),
    owner: raw.owner ?? config.linear?.owner ?? 'the owner',
    plugins,
    board: raw.board ?? null,
    refPrefix: raw.refPrefix ?? {},
    repos: raw.repos ?? [],
    stages: raw.stages ?? null,
    agentsgym: raw.agentsgym ?? null,
    hindsight: raw.hindsight ?? null,
    theme: raw.theme === false ? null : (raw.theme ?? {}),
    ssh: raw.ssh ?? '',
    setup: raw.setup ?? null,
    check: raw.check ?? config.loop?.verify ?? 'the repo check',
    epilogue: raw.epilogue ?? 'ops/orca/automation-epilogue.md',
    prStep: raw.prStep ?? "Open it with the repo's PR skill or `gh pr create`.",
    mergeGate: raw.mergeGate ?? "the repo's merge gate",
    branchRule: raw.branchRule ?? '`git branch -m <feat|fix|docs|chore>/<scope>-<slug>` (Conventional Commits).',
    watch: raw.watch ?? null,
    ceo: raw.ceo ?? null, // the CEO's pinned worktree and terminal: src/lib/orca-ceo.mjs
  }
}

/** What `~/.orca-hq/config.json` holds: the plugins read their company from it (settings win over it). */
export function hqConfig(orca, { repoPath, home }) {
  const hq = {
    company: orca.company,
    owner: orca.owner,
    repoPath,
    epilogue: orca.epilogue,
    notesDir: `${home}/.orca-hq/notes`,
    refPrefix: orca.refPrefix,
    repos: orca.repos,
  }
  if (orca.board) hq.boardPath = orca.board
  if (orca.ssh) hq.sshHost = orca.ssh
  if (orca.stages) hq.stages = orca.stages
  // The CEO's name (its marker in the handoff list), its checkout and its terminal's title: Human in the
  // loop never lists the CEO's own worktree as an agent that works or is stuck.
  if (orca.ceo?.worktree)
    hq.ceo = {
      name: orca.ceo.displayName ?? 'CEO',
      worktree: isAbsolute(orca.ceo.worktree) ? orca.ceo.worktree : resolve(repoPath, orca.ceo.worktree),
      title: orca.ceo.terminalTitle ?? 'CEO',
    }
  // The theme's amber and blue: Human in the loop reads them from here, on the mini and (over ssh) on a MacBook.
  if (orca.theme) hq.tones = themeTones(orca.theme)
  if (orca.plugins.includes('agentsgym-numbers') && orca.agentsgym) hq.agentsgym = orca.agentsgym
  if (orca.plugins.includes('hindsight-graph') && orca.hindsight) hq.hindsight = orca.hindsight
  return hq
}

/** The theme's catalog plugin, `biering.<name>-theme` (orca/themes/<name>, `agent-kit orca theme --publish`); null without a theme. */
export function themePlugin(orca) {
  if (!orca.theme) return null
  const id = orca.theme.id ?? slug(orca.theme.name ?? orca.company)
  return { id, plugin: `${id}-theme`, catalogId: `${PUBLISHER}.${id}-theme`, localId: `local.${id}-theme` }
}

/** `{{key}}` replaced from `vars`; a key without a value is an error, never a silent blank. */
export function render(text, vars) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in vars)) throw new Error(`template needs "${k}"`)
    return String(vars[k])
  })
}

export function epilogue(template, orca, board) {
  return render(template, {
    epilogue: orca.epilogue,
    owner: orca.owner,
    check: orca.check,
    prStep: orca.prStep,
    mergeGate: orca.mergeGate,
    branchRule: orca.branchRule,
    inbox: `${board ?? '~/.herdr-projects/data'}/ceo-inbox.jsonl`,
    setupSentence: orca.setup
      ? ` and ran \`${orca.setup}\` (orca.yaml).`
      : '.',
    watchSentence: orca.watch
      ? ` Errors, rate limits and the 2-hour cap you need not report: \`${orca.watch}\` sees them from outside.`
      : '',
  })
}

export function orcaYaml(template, orca) {
  const setup = orca.setup
    ? `scripts:\n  setup: |\n    ${orca.setup}\nsetupAgentStartupPolicy: wait-for-setup\n`
    : ''
  return render(template, { epilogue: orca.epilogue, setupBlock: setup })
}
