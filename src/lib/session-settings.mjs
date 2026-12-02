/**
 * Session settings every board checkout gets, whatever the repo's own bootstrap does.
 *
 * `idleCompaction: false`: an agent that compacts while idle makes the board
 * read "Conversation compacted" as an error (KIT-25). Written into the
 * checkout's gitignored `.claude/settings.local.json`, merged into whatever is
 * already there (a copy of the main checkout's file, or the repo's own).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const SESSION_SETTINGS = { idleCompaction: false }

export function writeSessionSettings(dir) {
  const file = join(dir, '.claude/settings.local.json')
  let current = {}
  if (existsSync(file)) {
    try {
      current = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return false // not ours to overwrite: a file we cannot parse is the human's
    }
  }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ ...current, ...SESSION_SETTINGS }, null, 2)}\n`)
  return true
}
