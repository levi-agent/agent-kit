/**
 * The work board's colours, worked out as the board works them out (herdr-projects crates/flow/src/board/theme:
 * mod.rs resolve, greys.rs, picks.rs review_blue; the terminal's answers as answers.rs reads them), so a mark in the
 * review pane is the colour of the same mark on the board:
 *
 * - herdr's `[theme]` from its config.toml: `name` (herdr's default Catppuccin), with `auto_switch` the terminal's
 *   appearance picks `light_name`/`dark_name` (else the theme's light or dark sibling), and dark where the terminal
 *   did not say; `[theme.custom]` over it, then `[theme.custom.light]` or `[theme.custom.dark]` with auto_switch.
 * - the greys made readable on the ground (the terminal's own background where it told it, else the theme's):
 *   subtext0 is the board's "check" grey, and "todo" its dim grey, told apart from green and the review blue.
 *
 * Colours are strings: '#rrggbb', 'ansiN' (one of the terminal's sixteen), 'own' (the terminal's own, unpainted).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const KEYS = ['panel_bg', 'selection_bg', 'active_row_bg', 'overlay0', 'overlay1', 'subtext0', 'text', 'green', 'red', 'yellow', 'blue', 'teal']
/** herdr's themes (its palette.rs), the tokens the board's marks and greys need, in KEYS order. */
const RAW = {
  'catppuccin': ['#181825', '#313244', '#1e1e2e', '#6c7086', '#7f849c', '#a6adc8', '#cdd6f4', '#a6e3a1', '#f38ba8', '#f9e2af', '#89b4fa', '#94e2d5'],
  'catppuccin-latte': ['#eff1f5', '#bdd0f5', '#e6e9ef', '#9ca0b0', '#8c8fa1', '#6c6f85', '#4c4f69', '#40a02b', '#d20f39', '#df8e1d', '#1e66f5', '#179299'],
  'terminal': ['own', 'own', 'ansi8', 'ansi7', 'ansi15', 'ansi7', 'own', 'ansi2', 'ansi9', 'ansi3', 'ansi4', 'ansi6'],
  'tokyo-night': ['#1a1b26', '#2d3650', '#232636', '#565f89', '#697196', '#a9b1d6', '#c0caf5', '#9ece6a', '#f7768e', '#e0af68', '#7aa2f7', '#7dcfff'],
  'tokyo-night-day': ['#e1e2e7', '#b6cae7', '#d2d3da', '#8990b3', '#68709a', '#6172b0', '#3760bf', '#587539', '#f52a65', '#8c6c3e', '#2e7de9', '#118c74'],
  'dracula': ['#282a36', '#463f5d', '#373c52', '#6272a4', '#828cb4', '#d2d2dc', '#f8f8f2', '#50fa7b', '#ff5555', '#f1fa8c', '#8be9fd', '#8be9fd'],
  'nord': ['#2e3440', '#40505d', '#434c5e', '#4c566a', '#646e82', '#d8dee9', '#eceff4', '#a3be8c', '#bf616a', '#ebcb8b', '#81a1c1', '#8fbcbb'],
  'gruvbox': ['#282828', '#4b3f27', '#323130', '#928374', '#a89984', '#d5c4a1', '#ebdbb2', '#b8bb26', '#fb4934', '#fabd2f', '#83a598', '#8ec07c'],
  'gruvbox-light': ['#fbf1c7', '#ebdbb2', '#f2e5bc', '#928374', '#7c6f64', '#504945', '#3c3836', '#79740e', '#9d0006', '#b57614', '#076678', '#427b58'],
  'one-dark': ['#282c34', '#334659', '#313640', '#5c6370', '#737a87', '#969ca8', '#abb2bf', '#98c379', '#e06c75', '#e5c07b', '#61afef', '#56b6c2'],
  'one-light': ['#fafafa', '#cddbf8', '#d8dbe2', '#a0a1a7', '#686b77', '#686b77', '#383a42', '#50a14f', '#e45649', '#c18401', '#4078f2', '#0184bc'],
  'solarized': ['#002b36', '#083e55', '#164b57', '#586e75', '#657b83', '#839496', '#93a1a1', '#859900', '#dc322f', '#b58900', '#268bd2', '#2aa198'],
  'solarized-light': ['#fdf6e3', '#c9dcdf', '#eee8d5', '#93a1a1', '#586e75', '#839496', '#657b83', '#859900', '#dc322f', '#b58900', '#268bd2', '#2aa198'],
  'kanagawa': ['#1f1f28', '#32384b', '#363646', '#727169', '#87867d', '#c8c3aa', '#dcd7ba', '#76946a', '#c34043', '#c0a36e', '#7e9cd8', '#7fb4ca'],
  'kanagawa-lotus': ['#f2ecbc', '#dcd5ac', '#d5cea3', '#a09cac', '#8a8980', '#43436c', '#545464', '#6f894e', '#c84053', '#77713f', '#4d699b', '#4e8ca2'],
  'rose-pine': ['#191724', '#3b344b', '#26233a', '#6e6a86', '#908caa', '#c8c5dc', '#e0def4', '#31748f', '#eb6f92', '#f6c177', '#31748f', '#9ccfd8'],
  'rose-pine-dawn': ['#faf4ed', '#f2e9e1', '#e3d9cf', '#9893a5', '#797593', '#797593', '#464261', '#286983', '#b4637a', '#ea9d34', '#286983', '#56949f'],
  'vesper': ['#1a1a1a', '#232323', '#101010', '#5c5c5c', '#7e7e7e', '#a0a0a0', '#ffffff', '#99ffe4', '#ff8080', '#ffc799', '#b0b0b0', '#66ddcc'],
}
export const THEMES = Object.fromEntries(Object.entries(RAW).map(([n, v]) => [n, Object.fromEntries(KEYS.map((k, i) => [k, v[i]]))]))

/** herdr's names for its themes (palette.rs canonical_theme_name). */
const ALIASES = { 'catppuccin-mocha': 'catppuccin', latte: 'catppuccin-latte', light: 'catppuccin-latte', tokyonight: 'tokyo-night', 'tokyo-day': 'tokyo-night-day', 'tokyonight-day': 'tokyo-night-day', 'gruvbox-dark': 'gruvbox', onedark: 'one-dark', onelight: 'one-light', 'solarized-dark': 'solarized', lotus: 'kanagawa-lotus', rosepine: 'rose-pine', 'rosepine-dawn': 'rose-pine-dawn', dawn: 'rose-pine-dawn' }
export function themeName(name = '') {
  const n = String(name).toLowerCase().replace(/[ _]/g, '-')
  return THEMES[n] ? n : ALIASES[n] ?? null
}
/** The dark and light pair a theme belongs to (mod.rs siblings). */
const PAIRS = [['catppuccin', 'catppuccin-latte'], ['tokyo-night', 'tokyo-night-day'], ['gruvbox', 'gruvbox-light'], ['one-dark', 'one-light'], ['solarized', 'solarized-light'], ['kanagawa', 'kanagawa-lotus'], ['rose-pine', 'rose-pine-dawn']]
export function siblings(name) {
  const c = themeName(name)
  return PAIRS.find(([d, l]) => d === c || l === c) ?? [name, name]
}

// ---------- herdr's config ----------

/** One line without its comment, quotes respected; and how far it opens or closes brackets. */
function scan(line) {
  let q = ''
  let depth = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (q) {
      if (ch === '\\' && q === '"') i++
      else if (ch === q) q = ''
    } else if (ch === '"' || ch === "'") q = ch
    else if (ch === '#') return { text: line.slice(0, i).trim(), depth }
    else if (ch === '[' || ch === '{') depth++
    else if (ch === ']' || ch === '}') depth--
  }
  return { text: line.trim(), depth }
}

/**
 * What the board reads of herdr's config.toml: `[theme]` (name, light_name, dark_name, auto_switch) and its
 * `[theme.custom]`, `[theme.custom.light]`, `[theme.custom.dark]` tokens. Arrays of tables (`[[…]]`), arrays and
 * inline tables over several lines and comments are passed over, never taken for one of these.
 */
export function readConfig(toml = '') {
  const out = { theme: {}, custom: {}, light: {}, dark: {} }
  const into = { theme: out.theme, 'theme.custom': out.custom, 'theme.custom.light': out.light, 'theme.custom.dark': out.dark }
  let table = ''
  let open = 0
  for (const raw of String(toml).split('\n')) {
    const { text, depth } = scan(raw)
    if (open > 0) {
      open += depth
      continue
    }
    if (!text) continue
    const arr = text.match(/^\[\[\s*([^\]]+?)\s*\]\]$/)
    if (arr) {
      table = `[[${arr[1]}]]`
      continue
    }
    const head = text.match(/^\[\s*([^\]]+?)\s*\]$/)
    if (head) {
      table = head[1].replace(/\s*\.\s*/g, '.').replace(/"/g, '')
      continue
    }
    const kv = text.match(/^("?)([A-Za-z0-9_-]+)\1\s*=\s*(.*)$/)
    if (!kv) continue
    // A value that opens more than it closes goes on over the next lines.
    if (depth > 0) {
      open = depth
      continue
    }
    const v = kv[3].match(/^(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(true|false))$/)
    if (!v || !into[table]) continue
    into[table][kv[2]] = v[3] ? v[3] === 'true' : v[1] ?? v[2]
  }
  return out
}

const NAMED = { black: 0, red: 1, green: 2, yellow: 3, blue: 4, magenta: 5, purple: 5, cyan: 6, white: 15, gray: 7, grey: 7, darkgray: 8, darkgrey: 8, lightred: 9, lightgreen: 10, lightyellow: 11, lightblue: 12, lightmagenta: 13, lightcyan: 14 }
/** A colour as herdr parses one (palette.rs parse_color): '#rgb', '#rrggbb', 'rgb(r, g, b)', a name; else the terminal's own. */
export function parseColor(s = '') {
  const v = String(s).trim().toLowerCase()
  const hex = v.match(/^#([0-9a-f]{6}|[0-9a-f]{3})$/)
  if (hex) return `#${hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1]}`
  const rgbm = v.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/)
  if (rgbm && rgbm.slice(1).every((n) => Number(n) <= 255)) return `#${rgbm.slice(1).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`
  return v in NAMED ? `ansi${NAMED[v]}` : 'own'
}

// ---------- measuring (greys.rs) ----------

const XTERM = [0x000000, 0xcd0000, 0x00cd00, 0xcdcd00, 0x0000ee, 0xcd00cd, 0x00cdcd, 0xe5e5e5, 0x7f7f7f, 0xff0000, 0x00ff00, 0xffff00, 0x5c5cff, 0xff00ff, 0x00ffff, 0xffffff]
const real = (c) => (typeof c === 'string' && c[0] === '#' ? parseInt(c.slice(1), 16) : null)
const drawn = (c) => real(c) ?? (String(c).startsWith('ansi') ? XTERM[Number(c.slice(4)) & 15] : null)
const hexOf = (x) => `#${x.toString(16).padStart(6, '0')}`
const rgb = (x) => [x >> 16, (x >> 8) & 255, x & 255]
function apart(a, b) {
  if (a === b) return 0
  const [x, y] = [drawn(a), drawn(b)]
  if (x == null || y == null) return Infinity
  const [p, q] = [rgb(x), rgb(y)]
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}
const linear = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const lum = (x) => {
  const [r, g, b] = rgb(x)
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}
export function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
const mix = (a, b, part) => {
  const [x, y] = [rgb(a), rgb(b)]
  return [0, 1, 2].reduce((all, i) => all * 256 + Math.round(x[i] + (y[i] - x[i]) * part), 0)
}
const FLOOR = 4.5
const LEAST = 3
const DIMMER = 1.5
const TODO_DIMMER = 1.3
const pole = (bg) => (lum(bg) < 0.18 ? 0xffffff : 0x000000)
const floorOn = (bg, text) => (text == null ? FLOOR : Math.min(FLOOR, Math.max(LEAST, contrast(text, bg) / DIMMER)))
/** The colour, or the nearest to it that meets the floor on the ground (greys.rs readable). */
function readable(c, bg, text, row) {
  const [x, b] = [real(c), real(bg)]
  if (x == null || b == null) return c
  const t = real(text)
  const r = real(row)
  const floor = floorOn(b, t)
  const ok = (v) => contrast(v, b) >= floor
  const onRow = r != null ? (t != null ? Math.min(contrast(t, r) / TODO_DIMMER, LEAST) : LEAST) : 0
  const both = (v) => ok(v) && (onRow === 0 || (contrast(v, r) >= onRow && (t == null || contrast(t, b) / contrast(v, b) >= TODO_DIMMER)))
  const to = t != null && ok(t) ? t : pole(b)
  for (const fits of [both, ok]) for (let i = 0; i <= 32; i++) if (fits(mix(x, to, i / 32))) return hexOf(mix(x, to, i / 32))
  return hexOf(to)
}
const least = (c, beside) => Math.min(Infinity, ...beside.map((k) => apart(c, k)))
const firstMax = (all, score) => all.reduce((best, c) => (best != null && score(best) >= score(c) ? best : c), null)

// ---------- the board's picks ----------

const REVIEW_BLUES = ['#3b82f6', '#1d4ed8', '#93c5fd', '#0000ff', '#6366f1', '#0ea5e9']
function isBlue(c) {
  const x = drawn(c)
  if (x == null) return false
  const [r, g, b] = rgb(x)
  const spread = b - Math.min(r, g)
  const hue = 60 * (4 + (r - g) / (spread === 0 ? 1 : spread))
  return b > r && b > g && spread >= 40 && hue >= 185 && hue <= 255
}
/** "review": the theme's blue where it is one told apart from all beside it, else one of the board's (picks.rs). */
function reviewBlue(p) {
  const beside = ['green', 'red', 'yellow', 'teal', 'subtext0', 'overlay0', 'text', 'panel_bg'].map((k) => p[k])
  const fits = (c) => isBlue(c) && least(c, beside) >= 60
  const found = [p.blue, ...REVIEW_BLUES].find(fits)
  if (found) return found
  const any = []
  for (const r of [0, 64, 128, 192]) for (const g of [0, 64, 128, 192]) for (const b of [160, 208, 255]) if (isBlue(hexOf((r << 16) | (g << 8) | b))) any.push(hexOf((r << 16) | (g << 8) | b))
  return firstMax(any, (c) => least(c, beside)) ?? 'own'
}
const GREYS = ['#808080', '#6b7280', '#555555', '#9ca3af', '#aaaaaa']
/** "todo": the dim grey, readable, dimmer than text, told apart from green and the review blue (greys.rs todo_grey). */
function todoGrey(p, ground, text) {
  const [t, bg] = [real(text), real(ground)]
  if (t == null || bg == null) return 'own'
  const score = (c) => least(c, [p.green, p.review])
  const reads = (c) => real(c) != null && contrast(real(c), bg) >= floorOn(bg, t) && contrast(t, bg) / contrast(real(c), bg) >= TODO_DIMMER
  const all = [p.overlay0, p.overlay1, ...GREYS].filter((c) => real(c) != null).map((c) => readable(c, ground, text, p.row))
  const hit = all.find((c) => reads(c) && score(c) >= 60)
  if (hit) return hit
  const pool = all.some(reads) ? all.filter(reads) : all
  return firstMax(pool, score) ?? 'own'
}

/**
 * The board's palette for this config and terminal (mod.rs resolve, with board.theme "herdr").
 * seen: what the terminal told of itself: { light: bool|undefined, fg: '#rrggbb'|undefined, bg: '#rrggbb'|undefined }.
 */
export function resolve(cfg = readConfig(''), seen = {}) {
  const th = cfg.theme ?? {}
  const manual = th.name ?? 'catppuccin'
  const [dark0, light0] = siblings(manual)
  const auto = th.auto_switch === true
  // With auto_switch the terminal's appearance picks, and dark where it said nothing.
  const mode = auto ? (seen.light === true ? 'light' : 'dark') : ''
  const name = mode === 'light' ? th.light_name ?? light0 : mode === 'dark' ? th.dark_name ?? dark0 : manual
  const canon = themeName(name)
  const p = { ...(THEMES[canon] ?? THEMES[mode === 'light' ? 'catppuccin-latte' : 'catppuccin']) }
  const over = (t = {}) => {
    for (const k of KEYS) if (typeof t[k] === 'string') p[k] = parseColor(t[k])
  }
  over(cfg.custom)
  if (mode) over(cfg[mode])
  p.row = p.selection_bg === 'own' ? p.active_row_bg : p.selection_bg
  const ground = seen.bg ?? p.panel_bg
  const text = p.text !== 'own' ? p.text : seen.fg ?? 'own'
  // The greys made readable (greys.rs readable_greys); the terminal theme's own greys mixed from what it told.
  const known = Boolean(seen.bg) && real(text) != null
  for (const [k, part] of [['overlay0', 0.5], ['overlay1', 0.4], ['subtext0', 0.25]]) {
    const own = canon === 'terminal' && p[k] === THEMES.terminal[k]
    p[k] = own ? (known ? readable(hexOf(mix(real(text), real(ground), part)), ground, text, 'own') : 'own') : readable(p[k], ground, text, p.row)
  }
  p.review = reviewBlue(p)
  p.check = p.subtext0
  p.todo = todoGrey(p, ground, text)
  return { name: canon ?? name, mode, ground, pal: p }
}

/** The escape that paints in a colour ('#rrggbb', 'ansiN'), '' for the terminal's own. */
export function sgr(c = '') {
  const x = real(c)
  if (x != null) return `\x1b[38;2;${x >> 16};${(x >> 8) & 255};${x & 255}m`
  const n = String(c).startsWith('ansi') ? Number(String(c).slice(4)) : NaN
  return n >= 0 && n < 16 ? `\x1b[${n < 8 ? 30 + n : 82 + n}m` : ''
}

/** The question for the terminal's text colour, its background and (last, every terminal answers it) its kind. */
export const ASK_COLOURS = '\x1b]10;?\x1b\\\x1b]11;?\x1b\\\x1b[c'
/** What the terminal answered (answers.rs): { fg, bg, light } of what it said; light by its background. */
export function readAnswers(buf = '') {
  const said = (n) => {
    const m = String(buf).match(new RegExp(`\\]${n};rgb:([0-9a-fA-F]+)/([0-9a-fA-F]+)/([0-9a-fA-F]+)`))
    if (!m) return undefined
    const byte = (x) => parseInt(x.length === 1 ? x + x : x.slice(0, 2), 16)
    return hexOf((byte(m[1]) << 16) | (byte(m[2]) << 8) | byte(m[3]))
  }
  const out = {}
  const fg = said(10)
  const bg = said(11)
  if (fg) out.fg = fg
  if (bg) {
    out.bg = bg
    const [r, g, b] = rgb(real(bg))
    out.light = 0.2126 * r + 0.7152 * g + 0.0722 * b > 140
  }
  return out
}
/** COLORFGBG's word on the appearance (the board's fallback where the terminal said nothing). */
export function fgbgLight(env = {}) {
  const n = Number(String(env.COLORFGBG ?? '').split(';').pop())
  return String(env.COLORFGBG ?? '').trim() && Number.isInteger(n) ? n === 7 || n === 15 : undefined
}

/** herdr's config.toml on this machine, or '' (HERDR_CONFIG, else $XDG_CONFIG_HOME or ~/.config). */
export function herdrConfig({ env = process.env, home = env.HOME ?? '', read = (p) => readFileSync(p, 'utf8') } = {}) {
  try {
    return read(env.HERDR_CONFIG || join(env.XDG_CONFIG_HOME || join(home, '.config'), 'herdr', 'config.toml'))
  } catch {
    return ''
  }
}
