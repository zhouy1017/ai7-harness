---
status: accepted
---

> Amended by [ADR 0083](./0083-run-every-agent-s-electron-journeys-on-the-background-test-guests.md): for an agent, the "actual supported development host" on which the ladder runs is a background test guest reached through the host runner, never the development host's own desktop, and the full-fidelity artifacts of a guest `e2e:debug` or `e2e:repeat` run are also kept, zipped, in the runner's results directories outside every repository. The layers, their order and what each is evidence of are unchanged.

> Amended by [ADR 0084](./0084-admit-the-legacy-doc-to-the-background-test-guests-for-j-01.md): "The E2E inputs remain public synthetic material or admitted Public SampleBooks" has one exception, J-01's `doc-manuscript` scenario where the local-only legacy `.doc` is held. Its full-fidelity artifacts may render that manuscript's content; they stay under ignored `test-results/` and the runner's results directories, and no agent opens, quotes or uploads them.

# Adopt a local verification ladder with CI as the delivery gate

> [ADR 0111](0111-adopt-four-layers-of-verification-after-gate-0-evidence.md) changes local completion, selection and test replacement at the [Gate 0 switch](../agents/ci-test-boundaries.md#gate-0-cutover). The L0–L4 labels below identify commands in the original ladder. They do not name the new four layers. Existing controls govern until then.

On 2026-09-04 the Owner reviewed the development test process and found it inverted: the only automated surface was the fourteen-minute Hosted E2E Functional Gate, local runs discarded every error detail, and the Gate had become the debugger (43 of the last 100 runs failed, one branch ran it 22 times, and five consecutive Issues added diagnostic markers for one intermittent Windows-only J-02 failure without a root cause). This decision amends [ADR 0027](./0027-concentrate-ci-on-e2e-functionality.md)'s engineering-rigor trade-off for local development, amends [ADR 0049](./0049-bound-hosted-actions-consumption-inside-the-e2e-gate.md)'s local feedback loop and [ADR 0053](./0053-preserve-local-first-development-through-a-bounded-ci-degraded-mode.md)'s Local diagnostic clause, and leaves the Gate itself unchanged as the per-Ready-pull-request delivery gate.

## Decision

### Local Verification Ladder

Development runs a **Local Verification Ladder** on the actual supported development host. Its layers are required developer-run surfaces, maintained with the code, and do not create additional hosted gates. The final candidate records this local validation under [Orca dispatch](../agents/orca-dispatch.md):

| Layer | Command | Content |
| --- | --- | --- |
| L0 | `check` | Type check only (`tsc --noEmit`, including `tests/**`) |
| L1 | `test` | vitest unit tests over pure modules such as DOCX parsing, protocol validation, canonical data roots, network denial, launch policy, recovery objects, and Task authorization schema/trigger immutability on in-memory `node:sqlite` |
| L2 | `test:service` | vitest service-integration tests over the Editorial, bounded-manuscript, and Task authorization stores on a temporary data root and temporary SQLite database, without Electron |
| L3 | `build` | Unchanged |
| L4 | `e2e -- --journey <id>` / `e2e:all` | Unchanged admitted Journeys with CI-identical payload-safe output |
| Debug | `e2e:debug -- --journey <id>` | Full-fidelity local run: complete error and `cause` chain, stack, product stdout/stderr, failure screenshot, written only to ignored `test-results/` |
| Repeat | `e2e:repeat -- --journey <id> --times N` | Bounded repetition of one Journey that stops at the first failure and keeps that run's full-fidelity artifacts |

`build`, `e2e`, `e2e:all`, `e2e:diagnose`, `check`, `test`, `test:service`, `e2e:debug`, and `e2e:repeat` all exist and are available under the ladder table above. `check` and `test` landed through PR #236 (#235, `dev@abcb6989`), `e2e:debug` and `e2e:repeat` landed through PR #238 (#237, `dev@16fd4d01`), and `test:service` landed through PR #254 (#243, `dev@17402d70`).

ADR 0027's exclusion list continues to govern hosted CI: no unit, integration, coverage, lint, type-check, or other standing gate is added to the hosted workflow. ADR 0027's statement that the Owner accepts lower engineering rigor no longer applies to local development. vitest is the accepted local test runner and is admitted through its own dependency Issue under the exact-pin and provenance rules.

### Local debug fidelity

On the developer host, `e2e:debug` and `e2e:repeat` may emit complete errors, stacks, product process output, and failure screenshots. Those artifacts exist only under `test-results/`, which is ignored, and never enter the repository, CI logs, or uploaded artifacts. The E2E inputs remain public synthetic material or admitted Public SampleBooks, so the boundary moves from "never emit" to "never commit or upload". The `e2e`, `e2e:all`, and `e2e:diagnose` commands and the hosted workflow keep their payload-safe output byte for byte. Any debug switch is a controller-only setting that never enters the product process environment.

### Ready precondition and red-Gate handling

Record exact head, host, outcomes and disclosed skips for the checks required by [CI and test boundaries](../agents/ci-test-boundaries.md) and the active dispatch. [Orca dispatch](../agents/orca-dispatch.md) owns Ready decisions.

A red Gate returns the pull request to Draft. The change is reproduced locally with `e2e:debug` and `e2e:repeat`. When a failure does not reproduce locally, the next step is reproduction in a CI-parity environment (a Windows Server 2025 virtual machine or sandbox, or a resource-constrained local run), not another diagnostic-marker Issue; marker-only changes are the last resort after that. Only a clearly external runner, network, or infrastructure transient may be rerun once without a code change, as before.

### Test maintenance

A new owner ships with its unit tests in the same Issue. An observed bug first receives the smallest regression at the nearest unit or service layer; an E2E variation is added only when the user-visible outcome requires it. Tests are removed only when the behavior they protect is explicitly changed.

### Model-dependent testing

Synthetic deterministic fixtures cover application behavior, errors, budgets, account limits and interruptions without a Provider. Recorded fixtures add labeled real-output regression evidence under [ADR 0067](./0067-authorize-the-opencode-go-development-credential-with-live-once-testing.md) and [ADR 0089](./0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md). A recorded fixture preserves its original model, contract and capture identity; replay is neither a new live call nor current model-quality evidence. Exact requests may reuse saved responses; similar development questions reuse fixtures and evidence without substituting another actual input's answer. Tooling and ordinary regression use synthetic or recorded material without credentials; CI remains provider-free.
## Rejected alternatives and consequences

- **Keep the E2E-only surface and add more diagnostic markers.** Rejected: markers cannot replace a reproducible local loop, and the last five marker Issues did not find a cause.
- **Make unit or integration tests a hosted gate.** Rejected: the Owner wants CI as the delivery gate only; local validation remains required and is recorded separately from hosted Gate evidence.
- **Run the Gate only before `dev` → `main` promotion, or only on macOS.** Rejected: macOS regressions would surface late, and the Windows Server runner is exactly where the intermittent failure appears.
- **Keep payload-safe-only output on the developer host.** Rejected: the redaction protects CI logs and artifacts, not the developer's own machine over public inputs.

ADR 0027's Gate identity, provider-free and network-denied interval, platform parity, failure semantics, and CI exclusion list are unchanged. The current cadence follows ADRs 0075 and 0081; ADR 0053’s three verification states remain; Local diagnostic now includes the full-fidelity local debug artifacts described above. Repository-development dispatch and candidate release follow ADR 0089; product-runtime authority is unchanged. The detailed rules live in [`docs/agents/ci-test-boundaries.md`](../agents/ci-test-boundaries.md).
