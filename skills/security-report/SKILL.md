---
name: security-report
description: >-
  Monthly security posture report for a small SaaS team: a script collects evidence (mail auth, security.txt, TLS, headers, exposed paths, GitHub access, vulnerable dependencies, leaked secrets, provider checks), the agent writes a findings report with a delta against last month and files tickets for new root causes. Use for the monthly security report, a posture check, an access review, or SOC 2 / ISO 27001 evidence.
---

# Security report

Read the repo's `AGENTS.md` and `docs/agent-kit/security-report.md` first; they win where they
differ from this skill. The repo doc names the hosts, the providers, the security doc and its open
follow-ups, the ticket tracker, and which checks are off. The machine-readable half is the
`security` block of `agent-kit.config.json`. Both are described in `references/config.md`.

One report per month, `<reportDir>/YYYY-MM.md`, built the same way every month so two reports
compare line by line. Evidence first: a script gathers it, the agent judges it, and every row of the
report points at a check in the evidence file.

## Hard rules

- **Read-only against production.** DNS lookups, TLS handshakes, plain GET/HEAD of public pages,
  `gh api` reads, and the repo's own read-only provider commands. Never a write, a setting
  change, a login, or a "quick fix" in a dashboard. Fixes go through code review or the owner.
- **No attack traffic.** No port scans, fuzzing, credential tries, injection payloads, or load.
  The exposure check fetches a fixed short list of paths once each.
- **No secret values.** Not in the evidence, the report, a ticket, or the terminal. Name the
  secret, its file and commit, never its value. The collector redacts secret-shaped strings; when
  you quote anything else, you check it too.
- **Not checked is a result.** A check that could not run (missing tool, missing scope, bot
  challenge, timeout) is reported as **not checked** with the reason, and its fix is to make it
  checkable. It is never folded into a pass.
- **The report never claims compliance.** It records controls and evidence for a period. "SOC 2
  compliant", "ISO certified", "secure" are an auditor's words, not this report's.

## 1. Collect (no judging yet)

```bash
node <security-report>/scripts/collect.mjs --period YYYY-MM   # default: the current month, UTC
```

It validates the `security` block first (`--validate` does only that; exit 2 on a bad block),
then writes `<reportDir>/evidence/YYYY-MM.json`. Groups, each skippable with `--skip` or
`security.skip`: `domains` (registry expiry, DNSSEC, CAA), `mail` (SPF, DMARC, each configured DKIM
selector), `securityTxt` (RFC 9116 Contact and Expires, warns under 60 days), `web` (TLS expiry,
http to https, HSTS/CSP/X-Frame-Options/X-Content-Type-Options/Referrer-Policy; a bot challenge
that hides them is not checked), `exposure` (`/docs`, `/redoc`, `/openapi.json`, `/swagger`,
`/.env`, `/.git/HEAD`, `/actuator`, `/server-status`, judged by content, so an app's 200 fallback
page is not a finding), `github` (org 2FA, owners, members, outside collaborators, deploy keys,
visibility, branch protection and rulesets, secret scanning and push protection, Dependabot and
secret-scanning alerts as counts, security PRs older than 14 days), `dependencies` (osv-scanner
over the lockfiles), `secrets` (gitleaks over the period's commits), `providers` (the repo's own
commands that print JSON, run with a timeout).

Every check is `{ id, group, target, status, detail, evidence }`, status `pass`, `warn`, `fail`,
`info` or `not_checked`. The id (`mail.dmarc:example.com`) is stable across months. When last
month's evidence file exists, `previous.changes` lists every status that moved.

A `not_checked` for a missing tool or scope is worth one try to fix before judging: install the
scanner, `gh auth refresh -s read:org`, run from a network the WAF allows. If it still cannot run,
it goes into the report as not checked.

## 2. Read what is already known

- The repo's security doc (path in the repo doc): its open follow-ups and accepted risks.
- Last month's report, especially its `security-report-data` line (`references/report-format.md`).
- Open and closed tickets with the configured label, so nothing is filed twice.

## 3. Judge and write the report

Write `<reportDir>/YYYY-MM.md` from `references/report-format.md`:

1. **Verdict line**: one sentence, with the count of High and Medium findings and what changed.
2. **Delta against last month**: new, fixed, still open, worse. Key on the check id; a finding
   with no check (from a provider or the security doc) keys on a short slug you keep stable.
3. **Findings**: one row per root cause, not per check. Three hosts missing HSTS from one shared
   config is one finding. Severity:
   - **High**: exploitable now or exposing data or access: a served `.env` or `.git`, an open
     secret-scanning alert or a gitleaks hit not yet rotated, org without 2FA, a member without 2FA,
     an expired certificate or `security.txt`, a CVSS 7+ dependency on a reachable path,
     DMARC missing on a domain that sends mail.
   - **Medium**: weakens a control: DMARC `p=none` or `pct<100`, SPF `?all` or no all, no branch
     protection on the default branch, a write deploy key nobody can explain, missing HSTS or CSP
     on an app host, a stale security PR, a certificate under the threshold, a provider finding the
     repo doc marks as such.
   - **Low**: hygiene: missing `Referrer-Policy`, CAA absent, a 1024-bit DKIM key on a retired
     selector, `security.txt` only at the legacy path.
   Each row has its evidence (check id and the fact), the fix, and the owner: **code** (a PR can
   fix it) or **human** (DNS, a dashboard setting, MFA, a contract).
4. **Human to-dos**: the human-owned fixes as a checklist with where to click or which record to set.
5. **Access review**: org owners, members, members without 2FA, outside collaborators per repo,
   deploy keys, and what changed since last month. State who reviewed it and when once a person
   signs it off; until then it is "prepared, not reviewed".
6. **Not checked**: every not-checked check with its reason and what would make it checkable.

Accepted risks from the security doc stay out of the findings table and go in one line each
under the delta, with the date they were accepted. An accepted risk whose evidence got worse is a
finding again.

## 4. File tickets

One ticket per **new** root cause at **Medium or above**, in the tracker, team and label the repo doc
names. Before filing, search open **and closed** tickets with that label for the finding's key (it
goes in the ticket body as `security-report-key: <key>`):

- open ticket found: do not file. If the finding got worse (severity up, more hosts), comment
  with the new evidence.
- closed ticket found and the finding is back: reopen it (or file a new one that links it, if the
  tracker cannot reopen) and say it regressed.
- none: file it. Title as the fix, body with the evidence, the check ids, the key, the owner.

Write the ticket ids into the findings table. Low findings and human to-dos go in the report only,
unless the repo doc says otherwise.

## 5. Close

Commit the report and its evidence file the way the repo ships docs (`dev-loop`, or straight to
the default branch if the repo doc allows it for reports). Never commit a file the collector did
not redact. Scheduling the run (launchd, cron, a headless `claude -p`) and using the report as
audit evidence: `references/scheduling-and-evidence.md`.

## References

- `references/config.md`: the `security` block and the repo doc's headings.
- `references/report-format.md`: the report skeleton and its machine line.
- `references/scheduling-and-evidence.md`: running it monthly, and what an auditor can use.
- `scripts/collect.mjs`: the collector (tests in the kit's `test/security-report.test.mjs`).
