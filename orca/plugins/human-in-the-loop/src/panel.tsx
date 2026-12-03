// Human in the loop: everything that waits for the owner, read from agent-kit's review list.
// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  EmptyState,
  Grid,
  Heading,
  List,
  ListItem,
  Markdown,
  type PanelContext,
  plugin,
  RelativeTime,
  Row,
  read,
  Spinner,
  Stack,
  set,
  shell,
  Tab,
  Tabs,
  Text,
  Textarea,
  update,
} from 'orca'
import { COMPANY } from './config'
import { inScope, TASK_KINDS } from './rows'
import type { Row as Item, ProductStage, Snapshot } from './protocol'
import { gridOf } from './stages'

const REFRESH_MS = 60_000

const snap = atom<Snapshot | null>(null)
const loading = atom(false)
/** Show every repo's PRs, not just the company's own (config repos). */
const allRepos = atom(false)
/** Per row: the confirm step of approve, the send-back draft, the last outcome. */
const confirming = atom<string>('')
/** The lane in view (the sidebar opens on Approve) and the ask opened in the detail ('' for none). */
const lane = atom<string>('')
const openId = atom<string>('')
const drafts = atom<Record<string, string>>({})
const outcome = atom<Record<string, { ok: boolean; message: string }>>({})

async function load(fresh: boolean): Promise<void> {
  set(loading, true)
  try {
    set(snap, await plugin.request('review.list', { fresh }, { timeoutMs: 120_000 }))
  } catch (e) {
    const prev = read(snap) ?? { rows: [], at: 0, partial: [], error: '' }
    set(snap, { ...prev, error: e instanceof Error ? e.message : String(e) })
  } finally {
    set(loading, false)
  }
}

/** 'Last looked' moves to now: Results start again from here. */
async function markLooked(): Promise<void> {
  try {
    await plugin.request('looked.mark', {})
    await load(false)
  } catch {
    // The mark stays where it was; the next press tries again.
  }
}

async function approve(it: Item): Promise<void> {
  if (read(confirming) !== it.id) {
    set(confirming, it.id)
    return
  }
  set(confirming, '')
  const r = await plugin.request('review.approve', { id: it.id })
  update(outcome, (o) => ({ ...o, [it.id]: r }))
}

/** Done (a You: task, a login in place) or Grant it (a permission), asked once more, on a board task. */
async function confirmDone(it: Item): Promise<void> {
  if (read(confirming) !== `done:${it.id}`) {
    set(confirming, `done:${it.id}`)
    return
  }
  set(confirming, '')
  await taskAct(it, 'done')
}

async function taskAct(it: Item, what: 'done' | 'answer'): Promise<void> {
  const text = read(drafts)[it.id] ?? ''
  const base = {
    task: it.task,
    kind: it.kind === 'you' ? ('you' as const) : ('ask' as const),
    title: it.line,
  }
  const r =
    what === 'done'
      ? await plugin.request('task.done', {
          ...base,
          text: it.kind === 'permission' && !text.trim() ? 'Yes, go ahead.' : text,
        })
      : await plugin.request('task.answer', { ...base, text })
  update(outcome, (o) => ({ ...o, [it.id]: r }))
  if (r.ok) update(drafts, (d) => ({ ...d, [it.id]: '' }))
}

async function sendBack(it: Item): Promise<void> {
  const text = read(drafts)[it.id] ?? ''
  const r = await plugin.request('review.back', { id: it.id, text })
  update(outcome, (o) => ({ ...o, [it.id]: r }))
  if (r.ok) update(drafts, (d) => ({ ...d, [it.id]: '' }))
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('review.changed', (s) => set(snap, s)))
  ctx.subscriptions.push(
    plugin.on('review.done', (d) =>
      update(outcome, (o) => ({ ...o, [d.id]: { ok: d.ok, message: d.message } })),
    ),
  )
  // Cached rows show at once; the worker reads again behind them and posts review.changed.
  void load(false)
  const timer = setInterval(() => {
    if (read(ctx.visible)) void load(true)
  }, REFRESH_MS)
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) })
}

type Lane = 'approve' | 'do' | 'results'
const LANES: { id: Lane; title: string; icon: 'check' | 'hammer' | 'bell'; line: string }[] = [
  { id: 'approve', title: 'Approve', icon: 'check', line: 'Your yes ships or builds it' },
  { id: 'do', title: 'Do', icon: 'hammer', line: 'Steps only you can take' },
  { id: 'results', title: 'Results', icon: 'bell', line: 'Asks that closed since you last looked' },
]
const laneOf = (r: Item): Lane => (r.group === 'do' ? 'do' : 'approve')
const short = (ref: string) => ref.split(' ')[0]
/** A board task that waits for him (a You: task, an agent's question, permission or login): never approved here. */
const isTask = (it: Item) => Boolean(it.task) && TASK_KINDS.has(it.kind)
/** Anything that waits on him to do or answer, not to approve: a board task, or an Orca worktree's "Needs you". */
const asksHim = (it: Item) => isTask(it) || it.kind === 'question'

/** What Done means on a board task, by kind; none: the kind has no Done (an agent's question is answered). */
function doneWords(it: Item): { press: string; sure: string; note: string } | null {
  switch (it.kind) {
    case 'you':
      return { press: 'Done', sure: 'Yes, mark done', note: 'Done marks the task done on the board and tells the CEO.' }
    case 'permission':
      return { press: 'Grant it', sure: 'Yes, grant it', note: 'Grant it tells the agent yes, go ahead.' }
    case 'auth':
      return { press: 'Done', sure: 'Yes, it is set', note: 'Done tells the agent the login or key is in place.' }
    default:
      return null
  }
}

/** Done (or Grant it) on a board task, with its confirm step: the card and the opened ask share it. */
function DoneButton({ it, variant = 'solid' }: { it: Item; variant?: 'solid' | 'outline' }) {
  const words = doneWords(it)
  if (!words) return null
  const sure = read(confirming) === `done:${it.id}`
  return (
    <Button
      size="sm"
      tone={sure ? 'warning' : 'success'}
      variant={sure ? 'solid' : variant}
      icon="check"
      onPress={() => confirmDone(it)}
    >
      {sure ? words.sure : words.press}
    </Button>
  )
}

/** The buttons of a board task: Done (by kind) and Answer, with the box his words go in. */
function TaskActions({ it }: { it: Item }) {
  const words = doneWords(it)
  const sure = read(confirming) === `done:${it.id}`
  return (
    <Stack gap="xs">
      <Textarea
        label="Your answer"
        rows={2}
        placeholder={
          it.kind === 'you'
            ? 'What you did, or your answer (optional for Done)'
            : 'What its agent should know or do'
        }
        value={read(drafts)[it.id] ?? ''}
        onChange={(v) => update(drafts, (d) => ({ ...d, [it.id]: v }))}
      />
      <Row gap="xs">
        <DoneButton it={it} />
        {sure ? (
          <Button size="sm" variant="ghost" onPress={() => set(confirming, '')}>
            Cancel
          </Button>
        ) : null}
        <Button
          size="sm"
          tone={words ? undefined : 'success'}
          variant={words ? 'outline' : 'solid'}
          icon="next"
          onPress={() => taskAct(it, 'answer')}
        >
          Answer
        </Button>
      </Row>
      <Text size="xs" muted>
        {[
          words?.note,
          it.kind === 'you'
            ? 'Answer writes your words into the task and tells the CEO.'
            : 'Answer sends your words to its agent.',
        ]
          .filter(Boolean)
          .join(' ')}
      </Text>
    </Stack>
  )
}

/** The decision memo comes first; the buttons and the links follow. */
function Actions({ it }: { it: Item }) {
  const done = read(outcome)[it.id]
  const confirm = read(confirming) === it.id
  return (
    <Stack gap="sm">
      {it.github ? (
        <Stack gap="xs">
          <Row>
            <Button
              size="sm"
              tone="success"
              icon="open-external"
              onPress={() => shell.openExternal(`${it.github?.url}/files`)}
            >
              {`1. Approve ${it.github.key} on GitHub`}
            </Button>
          </Row>
          <Text size="xs" muted>
            Its PR needs your own approval on GitHub first. Then press Refresh: step 2 unlocks.
          </Text>
        </Stack>
      ) : null}
      {isTask(it) ? (
        <TaskActions it={it} />
      ) : it.canApprove ? (
        <Stack gap="xs">
          <Row gap="xs">
            <Button
              size="sm"
              tone={confirm ? 'warning' : 'success'}
              icon="check"
              disabled={Boolean(it.github)}
              onPress={() => approve(it)}
            >
              {confirm
                ? `Yes, approve ${it.ref}`
                : it.kind === 'result'
                  ? `${it.github ? '2. ' : ''}Approve and merge`
                  : 'Approve, build it'}
            </Button>
            {confirm ? (
              <Button size="sm" variant="ghost" onPress={() => set(confirming, '')}>
                Cancel
              </Button>
            ) : null}
          </Row>
          <Textarea
            label="Send back with"
            rows={2}
            placeholder="What should change"
            value={read(drafts)[it.id] ?? ''}
            onChange={(v) => update(drafts, (d) => ({ ...d, [it.id]: v }))}
          />
          <Row>
            <Button size="sm" variant="outline" icon="edit" onPress={() => sendBack(it)}>
              Send back
            </Button>
          </Row>
        </Stack>
      ) : it.kind === 'question' ? (
        <Stack gap="xs">
          <Textarea
            label="Your answer"
            rows={2}
            placeholder="What its agent should do"
            value={read(drafts)[it.id] ?? ''}
            onChange={(v) => update(drafts, (d) => ({ ...d, [it.id]: v }))}
          />
          <Row>
            <Button size="sm" tone="success" icon="next" onPress={() => sendBack(it)}>
              Send answer
            </Button>
          </Row>
        </Stack>
      ) : (
        <Text size="xs" muted>
          Approve it on GitHub: the link below.
        </Text>
      )}
      {done ? (
        <Text tone={done.ok ? 'success' : 'danger'} size="sm">
          {done.message}
        </Text>
      ) : null}
    </Stack>
  )
}

/** One ask opened: the memo first, then the buttons, then the links. */
function Detail({ it }: { it: Item }) {
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Button size="sm" variant="ghost" icon="collapse" onPress={() => set(openId, '')}>
          Back
        </Button>
        <Row gap="xs" align="center">
          <Text size="xs" muted>
            {it.ref}
          </Text>
          <Badge>{it.product}</Badge>
        </Row>
      </Row>
      {asksHim(it) ? (
        <Stack gap="xs">
          <Heading level={2}>{youLine(it)}</Heading>
          <Text size="xs" muted>
            {factsOf(it)}
          </Text>
          {it.ask && it.ask !== it.action ? <Text>{it.ask}</Text> : null}
          <Text size="xs" muted>
            {it.line}
          </Text>
        </Stack>
      ) : (
        <Heading level={3}>{it.line}</Heading>
      )}
      {asksHim(it) ? null : (
        <Text size="xs" muted>
          {it.why}
          {it.ci ? ` · CI ${it.ci}` : ''} · waiting <RelativeTime at={it.at} muted />
        </Text>
      )}
      {it.unblocks && !asksHim(it) ? (
        <Text size="xs" tone="accent">
          Unblocks: {it.unblocks}
          {it.stage ? ` (${it.stage} stage)` : ''}
        </Text>
      ) : null}
      {it.summary ? (
        <Markdown content={it.summary} />
      ) : asksHim(it) ? null : (
        <Text muted>No memo: ask the CEO.</Text>
      )}
      <Actions it={it} />
      {it.links.length ? (
        <Stack gap="xs">
          <Text size="xs" weight="semibold" muted>
            Links
          </Text>
          <Row gap="xs" wrap>
            {it.links.map((l) => (
              <Button
                key={l.url}
                size="sm"
                variant="outline"
                icon="open-external"
                onPress={() => shell.openExternal(l.url)}
              >
                {l.label}
              </Button>
            ))}
          </Row>
        </Stack>
      ) : null}
    </Stack>
  )
}

/** The lane's one filled button: the ask that unblocks the most, when its action is safe from here. */
function CardAction({ it, primary }: { it: Item; primary: boolean }) {
  const variant = primary ? 'solid' : 'outline'
  if (it.github)
    return (
      <Button
        size="sm"
        tone="success"
        variant={variant}
        icon="open-external"
        onPress={() => shell.openExternal(`${it.github?.url}/files`)}
      >
        Approve on GitHub
      </Button>
    )
  if (it.canApprove)
    return (
      <Button
        size="sm"
        tone={read(confirming) === it.id ? 'warning' : 'success'}
        variant={primary || read(confirming) === it.id ? 'solid' : 'outline'}
        icon="check"
        onPress={() => approve(it)}
      >
        {read(confirming) === it.id
          ? `Yes, approve ${short(it.ref)}`
          : it.kind === 'result'
            ? 'Approve and merge'
            : 'Approve, build it'}
      </Button>
    )
  return (
    <Button size="sm" variant={variant} icon="next" onPress={() => set(openId, it.id)}>
      Open
    </Button>
  )
}

/** A board task's first line: what he does, verb first. */
const youLine = (it: Item) => `You: ${it.action || it.line.replace(/^you:\s*/i, '')}`
/** Its second line: minutes, what it unblocks, how long it waits. */
const factsOf = (it: Item) =>
  [it.minutes ? `${it.minutes} min` : '', it.unblocks, it.at ? `waiting ${span(Date.now() - it.at)}` : '']
    .filter(Boolean)
    .join(' · ')
/** Where it lives, small and grey: the task, its repo, its PR when one is linked. */
const whereOf = (it: Item) => {
  const pr = it.links.map((l) => /\/pull\/(\d+)/.exec(l.url)?.[1]).find(Boolean)
  return [short(it.ref), it.repo || it.product, pr && !short(it.ref).includes(`#${pr}`) ? `#${pr}` : '']
    .filter(Boolean)
    .join(' · ')
}

/**
 * A board task that waits for him (KIT-30): what he does, nothing else. Line 1 large, "You:" and the action;
 * line 2 small, minutes, what it unblocks, the wait, and where it lives on the right. Open (the description's
 * first link) and Done lead; Answer and the memo are quiet.
 */
function TaskCard({ it }: { it: Item }) {
  const first = it.links[0]
  const words = doneWords(it)
  return (
    <Card>
      <Stack gap="xs">
        <Heading level={2}>{youLine(it)}</Heading>
        <Row justify="between" gap="sm" align="start">
          <Text size="xs" muted>
            {factsOf(it)}
          </Text>
          <Text size="xs" muted>
            {whereOf(it)}
          </Text>
        </Row>
        <Row gap="xs" wrap>
          {first ? (
            <Button size="sm" icon="open-external" onPress={() => shell.openExternal(first.url)}>
              Open
            </Button>
          ) : null}
          {words ? (
            <DoneButton it={it} />
          ) : (
            <Button size="sm" tone="success" icon="next" onPress={() => set(openId, it.id)}>
              Answer
            </Button>
          )}
          {read(confirming) === `done:${it.id}` ? (
            <Button size="sm" variant="ghost" onPress={() => set(confirming, '')}>
              Cancel
            </Button>
          ) : null}
          {words ? (
            <Button size="sm" variant="ghost" onPress={() => set(openId, it.id)}>
              Answer
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onPress={() => set(openId, it.id)}>
            Read the memo
          </Button>
        </Row>
        {read(outcome)[it.id] ? (
          <Text size="xs" tone={read(outcome)[it.id].ok ? 'success' : 'danger'}>
            {read(outcome)[it.id].message}
          </Text>
        ) : null}
      </Stack>
    </Card>
  )
}

function CardView({ it, primary }: { it: Item; primary: boolean }) {
  if (asksHim(it)) return <TaskCard it={it} />
  return (
    <Card title={`${it.ref} · ${it.product}`} description={it.line}>
      <Stack gap="xs">
        <Text size="xs" tone="accent">
          {it.unblocks}
          {it.stage ? ` · ${it.stage}` : ''}
        </Text>
        <Text size="xs" muted>
          {it.why}
          {it.ci ? ` · CI ${it.ci}` : ''} · waiting <RelativeTime at={it.at} muted />
        </Text>
        <Row gap="xs" wrap>
          <CardAction it={it} primary={primary} />
          <Button size="sm" variant="ghost" onPress={() => set(openId, it.id)}>
            Read the memo
          </Button>
        </Row>
        {read(outcome)[it.id] ? (
          <Text size="xs" tone={read(outcome)[it.id].ok ? 'success' : 'danger'}>
            {read(outcome)[it.id].message}
          </Text>
        ) : null}
      </Stack>
    </Card>
  )
}

function oldest(rows: Item[]): number {
  return rows.reduce((m, r) => (r.at && (!m || r.at < m) ? r.at : m), 0)
}

function LaneRows({ rows, lane }: { rows: Item[]; lane: Lane }) {
  if (!rows.length)
    return (
      <EmptyState
        icon="check"
        title={lane === 'approve' ? 'Nothing to approve' : 'Nothing to do'}
        description={
          lane === 'approve'
            ? 'New specs, results and PRs that need your yes show up here.'
            : 'Steps only you can take show up here.'
        }
      />
    )
  const top = rows.slice(0, COMPANY.cards)
  const rest = rows.slice(COMPANY.cards)
  return (
    <Stack gap="sm">
      <Grid minItemWidth="lg" gap="sm">
        {top.map((it, i) => (
          <CardView key={it.id} it={it} primary={i === 0} />
        ))}
      </Grid>
      {rest.length ? (
        <List label={`More in ${lane}`}>
          {rest.map((it) => (
            <ListItem
              key={it.id}
              title={asksHim(it) ? `${youLine(it)} · ${short(it.ref)}` : `${it.ref} · ${it.line}`}
              description={`${it.unblocks}${it.stage ? ` · ${it.stage}` : ''}`}
              onPress={() => set(openId, it.id)}
            />
          ))}
        </List>
      ) : null}
    </Stack>
  )
}

function ResultsLane({ s }: { s: Snapshot }) {
  const list = s.results ?? []
  if (!list.length)
    return (
      <EmptyState
        icon="check"
        title="Nothing new"
        description="Asks that you answered or that closed on their own show up here."
      />
    )
  return (
    <Stack gap="sm">
      <List label="Closed since you last looked">
        {list.map((e) => (
          <ListItem
            key={`${e.id}:${e.closed}`}
            title={`${e.ref} · ${e.line}`}
            description={`${e.product} · waited ${span(e.closed - e.opened)}`}
            icon="check"
          />
        ))}
      </List>
      <Row>
        <Button size="sm" variant="outline" icon="check" onPress={() => markLooked()}>
          Mark all as seen
        </Button>
      </Row>
    </Stack>
  )
}

function span(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000))
  if (m < 90) return `${m} min`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`
}

/** Product by stage: each open ask in the stage it unblocks. The product's stage today has a border.
 *  Every row shares the same equal-width stage columns, so a cell sits under its header. */
function StageGrid({ rows, stages }: { rows: Item[]; stages: ProductStage[] }) {
  const { stages: cols, lines } = gridOf(rows, stages)
  if (!lines.length) return null
  const byId = new Map(rows.map((r) => [r.id, r]))
  const colW = Math.floor(100 / cols.length)
  const chips = (ids: string[] | undefined) =>
    (ids ?? []).map((id) => {
      const r = byId.get(id)
      return r ? (
        <Badge key={id} tone={laneOf(r) === 'approve' ? 'success' : 'neutral'}>
          {short(r.ref)}
        </Badge>
      ) : null
    })
  return (
    <Card title="Where you block a stage" description="Each open ask under the stage it unblocks.">
      <Stack gap="sm">
        <Row gap="none">
          {cols.map((c) => (
            <Box key={c} width={`${colW}%`} shrink={false} paddingX="xs">
              <Text size="xs" muted>
                {c}
              </Text>
            </Box>
          ))}
        </Row>
        {lines.map((l) => (
          <Stack key={l.name} gap="xs">
            <Row gap="xs" align="center">
              <Text size="xs" weight="semibold">
                {l.name}
              </Text>
              <Text size="xs" muted>
                {l.now ? `in ${l.now}` : 'no stage'}
              </Text>
            </Row>
            {l.now ? (
              <Row gap="none" align="stretch">
                {cols.map((c) => (
                  <Box key={c} width={`${colW}%`} shrink={false} padding="xs">
                    <Box
                      padding="xs"
                      radius="sm"
                      background="muted"
                      border={l.now === c ? 'accent' : false}
                      minHeight={36}
                    >
                      <Stack gap="xs">{chips(l.cells[c])}</Stack>
                    </Box>
                  </Box>
                ))}
              </Row>
            ) : (
              <Box padding="xs" radius="sm" background="muted">
                <Row gap="xs" wrap>
                  {chips(l.cells[''])}
                </Row>
              </Box>
            )}
          </Stack>
        ))}
        <Text size="xs" muted>
          Green: your approval. Grey: your step. Bordered: the product's stage today.
        </Text>
      </Stack>
    </Card>
  )
}

const HEAT_TONE = ['muted', 'card', 'warning', 'danger'] as const
const heatLevel = (n: number) => (n < 1 ? 0 : n < 6 ? 1 : n < 11 ? 2 : 3)

/** When work waited for him: asks open in each hour of the last seven days, one row per day. */
function HeatGrid({ heat, note }: { heat: number[][]; note: string }) {
  if (!heat.length) return null
  const day = (i: number) =>
    new Date(Date.now() - (heat.length - 1 - i) * 86_400_000).toLocaleDateString([], {
      weekday: 'short',
      day: 'numeric',
    })
  return (
    <Card title="When work waited for you" description="Asks open in each hour, the last 7 days.">
      <Stack gap="xs">
        {heat.map((hours, i) => (
          <Row key={day(i)} gap="none" align="center">
            <Box width="22%" shrink={false}>
              <Text size="xs" muted>
                {day(i)}
              </Text>
            </Box>
            {hours.map((n, h) => (
              <Box key={h} width={`${Math.floor(78 / 24)}%`} shrink={false} padding="none">
                <Box
                  height={12}
                  radius="sm"
                  margin="none"
                  background={n < 0 ? 'none' : HEAT_TONE[heatLevel(n)]}
                  border={n < 0}
                />
              </Box>
            ))}
          </Row>
        ))}
        <Text size="xs" muted>
          Grey: under 6 open. Amber: 6 to 10. Red: 11 or more. Dashed: still to come. {note}
        </Text>
      </Stack>
    </Card>
  )
}

/** The hours asks arrive in, as one line: when to look. */
function whenToLook(hours: number[]): string {
  const total = hours.reduce((a, b) => a + b, 0)
  if (total < 8) return ''
  const first = hours.findIndex((n) => n > 0)
  const last = hours.length - 1 - [...hours].reverse().findIndex((n) => n > 0)
  const at = (h: number) => `${String(h).padStart(2, '0')}:00`
  return `Asks arrive between ${at(first)} and ${at(last + 1)} (${total} read so far).`
}

export default function Panel() {
  const s = read(snap)
  const busy = read(loading)
  const every = s?.rows ?? []
  const all = read(allRepos)
  const rows = inScope(every, all, s?.repos ?? [])
  const hidden = every.length - inScope(every, false, s?.repos ?? []).length
  const open = rows.find((r) => r.id === read(openId))
  const byLane = (l: Lane) => rows.filter((r) => laneOf(r) === l)
  const approveRows = byLane('approve')
  const doRows = byLane('do')
  const resultsN = s?.results?.length ?? 0
  // Unless he picked one, the sidebar opens on the first lane that has something for him.
  const shown = read(lane) || (approveRows.length ? 'approve' : doRows.length ? 'do' : resultsN ? 'results' : 'approve')
  const note = s ? whenToLook(s.hours ?? []) : ''
  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>Human in the loop</Heading>
        <Row gap="xs">
          {busy ? <Spinner label="Reading" labelHidden /> : null}
          {hidden > 0 || all ? (
            <Button size="sm" variant="ghost" onPress={() => set(allRepos, !all)}>
              {all ? 'Default repos' : `All repos (+${hidden})`}
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" icon="refresh" onPress={() => load(true)}>
            Refresh
          </Button>
        </Row>
      </Row>
      {s?.at ? (
        <Text size="xs" muted>
          Updated <RelativeTime at={s.at} muted /> from the work board and GitHub
        </Text>
      ) : null}
      {s?.error ? (
        <Callout tone="danger" title="Could not read the list">
          {s.error}
        </Callout>
      ) : null}
      {s?.partial.length ? (
        <Callout tone="warning" title="Some sources were not read">
          {s.partial.join('; ')}
        </Callout>
      ) : null}
      {!s || (!s.at && !s.rows.length && !s.error) ? (
        <Spinner label="Reading the review list" />
      ) : null}
      {open ? (
        <Detail it={open} />
      ) : s ? (
        <Stack gap="md">
          <Tabs
            label="Lanes"
            value={shown}
            onChange={(v) => {
              // Leaving Results is looking at it: the mark moves to now.
              if (shown === 'results' && v !== 'results') void markLooked()
              set(lane, v)
            }}
          >
            {LANES.map((l) => {
              const list = l.id === 'approve' ? approveRows : l.id === 'do' ? doRows : []
              const n = l.id === 'results' ? resultsN : list.length
              const wait = oldest(list)
              return (
                <Tab key={l.id} value={l.id} label={`${l.title} ${n}`} icon={l.icon}>
                  <Stack gap="sm">
                    <Text size="xs" muted>
                      {l.line}
                      {wait ? ` · oldest ${span(Date.now() - wait)}` : ''}
                      {l.id === 'results' && s.looked
                        ? ` · since ${new Date(s.looked).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                        : ''}
                    </Text>
                    {l.id === 'results' ? (
                      <ResultsLane s={s} />
                    ) : (
                      <LaneRows rows={list} lane={l.id} />
                    )}
                  </Stack>
                </Tab>
              )
            })}
          </Tabs>
          {/* One column in the sidebar; the two grids sit side by side when the panel is wide. */}
          <Grid minItemWidth="lg" gap="md">
            <StageGrid rows={rows} stages={s.stages ?? []} />
            <HeatGrid heat={s.heat ?? []} note={note} />
          </Grid>
        </Stack>
      ) : null}
    </Stack>
  )
}
