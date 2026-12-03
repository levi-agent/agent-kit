#!/usr/bin/env node
// Gathers the raw evidence for one month's security report into one JSON file. Read-only: DNS
// lookups, TLS handshakes, plain GETs of public pages, `gh api` reads, and the scanners the machine
// has. Never sends attack traffic, never writes to a provider, never prints a secret value.
//
// Usage:
//   node collect.mjs [--period YYYY-MM] [--config agent-kit.config.json] [--root .]
//                    [--out <file>] [--stdout] [--only a,b] [--skip a,b] [--timeout-ms 15000]
//   node collect.mjs --validate [--config agent-kit.config.json]
//
// Groups: domains, mail, securityTxt, web, exposure, github, dependencies, secrets, providers.
// Every check is one record { id, group, target, status, detail, evidence }; status is pass, warn,
// fail, info or not_checked (with the reason in detail). A check that cannot run is not_checked,
// never pass. Default --out: <reportDir>/evidence/<period>.json. Exit 0 when collected, 2 on a bad
// config or arguments.
import { execFile, spawn } from 'node:child_process'
import { resolveCaa, resolveTxt } from 'node:dns/promises'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { connect } from 'node:tls'
import { pathToFileURL } from 'node:url'

export const GROUPS = ['domains', 'mail', 'securityTxt', 'web', 'exposure', 'github', 'dependencies', 'secrets', 'providers']
export const EXPOSURE_PATHS = ['/docs', '/redoc', '/openapi.json', '/swagger', '/.env', '/.git/HEAD', '/actuator', '/server-status']
const DEFAULT_THRESHOLDS = { tlsDays: 21, securityTxtDays: 60, domainDays: 60, staleSecurityPrDays: 14 }
const USER_AGENT = 'agent-kit-security-report/1 (read-only posture check)'
const DAY = 86_400_000

// ---------------------------------------------------------------- config

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/
const SECRETISH_KEY = /^(?:token|key|secret|password|apiKey|api_key)$/i
const KEYS = {
  root: ['reportDir', 'domains', 'mailDomains', 'publicHosts', 'github', 'dependencies', 'secrets', 'providers', 'skip', 'thresholds'],
  mailDomain: ['domain', 'dkimSelectors'],
  publicHost: ['host', 'securityTxt', 'paths', 'allowExposed'],
  allowExposed: ['path', 'why'],
  github: ['org', 'repos', 'securityLabel'],
  dependencies: ['paths'],
  secrets: ['ref'],
  provider: ['name', 'cmd', 'timeoutSec'],
}

const unknownKeys = (obj, allowed, where) =>
  Object.keys(obj).filter((k) => !allowed.includes(k)).map((k) => `${where}: unknown key "${k}" (allowed: ${allowed.join(', ')})`)

/** Validates the `security` block and fills defaults. Returns { config, errors }. */
export function validateConfig(raw) {
  const errors = []
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
  if (!isObj(raw)) return { config: null, errors: ['security: the block is missing or not an object'] }
  errors.push(...unknownKeys(raw, KEYS.root, 'security'))
  const walkSecrets = (v, where) => {
    if (Array.isArray(v)) v.forEach((x, i) => walkSecrets(x, `${where}[${i}]`))
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) {
      if (SECRETISH_KEY.test(k) && typeof x === 'string') errors.push(`${where}.${k}: a secret never goes in the config; a provider reads it from its own environment`)
      walkSecrets(x, `${where}.${k}`)
    }
  }
  walkSecrets(raw, 'security')

  const hostList = (v, where) => {
    if (v === undefined) return []
    if (!Array.isArray(v)) { errors.push(`${where}: must be an array`); return [] }
    return v
  }
  const checkHost = (h, where) => {
    if (typeof h !== 'string' || !HOST.test(h)) errors.push(`${where}: "${h}" is not a bare lower-case host name (no scheme, path or port)`)
  }

  const reportDir = raw.reportDir ?? 'docs/security/reports'
  if (typeof reportDir !== 'string' || !reportDir || path.isAbsolute(reportDir)) errors.push('security.reportDir: a path relative to the repo root')

  const domains = hostList(raw.domains, 'security.domains')
  domains.forEach((d, i) => checkHost(d, `security.domains[${i}]`))

  const mailDomains = hostList(raw.mailDomains, 'security.mailDomains').map((m, i) => {
    const where = `security.mailDomains[${i}]`
    const entry = typeof m === 'string' ? { domain: m } : m
    if (!isObj(entry)) { errors.push(`${where}: a domain or { domain, dkimSelectors }`); return null }
    errors.push(...unknownKeys(entry, KEYS.mailDomain, where))
    checkHost(entry.domain, `${where}.domain`)
    const selectors = entry.dkimSelectors ?? []
    if (!Array.isArray(selectors) || selectors.some((s) => typeof s !== 'string' || !/^[A-Za-z0-9._-]+$/.test(s))) {
      errors.push(`${where}.dkimSelectors: an array of selector names`)
    }
    return { domain: entry.domain, dkimSelectors: Array.isArray(selectors) ? selectors : [] }
  }).filter(Boolean)

  const publicHosts = hostList(raw.publicHosts, 'security.publicHosts').map((h, i) => {
    const where = `security.publicHosts[${i}]`
    const entry = typeof h === 'string' ? { host: h } : h
    if (!isObj(entry)) { errors.push(`${where}: a host or { host, securityTxt, paths, allowExposed }`); return null }
    errors.push(...unknownKeys(entry, KEYS.publicHost, where))
    checkHost(entry.host, `${where}.host`)
    if (entry.securityTxt !== undefined && typeof entry.securityTxt !== 'boolean') errors.push(`${where}.securityTxt: true or false`)
    const paths = entry.paths ?? []
    if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string' || !p.startsWith('/'))) errors.push(`${where}.paths: an array of paths starting with /`)
    const allowExposed = (entry.allowExposed ?? []).map((a, j) => {
      const at = `${where}.allowExposed[${j}]`
      if (!isObj(a) || typeof a.path !== 'string' || typeof a.why !== 'string' || !a.why.trim()) { errors.push(`${at}: { path, why }, the why is required`); return null }
      errors.push(...unknownKeys(a, KEYS.allowExposed, at))
      return a
    }).filter(Boolean)
    return { host: entry.host, securityTxt: entry.securityTxt ?? true, paths: Array.isArray(paths) ? paths : [], allowExposed }
  }).filter(Boolean)

  let github = null
  if (raw.github !== undefined) {
    if (!isObj(raw.github)) errors.push('security.github: an object { org, repos, securityLabel }')
    else {
      errors.push(...unknownKeys(raw.github, KEYS.github, 'security.github'))
      const { org, repos = [], securityLabel = 'security' } = raw.github
      if (org !== undefined && (typeof org !== 'string' || !/^[A-Za-z0-9-]+$/.test(org))) errors.push('security.github.org: an organisation or user login')
      if (!Array.isArray(repos) || repos.some((r) => typeof r !== 'string' || !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(r))) errors.push('security.github.repos: an array of "owner/name"')
      if (!org && (!Array.isArray(repos) || !repos.length)) errors.push('security.github: needs org, repos or both')
      github = { org: org ?? null, repos: Array.isArray(repos) ? repos : [], securityLabel }
    }
  }

  const dependencies = { paths: raw.dependencies?.paths ?? ['.'] }
  if (raw.dependencies !== undefined) {
    if (!isObj(raw.dependencies)) errors.push('security.dependencies: an object { paths }')
    else errors.push(...unknownKeys(raw.dependencies, KEYS.dependencies, 'security.dependencies'))
    if (!Array.isArray(dependencies.paths) || dependencies.paths.some((p) => typeof p !== 'string' || path.isAbsolute(p))) errors.push('security.dependencies.paths: repo-relative paths')
  }
  const secrets = { ref: raw.secrets?.ref ?? 'HEAD' }
  if (raw.secrets !== undefined) {
    if (!isObj(raw.secrets)) errors.push('security.secrets: an object { ref }')
    else errors.push(...unknownKeys(raw.secrets, KEYS.secrets, 'security.secrets'))
  }

  const providers = (Array.isArray(raw.providers) ? raw.providers : raw.providers === undefined ? [] : (errors.push('security.providers: must be an array'), [])).map((p, i) => {
    const where = `security.providers[${i}]`
    if (!isObj(p)) { errors.push(`${where}: { name, cmd, timeoutSec }`); return null }
    errors.push(...unknownKeys(p, KEYS.provider, where))
    if (typeof p.name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(p.name)) errors.push(`${where}.name: kebab-case`)
    const cmdOk = typeof p.cmd === 'string' ? p.cmd.trim().length > 0 : Array.isArray(p.cmd) && p.cmd.length > 0 && p.cmd.every((c) => typeof c === 'string')
    if (!cmdOk) errors.push(`${where}.cmd: a shell command string or an argv array`)
    const timeoutSec = p.timeoutSec ?? 120
    if (typeof timeoutSec !== 'number' || timeoutSec <= 0 || timeoutSec > 1800) errors.push(`${where}.timeoutSec: 1 to 1800`)
    return { name: p.name, cmd: p.cmd, timeoutSec }
  }).filter(Boolean)
  const names = providers.map((p) => p.name)
  for (const n of new Set(names)) if (names.filter((x) => x === n).length > 1) errors.push(`security.providers: name "${n}" twice`)

  const skip = raw.skip ?? []
  if (!Array.isArray(skip) || skip.some((s) => !GROUPS.includes(s))) errors.push(`security.skip: names from ${GROUPS.join(', ')}`)

  const thresholds = { ...DEFAULT_THRESHOLDS }
  if (raw.thresholds !== undefined) {
    if (!isObj(raw.thresholds)) errors.push('security.thresholds: an object')
    else for (const [k, v] of Object.entries(raw.thresholds)) {
      if (!(k in DEFAULT_THRESHOLDS)) errors.push(`security.thresholds: unknown key "${k}" (allowed: ${Object.keys(DEFAULT_THRESHOLDS).join(', ')})`)
      else if (typeof v !== 'number' || v <= 0) errors.push(`security.thresholds.${k}: a positive number of days`)
      else thresholds[k] = v
    }
  }

  return {
    config: { reportDir, domains, mailDomains, publicHosts, github, dependencies, secrets, providers, skip: Array.isArray(skip) ? skip : [], thresholds },
    errors,
  }
}

// ---------------------------------------------------------------- period

/** `YYYY-MM` to its UTC start and end (exclusive), and the period before. */
export function periodRange(period) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period ?? '')
  if (!m) throw new Error(`period "${period}" is not YYYY-MM`)
  const y = Number(m[1]), mo = Number(m[2]) - 1
  const start = new Date(Date.UTC(y, mo, 1))
  const end = new Date(Date.UTC(y, mo + 1, 1))
  const prev = new Date(Date.UTC(y, mo - 1, 1))
  const fmt = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  return { period, start: start.toISOString(), end: end.toISOString(), previous: fmt(prev) }
}

export const currentPeriod = (now = new Date()) => `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`

// ---------------------------------------------------------------- parsers

/** One TXT record's chunks joined, as DNS returns them. */
const joinTxt = (records) => records.map((r) => (Array.isArray(r) ? r.join('') : String(r)))

/** Parses the SPF record among a domain's TXT records. */
export function parseSpf(txtRecords) {
  const spf = joinTxt(txtRecords).filter((r) => /^v=spf1(\s|$)/i.test(r.trim()))
  if (!spf.length) return { present: false, records: 0 }
  const record = spf[0].trim()
  const terms = record.split(/\s+/).slice(1)
  const includes = [], mechanisms = []
  let all = null, redirect = null, lookups = 0
  for (const term of terms) {
    const m = /^([+\-~?]?)([a-z0-9]+)(?:[:=/](.*))?$/i.exec(term)
    if (!m) continue
    const qualifier = m[1] || '+'
    const name = m[2].toLowerCase()
    if (name === 'all') all = qualifier
    else if (name === 'redirect') { redirect = m[3] ?? null; lookups++ }
    else if (name === 'include') { includes.push(m[3]); lookups++ }
    else if (['a', 'mx', 'ptr', 'exists'].includes(name)) { mechanisms.push(term); lookups++ }
    else if (name !== 'exp' && name !== 'v') mechanisms.push(term)
  }
  const ALL = { '-': '-all', '~': '~all', '?': '?all', '+': '+all' }
  return {
    present: true,
    records: spf.length,
    record,
    includes,
    mechanisms,
    all: all ? ALL[all] : null,
    redirect,
    // only the top level: an include costs its own lookups on top of these
    topLevelLookups: lookups,
    usesPtr: terms.some((t) => /^[+\-~?]?ptr(?::|$)/i.test(t)),
  }
}

export function judgeSpf(spf) {
  if (!spf.present) return { status: 'fail', detail: 'no SPF record' }
  if (spf.records > 1) return { status: 'fail', detail: `${spf.records} SPF records; receivers treat that as a permanent error` }
  if (spf.all === '+all') return { status: 'fail', detail: '+all lets any server send as this domain' }
  if (spf.topLevelLookups > 10) return { status: 'fail', detail: `${spf.topLevelLookups} DNS lookups at the top level alone; the limit is 10` }
  if (!spf.all && !spf.redirect) return { status: 'warn', detail: 'no all qualifier and no redirect: unlisted senders are neutral' }
  if (spf.all === '?all') return { status: 'warn', detail: '?all is neutral: unlisted senders pass as unknown' }
  if (spf.usesPtr) return { status: 'warn', detail: 'ptr is deprecated (RFC 7208) and slow' }
  return { status: 'pass', detail: `${spf.all ?? `redirect=${spf.redirect}`}, ${spf.includes.length} include(s)` }
}

/** Parses a DMARC record (`_dmarc.<domain>` TXT) into its tags. */
export function parseDmarc(txtRecords) {
  const dmarc = joinTxt(txtRecords).filter((r) => /^v=DMARC1\s*(;|$)/i.test(r.trim()))
  if (!dmarc.length) return { present: false, records: 0 }
  const tags = {}
  for (const part of dmarc[0].split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    tags[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim()
  }
  const uris = (v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : [])
  return {
    present: true,
    records: dmarc.length,
    record: dmarc[0].trim(),
    policy: tags.p?.toLowerCase() ?? null,
    subdomainPolicy: tags.sp?.toLowerCase() ?? null,
    pct: tags.pct !== undefined ? Number(tags.pct) : 100,
    rua: uris(tags.rua),
    ruf: uris(tags.ruf),
    adkim: tags.adkim?.toLowerCase() ?? 'r',
    aspf: tags.aspf?.toLowerCase() ?? 'r',
  }
}

export function judgeDmarc(d) {
  if (!d.present) return { status: 'fail', detail: 'no DMARC record: spoofed mail from this domain is not refused' }
  if (d.records > 1) return { status: 'fail', detail: `${d.records} DMARC records; receivers ignore all of them` }
  if (!['none', 'quarantine', 'reject'].includes(d.policy)) return { status: 'fail', detail: `p=${d.policy ?? '(missing)'} is not a valid policy` }
  if (d.policy === 'none') return { status: 'warn', detail: `p=none only reports${d.rua.length ? '' : ', and no rua collects the reports'}` }
  if (d.pct < 100) return { status: 'warn', detail: `p=${d.policy} applies to ${d.pct}% of mail` }
  if (d.subdomainPolicy === 'none') return { status: 'warn', detail: `p=${d.policy} but sp=none leaves subdomains open` }
  if (!d.rua.length) return { status: 'warn', detail: `p=${d.policy}, but no rua: nobody sees failures` }
  return { status: 'pass', detail: `p=${d.policy}${d.subdomainPolicy ? `, sp=${d.subdomainPolicy}` : ''}` }
}

/** Parses a DKIM key record; returns the key type and an approximate RSA size, never the key. */
export function parseDkim(txtRecords) {
  const rec = joinTxt(txtRecords).find((r) => /(^|;)\s*(v=DKIM1|p=)/i.test(r))
  if (!rec) return { present: false }
  const tags = {}
  for (const part of rec.split(';')) {
    const i = part.indexOf('=')
    if (i >= 0) tags[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).replace(/\s+/g, '')
  }
  const keyType = (tags.k ?? 'rsa').toLowerCase()
  const p = tags.p ?? ''
  if (!p) return { present: true, revoked: true, keyType }
  const bytes = Math.floor((p.replace(/=+$/, '').length * 3) / 4)
  // a SubjectPublicKeyInfo of a 1024-bit RSA key is about 162 bytes, 2048 about 294, 4096 about 550
  const approxBits = keyType !== 'rsa' ? null : bytes >= 500 ? 4096 : bytes >= 270 ? 2048 : bytes >= 150 ? 1024 : 'under 1024'
  return { present: true, revoked: false, keyType, keyBytes: bytes, approxBits, testing: (tags.t ?? '').split(':').includes('y') }
}

export function judgeDkim(d) {
  if (!d.present) return { status: 'fail', detail: 'selector not published' }
  if (d.revoked) return { status: 'warn', detail: 'empty p=: the key is revoked; drop the selector from the config if it is retired' }
  if (d.keyType === 'rsa' && d.approxBits !== 2048 && d.approxBits !== 4096) return { status: 'warn', detail: `RSA key of about ${d.approxBits} bits; rotate to 2048` }
  if (d.testing) return { status: 'warn', detail: 't=y: receivers treat it as a test key' }
  return { status: 'pass', detail: `${d.keyType}${d.approxBits ? ` ~${d.approxBits} bits` : ''}` }
}

/** Parses an RFC 9116 security.txt; a PGP-signed file is read through its armour. */
export function parseSecurityTxt(text) {
  const fields = {}
  let body = text.replace(/\r\n/g, '\n')
  const signed = body.includes('-----BEGIN PGP SIGNED MESSAGE-----')
  if (signed) body = body.split('-----BEGIN PGP SIGNATURE-----')[0].replace(/^-----BEGIN PGP SIGNED MESSAGE-----\n(?:Hash:.*\n)*\n?/, '').replace(/^- /gm, '')
  for (const line of body.split('\n')) {
    const m = /^([A-Za-z-]+):\s*(.+?)\s*$/.exec(line)
    if (!m || line.startsWith('#')) continue
    const key = m[1].toLowerCase()
    ;(fields[key] ??= []).push(m[2])
  }
  const expires = fields.expires?.[0] ?? null
  const expiresAt = expires && !Number.isNaN(Date.parse(expires)) ? new Date(expires).toISOString() : null
  return {
    signed,
    contact: fields.contact ?? [],
    expires,
    expiresAt,
    expiresCount: fields.expires?.length ?? 0,
    encryption: fields.encryption ?? [],
    policy: fields.policy ?? [],
    canonical: fields.canonical ?? [],
    preferredLanguages: fields['preferred-languages']?.[0] ?? null,
  }
}

export function judgeSecurityTxt(s, now, warnDays) {
  if (!s.contact.length) return { status: 'fail', detail: 'no Contact field (required by RFC 9116)' }
  if (!s.expires) return { status: 'fail', detail: 'no Expires field (required by RFC 9116)' }
  if (s.expiresCount > 1) return { status: 'fail', detail: 'Expires appears more than once' }
  if (!s.expiresAt) return { status: 'fail', detail: `Expires "${s.expires}" is not an ISO 8601 date` }
  const days = Math.floor((Date.parse(s.expiresAt) - now) / DAY)
  if (days < 0) return { status: 'fail', detail: `expired ${-days} day(s) ago` }
  if (days < warnDays) return { status: 'warn', detail: `expires in ${days} day(s), renew before ${warnDays}` }
  if (days > 366) return { status: 'warn', detail: `expires in ${days} days; RFC 9116 advises under a year` }
  return { status: 'pass', detail: `expires in ${days} days, ${s.contact.length} contact(s)` }
}

/** Parses Strict-Transport-Security. */
export function parseHsts(value) {
  if (!value) return null
  const maxAge = /max-age\s*=\s*"?(\d+)/i.exec(value)
  return {
    maxAge: maxAge ? Number(maxAge[1]) : null,
    includeSubDomains: /includesubdomains/i.test(value),
    preload: /(^|;)\s*preload/i.test(value),
  }
}

const SECURITY_HEADERS = ['strict-transport-security', 'content-security-policy', 'content-security-policy-report-only', 'x-frame-options', 'x-content-type-options', 'referrer-policy', 'permissions-policy']

/** Judges a home page's security headers. `headers` is a lower-cased name → value map. */
export function judgeHeaders(headers) {
  const missing = [], weak = []
  const hsts = parseHsts(headers['strict-transport-security'])
  if (!hsts) missing.push('Strict-Transport-Security')
  else if ((hsts.maxAge ?? 0) < 15_552_000) weak.push(`HSTS max-age ${hsts.maxAge} is under 180 days`)
  const csp = headers['content-security-policy']
  if (!csp) missing.push(headers['content-security-policy-report-only'] ? 'Content-Security-Policy (report-only set)' : 'Content-Security-Policy')
  const framing = /frame-ancestors/i.test(csp ?? '') || headers['x-frame-options']
  if (!framing) missing.push('X-Frame-Options or CSP frame-ancestors')
  if ((headers['x-content-type-options'] ?? '').toLowerCase() !== 'nosniff') missing.push('X-Content-Type-Options: nosniff')
  if (!headers['referrer-policy']) missing.push('Referrer-Policy')
  if (/unsafe-url/i.test(headers['referrer-policy'] ?? '')) weak.push('Referrer-Policy unsafe-url')
  const status = missing.some((m) => m.startsWith('Strict')) ? 'fail' : missing.length || weak.length ? 'warn' : 'pass'
  return { status, detail: [...missing.map((m) => `missing ${m}`), ...weak].join('; ') || 'all set', hsts }
}

/** A bot or WAF challenge page, which hides the real headers and status. */
export function isBotChallenge(status, headers, body = '') {
  if (headers['cf-mitigated'] === 'challenge' || headers['x-vercel-mitigated'] === 'challenge') return true
  if (status !== 403 && status !== 503 && status !== 429) return false
  return /challenge-platform|cf-chl|Just a moment\.\.\.|Attention Required|captcha/i.test(body)
}

/** Decides from status, type and the first bytes whether an exposure path really serves its thing. */
export function classifyExposure(pathName, { status, contentType = '', body = '' }) {
  if (status >= 300 && status < 400) return { exposed: false, detail: `${status} redirect` }
  if (status !== 200) return { exposed: false, detail: String(status) }
  const html = /text\/html/i.test(contentType) || /^\s*<(!doctype|html)/i.test(body)
  const p = pathName.toLowerCase()
  const signatures = [
    [/^\/\.env/, () => !html && /^[A-Z][A-Z0-9_]*\s*=/m.test(body), 'environment file served'],
    [/^\/\.git\//, () => /^ref:\s|^[0-9a-f]{40}\s*$/m.test(body), 'git metadata served'],
    [/^\/actuator/, () => /"_links"\s*:/.test(body), 'Spring actuator index served'],
    [/^\/server-status/, () => /Apache Server Status|Server uptime/i.test(body), 'server status page served'],
    [/openapi|swagger\.json|api-docs/, () => /"(openapi|swagger)"\s*:/.test(body), 'API schema served'],
    [/^\/(docs|redoc|swagger)/, () => /swagger-ui|redoc|scalar-api|"openapi"\s*:/i.test(body), 'API docs served'],
  ]
  for (const [re, test, label] of signatures) if (re.test(p)) {
    return test() ? { exposed: true, detail: label } : { exposed: false, detail: html ? '200 page without the signature (an app fallback route)' : '200 without the signature' }
  }
  return { exposed: false, detail: '200, no known signature for this path' }
}

const SEVERE_EXPOSURE = /^\/(\.env|\.git\/|actuator|server-status)/

// Secret-shaped strings scrubbed from anything a provider or scanner prints.
const SECRET_PATTERNS = [
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  /\b(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/gi,
]
const SECRET_FIELD = /^(secret|token|password|passwd|private_?key|api_?key|access_?key|client_?secret|match|value)$/i

/** Replaces secret-shaped substrings and the values of secret-named fields with "[redacted]". */
export function redact(value) {
  if (typeof value === 'string') return SECRET_PATTERNS.reduce((s, re) => s.replace(re, '[redacted]'), value)
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_FIELD.test(k) && typeof v === 'string' ? '[redacted]' : redact(v)]))
  }
  return value
}

/** Status changes against last month's evidence, by check id. */
export function statusChanges(previous, current) {
  if (!previous?.checks) return null
  const before = new Map(previous.checks.map((c) => [c.id, c.status]))
  const after = new Map(current.map((c) => [c.id, c.status]))
  const changes = []
  for (const [id, status] of after) if (before.get(id) !== status) changes.push({ id, from: before.get(id) ?? 'absent', to: status })
  for (const [id, status] of before) if (!after.has(id)) changes.push({ id, from: status, to: 'absent' })
  return changes
}

// ---------------------------------------------------------------- probes

const errText = (e) => (e?.code ? `${e.code}${e.message && !e.message.includes(e.code) ? `: ${e.message}` : ''}` : String(e?.message ?? e))
const NO_RECORD = new Set(['ENODATA', 'ENOTFOUND'])

async function txt(name) {
  try { return { records: await resolveTxt(name) } } catch (e) {
    if (NO_RECORD.has(e.code)) return { records: [] }
    return { error: errText(e) }
  }
}

async function fetchCapped(url, { timeoutMs, redirect = 'follow', maxBytes = 65_536 }) {
  const res = await fetch(url, { redirect, headers: { 'user-agent': USER_AGENT, accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs) })
  const headers = Object.fromEntries([...res.headers].map(([k, v]) => [k.toLowerCase(), v]))
  let body = ''
  if (res.body) {
    const reader = res.body.getReader()
    const chunks = []
    let size = 0
    while (size < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      size += value.length
    }
    await reader.cancel().catch(() => {})
    body = Buffer.concat(chunks).toString('utf8').slice(0, maxBytes)
  }
  return { status: res.status, url: res.url || url, headers, body }
}

function tlsCert(host, timeoutMs) {
  return new Promise((resolve) => {
    const socket = connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const cert = socket.getPeerCertificate()
      resolve({ authorized: socket.authorized, authorizationError: socket.authorizationError ? String(socket.authorizationError) : null, validTo: cert?.valid_to ? new Date(cert.valid_to).toISOString() : null, issuer: cert?.issuer?.O ?? cert?.issuer?.CN ?? null, protocol: socket.getProtocol() })
      socket.end()
    })
    socket.on('timeout', () => { socket.destroy(); resolve({ error: 'timeout' }) })
    socket.on('error', (e) => resolve({ error: errText(e) }))
  })
}

function run(cmd, args, { cwd, timeoutMs = 120_000, shell = false } = {}) {
  return new Promise((resolve) => {
    const started = Date.now()
    const child = shell ? spawn(cmd, { cwd, shell: true }) : spawn(cmd, args, { cwd })
    let stdout = '', stderr = '', timedOut = false
    child.stdout.on('data', (d) => { if (stdout.length < 20_000_000) stdout += d })
    child.stderr.on('data', (d) => { if (stderr.length < 200_000) stderr += d })
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, timeoutMs)
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: null, stdout, stderr, error: errText(e), ms: Date.now() - started }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut, ms: Date.now() - started }) })
  })
}

const which = (bin) => new Promise((resolve) => execFile(process.platform === 'win32' ? 'where' : 'which', [bin], (err, out) => resolve(err ? null : out.trim().split('\n')[0])))

// ---------------------------------------------------------------- collectors

const check = (group, id, target, status, detail, evidence = {}) => ({ id: `${group}.${id}:${target}`, group, target, status, detail, evidence })

async function collectDomains(cfg, ctx) {
  const out = []
  for (const domain of cfg.domains) {
    try {
      const res = await fetch(`https://rdap.org/domain/${domain}`, { headers: { accept: 'application/rdap+json', 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(ctx.timeoutMs) })
      if (!res.ok) out.push(check('domains', 'registration', domain, 'not_checked', `RDAP answered ${res.status}`))
      else {
        const rdap = await res.json()
        const expiry = rdap.events?.find((e) => e.eventAction === 'expiration')?.eventDate ?? null
        const dnssec = rdap.secureDNS?.delegationSigned ?? null
        const days = expiry ? Math.floor((Date.parse(expiry) - ctx.now) / DAY) : null
        const status = days === null ? 'info' : days < 0 ? 'fail' : days < cfg.thresholds.domainDays ? 'warn' : 'pass'
        out.push(check('domains', 'registration', domain, status, days === null ? 'registry publishes no expiry date' : `expires in ${days} day(s)`, { expiry, dnssec, statusCodes: rdap.status ?? [] }))
      }
    } catch (e) { out.push(check('domains', 'registration', domain, 'not_checked', `RDAP: ${errText(e)}`)) }
    try {
      const caa = await resolveCaa(domain)
      const issuers = caa.filter((r) => r.issue !== undefined || r.issuewild !== undefined).map((r) => r.issue ?? `wild:${r.issuewild}`)
      out.push(check('domains', 'caa', domain, caa.length ? 'pass' : 'info', caa.length ? `CAA limits issuance to ${issuers.join(', ')}` : 'no CAA record: any CA may issue', { issuers }))
    } catch (e) {
      out.push(NO_RECORD.has(e.code) ? check('domains', 'caa', domain, 'info', 'no CAA record: any CA may issue') : check('domains', 'caa', domain, 'not_checked', errText(e)))
    }
  }
  return out
}

async function collectMail(cfg) {
  const out = []
  for (const { domain, dkimSelectors } of cfg.mailDomains) {
    const root = await txt(domain)
    if (root.error) out.push(check('mail', 'spf', domain, 'not_checked', `DNS: ${root.error}`))
    else { const spf = parseSpf(root.records); const j = judgeSpf(spf); out.push(check('mail', 'spf', domain, j.status, j.detail, spf)) }
    const dm = await txt(`_dmarc.${domain}`)
    if (dm.error) out.push(check('mail', 'dmarc', domain, 'not_checked', `DNS: ${dm.error}`))
    else { const d = parseDmarc(dm.records); const j = judgeDmarc(d); out.push(check('mail', 'dmarc', domain, j.status, j.detail, d)) }
    if (!dkimSelectors.length) out.push(check('mail', 'dkim', domain, 'not_checked', 'no dkimSelectors in the config; selectors cannot be discovered from DNS'))
    for (const selector of dkimSelectors) {
      const r = await txt(`${selector}._domainkey.${domain}`)
      if (r.error) out.push(check('mail', `dkim.${selector}`, domain, 'not_checked', `DNS: ${r.error}`))
      else { const d = parseDkim(r.records); const j = judgeDkim(d); out.push(check('mail', `dkim.${selector}`, domain, j.status, j.detail, d)) }
    }
  }
  return out
}

async function collectSecurityTxt(cfg, ctx) {
  const out = []
  for (const h of cfg.publicHosts.filter((x) => x.securityTxt)) {
    let found = null, lastNote = 'not found'
    for (const p of ['/.well-known/security.txt', '/security.txt']) {
      try {
        const r = await fetchCapped(`https://${h.host}${p}`, { timeoutMs: ctx.timeoutMs })
        if (isBotChallenge(r.status, r.headers, r.body)) { lastNote = 'a bot challenge answered instead'; continue }
        const html = /text\/html/i.test(r.headers['content-type'] ?? '') || /^\s*</.test(r.body)
        if (r.status === 200 && !html) { found = { path: p, contentType: r.headers['content-type'] ?? null, text: r.body }; break }
        lastNote = r.status === 200 ? `${p} answers with an HTML page (an app fallback route), not the file` : `${p} answered ${r.status}`
      } catch (e) { lastNote = errText(e) }
    }
    if (!found) {
      out.push(check('securityTxt', 'file', h.host, lastNote.includes('bot challenge') || /ENOTFOUND|timeout|ECONN/i.test(lastNote) ? 'not_checked' : 'warn', `no security.txt: ${lastNote}`))
      continue
    }
    const parsed = parseSecurityTxt(found.text)
    const j = judgeSecurityTxt(parsed, ctx.now, cfg.thresholds.securityTxtDays)
    const detail = found.path === '/security.txt' && j.status === 'pass' ? `${j.detail}; only at /security.txt, RFC 9116 wants /.well-known/` : j.detail
    out.push(check('securityTxt', 'file', h.host, found.path === '/security.txt' && j.status === 'pass' ? 'warn' : j.status, detail, { path: found.path, contentType: found.contentType, ...parsed }))
  }
  return out
}

async function collectWeb(cfg, ctx) {
  const out = []
  for (const { host } of cfg.publicHosts) {
    const cert = await tlsCert(host, ctx.timeoutMs)
    if (cert.error) out.push(check('web', 'tls', host, 'not_checked', `TLS: ${cert.error}`))
    else {
      const days = cert.validTo ? Math.floor((Date.parse(cert.validTo) - ctx.now) / DAY) : null
      const status = !cert.authorized || days === null || days < 7 ? 'fail' : days < cfg.thresholds.tlsDays ? 'warn' : 'pass'
      const detail = !cert.authorized ? `certificate not trusted: ${cert.authorizationError}` : `expires in ${days} day(s)${days < cfg.thresholds.tlsDays ? '; auto-renewal looks stuck' : ''}`
      out.push(check('web', 'tls', host, status, detail, cert))
    }
    try {
      const r = await fetchCapped(`http://${host}/`, { timeoutMs: ctx.timeoutMs, redirect: 'manual', maxBytes: 2048 })
      const loc = r.headers.location ?? ''
      const ok = r.status >= 300 && r.status < 400 && loc.startsWith('https://')
      out.push(check('web', 'https-redirect', host, ok ? 'pass' : 'warn', ok ? `${r.status} to https` : `http answers ${r.status}${loc ? ` to ${loc}` : ''} instead of redirecting to https`, { status: r.status, location: loc || null }))
    } catch (e) { out.push(check('web', 'https-redirect', host, 'info', `port 80: ${errText(e)}`)) }
    try {
      const r = await fetchCapped(`https://${host}/`, { timeoutMs: ctx.timeoutMs })
      const picked = Object.fromEntries(SECURITY_HEADERS.filter((k) => r.headers[k] !== undefined).map((k) => [k, r.headers[k]]))
      if (isBotChallenge(r.status, r.headers, r.body)) {
        out.push(check('web', 'headers', host, 'not_checked', `a bot challenge (${r.status}) answered and hides the real headers; check from an allowed network or the host's config`, { status: r.status, headers: picked }))
      } else {
        const j = judgeHeaders(r.headers)
        out.push(check('web', 'headers', host, j.status, j.detail, { status: r.status, finalUrl: r.url, headers: picked, server: r.headers.server ?? null }))
      }
    } catch (e) { out.push(check('web', 'headers', host, 'not_checked', errText(e))) }
  }
  return out
}

async function collectExposure(cfg, ctx) {
  const out = []
  for (const h of cfg.publicHosts) {
    for (const p of [...new Set([...EXPOSURE_PATHS, ...h.paths])]) {
      try {
        const r = await fetchCapped(`https://${h.host}${p}`, { timeoutMs: ctx.timeoutMs, redirect: 'manual', maxBytes: 16_384 })
        if (isBotChallenge(r.status, r.headers, r.body)) { out.push(check('exposure', p, h.host, 'not_checked', `bot challenge (${r.status})`)); continue }
        const c = classifyExposure(p, { status: r.status, contentType: r.headers['content-type'], body: r.body })
        const allowed = h.allowExposed.find((a) => a.path === p)
        const status = !c.exposed ? 'pass' : allowed ? 'info' : SEVERE_EXPOSURE.test(p) ? 'fail' : 'warn'
        // never the body: only what the classifier decided
        out.push(check('exposure', p, h.host, status, allowed && c.exposed ? `${c.detail}; allowed: ${allowed.why}` : c.detail, { status: r.status, contentType: r.headers['content-type'] ?? null }))
      } catch (e) { out.push(check('exposure', p, h.host, 'not_checked', errText(e))) }
    }
  }
  return out
}

async function gh(args, ctx) {
  const r = await run('gh', ['api', ...args], { timeoutMs: ctx.timeoutMs * 4 })
  if (r.error) return { error: r.error }
  if (r.code !== 0) {
    const m = /HTTP (\d{3})/.exec(r.stderr)
    return { error: r.stderr.trim().split('\n').pop()?.slice(0, 200) || `exit ${r.code}`, http: m ? Number(m[1]) : null }
  }
  try { return { data: JSON.parse(r.stdout || 'null') } } catch { return { error: 'gh printed no JSON' } }
}
const pages = async (endpoint, ctx) => {
  const r = await gh(['--paginate', '--slurp', endpoint], ctx)
  return r.error ? r : { data: r.data.flatMap((p) => (Array.isArray(p) ? p : p.items ?? p.workflow_runs ?? [p])) }
}
const ghNote = (r) => (r.http === 403 || r.http === 404 ? `${r.http}: the token lacks the scope or role for this read (${r.error})` : r.error)

async function collectGithub(cfg, ctx) {
  const out = []
  if (!cfg.github) return [check('github', 'config', 'github', 'not_checked', 'no security.github block')]
  if (!(await which('gh'))) return [check('github', 'cli', 'github', 'not_checked', 'gh is not installed')]
  const { org } = cfg.github
  let repos = cfg.github.repos
  if (org) {
    const o = await gh([`orgs/${org}`], ctx)
    if (o.error) out.push(check('github', 'org', org, 'not_checked', o.http === 404 ? `${org} is not an organisation (or not visible): org checks skipped` : ghNote(o)))
    else {
      const twoFa = o.data.two_factor_requirement_enabled
      out.push(check('github', 'org-2fa', org, twoFa === true ? 'pass' : twoFa === false ? 'fail' : 'not_checked', twoFa === true ? 'organisation requires 2FA' : twoFa === false ? 'organisation does not require 2FA' : 'only an org owner can read the 2FA requirement'))
      const members = await pages(`orgs/${org}/members?per_page=100`, ctx)
      const admins = await pages(`orgs/${org}/members?role=admin&per_page=100`, ctx)
      const no2fa = await pages(`orgs/${org}/members?filter=2fa_disabled&per_page=100`, ctx)
      if (members.error) out.push(check('github', 'members', org, 'not_checked', ghNote(members)))
      else out.push(check('github', 'members', org, 'info', `${members.data.length} member(s), ${admins.error ? '? ' : admins.data.length} owner(s)`, {
        members: members.data.map((m) => m.login).sort(), owners: admins.error ? null : admins.data.map((m) => m.login).sort(),
        without2fa: no2fa.error ? null : no2fa.data.map((m) => m.login).sort(),
      }))
      if (!no2fa.error && no2fa.data.length) out.push(check('github', 'members-2fa', org, 'fail', `${no2fa.data.length} member(s) without 2FA`, { logins: no2fa.data.map((m) => m.login).sort() }))
      const outside = await pages(`orgs/${org}/outside_collaborators?per_page=100`, ctx)
      out.push(outside.error ? check('github', 'outside-collaborators', org, 'not_checked', ghNote(outside)) : check('github', 'outside-collaborators', org, outside.data.length ? 'info' : 'pass', `${outside.data.length} outside collaborator(s)`, { logins: outside.data.map((m) => m.login).sort() }))
      if (!repos.length) {
        const all = await pages(`orgs/${org}/repos?per_page=100&type=all`, ctx)
        if (all.error) out.push(check('github', 'repos', org, 'not_checked', ghNote(all)))
        else repos = all.data.filter((r) => !r.archived).map((r) => r.full_name).sort()
      }
    }
  }
  const staleBefore = ctx.now - cfg.thresholds.staleSecurityPrDays * DAY
  for (const full of repos) {
    const r = await gh([`repos/${full}`], ctx)
    if (r.error) { out.push(check('github', 'repo', full, 'not_checked', ghNote(r))); continue }
    const repo = r.data
    const sa = repo.security_and_analysis ?? null
    const s = (k) => sa?.[k]?.status ?? null
    out.push(check('github', 'repo', full, 'info', `${repo.visibility}, default branch ${repo.default_branch}`, { visibility: repo.visibility, defaultBranch: repo.default_branch, fork: repo.fork }))
    if (!sa) out.push(check('github', 'secret-scanning', full, 'not_checked', 'security_and_analysis is only visible to repo admins'))
    else {
      const scanning = s('secret_scanning'), push = s('secret_scanning_push_protection')
      out.push(check('github', 'secret-scanning', full, scanning === 'enabled' && push === 'enabled' ? 'pass' : 'warn', `secret scanning ${scanning ?? 'unavailable'}, push protection ${push ?? 'unavailable'}`, { secretScanning: scanning, pushProtection: push, dependabotSecurityUpdates: s('dependabot_security_updates') }))
    }
    const branch = repo.default_branch
    const prot = await gh([`repos/${full}/branches/${encodeURIComponent(branch)}/protection`], ctx)
    const rules = await gh([`repos/${full}/rules/branches/${encodeURIComponent(branch)}`], ctx)
    const ruleTypes = rules.error ? null : [...new Set(rules.data.map((x) => x.type))].sort()
    const protection = prot.error ? null : {
      requiredReviews: prot.data.required_pull_request_reviews?.required_approving_review_count ?? 0,
      requiredChecks: prot.data.required_status_checks?.contexts?.length ?? 0,
      enforceAdmins: prot.data.enforce_admins?.enabled ?? false,
      allowForcePushes: prot.data.allow_force_pushes?.enabled ?? false,
      allowDeletions: prot.data.allow_deletions?.enabled ?? false,
    }
    const protectedBy = protection || ruleTypes?.some((t) => ['pull_request', 'non_fast_forward', 'deletion', 'required_status_checks'].includes(t))
    // GitHub answers 404 "Branch not protected" when there is none, and a bare 404 when the token
    // may not read classic protection (it needs admin); rulesets are readable with read access
    const unprotected = Boolean(prot.error && /Branch not protected/i.test(prot.error))
    if (!protectedBy && !unprotected) out.push(check('github', 'branch-protection', full, 'not_checked', `${rules.error ? 'rulesets unreadable; ' : 'no ruleset on the branch; '}classic protection: ${ghNote(prot)}`, { branch, rulesetRuleTypes: ruleTypes }))
    else out.push(check('github', 'branch-protection', full, protectedBy ? (protection?.allowForcePushes ? 'warn' : 'pass') : 'fail', protectedBy ? `${branch} protected${protection?.allowForcePushes ? ', but force pushes allowed' : ''}` : `${branch} has no branch protection and no ruleset`, { branch, protection, rulesetRuleTypes: ruleTypes }))
    const keys = await gh([`repos/${full}/keys`], ctx)
    out.push(keys.error ? check('github', 'deploy-keys', full, 'not_checked', ghNote(keys)) : check('github', 'deploy-keys', full, keys.data.some((k) => !k.read_only) ? 'warn' : 'info', `${keys.data.length} deploy key(s), ${keys.data.filter((k) => !k.read_only).length} with write access`, { keys: keys.data.map((k) => ({ title: k.title, readOnly: k.read_only, createdAt: k.created_at, lastUsed: k.last_used ?? null })) }))
    const collabs = await pages(`repos/${full}/collaborators?affiliation=outside&per_page=100`, ctx)
    if (!collabs.error) out.push(check('github', 'repo-outside-collaborators', full, collabs.data.length ? 'info' : 'pass', `${collabs.data.length} outside collaborator(s)`, { collaborators: collabs.data.map((c) => ({ login: c.login, role: c.role_name ?? null })) }))
    const dep = await pages(`repos/${full}/dependabot/alerts?state=open&per_page=100`, ctx)
    if (dep.error) out.push(check('github', 'dependabot-alerts', full, 'not_checked', ghNote(dep)))
    else {
      const by = {}
      for (const a of dep.data) { const sev = a.security_advisory?.severity ?? 'unknown'; by[sev] = (by[sev] ?? 0) + 1 }
      out.push(check('github', 'dependabot-alerts', full, by.critical || by.high ? 'fail' : dep.data.length ? 'warn' : 'pass', `${dep.data.length} open alert(s)`, { bySeverity: by, alerts: dep.data.map((a) => ({ number: a.number, package: a.dependency?.package?.name, ecosystem: a.dependency?.package?.ecosystem, severity: a.security_advisory?.severity, ghsa: a.security_advisory?.ghsa_id, createdAt: a.created_at })) }))
    }
    const sec = await pages(`repos/${full}/secret-scanning/alerts?state=open&per_page=100`, ctx)
    if (sec.error) out.push(check('github', 'secret-alerts', full, 'not_checked', ghNote(sec)))
    // never the secret: number, type and dates only
    else out.push(check('github', 'secret-alerts', full, sec.data.length ? 'fail' : 'pass', `${sec.data.length} open secret-scanning alert(s)`, { alerts: sec.data.map((a) => ({ number: a.number, type: a.secret_type_display_name ?? a.secret_type, createdAt: a.created_at, validity: a.validity ?? null })) }))
    const prs = await pages(`repos/${full}/pulls?state=open&per_page=100`, ctx)
    if (prs.error) out.push(check('github', 'security-prs', full, 'not_checked', ghNote(prs)))
    else {
      const label = cfg.github.securityLabel.toLowerCase()
      const security = prs.data.filter((p) => p.labels?.some((l) => l.name.toLowerCase() === label) || /\bsecurity\b|\bcve-\d|\bghsa-/i.test(p.title))
      const stale = security.filter((p) => Date.parse(p.created_at) < staleBefore)
      out.push(check('github', 'security-prs', full, stale.length ? 'warn' : 'pass', `${security.length} open security PR(s), ${stale.length} older than ${cfg.thresholds.staleSecurityPrDays} days`, { stale: stale.map((p) => ({ number: p.number, title: p.title, author: p.user?.login, createdAt: p.created_at })) }))
    }
  }
  return out
}

/** Summarises osv-scanner JSON to package, version, ids and the worst CVSS score. */
export function summarizeOsv(report, root) {
  const vulns = []
  for (const result of report?.results ?? []) {
    for (const pkg of result.packages ?? []) {
      const groups = pkg.groups?.length ? pkg.groups : (pkg.vulnerabilities ?? []).map((v) => ({ ids: [v.id] }))
      for (const g of groups) {
        vulns.push({
          package: pkg.package?.name, version: pkg.package?.version, ecosystem: pkg.package?.ecosystem,
          source: result.source?.path ? path.relative(root, result.source.path) || result.source.path : null,
          ids: g.ids ?? [], aliases: g.aliases ?? [], maxSeverity: g.max_severity ? Number(g.max_severity) : null,
        })
      }
    }
  }
  return vulns
}

async function collectDependencies(cfg, ctx) {
  if (!(await which('osv-scanner'))) return [check('dependencies', 'osv', 'repo', 'not_checked', 'osv-scanner is not installed (brew install osv-scanner, or go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest)')]
  const v = await run('osv-scanner', ['--version'], { timeoutMs: 10_000 })
  const major = Number(/version:\s*(\d+)/.exec(v.stdout)?.[1] ?? 1)
  const out = []
  for (const rel of cfg.dependencies.paths) {
    const dir = path.resolve(ctx.root, rel)
    const args = major >= 2 ? ['scan', 'source', '-r', '--format', 'json', dir] : ['--format', 'json', '-r', dir]
    const r = await run('osv-scanner', args, { cwd: ctx.root, timeoutMs: 600_000 })
    // 0: clean, 1: vulnerabilities found, 128: no packages found
    if (r.code === 128) { out.push(check('dependencies', 'osv', rel, 'not_checked', 'osv-scanner found no lockfile here')); continue }
    if (r.code !== 0 && r.code !== 1) { out.push(check('dependencies', 'osv', rel, 'not_checked', `osv-scanner exited ${r.code}${r.timedOut ? ' (timeout)' : ''}: ${redact(r.stderr.trim().split('\n').pop() ?? '')}`)); continue }
    let vulns
    try { vulns = summarizeOsv(JSON.parse(r.stdout), ctx.root) } catch { out.push(check('dependencies', 'osv', rel, 'not_checked', 'osv-scanner printed no JSON')); continue }
    const high = vulns.filter((x) => (x.maxSeverity ?? 0) >= 7).length
    out.push(check('dependencies', 'osv', rel, high ? 'fail' : vulns.length ? 'warn' : 'pass', `${vulns.length} known vulnerability group(s), ${high} at CVSS 7 or above`, { scanner: `osv-scanner ${major}`, vulns }))
  }
  return out
}

/** Gitleaks findings without the secret: rule, file, line, commit, date. */
export function summarizeGitleaks(findings) {
  return (findings ?? []).map((f) => ({ rule: f.RuleID, file: f.File, line: f.StartLine, commit: f.Commit?.slice(0, 12), date: f.Date, fingerprint: f.Fingerprint }))
}

async function collectSecrets(cfg, ctx) {
  if (!(await which('gitleaks'))) return [check('secrets', 'gitleaks', 'repo', 'not_checked', 'gitleaks is not installed (brew install gitleaks)')]
  const dir = mkdtempSync(path.join(tmpdir(), 'security-report-'))
  const reportPath = path.join(dir, 'gitleaks.json')
  const logOpts = `${cfg.secrets.ref} --since=${ctx.range.start} --until=${ctx.range.end}`
  // gitleaks scans nothing and reports no leaks for a ref that does not exist: prove the ref first
  const ref = await run('git', ['rev-parse', '--verify', '--quiet', `${cfg.secrets.ref}^{commit}`], { cwd: ctx.root, timeoutMs: 30_000 })
  if (ref.code !== 0) { rmSync(dir, { recursive: true, force: true }); return [check('secrets', 'gitleaks', 'repo', 'not_checked', `${cfg.secrets.ref} is not a commit in ${ctx.root}`)] }
  const count = await run('git', ['rev-list', '--count', cfg.secrets.ref, `--since=${ctx.range.start}`, `--until=${ctx.range.end}`], { cwd: ctx.root, timeoutMs: 60_000 })
  const commits = Number(count.stdout.trim()) || 0
  try {
    const r = await run('gitleaks', ['git', '--no-banner', '--redact', '--exit-code', '0', '--report-format', 'json', '--report-path', reportPath, '--log-opts', logOpts, '.'], { cwd: ctx.root, timeoutMs: 600_000 })
    if (r.code !== 0 || !existsSync(reportPath)) return [check('secrets', 'gitleaks', 'repo', 'not_checked', `gitleaks exited ${r.code}${r.timedOut ? ' (timeout)' : ''}: ${redact(r.stderr.trim().split('\n').pop() ?? '')}`)]
    const leaks = summarizeGitleaks(JSON.parse(readFileSync(reportPath, 'utf8') || '[]'))
    return [check('secrets', 'gitleaks', 'repo', leaks.length ? 'fail' : 'pass', `${leaks.length} finding(s) in ${commits} commit(s) of ${ctx.range.period} on ${cfg.secrets.ref}`, { commits, leaks })]
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

async function collectProviders(cfg, ctx) {
  const out = []
  for (const p of cfg.providers) {
    const r = typeof p.cmd === 'string'
      ? await run(p.cmd, [], { cwd: ctx.root, timeoutMs: p.timeoutSec * 1000, shell: true })
      : await run(p.cmd[0], p.cmd.slice(1), { cwd: ctx.root, timeoutMs: p.timeoutSec * 1000 })
    const evidence = { exitCode: r.code, ms: r.ms, timedOut: Boolean(r.timedOut), stderrTail: redact(r.stderr.trim().split('\n').slice(-5).join('\n')) || null }
    if (r.error || r.timedOut || r.code !== 0) { out.push(check('providers', p.name, p.name, 'not_checked', r.error ? `did not start: ${r.error}` : r.timedOut ? `timed out after ${p.timeoutSec}s` : `exited ${r.code}`, evidence)); continue }
    try { out.push(check('providers', p.name, p.name, 'info', 'ran', { ...evidence, output: redact(JSON.parse(r.stdout)) })) }
    catch { out.push(check('providers', p.name, p.name, 'not_checked', 'exited 0 but printed no JSON', evidence)) }
  }
  return out
}

const COLLECTORS = { domains: collectDomains, mail: collectMail, securityTxt: collectSecurityTxt, web: collectWeb, exposure: collectExposure, github: collectGithub, dependencies: collectDependencies, secrets: collectSecrets, providers: collectProviders }

// ---------------------------------------------------------------- cli

export function parseArgs(argv) {
  const opts = { period: null, config: 'agent-kit.config.json', root: '.', out: null, stdout: false, only: null, skip: [], timeoutMs: 15_000, validate: false }
  const list = (v) => v.split(',').map((s) => s.trim()).filter(Boolean)
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = () => { if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`); return argv[++i] }
    if (a === '--period') opts.period = next()
    else if (a === '--config') opts.config = next()
    else if (a === '--root') opts.root = next()
    else if (a === '--out') opts.out = next()
    else if (a === '--stdout') opts.stdout = true
    else if (a === '--only') opts.only = list(next())
    else if (a === '--skip') opts.skip = list(next())
    else if (a === '--timeout-ms') opts.timeoutMs = Number(next())
    else if (a === '--validate') opts.validate = true
    else throw new Error(`unknown argument ${a}`)
  }
  for (const g of [...(opts.only ?? []), ...opts.skip]) if (!GROUPS.includes(g)) throw new Error(`unknown group ${g} (groups: ${GROUPS.join(', ')})`)
  if (!(opts.timeoutMs > 0)) throw new Error('--timeout-ms must be a positive number')
  return opts
}

async function main() {
  let opts
  try { opts = parseArgs(process.argv.slice(2)) } catch (e) { console.error(`collect: ${e.message}`); process.exit(2) }
  const root = path.resolve(opts.root)
  const configPath = path.resolve(root, opts.config)
  let raw
  try { raw = JSON.parse(readFileSync(configPath, 'utf8')).security } catch (e) { console.error(`collect: cannot read ${configPath}: ${e.message}`); process.exit(2) }
  const { config, errors } = validateConfig(raw)
  if (errors.length) { console.error(`collect: the security block in ${opts.config} is invalid:\n${errors.map((e) => `  ${e}`).join('\n')}`); process.exit(2) }
  if (opts.validate) { console.log(`collect: security block OK (${config.publicHosts.length} public host(s), ${config.mailDomains.length} mail domain(s), ${config.providers.length} provider(s))`); return }

  let range
  try { range = periodRange(opts.period ?? currentPeriod()) } catch (e) { console.error(`collect: ${e.message}`); process.exit(2) }
  const ctx = { root, range, now: Date.now(), timeoutMs: opts.timeoutMs }
  const groups = GROUPS.filter((g) => (!opts.only || opts.only.includes(g)) && !opts.skip.includes(g))
  const checks = []
  const skipped = []
  for (const g of groups) {
    if (config.skip.includes(g)) { skipped.push({ group: g, reason: 'off in security.skip' }); continue }
    console.error(`collect: ${g}`)
    try { checks.push(...(await COLLECTORS[g](config, ctx))) } catch (e) { checks.push(check(g, 'collector', g, 'not_checked', `collector crashed: ${redact(errText(e))}`)) }
  }
  for (const g of GROUPS.filter((x) => !groups.includes(x))) skipped.push({ group: g, reason: 'left out on the command line' })

  const outPath = opts.out ? path.resolve(root, opts.out) : path.join(root, config.reportDir, 'evidence', `${range.period}.json`)
  const prevPath = path.join(path.dirname(outPath), `${range.previous}.json`)
  let previous = null
  try { previous = JSON.parse(readFileSync(prevPath, 'utf8')) } catch {}
  const counts = Object.fromEntries(['fail', 'warn', 'pass', 'info', 'not_checked'].map((s) => [s, checks.filter((c) => c.status === s).length]))
  const evidence = redact({
    kind: 'security-report-evidence', version: 1, period: range.period, range: { start: range.start, end: range.end },
    collectedAt: new Date(ctx.now).toISOString(), counts, skipped,
    previous: previous ? { period: previous.period, file: path.relative(root, prevPath), changes: statusChanges(previous, checks) } : null,
    checks,
  })
  const json = `${JSON.stringify(evidence, null, 2)}\n`
  if (opts.stdout) process.stdout.write(json)
  else {
    mkdirSync(path.dirname(outPath), { recursive: true })
    writeFileSync(outPath, json)
    console.log(`collect: ${checks.length} checks (${counts.fail} fail, ${counts.warn} warn, ${counts.not_checked} not checked) -> ${path.relative(process.cwd(), outPath)}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main()
