/**
 * The Orca theme plugin of a company, built from the brand tokens in its agent-kit.config.json
 * ("orca.theme"). The kit holds the structure (which Orca token takes which colour, the syntax rules,
 * the terminal palette, the contrast floors); the company holds only colours. Pure: `buildTheme`
 * returns the JSON files and the contrast pairs; `writeTheme` (src/orca.mjs) writes the plugin folder.
 *
 *   "orca": { "theme": { "name": "Acme",
 *       "dark":  { "accent": "#ff7a45", "ground": "#101010" },     // any key of DEFAULT_PALETTES.dark
 *       "light": { "accent": "#c2410c" },
 *       "terminal": { "dark": { "foreground": "#eeeeee" } } } }    // optional per-key terminal overrides
 *
 * Keys not given fall back to the kit's neutral palettes; the terminal palette is derived from the
 * app palette unless given. Every text pair must hold WCAG 4.5:1 (3:1 for comments and dim text).
 */

/** Neutral defaults: a slate ground with a blue accent. A company overrides what makes it itself. */
export const DEFAULT_PALETTES = {
  dark: {
    ground: '#0f1115', raised: '#151821', panel: '#1a1e29', hover: '#222737',
    line: '#2b3142', lineStrong: '#3a4157', ink: '#f1f3f8', body: '#d9dde8',
    dim: '#a4abbd', faint: '#8089a0',
    accent: '#7aa2ff', accentBright: '#a5c0ff', accentInk: '#08101f', accentDeep: '#1b2a52',
    accentWash: '#151f3a', ok: '#6fd68c', red: '#f07067', redDeep: '#3a1614',
    yellow: '#eacc56', blue: '#6db0f4', purple: '#d87fd1', cyan: '#5edada', selection: '#26386b',
  },
  light: {
    ground: '#f6f7fb', raised: '#eceef6', panel: '#ffffff', hover: '#e1e5f2',
    line: '#cfd4e6', lineStrong: '#b4bcd6', ink: '#10131c', body: '#1f2433',
    dim: '#4b5369', faint: '#666e85',
    accent: '#2a4fd1', accentBright: '#1f3fa8', accentInk: '#ffffff', accentDeep: '#d4defa',
    accentWash: '#e4eafc', ok: '#156747', red: '#b42318', redDeep: '#fbe3df',
    yellow: '#7a5800', blue: '#1d5fa8', purple: '#8e3389', cyan: '#0b6b68', selection: '#c6d3f7',
  },
}

function appTokens(p) {
  return {
    '--background': p.ground,
    '--editor-surface': p.ground,
    '--foreground': p.ink,
    '--card': p.raised,
    '--card-foreground': p.ink,
    '--popover': p.panel,
    '--popover-foreground': p.ink,
    '--primary': p.accent,
    '--primary-foreground': p.accentInk,
    '--secondary': p.hover,
    '--secondary-foreground': p.ink,
    '--muted': p.raised,
    '--muted-foreground': p.dim,
    '--accent': p.hover,
    '--accent-foreground': p.ink,
    '--border': p.line,
    '--floating-border': p.lineStrong,
    '--menu-separator': p.line,
    '--input': p.lineStrong,
    '--ring': p.accent,
    '--chart-1': p.accent,
    '--chart-2': p.blue,
    '--chart-3': p.yellow,
    '--chart-4': p.purple,
    '--chart-5': p.cyan,
    '--sidebar': p.raised,
    '--sidebar-foreground': p.body,
    '--sidebar-primary': p.accent,
    '--sidebar-primary-foreground': p.accentInk,
    '--sidebar-accent': p.hover,
    '--sidebar-accent-foreground': p.ink,
    '--sidebar-border': p.line,
    '--sidebar-ring': p.accent,
    '--worktree-sidebar': p.raised,
    '--worktree-sidebar-foreground': p.body,
    '--worktree-sidebar-accent': p.hover,
    '--worktree-sidebar-accent-foreground': p.ink,
    '--worktree-sidebar-border': p.line,
    '--worktree-sidebar-section-divider': p.line,
    '--worktree-sidebar-ring': p.accent,
    '--worktree-sidebar-active': p.accentWash,
    '--worktree-sidebar-active-border': p.accent,
    '--host-badge': p.accentDeep,
    '--host-badge-foreground': p.accentBright,
    '--tab-bar': p.raised,
    '--tab-active': p.ground,
    '--tab-active-foreground': p.ink,
    '--tab-active-indicator': p.accent,
    '--tab-inactive': p.raised,
    '--tab-inactive-foreground': p.dim,
    '--split-divider': p.line,
    '--split-divider-hover': p.accent,
    '--chat-user-message': p.accentWash,
    '--chat-bold-foreground': p.ink,
    '--chat-muted-foreground': p.dim,
    '--chat-inline-code': p.hover,
    '--chat-inline-code-foreground': p.accent,
    '--chat-inline-code-border': p.line,
    '--chat-code-block': p.raised,
    '--chat-selection': p.selection,
    '--chat-selection-foreground': p.ink,
    '--text-link': p.accent,
    '--theme-accent-foreground': p.accent,
    '--editor-selection': p.selection,
    '--diff-added': p.ok,
    '--diff-added-background': p.accentWash,
    '--diff-added-emphasis': p.selection,
    '--diff-added-gutter': p.ok,
    '--diff-removed': p.red,
    '--diff-removed-background': p.redDeep,
    '--diff-removed-emphasis': p.redDeep,
    '--diff-removed-gutter': p.red,
    '--git-decoration-added': p.ok,
    '--git-decoration-modified': p.yellow,
    '--git-decoration-deleted': p.red,
    '--git-decoration-renamed': p.blue,
    '--git-decoration-untracked': p.cyan,
    '--git-decoration-copied': p.purple,
    '--git-decoration-ignored': p.faint,
  }
}


function tokenColors(p) {
  const rule = (scope, foreground, fontStyle) => ({
    scope,
    settings: fontStyle ? { foreground, fontStyle } : { foreground },
  })
  return [
    rule(['comment', 'punctuation.definition.comment'], p.faint, 'italic'),
    rule(
      ['keyword', 'storage', 'storage.type', 'keyword.control', 'keyword.operator.new'],
      p.accent,
    ),
    rule(['keyword.operator', 'punctuation', 'meta.brace'], p.dim),
    rule(['string', 'string.quoted', 'string.template', 'punctuation.definition.string'], p.yellow),
    rule(
      ['constant.numeric', 'constant.language', 'constant.character', 'support.constant'],
      p.purple,
    ),
    rule(['entity.name.function', 'support.function', 'meta.function-call'], p.blue),
    rule(
      [
        'entity.name.type',
        'entity.name.class',
        'support.type',
        'support.class',
        'entity.other.inherited-class',
      ],
      p.cyan,
    ),
    rule(['variable', 'variable.parameter', 'meta.object-literal.key'], p.ink),
    rule(['variable.language', 'variable.other.constant'], p.purple, 'italic'),
    rule(['entity.name.tag', 'punctuation.definition.tag'], p.red),
    rule(['entity.other.attribute-name'], p.yellow),
    rule(['markup.heading', 'entity.name.section'], p.accent, 'bold'),
    rule(['markup.inline.raw', 'markup.fenced_code'], p.yellow),
    rule(['invalid', 'invalid.illegal'], p.red, 'bold'),
  ]
}


function mix(hex, to, amount) {
  const n = Number.parseInt(hex.slice(1, 7), 16)
  const t = Number.parseInt(to.slice(1, 7), 16)
  const ch = (shift) => {
    const a = (n >> shift) & 255
    const b = (t >> shift) & 255
    return Math.round(a + (b - a) * amount)
  }
  return `#${[16, 8, 0].map((s) => ch(s).toString(16).padStart(2, '0')).join('')}`
}

/** The terminal palette derived from an app palette; a company's own values win key by key. */
export function terminalOf(mode, p) {
  const shift = mode === 'dark' ? '#ffffff' : '#000000'
  const bright = (c) => mix(c, shift, 0.22)
  return {
    foreground: p.body,
    background: p.ground,
    cursor: p.accent,
    cursorAccent: p.accentInk,
    selectionBackground: p.selection,
    selectionForeground: p.ink,
    black: mode === 'dark' ? p.line : p.body,
    red: p.red,
    green: p.ok,
    yellow: p.yellow,
    blue: p.blue,
    magenta: p.purple,
    cyan: p.cyan,
    white: mode === 'dark' ? p.dim : p.faint,
    brightBlack: mode === 'dark' ? p.faint : p.dim,
    brightRed: bright(p.red),
    brightGreen: bright(p.ok),
    brightYellow: bright(p.yellow),
    brightBlue: bright(p.blue),
    brightMagenta: bright(p.purple),
    brightCyan: bright(p.cyan),
    brightWhite: p.ink,
  }
}

// WCAG 2 contrast.
function luminance(hex) {
  const n = Number.parseInt(hex.slice(1, 7), 16)
  const channel = (v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  )
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const TEXT = 4.5
const LARGE = 3

function checkApp(mode, t, rules) {
  const pairs = [
    ['--foreground', '--background', TEXT],
    ['--muted-foreground', '--background', TEXT],
    ['--muted-foreground', '--card', TEXT],
    ['--card-foreground', '--card', TEXT],
    ['--popover-foreground', '--popover', TEXT],
    ['--primary-foreground', '--primary', TEXT],
    ['--primary', '--background', TEXT],
    ['--secondary-foreground', '--secondary', TEXT],
    ['--accent-foreground', '--accent', TEXT],
    ['--sidebar-foreground', '--sidebar', TEXT],
    ['--sidebar-accent-foreground', '--sidebar-accent', TEXT],
    ['--worktree-sidebar-foreground', '--worktree-sidebar-active', TEXT],
    ['--host-badge-foreground', '--host-badge', TEXT],
    ['--tab-active-foreground', '--tab-active', TEXT],
    ['--tab-inactive-foreground', '--tab-inactive', TEXT],
    ['--tab-active-indicator', '--tab-bar', LARGE],
    ['--chat-bold-foreground', '--chat-user-message', TEXT],
    ['--chat-muted-foreground', '--background', TEXT],
    ['--chat-inline-code-foreground', '--chat-inline-code', TEXT],
    ['--chat-selection-foreground', '--chat-selection', TEXT],
    ['--text-link', '--background', TEXT],
    ['--foreground', '--editor-selection', TEXT],
    ['--diff-added', '--diff-added-background', TEXT],
    ['--diff-removed', '--diff-removed-background', TEXT],
    ['--git-decoration-added', '--sidebar', TEXT],
    ['--git-decoration-modified', '--sidebar', TEXT],
    ['--git-decoration-deleted', '--sidebar', TEXT],
    ['--git-decoration-renamed', '--sidebar', TEXT],
    ['--git-decoration-untracked', '--sidebar', TEXT],
    ['--git-decoration-copied', '--sidebar', TEXT],
    ['--git-decoration-ignored', '--sidebar', LARGE],
  ].map(([fg, bg, min]) => [`app ${mode} ${fg} on ${bg}`, t[fg], t[bg], min])
  for (const r of rules) {
    const min = r.scope[0] === 'comment' ? LARGE : TEXT
    pairs.push([
      `app ${mode} syntax ${r.scope[0]}`,
      r.settings.foreground,
      t['--editor-surface'],
      min,
    ])
  }
  return pairs
}

function checkTerminal(mode, t) {
  const pairs = [
    [`terminal ${mode} foreground`, t.foreground, t.background, TEXT],
    [`terminal ${mode} selection`, t.selectionForeground, t.selectionBackground, TEXT],
    [`terminal ${mode} cursor`, t.cursor, t.background, LARGE],
  ]
  for (const key of ['red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']) {
    for (const k of [key, `bright${key[0].toUpperCase()}${key.slice(1)}`]) {
      pairs.push([`terminal ${mode} ${k}`, t[k], t.background, TEXT])
    }
  }
  // Dim text (brightBlack) carries prompts and hints: hold it to the large-text floor.
  pairs.push([`terminal ${mode} brightBlack`, t.brightBlack, t.background, LARGE])
  return pairs
}


/** Lower-case, dash-separated: the plugin id and file names. */
export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/**
 * @param {{ name?: string, id?: string, dark?: object, light?: object, terminal?: { dark?: object, light?: object } }} theme
 * @returns {{ id: string, name: string, files: Map<string, object>, pairs: Array, failures: string[] }}
 */
export function buildTheme(theme = {}, fallbackName = 'Company') {
  const name = theme.name ?? fallbackName
  const id = theme.id ?? slug(name)
  const files = new Map()
  const pairs = []
  for (const mode of ['dark', 'light']) {
    const p = { ...DEFAULT_PALETTES[mode], ...(theme[mode] ?? {}) }
    for (const [k, v] of Object.entries(p))
      if (!/^#[0-9a-fA-F]{6}$/.test(v)) throw new Error(`orca.theme.${mode}.${k}: "${v}" is not a #rrggbb colour`)
    const tokens = appTokens(p)
    const rules = tokenColors(p)
    const terminal = { ...terminalOf(mode, p), ...(theme.terminal?.[mode] ?? {}) }
    files.set(`themes/${id}-${mode}.json`, { schemaVersion: 1, base: mode, tokens, tokenColors: rules })
    files.set(`terminal/${id}-${mode}.json`, { schemaVersion: 1, mode, terminal })
    pairs.push(...checkApp(mode, tokens, rules), ...checkTerminal(mode, terminal))
  }
  const failures = []
  for (const [label, fg, bg, min] of pairs) {
    const ratio = contrast(fg, bg)
    if (ratio < min) failures.push(`contrast ${ratio.toFixed(2)} < ${min}: ${label} (${fg} on ${bg})`)
  }
  return { id, name, files, pairs, failures }
}

/** The plugin manifest: themes, terminal themes, the file icons and the two brand fonts. */
export function themeManifest({ id, name }, version) {
  return {
    manifestVersion: 2,
    id: `${id}-theme`,
    name: `${name} Theme`,
    version,
    description: `${name} for Orca: app, terminal and file-icon themes (dark and light) plus Hanken Grotesk and JetBrains Mono. Built by agent-kit from the repo's brand tokens.`,
    license: 'UNLICENSED',
    engines: { orca: '>=1.4.253' },
    execution: 'data',
    contributes: {
      themes: ['dark', 'light'].map((m) => ({ id: `${id}-${m}`, title: `${name} ${m === 'dark' ? 'Dark' : 'Light'}`, path: `themes/${id}-${m}.json` })),
      terminalThemes: ['dark', 'light'].map((m) => ({ id: `${id}-${m}`, title: `${name} ${m === 'dark' ? 'Dark' : 'Light'}`, path: `terminal/${id}-${m}.json` })),
      iconThemes: [{ id: `${id}-icons`, title: `${name} Icons`, path: `icons/${id}.json` }],
      fonts: [
        { family: 'Hanken Grotesk', faces: [{ path: 'fonts/hanken-grotesk-latin-wght-normal.woff2', weight: '100 900' }] },
        { family: 'JetBrains Mono', faces: [{ path: 'fonts/jetbrains-mono-latin-wght-normal.woff2', weight: '100 800' }] },
      ],
    },
  }
}

/** The file-icon theme: the same seven outlines for every company. */
export function iconTheme() {
  const code = 'icons/file-code.svg'
  const ext = (names, icon) => Object.fromEntries(names.map((n) => [n, icon]))
  return {
    schemaVersion: 1,
    icons: { file: 'icons/file.svg', folder: 'icons/folder.svg', 'folder-open': 'icons/folder-open.svg' },
    fileNames: { 'package.json': 'icons/package.svg', 'pnpm-lock.yaml': 'icons/package.svg', 'tsconfig.json': 'icons/file-json.svg' },
    fileExtensions: {
      ...ext(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'py', 'rs', 'go', 'sh', 'zsh', 'css', 'html', 'vue', 'astro', 'swift', 'kt'], code),
      ...ext(['json', 'jsonc'], 'icons/file-json.svg'),
      ...ext(['md', 'mdx', 'txt'], 'icons/file-text.svg'),
    },
    folderNames: {},
    folderNamesExpanded: {},
  }
}

/**
 * The two colours a plugin frame does not get from Orca (amber and blue, the `--chart-3` and `--chart-2` tokens)
 * per mode. They go into the HQ config, so Human in the loop on a MacBook gets the company's own over ssh.
 */
export function themeTones(theme = {}) {
  const of = (mode) => {
    const p = { ...DEFAULT_PALETTES[mode], ...(theme[mode] ?? {}) }
    return { warn: p.yellow, blue: p.blue }
  }
  return { dark: of('dark'), light: of('light') }
}
