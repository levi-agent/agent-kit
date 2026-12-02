// Seeded storage stands in for a read. The entities are an illustration of the panel's shape: the
// brain on the mini held no banks on 2026-12-01 (no Anthropic key for fact extraction yet).
import { defineCheck } from 'orca/testing'

const now = Date.now()
const bank = (name: string) => ({
  bank: name,
  error: '',
  facts: 12,
  models: ['Weekly profit'],
  entities: [
    {
      name: 'Maelstrom',
      mentions: 7,
      links: [
        { name: 'Wavedance', shared: 4 },
        { name: 'agentsgym', shared: 3 },
      ],
      facts: ['Maelstrom ships Wavedance and agentsgym with agents.'],
    },
    {
      name: 'Wavedance',
      mentions: 4,
      links: [{ name: 'Maelstrom', shared: 4 }],
      facts: ['Wavedance is the live wallpaper app for the Mac.'],
    },
  ],
})

export default defineCheck({
  graph: { storage: { last: { at: now, error: '', banks: [bank('maelstrom')] } } },
  empty: {
    storage: {
      last: {
        at: now,
        error: '',
        banks: [
          {
            bank: 'personal',
            error: "Bank 'personal' not found",
            facts: 0,
            models: [],
            entities: [],
          },
        ],
      },
    },
  },
})
