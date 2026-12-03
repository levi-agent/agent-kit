import type { Tones } from './protocol'

// Everything company-specific lives here. The values are neutral; `loadCompany` fills them from the
// machine's HQ config (`~/.orca-hq/config.json`, written by `agent-kit orca install` from the repo's
// agent-kit.config.json "orca" block), so one plugin serves every company. With an ssh host set (a
// MacBook) the worker also reads the host's HQ config over ssh, and it wins over this Mac's file
// (`mergeHq`): the laptop needs no file of its own. The code reads nothing else of the kind. Plugin
// settings (manifest) still win over both.

export const COMPANY = {
  /** The owner's first name, as the prompts to agents and the notes to the board say it. */
  owner: 'the owner',
  /** The run rules file in the repo that Orca agents follow (agent-kit orca install writes it). */
  epilogue: 'ops/orca/automation-epilogue.md',
  /** Board task ids (`acme/702`) shown as `AC-702`: repo name to the prefix people say. */
  refPrefix: {} as Record<string, string>,
  /** Where the repo, node, the board and Orca's notes live on the Orca host (manifest settings override). */
  defaults: {
    repoPath: '',
    nodePath: '/opt/homebrew/bin/node',
    boardPath: '',
    orcaPath: '/Applications/Orca.app/Contents/Resources/bin/orca',
    notesDir: '',
    sshHost: '',
  },
  /** The loop's stages, read per product by this command in `repoPath` (empty command: no stage data). */
  stages: {
    order: ['build', 'launch', 'proof', 'monetise', 'scale'],
    command: [] as string[],
    /** Stages change slowly: read them at most this often. */
    maxAgeMs: 60 * 60_000,
    /** Words in an ask that say it unblocks a later stage than its product is in today. */
    hints: [
      { stage: 'monetise', words: /\b(ads?|paid)\b/i },
      { stage: 'launch', words: /\b(launch|upload|post|publish|go-live|distribution)\b/i },
    ] as { stage: string; words: RegExp }[],
    /** The row label for asks that belong to no product (the company itself). */
    none: 'company',
  },
  /** The log of when asks open and close (and the Results lane) keeps this much. */
  log: { keepMs: 60 * 24 * 3_600_000, max: 3000 },
  /** The company's repos: the panel reads and shows only these (GitHub, the board, Orca's worktrees); empty: no
   *  filter. Filled from the HQ config. */
  repos: [] as string[],
  /** The theme's amber and blue per mode (the HQ config's `tones`, from the company's orca.theme); null: the
   *  theme built on this Mac, else the kit's defaults. */
  tones: null as Tones | null,
  /** The CEO: the name behind its marker (its first letter), its Orca worktree (never an agent row) and the
   *  title of its terminal there. Filled from the HQ config's `ceo` block. */
  ceo: { name: 'CEO', worktree: '', title: 'CEO' },
  /** A task that changed hands within this time shows both parties and the arrow. */
  freshMs: 24 * 3_600_000,
  /** A wait this long is shown in amber. */
  oldMs: 7 * 24 * 3_600_000,
  /** The CEO has known of a stuck task this long without acting on it: shown in amber. */
  lateMs: 12 * 3_600_000,
  /** The panel splits into his column and the agents' column from this width. */
  wide: 900,
}

/** Where `agent-kit orca install` writes this machine's HQ config. */
export function hqConfigPath(env: Record<string, string | undefined> = process.env): string {
  return env.ORCA_HQ_CONFIG || `${env.HOME ?? ''}/.orca-hq/config.json`
}

// biome-ignore lint/suspicious/noExplicitAny: a parsed JSON file, checked key by key below
export type Hq = Record<string, any>

/** Merges an HQ config (the parsed file) into COMPANY. Unknown or mistyped keys are ignored. */
export function applyHq(hq: Hq): void {
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
  const epilogue = str(hq.epilogue)
  if (epilogue) COMPANY.epilogue = epilogue
  const owner = str(hq.owner)
  if (owner) COMPANY.owner = owner
  if (Array.isArray(hq.repos)) COMPANY.repos = hq.repos.map(String)
  if (hq.refPrefix && typeof hq.refPrefix === 'object') COMPANY.refPrefix = { ...hq.refPrefix }
  for (const key of [
    'repoPath',
    'nodePath',
    'boardPath',
    'orcaPath',
    'notesDir',
    'sshHost',
  ] as const) {
    const v = str(hq[key])
    if (v) COMPANY.defaults[key] = v
  }
  if (hq.ceo && typeof hq.ceo === 'object') {
    for (const key of ['name', 'worktree', 'title'] as const) {
      const v = str(hq.ceo[key])
      if (v) COMPANY.ceo[key] = v
    }
  }
  const tones = tonesOf(hq.tones)
  if (tones) COMPANY.tones = tones
  const s = hq.stages
  if (s && typeof s === 'object') {
    if (Array.isArray(s.order) && s.order.length) COMPANY.stages.order = s.order.map(String)
    if (Array.isArray(s.command)) COMPANY.stages.command = s.command.map(String)
    if (typeof s.none === 'string' && s.none) COMPANY.stages.none = s.none
    if (Array.isArray(s.hints))
      COMPANY.stages.hints = s.hints
        .filter((h: Hq) => h && typeof h.stage === 'string' && typeof h.words === 'string')
        .map((h: Hq) => ({ stage: h.stage, words: new RegExp(h.words, 'i') }))
  }
}

/** `{ dark: { warn, blue }, light: { warn, blue } }` of #hex colours, or null. */
export function tonesOf(v: unknown): Tones | null {
  const hex = (x: unknown) => (typeof x === 'string' && /^#[0-9a-f]{3,8}$/i.test(x) ? x : '')
  const mode = (m: unknown) => {
    const o = m && typeof m === 'object' ? (m as Record<string, unknown>) : {}
    const warn = hex(o.warn)
    const blue = hex(o.blue)
    return warn && blue ? { warn, blue } : null
  }
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  const dark = mode(o.dark)
  const light = mode(o.light)
  return dark && light ? { dark, light } : null
}

/** The values before any HQ config: a company of the list starts from these, so none of another's is left. */
const NEUTRAL = structuredClone(COMPANY)

/** Back to the neutral values (the list's companies: each is applied on its own, never over another). */
export function resetCompany(): void {
  Object.assign(COMPANY, structuredClone(NEUTRAL))
}

/** One company of the panel's list: its HQ is on `sshHost` (empty: this Mac); the rest comes from its HQ config. */
export interface CompanyRef {
  /** Its storage prefix and the switcher's id: the name, lower-case and dashed. */
  key: string
  name: string
  sshHost: string
  /** The checkout on its host; empty: its HQ config's `repoPath`. */
  repoPath: string
}

/**
 * The companies of the `companies` setting (or the HQ file's `companies` list). Either JSON,
 * `[{ "name": "Maelstrom", "sshHost": "me@mini", "repoPath": "/Users/me/maelstrom" }, …]`, or one company per line
 * (or between `;`) as `Name | sshHost | repoPath`, the last two optional. Entries without a name, and a second
 * entry of the same name, are left out.
 */
export function companiesOf(v: unknown): CompanyRef[] {
  let list: unknown = v
  if (typeof v === 'string') {
    const text = v.trim()
    if (!text) return []
    if (text.startsWith('[')) {
      try {
        list = JSON.parse(text)
      } catch {
        return []
      }
    } else
      list = text
        .split(/[;\n]/)
        .map((line) => line.split('|').map((x) => x.trim()))
        .map(([name = '', sshHost = '', repoPath = '']) => ({ name, sshHost, repoPath }))
  }
  if (!Array.isArray(list)) return []
  const str = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
  const out: CompanyRef[] = []
  for (const e of list) {
    const o = e && typeof e === 'object' ? (e as Record<string, unknown>) : {}
    const name = str(o.name)
    const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    if (!key || out.some((c) => c.key === key)) continue
    out.push({ key, name, sshHost: str(o.sshHost) || str(o.ssh), repoPath: str(o.repoPath) })
  }
  return out
}

/** Does this repo belong to the company? Its `repos` list, case aside; an empty list holds every repo. */
export function ofCompany(repo: string, repos: readonly string[] = COMPANY.repos): boolean {
  if (!repos.length) return true
  const r = repo.toLowerCase()
  return repos.some((x) => x.toLowerCase() === r)
}

/** A config file's text as an object, or null when it is not one JSON object. */
export function hqOf(text: string): Hq | null {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null
  } catch {
    return null
  }
}

/** This Mac's HQ config, or null: no file (a MacBook that reads its host's), unreadable or broken. */
export async function readHq(path: string = hqConfigPath()): Promise<Hq | null> {
  try {
    // Imported here, not at the top: the panel frame (a browser) imports this file for COMPANY.cards.
    const { readFile } = await import('node:fs/promises')
    return hqOf(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

/**
 * One HQ config from this Mac's file and the ssh host's (a MacBook reads the mini's, so it needs no file of
 * its own). The host's values win: its paths are the ones the commands run with over ssh, and it is the copy
 * that `agent-kit orca install` keeps current. `sshHost` is the exception: only this Mac can say it.
 */
export function mergeHq(local: Hq | null, host: Hq | null): Hq {
  const { sshHost: _, ...fromHost } = host ?? {}
  return { ...(local ?? {}), ...fromHost, sshHost: local?.sshHost }
}

/** Reads the HQ config when there is one; a missing or broken file leaves the values as they are. */
export async function loadCompany(path: string = hqConfigPath()): Promise<void> {
  const hq = await readHq(path)
  if (hq) applyHq(hq)
}
