// Seeded storage stands in for a read, so `orca plugin check` and `plugin shot --scenario` need
// no agentsgym key. Numbers are the real 7-day read of 2026-12-01.
import { defineCheck } from 'orca/testing'

const now = Date.now()

export default defineCheck({
  numbers: {
    storage: {
      'last-7': {
        at: now,
        error: '',
        numbers: {
          days: 7,
          range: '2026-11-25 to 2026-12-01',
          generatedAt: now,
          kpis: [
            { label: 'Visitors', value: '181', change: '-26%', note: '' },
            { label: 'Sign-ups', value: '7', change: 'new', note: '' },
            { label: 'Revenue', value: '€4.90', change: 'new', note: '1 sale' },
            { label: 'Google clicks', value: '3', change: '+200%', note: '' },
          ],
          score: 176.24,
          counts: '14 of 21 sites with visitors · 45 open brief items · 15 new feedback',
          traffic: 'direct 81% · search 3%',
          quiet: 7,
          sites: [
            {
              id: 's1',
              name: 'wavedance',
              domain: 'wave.dance',
              visitors: 57,
              change: '-12%',
              pageviews: 74,
              days: [9, 7, 7, 12, 7, 5, 10],
              dr: 17.5,
              aeo: 93,
              eurWeek: 16.78,
            },
            {
              id: 's2',
              name: 'agentsgym',
              domain: 'agentsgym.com',
              visitors: 40,
              change: '+8%',
              pageviews: 91,
              days: [4, 6, 5, 7, 6, 5, 7],
              dr: 12,
              aeo: 80,
              eurWeek: 9.1,
            },
          ],
        },
      },
    },
  },
})
