import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  classifyExposure,
  isBotChallenge,
  judgeDkim,
  judgeDmarc,
  judgeHeaders,
  judgeSecurityTxt,
  judgeSpf,
  parseArgs,
  parseDkim,
  parseDmarc,
  parseSecurityTxt,
  parseSpf,
  periodRange,
  redact,
  statusChanges,
  summarizeGitleaks,
  summarizeOsv,
  validateConfig,
} from '../skills/security-report/scripts/collect.mjs'

const DAY = 86_400_000
const NOW = Date.parse('2026-06-15T00:00:00Z')

describe('security-report: SPF', () => {
  it('reads includes, the all qualifier and the top-level lookups', () => {
    const spf = parseSpf([['v=spf1 include:_spf.example.com ', 'include:mail.example.net mx -all'], ['google-site-verification=abc']])
    assert.equal(spf.present, true)
    assert.deepEqual(spf.includes, ['_spf.example.com', 'mail.example.net'])
    assert.equal(spf.all, '-all')
    assert.equal(spf.topLevelLookups, 3)
    assert.equal(judgeSpf(spf).status, 'pass')
  })

  it('fails a missing record, two records and +all', () => {
    assert.equal(judgeSpf(parseSpf([['some other txt']])).status, 'fail')
    assert.equal(judgeSpf(parseSpf([['v=spf1 -all'], ['v=spf1 ~all']])).status, 'fail')
    assert.equal(judgeSpf(parseSpf([['v=spf1 +all']])).status, 'fail')
    assert.equal(parseSpf([['v=spf1 all']]).all, '+all')
  })

  it('warns on ?all, no qualifier and ptr, accepts a redirect', () => {
    assert.equal(judgeSpf(parseSpf([['v=spf1 include:a.example.com ?all']])).status, 'warn')
    assert.equal(judgeSpf(parseSpf([['v=spf1 include:a.example.com']])).status, 'warn')
    assert.equal(judgeSpf(parseSpf([['v=spf1 ptr ~all']])).status, 'warn')
    const redirected = parseSpf([['v=spf1 redirect=_spf.example.com']])
    assert.equal(redirected.redirect, '_spf.example.com')
    assert.equal(judgeSpf(redirected).status, 'pass')
  })

  it('fails more than ten lookups', () => {
    const many = Array.from({ length: 11 }, (_, i) => `include:s${i}.example.com`).join(' ')
    assert.equal(judgeSpf(parseSpf([[`v=spf1 ${many} -all`]])).status, 'fail')
  })
})

describe('security-report: DMARC', () => {
  it('parses tags and passes reject with reports', () => {
    const d = parseDmarc([['v=DMARC1; p=reject; sp=quarantine; rua=mailto:dmarc@example.com,mailto:b@example.org; adkim=s']])
    assert.equal(d.policy, 'reject')
    assert.equal(d.subdomainPolicy, 'quarantine')
    assert.deepEqual(d.rua, ['mailto:dmarc@example.com', 'mailto:b@example.org'])
    assert.equal(d.adkim, 's')
    assert.equal(d.pct, 100)
    assert.equal(judgeDmarc(d).status, 'pass')
  })

  it('fails a missing record or bad policy and warns on none, pct and sp=none', () => {
    assert.equal(judgeDmarc(parseDmarc([])).status, 'fail')
    assert.equal(judgeDmarc(parseDmarc([['v=DMARC1; p=maybe']])).status, 'fail')
    assert.match(judgeDmarc(parseDmarc([['v=DMARC1; p=none']])).detail, /no rua/)
    assert.equal(judgeDmarc(parseDmarc([['v=DMARC1; p=quarantine; pct=20; rua=mailto:d@example.com']])).status, 'warn')
    assert.equal(judgeDmarc(parseDmarc([['v=DMARC1; p=reject; sp=none; rua=mailto:d@example.com']])).status, 'warn')
  })
})

describe('security-report: DKIM', () => {
  it('estimates the key size and never returns the key', () => {
    const key2048 = 'A'.repeat(392)
    const d = parseDkim([['v=DKIM1; k=rsa; p=', key2048]])
    assert.equal(d.approxBits, 2048)
    assert.equal(JSON.stringify(d).includes(key2048), false)
    assert.equal(judgeDkim(d).status, 'pass')
    assert.equal(judgeDkim(parseDkim([[`v=DKIM1; p=${'A'.repeat(216)}`]])).status, 'warn')
    assert.equal(judgeDkim(parseDkim([['v=DKIM1; p=']])).status, 'warn')
    assert.equal(judgeDkim(parseDkim([])).status, 'fail')
  })
})

describe('security-report: security.txt', () => {
  const file = (expires) => `# comment\nContact: mailto:security@example.com\nContact: https://example.com/report\nExpires: ${expires}\nPreferred-Languages: en, de\n`

  it('parses the fields and judges Expires against the warning window', () => {
    const s = parseSecurityTxt(file(new Date(NOW + 200 * DAY).toISOString()))
    assert.equal(s.contact.length, 2)
    assert.equal(s.preferredLanguages, 'en, de')
    assert.equal(judgeSecurityTxt(s, NOW, 60).status, 'pass')
    assert.equal(judgeSecurityTxt(parseSecurityTxt(file(new Date(NOW + 30 * DAY).toISOString())), NOW, 60).status, 'warn')
    assert.equal(judgeSecurityTxt(parseSecurityTxt(file(new Date(NOW - DAY).toISOString())), NOW, 60).status, 'fail')
    assert.equal(judgeSecurityTxt(parseSecurityTxt(file('next year')), NOW, 60).status, 'fail')
    assert.equal(judgeSecurityTxt(parseSecurityTxt(file(new Date(NOW + 500 * DAY).toISOString())), NOW, 60).status, 'warn')
  })

  it('fails without Contact or Expires and reads a signed file', () => {
    assert.equal(judgeSecurityTxt(parseSecurityTxt('Expires: 2027-01-01T00:00:00Z\n'), NOW, 60).status, 'fail')
    assert.equal(judgeSecurityTxt(parseSecurityTxt('Contact: mailto:a@example.com\n'), NOW, 60).status, 'fail')
    const signed = `-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA512\n\n${file('2027-01-01T00:00:00Z')}-----BEGIN PGP SIGNATURE-----\nabc\n-----END PGP SIGNATURE-----\n`
    const s = parseSecurityTxt(signed)
    assert.equal(s.signed, true)
    assert.equal(s.contact.length, 2)
    assert.equal(s.expiresAt, '2027-01-01T00:00:00.000Z')
  })
})

describe('security-report: web', () => {
  it('judges headers and fails a missing HSTS', () => {
    const good = {
      'strict-transport-security': 'max-age=31536000; includeSubDomains; preload',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
    }
    const j = judgeHeaders(good)
    assert.equal(j.status, 'pass')
    assert.deepEqual(j.hsts, { maxAge: 31536000, includeSubDomains: true, preload: true })
    assert.equal(judgeHeaders({ ...good, 'strict-transport-security': undefined }).status, 'fail')
    assert.match(judgeHeaders({ ...good, 'strict-transport-security': 'max-age=300' }).detail, /under 180 days/)
    assert.match(judgeHeaders({ ...good, 'content-security-policy': undefined }).detail, /X-Frame-Options/)
  })

  it('recognises a bot challenge', () => {
    assert.equal(isBotChallenge(403, { 'cf-mitigated': 'challenge' }), true)
    assert.equal(isBotChallenge(403, {}, '<title>Just a moment...</title>'), true)
    assert.equal(isBotChallenge(403, {}, 'Forbidden'), false)
    assert.equal(isBotChallenge(200, {}, 'captcha'), false)
  })

  it('tells a served file from an app fallback route', () => {
    assert.equal(classifyExposure('/.env', { status: 200, contentType: 'text/plain', body: 'DATABASE_URL=x\n' }).exposed, true)
    assert.equal(classifyExposure('/.env', { status: 200, contentType: 'text/html', body: '<!doctype html><html>' }).exposed, false)
    assert.equal(classifyExposure('/.git/HEAD', { status: 200, body: 'ref: refs/heads/main\n' }).exposed, true)
    assert.equal(classifyExposure('/openapi.json', { status: 200, contentType: 'application/json', body: '{"openapi":"3.1.0"}' }).exposed, true)
    assert.equal(classifyExposure('/docs', { status: 200, contentType: 'text/html', body: '<div id="swagger-ui">' }).exposed, true)
    assert.equal(classifyExposure('/actuator', { status: 404 }).exposed, false)
    assert.equal(classifyExposure('/swagger', { status: 301 }).exposed, false)
  })
})

describe('security-report: secrets stay out', () => {
  it('redacts secret-shaped strings and secret-named fields', () => {
    // built at runtime so this file does not itself look like a leak to the public-repo guard
    const token = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123'].join('_')
    const url = ['postgres://u', 'p4ss@example.com/x'].join(':')
    const out = redact({ note: `key ${token} leaked`, Secret: 'hunter2hunter2', nested: [{ url }] })
    assert.equal(out.note, 'key [redacted] leaked')
    assert.equal(out.Secret, '[redacted]')
    assert.match(out.nested[0].url, /\[redacted\]example\.com/)
  })

  it('keeps only rule, place and commit from gitleaks', () => {
    const [f] = summarizeGitleaks([{ RuleID: 'generic-api-key', File: 'a.ts', StartLine: 3, Commit: '0123456789abcdef', Date: '2026-06-01', Secret: 'REDACTED', Match: 'x', Email: 'a@example.com', Fingerprint: '0123:a.ts:generic-api-key:3' }])
    assert.deepEqual(Object.keys(f).sort(), ['commit', 'date', 'file', 'fingerprint', 'line', 'rule'])
    assert.equal(f.commit, '0123456789ab')
  })

  it('summarises osv-scanner groups by worst score', () => {
    const vulns = summarizeOsv({ results: [{ source: { path: '/repo/pnpm-lock.yaml' }, packages: [{ package: { name: 'lib', version: '1.0.0', ecosystem: 'npm' }, groups: [{ ids: ['GHSA-xxxx'], aliases: ['CVE-2026-1'], max_severity: '7.5' }] }] }] }, '/repo')
    assert.deepEqual(vulns, [{ package: 'lib', version: '1.0.0', ecosystem: 'npm', source: 'pnpm-lock.yaml', ids: ['GHSA-xxxx'], aliases: ['CVE-2026-1'], maxSeverity: 7.5 }])
  })
})

describe('security-report: config', () => {
  const valid = {
    reportDir: 'docs/security/reports',
    domains: ['example.com'],
    mailDomains: ['example.com', { domain: 'mail.example.com', dkimSelectors: ['s1', 'google'] }],
    publicHosts: ['example.com', { host: 'api.example.com', paths: ['/graphql'], allowExposed: [{ path: '/docs', why: 'public API reference' }] }],
    github: { org: 'example-org', repos: ['example-org/app'] },
    providers: [{ name: 'db-advisor', cmd: 'node scripts/db-advisor.mjs --json', timeoutSec: 60 }],
    skip: ['secrets'],
    thresholds: { tlsDays: 14 },
  }

  it('accepts a full block and fills defaults', () => {
    const { config, errors } = validateConfig(valid)
    assert.deepEqual(errors, [])
    assert.deepEqual(config.mailDomains[0], { domain: 'example.com', dkimSelectors: [] })
    assert.equal(config.publicHosts[0].securityTxt, true)
    assert.equal(config.github.securityLabel, 'security')
    assert.equal(config.thresholds.tlsDays, 14)
    assert.equal(config.thresholds.securityTxtDays, 60)
    assert.deepEqual(config.dependencies.paths, ['.'])
  })

  it('refuses typos, schemes, secrets and an unjustified allowance', () => {
    const { errors } = validateConfig({
      ...valid,
      publicHost: [],
      publicHosts: ['https://example.com', { host: 'a.example.com', allowExposed: [{ path: '/docs' }] }],
      providers: [{ name: 'x', cmd: 'run', token: 'abc' }, { name: 'x', cmd: [] }],
      skip: ['everything'],
      thresholds: { tlsDays: -1, nope: 3 },
    })
    const all = errors.join('\n')
    assert.match(all, /unknown key "publicHost"/)
    assert.match(all, /not a bare lower-case host/)
    assert.match(all, /the why is required/)
    assert.match(all, /a secret never goes in the config/)
    assert.match(all, /name "x" twice/)
    assert.match(all, /cmd: a shell command/)
    assert.match(all, /security\.skip/)
    assert.match(all, /tlsDays: a positive/)
    assert.match(all, /unknown key "nope"/)
  })

  it('needs the block and a github target', () => {
    assert.match(validateConfig(undefined).errors[0], /missing/)
    assert.match(validateConfig({ github: {} }).errors.join('\n'), /needs org, repos or both/)
  })
})

describe('security-report: period and delta', () => {
  it('turns YYYY-MM into a UTC range and the month before', () => {
    assert.deepEqual(periodRange('2026-01'), { period: '2026-01', start: '2026-01-01T00:00:00.000Z', end: '2026-02-01T00:00:00.000Z', previous: '2025-12' })
    assert.throws(() => periodRange('2026-13'))
  })

  it('lists status changes by check id, both directions', () => {
    const prev = { checks: [{ id: 'mail.dmarc:example.com', status: 'warn' }, { id: 'web.tls:old.example.com', status: 'pass' }] }
    const cur = [{ id: 'mail.dmarc:example.com', status: 'pass' }, { id: 'web.tls:new.example.com', status: 'pass' }]
    assert.deepEqual(statusChanges(prev, cur), [
      { id: 'mail.dmarc:example.com', from: 'warn', to: 'pass' },
      { id: 'web.tls:new.example.com', from: 'absent', to: 'pass' },
      { id: 'web.tls:old.example.com', from: 'pass', to: 'absent' },
    ])
    assert.equal(statusChanges(null, cur), null)
  })

  it('parses the command line and refuses unknown groups', () => {
    assert.deepEqual(parseArgs(['--period', '2026-05', '--only', 'mail,web']).only, ['mail', 'web'])
    assert.throws(() => parseArgs(['--skip', 'dns']), /unknown group/)
    assert.throws(() => parseArgs(['--bogus']), /unknown argument/)
  })
})

describe('security-report: skill', () => {
  it('names the collector, the rules and the references it ships', () => {
    const skill = readFileSync(new URL('../skills/security-report/SKILL.md', import.meta.url), 'utf8')
    assert.match(skill, /^---\nname: security-report\n/)
    for (const ref of ['references/config.md', 'references/report-format.md', 'references/scheduling-and-evidence.md', 'scripts/collect.mjs']) {
      assert.match(skill, new RegExp(ref.replace('.', '\\.')))
      readFileSync(new URL(`../skills/security-report/${ref}`, import.meta.url))
    }
    assert.match(skill, /not checked/i)
    assert.match(skill, /never claims compliance/i)
  })
})
