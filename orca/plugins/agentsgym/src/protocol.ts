/** The company's agentsgym numbers, shaped for the panel from GET /api/v1/control. */
export interface Kpi {
  label: string
  /** Display value: "181", "€4.90", "n/a". */
  value: string
  /** "+12%", "-31%", "new" or "". */
  change: string
  /** Extra line: "1 sale", "". */
  note: string
}

export interface SiteRow {
  id: string
  name: string
  domain: string
  visitors: number
  change: string
  pageviews: number
  /** The last days, as numbers. */
  days: number[]
  dr: number | null
  aeo: number | null
  eurWeek: number | null
}

export interface Numbers {
  days: number
  /** "2026-11-25 to 2026-12-01". */
  range: string
  /** When agentsgym generated the answer, ms. */
  generatedAt: number
  kpis: Kpi[]
  /** Distribution Score, EUR per week; null when unknown. */
  score: number | null
  /** "14 of 21 sites with visitors · 45 open brief items · 15 new feedback". */
  counts: string
  /** "direct 81% · search 3%". */
  traffic: string
  sites: SiteRow[]
  quiet: number
}

export interface Snapshot {
  numbers: Numbers | null
  /** When the numbers were read, ms; 0 before the first read. */
  at: number
  /** Why the last read failed; the numbers are then the last good ones. */
  error: string
  /** The company's name for the heading, from the HQ config; empty when unknown. */
  company?: string
}

declare module 'orca' {
  interface PluginRequests {
    /** The last read for these days; `fresh` reads agentsgym again first. */
    'numbers.get': { input: { days: number; fresh?: boolean }; output: Snapshot }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after a read. */
    'numbers.changed': Snapshot & { days: number }
  }
}
