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
declare module 'node:fs/promises' {
  export function appendFile(path: string, data: string): Promise<void>
}
