// The brain: entities and the links between them per bank, read-only, from the brain gateway.
// A components panel has no canvas, so the graph is a tree: bank, entity, what it links to.
import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Heading,
  type PanelContext,
  plugin,
  RelativeTime,
  Row,
  read,
  Skeleton,
  Stack,
  set,
  Text,
  Tree,
} from 'orca'
import type { BankGraph, Snapshot } from './protocol'

const REFRESH_MS = 10 * 60_000

const snap = atom<Snapshot | null>(null)
const loading = atom(false)

async function load(fresh: boolean): Promise<void> {
  set(loading, true)
  try {
    set(snap, await plugin.request('brain.get', { fresh }, { timeoutMs: 120_000 }))
  } catch (e) {
    const prev = read(snap) ?? { banks: [], at: 0, error: '' }
    set(snap, { ...prev, error: e instanceof Error ? e.message : String(e) })
  } finally {
    set(loading, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('brain.changed', (s) => set(snap, s)))
  void load(false).then(() => {
    const s = read(snap)
    if (!s?.at || Date.now() - s.at > REFRESH_MS) void load(true)
  })
  const timer = setInterval(() => {
    if (read(ctx.visible)) void load(true)
  }, REFRESH_MS)
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) })
}

function items(b: BankGraph) {
  return b.entities.map((e) => ({
    key: `${b.bank}/${e.name}`,
    label: `${e.name} · ${e.mentions}`,
    children: [
      ...e.links.map((l) => ({
        key: `${b.bank}/${e.name}/link/${l.name}`,
        label: `linked: ${l.name} · ${l.shared}`,
      })),
      ...e.facts.map((f, i) => ({ key: `${b.bank}/${e.name}/fact/${i}`, label: f })),
    ],
  }))
}

function Bank({ b }: { b: BankGraph }) {
  const links = b.entities.reduce((n, e) => n + e.links.length, 0) / 2
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Text weight="semibold">{b.bank}</Text>
        <Row gap="xs">
          <Badge tone="accent">{`${b.entities.length} entities`}</Badge>
          <Badge>{`${Math.round(links)} links`}</Badge>
        </Row>
      </Row>
      {b.error ? (
        <Callout tone="warning" title={`${b.bank} not readable`}>
          {b.error}
        </Callout>
      ) : null}
      {b.entities.length ? (
        <Tree label={`${b.bank} entities`} items={items(b)} maxHeight="lg" />
      ) : b.error ? null : (
        <Text size="xs" muted>
          No entities yet.
        </Text>
      )}
      {b.models.length ? (
        <Text size="xs" muted>
          Mental models: {b.models.join(', ')}
        </Text>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const s = read(snap)
  const empty = s?.banks.every((b) => !b.entities.length) ?? false
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading level={2}>Brain</Heading>
        <Button size="sm" variant="ghost" icon="refresh" onPress={() => load(true)}>
          {read(loading) ? 'Reading' : 'Refresh'}
        </Button>
      </Row>
      {s?.at ? (
        <Text size="xs" muted>
          Read <RelativeTime at={s.at} muted /> through the brain gateway, read-only
        </Text>
      ) : null}
      {s?.error ? (
        <Callout tone="danger" title="Could not read the brain">
          {s.error}
        </Callout>
      ) : null}
      {!s ? <Skeleton shape="block" lines={5} label="Reading the brain" /> : null}
      {s?.at && empty && !s.error ? (
        <EmptyState
          icon="database"
          title="The brain holds nothing yet"
          description="Banks fill when the sync ingests the vault; it needs the Anthropic key for fact extraction (MB-646)."
        />
      ) : null}
      {s?.banks.map((b) => (
        <Bank key={b.bank} b={b} />
      ))}
    </Stack>
  )
}
