// The worker: one GET /api/v1/control to agentsgym, read-only, answered to the panel; the last
// read is kept in storage. It needs nothing from the company checkout but its `.env` (the
// agentsgym key, read here and never passed on). The host and the company name come from the HQ
// config (`orca.agentsgym` in agent-kit.config.json).
import { readFile } from 'node:fs/promises'
import type { OrcaWorkerApi } from 'orca/worker'
import { loadHq } from './hq'
import type { Snapshot } from './protocol'
import { shape } from './shape'

const WINDOWS = [7, 30, 90]
const KEYS = ['AGENTSGYM_WRITE_KEY', 'AGENTSGYM_API_KEY']

/** A GET with a bearer key: the status and the body text. */
export type Http = (url: string, key: string) => Promise<{ status: number; text: string }>
export type ReadEnv = (file: string) => Promise<string>

const realHttp: Http = async (url, key) => {
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(30_000),
  })
  return { status: res.status, text: await res.text() }
}
const realReadEnv: ReadEnv = (file) => readFile(file, 'utf8')

/** The key a `.env` holds: the first of `names` that is set (the old write key wins while it is there). */
export function keyOf(env: string, names: string[] = KEYS): string {
  const get = (name: string) => {
    const m = new RegExp(`^\\s*${name}\\s*=(.*)$`, 'm').exec(env)
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : ''
  }
  for (const n of names) {
    const v = get(n)
    if (v) return v
  }
  return ''
}

/** The answer as JSON, or an error that shows the first line it got instead. */
export function parseNumbers(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    const first = body.trim().split('\n')[0]?.slice(0, 120) || '(empty answer)'
    throw new Error(`agentsgym did not answer JSON (first line: "${first}")`)
  }
}

export function activateWith(
  orca: OrcaWorkerApi,
  http: Http = realHttp,
  readEnv: ReadEnv = realReadEnv,
): void {
  const reading = new Map<number, Promise<Snapshot>>()
  const key = (days: number) => `last-${days}`
  const clamp = (days: number) => (WINDOWS.includes(days) ? days : 7)

  const lastOf = async (days: number): Promise<Snapshot> => {
    const v = (await orca.storage.get(key(days))) as Snapshot | null
    return v && v.at ? v : { numbers: null, at: 0, error: '' }
  }

  const read = (days: number): Promise<Snapshot> => {
    // One read per window at a time: a second panel or a refresh press joins the running one.
    let p = reading.get(days)
    if (!p) {
      p = (async () => {
        let snap: Snapshot
        let company = ''
        try {
          const s = (await orca.settings.get()) as Record<string, unknown>
          const hq = await loadHq()
          const ag = (hq.agentsgym ?? {}) as Record<string, unknown>
          const host = String(ag.host || '').replace(/\/+$/, '')
          if (!host) throw new Error('no agentsgym host: set orca.agentsgym.host in agent-kit.config.json, then agent-kit orca install')
          const names = Array.isArray(ag.keys) && ag.keys.length ? ag.keys.map(String) : KEYS
          const repo = String(s.repoPath || hq.repoPath || '')
          const key = keyOf(await readEnv(`${repo}/.env`).catch(() => ''), names)
          if (!key) throw new Error(`no ${names[names.length - 1]} in ${repo}/.env`)
          company = String(ag.title || hq.company || '')
          const res = await http(`${host}/api/v1/control?days=${days}`, key)
          if (res.status !== 200)
            throw new Error(`HTTP ${res.status} from agentsgym: ${res.text.slice(0, 80)}`)
          snap = {
            numbers: shape(parseNumbers(res.text) as never, days),
            at: Date.now(),
            error: '',
            company,
          }
        } catch (e) {
          snap = { ...(await lastOf(days)), error: e instanceof Error ? e.message : String(e) }
        }
        await orca.storage.set(key(days), snap as never)
        orca.panels.post('numbers.changed', { ...snap, days })
        return snap
      })().finally(() => reading.delete(days))
      reading.set(days, p)
    }
    return p
  }

  orca.panels.handle('numbers.get', async ({ days, fresh }) => {
    const d = clamp(days)
    const last = await lastOf(d)
    // A read older than five minutes is read again, so a reopened panel is never stale.
    if (fresh || !last.at || Date.now() - last.at > 5 * 60_000) return read(d)
    return last
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  activateWith(orca)
}
