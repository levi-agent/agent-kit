// This machine's HQ config (`~/.orca-hq/config.json`), written by `agent-kit orca install` from the
// repo's agent-kit.config.json "orca" block. Plugin settings win over it; a missing file is no error.
import { readFile } from 'node:fs/promises'

// biome-ignore lint/suspicious/noExplicitAny: a parsed JSON file, read key by key
export type Hq = Record<string, any>

export function hqConfigPath(env: Record<string, string | undefined> = process.env): string {
  return env.ORCA_HQ_CONFIG || `${env.HOME ?? ''}/.orca-hq/config.json`
}

export async function loadHq(path: string = hqConfigPath()): Promise<Hq> {
  try {
    const v = JSON.parse(await readFile(path, 'utf8'))
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}
