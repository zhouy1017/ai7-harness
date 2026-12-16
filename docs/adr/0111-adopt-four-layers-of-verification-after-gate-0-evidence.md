---
status: accepted
date: 2026-12-14
deciders: Owner
amends: ADRs 0019, 0027, 0062, 0075, 0081, 0083, 0084 and 0089 as scoped below
---

# 0111 · Verify new behavior in four layers alongside Wave 1

The Owner approved all ten recommendations in §9 of the third BC design on 2026-12-14 ([#1833](https://github.com/zhouy1017/ai7-harness/issues/1833)). On 2026-12-15 at 12:50 and 12:51 UTC the Owner corrected the order of work in [#1831](https://github.com/zhouy1017/ai7-harness/issues/1831) and [#1869](https://github.com/zhouy1017/ai7-harness/issues/1869). The Gate 0 front stage is closed. Preserve its failures and gaps as historical evidence.

Integrate governance, design, ADRs and the development plan into `dev` with minimal documentation and consistency checks. Begin Wave 1 (Wave A) immediately on that baseline. Develop the new checks alongside the corresponding product changes. Dispatch requires neither the old Gate nor a prior demonstration of the new framework. The documentation waiver ends when product development starts. [Orca dispatch](../agents/orca-dispatch.md) owns assignments and [the development plan](../development/development-plan.md) owns delivery order.

## Why change the division of work

A report can pass a DOCX test that supplies its own expected quotation even if the review pipeline attributed the wrong words to the source. A passing source build can still ship without required content. Repeating long desktop paths at every tip addresses neither gap. A hosted run that never starts supplies no test conclusion. The one-off integration of [#1754](https://github.com/zhouy1017/ai7-harness/pull/1754) sets no precedent for accepting missing evidence.

Use independent unit and service checks for logic and delivered content, background guests for real local interaction, the existing hosted Gate for PR and integration risk, and isolated acceptance of the exact Windows files before tagging. Shorter candidate checks can defer discovery of a combination failure until after merge. That risk requires a stop on further integration and distribution until recovery at the final commit.

## Clauses amended

[CI and test boundaries](../agents/ci-test-boundaries.md#four-layer-triggers) owns the only operational trigger table. These amendments govern Wave 1. All unrelated clauses survive.

| Decision and clause | Disposition |
| --- | --- |
| [ADR 0019](0019-editorial-quality-metrics-and-behavior-evaluation-gate.md), quality and workload signals | Separate reproducible offline behavior, authorized model evaluation and real editorial outcomes. First detection measures test effectiveness. Keep factual accuracy independent of taste, report quality with workload and retain the learning and egress limits. This adds no hosted quality gate. |
| [ADR 0027](0027-concentrate-ci-on-e2e-functionality.md), complete-Journey restriction and CI exclusions | Keep the launchable product and its admitted full Journeys. Allow static and fast contract checks and shorter real paths inside the Gate. Allow actual package acceptance outside hosted CI. Keep one required status, offline execution, safe diagnostics and the ban on additional hosted gates. |
| [ADR 0062](0062-adopt-a-local-verification-ladder-with-ci-as-delivery-gate.md), Local Verification Ladder, Ready and test maintenance | Replace blanket layer completion with evidence selected by impact. Keep the commands, local diagnosis, nearest regression and truthful skips. Require a demonstrated replacement for each displaced assertion. |
| [ADR 0075](0075-split-the-hosted-gate-into-a-fast-pull-request-lane-and-a-nightly-full-gate.md) §§1–5, occurrence scope, J-01/J-02 coverage and red nightly | Keep both lanes. Replace the fixed PR subset, suffix exemption and blanket local coverage rule. Escalate risky combinations at integration. Withdraw permission to continue unrelated merges after final failure. |
| [ADR 0081](0081-run-the-nightly-full-gate-over-every-open-pull-request-merge-the-ones-that-pass-and-then-over-dev.md), candidate and final runs | Replace full execution for every candidate with risk selection on its exact combined tree. Preserve serial processing, target revalidation, Owner reservations and full verification of the final `dev` commit. |
| [ADR 0083](0083-run-every-agent-s-electron-journeys-on-the-background-test-guests.md) §§1, 3–6 and [ADR 0084](0084-admit-the-legacy-doc-to-the-background-test-guests-for-j-01.md) §4, guest evidence | Change when a guest is needed and which actions are attested. Keep the host runner, clean committed input, guest self-check, failure isolation and all sample restrictions. Legacy intake still requires explicit proof of the real J-01 scenario under the [guest rules](../agents/ci-test-boundaries.md#where-the-ladder-runs). |
| [ADR 0089](0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md), Orca roles and delivery | Replace routine slice and merged-tip ladders with the applicable evidence. Preserve one writer, serial integration, repair responsibilities and the separation of development inference from provider-free tests. A merge record alone proves no test outcome. |

[ADR 0097](0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) §2 still determines the Windows-only scope. Its references to the old test sets follow the amendments above. [ADR 0043](0043-allow-public-samplebooks-in-repository-and-ci.md), [ADR 0044](0044-use-sample1-as-compatibility-and-recording-baseline.md), [ADR 0091](0091-admit-four-public-domain-works-as-public-samplebooks.md) and [ADR 0108](0108-authorize-four-test-credentials-for-080-recording-and-human-testing.md) grant no additional test inputs, fixture rights or credentials here. [ADR 0058](0058-remove-actions-usage-observation-from-development-gating.md) remains in force. The companion release decision (ADR 0112) and the [release manual](../development/releasing.md) own the changes to ADRs 0093 and 0098. Test acceptance grants no authority to change protection, join histories, tag, sign, publish or advance `main`.

## Implementation and evidence

Follow [Wave 1 verification](../agents/ci-test-boundaries.md#wave-1-verification) for the affected behavior. Record each control’s implementation, trusted revision and observed results separately. The [automatic PR path](../agents/ci-test-boundaries.md#pr-startup-and-trusted-full-verification) owns the required status after cutover. [ADR 0114](0114-land-circular-gate-changes-before-verifying-them.md) amends this decision for circular changes to verification and local repair scope. A correct refusal of a defective sample demonstrates detection only. The defect stays open until the corrected product passes. Missing or failed evidence stays visible at its own checkpoint. Restore trusted checks and repeat the affected assertions after a control failure.

Defer complex package automation to real release preparation. Acceptance of both originals and separate authorization for each release action remain mandatory. A rehearsal, a source build or an earlier version’s results cannot qualify the files.
