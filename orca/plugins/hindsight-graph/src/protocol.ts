/** One entity in a bank and what it links to, built from Hindsight's recall answers. */
export interface Entity {
  name: string
  /** In how many facts it appears. */
  mentions: number
  /** Entities that appear in the same facts, most shared first. */
  links: { name: string; shared: number }[]
  /** A few facts that mention it. */
  facts: string[]
}

export interface BankGraph {
  bank: string
  /** Why the bank could not be read (not found, no rights), or ''. */
  error: string
  facts: number
  entities: Entity[]
  /** Pinned reflections (mental models) of the bank: name only. */
  models: string[]
}

export interface Snapshot {
  banks: BankGraph[]
  /** When the graph was read, ms; 0 before the first read. */
  at: number
  /** Why the whole read failed (gateway down); banks are then the last good ones. */
  error: string
}

declare module 'orca' {
  interface PluginRequests {
    /** The last graph; `fresh` reads the brain again first. */
    'brain.get': { input: { fresh?: boolean }; output: Snapshot }
  }
  interface PluginPanelEvents {
    'brain.changed': Snapshot
  }
}
