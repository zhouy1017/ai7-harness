---
status: accepted
---

> [ADR 0097](0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) removes the macOS entry of the nightly matrix (2026-10-24; §1, §2, §4 and Consequences below): the full Gate runs on Windows Server 2025 only until the Owner explicitly resumes macOS. The two-occurrence topology is unchanged.

> [ADR 0089](0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md) and [Orca dispatch](../agents/orca-dispatch.md) own routing and integration authority. [ADR 0111](0111-adopt-four-layers-of-verification-after-gate-0-evidence.md) retains both lanes and amends §§1–5 for Wave 1.

# Split the hosted E2E gate into a fast pull-request lane and a nightly full Gate

On 2026-09-09 the Owner directed that the pull-request gate be cut to under three minutes and that the full Journey set run once a day instead of once per pull request.

The gate as built ran all seven admitted Journeys on Windows and macOS on every product-affecting pull request. Measured on the last five product occurrences (runs `34247132935`, `34249493887`, `34258140057`, `34265858933`, `34272972143`), the Windows job took 8–10 minutes and the macOS job 8–12.5 minutes, and because they run as a matrix the pull request waited for the slower one. Wall clock from run creation to conclusion was 10–22 minutes; the 22-minute occurrence spent 13.5 of those minutes waiting for a macOS runner to be allocated.

The cost is concentrated in two Journeys. Per-step timings from those runs:

| Journey | Observed range |
| --- | --- |
| J-01 | 208–283 s |
| J-02 | 61–332 s |
| J-08 | 26–39 s |
| J-12 | 19–25 s |
| J-15 | 7–25 s |
| J-03 | 8–13 s |
| J-04 | 12–23 s |

J-01 and J-02 are 82 % of the Windows journey time. Fixed per-occurrence overhead — checkout, toolchain selection, `doctor`, cache restore, `bootstrap`, `build` — is 38–48 seconds. The remaining five Journeys total 72–108 seconds, so an occurrence running only those completes in about 2 minutes to 2 minutes 36 seconds. Run locally on the developer host at this change's head, that sequence took 45.9 seconds.

Three minutes therefore cannot include J-01, which exceeds the whole budget by itself, and cannot include J-02, whose Windows range reaches 332 seconds. No ordering, caching, or parallel-shard arrangement changes that: the constraint is a single Journey's own duration. Splitting J-01 internally was considered and rejected below.

The two expensive Journeys are also the two unreliable ones. [`PROGRESS.md`](../../PROGRESS.md) records #345's J-02 intermittency — 2 failures in 5 sequenced local runs on a diff that touched neither runner nor product — and three J-01 intermittencies, two on the developer host without a stage name and one hosted at `review` on macOS during PR #399, a change that does not touch J-01 and had passed every then-current admitted Journey locally at the same head. Every one of those false reds cost a Draft transition, a re-run, and Commander attention. Moving J-01 and J-02 to a scheduled occurrence keeps their coverage while taking them off the path that blocks an individual change.

[ADR 0027](./0027-concentrate-ci-on-e2e-functionality.md), as amended by [ADR 0049](./0049-bound-hosted-actions-consumption-inside-the-e2e-gate.md), [ADR 0057](./0057-restore-hosted-gate-under-observed-actions-usage.md), and [ADR 0058](./0058-remove-actions-usage-observation-from-development-gating.md), states the exclusions this change crosses: no schedule or nightly activation path, and no secondary fast lane or weaker single-platform substitute. Those exclusions exist to stop engineering-proof machinery accumulating beside the one functional gate. This ADR is the Owner's explicit reversal of exactly two of them, for exactly this topology, and nothing else in ADR 0027 moves.

## Decision

### 1 · Two occurrences, one admitted set

Use the [four-layer triggers](../agents/ci-test-boundaries.md#four-layer-triggers) for PR, combined-tree and final execution. Admission still requires an explicit Owner decision. The [checked-in PR path](../agents/ci-test-boundaries.md#pr-startup-and-trusted-full-verification) is a trial. Its legacy subset is part of the admitted set and does not determine Wave 1 coverage.

### 2 · What each occurrence proves

Record each result against its actual scope, tree and attempt. A PR smoke test proves only its named assertions. Preserve the distinction between short checks and complete admitted runs, including when the same status name is used.

### 3 · Import and reimport

Apply impact selection to J-01 and J-02 under the [guest rules](../agents/ci-test-boundaries.md#where-the-ladder-runs). Retain those Journeys in the full set. The PR smoke does not establish import or reimport coverage.

### 4 · A red nightly

A failed final run on `dev` invokes [freeze and recovery](../agents/ci-test-boundaries.md#recovery-and-withdrawal). Keep the [single external-transient retry limit](../agents/ci-test-boundaries.md#observed-failures-and-diagnostics).

### 5 · What does not change

Provider-free execution, public test material, product/platform contracts, payload-safe diagnostics and scenario admission remain; integration roles follow Orca dispatch. No unit, lint, type-check, coverage, performance, security, packaging, or release gate is created; ADR 0027's other exclusions are unreversed. The nightly is not a release gate, a `main`-promotion authorization, or an Actions-usage instrument, and [ADR 0058](./0058-remove-actions-usage-observation-from-development-gating.md) continues to forbid querying, estimating, or considering Actions usage in any development decision.

## Consequences

The shorter PR lane can miss a cross-module regression. The integration lane therefore verifies the actual combination and the final `dev` commit. A missed critical interaction requires a regression check and wider selection. Historical timings above describe the original decision only.

## Rejected alternatives

- **Split J-01 internally into a smoke slice and a full slice.** J-01 is a single 3,924-line sequential script driving roughly fifty scenarios through one browser session. Carving a stable subset out of it is a large, risky edit to the most intermittent runner in the repository, it would need its own Issue and its own verification, and it would not have delivered the Owner's change today. Worth revisiting as product work if J-01 keeps growing; not the way to buy latency now.
- **Parallel jobs, one Journey each.** Wall clock would fall to the fixed overhead plus the slowest single Journey — about 48 s + 283 s, still over five minutes, still missing the target — while multiplying occurrences and contradicting ADR 0049's one-occurrence topology for no gain.
- **Keep both platforms on the pull-request lane with the reduced set.** The five-Journey set costs about the same on either platform, so pairing would roughly hold the three-minute budget in the ordinary case, but macOS allocation added 13.5 minutes to one of the five measured occurrences and would put the budget at the mercy of the runner pool. macOS moves to the occurrence that is not waiting on a person.
- **Run the full set per pull request but only on Windows.** Still 8–10 minutes, still both intermittent Journeys on the blocking path. It fails the instruction.
- **Trigger the full set by path — run J-01 only when import code changes.** Rejected as the same class of mistake the existing router avoids: the failures actually observed on J-01 came from changes that did not touch it. A path filter would have skipped precisely the runs that failed.
