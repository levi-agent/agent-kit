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
declare const process: { env: Record<string, string | undefined>; execPath: string }
declare module 'node:fs/promises' {
  export function appendFile(path: string, data: string): Promise<void>
  export function readdir(path: string): Promise<string[]>
  export function readFile(path: string, encoding: 'utf8'): Promise<string>
  export function stat(path: string): Promise<{ mtimeMs: number }>
  export function mkdir(path: string, options: { recursive: true }): Promise<unknown>
  export function mkdtemp(prefix: string): Promise<string>
  export function writeFile(path: string, data: string): Promise<void>
  export function rm(path: string, options: { recursive: true; force: true }): Promise<void>
}
declare module 'node:os' {
  export function tmpdir(): string
}
