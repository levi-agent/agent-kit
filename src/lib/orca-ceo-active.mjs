/**
 * Whether this Mac's CEO lives in Orca: the marker `<hq dir>/ceo/active`, written by `orca ceo jobs install up`
 * (what a cutover does) and removed by `jobs remove up` (a rollback). While it exists the other ways to start
 * a CEO (`herdr ceo`, the daily `ceo-schedule` run) hand over to the Orca terminal instead of building a second
 * CEO in the same worktree.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const hqDir = () => process.env.ORCA_HQ_DIR || join(homedir(), '.orca-hq')
export const activeFile = () => join(hqDir(), 'ceo', 'active')
export const orcaCeoActive = () => existsSync(activeFile())
