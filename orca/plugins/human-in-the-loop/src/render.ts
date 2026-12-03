// The panel as HTML: KIT-31's variant C, "Next up and queue". One "Next for you" block in full with its
// buttons, then one-line rows; the agents' sections beside it when the panel is wide (panel.css decides).
// Pure strings, so the tests read them; frame.ts puts them on the page and listens for data-act.
import { type IconName, icon } from './icons'
import { esc, link, md } from './md'
import type { AgentRow, HandedRow, Handoff, Hand, Party, Row, Snapshot } from './protocol'
import {
  asksHim,
  type Button,
  buttonsOf,
  clock,
  dayTime,
  digestOf,
  hintOf,
  isFresh,
  isOld,
  type Item,
  type Model,
  modelOf,
  productOf,
  prOf,
  type Section,
  sentenceOf,
  span,
  type Tab,
  type Ui,
  unblocksOf,
} from './view'

interface People {
  owner: string
  ceo: string
}

const PARTY: Record<Party | 'reviewer', string> = { you: 'You', agent: 'An agent', ceo: 'The CEO', reviewer: 'The reviewer' }
const initial = (name: string, fallback: string) => (name.trim().charAt(0) || fallback).toUpperCase()

/** One party's marker: a green circle is him, a square with the bot an agent, an outlined square the CEO. */
function avatar(who: Party | 'reviewer', p: People, cls = ''): string {
  const c = cls ? ` ${cls}` : ''
  if (who === 'you') return `<span class="hh-av you${c}">${esc(initial(p.owner, 'Y'))}</span>`
  if (who === 'ceo') return `<span class="hh-av ceo${c}">${esc(initial(p.ceo, 'C'))}</span>`
  return `<span class="hh-av bot${c}">${icon('bot')}</span>`
}

/** Who holds it; with `pair`, also who handed it over and the arrow. */
function hand(h: Hand, p: People, pair: boolean): string {
  const label = pair && h.from ? `${PARTY[h.from]} handed it to ${PARTY[h.holder].toLowerCase()}` : `${PARTY[h.holder]} ${h.holder === 'you' ? 'hold' : 'holds'} it`
  const from = pair && h.from ? `${avatar(h.from, p, 'from')}${icon('arrow-right', { cls: 'hh-arr' })}` : ''
  return `<span class="hh-hand" role="img" aria-label="${esc(label)}">${from}${avatar(h.holder, p)}</span>`
}

const KIND_ICON: Record<Row['group'], { icon: IconName; label: string }> = {
  do: { icon: 'hand', label: 'Do' },
  decide: { icon: 'circle-help', label: 'Decide' },
  approve: { icon: 'git-pull-request', label: 'Approve' },
}
const STUCK_ICON: Record<string, { icon: IconName; cls: string; label: string }> = {
  error: { icon: 'circle-x', cls: 'k-err', label: 'Error' },
  limit: { icon: 'circle-pause', cls: 'k-limit', label: 'Stopped at a limit' },
  prompt: { icon: 'circle-pause', cls: 'k-limit', label: 'Waits at a prompt' },
  waits: { icon: 'hourglass', cls: 'k-waits', label: 'Waits behind another task' },
}
const HANDED: Record<HandedRow['kind'], { icon: IconName; word: string }> = {
  merged: { icon: 'git-merge', word: 'Merged' },
  none: { icon: 'circle-minus', word: 'No change' },
  closed: { icon: 'check', word: 'Closed' },
}

const kbd = (key: string) => (key ? `<kbd class="hh-kbd">${key}</kbd>` : '')
const chip = (html: string, cls = '') => `<span class="hh-chip${cls ? ` ${cls}` : ''}">${html}</span>`
const minutes = (n: number | undefined, cls = 't keep') => (n ? chip(`${icon('timer')}${n} min`, cls) : '')

function button(b: Button, id: string, size = ''): string {
  const cls = ['hh-btn', b.primary ? 'pri' : '', b.sure ? 'sure' : '', !b.primary && !b.icon ? 'ghost' : '', size].filter(Boolean).join(' ')
  const url = b.url ? ` data-url="${esc(b.url)}"` : ''
  return `<button class="${cls}" data-act="${b.act}" data-id="${esc(id)}"${url}${b.disabled ? ' disabled' : ''}>${b.icon ? icon(b.icon) : ''}${esc(b.label)}${kbd(b.key)}</button>`
}

function outcome(ui: Ui, id: string): string {
  const o = ui.outcome[id]
  return o ? `<p class="hh-out ${o.ok ? 'ok' : 'bad'}" role="status">${esc(o.message)}</p>` : ''
}

/** The one thing to do now, in full, with its buttons. */
function nextBlock(it: Row, m: Model, ui: Ui, p: People, now: number): string {
  const un = unblocksOf(it)
  return `<div class="hh-next${m.cur === it.id ? ' cur' : ''}" data-row="${esc(it.id)}">
<div class="hh-next-h">${avatar('you', p)}<span class="hh-next-l">Next for you</span>${minutes(it.minutes)}<span class="hh-id">${esc(it.ref.split(' ')[0])}</span><span class="hh-age${isOld(it.at, now) ? ' old' : ''}">${it.at ? `waiting ${span(now - it.at)}` : ''}</span></div>
<button class="hh-next-t" data-act="pick" data-id="${esc(it.id)}">${esc(sentenceOf(it))}</button>
${un ? `<p class="hh-next-u">${icon('arrow-right')}<span>Unblocks: ${esc(un)}</span></p>` : ''}
<div class="hh-next-b">${buttonsOf(it, ui).map((b) => button(b, it.id)).join('')}</div>
${outcome(ui, it.id)}
</div>`
}

/**
 * Under a queue row: the second press a `d` asked for, and how the row's last action ended. The row is one
 * line with no buttons of its own, so without this a second `d` would act unseen and a failure say nothing.
 * Not beside its own open detail, which shows both.
 */
function rowState(it: Row, m: Model, ui: Ui): string {
  if (m.open?.id === it.id) return ''
  const asked = ui.confirm === `done:${it.id}` || ui.confirm === `approve:${it.id}`
  const said = outcome(ui, it.id)
  if (!asked && !said) return ''
  const buttons = asked
    ? buttonsOf(it, ui)
        .filter((b) => b.sure || b.act === 'cancel')
        .map((b) => button(b, it.id, 'sm'))
        .join('')
    : ''
  return `<div class="hh-row-x" data-row="${esc(it.id)}">${buttons}${said}</div>`
}

function yoursRow(it: Row, m: Model, ui: Ui, p: People, now: number): string {
  const k = KIND_ICON[it.group]
  const h = it.hand ?? { holder: 'you' as const, from: '' as const, since: it.at }
  const pr = prOf(it)
  const un = unblocksOf(it)
  return `<div class="hh-row${m.cur === it.id ? ' cur' : ''}" data-row="${esc(it.id)}">
${hand(h, p, isFresh(h.since, now))}
<span class="hh-id">${esc(it.ref.split(' ')[0])}</span>
<span class="hh-k k-${it.group}">${icon(k.icon, { label: k.label })}</span>
<button class="hh-t" data-act="pick" data-id="${esc(it.id)}">${esc(sentenceOf(it))}</button>
<span class="hh-chips">${minutes(it.minutes)}${pr ? chip(`${icon('git-pull-request')}${pr}`) : ''}${it.verdict ? chip(`${icon('check')}${esc(it.verdict)}`, /^pass/.test(it.verdict) ? 'ok' : 'warn') : ''}${chip(esc(productOf(it)))}</span>
<span class="hh-un">${un ? `${icon('arrow-right')}<span>${esc(un)}</span>` : ''}</span>
<span class="hh-age${isOld(it.at, now) ? ' old' : ''}">${it.at ? span(now - it.at) : ''}</span>
</div>${rowState(it, m, ui)}`
}

function workingRow(a: AgentRow, m: Model, p: People, now: number): string {
  // A bar only where the agent said how far it is: no progress, no bar.
  const pct = typeof a.progress === 'number' ? `${Math.round(a.progress)}%` : ''
  return `<div class="hh-row agent${m.cur === a.id ? ' cur' : ''}" data-row="${esc(a.id)}">
${hand(a.hand, p, isFresh(a.hand.since, now))}
<span class="hh-id">${esc(a.ref.split(' ')[0])}</span>
<span class="hh-k k-work">${icon('loader-circle', { label: 'Working' })}</span>
<button class="hh-t" data-act="pick" data-id="${esc(a.id)}">${esc(a.line)}</button>
<span class="hh-chips">${a.model ? chip(esc(a.model)) : ''}${pct ? chip(`<span class="hh-bar"><span style="width: ${pct}"></span></span>${pct}`, 't keep') : ''}</span>
<span class="hh-un"><span>${esc(a.now)}</span></span>
<span class="hh-age">${a.since ? span(now - a.since) : ''}</span>
</div>`
}

function stuckRow(a: AgentRow, m: Model, p: People, now: number): string {
  const k = STUCK_ICON[a.why] ?? STUCK_ICON.error
  const plan = a.ceo
  const warn = plan?.late ? ' warn' : ''
  // The CEO's marker only where the line is the CEO's: a queued task follows the board's own rule.
  const mark = plan && plan.kind !== 'queued' ? avatar('ceo', p, 'xs') : ''
  return `<div class="hh-row agent${m.cur === a.id ? ' cur' : ''}" data-row="${esc(a.id)}">
${hand(a.hand, p, false)}
<span class="hh-id">${esc(a.ref.split(' ')[0])}</span>
<span class="hh-k ${k.cls}">${icon(k.icon, { label: k.label })}</span>
<button class="hh-t" data-act="pick" data-id="${esc(a.id)}">${esc(a.line)}</button>
<span class="hh-chips">${chip(esc(a.now))}${plan ? chip(`${mark}${esc(plan.short)}`, `nw keep${warn}`) : ''}</span>
<span class="hh-un${warn}">${plan ? `${mark}<span>${esc(plan.text)}</span>` : ''}</span>
<span class="hh-age${isOld(a.since, now) ? ' old' : ''}">${a.since ? span(now - a.since) : ''}</span>
</div>`
}

function handedRow(h: HandedRow, m: Model, p: People, looked: number): string {
  const k = HANDED[h.kind]
  const seen = h.at <= looked
  return `<div class="hh-row${seen ? ' seen' : ''}${m.cur === h.id ? ' cur' : ''}" data-row="${esc(h.id)}">
${hand({ holder: 'you', from: 'agent', since: h.at }, p, true)}
<span class="hh-id">${esc(h.ref)}</span>
<span class="hh-k k-${h.kind}">${icon(k.icon, { label: k.word })}</span>
<button class="hh-t" data-act="pick" data-id="${esc(h.id)}">${esc(h.line)}</button>
<span class="hh-chips">${chip(k.word)}${h.link ? link(h.link.url, h.link.label, 'hh-chip link keep') : ''}</span>
<span class="hh-age">${clock(h.at)}</span>
</div>`
}

const SECTION: Record<Section, { title: string; icon: IconName; label: string; empty: string }> = {
  yours: { title: 'Your turn', icon: 'user-round', label: 'Your turn', empty: '' },
  working: { title: 'Agents working', icon: 'bot', label: 'Agents working', empty: 'No agent is working.' },
  stuck: { title: 'Agents stuck', icon: 'triangle-alert', label: 'Agents stuck', empty: 'No agent is stuck.' },
  handed: { title: 'Handed back today', icon: 'inbox', label: 'Handed back to you today', empty: 'Nothing was handed back today.' },
}

function section(s: Section, n: number, body: string, m: Model, now: number, extra = ''): string {
  if (!m.shows[s]) return ''
  const d = SECTION[s]
  const long = digestOf(s, m, now, false)
  const short = digestOf(s, m, now, true)
  const shut = m.shut[s]
  return `<section class="hh-sec${s === 'yours' ? ' me' : ''}${shut ? ' shut' : ''}" aria-label="${d.label}">
<div class="hh-sec-h"><button class="hh-sec-b" data-act="fold" data-id="${s}" aria-expanded="${shut ? 'false' : 'true'}">${icon('chevron-down', { cls: 'hh-chev' })}${icon(d.icon)}<span class="hh-sec-t">${d.title}</span><span class="hh-n">${n}</span></button>${long ? `<span class="hh-sec-s long">${esc(long)}</span>` : ''}${short ? `<span class="hh-sec-s short">${esc(short)}</span>` : ''}${extra}</div>
${shut ? '' : body || `<p class="hh-empty">${d.empty}</p>`}
</section>`
}

function fmtWhen(e: Handoff): string {
  return `<span class="hh-ev-t">${dayTime(e.at)}</span>`
}

function history(events: Handoff[], last: { hand: Hand; text: string } | null, p: People, now: number): string {
  const who = (e: Handoff) => {
    const from = e.from === 'reviewer' ? 'Reviewer' : e.from === 'you' ? 'You' : e.from === 'ceo' ? 'CEO' : 'Agent'
    if (!e.to) return `${from}.`
    const to = e.to === 'you' ? 'you' : e.to === 'ceo' ? 'the CEO' : e.from === 'agent' ? 'an agent' : 'the agent'
    return `${from} to ${to}.`
  }
  const li = events.map((e) => {
    const mark = e.to
      ? `${avatar(e.from, p, 'from')}${icon('arrow-right', { cls: 'hh-arr' })}${avatar(e.to, p)}`
      : avatar(e.from, p)
    // Leaving his list is a fact about the list, not something he is known to have said.
    const lead = e.from === 'you' && !e.to ? '' : `<b>${who(e)}</b> `
    return `<li class="hh-ev"><span class="hh-hand" role="img" aria-label="${esc(who(e))}">${mark}</span><span class="hh-ev-x">${fmtWhen(e)}${lead}${esc(e.text)}</span></li>`
  })
  if (last)
    li.push(
      `<li class="hh-ev now"><span class="hh-hand" role="img" aria-label="Now">${avatar(last.hand.holder, p)}</span><span class="hh-ev-x"><span class="hh-ev-t">${dayTime(now)}</span>${esc(last.text)}</span></li>`,
    )
  if (!li.length) return ''
  return `<div><h3 class="hh-h4">Handoff history</h3><ol class="hh-hist">${li.join('')}</ol></div>`
}

function linkIcon(l: { url: string; label: string }): IconName {
  if (/\/pull\/\d+/.test(l.url)) return 'git-pull-request'
  if (/report|note|\.md($|[?#])/i.test(`${l.url} ${l.label}`)) return 'file-text'
  return 'globe'
}

function links(list: { url: string; label: string }[], note: (l: { url: string }) => string): string {
  if (!list.length) return ''
  return `<div><h3 class="hh-h4">Links</h3><div class="hh-links">${list
    .map((l) => {
      const n = note(l)
      return `<a class="hh-link" href="${esc(l.url)}" data-url="${esc(l.url)}">${icon(linkIcon(l))}<span class="hh-link-l">${esc(l.label)}</span>${n ? `<span class="hh-link-x">${esc(n)}</span>` : ''}</a>`
    })
    .join('')}</div></div>`
}

function detailTop(id: string, ref: string, product: string, handHtml: string, age: string, old: boolean): string {
  return `<div class="hh-d-top"><button class="hh-btn ghost sm" data-act="close" data-id="${esc(id)}" aria-label="Back to the list">${icon('arrow-left')}<span class="hh-back-l">Back</span></button>${handHtml}<span class="hh-id">${esc(ref)}</span>${product ? chip(esc(product)) : ''}<span class="hh-age${old ? ' old' : ''}">${esc(age)}</span></div>`
}

const holdFor = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000))
  if (m < 90) return `${m} ${m === 1 ? 'minute' : 'minutes'}`
  const h = Math.round(m / 60)
  if (h < 48) return `${h} hours`
  return `${Math.round(h / 24)} days`
}

function yoursDetail(it: Row, ui: Ui, p: People, now: number): string {
  const h = it.hand ?? { holder: 'you' as const, from: '' as const, since: it.at }
  const un = unblocksOf(it)
  const task = asksHim(it)
  const facts = [
    it.minutes ? `<span class="hh-fact">${icon('timer')}${it.minutes} min</span>` : '',
    it.verdict ? `<span class="hh-fact">${icon('check')}Review ${esc(it.verdict)}${it.ci ? `. CI ${esc(it.ci)}` : ''}</span>` : '',
    !it.verdict && it.ci ? `<span class="hh-fact">${icon('check')}CI ${esc(it.ci)}</span>` : '',
    un ? `<span class="hh-fact u">${icon('arrow-right')}Unblocks: ${esc(un)}</span>` : '',
    // How it was read, quietly: never the panel's warning (the review list cut its file list, for example).
    it.note ? `<span class="hh-fact quiet">${icon('file-text')}${esc(it.note[0].toUpperCase() + it.note.slice(1))}</span>` : '',
  ].join('')
  // The ask: his task's own Ask line, else why it waits for him. The title already says the action.
  const ask = it.ask && it.ask !== it.action ? it.ask : it.why
  const box = task || it.canApprove
  const label = task ? 'Answer or note' : 'Send back with'
  const hold = task
    ? it.kind === 'you'
      ? 'What you did, or your answer (optional for Done)'
      : 'What its agent should know or do'
    : 'What should change'
  const ci = (l: { url: string }) => (/\/pull\/\d+/.test(l.url) && it.ci ? `CI ${it.ci}` : '')
  return `<aside class="hh-detail" aria-label="${esc(it.ref)}">
${detailTop(it.id, it.ref, productOf(it), hand(h, p, Boolean(h.from)), it.at ? `waiting ${span(now - it.at)}` : '', isOld(it.at, now))}
<h2 class="hh-d-h">${esc(sentenceOf(it))}</h2>
${facts ? `<div class="hh-facts">${facts}</div>` : ''}
<div class="hh-d-cols">
<div class="hh-d-main">
${ask ? `<div><h3 class="hh-h4">The ask</h3><p class="hh-ask">${esc(ask)}</p></div>` : ''}
${it.summary ? `<div class="hh-memo"><h3 class="hh-h4">${it.kind === 'you' ? 'Your steps' : task ? 'The task' : 'The memo'}</h3>${md(it.summary)}</div>` : task || it.kind === 'pr' ? '' : '<p class="hh-hint">No memo: ask the CEO.</p>'}
<div class="hh-btns">${buttonsOf(it, ui, true).map((b) => button(b, it.id)).join('')}</div>
${outcome(ui, it.id)}
${box ? `<div><label class="hh-lbl" for="hh-box">${label}</label><textarea class="hh-note" id="hh-box" data-box="${esc(it.id)}" placeholder="${hold}">${esc(ui.drafts[it.id] ?? '')}</textarea><p class="hh-hint">${esc(hintOf(it))}</p></div>` : `<p class="hh-hint">${esc(hintOf(it))}</p>`}
</div>
<div class="hh-d-rail">
${history(it.history ?? [], it.at ? { hand: h, text: `Yours for ${holdFor(now - it.at)}.` } : null, p, now)}
${links(it.links, ci)}
</div>
</div>
</aside>`
}

function agentDetail(a: AgentRow, p: People, now: number): string {
  const stuck = a.state === 'stuck'
  const k = stuck ? (STUCK_ICON[a.why] ?? STUCK_ICON.error) : null
  const pct = typeof a.progress === 'number' ? `${Math.round(a.progress)}%` : ''
  const facts = [
    stuck && k ? `<span class="hh-fact${a.why === 'error' ? ' bad' : ''}">${icon(k.icon)}${esc(a.now)}</span>` : '',
    !stuck && a.now ? `<span class="hh-fact">${icon('loader-circle')}${esc(a.now)}</span>` : '',
    pct ? `<span class="hh-fact"><span class="hh-bar"><span style="width: ${pct}"></span></span>${pct}${a.eta ? `, about ${a.eta} min left` : ''}</span>` : '',
    a.model ? `<span class="hh-fact">${icon('bot')}${esc(a.model)}</span>` : '',
  ].join('')
  const plan = a.ceo
  const last = a.since
    ? { hand: a.hand, text: stuck ? `Stuck for ${holdFor(now - a.since)}.` : `With its agent for ${holdFor(now - a.since)}.` }
    : null
  const open = a.links[0]
  return `<aside class="hh-detail" aria-label="${esc(a.ref)}">
${detailTop(a.id, a.ref, a.product, hand(a.hand, p, isFresh(a.hand.since, now)), a.since ? `${stuck ? 'stuck' : 'working'} ${span(now - a.since)}` : '', stuck && isOld(a.since, now))}
<h2 class="hh-d-h">${esc(a.line)}</h2>
${facts ? `<div class="hh-facts">${facts}</div>` : ''}
<div class="hh-d-cols">
<div class="hh-d-main">
${plan ? `<div><h3 class="hh-h4">What the CEO does</h3><p class="hh-ask hh-plan${plan.late ? ' warn' : ''}">${plan.kind === 'queued' ? '' : avatar('ceo', p, 'xs')}<span>${esc(plan.text)}${plan.kind === 'told' && plan.at ? ` <span class="hh-when">${dayTime(plan.at)}</span>` : ''}</span></p></div>` : ''}
${open ? `<div class="hh-btns"><button class="hh-btn" data-act="open" data-id="${esc(a.id)}" data-url="${esc(open.url)}">${icon('external-link')}${/pull request/i.test(open.label) ? 'Open PR' : `Open the ${esc(open.label.toLowerCase())}`}${kbd('O')}</button></div>` : ''}
<p class="hh-hint">${stuck ? 'Not your turn: an agent holds this and the CEO handles what stops it. It comes to you when it needs you.' : 'Not your turn: its agent is working. It comes to you when it needs you or when it is done.'}</p>
</div>
<div class="hh-d-rail">
${history(a.history, last, p, now)}
${links(a.links, () => '')}
</div>
</div>
</aside>`
}

function handedDetail(h: HandedRow, p: People, now: number): string {
  const k = HANDED[h.kind]
  return `<aside class="hh-detail" aria-label="${esc(h.ref)}">
${detailTop(h.id, h.ref, h.product, hand({ holder: 'you', from: 'agent', since: h.at }, p, true), `handed back ${clock(h.at)}`, false)}
<h2 class="hh-d-h">${esc(h.line)}</h2>
<div class="hh-facts"><span class="hh-fact${h.kind === 'none' ? '' : ' u'}">${icon(k.icon)}${k.word}${h.note ? `: ${esc(h.note)}` : ''}</span></div>
<div class="hh-d-cols">
<div class="hh-d-main">
${h.link ? `<div class="hh-btns"><button class="hh-btn" data-act="open" data-id="${esc(h.id)}" data-url="${esc(h.link.url)}">${icon('external-link')}Open ${esc(h.link.label)}${kbd('O')}</button></div>` : ''}
<p class="hh-hint">A result an agent handed back today. Nothing to do: Mark seen clears the count.</p>
</div>
<div class="hh-d-rail">
${history(h.history, { hand: { holder: 'you', from: 'agent', since: h.at }, text: `Handed back ${holdFor(now - h.at)} ago.` }, p, now)}
${links(h.link ? [h.link] : [], () => '')}
</div>
</div>
</aside>`
}

function detail(item: Item, ui: Ui, p: People, now: number): string {
  if (item.type === 'yours') return yoursDetail(item.row, ui, p, now)
  if (item.type === 'agent') return agentDetail(item.row, p, now)
  return handedDetail(item.row, p, now)
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'yours', label: 'Your turn' },
  { id: 'agents', label: 'Agents' },
  { id: 'results', label: 'Results' },
  { id: 'all', label: 'All' },
]

/** The switcher: one company at a time, never mixed rows. Only with two companies or more. */
function companies(snap: Snapshot | null): string {
  const list = snap?.companies ?? []
  if (list.length < 2) return ''
  const sel = snap?.company || list[0].key
  return `<nav class="hh-cos" aria-label="Company">${list
    .map((c) => `<button class="hh-co${c.key === sel ? ' sel' : ''}" data-act="company" data-id="${esc(c.key)}"${c.key === sel ? ' aria-pressed="true"' : ' aria-pressed="false"'}>${esc(c.name)}</button>`)
    .join('')}</nav>`
}

/** The whole panel. */
export function renderApp(snap: Snapshot | null, ui: Ui, now: number): string {
  const m = modelOf(snap, ui)
  const p: People = { owner: snap?.people?.owner ?? '', ceo: snap?.people?.ceo ?? 'CEO' }
  const counts: Record<Tab, string> = {
    yours: `<span class="hh-n${m.yours.length ? ' me' : ''}">${m.yours.length}</span>`,
    agents: `<span class="hh-n">${m.working.length + m.stuck.length}</span>`,
    results: `<span class="hh-n">${m.unseen}</span>`,
    all: '',
  }
  const read = snap?.at ? `Read ${clock(snap.at)} from the work board and GitHub` : ui.busy ? 'Reading the work board and GitHub' : ''
  const first = !snap || (!snap.at && !snap.rows.length && !snap.error)
  const idle = snap?.idle
  const fold =
    idle && (idle.todo || idle.stopped) && m.tab === 'all'
      ? `<p class="hh-fold">On nobody's desk: ${[idle.todo ? `${idle.todo} ${idle.todo === 1 ? 'task' : 'tasks'} not started` : '', idle.stopped ? `${idle.stopped} stopped` : ''].filter(Boolean).join(', ')}.</p>`
      : ''
  const yoursBody = m.next
    ? `${nextBlock(m.next, m, ui, p, now)}<div class="hh-rows">${m.queue.map((r) => yoursRow(r, m, ui, p, now)).join('')}</div>`
    : `<div class="hh-next none">${icon('check')}<div><p class="hh-next-t">Nothing waits for you.</p><p class="hh-next-u quiet"><span>New asks, results to approve and steps only you can take show up here.</span></p></div></div>`
  const rows = (list: string[]) => (list.length ? `<div class="hh-rows">${list.join('')}</div>` : '')
  const seen = m.unseen ? `<button class="hh-btn ghost" data-act="seen">Mark seen</button>` : ''
  // The agents' column exists only where there is something to put in it.
  const right = [
    section('working', m.working.length, rows(m.working.map((a) => workingRow(a, m, p, now))), m, now),
    section('stuck', m.stuck.length, rows(m.stuck.map((a) => stuckRow(a, m, p, now))), m, now),
    section('handed', m.handed.length, rows(m.handed.map((h) => handedRow(h, m, p, snap?.looked ?? 0))), m, now, seen),
    fold,
  ].join('')
  const left = section('yours', m.yours.length, yoursBody, m, now)
  // One id column for every row: as wide as the longest id on screen, between "MB-587" and 14 characters.
  const idw = Math.min(
    14,
    Math.max(7, ...[...m.queue, ...m.working, ...m.stuck].map((r) => r.ref.split(' ')[0].length), ...m.handed.map((h) => h.ref.length)),
  )
  return `<div class="hh v-c${m.open ? ' open' : ''}">
<div class="hh-in">
<header class="hh-top">
<h1 class="hh-top-t">Human in the loop</h1>
<span class="hh-top-s">${esc(read)}</span>
<button class="hh-btn ghost icon${ui.busy ? ' busy' : ''}" data-act="refresh" aria-label="Refresh">${icon('refresh-cw')}</button>
</header>
${companies(snap)}
${snap?.error ? `<p class="hh-alert bad" role="alert">${icon('triangle-alert')}<span><b>Could not read the list.</b> ${esc(snap.error)}</span></p>` : ''}
${snap?.partial?.length ? `<p class="hh-alert" role="status">${icon('triangle-alert')}<span><b>Some sources were not read.</b> ${esc(snap.partial.join('; '))}</span></p>` : ''}
<nav class="hh-tabs" aria-label="Views">
${TABS.map((t) => `<button class="hh-tab${m.tab === t.id ? ' sel' : ''}" data-act="tab" data-id="${t.id}"${m.tab === t.id ? ' aria-current="true"' : ''}>${t.label}${counts[t.id]}</button>`).join('')}
</nav>
<div class="hh-body">
<div class="hh-list">
<div class="hh-list-in">
${first ? `<p class="hh-empty">${icon('loader-circle', { cls: 'spin' })} Reading the list</p>` : `<div class="hh-cols${m.tab === 'all' ? ' split' : ''}" style="--hh-idw: ${idw}ch"><div class="hh-col">${left}</div><div class="hh-col">${right}</div></div>`}
</div>
</div>
${m.open ? detail(m.open, ui, p, now) : ''}
</div>
<footer class="hh-keys" aria-label="Keyboard">
<span class="hh-key">${kbd('J')}${kbd('K')}move</span>
<span class="hh-key"><kbd class="hh-kbd">${icon('corner-down-left', { label: 'Enter', size: 10 })}</kbd>detail</span>
<span class="hh-key">${kbd('D')}done</span>
<span class="hh-key">${kbd('A')}answer</span>
<span class="hh-key">${kbd('O')}open</span>
<span class="hh-key wide">Approve has no single key: it asks once more</span>
</footer>
</div>
</div>`
}
