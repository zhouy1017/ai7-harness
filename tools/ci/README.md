# Wave 1 verification

[Selection and authority](../../docs/agents/ci-test-boundaries.md#four-layer-triggers) apply to these entry points. Use a clean, bootstrapped checkout, synthetic data or the admitted public samples, and no provider. Retain only the closed summaries, exact identities, durations and omissions. Never use a log, cached report or simulated result to admit a change.

## Author feedback

```sh
node tools/l1.mjs unit tests/unit/review-category-reducers.test.ts
node tools/l1.mjs service tests/service/review-runs.test.ts
node tools/l1.mjs edit src/service/review/review-category-reducers.ts
node tools/l1.mjs plan pr <target-sha>
node tools/l1.mjs commit <target-sha>
node tools/l1.mjs pr <target-sha>
node tools/l1.mjs verdict quotation
node tools/l1.mjs verdict preferences
node tools/l1.mjs verdict all
```

The first two commands take one or more exact test paths, even at a clean commit. They give focused feedback only. Edit selects a nearby group for a pending path. Preview with `plan` before edit, commit or pr. The latter two recompute the complete change plus pending edits and check types. PR also runs affected service shards. Recheck the current target when supplying a SHA. A named remote-tracking target requires a matching remote tip. Unknown scope expands. Missing required tests, stale inputs, missing workers and unexpected skips fail.

Use the two strict product verdicts independently during repair and all seven checks on the assembled product. The four detection files also run independently. Reproduce a failing quotation with a controlled mismatch, check an actual match against the pinned source through DOCX, and check binding exceptions through real Task decisions. Never preserve a faulty quotation, first-hit guess or unauthorized send as a passing product expectation. The direct reporter channel ignores worker stdout. An observer change requires independent review. Ordinary tests evolve with the feature.

## Guest boundary

`node tools/ci/guest.mjs <base-sha> <head-sha>` computes a plan only. Resolve an unknown scope before claiming zero. For internal logic with unchanged process contracts record zero starts and the relevant L1 evidence. For desktop changes the authorized host runner builds the pinned head once in the background guest. There it sets `AI7_E2E_WINDOW` per batch and runs `node e2e/run-short.mjs <layer>` per selected path. Measure 1440×900 and repeat layout changes at 1920×1080 and 1024×720. Keep interruptions and recovery separate.

The host passes the actual process status, signal, error, ordered lines, head and fingerprint to `verifyGuest` in invocation order. Use the trusted short controller directly. Its plan includes the real #1662 hit and focus checks. Send positive paths first, then the listed diagnostics at 1440×900. An occlusion or interrupted reopen must fail at the expected action with the expected reason. A recovery needs a new launch and a persisted result. Never replay a candidate receipt. A missing observation stays pending.

## First deployment and later observer changes

For upgrade tests, the control checkout needs the history through `2f2d909c916f842afd5ba13f9a72ef9db8e1263a` (the v39 source). Two of the earlier service revisions are no longer on a current branch or tag. The three product verification workflows restore the pinned commit from this repository during checkout preparation, before running tests. For a fresh local control, run the same command before bootstrap.

```sh
git fetch --quiet --no-tags --no-write-fetch-head --no-recurse-submodules --no-auto-maintenance origin 2f2d909c916f842afd5ba13f9a72ef9db8e1263a
```

Each isolated upgrade shard receives the selected historical Git trees, the files needed by `git archive` for `src`, `config` and `package.json`, and the tested commit identity for maintenance. The control reads a bounded, self-contained pack and indexes it only in the temporary SHA-1 repository. The source checkout needs no staging space or rename to a different volume. There is no link to the original object database. Missing history fails the run. Other shards still use tracked files alone.

On failure, use the reported stage and Git operation when available. For a failed test group, the first ten missing or non-passing files are identified by their one-based positions in that group's ordered list, after separating the fixed cases. When available, `failedSites` pairs a position with a test definition line verified against the committed file. At most ten such pairs are reported. A missing or unlocated result still fails. Reproduce locally on the same control and subject. The report contains no test output.

Only an authorized integrator may dispatch or publish. Keep strict protection. Denote the current full dev SHA by B, the up-to-date same-repository product PR head by T and its number by N. This route tests the actual assembled new product, including both repairs, the new desktop scenes and locked dependencies. It needs no legacy UI trial.

1. From B independently prepare the reviewed control branch `verification/wave1-<B>`. Keep it separate from T. Audit the verification tools, workflows, e2e scripts, four fixed files and their helpers, both product-verdict files, configuration, dependency manifest, lock and notices against the intended change. Independently review `pnpm-workspace.yaml` (the three exact versions) and `tools/build.mjs` (workbench CSS). Check the regenerated synthesis request keys in `tests/fixtures/model/sample1-review-cross-chapter-authored.json` and `tests/fixtures/model/sample1-review-cross-chapter-controls.json`. Only these two model files may change. Both must be present and all four inputs must match T exactly at preparation and verification. Ordinary candidates remain bound to the existing reviewed inputs. Commit only reviewed control inputs. Never merge T or include product source. The common ancestor must remain B. Review every changed fixed case and keep the trusted case counts synchronized with the reviewed inventory. Do not import an unreviewed test's claims.
2. In that clean control with full Git history including T, run the commands below. Supply all additional affected consumers. The plan automatically includes changed unit and service tests. Missing required coverage blocks approval. Review the generated pin and commit only `tools/ci/reviewed-batch.json` on this control branch to obtain C. The pin is forbidden in T. C never merges. Verify C locally before dispatch.

```sh
node tools/ci/reviewed.mjs prepare <B> <T> <N> tests/unit/review-category-reducers.test.ts tests/service/review-runs.test.ts
node tools/ci/reviewed.mjs verify <B> <T> <N> <C>
node tools/nightly-queue.mjs gate-preflight --ref <C>
```

3. Confirm the published branch still names the authorized C. Dispatch the existing `e2e-nightly.yml` on that branch with `control=C`, `ref=T`, `pr=N` and `base=B`. The sole pre-cutover writer is this workflow's exact-PR publisher. Its read-only Windows job runs C's locked observers against T, affected tests, checks, build, one smoke and the full admitted set. Protected inputs must agree with C. A missing step, mismatched tree, cancellation, changed ref or stale attempt invalidates the result. For an ordinary trial-period PR use the current reviewed dev workflow and omit the control input. A manual diagnostic without a PR cannot write the status.
4. Immediately before authorized serial integration, from the same clean C, run `node tools/nightly-queue.mjs gate-verify --pr <N> --head <T> --expected-dev-tip <B> --control-sha <C>`. This reads live metadata and checks the latest required status, publisher job, GitHub Actions app 15368, run, attempt and current refs. Require the approved tree on B and redo preparation if inputs moved. This check writes no status and never merges. The independent bootstrap is limited to initial deployment or an approved return to trial. Do not let a candidate choose its judge.

## Single writer and integration

With `PR_GATE_ACTIVE = false` the permissionless wake and default-dev `workflow_run` path only report a trial. Observe the actual trial, drift and refusal cases, candidate and final verification on reviewed control. Use `node tools/nightly-queue.mjs gate-diagnose --pr <N>` for trigger, startup, build, test, cancellation and publication failures. Diagnose before retrying.

Switch in one approved dev revision. Set `PR_GATE_ACTIVE` in `release-authority.mjs` to true, remove the manual `result` job from `e2e-nightly.yml` and remove the unused status-write grant from the queue's `dev` call. Recheck preflight at that revision. Only `e2e.yml` on current dev may then publish **E2E Functional Gate**. Require fresh evidence for the current policy. Never enable both or add a second required status. For rollback or a future change needing new locked inputs, use the current automatic path to verify the reviewed inverse switch first. After it lands, invalidate old evidence and repeat the independent control procedure on the new base. A candidate editing the observer or lock cannot grant itself an exception.

Proven prose needs complete diff and documentation checks. Other PRs run checks, contracts, build and one Windows smoke. The queue separately prepares a single-parent candidate on the current target. Recompute its tree and risk at merge. Ordinary cases run one or two short paths, high risk or uncertainty the entire admitted set. Reserved paths stay with their authorized integrator. A PR result cannot clear an untested combination.

The queue pins final dev once, runs the full set once and confirms its same-attempt jobs and current tip before packaging. A missing predecessor blocks automatic merges until a verified final establishes the starting proof. On a failed final freeze merges, packaging and tagging, isolate the first bad change, add a regression, authorize a repair or forward revert, and require a fresh full result on the corrected final commit.

## Real package acceptance only

Follow the [release manual](../../docs/development/releasing.md). At release preparation only, bind the originals `AI7-<version>-win-x64-setup.exe` and `AI7-<version>-win-x64-portable.zip`, with `SHA256SUMS-win-x64.txt` and `provenance-win-x64.json`, to the same version, build, source, verified final, package run and attempt, artifact IDs and SHA-256 digests. The existing `node tools/package-preflight.mjs` read-only inputs are `host-source`, `host-pair`, `receive` and `cell <id>` with fresh evidence on stdin. They cannot authorize distribution.

Run `installer-empty`, `installer-0.7.9`, `portable-empty` and `portable-0.7.9` in separate disposable roots. Upgrade from independent backed-up 0.7.9 copies at Data Version 2, schema revision 120. Verify first start, bundled content, reopen, an authorized offline review and a real export in each cell. Unpack the actual DOCX and check nonempty approved outward text and absence of internal content in all parts. Verify interruption recovery and rollback on upgrades, uninstall or relocation as applicable. Recheck originals and approval immediately before any separately authorized release action. Missing files, any failed cell, expired evidence or mismatched identity block tagging and distribution.
