# Report format

Same sections in the same order every month, so two reports diff cleanly. Dates are ISO, times
UTC. Every finding cites a check id from the evidence file, or names the provider or doc it came
from.

```markdown
# Security report YYYY-MM

Evidence: `evidence/YYYY-MM.json`, collected <collectedAt>. Records controls and evidence for this
period; it is not a compliance attestation.

**Verdict:** <one sentence: N High, N Medium; the most important change since last month.>

## Delta since <previous period>
- **New:** <finding key>: <one line>
- **Fixed:** <finding key>: <one line, with the check that now passes>
- **Still open:** <finding key>: open since <period>, <ticket>
- **Worse:** <finding key>: <what grew>
- **Accepted risks:** <key>: accepted <date> in <security doc>, unchanged

## Findings
| Key | Severity | Finding | Evidence | Fix | Owner | Ticket |
|---|---|---|---|---|---|---|
| dmarc-policy | Medium | DMARC only reports on example.com | `mail.dmarc:example.com` p=none | raise to `p=quarantine`, then `reject` after a clean month of reports | human (DNS) | ABC-12 |

## Human to-dos
- [ ] <action>, at <dashboard or record>, for <finding key>

## Access review
Prepared <date> from `github.*` checks. Reviewed by: <name, date> | prepared, not reviewed.

| | Now | Change since last month |
|---|---|---|
| Org owners | <logins> | <added, removed> |
| Members | <count> | <added, removed> |
| Members without 2FA | <logins or none> | |
| Outside collaborators | <login: repo (role)> | |
| Deploy keys | <repo: title, read-only or write, last used> | |

## Not checked
| Check | Reason | To make it checkable |
|---|---|---|
| `github.secret-alerts:example-org/app` | token lacks the scope | run with a token that has `security_events` |

## Checks off
<from the repo doc, one line each with the reason>

<!-- security-report-data: {"period":"YYYY-MM","findings":[{"key":"dmarc-policy","severity":"Medium","checks":["mail.dmarc:example.com"],"ticket":"ABC-12","since":"YYYY-MM"}]} -->
```

The last line is next month's memory: the delta is computed from it and from the evidence file's
`previous.changes`. Keep it one line, valid JSON, and only the keys above. A key never changes
once used; a finding that is fixed and comes back keeps its key and its first `since`.
