# Orca repository dispatch

Status: Owner-approved on 2026-10-12 and amended on 2026-10-26 under [ADR 0089](../adr/0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md); the [order from Gate 0 to Wave 1](#from-gate-0-to-wave-1) follows the Owner's instructions of 2026-12-14 and 2026-12-15. This is the single current owner of repository-development dispatch (both manual per-Issue dispatch by the Owner and Orca wave dispatch), test-gated repair and integration. It does not define AI7 product Tasks or grant manuscript publication authority.

## Session precedence

These dispatch modes, model recommendations, branch names and verification sequences are defaults. Owner startup/session instructions and an authorized Commander dispatch apply immediately, including custom models, branch targets, serial/parallel delivery and verification scope; no exemption, receipt or rulebook revision is needed. Wave 23 follows [#1279](https://github.com/zhouy1017/ai7-harness/issues/1279) and its assigned Issues. Keep one active writer per slice and respect the session's merge owner.

<a id="gate-0-precondition-for-business-work"></a>

## From Gate 0 to Wave 1

The Owner approved the redesign and its four-layer verification on 2026-12-14, and set the present order on 2026-12-15 (12:00, 12:50 and 12:51 UTC). That order replaces the earlier rule that product work waits for proof of every [#1831](https://github.com/zhouy1017/ai7-harness/issues/1831) exit item. This section owns what may be dispatched, the [development plan](../development/development-plan.md) owns the sequence, and [CI and test boundaries](ci-test-boundaries.md) holds the only trigger table.

- **Gate 0 is closed.** The front stage takes no further work. Stop diagnosing the old tests, the old Gate and old desktop timing. Known failures and unrun items stay on record as history. They are not passes, and they do not hold new work.
- **Governance first.** The governance, design, ADR and plan documents merge into `dev` first, together with the tools already on `codex/integration-bc-g0`. #1831 records the actual merge.
- **Then Wave 1 at once.** From that merge, Wave 1 (Wave A) product work is open for dispatch. It needs no proof of the #1831 exit, no old Gate result and no further approval. Slices may already be written on their own branches, and their code stays out of the governance delivery.
- **Wave 1 proves its own behavior.** The four-layer verification is rewritten within Wave 1, beside the product. Each slice brings the targeted unit checks, service contracts and necessary new scenes for what it changes. An old result neither clears nor blocks it. A failure in the new behavior is repaired under [section 4](#4-review-gate-fix-only-when-e2e-or-ci-tests-fail), and a missing result is not a pass.
- **The waiver is limited.** From 2026-12-15 12:00 UTC until Wave 1 starts, governance documents and front-stage tools may become Ready and merge without passing checks. The Commander alone merges them, under the separate merge grant on #1831, and restores protection after each merge. The waiver covers no product change and sets no default.
- **Unchanged.** Protected samples, secrets, provider-free CI and the background guests keep their rules. Branch protection, tags, releases and promotion of `main` each need their own Owner grant. Automation of the real-package checks waits until a release is actually prepared. The acceptance of both packages and the release grants cannot be skipped then.
- **Separate records.** A rule's approval, a tool that exists, a trial of it, its use as a control, a repaired defect and a release are different facts. None implies another.
- **Control failure.** Once a new control is in force, its failure pauses the work that relies on it until the control is restored and checked again.

Alternating Claude and Codex assignment applies throughout the BC redesign implementation and changes no repository default below.

## 1. Choose the outcome and dispatch mode

Work starts from the [development plan](../development/development-plan.md), [PROGRESS](../../PROGRESS.md) and a self-contained GitHub Issue carrying the [bounded brief](change-brief.md). Classify by complexity:

- **T0:** an unresolved outcome or authority decision; resolve before coding.
- **T1:** mechanically checkable documentation, small deterministic corrections and narrowly specified edits.
- **T2:** a standard feature or refactor with a known seam and written acceptance criteria.
- **T3:** cross-module behavior, architecture, data/recovery, credentials, policy, source scope or authority boundaries.

**Two supported dispatch modes:**

1. **Manual per-Issue dispatch (default for step-by-step delivery):** The Owner assigns a single GitHub Issue directly to a coding agent session. That agent is the sole writer for the slice, implements the brief, runs verification, fixes any failing CI or E2E tests, and prepares the branch/PR for merge.
2. **Orca wave dispatch:** A Commander coordinates multiple slice workspaces in parallel over disjoint file owners using Orca (`orca-cli` / `orchestration`).

**No mandatory cross-provider check:** Cross-provider review (requiring a second agent on a different subscription channel to review and hand off every slice) is permanently retired. Any available subscription channel (**ChatGPT**, **Claude**, or **OpenCode Go**) and capable model may execute the assigned Issue. Do not block or hold completed coding work waiting for another provider's quota recovery.

| Class | Recommended Coding Agent |
| --- | --- |
| T1 | OpenCode Go (`deepseek-v4.1-flash` / `glm-5.3-flash`), ChatGPT, or Claude |
| T2 | ChatGPT (`gpt-6.1-sol`) or Claude (`claude-sonnet-5-5` / `claude-opus-5-5`) |
| T3 | ChatGPT (`gpt-6.1-sol` / `gpt-6-astra`) or Claude (`claude-opus-5-5`) |

The class selects the agent, not the checks: verification follows the actual change under [CI and test boundaries](ci-test-boundaries.md).

Completion: the Issue has a bounded outcome, landed dependencies, verification selection, hint paths, non-goals and acceptance checks.

## 2. Branch and workspace setup

A wave uses `codex/integration-<wave>` branched from `dev` (or slices may target `dev` / the active wave branch as specified in the Issue). A slice uses `codex/<issue>-<slug>`. Dependent tasks start after their prerequisites land, and Wave 1 product work opens with the [governance merge into `dev`](#from-gate-0-to-wave-1); independent tasks with disjoint ownership may proceed in parallel. Integration stays serial.

Record in the Issue/PR:

- Issue and brief revision, dependency links and acceptance criteria;
- slice/target branches and exact baseline commit;
- tested head/base, control version, verification results with their limits, and final merge commit.

Keep live attempt chronology out of PROGRESS. Subscription exhaustion on one tool means switching to an available tool or waiting; it never authorizes extra paid API fallback.

## 3. Build, verify and open the PR

The coding agent implements the outcome, including necessary upstream/downstream files and runner/test repairs, and follows anti-defensive coding and test-proportionality rules ([incremental development](incremental-development.md)), runs the applicable [verification](ci-test-boundaries.md), commits its slice branch, and opens or updates a PR to the target branch. The [brief](change-brief.md) names the selected checks and why the others are not selected; recompute the selection when the diff changes. Agent-run Electron Journeys stay on the background test guests.

The PR describes the resulting behavior, linked Issue, exact tested head/base, checks and remaining limitations. A single slice has one active writer at a time.

## 4. Review Gate: fix only when E2E or CI tests fail

Each step has its own condition. Passing one does not grant the next:

| Step | Condition | Results come from | Decided by |
| --- | --- | --- | --- |
| Issue work-ready | Complete brief and landed dependencies; for Wave 1 product work, the governance merge into `dev` | Predecessor records; #1831 for that merge | Commander, or the Owner in manual dispatch |
| PR Ready | Checks selected before hosted verification completed at the committed head, with the closure filled in | The writer's local runs; guest runs through the host runner | Assigned writer, unless the dispatch reserves it; governance and tool slices under #1831 stay Draft until the Commander accepts them |
| Merge | Current trusted documentation exemption or required hosted results for the current head/base and, where required, the actual merged tree | Trusted hosted control, never a candidate's own claim | Session merge owner, serially |
| Nightly package | The final `dev` tip passed the Full Gate; the packages are built from that same source in the same run ([ADR 0093](../adr/0093-automate-nightly-packages-and-windows-version-tag-releases.md)) | Trusted nightly workflow | Automatic under ADR 0093's standing scope; no request per night, and no authority to tag, release or promote |
| Protection change, tag, release, `main` promotion | [Releasing](../development/releasing.md) and [development lines](development-lines.md) conditions for that action | The verification those owners name | A separate exact Owner authorization for each action; one never covers another |

Ready lets the nightly queue test and merge a PR, so mark it only when that is intended. A check that never started, was cancelled, failed to start or ran on an older head/base has no result and is not a pass.

The Owner's [standing rule for circular verification changes](ci-test-boundaries.md#circular-verification-changes) takes precedence over the ordinary merge and protection rows above. It is independent of the expired Gate 0 transition. The Commander records the old outcome, integrates directly into `dev`, restores protection and verifies the new baseline.

The Review Gate is strictly test-driven:

- **Pass path:** When every check selected under [CI and test boundaries](ci-test-boundaries.md) passes at the candidate, the slice is ready to merge. No separate Reviewer agent, cross-provider audit, or multi-round handoff ceremony is required.
- **Failure path:** Repair or follow-up review is triggered **only when E2E tests or CI tests fail** (or when a merge conflict needs repair). The coding agent (or a newly dispatched repair agent) reproduces the failing check/Journey, applies the minimal fix on the slice branch, and re-verifies the affected contracts and scenarios. A local repair must not restart the entire ladder.
- **Documentation-only changes:** Merge without tests or Gate under the [trusted prose exemption](ci-test-boundaries.md#four-layer-triggers). The existing required status identifies exempt commits. Mixed or runtime changes follow normal verification.

## 5. Integrate into wave and dev

Slices merge serially into the wave branch (or `dev` when dispatched directly). For wave integration, once the wave's slices are merged, open the wave-to-`dev` PR, raise `package.json` to the wave's version and add the version-ledger row ([ADR 0098](../adr/0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md)).

Merged integration tips, candidates and the final `dev` tip are verified under [CI and test boundaries](ci-test-boundaries.md), with the controls that are actually in force. A failure returns to the slice that caused it. Once the new final check is in force, its failure on `dev` also holds every merge except its repair, and all packaging and tagging, until a new final tip passes. The final integration candidate passes the provider-free Gate at its current head/base, updates [PROGRESS](../../PROGRESS.md) and closes implemented Issues. The Gate depends on actual build/test results, without Orca JSON comments, model admission, branch-name admission or separate slot-release receipts. Record exact tested head/base and slice merge commits in the PR. Promotion to `main`, release and manuscript publication remain separate Owner decisions. After the wave PR merges into `dev`, the Commander refreshes the Owner's fixed local human-test build with `pwsh tools/human-test-build.ps1` (Windows host; it packages `dev` into one fixed folder, replaces `AI7/app`, preserves the tester's `AI7/data`, keeps the previous application for one generation and writes `BUILD-INFO.txt`) and names that folder and the built commit in the wave closure; human testing uses that folder, never an ad-hoc build. `1.0.0` requires completed human testing and new explicit Owner authorization.

## 6. Keep the three model uses separate

| Use | Rule |
| --- | --- |
| Repository coding agents | Normal live subscription inference under this rulebook; do not apply product test live-once rules to agent conversations |
| AI7 developer-live product tests | Necessary new questions may call the approved Provider autonomously; reuse prior evidence and fixtures for identical/similar development validation under ADR 0089 |
| Actual AI7 user business | New user-initiated tasks perform real model steps, even for repeated input; product resume/incremental reuse follows its own semantics |
| CI/Gate/ordinary automated regression | Provider-free; no product model credential or live model call |

Coding-agent model recommendations do not register models in AI7's product runtime. The [policy index](../policies/README.md) and generated [provider support](../development/provider-support.md) own current selection and capability evidence.

## 7. Summary of active gate rules

- **Gate 0:** Closed. Wave 1 product work opens when the governance documents merge into `dev`, without proof of the old exit items ([order](#from-gate-0-to-wave-1)).
- **Manual per-Issue dispatch:** Allowed at any time within that order; the Owner may dispatch one Issue at a time to any coding agent.
- **Cross-provider check:** Not required; single-writer delivery and same-channel completion are valid.
- **When to fix:** Only when E2E tests or CI checks fail, or when a merge conflict occurs.
