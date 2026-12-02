// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh host.
// Seeded storage stands in for a read, so check does not need the board or GitHub.
import { defineCheck } from 'orca/testing'
import { heat } from './log'

const now = Date.now()
const H = 3_600_000

const base = {
  unblocks: 'Merges the work and frees its agent',
  rank: 80,
  github: null,
  why: 'Result to ship',
  ci: 'passing',
  links: [],
  canApprove: false,
  task: '',
}

const approve = [
  {
    ...base,
    id: 'maelstrom/699',
    ref: 'MB-699 #792',
    kind: 'result',
    group: 'approve',
    product: 'wavedance',
    productKey: 'wavedance',
    stage: 'launch',
    line: 'Approve YouTube and TikTok autonomy: agents post the planned rows by rule',
    unblocks: 'Unblocks 13 uploads (3 long videos, 10 Shorts), 5 Dec to 2 Jan',
    summary: '## Ask\nApprove: the YouTube kit posts by rule, so agents upload 13 rows.',
    github: { key: 'MB-699', url: 'https://github.com/biering/maelstrom/pull/792' },
    canApprove: true,
    task: 'maelstrom/699',
    at: now - H,
  },
  {
    ...base,
    id: 'maelstrom/697',
    ref: 'MB-697 #794',
    kind: 'result',
    group: 'approve',
    product: 'agentsgym',
    productKey: 'agentsgym',
    stage: 'build',
    line: 'Ship the pages AI reads, per question',
    summary: '## Ask\nMerge it.',
    canApprove: true,
    task: 'maelstrom/697',
    at: now - 37 * 60_000,
  },
  {
    ...base,
    id: 'maelstrom/676',
    ref: 'MB-676 #793',
    kind: 'result',
    group: 'approve',
    product: 'wavedance',
    productKey: 'wavedance',
    stage: 'launch',
    line: 'Ship the light bands wallpaper piece',
    summary: '## Ask\nMerge it.',
    canApprove: true,
    task: 'maelstrom/676',
    at: now - 58 * 60_000,
  },
  {
    ...base,
    id: 'pr:biering/leverage#1866',
    ref: '#1866',
    kind: 'pr',
    group: 'approve',
    product: 'leverage',
    line: 'Admin and admin-api check Cloudflare Access at the origin',
    unblocks: 'Lets the PR merge',
    why: 'Needs your approval on GitHub: new dependency: jose',
    summary: '',
    links: [{ url: 'https://github.com/biering/leverage/pull/1866', label: 'Pull request' }],
    at: now - 27 * 24 * H,
  },
]

const doRows = [
  {
    ...base,
    id: 'task:maelstrom/458',
    ref: 'MB-458',
    kind: 'you',
    group: 'do',
    product: 'wavedance',
    productKey: 'wavedance',
    stage: 'launch',
    line: 'launch the Wavedance X ads (100 EUR)',
    unblocks: 'Lets the CEO carry on with the next step',
    why: 'Only you can do this',
    ci: '',
    summary: '1. Open ads.x.com\n2. Launch the campaign',
    task: 'maelstrom/458',
    rank: 75,
    at: now - 15 * 24 * H,
  },
  {
    ...base,
    id: 'task:maelstrom/418',
    ref: 'MB-418',
    kind: 'you',
    group: 'do',
    product: 'maelstrom',
    line: 'connect the unlockhours Stripe account',
    why: 'Only you can do this',
    ci: '',
    summary: '',
    task: 'maelstrom/418',
    rank: 60,
    at: now - 6 * 24 * H,
  },
]

const stages = [
  { product: 'wavedance', stage: 'launch', blocker: 'visits' },
  { product: 'agentsgym', stage: 'build', blocker: 'a paid step' },
]

// Asks opened over the week and still open or closed since.
const week = Array.from({ length: 14 }, (_, i) => ({
  id: `w${i}`,
  ref: `MB-${i}`,
  line: '',
  product: '',
  kind: 'you',
  opened: now - (6 - Math.floor(i / 2)) * 24 * H - (i % 3) * H,
  seen: now - (6 - Math.floor(i / 2)) * 24 * H,
  closed: i % 4 === 0 ? now - 2 * H : 0,
}))

const snapshot = {
  at: now,
  error: '',
  partial: [],
  stages,
  heat: heat(week, now),
  looked: now - 4 * H,
  hours: [0, 0, 0, 0, 0, 0, 0, 0, 3, 4, 2, 2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  results: [
    {
      id: 'task:maelstrom/430',
      ref: 'MB-430',
      line: 'pick the app icon',
      product: 'tinybreath',
      kind: 'you',
      opened: now - 30 * H,
      seen: now - 30 * H,
      closed: now - 2 * H,
    },
    {
      id: 'maelstrom/650',
      ref: 'MB-650 #760',
      line: 'Ship the loop report',
      product: 'maelstrom',
      kind: 'result',
      opened: now - 5 * H,
      seen: now - 5 * H,
      closed: now - 3 * H,
    },
  ],
}

export default defineCheck({
  // The sidebar opens here: Approve first, cards for the top three, then the stage grid.
  approve: { storage: { last: { ...snapshot, rows: [...approve, ...doRows] } } },
  // Only steps for him: the sidebar opens on Do by itself.
  doOnly: { storage: { last: { ...snapshot, rows: doRows } } },
  dark: { theme: 'dark', storage: { last: { ...snapshot, rows: [...approve, ...doRows] } } },
  light: { theme: 'light', storage: { last: { ...snapshot, rows: [...approve, ...doRows] } } },
  // Nothing waits but something closed since he looked: the sidebar opens on Results.
  resultsOnly: { storage: { last: { ...snapshot, rows: [] } } },
  empty: { storage: { last: { ...snapshot, rows: [], results: [] } } },
  failed: {
    storage: {
      last: { ...snapshot, rows: approve.slice(0, 1), error: 'gh: not logged in', partial: ['stages: loop failed'] },
    },
  },
})
