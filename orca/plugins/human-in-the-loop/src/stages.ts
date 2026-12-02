// Which stage of the loop an ask unblocks. Pure: `pnpm loop stages --json` gives each product's stage;
// an ask belongs to the product its title or ref names, and sits in that product's stage unless its
// words point at a later one (COMPANY.stages.hints).
import { COMPANY } from './config'
import type { ProductStage, Row } from './protocol'

type Json = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The products with a stage, from `loop stages --json`; sites and clients (no stage) are left out. */
export function stagesOf(data: unknown): ProductStage[] {
  if (!Array.isArray(data)) return []
  const out: ProductStage[] = []
  for (const p of data as Json[]) {
    const stage = str(p?.stage)
    const id = str(p?.product)
    if (!id || !COMPANY.stages.order.includes(stage)) continue
    out.push({ product: id, stage, blocker: str(p.blocker) })
  }
  return out
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The product a row is about, by name in its ref, product or title; null when none. */
export function productOf(row: Pick<Row, 'ref' | 'product' | 'line'>, all: ProductStage[]) {
  // A Conventional Commit scope decides: feat(ops) is the company's, whatever else the title names.
  const scope = /^\w+\(([^)]+)\)/.exec(row.line)?.[1]
  if (scope) return all.find((p) => p.product === scope.toLowerCase()) ?? null
  const text = `${row.product} ${row.ref} ${row.line}`
  // Longest id first: `cbiering-com` before a shorter id inside it.
  const byLength = [...all].sort((a, b) => b.product.length - a.product.length)
  return (
    byLength.find((p) =>
      new RegExp(`(^|[^a-z0-9-])${escape(p.product)}([^a-z0-9-]|$)`, 'i').test(text),
    ) ?? null
  )
}

/** The stage this ask unblocks: the product's own, or a later one its words point at; '' with no product. */
export function stageFor(row: Pick<Row, 'ref' | 'product' | 'line'>, all: ProductStage[]) {
  const p = productOf(row, all)
  if (!p) return ''
  const order = COMPANY.stages.order
  let at = order.indexOf(p.stage)
  const text = row.line
  for (const h of COMPANY.stages.hints) {
    const i = order.indexOf(h.stage)
    if (i > at && h.words.test(text)) {
      at = i
      break
    }
  }
  return order[at]
}

/** Puts the stage on every row. */
export function withStages(rows: Row[], all: ProductStage[]): Row[] {
  return rows.map((r) => ({ ...r, stage: stageFor(r, all), productKey: productOf(r, all)?.product ?? '' }))
}

export interface GridRow {
  /** Product id, or COMPANY.stages.none. */
  name: string
  /** The product's stage today; '' for asks that belong to no product. */
  now: string
  /** Row ids per stage name. */
  cells: Record<string, string[]>
}

/** The product by stage grid: one line per product that has an ask, its asks in the stage they unblock. */
export function gridOf(rows: Row[], all: ProductStage[]): { stages: string[]; lines: GridRow[] } {
  const by = new Map<string, GridRow>()
  for (const r of rows) {
    const key = r.productKey || ''
    const p = all.find((x) => x.product === key)
    const name = p ? p.product : COMPANY.stages.none
    const line = by.get(name) ?? { name, now: p?.stage ?? '', cells: {} }
    const col = p ? (r.stage ?? p.stage) : ''
    ;(line.cells[col] ??= []).push(r.id)
    by.set(name, line)
  }
  const lines = [...by.values()].sort(
    (a, b) =>
      Number(a.name === COMPANY.stages.none) - Number(b.name === COMPANY.stages.none) ||
      Object.values(b.cells).flat().length - Object.values(a.cells).flat().length ||
      a.name.localeCompare(b.name),
  )
  // Columns: the first four stages, more only when an ask sits further on.
  const order = COMPANY.stages.order
  const last = Math.max(
    3,
    ...lines.flatMap((l) => Object.keys(l.cells).map((c) => order.indexOf(c))),
  )
  return { stages: order.slice(0, last + 1), lines }
}
