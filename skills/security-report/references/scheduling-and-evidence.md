# Scheduling and audit evidence

## Running it monthly

Run on the first working day of the month for the month that just ended (`--period` set
explicitly), from a clean checkout of the default branch, on a machine whose `gh` token can read
the org (`read:org`, plus admin on the repos for protection, deploy keys and alerts) and with
`osv-scanner` and `gitleaks` installed. Anything missing shows up as not checked, which is the
point: the run is honest about what it saw.

A headless run with Claude Code, from cron or a launchd job:

```bash
#!/bin/sh
# monthly-security-report.sh: run from a dedicated checkout, never a working copy with local edits
set -eu
cd "$HOME/src/<repo>-security"
git fetch --quiet origin && git checkout --quiet --detach origin/HEAD
PERIOD=$(date -u -v-1m +%Y-%m 2>/dev/null || date -u -d 'last month' +%Y-%m)
claude -p "Use the security-report skill for period $PERIOD. Open one PR with the report." \
  --permission-mode acceptEdits \
  --allowedTools "Bash(node:*) Bash(gh:*) Bash(git:*) Bash(osv-scanner:*) Bash(gitleaks:*) Read Write Edit" \
  >> "$HOME/Library/Logs/security-report.log" 2>&1
```

cron (09:17 UTC on the 2nd of each month):

```cron
17 9 2 * * /path/to/monthly-security-report.sh
```

launchd: a `~/Library/LaunchAgents/<label>.plist` with `ProgramArguments` set to the script and
`StartCalendarInterval` `{ Day: 2, Hour: 9, Minute: 17 }`; `launchctl bootstrap gui/$(id -u) <plist>`.
launchd runs a missed job when the Mac wakes; cron does not.

Give the job its PATH explicitly (Homebrew's bin for `gh`, `node`, the scanners). Keep its
credentials in the user's keychain or the CLI's own login, never in the script. Allow only the
tools the run needs; it never needs a network write beyond the PR and the tickets.

## As audit evidence

SOC 2 (CC6.1 to CC6.3 logical access, CC7.1 vulnerability detection, CC8.1 change management) and
ISO/IEC 27001:2022 Annex A (5.15 to 5.18 access control and access rights, 8.8 technical
vulnerabilities, 8.9 configuration management, 8.24 use of cryptography)
ask for a control that runs on a schedule and leaves evidence. This report gives an auditor:

- **Frequency and completeness:** one dated report per month, committed to version control, with
  the raw evidence file beside it. A missing month is visible.
- **Access review:** the access-review table lists who has admin and outside access each month,
  and what changed. It becomes review evidence once a named person signs it (in the report or the
  PR approval); until then it says "prepared, not reviewed".
- **Detection to remediation:** each finding carries a ticket; the delta shows when it closed.
- **Honest gaps:** not-checked items and checks that are off are listed with reasons.

What it is not: a penetration test, a risk assessment, a policy, or an attestation. An auditor
samples the control; they decide whether it operated effectively. The report never says the
organisation is compliant, and the agent does not write that in a PR, ticket or summary either.

Keep reports and evidence files for at least the audit window (SOC 2 Type II: the observation
period, usually 12 months; ISO 27001: the certification cycle, 3 years).
