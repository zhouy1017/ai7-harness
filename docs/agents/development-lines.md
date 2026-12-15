# Development lines

These lines govern repository development, not AI7 product workflow state. [Orca dispatch](orca-dispatch.md) owns wave/slice construction and role permissions; [Git conventions](git-conventions.md) owns Git formatting and release boundaries.

| Line | Role |
| --- | --- |
| `dev` | Canonical development integration line and GitHub default branch; ordinary changes enter through the final integration PR. |
| `codex/integration-<wave>` | Temporary cumulative integration branch defined by Orca dispatch; a wave is candidate work until it reaches dev. |
| `codex/<issue>-<slug>` | Issue-bound slice branch targeting its assigned wave. |
| `main` | Protected release-promotion line, reached only under separate exact Owner authorization. |
| `design-doc@6895f02d2983865516d267809d8cdda77026f62c` | Frozen allowlist provenance, never an integration target. |

Branch names and target construction above are defaults under [Orca dispatch](orca-dispatch.md). Owner session instructions or delegated Commander dispatch can choose other names/targets directly without exemption or CI admission records ([#1279](https://github.com/zhouy1017/ai7-harness/issues/1279)); `main` promotion keeps its separate authorization.

## Repository protection

At the 2026-12-14 baseline, both `dev` and `main` require PRs and linear history, enforce protection for administrators, require zero GitHub approvals and forbid force pushes and deletion. `dev` requires `E2E Functional Gate`. Re-read effective protections, required checks, rulesets, queue state and actor permissions before relying on them. The project review requirement is independent of GitHub's approval count.

## Promotion boundary

Ordinary work ends at `dev` by PR. [ADR 0112](../adr/0112-verify-both-windows-packages-before-tagging-and-promote-the-published-commit.md) defines the two exceptional updates below, pending [Gate 0 cutover](../development/releasing.md#gate-0-cutover). Neither this decision nor a passing check grants write access. Protection changes, the history join, tagging, publication and promotion each need separate explicit Owner authorization. The [0.7.9 exception](../development/versioning.md#version-ledger) has ended.

For either update, lock out concurrent writers, record recoverable references to both old tips and capture the original protection settings. Identify the one allowed actor, exact old and new SHAs, time window, required evidence and recovery procedure. Keep ordinary pushes blocked. Require an atomic update conditional on the expected old value and ancestry. If the platform cannot enforce a narrow path, obtain operation-specific approval for a controlled window and verify the restrictions. If the checks or safeguards cannot be met, stop without changing the refs. After success or failure immediately restore and verify the original protections, read both remote tips back and keep the queue paused on any discrepancy. Never rewrite an advanced ref to recover.

## One-time history join

The one-time join on `dev` belongs before the next release candidate freeze and requires the grants above. At the [recorded baseline](../development/versioning.md#version-ledger), `main...dev` counts were 1 and 474. Neither side could fast-forward to the other despite equal trees. Those are observations, never execution inputs.

1. Pause merges. Refresh remote `main` as `M` and `dev` as `D`, find the merge base and inspect both histories and trees. If `M` is already an ancestor of `D`, skip the join. Review new differences separately. Bring any content unique to `main` into `dev` or obtain an explicit resolution, then start again with fresh tips.
2. In a separate disposable checkout rehearse a normal merge of `M` into `D` to form `R`. Require exactly two parents in order, `R^1 = D` and `R^2 = M`. Verify that both histories are reachable. For the equal-tree case require `tree(R) = tree(D)` and an empty diff from `D`. Reject squash, rebase, taking one side wholesale or any unexplained difference.
3. A two-parent `R` conflicts with linear history and an identical-tree PR may have no mergeable change. Obtain trusted verification of **that exact R** before any protected update. If PR-only evidence cannot bind it, use an approved isolated temporary ref with trusted checks against `R`. Verify the source and actual results. If no such path exists, first provide one. Never borrow a green tree, disable a required check as a substitute or reuse #1754's exception.
4. Only with the separate grants above, confirm the remote pair is still `(M, D)` and `D` is an ancestor of `R`. Permit only `dev` to fast-forward from `D` to the verified `R`. A changed tip invalidates the rehearsal. Restore protections on every exit. On success verify `main = M`, `dev = R`, `git merge-base --is-ancestor main dev` succeeds and `git rev-list --left-right --count main...dev` has zero on the left, using refreshed remote values. Discard old-base evidence and recompose queued work before resuming. If a ref advanced unexpectedly, investigate and correct forward only.

## Stable promotion

- **Before tagging** a stable version, including a hotfix, verify the [release candidate](../development/releasing.md#operator-sequence) `T` is in `dev` history and the recorded current `main` is its ancestor. Verify the actual checks, recoverability and a permitted fast-forward path under effective protection. If PR-only or linear-history rules leave no path to exactly `T`, stop before tagging and refer the protection decision to the Owner. A squash of identical files would change the SHA.
- **After publication**, require separate Owner authorization for the exact `main` update. Recheck the verified batch, published stable Release and assets, unchanged tag object peeling to `T`, `dev` reachability, unchanged expected old `main` and ancestry under lock. Only the authorized release actor may fast-forward `main` from that old value to `T`. Verify remote `main` equals the tagged commit, `dev` is unchanged and protections are restored. RCs never move `main`.
- **If promotion fails**, preserve the published tag and assets. Freeze further promotions. Resolve uncertain updates by reading back the refs and protections. If already at `T`, verify the result without writing again. Otherwise revalidate the authority, old value and all preconditions before retrying only the same `T`. Stop on drift.
