import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { CREATIVE_SIZES, creativeQuery, fileName } from '../skills/app-screenshots/scripts/render-creative.mjs'

const TEMPLATE = new URL('../skills/app-screenshots/templates/creative-asset.html', import.meta.url)

describe('creative assets', () => {
  it('uses Apple sizes and aspect ratios', () => {
    assert.deepEqual([CREATIVE_SIZES.header.w, CREATIVE_SIZES.header.h], [3840, 1646])
    assert.deepEqual([CREATIVE_SIZES.search.w, CREATIVE_SIZES.search.h], [3840, 2560])
    assert.deepEqual([CREATIVE_SIZES['search-small'].w, CREATIVE_SIZES['search-small'].h], [1920, 1280])
    assert.deepEqual([CREATIVE_SIZES.universal.w, CREATIVE_SIZES.universal.h], [5244, 2950])
  })

  it('keeps every safe area inside its canvas', () => {
    for (const [name, s] of Object.entries(CREATIVE_SIZES)) {
      assert.ok(s.safe.x >= 0 && s.safe.y >= 0, name)
      assert.ok(s.safe.x + s.safe.w <= s.w && s.safe.y + s.safe.h <= s.h, name)
    }
  })

  it('centres the header and search safe areas horizontally', () => {
    for (const name of ['header', 'search', 'search-small']) {
      const s = CREATIVE_SIZES[name]
      assert.ok(Math.abs(s.safe.x + s.safe.w / 2 - s.w / 2) <= 1, name)
    }
  })

  it('names files the way the upload reads them', () => {
    assert.equal(fileName('app', 'header', 'en'), 'app-header-en.png')
    assert.equal(fileName('app', 'search', 'de'), 'app-search-de.png')
  })

  it('passes the safe area to the page', () => {
    const q = new URLSearchParams(creativeQuery('header', 'en'))
    assert.equal(q.get('w'), '3840')
    assert.equal(q.get('sx'), '1097')
    assert.equal(q.get('sh'), '661')
    assert.equal(q.get('lang'), 'en')
  })

  it('ships a template that reads the query and signals ready', () => {
    const html = readFileSync(TEMPLATE, 'utf8')
    for (const key of ['sx', 'sy', 'sw', 'sh', 'creativeReady']) assert.match(html, new RegExp(key))
  })
})
