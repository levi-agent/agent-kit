// What the review list mod shows and does, without any UI: the rows from `agent-kit review list --json`,
// their labels, the keys and the commands they run. main.js draws it; test/review-app-mod.test.mjs tests it.
// No imports: this file is loaded by the Herdr app (gpui-shell) and by node alike.

export const KIND = { spec: "spec", design: "design", result: "result", plan: "plan", stuck: "stuck", pr: "GitHub", needs: "needs" };
export const APPROVES = { spec: "approve + build", design: "approve + build", plan: "approve + build", result: "approve + merge", stuck: "repair" };
/** What a on a "needs" row says (src/lib/review.mjs NEEDS_HOW, in this mod's keys): nothing approves it here. */
export const NEEDS_HOW = "nothing to approve here: answer it (b sends your words to its agent), or do what it asks";
const TYPE = { artifact: "Artifact", pr: "PR", video: "Video", image: "Screenshot", link: "Link", brief: "Brief", report: "Report" };
const MINUTE = 60 * 1000;

/** The rows, newest first, from the JSON the CLI prints; an error line when it printed none. */
export function parseList(stdout) {
  let data;
  try {
    data = JSON.parse(String(stdout ?? ""));
  } catch {
    return { items: [], errors: ["agent-kit review list --json printed no JSON"] };
  }
  const items = Array.isArray(data?.items) ? data.items.filter((it) => it && it.id && it.kind) : [];
  items.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  return { items, errors: Array.isArray(data?.errors) ? data.errors.map(String) : [] };
}

/** "12m", "2h 5m", "3d": the same as the herdr pane. */
export function age(at, now = Date.now()) {
  if (!at) return "";
  const m = Math.max(0, Math.floor((now - at) / MINUTE));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** The PR a row waits on GitHub for: a PR row's own, a result's folded PR (`pr`); null for none. */
export const prOf = (it) => (it?.kind === "pr" ? it : it?.pr ?? null);

/** Whether he approved the row's PR at an older commit and must approve its head again (the pane's ! mark). */
export const again = (it) => Boolean(it?.headMoved || prOf(it)?.headMoved);

/**
 * One row: kind, product, age, one line. A row whose PR he must approve again says "again" where the kind stands,
 * a folded result too: this list has no mark column, so the word tells it from a PR he never approved.
 */
export function row(it, now = Date.now()) {
  return { id: String(it.ref || it.key || ""), kind: again(it) ? "again" : KIND[it.kind] ?? it.kind, product: String(it.product ?? it.repo ?? ""), age: age(it.at, now), line: String(it.line || it.title || "") };
}

/** The header: how many wait, and how many of them on GitHub (a result with its PR folded in counts there too). */
export function header(items) {
  const gh = items.filter((it) => prOf(it) || it.github).length;
  return `Review list · ${items.length} waiting${gh ? ` (${gh} on GitHub)` : ""}`;
}

/** The links of the detail, numbered 1 to 9 by their place; a PR row's own URL first. */
export function links(it) {
  const out = [];
  const seen = new Set();
  const add = (url, label, type) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, label: label ?? "", type: type ?? "link" });
  };
  if (it.kind === "pr") add(it.url, "Pull request", "pr");
  for (const l of it.links ?? []) add(l.url, l.label, l.type ?? (it.kind === "pr" ? "pr" : "artifact"));
  return out;
}

/** A link's name: its type, then its label; the label alone when it already says the type. */
export function linkName(l) {
  const type = TYPE[l.type] ?? "Link";
  const label = String(l.label ?? "").trim();
  if (!label) return type;
  if (label.toLowerCase().startsWith(type.toLowerCase()) || (l.type === "pr" && /^pull request/i.test(label))) return label;
  return `${type}: ${label}`;
}

/**
 * The decision memo's summary (rules/decision-memo.md) as the detail's first lines: a section name as a heading,
 * every other line as text, Markdown bold dropped. None for a brief without a hard stop. A PR row always has some:
 * its memo, else the gate reviewer's sentences, else "No memo: ask the CEO." (rules/decision-memo.md §3a).
 */
export function summaryLines(it) {
  if (it?.kind === "pr" && !it.summary) return it.sentences ? [{ text: "The gate reviewer", heading: true }, { text: it.sentences, heading: false }] : [{ text: "No memo: ask the CEO.", heading: false }];
  if (!it || !it.summary) return [];
  // A PR with a memo and the gate reviewer's sentences: the memo, then the sentences, as the terminal pane shows them.
  const second = it.kind === "pr" && it.sentences ? [{ text: "The gate reviewer", heading: true }, { text: it.sentences, heading: false }] : [];
  return [...String(it.summary).split("\n").filter((l) => l.trim()).map((l) => {
    const h = /^##\s+(.*)$/.exec(l);
    return h ? { text: h[1], heading: true } : { text: l.replace(/\*\*/g, ""), heading: false };
  }), ...second];
}

/** What the detail says under the links: the brief, the change, gaps and the other row. */
export function notes(it) {
  const out = [];
  if (it.kind === "pr") {
    out.push({ text: `Approve it on GitHub${it.draft ? " (a draft there: approve it all the same)" : ""}. Why: ${(it.why ?? []).join("; ") || "your approval"}. ${{ passing: "CI green", failing: "CI failing", pending: "CI running", none: "No CI" }[it.ci] ?? ""}.`.replace(/ \.$/, "."), level: it.ci === "failing" ? "warn" : "dim" });
    if (it.result) out.push({ text: `Its result pitch waits in this list too (${it.result}).`, level: "dim" });
    return out;
  }
  if (it.kind === "needs") {
    // A task that needs him without a spec, design or result: why, and that he answers it rather than approves it.
    for (const w of it.why ?? []) out.push({ text: `Why it needs you: ${w}`, level: "warn" });
    out.push({ text: it.asks ? "Answer it: b sends your words to its agent, or answer on the board." : "Do what it asks (its links above); b sends your words to its agent.", level: "dim" });
    if (it.briefFile) out.push({ text: `Note: ${it.briefFile}`, level: "dim" });
    return out;
  }
  const gaps = (it.findings ?? []).filter((f) => f.level === "error").map((f) => f.what);
  if (gaps.length) out.push({ text: `Not complete: ${gaps.join("; ")}.`, level: "warn" });
  if (it.github) {
    // The PR's own words: approve again (both commits) when the head moved past his approval, then why it waits.
    const p = it.pr ?? {};
    const why = (p.why ?? []).filter((w) => !/^approve again\b/.test(w));
    if (again(it)) out.push({ text: `Approve again: you approved ${String(p.approvedAt ?? "").slice(0, 7) || "an older commit"} of its PR ${it.github}, the head is ${String(p.head ?? "").slice(0, 7) || "newer"} now, and more than a base merge came since: the merge gate does not count it.`, level: "warn" });
    out.push({ text: `Its PR ${it.github} also needs your approval on GitHub${again(it) ? " again" : ""}${why.length ? ` (${why.join("; ")})` : ""}. In the review pane (prefix+y) a approves both; here, approve the PR on GitHub first, then the result (the board merges it).`, level: "warn" });
  }
  if (it.ready) out.push({ text: `Ready to approve on the board${it.boardSays ? `: ${it.boardSays}` : ""}.`, level: "dim" });
  else if (it.lost) out.push({ text: `The board marked it an error after it was ready to approve (${it.boardSays || "no message"}). a puts it back on the board's finish line: it returns as ready to approve, and nothing merges before your next a.`, level: "warn" });
  else if (it.specEnded) out.push({ text: "Its agent ended its turn instead of stopping, so the board opened a PR for the spec alone. a tells it to build (nothing merges), b sends the spec back.", level: "warn" });
  else if (it.boardSays) out.push({ text: `The board marked it an error (${it.boardSays}), but its last report stands: approve or send back as usual.`, level: "warn" });
  if (it.change) out.push({ text: `OpenSpec change: ${it.change}`, level: "dim" });
  if (it.briefFile) out.push({ text: `Brief file: ${it.briefFile}`, level: "dim" });
  return out;
}

/** The footer's keys for this row. */
export function footer(it) {
  if (!it) return "r refresh";
  if (it.kind === "pr") return "⏎ open on GitHub   1-9 open link   r refresh";
  if (it.kind === "stuck") return "f repair   1-9 open link   r refresh";
  if (it.kind === "needs") return `${it.briefFile || it.brief ? "⏎ read in Plannotator   " : ""}b answer its agent   1-9 open link   r refresh`;
  return `⏎ review in Plannotator   a ${APPROVES[it.kind] ?? "approve"}   b send back   1-9 open link   r refresh`;
}

/** What `a` asks before it acts. */
export function confirmText(it) {
  if (it.kind === "result" && it.lost) return `Put ${it.key} back on the board's finish line? It returns as ready to approve. Press a again, Esc to cancel.`;
  if (it.kind === "result") return `Approve ${it.key}? The board merges the PR it reviewed, then the drafts post on the brand accounts. Press a again, Esc to cancel.`;
  if (it.kind === "stuck") return `Repair ${it.key}? It is stopped and delegated again. Press f again, Esc to cancel.`;
  return `Approve ${it.key}? Its agent builds it now. Press a again, Esc to cancel.`;
}

/** The program and arguments for the agent-kit CLI, from kit.json ({ node, kit }) the installer writes. */
export function kitArgv(cfg, ...args) {
  return [cfg?.node || "node", cfg?.kit || "agent-kit.mjs", "review", ...args];
}

/**
 * What a key does on the selected row, as an action the view runs:
 *   { do: "move", by } | { do: "open", url } | { do: "brief" } | { do: "ask" } | { do: "approve" }
 *   | { do: "back" } | { do: "refresh" } | { do: "cancel" } | { do: "say", text } | null (not this key)
 * `asking` is true after a first `a` (`f` on a stuck row): the same key again (or Enter) approves, anything
 * else cancels. The approve goes to the row the confirm was opened for (`target`), not the selected one.
 */
export function keyAction(key, it, { asking = false } = {}) {
  const k = String(key);
  if (asking) return k === "enter" || k === (it?.kind === "stuck" ? "f" : "a") ? { do: "approve" } : { do: "cancel" };
  if (k === "down" || k === "j") return { do: "move", by: 1 };
  if (k === "up" || k === "k") return { do: "move", by: -1 };
  if (k === "r") return { do: "refresh" };
  if (!it) return null;
  if (/^[1-9]$/.test(k)) {
    const l = links(it)[Number(k) - 1];
    return l ? { do: "open", url: l.url } : null;
  }
  if (k === "enter" || k === "p") return it.kind === "pr" ? { do: "open", url: it.url } : it.briefFile || it.brief ? { do: "brief" } : null;
  if (k === "a" && it.kind === "needs") return { do: "say", text: `${it.key}: ${NEEDS_HOW}.` };
  if (k === "a") return it.kind === "pr" || it.kind === "stuck" ? null : { do: "ask" };
  if (k === "f") return it.kind === "stuck" ? { do: "ask" } : null;
  if (k === "b") return it.kind === "pr" || it.kind === "stuck" ? null : { do: "back" };
  return null;
}

/** The selected index after the list changed: the same item when it is still there, else the same place. */
export function keepSelection(items, prevId, prevIndex) {
  const i = items.findIndex((it) => it.id === prevId);
  if (i !== -1) return i;
  return Math.max(0, Math.min(prevIndex ?? 0, items.length - 1));
}

/**
 * The row a confirm (`a`, `f`) or the send-back field was opened for, as the list has it now; null once a
 * refresh dropped it (approved or sent back elsewhere). The action goes to this row, never to whichever
 * row the selection moved to in between.
 */
export function target(items, opened) {
  return opened ? items.find((it) => it.id === opened.id) ?? null : null;
}

/** After a refresh: an open confirm or send-back whose row is gone ends, and the status says why. */
export function afterRefresh(items, opened, what) {
  if (!opened || target(items, opened)) return { keep: true };
  const nothing = what === "back" ? "nothing sent" : what === "repair" ? "nothing repaired" : "nothing approved";
  return { keep: false, status: `${opened.key} no longer waits for you (done elsewhere): ${nothing}.` };
}
