import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { writeSessionSettings } from '../src/lib/session-settings.mjs'

const root = mkdtempSync(join(tmpdir(), 'session-settings-'))
after(() => rmSync(root, { recursive: true, force: true }))
const read = (dir) => JSON.parse(readFileSync(join(dir, '.claude/settings.local.json'), 'utf8'))

describe('session settings', () => {
  it('a new git worktree gets idleCompaction: false', () => {
    const main = join(root, 'main')
    mkdirSync(main)
    const git = (...a) => execFileSync('git', ['-C', main, ...a], { stdio: 'ignore' })
    git('init', '-q')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x')
    const tree = join(root, 'tree')
    git('worktree', 'add', '-q', '--detach', tree)
    assert.ok(writeSessionSettings(tree))
    assert.equal(read(tree).idleCompaction, false)
  })

  it('keeps the keys already in the file, and is idempotent', () => {
    const dir = join(root, 'merge')
    mkdirSync(join(dir, '.claude'), { recursive: true })
    writeFileSync(join(dir, '.claude/settings.local.json'), '{"enabledMcpjsonServers":["playwright"],"idleCompaction":true}')
    writeSessionSettings(dir)
    writeSessionSettings(dir)
    assert.deepEqual(read(dir), { enabledMcpjsonServers: ['playwright'], idleCompaction: false })
  })

  it('leaves a file it cannot parse alone', () => {
    const dir = join(root, 'bad')
    mkdirSync(join(dir, '.claude'), { recursive: true })
    writeFileSync(join(dir, '.claude/settings.local.json'), '{oops')
    assert.equal(writeSessionSettings(dir), false)
    assert.equal(readFileSync(join(dir, '.claude/settings.local.json'), 'utf8'), '{oops')
  })
})
