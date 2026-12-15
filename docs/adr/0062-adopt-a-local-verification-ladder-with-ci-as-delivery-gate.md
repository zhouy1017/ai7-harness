---
status: accepted
---

> Amended by [ADR 0083](./0083-run-every-agent-s-electron-journeys-on-the-background-test-guests.md): for an agent, the host for local Electron Journeys is a background test guest reached through the host runner, never the development host's own desktop, and the full-fidelity artifacts of a guest `e2e:debug` or `e2e:repeat` run are also kept, zipped, in the runner's results directories outside every repository.

> Amended by [ADR 0084](./0084-admit-the-legacy-doc-to-the-background-test-guests-for-j-01.md): "The E2E inputs remain public synthetic material or admitted Public SampleBooks" has one exception, J-01's `doc-manuscript` scenario where the local-only legacy `.doc` is held. Its full-fidelity artifacts may render that manuscript's content; they stay under ignored `test-results/` and the runner's results directories, and no agent opens, quotes or uploads them.

# Adopt a local verification ladder with CI as the delivery gate

> [ADR 0111](0111-adopt-four-layers-of-verification-after-gate-0-evidence.md) governs local selection, completion and test replacement through the [four-layer triggers](../agents/ci-test-boundaries.md#four-layer-triggers).

On 2026-09-04 the Owner reviewed the development test process and found it inverted: the only automated surface was the fourteen-minute Hosted E2E Functional Gate, local runs discarded every error detail, and the Gate had become the debugger (43 of the last 100 runs failed, one branch ran it 22 times, and five consecutive Issues added diagnostic markers for one intermittent Windows-only J-02 failure without a root cause). This decision amends [ADR 0027](./0027-concentrate-ci-on-e2e-functionality.md)'s engineering-rigor trade-off for local development, amends [ADR 0049](./0049-bound-hosted-actions-consumption-inside-the-e2e-gate.md)'s local feedback loop and [ADR 0053](./0053-preserve-local-first-development-through-a-bounded-ci-degraded-mode.md)'s Local diagnostic clause, and leaves the Gate itself unchanged as the per-Ready-pull-request delivery gate.

## Decision

### Local Verification Ladder

The [local command inventory](../agents/ci-test-boundaries.md#local-verification-ladder) supports targeted development and diagnosis. Record the selected checks, actual results and omissions for the candidate. Unit and service checks can run on the host. Use the [guest rules](../agents/ci-test-boundaries.md#where-the-ladder-runs) for local Electron work.

For the history of the command surface see [#236](https://github.com/zhouy1017/ai7-harness/pull/236) for static checks and unit tests, [#238](https://github.com/zhouy1017/ai7-harness/pull/238) for local diagnostics and [#254](https://github.com/zhouy1017/ai7-harness/pull/254) for service integration.

ADR 0027 excludes separate hosted gates. The existing Gate may include static checks and fast unit and service contracts. Vitest remains the local runner under the exact-pin and provenance rules.

### Local debug fidelity

On the developer host, `e2e:debug` and `e2e:repeat` may emit complete errors, stacks, product process output, and failure screenshots. Those artifacts exist only under `test-results/`, which is ignored, and never enter the repository, CI logs, or uploaded artifacts. The E2E inputs remain public synthetic material or admitted Public SampleBooks, so the boundary moves from "never emit" to "never commit or upload". The `e2e`, `e2e:all`, and `e2e:diagnose` commands and the hosted workflow keep their payload-safe output byte for byte. Any debug switch is a controller-only setting that never enters the product process environment.

### Ready precondition and red-Gate handling

Record exact head, host, outcomes and disclosed skips for the checks required by [CI and test boundaries](../agents/ci-test-boundaries.md) and the active dispatch. [Orca dispatch](../agents/orca-dispatch.md) owns Ready decisions.

Reproduce a failure of an applicable check at the nearest layer under [CI and test boundaries](../agents/ci-test-boundaries.md#observed-failures-and-diagnostics). Use guest diagnostics for selected desktop failures. Only a clearly external transient permits one rerun without a code change.

### Test maintenance

A new owner ships with unit tests in the same Issue. An observed bug first receives the smallest regression at the nearest unit or service layer. Add an E2E variation when the user-visible outcome requires one. Preserve each assertion until the intended behavior changes or [equivalent coverage](../agents/ci-test-boundaries.md#local-evidence) is demonstrated.

### Model-dependent testing

Synthetic deterministic fixtures cover application behavior, errors, budgets, account limits and interruptions without a Provider. Recorded fixtures add labeled real-output regression evidence under [ADR 0067](./0067-authorize-the-opencode-go-development-credential-with-live-once-testing.md) and [ADR 0089](./0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md). A recorded fixture preserves its original model, contract and capture identity; replay is neither a new live call nor current model-quality evidence. Exact requests may reuse saved responses; similar development questions reuse fixtures and evidence without substituting another actual input's answer. Tooling and ordinary regression use synthetic or recorded material without credentials; CI remains provider-free.
## Rejected alternatives and consequences

- **Keep the E2E-only surface and add more diagnostic markers.** Rejected: markers cannot replace a reproducible local loop, and the last five marker Issues did not find a cause.
- **Make unit or integration tests a hosted gate.** Rejected: the Owner wants CI as the delivery gate only; local validation remains required and is recorded separately from hosted Gate evidence.
- **Run the Gate only before `dev` → `main` promotion, or only on macOS.** Rejected: macOS regressions would surface late, and the Windows Server runner is exactly where the intermittent failure appears.
- **Keep payload-safe-only output on the developer host.** Rejected: the redaction protects CI logs and artifacts, not the developer's own machine over public inputs.

ADR 0027's Gate identity, provider-free and network-denied interval, platform parity, failure semantics, and CI exclusion list are unchanged. The current cadence follows ADRs 0075 and 0081; ADR 0053’s three verification states remain; Local diagnostic now includes the full-fidelity local debug artifacts described above. Repository-development dispatch and candidate release follow ADR 0089; product-runtime authority is unchanged. The detailed rules live in [`docs/agents/ci-test-boundaries.md`](../agents/ci-test-boundaries.md).
