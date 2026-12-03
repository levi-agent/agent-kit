# Configuration

Two places, both in the consuming repo. The config is what the collector reads; the doc is what
the agent reads. When they disagree, the config decides what is collected and the report says
that they disagree.

## `security` block in `agent-kit.config.json`

```json
"security": {
  "reportDir": "docs/security/reports",
  "domains": ["example.com"],
  "mailDomains": [
    "example.org",
    { "domain": "example.com", "dkimSelectors": ["google", "s1"] }
  ],
  "publicHosts": [
    "example.com",
    { "host": "app.example.com" },
    {
      "host": "api.example.com",
      "securityTxt": false,
      "paths": ["/graphql"],
      "allowExposed": [{ "path": "/docs", "why": "the public API reference" }]
    }
  ],
  "github": { "org": "example-org", "repos": ["example-org/app"], "securityLabel": "security" },
  "dependencies": { "paths": ["."] },
  "secrets": { "ref": "origin/main" },
  "providers": [
    { "name": "db-advisor", "cmd": "node scripts/db-security-advisor.mjs --json", "timeoutSec": 120 },
    { "name": "hosting-domains", "cmd": ["./scripts/public-domains.sh"], "timeoutSec": 60 }
  ],
  "skip": [],
  "thresholds": { "tlsDays": 21, "securityTxtDays": 60, "domainDays": 60, "staleSecurityPrDays": 14 }
}
```

| Key | Type | Default | Read by |
|---|---|---|---|
| `reportDir` | repo-relative path | `docs/security/reports` | where `YYYY-MM.md` and `evidence/YYYY-MM.json` go |
| `domains` | host names | `[]` | `domains`: registry expiry and DNSSEC over RDAP, CAA |
| `mailDomains` | host name, or `{ domain, dkimSelectors }` | `[]` | `mail`: SPF, DMARC, one DKIM check per selector (selectors cannot be discovered, so list each sending service's) |
| `publicHosts` | host name, or `{ host, securityTxt, paths, allowExposed }` | `[]` | `securityTxt` (unless `securityTxt: false`), `web`, `exposure` (`paths` adds to the fixed list) |
| `allowExposed` | `[{ path, why }]` | `[]` | an exposure that is intended (public API docs) is `info`, not a finding; the `why` is required |
| `github.org` | org or user login | none | org 2FA, owners, members, outside collaborators; every non-archived repo when `repos` is empty |
| `github.repos` | `owner/name` | org's repos | per-repo checks |
| `github.securityLabel` | label | `security` | security PRs; also the ticket label unless the repo doc names another |
| `dependencies.paths` | repo-relative paths | `["."]` | where osv-scanner looks for lockfiles, recursively |
| `secrets.ref` | git ref | `HEAD` | the history gitleaks reads for the period; use the default branch |
| `providers` | `[{ name, cmd, timeoutSec }]` | `[]` | a command (string through the shell, or argv) that prints one JSON value; exit 0 is required |
| `skip` | group names | `[]` | groups that are off; they appear in the evidence as skipped, and in the report |
| `thresholds` | days | as above | warning windows |

Rules the validator enforces: host names are bare and lower-case (no scheme, port or path), unknown
keys are refused (a typo is an error, not a silently skipped check), and a key named `token`, `key`,
`secret`, `password` or `apiKey` with a string value is refused anywhere in the block: a provider
command reads its own credentials from its environment.

**Providers** are how a repo adds what only it can see: its database's security advisor, its
hosting provider's list of public domains (to spot a host missing from `publicHosts`), its auth
provider's MFA settings, a WAF's rule state. The command must be read-only. The collector records
the exit code, the duration, the last stderr lines and the parsed JSON, redacted; anything else is
`not_checked`. Redaction replaces secret-shaped strings (provider keys, tokens, JWTs, private keys,
passwords in URLs) and the string value of any field named `secret`, `token`, `password`,
`private_key`, `api_key`, `access_key`, `client_secret`, `match` or `value`; name a provider's
fields so that nothing it needs to report is called one of those.

## `docs/agent-kit/security-report.md`

Prose for the agent, with these headings. A heading with nothing to say says "none".

```markdown
# Security report: <repo>

## Scope
Products and environments covered, and what is out of scope (staging, a partner's system).

## Providers
One line per provider that holds production data or access (hosting, DNS, mail, database, auth,
payments, source control): what it is used for, where its security settings live, and which of its
controls only a person can check (dashboard MFA, audit log retention).

## Security doc
Path to the repo's security doc. Its open follow-ups and accepted risks (with dates) are read
every month.

## Reports
Where reports land if not in `reportDir`, how they are committed (PR or direct), and who signs
the access review.

## Tickets
Tracker, team or project, label, and how to search and file (CLI or MCP tool). Whether Low
findings get tickets.

## Checks off
Each group or check that is off, and why (no mail sent from the domain, a scanner that cannot run
here). The report repeats this list.
```
