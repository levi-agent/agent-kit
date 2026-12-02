// Hindsight recall results to entities and links. Two entities are linked when a fact names both
// (the same edge Hindsight's entity graph draws). Pure; worker.test.ts covers it.
import type { Entity } from './protocol'

type Json = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** An entity of a recall result is a name, or an object with `name` / `text` / `canonical_name`. */
function nameOf(e: unknown): string {
  if (typeof e === 'string') return e.trim()
  if (e && typeof e === 'object') {
    const o = e as Json
    return (str(o.canonical_name) || str(o.name) || str(o.text)).trim()
  }
  return ''
}

export function toEntities(
  results: unknown,
  maxEntities = 60,
): { facts: number; entities: Entity[] } {
  const rows = (Array.isArray(results) ? results : []).filter(
    (r): r is Json => !!r && typeof r === 'object',
  )
  const byName = new Map<
    string,
    { mentions: number; links: Map<string, number>; facts: string[] }
  >()
  const get = (n: string) => {
    let e = byName.get(n)
    if (!e) {
      e = { mentions: 0, links: new Map(), facts: [] }
      byName.set(n, e)
    }
    return e
  }
  for (const r of rows) {
    const names = [
      ...new Set((Array.isArray(r.entities) ? r.entities : []).map(nameOf).filter(Boolean)),
    ]
    const text = str(r.text).trim()
    for (const n of names) {
      const e = get(n)
      e.mentions += 1
      if (text && e.facts.length < 3)
        e.facts.push(text.length > 240 ? `${text.slice(0, 237)}...` : text)
      for (const o of names) if (o !== n) e.links.set(o, (e.links.get(o) ?? 0) + 1)
    }
  }
  const entities = [...byName.entries()]
    .map(([name, e]) => ({
      name,
      mentions: e.mentions,
      links: [...e.links.entries()]
        .map(([n, shared]) => ({ name: n, shared }))
        .sort((a, b) => b.shared - a.shared || a.name.localeCompare(b.name))
        .slice(0, 12),
      facts: e.facts,
    }))
    .sort((a, b) => b.mentions - a.mentions || a.name.localeCompare(b.name))
    .slice(0, maxEntities)
  return { facts: rows.length, entities }
}
