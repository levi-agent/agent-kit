import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fgbgLight, parseColor, readAnswers, readConfig, resolve, sgr, siblings } from '../src/lib/board-theme.mjs'

// The board's own expectations (herdr-projects crates/flow/src/board/tests/palettes.json, a sample): every theme's
// greys and its review blue, with nothing told by the terminal, and with it telling text #dddddd on #101010 (+seen).
const BOARD = {
  catppuccin: { overlay0: '7e839b', overlay1: '7f849c', subtext0: 'a6adc8', review: '3b82f6', check: 'a6adc8', todo: '7e839b' },
  'catppuccin-latte+seen': { overlay0: '9ca0b0', overlay1: '8c8fa1', subtext0: '6c6f85', review: '1e66f5', check: '6c6f85', todo: 'aaaaaa' },
  terminal: { overlay0: 'own', overlay1: 'own', subtext0: 'own', review: 'ansi4', check: 'own', todo: 'own' },
  'terminal+seen': { overlay0: '7d7d7d', overlay1: '8b8b8b', subtext0: 'aaaaaa', review: 'ansi4', check: 'aaaaaa', todo: '7d7d7d' },
  dracula: { overlay0: '8894b8', overlay1: '8993b8', subtext0: 'd2d2dc', review: '3b82f6', check: 'd2d2dc', todo: '8894b8' },
  'gruvbox-light': { overlay0: '776c61', overlay1: '766a60', subtext0: '504945', review: '076678', check: '504945', todo: '776c61' },
  'solarized+seen': { overlay0: '74868a', overlay1: '72868b', subtext0: '839496', review: '268bd2', check: '839496', todo: '74868a' },
  vesper: { overlay0: '858585', overlay1: '828282', subtext0: 'a0a0a0', review: '3b82f6', check: 'a0a0a0', todo: '858585' },
}

describe('the board’s colours', () => {
  it('the same greys and blue as the board works out, theme by theme', () => {
    for (const [key, want] of Object.entries(BOARD)) {
      const [name, seen] = key.endsWith('+seen') ? [key.slice(0, -5), { fg: '#dddddd', bg: '#101010' }] : [key, {}]
      const { pal } = resolve({ ...readConfig(''), theme: { name } }, seen)
      const got = Object.fromEntries(Object.keys(want).map((k) => [k, pal[k].replace('#', '')]))
      assert.deepEqual(got, want, key)
    }
  })

  it('the draft grey is the board’s readable one: a custom grey under the floor is brightened, not taken as it is', () => {
    const cfg = readConfig('[theme.custom]\npanel_bg = "#0e0e0d"\ntext = "#edede8"\noverlay0 = "#3a3a37"\noverlay1 = "#5a5a56"\nsubtext0 = "#8a8a85"\ngreen = "#c6ff3d"\nblue = "#a3a39e"\n')
    const { pal } = resolve(cfg)
    assert.notEqual(pal.todo, '#5a5a56')
    assert.notEqual(pal.todo, '#3a3a37')
    assert.ok(/^#[0-9a-f]{6}$/.test(pal.todo))
  })

  it('auto_switch: the terminal’s appearance picks light or dark, dark where it said nothing; its own names and custom tables', () => {
    const cfg = (more = '') => readConfig(`[theme]\nname = "tokyo-night"\nauto_switch = true\n${more}`)
    assert.equal(resolve(cfg(), { light: true }).name, 'tokyo-night-day')
    assert.equal(resolve(cfg(), { light: false }).name, 'tokyo-night')
    assert.equal(resolve(cfg(), {}).name, 'tokyo-night', 'nothing told: the board’s dark')
    assert.equal(resolve(cfg('light_name = "gruvbox-light"\n'), { light: true }).name, 'gruvbox-light')
    const custom = cfg('\n[theme.custom]\nred = "#111111"\n[theme.custom.light]\nred = "#222222"\n[theme.custom.dark]\nred = "#333333"\n')
    assert.equal(resolve(custom, { light: true }).pal.red, '#222222')
    assert.equal(resolve(custom, {}).pal.red, '#333333')
    // Without auto_switch the appearance changes nothing, and the light/dark tables do not apply.
    const fixed = readConfig('[theme]\nname = "dracula"\n[theme.custom]\nred = "#111111"\n[theme.custom.light]\nred = "#222222"\n')
    assert.equal(resolve(fixed, { light: true }).name, 'dracula')
    assert.equal(resolve(fixed, { light: true }).pal.red, '#111111')
  })

  it('siblings: a theme’s dark and light pair; one without a pair is both', () => {
    assert.deepEqual(siblings('Catppuccin Latte'), ['catppuccin', 'catppuccin-latte'])
    assert.deepEqual(siblings('dracula'), ['dracula', 'dracula'])
  })
})

describe('herdr’s config', () => {
  it('arrays of tables, multi-line arrays and inline tables are passed over', () => {
    const toml = [
      '[theme]',
      'name = "dracula" # a comment',
      '',
      '[[ui.sidebar.rules]]',
      'name = "nord"',
      'red = "#000000"',
      '[ui.sidebar.spaces]',
      'rows = [',
      '  [',
      '    { token = "$repo", fg = "#a3a39e", rules = [',
      '      { equals = "maelstrom", fg = "#75df8f" },',
      '    ] },',
      '  ],',
      '  ["agent"]',
      '  ["branch", "git_status"],',
      ']',
      '[theme.custom]',
      'red = "#ff5a1f" # hazard orange',
      "green = '#c6ff3d'",
      'note = "a # inside quotes"',
      '[[theme.extra]]',
      'red = "#000000"',
    ].join('\n')
    const c = readConfig(toml)
    assert.deepEqual(c.theme, { name: 'dracula' })
    assert.deepEqual(c.custom, { red: '#ff5a1f', green: '#c6ff3d', note: 'a # inside quotes' })
  })

  it('the owner’s real shape: hazard theme over dracula', () => {
    const c = readConfig('[theme]\nname = "dracula"\nauto_switch = false\n\n[ui]\nsidebar_width = 34\n[ui.sidebar.agents]\nrows = [["state_icon"], ["agent"]]\n[theme.custom]\naccent = "#948ef5"\nred = "#ff5a1f"\n')
    assert.equal(c.theme.auto_switch, false)
    assert.equal(resolve(c).pal.red, '#ff5a1f')
  })

  it('colours as herdr parses them', () => {
    assert.equal(parseColor('#FF5A1F'), '#ff5a1f')
    assert.equal(parseColor('#f0a'), '#ff00aa')
    assert.equal(parseColor('rgb(1, 2, 255)'), '#0102ff')
    assert.equal(parseColor('LightRed'), 'ansi9')
    assert.equal(parseColor('reset'), 'own')
  })
})

describe('the terminal', () => {
  it('reads its answers: text, background, and light by the background', () => {
    assert.deepEqual(readAnswers('\x1b]10;rgb:eded/eded/e8e8\x1b\\\x1b]11;rgb:0e0e/0e0e/0d0d\x1b\\\x1b[?62;22c'), { fg: '#edede8', bg: '#0e0e0d', light: false })
    assert.equal(readAnswers('\x1b]11;rgb:ffff/ffff/ffff\x07').light, true)
    assert.equal(readAnswers('\x1b]11;rgb:f/f/f\x07').bg, '#ffffff')
    assert.deepEqual(readAnswers('j'), {})
  })
  it('COLORFGBG: 7 or 15 as the background is light', () => {
    assert.equal(fgbgLight({ COLORFGBG: '0;15' }), true)
    assert.equal(fgbgLight({ COLORFGBG: '15;0' }), false)
    assert.equal(fgbgLight({}), undefined)
  })
  it('escapes: 24-bit for a real colour, the sixteen for the terminal’s, nothing for its own', () => {
    assert.equal(sgr('#ff5a1f'), '\x1b[38;2;255;90;31m')
    assert.equal(sgr('ansi9'), '\x1b[91m')
    assert.equal(sgr('ansi4'), '\x1b[34m')
    assert.equal(sgr('own'), '')
  })
})
