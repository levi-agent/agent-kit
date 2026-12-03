/** Who can hold a task: the owner, an agent, or the CEO (the agent that runs the company's board). */
export type Party = 'you' | 'agent' | 'ceo'

/** Whose turn a task is, and who handed it over (handoff.ts). */
export interface Hand {
  holder: Party
  /** Who handed it to the holder; '' when no source says. */
  from: Party | ''
  /** When it changed hands, ms; 0 when no source says. */
  since: number
}

/** One line of a task's handoff history: who said or handed what to whom. */
export interface Handoff {
  at: number
  /** reviewer: the board's reviewing agent. */
  from: Party | 'reviewer'
  /** '' for a note of the party itself (an agent's error, a review verdict). */
  to: Party | ''
  text: string
}

/** One thing that waits for the owner, shaped for the panel from agent-kit's `review list --json`. */
export interface Row {
  /** The board id (`maelstrom/671`) or the PR id (`pr:owner/repo#12`); approve and back take it. */
  id: string
  /** What the row is called: `MB-671`, `MB-671 #779`, `leverage#1866`. */
  ref: string
  /**
   * spec, design, result, plan, stuck, pr, or a board task that waits for him: you (a You: task, no agent),
   * ask (an agent's question), permission (an agent waits for his OK), auth (an agent waits for a login or key).
   */
  kind: string
  /** A You: task's own ask (its description's `Ask:` line), shown when the task is opened. */
  ask?: string
  /**
   * A board task's one action for him, verb first ("Request indexing for 4 wave.dance pages"): the card's first
   * line, after "You:". From the board's msg (`<minutes> min: <verb> <what>`), else the Ask line, else the title.
   */
  action?: string
  /** The minutes his step takes, when the msg, the Ask line or the title says. */
  minutes?: number
  /** decide (his answer or yes starts work), approve (merge it, on GitHub or here), do (a step only he can take). */
  group: 'decide' | 'approve' | 'do'
  /** What his action unblocks, one short line. */
  unblocks: string
  /** Higher first within a group: what it unblocks, then how long it waits. */
  rank: number
  product: string
  /** The GitHub repo a review row belongs to; the repo filter reads it; none: always shown. */
  repo?: string
  /** One line: what it is. */
  line: string
  /** Why it needs him, one line: the gate reason, the board's word. */
  why: string
  /** The decision memo above its hard stop, Markdown; empty when none. */
  summary: string
  links: { url: string; label: string }[]
  ci: string
  /** When it started waiting, ms. */
  at: number
  /** The review list's own approve applies (not for PRs: those are approved on GitHub, nor board tasks). */
  canApprove: boolean
  /** Board task id (`maelstrom/600`) for a row the board holds; empty otherwise. */
  task: string
  /**
   * A result whose PR still waits for the owner's approval on GitHub (a CODEOWNERS path, a new runtime
   * dependency): he approves it there first, as himself; agent-kit refuses the board's approve until then.
   * Null when nothing waits on GitHub.
   */
  github: { key: string; url: string } | null
  /** The loop stage this ask unblocks (stages.ts); '' or missing when it belongs to no product. */
  stage?: string
  /** The product id the stage came from (ops/loop/products.json), '' when none. */
  productKey?: string
  /** Who holds it (him) and who handed it to him, since when. */
  hand?: Hand
  /** Its handoff history, oldest first (the board's task events, what was said to its agent, the wait log). */
  history?: Handoff[]
  /** The board review's verdict on a result ("pass, 2 minor"); '' or missing when none. */
  verdict?: string
  /** A quiet word about how it was read ("only the first 100 files were read"): shown on this row only. */
  note?: string
}

/** A task an agent holds: working on it, or stuck (handoff.ts agentRows, from the board and Orca). */
export interface AgentRow {
  /** The board id (`maelstrom/716`) or `orca:<worktree path>`. */
  id: string
  ref: string
  /** Board task id, '' for an Orca worktree. */
  task: string
  state: 'working' | 'stuck'
  /** Why it is stuck: error (failed, stopped without a summary), limit (a time, token or rate limit, or paused),
   *  waits (behind another task), prompt (an Orca agent waits at a prompt); '' while working. */
  why: 'error' | 'limit' | 'waits' | 'prompt' | ''
  line: string
  product: string
  repo?: string
  /** Working: the agent's own progress line. Stuck: the board's reason, one line. */
  now: string
  /** 0 to 100 when the agent reported it; missing otherwise (never a guess). */
  progress?: number
  /** Minutes left, when the agent reported them. */
  eta?: number
  /** The model it runs on, as people say it ("Fable 5.2"); '' when unknown. */
  model: string
  /** When it started working, or got stuck, ms. */
  since: number
  hand: Hand
  /** Stuck only: what the CEO does about it. */
  ceo?: CeoPlan
  links: { url: string; label: string }[]
  history: Handoff[]
}

/** The CEO's plan for a stuck task: its last action on it, the board's own rule, or none yet. */
export interface CeoPlan {
  /** told: the CEO's last words to its agent since it got stuck. queued: the board starts it by itself.
   *  none: no action yet ("CEO looks at it"). */
  kind: 'told' | 'queued' | 'none'
  text: string
  /** A few words for the narrow column. */
  short: string
  /** When the CEO acted, or when the board told the CEO (none); 0 when unknown. */
  at: number
  /** No action although the CEO has known for over 12 hours. */
  late: boolean
}

/** A task an agent finished today: handed back to the owner as a result. */
export interface HandedRow {
  id: string
  ref: string
  task: string
  line: string
  product: string
  repo?: string
  /** How the board says it ended. merged: its PR merged. none: "No change needed." closed: closed with words
   *  (replaced, superseded, done by hand). */
  kind: 'merged' | 'none' | 'closed'
  note: string
  at: number
  link: { url: string; label: string } | null
  history: Handoff[]
}

/** One product's stage today, from the loop (`pnpm loop stages`). */
export interface ProductStage {
  product: string
  stage: string
  /** What blocks its next stage, the loop's words. */
  blocker: string
}

/** One ask in the log of when asks open and close (log.ts). closed is 0 while it is open. */
export interface LogEntry {
  id: string
  ref: string
  line: string
  product: string
  kind: string
  opened: number
  /** When the panel first read it (arrival hour). */
  seen: number
  closed: number
}

export interface Snapshot {
  rows: Row[]
  /** When the list was read, ms; 0 before the first read. */
  at: number
  /** Why the last read failed, when it did; rows are then the last good ones. */
  error: string
  /** Repos the review list could not read (agent-kit's `errors`). */
  partial: string[]
  /** The company's repos (the HQ config's `repos`): the worker reads and sends only these; empty: all. */
  repos?: string[]
  /** The companies this panel switches between (the `companies` setting); fewer than two: no switcher. */
  companies?: { key: string; name: string }[]
  /** The company this snapshot is of (its key); '' for the one company of the single-company settings. */
  company?: string
  /** Each product's stage today; empty before the first read of the loop. */
  stages?: ProductStage[]
  /** His 'last looked' mark, ms: Results are the asks closed after it. */
  looked?: number
  /** Asks closed after the mark, newest first (the Results lane). */
  results?: LogEntry[]
  /** Asks first read in each hour of the day, local time (24 numbers): when to look. */
  hours?: number[]
  /** Asks open per hour, last 7 days, oldest day first (log.ts heat); -1 for hours to come. */
  heat?: number[][]
  /** Tasks agents hold: working, then stuck. */
  agents?: AgentRow[]
  /** Tasks agents finished since local midnight, newest first. */
  handed?: HandedRow[]
  /** Board tasks on nobody's desk: not started, and stopped by hand. */
  idle?: { todo: number; stopped: number }
  /** The names behind the markers: the owner and the CEO. */
  people?: { owner: string; ceo: string }
  /** The two theme colours Orca does not hand to a frame (amber and blue), per mode, from the installed theme. */
  tones?: Tones
}

export interface Tones {
  dark: { warn: string; blue: string }
  light: { warn: string; blue: string }
}

export interface ActionResult {
  ok: boolean
  message: string
}

declare module 'orca' {
  interface PluginRequests {
    /** The last list the worker read; `fresh` reads it again first. */
    'review.list': { input: { fresh?: boolean }; output: Snapshot }
    /** The review list's approve: a spec or design builds, a result merges. */
    'review.approve': { input: { id: string }; output: ActionResult }
    /** A board task he did (You: task: marked done on the board) or answered (an agent's ask). */
    'task.done': {
      input: { task: string; kind: 'you' | 'ask'; title: string; text?: string }
      output: ActionResult
    }
    /**
     * His answer on a board task: a You: task gets it written into its description (the board's describe) and a
     * line in the CEO inbox; an agent's ask gets it as a message (the board's tell).
     */
    'task.answer': {
      input: { task: string; kind: 'you' | 'ask'; title: string; text: string }
      output: ActionResult
    }
    /** Sends a spec, design or result back to its agent with these words. */
    /** Sets 'last looked' to now: the Results lane starts again from here. */
    'looked.mark': { input: Record<string, never>; output: { looked: number } }
    'review.back': { input: { id: string; text: string }; output: ActionResult }
    /** Shows another company of the list (remembered by this Orca); answers its last read at once. */
    'company.pick': { input: { key: string }; output: Snapshot }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after a read: the panel asks for the list again (a post is at most 256 KiB,
     *  a request's answer 1 MiB). */
    'review.changed': { at: number }
    /** An approve or send back ended. */
    'review.done': ActionResult & { id: string }
  }
}
