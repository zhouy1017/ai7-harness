---
status: accepted
---

> [ADR 0097](0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md): the full Gate over candidates and the integration line runs on Windows only (2026-10-24).

# Run the nightly full Gate over candidates and the integration line

[ADR 0089](0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md) assigns branch flow and integration authority to [Orca dispatch](../agents/orca-dispatch.md). [ADR 0111](0111-adopt-four-layers-of-verification-after-gate-0-evidence.md) changes candidate selection and final-failure handling only at the [verified Gate 0 switch](../agents/ci-test-boundaries.md#gate-0-cutover). Until then use the [existing queue](../agents/ci-test-boundaries.md#existing-nightly-queue-and-exact-candidate-tests).

## Existing implementation and P0 adaptation

[#817](https://github.com/zhouy1017/ai7-harness/pull/817) integrated the wave routing required by #806. The trusted queue prepares each eligible non-draft PR against its current target, verifies the combined tree, rechecks the candidate before serial merge and tests final `dev`. It excludes `main` and retains the automatic-merge exclusions for proposed ADRs and canonical policies. A workflow's ability to merge confers no role authority.

## Retained verification boundaries

- Before cutover the configured Windows PR subset is `GATE_JOURNEYS`. While the PR event is blocked, the [trusted exact-PR full run](../agents/ci-test-boundaries.md#pr-startup-and-trusted-full-verification) remains available subject to its admission and result checks. Candidate and final runs cover all admitted Journeys on Windows. Afterwards use [the trigger table](../agents/ci-test-boundaries.md#four-layer-triggers). Each result names its occurrence and tree. A local or short result never proves a full Gate.
- A failed or conflicting candidate remains unintegrated, with payload-safe attribution to its platform and Journey. A failure is not relabeled green; a clearly external transient follows the existing single rerun allowance.
- CI receives no Provider credentials and calls no LLM. Public-test-material, network denial, diagnostics and scenario admission rules remain unchanged.
- The queue grants no release or `main` authorization and is not an Actions-usage instrument. No unit, lint, type-check, coverage, packaging or release gate is created.

[CI and test boundaries](../agents/ci-test-boundaries.md) owns the executable verification procedure and truthful migration disclosure. Git history retains the retired dev-auto-merge operating decision.
