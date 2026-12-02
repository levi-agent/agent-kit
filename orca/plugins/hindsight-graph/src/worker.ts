// The worker: reads the brain through the gateway (the only door to
// Hindsight, with its read tools (recall, list_mental_models). Nothing here can write: the
// gateway refuses every other tool. Builds entities and links from the facts recall returns.
import { execFile } from 'node:child_process'
import type { OrcaWorkerApi } from 'orca/worker'
import { toEntities } from './graph'
import { type Hq, loadHq } from './hq'
import type { BankGraph, Snapshot } from './protocol'

const LAST = 'last'
const QUERIES = ['people, companies and projects', 'decisions, goals, ideas and plans']

type Json = Record<string, unknown>
/** Minimal fetch: what the worker needs of it; tests pass a fake. */
export type Http = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; sessionId: string; text: string }>
/** Reads the gateway key (Keychain item of the mini); '' when there is none. */
export type Key = () => Promise<string>

const realHttp: Http = async (url, init) => {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) })
  return {
    status: res.status,
    sessionId: res.headers.get('mcp-session-id') ?? '',
    text: await res.text(),
  }
}

function keyFrom(securityPath: string, service: string, account: string): Key {
  return () =>
    new Promise((resolve) =>
      execFile(
        securityPath,
        ['find-generic-password', '-s', service, '-a', account, '-w'],
        { cwd: '/', timeout: 10_000, maxBuffer: 1 << 16, env: {} },
        (err, stdout) => resolve(err ? '' : String(stdout).trim()),
      ),
    )
}

/** The JSON-RPC answer inside a Streamable HTTP reply (plain JSON, or `data:` lines of an event stream). */
export function rpcResult(text: string): Json {
  const body = text.trimStart().startsWith('{')
    ? text
    : (text
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .pop() ?? '')
  const msg = JSON.parse(body) as Json
  if (msg.error) throw new Error(String((msg.error as Json).message ?? 'gateway error'))
  return (msg.result ?? {}) as Json
}

class Gateway {
  private session = ''
  private id = 0
  private http: Http
  private base: string
  private bank: string
  private key: string
  constructor(http: Http, base: string, bank: string, key: string) {
    this.http = http
    this.base = base
    this.bank = bank
    this.key = key
  }

  private async post(message: Json): Promise<{ status: number; text: string }> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    if (this.key) headers.authorization = `Bearer ${this.key}`
    if (this.session) headers['mcp-session-id'] = this.session
    const r = await this.http(`${this.base}/mcp/${this.bank}/`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', ...message }),
    })
    if (r.sessionId) this.session = r.sessionId
    if (r.status === 401 || r.status === 403) {
      let why = ''
      try {
        why = String((JSON.parse(r.text) as Json).error ?? '')
      } catch {}
      throw new Error(`gateway refused ${this.bank} (${r.status})${why ? `: ${why}` : ''}`)
    }
    if (r.status >= 400) throw new Error(`gateway answered ${r.status}`)
    return r
  }

  async open(): Promise<void> {
    await this.post({
      id: ++this.id,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'orca-hindsight-graph', version: '0.1.0' },
      },
    })
    await this.post({ method: 'notifications/initialized' })
  }

  async tool(name: string, args: Json): Promise<Json> {
    const r = await this.post({
      id: ++this.id,
      method: 'tools/call',
      params: { name, arguments: args },
    })
    const result = rpcResult(r.text)
    return (result.structuredContent ?? {}) as Json
  }
}

async function readBank(http: Http, base: string, bank: string, key: string): Promise<BankGraph> {
  const empty: BankGraph = { bank, error: '', facts: 0, entities: [], models: [] }
  try {
    const gw = new Gateway(http, base, bank, key)
    await gw.open()
    const seen = new Map<string, Json>()
    for (const query of QUERIES) {
      const out = await gw.tool('recall', {
        query,
        max_tokens: 8000,
        budget: 'mid',
        include_entities: true,
      })
      if (typeof out.error === 'string' && out.error) return { ...empty, error: out.error }
      for (const r of Array.isArray(out.results) ? (out.results as Json[]) : [])
        seen.set(String(r.id ?? seen.size), r)
    }
    const models = await gw.tool('list_mental_models', { limit: 50 })
    const { facts, entities } = toEntities([...seen.values()])
    return {
      ...empty,
      facts,
      entities,
      models: (Array.isArray(models.items) ? (models.items as Json[]) : [])
        .map((m) => String(m.name ?? m.id ?? ''))
        .filter(Boolean),
    }
  } catch (e) {
    return { ...empty, error: e instanceof Error ? e.message : String(e) }
  }
}

export function activateWith(orca: OrcaWorkerApi, http: Http, keyOf?: Key): void {
  let reading: Promise<Snapshot> | null = null

  const lastOf = async (): Promise<Snapshot> => {
    const v = (await orca.storage.get(LAST)) as Snapshot | null
    return v && v.at ? v : { banks: [], at: 0, error: '' }
  }

  const read = (): Promise<Snapshot> => {
    reading ??= (async () => {
      let snap: Snapshot
      try {
        const s = (await orca.settings.get()) as Record<string, unknown>
        const hq: Hq = (await loadHq()).hindsight ?? {}
        const base = String(s.gatewayUrl || hq.gateway || 'http://127.0.0.1:8890').replace(/\/+$/, '')
        const banks = String(s.banks || (Array.isArray(hq.banks) ? hq.banks.join(',') : ''))
          .split(',')
          .map((b) => b.trim())
          .filter(Boolean)
        if (!banks.length) throw new Error('no banks: set orca.hindsight.banks in agent-kit.config.json, then agent-kit orca install')
        const key = await (keyOf ?? keyFrom(
              String(s.securityPath || '/usr/bin/security'),
              String(hq.keychainService || ''),
              String(hq.keychainAccount || 'agents-key'),
            ))()
        const out = await Promise.all(banks.map((b) => readBank(http, base, b, key)))
        snap = { banks: out, at: Date.now(), error: '' }
      } catch (e) {
        snap = { ...(await lastOf()), error: e instanceof Error ? e.message : String(e) }
      }
      await orca.storage.set(LAST, snap as never)
      orca.panels.post('brain.changed', snap)
      return snap
    })().finally(() => {
      reading = null
    })
    return reading
  }

  orca.panels.handle('brain.get', async ({ fresh }) => {
    const last = await lastOf()
    if (fresh || !last.at) return read()
    return last
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  activateWith(orca, realHttp)
}
