# Orca repository dispatch

Status: Owner-approved on 2026-10-12 and amended on 2026-10-26 under [ADR 0089](../adr/0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md); the Gate 0 precondition was added under the Owner's approval of 2026-12-14, with one [time-limited transition](#owner-transition-of-2026-12-15). This is the single current owner of repository-development dispatch (both manual per-Issue dispatch by the Owner and Orca wave dispatch), test-gated repair and integration. It does not define AI7 product Tasks or grant manuscript publication authority.

## Session precedence

These dispatch modes, model recommendations, branch names and verification sequences are defaults. Owner startup/session instructions and an authorized Commander dispatch apply immediately, including custom models, branch targets, serial/parallel delivery and verification scope; no exemption, receipt or rulebook revision is needed. Wave 23 follows [#1279](https://github.com/zhouy1017/ai7-harness/issues/1279) and its assigned Issues. Keep one active writer per slice and respect the session's merge owner.

## Gate 0 precondition for business work

The Owner approved the four-layer verification design and its order on 2026-12-14: test rules and framework first, then evidence that they work, then business work. [#1831](https://github.com/zhouy1017/ai7-harness/issues/1831) owns the front-stage exit list and its evidence. ADR 0111 records the test decision ([#1833](https://github.com/zhouy1017/ai7-harness/issues/1833)), and [CI and test boundaries](ci-test-boundaries.md) holds the only trigger table. This section owns what may be dispatched.

- **Closed until the exit.** Every task that changes product behavior, performance or shipped content depends on #1831, including P0 defects and the preference regression. Until every exit item has real evidence and the new rules and controls are in effect on `dev`, or the transition below is recorded as ended, such an Issue is not work-ready, is not dispatched in either mode, and any existing PR for it stays Draft and unmerged.
- **Open now.** Governance, counterexample, test-framework and tooling slices within the #1831 scope, including the baseline measurement and offline test preparation it names. They are separate from business slices and carry no product repair, even to turn a test green.
- **Cutover.** When the exit is demonstrated, the Commander records the cutover in #1831 with the `dev` commit, the trusted control version and the evidence for each exit item. Until then the controls currently in force keep binding, including the relevant ladder part for each slice and the full guest ladder at each merged integration tip. Trial runs of the new controls are evidence for #1831 and replace no required result. From the cutover the trigger table alone selects verification, and those per-slice and per-tip defaults end. The [development plan](../development/development-plan.md) owns the order in which business work then opens.
- **Separate records.** Record a rule's approval, the framework correctly rejecting a known-bad sample, the product defect being repaired, and a release as four different facts. None implies another.
- **Control failure after the cutover.** Pause the affected business dispatch, merges and distribution. Restore a trusted control version and the affected full assertions under CI and test boundaries, revalidate, and record the recovery in #1831. The earlier pipeline is not a route for continuing business work.

This order is itself an Owner instruction, so a delegated Commander dispatch cannot waive it. Alternating Claude and Codex assignment applies throughout the BC redesign implementation, from Gate 0 through its waves, and changes no repository default below.

### Owner transition of 2026-12-15

From 2026-12-15 12:00 UTC the Owner temporarily waived all Gate requirements for this one governance delivery. [#1831](https://github.com/zhouy1017/ai7-harness/issues/1831) holds the decision and its records.

- **Scope.** Governance, test and tool slices of the front stage may become Ready and merge without passing tests or checks. The Commander alone merges them, under the separate merge grant on #1831. Product work stays closed, apart from the already approved [#1845](https://github.com/zhouy1017/ai7-harness/issues/1845).
- **End.** The waiver ends before the next substantive development starts. The Commander first records on #1831 the exact `dev` delivery, the end of the waiver, the controls then in force and every unverified item. That record stands in for the full exit evidence once, for the step from governance into the Gate 0 back stage.
- **Afterwards.** The back stage and every later wave need their own real results under the [trigger table](ci-test-boundaries.md#four-layer-triggers) and the controls recorded as in force. A control that is missing or unproven gives no result, and no result is not a pass.
- **Unchanged.** Failed, unrun and older-baseline results stay as recorded. Once the waiver ends, the rules that a failed check blocks and is repaired, and that a control failure pauses the affected work, apply in full. Package acceptance, protection changes, tags, releases and promotion keep their own conditions and grants. This waiver sets no default and no precedent.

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

Completion: the Issue has a bounded outcome, landed dependencies (the Gate 0 precondition included), verification selection, hint paths, non-goals and acceptance checks.

## 2. Branch and workspace setup

A wave uses `codex/integration-<wave>` branched from `dev` (or slices may target `dev` / the active wave branch as specified in the Issue). A slice uses `codex/<issue>-<slug>`. Dependent tasks start after their prerequisites land, and a business task's prerequisites include the [Gate 0 exit](#gate-0-precondition-for-business-work); independent tasks with disjoint ownership may proceed in parallel. Integration stays serial.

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
| Issue work-ready | Complete brief and landed dependencies; for business work, the Gate 0 exit | Predecessor records; #1831 | Commander, or the Owner in manual dispatch |
| PR Ready | Checks selected before hosted verification completed at the committed head, with the closure filled in | The writer's local runs; guest runs through the host runner | Assigned writer, unless the dispatch reserves it; #1831 slices stay Draft until the Commander accepts them |
| Merge | Required hosted results for the current head/base and, where the table asks for it, the actual merged tree | Trusted hosted control, never a candidate's own claim | Session merge owner, serially |
| Nightly package | The final `dev` tip passed the Full Gate; the packages are built from that same source in the same run ([ADR 0093](../adr/0093-automate-nightly-packages-and-windows-version-tag-releases.md)) | Trusted nightly workflow | Automatic under ADR 0093's standing scope; no request per night, and no authority to tag, release or promote |
| Protection change, two-parent `dev`/`main` convergence, tag, release, `main` promotion | [Releasing](../development/releasing.md) and [development lines](development-lines.md) conditions for that action | The verification those owners name | A separate exact Owner authorization for each action; one never covers another |

Ready lets the nightly queue test and merge a PR, so mark it only when that is intended. A check that never started, was cancelled, failed to start or ran on an older head/base has no result and is not a pass.

The Review Gate is strictly test-driven:

- **Pass path:** When every check selected under [CI and test boundaries](ci-test-boundaries.md) passes at the candidate, the slice is ready to merge. No separate Reviewer agent, cross-provider audit, or multi-round handoff ceremony is required.
- **Failure path:** Repair or follow-up review is triggered **only when E2E tests or CI tests fail** (or when a merge conflict needs repair). The coding agent (or a newly dispatched repair agent) reproduces the failing check/Journey, applies the minimal fix on the slice branch, and re-verifies until E2E and CI pass.
- **Documentation-only changes:** Use `pnpm run docs:check` and `git diff --check`; they do not trigger model inference or an unrelated product build. Markdown that the product ships or reads at run time is product content, not documentation.

## 5. Integrate into wave and dev

Slices merge serially into the wave branch (or `dev` when dispatched directly). For wave integration, once the wave's slices are merged, open the wave-to-`dev` PR, raise `package.json` to the wave's version and add the version-ledger row ([ADR 0098](../adr/0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md)).

Merged integration tips, candidates and the final `dev` tip are verified under [CI and test boundaries](ci-test-boundaries.md), with the [cutover](#gate-0-precondition-for-business-work) deciding which controls bind. A failure returns to the slice that caused it. After the cutover, a failed final `dev` verification also holds every merge except its repair, and all packaging and tagging, until a new final tip passes. The final integration candidate passes the provider-free Gate at its current head/base, updates [PROGRESS](../../PROGRESS.md) and closes implemented Issues. The Gate depends on actual build/test results, without Orca JSON comments, model admission, branch-name admission or separate slot-release receipts. Record exact tested head/base and slice merge commits in the PR. Promotion to `main`, release and manuscript publication remain separate Owner decisions. After the wave PR merges into `dev`, the Commander refreshes the Owner's fixed local human-test build with `pwsh tools/human-test-build.ps1` (Windows host; it packages `dev` into one fixed folder, replaces `AI7/app`, preserves the tester's `AI7/data`, keeps the previous application for one generation and writes `BUILD-INFO.txt`) and names that folder and the built commit in the wave closure; human testing uses that folder, never an ad-hoc build. `1.0.0` requires completed human testing and new explicit Owner authorization.

## 6. Keep the three model uses separate

| Use | Rule |
| --- | --- |
| Repository coding agents | Normal live subscription inference under this rulebook; do not apply product test live-once rules to agent conversations |
| AI7 developer-live product tests | Necessary new questions may call the approved Provider autonomously; reuse prior evidence and fixtures for identical/similar development validation under ADR 0089 |
| Actual AI7 user business | New user-initiated tasks perform real model steps, even for repeated input; product resume/incremental reuse follows its own semantics |
| CI/Gate/ordinary automated regression | Provider-free; no product model credential or live model call |

Coding-agent model recommendations do not register models in AI7's product runtime. The [policy index](../policies/README.md) and generated [provider support](../development/provider-support.md) own current selection and capability evidence.

## 7. Summary of active gate rules

- **Gate 0:** No business task is work-ready, dispatched or merged before the #1831 exit is demonstrated, or the [one-time transition](#owner-transition-of-2026-12-15) is recorded as ended.
- **Manual per-Issue dispatch:** Allowed at any time within that precondition; the Owner may dispatch one Issue at a time to any coding agent.
- **Cross-provider check:** Not required; single-writer delivery and same-channel completion are valid.
- **When to fix:** Only when E2E tests or CI checks fail, or when a merge conflict occurs.
