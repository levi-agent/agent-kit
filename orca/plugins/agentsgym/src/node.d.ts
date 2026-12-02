// The few Node APIs the worker uses, typed here so `tsc -p .` needs no @types/node (a plugin
// folder has no node_modules; Orca runs the worker on Node).
declare module 'node:fs/promises' {
  export function readFile(file: string, encoding: 'utf8'): Promise<string>
}
declare function fetch(
  url: string,
  init?: { headers?: Record<string, string>; signal?: unknown },
): Promise<{ status: number; text(): Promise<string> }>
declare const AbortSignal: { timeout(ms: number): unknown }
declare const process: { env: Record<string, string | undefined> }
