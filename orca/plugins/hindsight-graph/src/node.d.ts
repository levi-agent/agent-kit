// The few Node APIs the worker uses, typed here so `tsc -p .` needs no @types/node (a plugin
// folder has no node_modules; Orca runs the worker on Node).
declare module 'node:child_process' {
  export function execFile(
    file: string,
    args: string[],
    options: {
      cwd: string
      timeout: number
      maxBuffer: number
      env: Record<string, string | undefined>
    },
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ): unknown
}
declare module 'node:path' {
  export function join(...parts: string[]): string
}
declare const process: { env: Record<string, string | undefined> }
declare function fetch(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: unknown },
): Promise<{
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
}>
declare const AbortSignal: { timeout(ms: number): unknown }
