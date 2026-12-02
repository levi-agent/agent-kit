// agentsgym's /api/v1/control answer to the panel's numbers. Pure, so worker.test.ts covers it.
// The same figures scripts/lib/hq-numbers.mjs prints for the herdr HQ tab.
import type { Kpi, Numbers, SiteRow } from './protocol'

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {})
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** "+12%", "-31%", "new" (from zero), "" (both zero or unknown). */
export function change(value: unknown, previous: unknown): string {
  const v = num(value)
  const p = num(previous)
  if (v === null || p === null) return ''
  if (p === 0) return v === 0 ? '' : 'new'
  const pct = Math.round(((v - p) / p) * 100)
  return `${pct > 0 ? '+' : ''}${pct}%`
}

const SIGN: Record<string, string> = { eur: '€', usd: '$', gbp: '£' }

export function money(cents: number, currency: string): string {
  const sign = SIGN[currency.toLowerCase()]
  const amount = (cents / 100).toFixed(2)
  return sign ? `${sign}${amount}` : `${amount} ${currency.toUpperCase()}`
}

export function shape(control: unknown, days: number): Numbers {
  const c = obj(control)
  const k = obj(c.kpis)
  const range = obj(c.range)
  const counts = obj(c.counts)
  const rev = obj(k.revenue)
  const kpi = (label: string, now: unknown, prev: unknown, note = ''): Kpi => ({
    label,
    value: num(now) === null ? 'n/a' : String(num(now)),
    change: change(now, prev),
    note,
  })
  const cents = num(rev.cents)
  const sales = num(rev.sales) ?? 0
  const kpis: Kpi[] = [
    kpi('Visitors', obj(k.visitors).value, obj(k.visitors).previous),
    kpi('Sign-ups', obj(k.signups).value, obj(k.signups).previous),
    {
      label: 'Revenue',
      value: cents === null ? 'n/a' : money(cents, str(rev.currency) || 'eur'),
      change: change(cents, rev.previous_cents),
      note: `${sales} sale${sales === 1 ? '' : 's'}`,
    },
    kpi('Google clicks', obj(k.search_clicks).value, obj(k.search_clicks).previous),
  ]
  const groups = (Array.isArray(obj(c.mix).groups) ? (obj(c.mix).groups as Json[]) : [])
    .map((g) => ({ label: str(g.label).toLowerCase(), share: num(g.share) ?? 0 }))
    .sort((a, b) => b.share - a.share)
  const all = (Array.isArray(c.sites) ? (c.sites as Json[]) : []).map((s): SiteRow => {
    const eur = num(obj(s.score).eur_per_week)
    return {
      id: str(s.id),
      name: str(s.name) || str(s.domain) || str(s.id),
      domain: str(s.domain),
      visitors: num(s.visitors) ?? 0,
      change: change(s.visitors, s.visitors_previous),
      pageviews: num(s.pageviews) ?? 0,
      days: (Array.isArray(s.sparkline) ? (s.sparkline as unknown[]) : [])
        .map((n) => num(n) ?? 0)
        .slice(-7),
      dr: num(obj(s.authority).domain_rating),
      aeo: num(obj(s.aeo).score),
      eurWeek: eur,
    }
  })
  const seen = (s: SiteRow, raw: Json | undefined) =>
    s.visitors > 0 || (num(raw?.visitors_previous) ?? 0) > 0
  const rawById = new Map(
    (Array.isArray(c.sites) ? (c.sites as Json[]) : []).map((s) => [str(s.id), s]),
  )
  const active = all
    .filter((s) => seen(s, rawById.get(s.id)))
    .sort((a, b) => b.visitors - a.visitors)
  return {
    days,
    range: `${str(range.from)} to ${str(range.to)}`,
    generatedAt: Date.parse(str(c.generated_at)) || 0,
    kpis,
    score: num(obj(c.score).eur_per_week),
    counts: [
      `${num(counts.sites_active) ?? '?'} of ${num(counts.sites) ?? '?'} sites with visitors`,
      `${num(counts.brief_open) ?? 0} open brief items`,
      `${num(counts.feedback_new) ?? 0} new feedback`,
    ].join(' · '),
    traffic: groups.map((g) => `${g.label} ${g.share}%`).join(' · '),
    sites: active,
    quiet: all.length - active.length,
  }
}
