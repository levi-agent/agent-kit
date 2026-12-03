# Decision memo: what the owner reads

The owner is owner, CEO and CTO in one person, with little time and attention a day. He reads on a phone,
between other work. At the two points where he is in the loop, the spec before the build
([`spec-review.md`](spec-review.md), step A) and the result before it ships
([`result-review.md`](result-review.md), step B), he gets a **decision memo**, not a spec. The OpenSpec change
stays the agents' working document; he never has to open it.

> "Would you give a CTO or CEO a detailed spec to approve? Probably not. You would extract the main decisions
> that need to be made and the main points that are relevant for the customer, the company and the
> architecture, and give them those to decide on. I don't care about the technical detail as long as we have
> technical guardrails." (the owner, 2026-11-30)

## 1. The form

The same for both steps. The templates: [`templates/spec-brief.md`](../templates/spec-brief.md) (A) and
[`templates/result-pitch.md`](../templates/result-pitch.md) (B).

**The summary**, at most **300 words**, readable in under two minutes:

| Section | It holds |
|---|---|
| `## Ask` | One line, at most 35 words. A: "Approve X, with the decisions below." B: "Ship it", "Hold" or "Ship with a cut", and the one reason |
| `## What it earns` | For the customer, in their words; for the company (the number it should move, the cost it ends); why now |
| `## Decide` | Each decision he must make, numbered: the question in plain words, **Recommended:** an option and why, the option left out (**Or:** …), and **One-way door** or **Two-way door** with why. When the ask is the only decision: "Nothing to decide." |
| `## Cost and risk` | Cost in numbers: agent days and PRs, money a month, his minutes. What it adds that we keep, and what is not built (the no-gos). The worst case and how to undo it. B: "Built as approved: yes", or the difference that matters |
| `## If you say nothing` | What happens when he does not answer, and what waiting costs |

Then **a hard stop**: a line `---`. He can stop reading there.

**Below the stop**:

| Section | It holds |
|---|---|
| `## Decided for you (veto any)` | Every decision the agent took because it is reversible and inside the guardrails, one line each (at most 30 words) with its undo. He vetoes, he does not read |
| `## See it` | A: the design artifacts and the recommended variant, or `No screen changes.`. B: the video and screenshots of the real app |
| `## Distribution` | B only: the reuse and its drafts |
| `## Detail` | Optional. Where the technical detail is (the change, a report page), as links |

Rules for the writing:

- Answer first: the ask and the recommendation come before any reason. Each section opens with its strongest
  fact.
- His words, not the code's: no file paths, commands, code, function or column names above the
  decisions; in the rest of the summary only what he needs to decide. Technical detail sits behind a link.
- One recommendation, not a menu: each option left out gets one line saying what it would cost.
- Numbers: "1 agent day, $0 a month, 5 of your minutes" beats "low effort".
- Run the `unslop` skill on it (no em dashes, specifics first).

## 2. Doors: what he decides and what the agent decides

A decision is a **one-way door** when it cannot be taken back inside the guardrails of §3. It is his, and goes
under Decide:

- money: a price, a plan, a paywall, a paid service or subscription;
- data: a migration that rewrites or drops data, a deletion, anything in a careful-tier app;
- security: secrets, permissions, OAuth scopes, who can see what;
- a public promise: a public API, MCP tool, webhook, URL or domain that others rely on; a launch; terms and
  privacy;
- architecture we keep: a new service, a new runtime dependency, a new platform or language;
- the brand: anything posted, mailed or shown in the owner's or a product's name outside the product.

Everything else is a **two-way door**: a revert, a flag or the next PR undoes it. The agent decides it,
says so in one line under Decided for you, and moves on. A two-way door goes under Decide only when it
changes what a customer gets in a way he would want to choose (two design directions, a feature cut).

When in doubt, it is one-way. A wrong "two-way" costs more than a question he answers in ten seconds.

## 3. The guardrails that let him skip the detail

What already checks the work so that he does not have to read it:

| Guardrail | What it catches | Where |
|---|---|---|
| CI and the repo's gates | broken builds, failing tests, lint, types | every PR; `pnpm gates` (Maelstrom), `scripts/gates.sh` (the kit) |
| The board's reviewer | bugs, missing tests, a PR that does not do what its task says | every board task, before ready to approve |
| The merge gate | an agent merging production data structure, prices and payments, a first public launch; a review or an approve in his name | `hooks/merge-gate.sh` |
| CODEOWNERS and the new-dependency check | a careful path (customer data, the vault, Stripe, the gate's own files) or a new runtime dependency merging without his approval on GitHub | the repo's `CODEOWNERS`, Maelstrom's `docs/merge-gate.md` |
| Data safety | missing row-level security, open grants, unsafe cascades, migrations by hand; lost data | `pnpm data-safety` in CI, the `data-schema` skill, the production-database hook, nightly backups with a monthly restore test (Maelstrom's `docs/data-safety.md`, `docs/backups.md`) |
| Risk tiers | careful apps (real customer data, payments) held to approval; early apps free to break | Maelstrom's `ops/tiers.json` |
| The result review | a result that does not work on screen | the video and screenshots of the real app, step B |
| The brief and pitch check | a memo with no recommendation, too long, technical detail on top, a missing link | `agent-kit review check` (§4) |
| Brand accounts only | a post in his own name | `result-review.md` §4, the `distribution-reuse` skill |

**Gaps**, where a guardrail is missing and he would still have to read detail today. Until each has a
guardrail, the memo names it as a one-way door:

1. **Running cost.** Nothing checks money a month: a new paid API, a SaaS plan, model spend. The
   new-dependency check sees packages, not bills.
2. **Public contracts in early apps.** An API, MCP tool, webhook or URL that outside users or agents call may
   break freely in the early tier; no contract test or deprecation check stops it.
3. **New secrets and scopes.** A new integration's token, OAuth scope or permission outside the vault's paths
   reaches no gate.
4. **Outward actions besides posts.** Mail to users, notifications, account changes on a platform (an account
   type, a profile) have no common gate; only brand posts wait for his approve.
5. **Built as approved.** The board's reviewer checks the code, not whether the build stayed inside the
   approved memo. The pitch's "Built as approved" line is the agent's own word.
6. **The door call itself.** Whether a decision is one-way is the agent's judgment. The check only notes the
   obvious words (price, migration, secret, a new service, a platform account, a public profile, a paid plan)
   under Decided for you or in a decision called two-way.
7. **No log of the agent's decisions.** Decided for you lives in a closing note; after the merge nothing
   collects it, so a later agent cannot see what was decided and why.

## 3a. Owner-gated PRs

A third point puts him in the loop: a PR that waits for **his approval on GitHub**, because it changes a CODEOWNERS
path of his, adds a runtime dependency, or sits in a repo that needs his review (the merge gate,
`docs/merge-gate.md`). That holds for a fix too, with no spec and no screen change. Such a PR gets the same
memo, **at the top of its body**, above everything else:

- The five summary sections and the hard stop of §1, at most 300 words. They carry the gate reviewer's three
  sentences: what changes (Ask, What it earns), what could go wrong and how to undo it (Cost and risk).
- Below the stop: the PR's own `## Benefit` and `## Review focus` (the `pr` skill), then the detail.
- On the work board the closing note becomes the top of the PR body, so the memo goes at the top of the closing
  note, whatever the note's kind; a result pitch already is one.
- Check it with `agent-kit review check <file> --kind pr` (or the `pr` skill's
  `pr-body-check.mjs <body.md> --owner-gated` in a repo without the kit).

The Waiting-for-you pane shows that memo first on the PR's row, above its link. With no memo it shows the gate
reviewer's sentences; with neither it says `No memo: ask the CEO.`, so a missing memo is seen, not guessed at.

## 3b. Anything else: "Needs you"

When an agent needs him for anything the gates do not show (a rule that wants his approval on GitHub, a key, a
login, a yes on money), its report, closing note or PR body says so in a paragraph that **opens with
`Needs you:`** and the one thing to do, first sentence first ("Needs you: approve this PR on GitHub so the YouTube
rows can post."). A heading `## Needs you` (or his name) with a list below it works too. The Waiting-for-you pane
lists every such task and PR with that sentence as its reason, and every task blocked on a question to him; one
"Needs you" further down a note is enough, but the top is where he reads it.

**The ask line.** When a task stops on him (`herdr-projects report <id> --state blocked --kind question|permission|auth
--msg …`, Orca's `--comment "Needs you: …"`, a You: task's `Ask:` line), that one line is what his Human in the loop
card shows as "You: …", so it is the thing he does, in this shape:

```text
<minutes> min: <verb> <what>
```

`5 min: raise the wavedance License Keys activation limit to 5 on sandbox.polar.sh (org cbiering)`,
`3 min: request indexing for 4 wave.dance pages`. Verb first, one action, where to do it; the steps and the
links go in the description or the note (the card's Open button is the description's first link). No agent
talk in it: not "Parked", not "needs the owner's login", not "see closing note", not what you tried.

```markdown
## Ask
Approve: the merge gate keeps your approval when main is merged into a waiting PR.

## What it earns
You approve a PR once, not again after every merge of main.

## Decide
Nothing to decide.

## Cost and risk
1 agent hour, $0 a month. Risk: an approval kept across a merge that changed the PR's lines; the check refuses
that case. Undo: revert the PR.

## If you say nothing
It waits; every main merge asks you to approve again.

---

## Benefit
…
```

## 4. The check

```bash
node vendor/agent-kit/bin/agent-kit.mjs review check <closing-note.md> --kind spec   # or --kind result
```

`--kind pr` checks an owner-gated PR's memo (§3a): no title line needed, the ask says approve, hold or merge, and
Cost and risk says how to undo it. For all kinds, it fails (exit 1) when a summary section is missing or empty, when there is no hard stop, when the summary
is over 300 words or the ask over 35, when a decision has no recommendation or no door, when Cost and risk
has no number (B: no undo), when the summary's sections are out of order or below the stop, when a technical
detail (code, a path, a command, an identifier) stands above the decisions, when a one-way door is under
Decided for you, and on the links and placeholders the rules name. It notes a technical detail lower in the
summary, a decision with no option left out, a long line under Decided for you, a line there that sounds like
a one-way door, and a decision called two-way that names a one-way kind (a platform account, a public profile,
a paid plan). Above the decisions means the title and every line before `## Decide`, whatever its section.
Product names such as iPhone, iOS or macOS are words, not detail. It prints the summary's word count.

The review list and the Waiting-for-you pane show the summary first (a design brief's too, when it has a
hard stop), above the links; Plannotator opens with
it, then the stop, then the rest. Outside the board, `agent-kit plan-review openspec/changes/<name>` needs the
change's `brief.md` in this form and refuses it when the check fails.

## Where it comes from

| What the memo does | Where it comes from |
|---|---|
| The answer first, then the support | BLUF in the US Army's writing standard (AR 25-50); Barbara Minto's pyramid principle |
| One-way and two-way doors; reversible decisions made fast by those close to them | Jeff Bezos, 2015 letter to shareholders (Type 1 and Type 2 decisions); 2016 (decide with about 70% of the information, disagree and commit) |
| The customer first, in plain words | Amazon's PR/FAQ (Working Backwards) |
| One recommendation, one decider | Bain's RAPID, Atlassian's DACI |
| Cost as an appetite, the no-gos named | Basecamp's Shape Up pitch |
| What we give up, and a status | Michael Nygard's architecture decision records |
| Short: the key decisions only | Linear: specs are "concise (1-2 pages) outlining our key product and technical decisions" |

Sources: aboutamazon.com 2016 and 2017 letters; the 2015 letter on sec.gov; workingbackwards.com (PR/FAQ);
hbr.org/2016/11/how-to-write-email-with-military-precision; barbaraminto.com;
cognitect.com/blog/2011/11/15/documenting-architecture-decisions; bain.com/insights/rapid-decision-making;
atlassian.com/team-playbook/plays/daci; basecamp.com/shapeup/1.5-chapter-06;
linear.app/now/how-we-run-projects-at-linear.
