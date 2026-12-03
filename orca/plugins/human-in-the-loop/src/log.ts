// The log of when asks open and close. The board keeps no history, so each read compares the open
// rows with the open entries of the log: new row, new entry; an entry whose row is gone, closed now.
// The Results lane is the closed entries since his "last looked" mark. Pure, so tests cover it.
import { COMPANY } from './config'
import type { LogEntry, Row } from './protocol'

/**
 * `rows` are every row of a complete read. Pass `complete: false` when a source failed or only
 * partly answered: rows may be missing then, so nothing closes (it would be a false close).
 */
/**
 * One ask under every id it had: a board task the review list held (`maelstrom/490`) is the same ask as the
 * board's own row for it (`task:maelstrom/490`, since KIT-30), so the id change closes nothing.
 */
const askKey = (id: string) => id.replace(/^task:/, '')

export function updateLog(log: LogEntry[], rows: Row[], now: number, complete: boolean): LogEntry[] {
  const open = new Map(log.filter((e) => !e.closed).map((e) => [askKey(e.id), e]))
  const seen = new Map(rows.map((r) => [askKey(r.id), r.id]))
  const next = log.map((e) => {
    if (e.closed) return e
    const id = seen.get(askKey(e.id))
    if (id) return id === e.id ? e : { ...e, id }
    return complete ? { ...e, closed: now } : e
  })
  for (const r of rows) {
    if (open.has(askKey(r.id))) continue
    next.push({
      id: r.id,
      ref: r.ref,
      line: r.line,
      product: r.product,
      kind: r.kind,
      // When it began to wait if the source says so, else when it was first seen.
      opened: r.at && r.at <= now ? r.at : now,
      seen: now,
      closed: 0,
    })
  }
  return next
    .filter((e) => (e.closed || now) > now - COMPANY.log.keepMs)
    .slice(-COMPANY.log.max)
}

/** Asks that closed after the mark, newest first: what happened while he was away. */
export function results(log: LogEntry[], looked: number): LogEntry[] {
  return log.filter((e) => e.closed > looked).sort((a, b) => b.closed - a.closed)
}

/** Hour of day (0-23, local) per open: when asks arrive, for the "when to look" line. */
export function arrivalHours(log: LogEntry[]): number[] {
  const hours = new Array<number>(24).fill(0)
  for (const e of log) hours[new Date(e.seen).getHours()]++
  return hours
}

/**
 * Asks open in each hour of the last `days` days (oldest day first, 24 hours each): an ask counts in
 * every hour between its open and its close. Hours still to come are -1.
 */
export function heat(log: LogEntry[], now: number, days = 7): number[][] {
  const HOUR = 3_600_000
  const startOfToday = new Date(now).setHours(0, 0, 0, 0)
  const out: number[][] = []
  for (let d = days - 1; d >= 0; d--) {
    const day = new Date(startOfToday)
    day.setDate(day.getDate() - d)
    const row: number[] = []
    for (let h = 0; h < 24; h++) {
      const from = new Date(day).setHours(h, 0, 0, 0)
      const to = from + HOUR
      row.push(from > now ? -1 : log.filter((e) => e.opened < to && (!e.closed || e.closed > from)).length)
    }
    out.push(row)
  }
  return out
}
