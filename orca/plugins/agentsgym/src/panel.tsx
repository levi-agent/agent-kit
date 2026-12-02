// agentsgym numbers: the company's visitors, sign-ups, revenue, Google clicks, Distribution Score and
// sites, read from agentsgym by the worker. Read-only; refreshes every 5 minutes while visible.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  EmptyState,
  Grid,
  Heading,
  type PanelContext,
  plugin,
  RelativeTime,
  Row,
  read,
  Skeleton,
  Stack,
  set,
  Tab,
  Table,
  Tabs,
  Text,
} from 'orca'
import type { Kpi, Snapshot } from './protocol'

const REFRESH_MS = 5 * 60_000
const BARS = '▁▂▃▄▅▆▇█'

const days = atom('agentsgym-days', 7)
const snap = atom<Snapshot | null>(null)
const loading = atom(false)

async function load(fresh: boolean): Promise<void> {
  const d = read(days)
  set(loading, true)
  try {
    const s = await plugin.request('numbers.get', { days: d, fresh }, { timeoutMs: 60_000 })
    if (read(days) === d) set(snap, s)
  } catch (e) {
    const prev = read(snap) ?? { numbers: null, at: 0, error: '' }
    set(snap, { ...prev, error: e instanceof Error ? e.message : String(e) })
  } finally {
    set(loading, false)
  }
}

function pick(value: string): void {
  set(days, Number(value))
  set(snap, null)
  void load(false)
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('numbers.changed', (s) => {
      if (s.days === read(days)) set(snap, s)
    }),
  )
  void load(false)
  const timer = setInterval(() => {
    if (read(ctx.visible)) void load(true)
  }, REFRESH_MS)
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) })
}

const bars = (points: number[]): string => {
  const max = Math.max(0, ...points)
  if (!points.length) return ''
  return points
    .map((v) => (max <= 0 ? BARS[0] : BARS[Math.min(7, Math.round((v / max) * 7))]))
    .join('')
}

const tone = (change: string) =>
  change.startsWith('+') || change === 'new'
    ? 'success'
    : change.startsWith('-')
      ? 'danger'
      : 'neutral'

function KpiCard({ k }: { k: Kpi }) {
  return (
    <Card title={k.label}>
      <Stack gap="xs">
        <Heading level={2}>{k.value}</Heading>
        <Row gap="xs">
          {k.change ? <Badge tone={tone(k.change)}>{k.change}</Badge> : null}
          {k.note ? (
            <Text size="xs" muted>
              {k.note}
            </Text>
          ) : null}
        </Row>
      </Stack>
    </Card>
  )
}

export default function Panel() {
  const s = read(snap)
  const n = s?.numbers
  const d = read(days)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading level={2}>{s?.company ? `agentsgym · ${s.company}` : 'agentsgym'}</Heading>
        <Button size="sm" variant="ghost" icon="refresh" onPress={() => load(true)}>
          {read(loading) ? 'Reading' : 'Refresh'}
        </Button>
      </Row>
      <Tabs label="Window" value={String(d)} onChange={pick}>
        <Tab value="7" label="7 days">
          <Text size="xs" muted>
            Against the 7 days before
          </Text>
        </Tab>
        <Tab value="30" label="30 days">
          <Text size="xs" muted>
            Against the 30 days before
          </Text>
        </Tab>
        <Tab value="90" label="90 days">
          <Text size="xs" muted>
            Against the 90 days before
          </Text>
        </Tab>
      </Tabs>
      {s?.error ? (
        <Callout tone="danger" title="Could not read agentsgym">
          {s.error}
          {n ? ' The numbers below are the last good read.' : ''}
        </Callout>
      ) : null}
      {!s ? <Skeleton shape="block" lines={6} label="Reading agentsgym" /> : null}
      {s && !n && !s.error ? (
        <EmptyState
          icon="bar-chart-3"
          title="No numbers yet"
          description="agentsgym has not answered."
        />
      ) : null}
      {n ? (
        <Stack gap="md">
          <Text size="xs" muted>
            {n.range} · read <RelativeTime at={s?.at ?? 0} muted /> · UTC days
          </Text>
          <Grid columns={2} gap="sm">
            {n.kpis.map((k) => (
              <KpiCard key={k.label} k={k} />
            ))}
          </Grid>
          <Stack gap="xs">
            {n.score !== null ? (
              <Text>
                Distribution Score <Text weight="semibold">€{n.score.toFixed(2)}/week</Text>
              </Text>
            ) : null}
            <Text size="xs" muted>
              {n.counts}
            </Text>
            {n.traffic ? (
              <Text size="xs" muted>
                Traffic: {n.traffic}
              </Text>
            ) : null}
          </Stack>
          <Table
            label="Sites"
            maxHeight="lg"
            emptyText="No site had visitors in this window"
            columns={[
              { key: 'site', label: 'Site', width: 'md' },
              { key: 'visitors', label: 'Visitors', align: 'end' },
              { key: 'change', label: 'Change', align: 'end', hideBelow: 'sm' },
              { key: 'days', label: 'By day', hideBelow: 'md' },
              { key: 'dr', label: 'DR', align: 'end', hideBelow: 'md' },
              { key: 'eur', label: '€/week', align: 'end' },
            ]}
            rows={n.sites.map((x) => ({
              key: x.id,
              cells: {
                site: x.name,
                visitors: x.visitors,
                change: x.change,
                days: bars(x.days),
                dr: x.dr === null ? '-' : Math.round(x.dr),
                eur: x.eurWeek === null ? '-' : x.eurWeek.toFixed(2),
              },
            }))}
          />
          {n.quiet ? (
            <Text size="xs" muted>
              {n.quiet} more site{n.quiet === 1 ? '' : 's'} without visitors in this window.
            </Text>
          ) : null}
        </Stack>
      ) : null}
    </Stack>
  )
}
