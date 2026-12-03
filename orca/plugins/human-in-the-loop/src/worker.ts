// The worker: runs agent-kit's review commands in the company's checkout on the Orca host (the
// mini) and answers the panel. agent-kit holds every rule and guard (the herdr review pane uses
// the same commands), so this file only runs them and reshapes the output.
import { execFile } from 'node:child_process'
import { appendFile, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { ORCA_ID, orcaPrompt, orcaRows } from './orca-rows'
import {
  applyHq,
  COMPANY,
  type CompanyRef,
  companiesOf,
  type Hq,
  hqConfigPath,
  hqOf,
  mergeHq,
  ofCompany,
  readHq,
  resetCompany,
} from './config'
import { FACTS_SCRIPT, type Facts, NO_FACTS, parseFacts } from './facts'
import { agentRows, handOfRow, handedRows, historyOf, idleOf, orcaAgentRows, verdictOf } from './handoff'
import { arrivalHours, heat, results, updateLog } from './log'
import type { ActionResult, AgentRow, LogEntry, ProductStage, Row, Snapshot, Tones } from './protocol'
import { type BoardTask, TASK_KINDS, boardRows, inScope, order, partialOf, toRows } from './rows'
import { stagesOf, withStages } from './stages'

const LAST = 'last'
const LOG = 'log'
const LOOKED = 'looked'
const STAGES = 'stages'
/** Plugin storage key of the company this Orca shows (a key of the companies list). */
const ACTIVE = 'company'
const REFRESH_MS = 60_000
const EMPTY: Snapshot = { rows: [], at: 0, error: '', partial: [] }
// The app's own environment has no login shell: Homebrew (node, gh, pnpm) must be on PATH.
const PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(
  ':',
)

/** Runs a program with argv only (no shell) and answers its stdout; rejects with stderr. */
export type Run = (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<string>

const realRun: Run = (file, args, cwd, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, PATH: `${PATH}:${process.env.PATH ?? ''}` },
      },
      (err, stdout, stderr) => {
        if (err)
          reject(
            new Error(
              String(stderr || err.message)
                .trim()
                .split('\n')
                .slice(-3)
                .join(' '),
            ),
          )
        else resolve(String(stdout))
      },
    )
  })

type Settings = {
  /** The company's key ('' for the single-company settings) and its storage prefix ('' there too). */
  key: string
  prefix: string
  /** The list's companies, for the switcher; empty with the single-company settings. */
  companies: CompanyRef[]
  repo: string
  node: string
  board: string
  ssh: string
  orca: string
  notes: string
}

/** The ssh host's HQ config file, read by the account's own shell there (where agent-kit orca install writes it). */
const HQ_READ = 'cat "${ORCA_HQ_CONFIG:-${ORCA_HQ_DIR:-$HOME/.orca-hq}/config.json}"'
/** The host's HQ config is read again after this long (a new field arrives within it, without a command). */
const HQ_MAX_AGE = 5 * 60_000
/** An unreachable host is tried again after this long; meanwhile the kept copy serves. */
const HQ_RETRY = 60_000
/** Plugin storage key of the last copy read from the host: `{ ssh, at, hq }`. */
const HQ = 'hq'

/** Single-quotes one word for the remote shell. */
const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`

/** Runs a command on `ssh` (the mini) through `localRun`, with Homebrew on the remote PATH. */
function overSsh(localRun: Run, ssh: string): Run {
  return (file, args, cwd, timeoutMs) => {
    // A non-login ssh shell has no Homebrew on PATH: agent-kit needs gh and node there too.
    const cmd = `PATH=${q(PATH)}:"$PATH"; export PATH; cd ${q(cwd)} && ${[file, ...args].map(q).join(' ')}`
    return localRun(
      '/usr/bin/ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=10',
        '-o',
        'StrictHostKeyChecking=accept-new',
        ssh,
        cmd,
      ],
      '/',
      timeoutMs,
    )
  }
}

/** The newest note per worktree name: `<YYYY-MM-DD>-<name>.md`. Missing folder: none. */
export type Notes = (dir: string) => Promise<Record<string, { text: string; at: number }>>

const realNotes: Notes = async (dir) => {
  const out: Record<string, { text: string; at: number }> = {}
  let names: string[] = []
  try {
    names = (await readdir(dir)).filter((n) => /^\d{4}-\d{2}-\d{2}-.+\.md$/.test(n)).sort()
  } catch {
    return out
  }
  for (const n of names) {
    const file = join(dir, n)
    const text = await readFile(file, 'utf8').catch(() => '')
    const at = (await stat(file).catch(() => ({ mtimeMs: 0 }))).mtimeMs
    // Sorted by date, so a later note of the same worktree replaces an earlier one.
    out[n.slice(11, -3)] = { text: text.split(/^---\s*$/m)[0].trim(), at }
  }
  return out
}

/**
 * Amber and blue of the theme agent-kit built on this Mac (`~/.orca-hq/theme/plugin/themes/*-dark.json` and
 * `*-light.json`, the chart tokens): Orca hands a frame its base colours but not these two. Null without a
 * built theme; the panel then keeps the kit's own defaults. The HQ config's `tones` (COMPANY.tones) come first:
 * a theme from the catalog leaves no build here.
 */
export type ReadTones = () => Promise<Tones | null>

const realTones: ReadTones = async () => {
  const dir = join(hqConfigPath().replace(/\/[^/]*$/, ''), 'theme/plugin/themes')
  const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : '')
  const of = async (mode: 'dark' | 'light') => {
    const file = (await readdir(dir)).find((n) => n.endsWith(`-${mode}.json`))
    if (!file) return null
    const tokens = JSON.parse(await readFile(join(dir, file), 'utf8'))?.tokens ?? {}
    const warn = hex(tokens['--chart-3'])
    const blue = hex(tokens['--chart-2'])
    return warn && blue ? { warn, blue } : null
  }
  try {
    const [dark, light] = [await of('dark'), await of('light')]
    return dark && light ? { dark, light } : null
  } catch {
    return null
  }
}

/** The repo a row belongs to: its own, else its board id's (`leverage/12`); '' when nothing says. */
const repoOf = (r: { repo?: string; task?: string; id: string }): string =>
  r.repo || /^([^/:#\s]+)\/\d+$/.exec(r.task || r.id)?.[1] || ''

/** Is it the company's (its HQ config's `repos`)? A row that names no repo stays. */
const mine = (r: { repo?: string; task?: string; id: string }): boolean => {
  const repo = repoOf(r)
  return !repo || ofCompany(repo)
}

/** The review list's note that a PR's file list was cut: a word on that row, never the panel's warning. */
const CAPPED = /^([^#:\s]+)#(\d+): (only the first \d+ files were read)$/

/**
 * agent-kit's `errors` for this company: another company's repo is left out (an older agent-kit reads every
 * repo the board knows), and a cut file list goes to its row as a quiet note (`notes`, by `repo#number`).
 */
export function companyErrors(errors: string[], repos: readonly string[] = COMPANY.repos): { partial: string[]; notes: Map<string, string> } {
  const partial: string[] = []
  const notes = new Map<string, string>()
  for (const e of errors) {
    const capped = CAPPED.exec(e)
    const repo = capped?.[1] ?? /^([^#:\s]+)[#:]/.exec(e)?.[1] ?? ''
    if (repo && !ofCompany(repo, repos)) continue
    if (capped) notes.set(`${capped[1].toLowerCase()}#${capped[2]}`, capped[3])
    else partial.push(e)
  }
  return { partial, notes }
}

/** The row's `repo#number` when it is (or carries) a GitHub PR: the key of a note above. */
function prKeyOf(r: Row): string {
  const url = r.github?.url || r.links.find((l) => /\/pull\/\d+/.test(l.url))?.url || ''
  const n = /#(\d+)$/.exec(r.id)?.[1] || /\/pull\/(\d+)/.exec(url)?.[1] || ''
  const repo = repoOf(r) || /github\.com\/[^/]+\/([^/]+)\/pull\//.exec(url)?.[1] || ''
  return n && repo ? `${repo.toLowerCase()}#${n}` : ''
}

/** Local midnight before `at`, ms: "today" for the tasks handed back. */
const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0)

/** A decision memo is cut here: a request's answer holds 1 MiB for the whole list. */
const MEMO_MAX = 16_000

async function lastOf(orca: OrcaWorkerApi, prefix = ''): Promise<Snapshot> {
  const v = (await orca.storage.get(prefix + LAST)) as Snapshot | null
  return v && Array.isArray(v.rows) ? v : EMPTY
}

/** Adds one line to a file; the CEO inbox is a JSON-lines file. */
export type Append = (file: string, line: string) => Promise<void>
const realAppend: Append = (file, line) => appendFile(file, line)

/** The board's own inbox line shape (board-notify.sh); `orca/` says where it came from. */
export function inboxLine(
  at: Date,
  e: { task: string; event: 'done' | 'feedback'; title: string; msg: string },
): string {
  return `${JSON.stringify({
    at: at.toISOString().replace(/\.\d+Z$/, 'Z'),
    id: e.task,
    kind: e.event,
    event: e.event,
    title: e.title,
    msg: e.msg,
    pr: '',
    note: '',
    from: 'orca/human-in-the-loop',
  })}\n`
}

export function activateWith(
  orca: OrcaWorkerApi,
  localRun: Run,
  append: Append = realAppend,
  now: () => Date = () => new Date(),
  poll = false,
  notes: Notes = realNotes,
  tones: ReadTones = realTones,
): void {
  // The ssh host's HQ config: read over ssh at most every HQ_MAX_AGE, kept in plugin storage, and that kept
  // copy used while the host cannot be reached. A MacBook then needs no HQ config file of its own, and a field
  // the mini's `agent-kit orca install` adds (the ceo block) arrives by itself.
  // Each host is read and kept on its own (two companies on one MacBook: two minis).
  const hostMemo = new Map<string, { until: number; hq: Hq | null }>()
  const hostReading = new Map<string, Promise<Hq | null>>()
  /** `store`: the plugin storage key of the kept copy (`hq`, or `<company>:hq` for a company of the list). */
  const hostHq = (ssh: string, store: string): Promise<Hq | null> => {
    const id = `${store}\n${ssh}`
    const memo = hostMemo.get(id)
    if (memo && Date.now() < memo.until) return Promise.resolve(memo.hq)
    const running = hostReading.get(id)
    if (running) return running
    const p: Promise<Hq | null> = (async () => {
      const read = await overSsh(localRun, ssh)('/bin/sh', ['-c', HQ_READ], '/', 20_000).then(hqOf, () => null)
      if (read) {
        await Promise.resolve(orca.storage.set(store, { ssh, at: Date.now(), hq: read } as never)).catch(() => {})
        hostMemo.set(id, { until: Date.now() + HQ_MAX_AGE, hq: read })
        return read
      }
      const kept = (await orca.storage.get(store)) as { ssh?: string; hq?: Hq } | null
      const hq = kept?.ssh === ssh && kept.hq && typeof kept.hq === 'object' ? kept.hq : null
      hostMemo.set(id, { until: Date.now() + HQ_RETRY, hq })
      return hq
    })().finally(() => {
      if (hostReading.get(id) === p) hostReading.delete(id)
    })
    hostReading.set(id, p)
    return p
  }

  /** The company this Orca shows, from plugin storage once, then kept here; '' until one is picked (the first). */
  let picked: string | null = null
  const pickedKey = async (): Promise<string> => {
    if (picked === null) {
      const v = await Promise.resolve(orca.storage.get(ACTIVE)).catch(() => null)
      picked ??= typeof v === 'string' ? v : ''
    }
    return picked
  }

  /**
   * From the single-company settings to a companies list: the company of the host the panel read before (the
   * kept `hq` copy names it) takes over its log, "last looked" mark, stages and last read, once and only while it
   * has none of its own, so its Results lane does not start again from empty.
   */
  const carried = new Set<string>()
  const carryOver = async (co: CompanyRef, prefix: string): Promise<void> => {
    if (carried.has(co.key)) return
    carried.add(co.key)
    const bare = (v: string) => v.trim().replace(/^ssh:\/\//, '')
    const kept = (await Promise.resolve(orca.storage.get(HQ)).catch(() => null)) as { ssh?: string } | null
    if (!co.sshHost || typeof kept?.ssh !== 'string' || bare(kept.ssh) !== bare(co.sshHost)) return
    if ((await orca.storage.get(prefix + LOG)) != null || (await orca.storage.get(prefix + LOOKED)) != null) return
    for (const key of [LOG, LOOKED, STAGES, LAST]) {
      const v = await orca.storage.get(key)
      if (v != null) await orca.storage.set(prefix + key, v as never)
    }
  }

  /**
   * Where to run what, for the company this Orca shows.
   *
   * With a companies list (the `companies` setting, else the HQ file's `companies`): the picked company (else the
   * first). Its values are the neutral ones plus its own HQ config only: the host's, read over ssh, when it has an
   * sshHost, else this Mac's file. Its repoPath wins when the entry names one. No other company's value is left
   * over, and the single-company path settings do not apply.
   *
   * Without one (a mini, or a MacBook paired with one mini): neutral defaults, then this Mac's HQ config file, then
   * the ssh host's (it wins: `mergeHq`), then the plugin settings, which win over both. The ssh host itself comes
   * from the plugin setting or this Mac's file, never from the host.
   *
   * All of it is applied in one step, so a read that runs beside another never sees half of it.
   */
  const settings = async (): Promise<Settings> => {
    const local = await readHq()
    const s = (await orca.settings.get()) as Record<string, unknown>
    const fromSettings = companiesOf(s.companies)
    const companies = fromSettings.length ? fromSettings : companiesOf(local?.companies)
    if (companies.length) {
      const want = await pickedKey()
      const co = companies.find((c) => c.key === want) ?? companies[0]
      const prefix = `${co.key}:`
      await carryOver(co, prefix)
      const hq = co.sshHost ? await hostHq(co.sshHost, `${prefix}${HQ}`) : local
      resetCompany()
      const { sshHost: _, ...own } = hq ?? {}
      applyHq(own)
      return {
        key: co.key,
        prefix,
        companies,
        repo: co.repoPath || COMPANY.defaults.repoPath,
        node: COMPANY.defaults.nodePath,
        board: COMPANY.defaults.boardPath,
        ssh: co.sshHost,
        orca: COMPANY.defaults.orcaPath,
        notes: COMPANY.defaults.notesDir,
      }
    }
    const own = typeof s.sshHost === 'string' ? s.sshHost.trim() : ''
    const fromFile = typeof local?.sshHost === 'string' ? local.sshHost.trim() : ''
    const ssh = own || fromFile
    const host = ssh ? await hostHq(ssh, HQ) : null
    applyHq(mergeHq(local, host))
    const get = (key: string, fallback: string) =>
      typeof s[key] === 'string' && s[key] ? (s[key] as string) : fallback
    return {
      key: '',
      prefix: '',
      companies: [],
      repo: get('repoPath', COMPANY.defaults.repoPath),
      node: get('nodePath', COMPANY.defaults.nodePath),
      board: get('boardPath', COMPANY.defaults.boardPath),
      ssh,
      orca: get('orcaPath', COMPANY.defaults.orcaPath),
      notes: get('notesDir', COMPANY.defaults.notesDir),
    }
  }

  /** The switcher's list and the shown company, on every snapshot the panel gets. */
  const withCompany = (snap: Snapshot, s: Settings): Snapshot => ({
    ...snap,
    companies: s.companies.map((c) => ({ key: c.key, name: c.name })),
    company: s.key,
  })

  // With an ssh host set (the MacBook: the board, GitHub login and checkout live on the mini) every
  // command runs there over ssh; without one it runs here.
  const run: Run = async (file, args, cwd, timeoutMs) => {
    const { ssh } = await settings()
    if (!ssh) return localRun(file, args, cwd, timeoutMs)
    return overSsh(localRun, ssh)(file, args, cwd, timeoutMs)
  }
  const appendOn: Append = async (file, line) => {
    const { ssh } = await settings()
    if (!ssh) return append(file, line)
    await run('/bin/sh', ['-c', 'printf %s "$1" >> "$2"', '_', line, file], '/', 15_000)
  }

  const cli = async (args: string[], timeoutMs: number) => {
    const s = await settings()
    const out = JSON.parse(await run(s.orca, [...args, '--json'], s.repo, timeoutMs))
    if (out?.ok === false) throw new Error(String(out.error?.message ?? 'orca refused'))
    return out?.result ?? {}
  }

  // Orca's tasks that ask for him. A failure here says so but keeps the other rows.
  const orcaOf = async (prs: Row[]): Promise<{ rows: Row[]; ps: unknown; error: string }> => {
    try {
      const s = await settings()
      const [wt, repos, memo, ps] = await Promise.all([
        cli(['worktree', 'list'], 30_000),
        cli(['repo', 'list'], 30_000),
        notes(s.notes),
        // Each worktree's agents and their state. An Orca without it still lists the asks.
        cli(['worktree', 'ps'], 30_000).catch(() => ({ worktrees: [] })),
      ])
      // Only the company's repos: an Orca host that also holds another company's worktrees shows none of them.
      const theirs = (w: unknown) => {
        const repo = String((w as { repo?: unknown } | null)?.repo ?? '')
        return !repo || ofCompany(repo)
      }
      return {
        rows: orcaRows(wt.worktrees, repos.repos, memo, prs).filter(mine),
        ps: Array.isArray(ps.worktrees) ? ps.worktrees.filter(theirs) : ps.worktrees,
        error: '',
      }
    } catch (e) {
      return { rows: [], ps: [], error: `Orca tasks: ${e instanceof Error ? e.message : String(e)}` }
    }
  }

  const kit = async (args: string[], timeoutMs: number) => {
    const { repo, node } = await settings()
    return run(
      node,
      [join(repo, 'vendor/agent-kit/bin/agent-kit.mjs'), 'review', ...args],
      repo,
      timeoutMs,
    )
  }

  /** Every task on the board, as its CLI lists them. */
  const boardList = async (): Promise<BoardTask[]> => {
    const { board } = await settings()
    const list = JSON.parse(
      await run(`${board}/bin/herdr-projects`, ['list', '--json'], board, 30_000),
    )
    return Array.isArray(list) ? (list as BoardTask[]) : []
  }

  /** The board's record of each open task and of those done today (facts.ts), in one run on the host. */
  const boardFacts = async (since: number): Promise<Facts> => {
    const { board, node } = await settings()
    return parseFacts(await run(node, ['-e', FACTS_SCRIPT, board, String(since)], board, 30_000))
  }

  /** Open You: tasks and agent asks, each with its description from task.json. */
  const boardTasks = async (list: BoardTask[]): Promise<BoardTask[]> => {
    const { board } = await settings()
    const open = list.filter(
      (t) =>
        t.state !== 'done' &&
        t.stage !== 'done' &&
        (/^you:/i.test(t.title ?? '') || (t.state === 'blocked' && t.stage === 'asks')),
    )
    return Promise.all(
      open.map(async (t) => {
        try {
          const [repo, n] = t.id.split('/')
          const file = JSON.parse(
            await run('/bin/cat', [`${board}/tasks/${repo}/${n}/task.json`], board, 5_000),
          )
          return { ...t, description: String(file.description ?? ''), at: file.at }
        } catch {
          return t
        }
      }),
    )
  }

  /** The status bar item: how many things wait for him, so he sees it without opening the panel. */
  const showCount = (snap: Snapshot, s: Settings) => {
    if (!snap.at) return
    const rows = inScope(snap.rows, false)
    const n = rows.length
    const act = rows.filter((r) => r.group !== 'do').length
    // With two companies the count is the shown one's, so it says whose.
    const name = s.companies.length > 1 ? `${s.companies.find((c) => c.key === s.key)?.name ?? ''}: ` : ''
    void Promise.resolve(
      orca.statusBar?.update({
        id: 'waiting',
        text: `${name}${n ? `${n} waiting for you` : 'Nothing waits'}`,
        tone: act ? 'danger' : n ? 'warning' : 'success',
        tooltip: n
          ? `${act} to decide or approve, ${n - act} to do. Press to open the right sidebar.`
          : 'No spec, result, PR, ask or task waits for you.',
      }),
    ).catch(() => {})
  }

  /** His 'last looked' mark and what closed since: the Results lane, plus the arrival hours. */
  const lookedOf = async (log: LogEntry[], prefix: string): Promise<Pick<Snapshot, 'looked' | 'results' | 'hours' | 'heat'>> => {
    // First run: the mark starts now, so the lane is not filled with history.
    let looked = (await orca.storage.get(prefix + LOOKED)) as number | null
    if (typeof looked !== 'number') {
      looked = Date.now()
      await orca.storage.set(prefix + LOOKED, looked as never)
    }
    return { looked, results: results(log, looked).slice(0, 50), hours: arrivalHours(log), heat: heat(log, Date.now()) }
  }

  /** Each product's stage, from the loop; read at most hourly, the last good answer when it fails. */
  const stagesRead = async (partial: string[]): Promise<ProductStage[]> => {
    const { prefix } = await settings()
    if (!COMPANY.stages.command.length) return []
    const cached = (await orca.storage.get(prefix + STAGES)) as { at: number; stages: ProductStage[] } | null
    if (cached && Date.now() - cached.at < COMPANY.stages.maxAgeMs) return cached.stages
    try {
      const { repo, node } = await settings()
      const [script, ...rest] = COMPANY.stages.command
      const stages = stagesOf(JSON.parse(await run(node, [join(repo, script), ...rest], repo, 60_000)))
      await orca.storage.set(prefix + STAGES, { at: Date.now(), stages } as never)
      return stages
    } catch (e) {
      partial.push(`stages: ${e instanceof Error ? e.message : String(e)}`)
      return cached?.stages ?? []
    }
  }

  /** A read of a company that is no longer the one shown: it is dropped, nothing of it is kept or posted. */
  class Switched extends Error {}

  // One read at a time per company: a second panel or a refresh press joins the running one.
  const reading = new Map<string, Promise<Snapshot>>()
  const read = async (): Promise<Snapshot> => {
    const s0 = await settings()
    const running = reading.get(s0.key)
    if (running) return running
    const p = (async () => {
      const { key, prefix } = s0
      /** Still the company shown? Else this read stops here (its values may be the other company's now). */
      const same = async () => {
        if ((await settings()).key !== key) throw new Switched()
      }
      let snap: Snapshot
      try {
        // The company's repos only: GitHub is asked about no other company's PRs (agent-kit review list --repos).
        const scope = COMPANY.repos.length ? ['--repos', COMPANY.repos.join(',')] : []
        const data = JSON.parse(await kit(['list', '--json', ...scope], 90_000))
        await same()
        const listed = toRows(data).filter(mine)
        const own = await orcaOf(listed.filter((r) => r.kind === 'pr'))
        await same()
        const errs = companyErrors(partialOf(data))
        const partial = [...(own.error ? [own.error] : []), ...errs.partial]
        // The board's own asks: a failure here is a partial read, not a failed one. A task the review list
        // holds as a spec, design or result stays its row; one it holds as "needs you" gets the board's row,
        // which knows whether an agent works on it and what its description asks.
        let board: Snapshot['rows'] = []
        let tasks: BoardTask[] = []
        try {
          // One board can hold several companies' repos: only this company's tasks.
          tasks = (await boardList()).filter((t) => mine({ id: String(t.id ?? '') }))
          await same()
          board = boardRows(
            await boardTasks(tasks),
            new Set(listed.filter((r) => !TASK_KINDS.has(r.kind)).map((r) => r.task).filter(Boolean)),
          )
        } catch (e) {
          if (e instanceof Switched) throw e
          partial.push(`work board: ${e instanceof Error ? e.message : String(e)}`)
        }
        // Who did what and when. Without it the rows still show, with no history and no agent times.
        const today = startOfDay(Date.now())
        let facts: Facts = NO_FACTS
        if (tasks.length)
          try {
            facts = await boardFacts(today)
          } catch (e) {
            partial.push(`handoffs: ${e instanceof Error ? e.message : String(e)}`)
          }
        const onBoard = new Set(board.map((r) => r.task))
        const reviewRows = listed.filter((r) => !(TASK_KINDS.has(r.kind) && onBoard.has(r.task)))
        const stages = await stagesRead(partial)
        await same()
        const waiting = withStages(order([...own.rows, ...reviewRows, ...board]), stages)
        // A source that failed or answered in part may hide rows: nothing closes then.
        const complete = !partial.some((p) => !/^(stages|handoffs):/.test(p))
        const log = updateLog(((await orca.storage.get(prefix + LOG)) as LogEntry[] | null) ?? [], waiting, Date.now(), complete)
        await same()
        await orca.storage.set(prefix + LOG, log as never)
        const byId = new Map(tasks.map((t) => [t.id, t]))
        const rows = waiting.map((r) => {
          const t = r.task ? byId.get(r.task) : undefined
          const verdict = verdictOf(t?.review)
          const note = r.note || errs.notes.get(prKeyOf(r))
          return {
            ...r,
            summary: r.summary.length > MEMO_MAX ? `${r.summary.slice(0, MEMO_MAX)}\n\n(cut: open its links for the rest)` : r.summary,
            hand: handOfRow(r),
            ...(verdict ? { verdict } : {}),
            ...(note ? { note } : {}),
            history: historyOf(r.id, t ?? null, facts, log),
          }
        })
        // His rows are his: an agent's row is a board task or an Orca worktree that does not wait for him.
        const yours = new Set([...rows.map((r) => r.task).filter(Boolean), ...rows.map((r) => r.id)])
        const paths = new Set(Object.values(facts.tasks).map((f) => f.worktree).filter(Boolean))
        const agents: AgentRow[] = [
          ...agentRows(tasks, facts, log, yours, Date.now()),
          ...orcaAgentRows(own.ps, paths, yours),
        ].filter(mine)
        // The company's own amber and blue (its HQ config); else, with a single company or one on this Mac, the theme
        // built here; else the kit's.
        const tone = COMPANY.tones ?? (s0.companies.length && s0.ssh ? null : await tones())
        snap = {
          rows,
          at: Date.now(),
          error: '',
          partial,
          repos: COMPANY.repos,
          stages,
          ...(await lookedOf(log, prefix)),
          agents,
          handed: handedRows(tasks, facts, log, today).filter(mine),
          idle: idleOf(tasks, yours),
          // No HQ config: his marker says Y for "you".
          people: { owner: COMPANY.owner === 'the owner' ? '' : COMPANY.owner, ceo: COMPANY.ceo.name },
          ...(tone ? { tones: tone } : {}),
        }
        await same()
      } catch (e) {
        if (e instanceof Switched) return withCompany(await lastOf(orca, prefix), s0)
        const last = await lastOf(orca, prefix)
        snap = { ...last, error: e instanceof Error ? e.message : String(e) }
      }
      snap = withCompany(snap, s0)
      await orca.storage.set(prefix + LAST, snap as never)
      orca.panels.post('review.changed', { at: snap.at })
      showCount(snap, s0)
      return snap
    })().finally(() => {
      if (reading.get(s0.key) === p) reading.delete(s0.key)
    })
    reading.set(s0.key, p)
    return p
  }

  // An approve can wait minutes for the board (agent-kit polls up to 4), longer than a panel
  // request may take: answer at once, post the outcome when it ends.
  const act = (id: string, args: string[], started: string): ActionResult => {
    void (id.startsWith(ORCA_ID) ? toOrca(id, args) : kit(args, 6 * 60_000))
      .then(
        (out) => ({ id, ok: true, message: out.trim().split('\n').pop() || 'Done.' }),
        (e) => ({ id, ok: false, message: e instanceof Error ? e.message : String(e) }),
      )
      .then((done) => {
        orca.panels.post('review.done', done)
        return read()
      })
    return { ok: true, message: started }
  }

  // An Orca task: a fresh agent in its worktree gets the decision (the one that asked has ended its turn).
  async function toOrca(id: string, args: string[]): Promise<string> {
    const row = (await lastOf(orca, (await settings()).prefix)).rows.find((r) => r.id === id)
    if (!row) throw new Error('It left the list: Refresh.')
    const path = id.slice(ORCA_ID.length)
    const what = args[0] === 'back' ? 'back' : 'approve'
    const prompt = orcaPrompt(row, what, args[2] ?? '')
    await cli(
      ['agent', 'launch', '--worktree', `path:${path}`, '--agent', 'claude', '--prompt', prompt],
      60_000,
    )
    // In progress again, so the row leaves the list until the agent hands it back.
    await cli(
      [
        'worktree',
        'set',
        '--worktree',
        `path:${path}`,
        '--workspace-status',
        'in-progress',
        '--read',
      ],
      30_000,
    )
    return what === 'back'
      ? `${row.ref}: sent back to its agent.`
      : `${row.ref}: approved, its agent goes on.`
  }

  const TASK = /^[a-z0-9-]+\/\d+$/i
  /** The board's CLI: report (his own You: task is done) and tell (a message to the task's agent). */
  const board = async (args: string[]) => {
    const { board: dir } = await settings()
    return run(`${dir}/bin/herdr-projects`, args, dir, 30_000)
  }
  const inbox = async (e: Parameters<typeof inboxLine>[1]) => {
    const { board: dir } = await settings()
    await appendOn(`${dir}/ceo-inbox.jsonl`, inboxLine(now(), e))
  }
  const finish = async (work: () => Promise<string>, ok: string): Promise<ActionResult> => {
    try {
      await work()
      void read()
      return { ok: true, message: ok }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  }

  orca.panels.handle('task.done', async ({ task, kind, title, text }) => {
    if (!TASK.test(task)) return { ok: false, message: 'Not a board task id.' }
    const words = (text ?? '').trim()
    if (kind === 'you')
      return finish(async () => {
        await board([
          'report',
          task,
          '--state',
          'done',
          '--msg',
          `${COMPANY.owner} did it (Orca)${words ? `: ${words}` : ''}`,
        ])
        // The CEO reads this line at its next run (it is not woken).
        await inbox({
          task,
          event: 'done',
          title,
          msg: `${COMPANY.owner} marked it done in Orca${words ? `: ${words}` : ''}`,
        })
        return ''
      }, 'Marked done; the CEO is told.')
    return finish(
      () => board(['tell', task, `${COMPANY.owner}: ${words || 'done, carry on.'}`]),
      'Told the agent: done, carry on.',
    )
  })
  /** A task's description as its task.json holds it now (the board has no command that prints it alone). */
  const descriptionOf = async (task: string): Promise<string> => {
    const { board: dir } = await settings()
    const [repo, n] = task.split('/')
    const file = JSON.parse(await run('/bin/cat', [`${dir}/tasks/${repo}/${n}/task.json`], dir, 5_000))
    return String(file?.description ?? '')
  }
  orca.panels.handle('task.answer', async ({ task, kind, title, text }) => {
    const words = text.trim()
    if (!TASK.test(task)) return { ok: false, message: 'Not a board task id.' }
    if (!words) return { ok: false, message: 'Write your answer first.' }
    if (kind === 'you')
      // A You: task has no agent to tell: his words go into the task itself, and the CEO hears of them.
      return finish(async () => {
        const day = now().toISOString().slice(0, 10)
        const desc = (await descriptionOf(task)).trimEnd()
        const answer = `Answer from ${COMPANY.owner} (${day}, Orca): ${words}`
        await board(['describe', task, desc ? `${desc}\n\n${answer}` : answer])
        await inbox({ task, event: 'feedback', title, msg: `${COMPANY.owner} answered "${title}": ${words}` })
        return ''
      }, 'Your answer is in the task; the CEO is told.')
    return finish(() => board(['tell', task, `${COMPANY.owner}: ${words}`]), "Sent to the task's agent.")
  })

  orca.panels.handle('review.list', async ({ fresh }) => {
    // Cached rows answer at once; the read (GitHub, the board) runs behind them and arrives as
    // `review.changed`. Only a pressed Refresh waits for its answer.
    const s = await settings()
    const last = withCompany(await lastOf(orca, s.prefix), s)
    if (fresh) return read()
    if (!last.at || Date.now() - last.at > REFRESH_MS) void read()
    return last
  })

  // The switcher: another company of the list. Its last read answers at once (never a row of the one before);
  // a new read follows and arrives as `review.changed`. Kept in plugin storage: this Orca opens on it next time.
  orca.panels.handle('company.pick', async ({ key }) => {
    const before = await settings()
    if (before.companies.some((c) => c.key === key)) {
      picked = key
      await orca.storage.set(ACTIVE, key as never)
    }
    const s = await settings()
    const last = withCompany(await lastOf(orca, s.prefix), s)
    showCount(last, s)
    if (!last.at || Date.now() - last.at > REFRESH_MS) void read()
    return last
  })

  if (poll) {
    void settings().then(async (s) => showCount(await lastOf(orca, s.prefix), s))
    void read()
    const timer = setInterval(() => void read(), REFRESH_MS)
    ;(timer as { unref?: () => void }).unref?.()
  }
  orca.panels.handle('looked.mark', async () => {
    const s = await settings()
    const looked = now().getTime()
    await orca.storage.set(s.prefix + LOOKED, looked as never)
    const last = await lastOf(orca, s.prefix)
    const log = ((await orca.storage.get(s.prefix + LOG)) as LogEntry[] | null) ?? []
    // Saved too: a plain review.list answers from LAST, which must not bring the old results back.
    const next = { ...last, ...(await lookedOf(log, s.prefix)) }
    await orca.storage.set(s.prefix + LAST, next as never)
    orca.panels.post('review.changed', { at: next.at })
    return { looked }
  })
  orca.panels.handle('review.approve', async ({ id }) => {
    // agent-kit refuses a result whose PR still waits on GitHub; say so at once, with the order to follow.
    // This plugin never approves on GitHub itself: that is Christoph's own review, as him (agent-kit pr-review.mjs).
    const gated = (await lastOf(orca, (await settings()).prefix)).rows.find((r) => r.id === id)?.github
    if (gated)
      return {
        ok: false,
        message: `Approve ${gated.key} on GitHub first, then Refresh and approve here.`,
      }
    return act(id, ['approve', id], 'Approving…')
  })
  orca.panels.handle('review.back', async ({ id, text }) => {
    const words = text.trim()
    if (!words) return { ok: false, message: 'Write what should change first.' }
    return act(id, ['back', id, words], 'Sending back…')
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  activateWith(orca, realRun, undefined, undefined, true)
}
