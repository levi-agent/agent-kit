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
  /** The repos shown by default (the HQ config's `repos`, known to the worker only); empty: all. */
  repos?: string[]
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
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after a read. */
    'review.changed': Snapshot
    /** An approve or send back ended. */
    'review.done': ActionResult & { id: string }
  }
}
