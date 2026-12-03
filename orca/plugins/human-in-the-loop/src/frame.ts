// The panel's page: Orca loads this module into the frame (panel/index.html). It puts app.ts on the page,
// passes clicks and keys to it, and keeps the answer box, the focus and the scroll where they were when
// the HTML is drawn again. Everything it knows about the list comes from the plugin's own worker.
import { type App, createApp, type Effect } from './app'
import { COMPANY } from './config'

const REFRESH_MS = 60_000

const root = document.getElementById('root') as HTMLElement
const css = (s: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'))

let app: App
let queued = false

/** Draws the panel again, at most once a frame, and puts back what a redraw would lose. */
function paint(): void {
  if (queued) return
  queued = true
  requestAnimationFrame(() => {
    queued = false
    draw()
  })
}

function draw(): void {
  const active = document.activeElement as HTMLElement | null
  const box = root.querySelector<HTMLTextAreaElement>('textarea[data-box]')
  const held = active?.dataset?.act
    ? `[data-act="${active.dataset.act}"]${active.dataset.id ? `[data-id="${css(active.dataset.id)}"]` : ''}`
    : ''
  const typing = box && active === box ? { id: box.dataset.box, start: box.selectionStart, end: box.selectionEnd } : null
  const scroll = ['.hh-list-in', '.hh-detail'].map((sel) => root.querySelector(sel)?.scrollTop ?? 0)
  const openBefore = root.querySelector('.hh-detail')?.getAttribute('aria-label') ?? ''

  root.innerHTML = app.html()

  const tones = app.snap?.tones
  if (tones) {
    const style = document.documentElement.style
    style.setProperty('--hh-warn-d', tones.dark.warn)
    style.setProperty('--hh-blue-d', tones.dark.blue)
    style.setProperty('--hh-warn-l', tones.light.warn)
    style.setProperty('--hh-blue-l', tones.light.blue)
  }
  const list = root.querySelector('.hh-list-in')
  if (list) list.scrollTop = scroll[0]
  const detail = root.querySelector('.hh-detail')
  // The same row keeps its place; another row starts at its top.
  if (detail && detail.getAttribute('aria-label') === openBefore) detail.scrollTop = scroll[1]
  const next = root.querySelector<HTMLTextAreaElement>('textarea[data-box]')
  if (typing && next && next.dataset.box === typing.id) {
    next.focus({ preventScroll: true })
    next.setSelectionRange(typing.start, typing.end)
  } else if (held) root.querySelector<HTMLElement>(held)?.focus({ preventScroll: true })
}

function after(effect: Effect | false): void {
  if (!effect) return
  // The HTML is drawn on the next frame: act on it after that.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (effect.focusBox) root.querySelector<HTMLTextAreaElement>('textarea[data-box]')?.focus()
      else if (effect.reveal) root.querySelector('.hh-row.cur, .hh-next.cur')?.scrollIntoView({ block: 'nearest' })
    }),
  )
}

app = createApp(
  {
    request: (name, input, options) => orca.plugin.request(name as never, input as never, options as never) as Promise<unknown>,
    open: orca.shell ? (url) => orca.shell!.openExternal(url) : null,
    now: () => Date.now(),
  },
  paint,
)

root.addEventListener('click', (e) => {
  const target = e.target as HTMLElement
  const a = target.closest<HTMLElement>('a[data-url]')
  if (a) {
    // The frame cannot navigate to a web page: Orca opens it outside.
    e.preventDefault()
    void app.press('link', a.closest<HTMLElement>('[data-row]')?.dataset.row ?? '', a.dataset.url)
    return
  }
  const b = target.closest<HTMLElement>('[data-act]')
  if (b) {
    if ((b as HTMLButtonElement).disabled) return
    void app.press(b.dataset.act ?? '', b.dataset.id, b.dataset.url).then(after)
    return
  }
  // Anywhere else on a row opens it, as its title does.
  const row = target.closest<HTMLElement>('[data-row]')
  if (row?.dataset.row && !window.getSelection()?.toString()) void app.press('pick', row.dataset.row).then(after)
})

root.addEventListener('input', (e) => {
  const box = e.target as HTMLTextAreaElement
  // No redraw while he types: the draft is kept and the box stays as it is.
  if (box.dataset?.box) app.draft(box.dataset.box, box.value)
})

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing) return
  const el = e.target instanceof HTMLElement ? e.target : document.body
  const inBox = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable
  if (inBox) {
    const box = el as HTMLTextAreaElement
    if (e.key === 'Escape') box.blur()
    // Cmd or Ctrl with Enter sends what the box holds.
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && box.dataset.box) {
      e.preventDefault()
      void app.press('send', box.dataset.box)
    }
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return
  // Enter and Space on a button are the button's own.
  if ((e.key === 'Enter' || e.key === ' ') && el.closest('button, a')) return
  const key = e.key
  if (!/^(j|k|d|a|o|J|K|D|A|O|Enter|Escape|ArrowDown|ArrowUp)$/.test(key)) return
  e.preventDefault()
  void app.key(key).then(after)
})

new ResizeObserver(() => app.resize(root.clientWidth, COMPANY.wide)).observe(root)
app.resize(root.clientWidth, COMPANY.wide)

orca.plugin.on('review.changed', () => void app.load(false))
orca.plugin.on('review.done', (d) => app.ended(d.id, d))
orca.on('theme', () => paint())

// The cached list shows at once; the worker reads again behind it and says when it has.
draw()
void app.load(false)
setInterval(() => {
  if (document.visibilityState === 'visible') void app.load(true)
}, REFRESH_MS)
// Ages and "Read 14:02" move on without a read.
setInterval(() => {
  const el = document.activeElement
  if (document.visibilityState === 'visible' && el?.tagName !== 'TEXTAREA') paint()
}, 30_000)
