// The board's own record of each task, read in one go on the Orca host: its times (created, started, stuck
// since, merged), what was said to its agent (said-by.jsonl), its reviews, and the events the board sent the
// CEO about it (ceo-inbox.jsonl). `herdr-projects list --json` says how a task stands; this says since when
// and who did what. The worker runs FACTS_SCRIPT with node (over ssh from another Mac); parseFacts is pure.

export interface TaskFacts {
  id: string
  title: string
  stage: string
  created: number
  /** When the task last changed, ms. */
  at: number
  /** Since when it has been in its state, ms; 0 when the board does not say. */
  since: number
  /** When its agent first started, ms; 0 for a task no agent ran. */
  startedAt: number
  mergedAt: number
  /** The agent's own block, when it reported one. */
  blocked: { at: number; kind: string; msg: string } | null
  /** The tasks it waits behind. */
  after: string[]
  pr: string
  prState: string
  model: string
  worktree: string
  /** The agent's last words, cut. */
  said: string
  /** The board's link to its report, '' when none. */
  report: string
  watch: { msg: string; progress: number; eta: number; at: number } | null
  /** Who typed what into its agent: `board` (prompts), `you` (a tell from the CEO or the owner). */
  saidBy: { by: string; head: string; at: number }[]
  reviews: { round: number; at: number; meets: boolean; counts: Record<string, number> }[]
}

/** One line of the CEO inbox about a task. `from` is set for the owner's own lines from this panel. */
export interface InboxEvent {
  at: number
  id: string
  kind: string
  event: string
  msg: string
  from: string
}

export interface Facts {
  tasks: Record<string, TaskFacts>
  inbox: InboxEvent[]
  /** The board has a CEO inbox: a CEO drives this board. */
  ceo: boolean
}

export const NO_FACTS: Facts = { tasks: {}, inbox: [], ceo: false }

/**
 * Runs as `node -e FACTS_SCRIPT <board data folder> <since ms>`: every task that is not done, and those done
 * since `since`, each cut to what the panel shows, then the inbox lines about them (the newest 40 per task).
 * Plain JavaScript for any Node, no backticks (it travels as one shell word over ssh).
 */
export const FACTS_SCRIPT = String.raw`
const fs = require("fs"), path = require("path");
const dir = process.argv[1], since = Number(process.argv[2]) || 0;
const num = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch (e) { return ""; } };
const list = (d) => { try { return fs.readdirSync(d); } catch (e) { return []; } };
const out = { v: 1, tasks: [], inbox: [], ceo: fs.existsSync(path.join(dir, "ceo-inbox.jsonl")) };
const ids = new Set();
for (const repo of list(path.join(dir, "tasks"))) {
  for (const n of list(path.join(dir, "tasks", repo))) {
    if (!/^\d+$/.test(n)) continue;
    const base = path.join(dir, "tasks", repo, n);
    let t;
    try { t = JSON.parse(fs.readFileSync(path.join(base, "task.json"), "utf8")); } catch (e) { continue; }
    if (!t || typeof t !== "object" || t.archivedAt) continue;
    if (t.stage === "done" && Math.max(num(t.mergedAt), num(t.at)) < since) continue;
    const saidBy = [];
    for (const line of read(path.join(base, "said-by.jsonl")).split("\n").slice(-80)) {
      if (!line) continue;
      try {
        const s = JSON.parse(line);
        const head = str(s.head, 260);
        const last = saidBy[saidBy.length - 1];
        if (last && last.by === s.by && last.head === head) continue;
        saidBy.push({ by: str(s.by, 20), head: head, at: num(s.at) });
      } catch (e) {}
    }
    const w = t.watch && typeof t.watch === "object" ? t.watch : null;
    const b = t.blocked && typeof t.blocked === "object" ? t.blocked : null;
    const reviews = (Array.isArray(t.reviews) ? t.reviews : []).slice(-6).map((r) => {
      const counts = {};
      for (const f of Array.isArray(r && r.findings) ? r.findings : []) {
        const k = str(f && f.severity, 20) || "finding";
        counts[k] = (counts[k] || 0) + 1;
      }
      return { round: num(r && r.round), at: num(r && r.at), meets: !!(r && r.meets === true), counts: counts };
    });
    const id = repo + "/" + n;
    ids.add(id);
    out.tasks.push({
      id: id, title: str(t.title, 200), stage: str(t.stage, 30), created: num(t.created), at: num(t.at),
      since: num(t.since), startedAt: num(t.startedAgentAt) || num(t.workAt), mergedAt: num(t.mergedAt),
      blocked: b ? { at: num(b.at), kind: str(b.kind, 20), msg: str(b.msg, 300) } : null,
      after: (Array.isArray(t.after) ? t.after : []).map(String).slice(0, 8),
      pr: str(t.pr, 200), prState: str(t.prState, 20),
      model: str(t.model, 60) || str(t.on, 60) || str(t.settings && t.settings["worker.agent"], 60),
      worktree: str(t.worktree, 400), said: str(t.said || t.summary, 500), report: str(t.report && t.report.link, 300),
      watch: w ? { msg: str(w.msg, 200), progress: num(w.progress), eta: num(w.eta), at: num(w.at) } : null,
      saidBy: saidBy.slice(-24), reviews: reviews
    });
  }
}
const per = {};
for (const line of read(path.join(dir, "ceo-inbox.jsonl")).split("\n").slice(-8000)) {
  if (!line) continue;
  try {
    const e = JSON.parse(line);
    const id = str(e.id, 80);
    if (!ids.has(id)) continue;
    (per[id] = per[id] || []).push({
      at: Date.parse(e.at) || 0, id: id, kind: str(e.kind, 30), event: str(e.event, 30), msg: str(e.msg, 320), from: str(e.from, 40)
    });
  } catch (e) {}
}
for (const id of Object.keys(per)) for (const e of per[id].slice(-40)) out.inbox.push(e);
process.stdout.write(JSON.stringify(out));
`

type Json = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** The script's answer as Facts; anything that is not its shape reads as nothing. */
export function parseFacts(text: string): Facts {
  let data: Json
  try {
    data = JSON.parse(text) as Json
  } catch {
    throw new Error('the board facts are not JSON')
  }
  const tasks: Record<string, TaskFacts> = {}
  for (const t of Array.isArray(data?.tasks) ? (data.tasks as Json[]) : []) {
    const id = str(t?.id)
    if (!id) continue
    const b = t.blocked && typeof t.blocked === 'object' ? (t.blocked as Json) : null
    const w = t.watch && typeof t.watch === 'object' ? (t.watch as Json) : null
    tasks[id] = {
      id,
      title: str(t.title),
      stage: str(t.stage),
      created: num(t.created),
      at: num(t.at),
      since: num(t.since),
      startedAt: num(t.startedAt),
      mergedAt: num(t.mergedAt),
      blocked: b ? { at: num(b.at), kind: str(b.kind), msg: str(b.msg) } : null,
      after: Array.isArray(t.after) ? (t.after as unknown[]).map(str).filter(Boolean) : [],
      pr: str(t.pr),
      prState: str(t.prState),
      model: str(t.model),
      worktree: str(t.worktree),
      said: str(t.said),
      report: str(t.report),
      watch: w ? { msg: str(w.msg), progress: num(w.progress), eta: num(w.eta), at: num(w.at) } : null,
      saidBy: (Array.isArray(t.saidBy) ? (t.saidBy as Json[]) : []).map((s) => ({
        by: str(s?.by),
        head: str(s?.head),
        at: num(s?.at),
      })),
      reviews: (Array.isArray(t.reviews) ? (t.reviews as Json[]) : []).map((r) => ({
        round: num(r?.round),
        at: num(r?.at),
        meets: r?.meets === true,
        counts: (r?.counts && typeof r.counts === 'object' ? r.counts : {}) as Record<string, number>,
      })),
    }
  }
  const inbox: InboxEvent[] = (Array.isArray(data?.inbox) ? (data.inbox as Json[]) : [])
    .filter((e) => str(e?.id))
    .map((e) => ({
      at: num(e.at),
      id: str(e.id),
      kind: str(e.kind),
      event: str(e.event),
      msg: str(e.msg),
      from: str(e.from),
    }))
  return { tasks, inbox, ceo: data?.ceo === true }
}
