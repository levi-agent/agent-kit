#!/usr/bin/env node
// Checks a PR body file against the pr skill's budget. Prints problems, exits 1 when there are any.
// Usage: node pr-body-check.mjs <body.md> [--owner-gated]
// --owner-gated: the PR waits for the owner's approval on GitHub (a CODEOWNERS path, a new runtime dependency, a repo
// that needs him), so its body opens with a decision memo above a line `---` (rules/decision-memo.md, "Owner-gated
// PRs"); the budget counts what is below that line. A body that opens with `## Ask` is read the same way.
// Self-contained: a repo may copy this skill without the kit (the full memo check is `agent-kit review check --kind pr`).
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const HEAD_BUDGET = 150 // Benefit + Review focus, in words
export const BODY_BUDGET = 300 // whole body, in words
const OPTIONAL = /^(changed|what changed|verified|test plan|needs a human|notes?)\b/i
const FOOTER = /^(🤖|co-authored-by:|generated with)/i

const words = (s) => (s.match(/\S+/g) ?? []).length

/** The memo's sections, in order, above the hard stop. */
export const MEMO = ['Ask', 'What it earns', 'Decide', 'Cost and risk', 'If you say nothing']
const STOP = /^[ \t]*-{3,}[ \t]*$/

/**
 * The decision memo at the top of a body: { memo, rest, problems }. memo is the text above the first `---`
 * (null when the body does not open with one), rest what the PR's own budget counts.
 */
export function splitMemo(body, ownerGated = false) {
  const all = String(body).split('\n')
  const stop = all.findIndex((l) => STOP.test(l))
  const head = stop === -1 ? all : all.slice(0, stop)
  const opens = head.findIndex((l) => /^##\s+ask\b/i.test(l.trim()))
  const benefit = head.findIndex((l) => /^#{1,4}\s*benefits?\b/i.test(l.trim()))
  const has = opens !== -1 && (benefit === -1 || opens < benefit)
  if (!has) return { memo: null, rest: String(body), problems: ownerGated ? ['no decision memo on top: an owner-gated PR opens with ## Ask, ## What it earns, ## Decide, ## Cost and risk, ## If you say nothing, then a line ---'] : [] }
  const problems = []
  if (stop === -1) problems.push('the memo has no hard stop: a line --- under "## If you say nothing", before "## Benefit"')
  const names = head.filter((l) => /^##\s+/.test(l)).map((l) => l.replace(/^##\s+/, '').trim().toLowerCase())
  for (const s of MEMO) if (!names.some((n) => n.startsWith(s.toLowerCase()))) problems.push(`the memo has no "## ${s}"`)
  const text = head.join('\n')
  const cost = text.split(/^##\s+cost and risk.*$/im)[1]?.split(/^##\s+/m)[0] ?? ''
  if (cost && !/\b(?:revert|undo|roll ?back|flag|switch off|turn off|restore)\b/i.test(cost)) problems.push('the memo\'s Cost and risk does not say how to undo it')
  const memoWords = words(head.filter((l) => !/^#/.test(l)).join(' ').replace(/https?:\/\/\S+/g, ''))
  if (memoWords > MEMO_BUDGET) problems.push(`the memo is ${memoWords} words; at most ${MEMO_BUDGET}`)
  return { memo: text, rest: stop === -1 ? '' : all.slice(stop + 1).join('\n'), problems }
}

/** The memo's words: the owner reads it on a phone (rules/decision-memo.md). */
export const MEMO_BUDGET = 300

/** @param {string} body @param {{ ownerGated?: boolean }} [opts] @returns {string[]} problems, empty when the body fits the budget */
export function checkBody(body, { ownerGated = false } = {}) {
  const memo = splitMemo(body, ownerGated)
  const problems = [...memo.problems]
  if (/[—–]/.test(memo.memo ?? '')) problems.push('the memo contains an em or en dash; use a comma, colon or a new sentence')
  body = memo.rest
  const lines = String(body).split('\n').filter((l) => !FOOTER.test(l.trim()))
  const heads = []
  let current = null
  let preface = []
  for (const line of lines) {
    const h = line.match(/^#{1,4}\s*(.+?)\s*$/)
    if (h) {
      current = { name: h[1], text: [] }
      heads.push(current)
    } else if (current) current.text.push(line)
    else preface.push(line)
  }
  const get = (re) => heads.find((h) => re.test(h.name))
  const benefit = get(/^benefits?\b/i)
  const focus = get(/^review focus\b/i)
  if (!benefit) problems.push('missing "## Benefit"')
  if (!focus) problems.push('missing "## Review focus"')

  // Everything before the first optional heading is the head of the body.
  const firstOptional = heads.findIndex((h) => OPTIONAL.test(h.name))
  const headSection = heads.slice(0, firstOptional === -1 ? heads.length : firstOptional)
  const head = words([...preface, ...headSection.flatMap((h) => h.text)].join(' '))
  if (head > HEAD_BUDGET) problems.push(`Benefit and Review focus are ${head} words; the budget is about 120 (hard cap ${HEAD_BUDGET})`)
  const total = words(lines.join(' '))
  if (total > BODY_BUDGET) problems.push(`body is ${total} words; the cap is ${BODY_BUDGET}`)

  if (focus) {
    const bullets = focus.text.filter((l) => /^\s*(?:[-*]|\d+\.)\s/.test(l))
    if (bullets.length < 1 || bullets.length > 3) problems.push(`Review focus has ${bullets.length} bullets; use 1 to 3`)
    if (!bullets.some((b) => /[\w./-]+\.\w+:\d+|[\w./-]+\.\w+/.test(b))) problems.push('Review focus names no path:line')
  }
  const changed = get(/^(what )?changed\b/i)
  if (changed) {
    const n = changed.text.filter((l) => /^\s*(?:[-*]|\d+\.)\s/.test(l)).length
    if (n > 5) problems.push(`Changed has ${n} bullets; at most 5`)
  }
  if (/[—–]/.test(body)) problems.push('contains an em or en dash; use a comma, colon or a new sentence')
  return problems
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const ownerGated = process.argv.includes('--owner-gated')
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'))
  if (!file) {
    console.error('usage: pr-body-check.mjs <body.md> [--owner-gated]')
    process.exit(2)
  }
  const problems = checkBody(readFileSync(file, 'utf8'), { ownerGated })
  if (problems.length === 0) console.log('pr body: ok')
  else {
    for (const p of problems) console.log(`pr body: ${p}`)
    process.exit(1)
  }
}
