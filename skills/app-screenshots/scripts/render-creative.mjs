#!/usr/bin/env node
/**
 * The App Store's two creative assets, the product page header and the search
 * results asset, rendered from one HTML page at every size Apple takes.
 *
 *   node render-creative.mjs --page <creative.html> --out <dir>
 *     [--name <app>] [--locales en,de] [--sizes header,search,search-small,universal]
 *     [--sheet <contact.png>]
 *
 * The page is a landscape layout (start from ../templates/creative-asset.html).
 * It is served over a local HTTP server from its own folder, so it may import
 * modules and load images beside it, and opened once per size and locale as
 *
 *   creative.html?asset=header&w=3840&h=1646&sx=1097&sy=493&sw=1646&sh=661&lang=en
 *
 * where `sx sy sw sh` is Apple's art safe area for that size. The page lays
 * its focal point out inside that box and sets `window.creativeReady = true`
 * once it has drawn (fonts loaded, canvases painted). The capture is the
 * viewport at device scale 1, flattened (Apple refuses an alpha channel) and
 * checked for its exact size.
 *
 * `--sheet` writes a review sheet: every image scaled down with its safe area
 * outlined, one row per locale.
 *
 * Needs playwright and sharp, resolved from the working directory, the page's
 * folder, then the repo root. Chrome is used if installed (channel "chrome"),
 * else Playwright's own Chromium.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadDependency, repoRoot } from './compose.mjs'

/**
 * Apple's sizes and art safe areas, from
 * https://developer.apple.com/help/app-store-connect/reference/app-information/creative-assets-specifications
 * (read 2026-11-29). `placement` is the App Store Connect API placement type
 * the image fills; the universal asset can fill both.
 */
export const CREATIVE_SIZES = {
  header: {
    w: 3840,
    h: 1646,
    safe: { x: 1097, y: 493, w: 1646, h: 661 },
    placement: 'PRODUCT_PAGE_HEADER_ASSET',
    label: 'Product page header, 21:9',
  },
  search: {
    w: 3840,
    h: 2560,
    safe: { x: 836, y: 765, w: 2168, h: 1030 },
    placement: 'APP_STORE_SEARCH_RESULTS_ASSET',
    label: 'Search results, 3:2 (max)',
  },
  'search-small': {
    w: 1920,
    h: 1280,
    // Apple gives the safe area at the largest size; this is it halved.
    safe: { x: 418, y: 383, w: 1084, h: 515 },
    placement: 'APP_STORE_SEARCH_RESULTS_ASSET',
    label: 'Search results, 3:2 (min)',
  },
  universal: {
    w: 5244,
    h: 2950,
    // Not centred: the header is cut from the upper part of the 16:9 frame.
    safe: { x: 1921, y: 660, w: 1402, h: 962 },
    placement: 'PRODUCT_PAGE_HEADER_ASSET APP_STORE_SEARCH_RESULTS_ASSET',
    label: 'Universal, 16:9 (header and search)',
  },
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
}

/** A static server for one folder, on a free port. */
export function serveFolder(root) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const file = path.join(root, decodeURIComponent(url.pathname))
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

export const fileName = (name, size, locale) => `${name}-${size}-${locale}.png`

/** The query string a page is opened with. */
export function creativeQuery(size, locale) {
  const s = CREATIVE_SIZES[size]
  return new URLSearchParams({
    asset: size,
    w: String(s.w),
    h: String(s.h),
    sx: String(s.safe.x),
    sy: String(s.safe.y),
    sw: String(s.safe.w),
    sh: String(s.safe.h),
    lang: locale,
  }).toString()
}

async function launch(chromium) {
  try {
    return await chromium.launch({ channel: 'chrome' })
  } catch {
    return chromium.launch()
  }
}

/**
 * Render every size and locale. Returns the files written.
 */
export async function renderCreative({ page: pagePath, out, name, locales, sizes }) {
  const pageFile = path.resolve(pagePath)
  if (!existsSync(pageFile)) throw new Error(`page not found: ${pageFile}`)
  for (const s of sizes) if (!CREATIVE_SIZES[s]) throw new Error(`unknown size "${s}": ${Object.keys(CREATIVE_SIZES).join(', ')}`)
  const from = [process.cwd(), path.dirname(pageFile), repoRoot]
  const pw = await loadDependency('playwright', from)
  const chromium = pw.chromium ?? pw.default.chromium
  const { default: sharp } = await loadDependency('sharp', from)
  mkdirSync(out, { recursive: true })

  const server = await serveFolder(path.dirname(pageFile))
  const { port } = server.address()
  const browser = await launch(chromium)
  const written = []
  try {
    for (const size of sizes) {
      const s = CREATIVE_SIZES[size]
      const context = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 1 })
      for (const locale of locales) {
        const tab = await context.newPage()
        const errors = []
        tab.on('pageerror', (e) => errors.push(e.message))
        tab.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()))
        tab.on('response', (r) => r.status() >= 400 && !r.url().endsWith('/favicon.ico') && errors.push(`${r.status()} ${r.url()}`))
        await tab.goto(`http://127.0.0.1:${port}/${path.basename(pageFile)}?${creativeQuery(size, locale)}`)
        try {
          await tab.waitForFunction(() => window.creativeReady === true, null, { timeout: 30_000 })
        } catch {
          throw new Error(`${size}/${locale}: the page never set window.creativeReady${errors.length ? `; ${errors.join('; ')}` : ''}`)
        }
        if (errors.length) throw new Error(`${size}/${locale}: ${errors.join('; ')}`)
        const shot = await tab.screenshot({ type: 'png' })
        const file = path.join(out, fileName(name, size, locale))
        await sharp(shot).removeAlpha().png({ compressionLevel: 9 }).toFile(file)
        const meta = await sharp(file).metadata()
        if (meta.width !== s.w || meta.height !== s.h || meta.hasAlpha) {
          throw new Error(`${file}: ${meta.width}x${meta.height}${meta.hasAlpha ? ' with alpha' : ''}, want ${s.w}x${s.h} without alpha`)
        }
        written.push({ size, locale, file, bytes: statSync(file).size })
        await tab.close()
      }
      await context.close()
    }
  } finally {
    await browser.close()
    server.close()
  }
  return written
}

/** Every image scaled to one row height, its safe area outlined. */
export async function writeCreativeSheet(written, file, { rowHeight = 520 } = {}) {
  const { default: sharp } = await loadDependency('sharp', [process.cwd(), repoRoot])
  const gap = 40
  const label = 56
  const rows = [...new Set(written.map((w) => w.locale))].map((locale) => written.filter((w) => w.locale === locale))
  const tiles = []
  let width = 0
  let top = gap
  for (const row of rows) {
    let left = gap
    for (const w of row) {
      const s = CREATIVE_SIZES[w.size]
      const k = rowHeight / s.h
      const tw = Math.round(s.w * k)
      const img = await sharp(w.file).resize(tw, rowHeight).png().toBuffer()
      const r = { x: s.safe.x * k, y: s.safe.y * k, w: s.safe.w * k, h: s.safe.h * k }
      const overlay = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${tw}" height="${rowHeight}">` +
          `<rect x="${r.x.toFixed(1)}" y="${r.y.toFixed(1)}" width="${r.w.toFixed(1)}" height="${r.h.toFixed(1)}" fill="none" stroke="#FF2D55" stroke-width="3" stroke-dasharray="12 8"/></svg>`,
      )
      const caption = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${tw}" height="${label}"><text x="0" y="36" font-family="Helvetica, Arial, sans-serif" font-size="26" fill="#222">` +
          `${w.locale} · ${s.label} · ${s.w}x${s.h}</text></svg>`,
      )
      tiles.push({ input: img, left, top: top + label }, { input: overlay, left, top: top + label }, { input: caption, left, top })
      left += tw + gap
    }
    width = Math.max(width, left)
    top += label + rowHeight + gap
  }
  await sharp({ create: { width, height: top, channels: 3, background: '#F4F2EE' } })
    .composite(tiles)
    .png()
    .toFile(file)
  return file
}

/**
 * @param {string[]} argv arguments after the script name
 * @returns {Promise<number>} the exit status
 */
export async function main(argv) {
  const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined)
  const page = flag('--page')
  const out = flag('--out')
  if (!page || !out) {
    console.error('usage: render-creative.mjs --page <creative.html> --out <dir> [--name app] [--locales en,de] [--sizes header,search,...] [--sheet <png>]')
    return 2
  }
  const name = flag('--name') ?? 'creative'
  const locales = (flag('--locales') ?? 'en').split(',').filter(Boolean)
  const sizes = (flag('--sizes') ?? Object.keys(CREATIVE_SIZES).join(',')).split(',').filter(Boolean)
  try {
    const written = await renderCreative({ page, out: path.resolve(out), name, locales, sizes })
    for (const w of written) console.log(`${path.relative(process.cwd(), w.file)}  ${(w.bytes / 1024).toFixed(0)} KB`)
    const sheet = flag('--sheet')
    if (sheet) console.log(`review sheet: ${await writeCreativeSheet(written, path.resolve(sheet))} (dashed: Apple's art safe area)`)
    return 0
  } catch (error) {
    console.error(error.message)
    return 1
  }
}

if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exit(await main(process.argv.slice(2)))
}
