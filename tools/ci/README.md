# Verification

[Selection and authority](../../docs/agents/ci-test-boundaries.md#four-layer-triggers) apply to these entry points. Use a clean, bootstrapped checkout, synthetic data or the admitted public samples, and no provider. Retain only the closed summaries, exact identities, durations and omissions. Never use a log, cached report or simulated result to admit a change.

## Author feedback

```sh
node tools/l1.mjs unit tests/unit/review-category-reducers.test.ts
node tools/l1.mjs service tests/service/review-runs.test.ts
node tools/l1.mjs edit src/service/review/review-category-reducers.ts
node tools/l1.mjs plan repair <last-examined-sha>
node tools/l1.mjs repair <last-examined-sha>
node tools/l1.mjs plan pr <target-sha>
node tools/l1.mjs commit <target-sha>
node tools/l1.mjs pr <target-sha>
node tools/l1.mjs verdict quotation
node tools/l1.mjs verdict preferences
node tools/l1.mjs verdict all
```

The first two commands take one or more exact test paths, even at a clean commit. Edit selects a nearby group for a pending path.

After a repair use `plan repair`, then `repair`, with the **full 40-character commit** that was just examined. The command includes committed, staged, unstaged and new changes since that ancestor and checks the fingerprint again at completion. It runs the affected unit and service groups. It accepts neither a branch name nor a result file. The output identifies the delta only.

Use `plan commit` or `plan pr` to review the entire branch against its current target. The executable forms include types. PR also includes affected service shards. A remote-tracking branch must match the remote. Missing required tests, stale inputs, missing workers and unexpected skips fail.

If a local selection needs a whole-suite fallback, the runner stops **before any worker** with `scope-review-required`. Preview the reasons, identify the owner and run the exact affected files, or add the missing mapping. Record unverified scope. Never run the entire local ladder for a script, diagnostic, test or single-Journey repair. Hosted selection still examines the full diff independently.

Use the two strict product verdicts independently during repair and all seven checks on the assembled product. The four detection files also run independently. Reproduce a failing quotation with a controlled mismatch, check an actual match against the pinned source through DOCX, and check binding exceptions through real Task decisions. Never preserve a faulty quotation, first-hit guess or unauthorized send as a passing product expectation. The direct reporter channel ignores worker stdout. An observer change requires independent review. Ordinary tests evolve with the feature.

## Shared changes in returned manuscripts

The workbench store holds renderer state. Its tests exercise the workbench and the manuscript binding. File selection and handler edits also check the returned picker and current book ownership where applicable.

For the shared changes in #1911, #1912, #1915 and #1916, the trusted selector verifies each change against both Git objects, both modes, status and path. The four entries in `reviewedEdges` cover the continuation and coverage records, additive schema 123 and its IPC wiring, the name on a reimport receipt and the frozen procedure used for repeat checks. The paths in each entry must all match. Every other change in the same pull request still receives its own classification.

Reviewers can inspect the exact diff and recompute `changeDigest(readChanges({ base, head }).changes, paths)` in `tools/l1-diff.mjs` using the committed base and head. Review the behavior, all consumers of the changed symbols and the refusal cases before recording a new digest in a separate control change. Never use this route for a change to existing tables, Data Version, migration or recovery logic, or an uncertain scope. Unmatched shared storage changes retain broad selection. The hosted control requires the fixed counterexamples, affected unit and service tests, and for schema wiring the authorization, protocol, upgrade, persistence, merge and recovery checks. Missing required tests stop the plan.

The Windows PR job has an outer limit of 120 minutes for the combined work. Each test and desktop step keeps its own deadline. The PR still runs one desktop smoke. The integrated tip still needs all 15 Windows journeys.

## Guest boundary

`node tools/ci/guest.mjs <base-sha> <head-sha>` computes a plan only. Resolve an unknown scope before claiming zero. For internal logic with unchanged process contracts record zero starts and the relevant L1 evidence. For desktop changes the authorized host runner builds the pinned head once in the background guest. There it sets `AI7_E2E_WINDOW` per batch and runs `node e2e/run-short.mjs <layer>` per selected path. Measure 1440×900 and repeat layout changes at 1920×1080 and 1024×720. Keep interruptions and recovery separate.

For a Journey repair give the guest planner the last examined SHA and the new committed SHA. A `journeys` plan lists only the affected `e2e:J-xx` host layers in one window. Use the [host runner](../../docs/agents/ci-test-boundaries.md#where-the-ladder-runs), then record the individual layer exits at that SHA. Unknown or mixed desktop scope needs separate selection. A Journey repair result cannot supply the short-path or full-set evidence.

For short paths the host passes the actual process status, signal, error, ordered lines, head and fingerprint to `verifyGuest` in invocation order. Use the trusted short controller directly. Its plan includes the real #1662 hit and focus checks. Send positive paths first, then the listed diagnostics at 1440×900. An occlusion or interrupted reopen must fail at the expected action with the expected reason. A recovery needs a new launch and a persisted result. Never replay a candidate receipt. A missing observation stays pending.

## Diagnosing one Journey

For a failure in the Windows matrix, record the exact SHA, run, attempt, Journey ID and the safe stage or line markers. Inspect that source revision. A plain test run takes an exact commit and checks every admitted ID. To isolate one ID on current `dev` after a repair, use the existing read-only workflow.

```sh
gh workflow run e2e-nightly.yml --ref dev -f ref=<dev-commit-sha> -f journey=J-12
```

The dispatch commit and `ref` must match. Omit the PR, base and retired control inputs. A single ID cannot select a candidate or supply a final result. Use the [guest boundary](#guest-boundary) for an unmerged repair.

One Windows job builds and runs one selected Journey. Matrix jobs continue independently after a failure. Each must report exactly one start and one awaited completion, exit cleanly and retain the pinned sources. A full candidate or final check requires every admitted ID in this run and attempt. The confirmation checks actual jobs and steps, including the last finisher. No status or admission is inferred from the text below.

- `DESKTOP/failed-at` gives the registered stage. `site` identifies up to three reviewed files and line numbers. `check-line` names the unique matching line in that Journey.
- `native` identifies the focus or disclosure condition in the upgrade dialog. `pointer` distinguishes a moving, hidden, missing or covered target. `state` counts what J-01 found when its renderer session closed or its import target was not offered, in fixed words and numbers only. The control rechecks readiness before pressing. It never repeats a disputed click.
- `timeout`, `output-limit`, `source-mismatch` and missing completion each fail the job. For short paths use the bounded `DESKTOP/short` code. Keep raw child output, selectors, stack text, page contents, file paths and credentials out of reports.

Recheck the failed behavior and its affected contracts only. A new complete attempt is required at the final checkpoint. Diagnostic runs never write the required PR status.

## Control inputs

For upgrade tests, the control checkout needs the history through `2f2d909c916f842afd5ba13f9a72ef9db8e1263a` (the v39 source). Two of the earlier service revisions are no longer on a current branch or tag. The three product verification workflows restore the pinned commit from this repository during checkout preparation, before running tests. For a fresh local control, run the same command before bootstrap.

```sh
git fetch --quiet --no-tags --no-write-fetch-head --no-recurse-submodules --no-auto-maintenance origin 2f2d909c916f842afd5ba13f9a72ef9db8e1263a
```

Each isolated upgrade shard receives the selected historical Git trees, the files needed by `git archive` for `src`, `config` and `package.json`, and the tested commit identity for maintenance. The control reads a bounded, self-contained pack and indexes it only in the temporary SHA-1 repository. The source checkout needs no staging space or rename to a different volume. There is no link to the original object database. Missing history fails the run. Other shards still use tracked files alone.

On failure, use the reported stage and Git operation when available. For a failed test group, the first ten missing or non-passing files are identified by their one-based positions in that group's ordered list, after separating the fixed cases. When available, `failedSites` pairs a position with a test definition line verified against the committed file. Each pair adds `kind` (`timeout`, `assertion` or `error`) and whole `seconds`, so a slow host can be told from a wrong result. A wait that never ends is reported at the case's own limit. A `timeout` whose `seconds` run well past that limit means the process could not run its timers, so look for blocking work or a stalled host first. `row` counts which case of a table failed. `step` and `since` give the step a case had reached and the second it began, when the case names its steps (`tests/support/case-steps.ts`). A passing summary gives the slowest case and the seconds of each group. The isolated hosted copy allows 90 seconds where a test sets no limit of its own. At most ten such pairs are reported. A missing or unlocated result still fails. Reproduce locally on the same control and subject. The report contains no test output.

The former sibling control procedure in `reviewed.mjs` is historical. It refuses an active base. For a locked observer or dependency change that requires the replacement verifier to be present first, follow [circular verification changes](../../docs/agents/ci-test-boundaries.md#circular-verification-changes). Verify the changed inputs independently. The old verdict remains attached to its original revision.

## Single writer and integration

Only the trusted `e2e.yml` on current `dev` publishes **E2E Functional Gate**. The wake has no permissions. Neither the manual full workflow nor the queue's final call has status-write permission. Keep the switch and both grants consistent when changing this configuration. Use the current default-branch control C, the PR number N, exact current target B and up-to-date head T.

```sh
node tools/nightly-queue.mjs gate-preflight --ref <C>
node tools/nightly-queue.mjs gate-diagnose --pr <N>
node tools/nightly-queue.mjs gate-verify --pr <N> --head <T> --expected-dev-tip <B> --control-sha <C>
```

Verify at clean C immediately before normal serial integration. A trial, a manual run, an old attempt or a stale control cannot satisfy that check. Diagnose before retrying. If the publisher fails, hold normal merges and repair the control. Restore an earlier control only as a complete single-writer change and verify on the new baseline.

Proven prose needs complete diff and documentation checks. Other PRs run checks, contracts, build and one Windows smoke. The queue separately prepares a single-parent candidate on the current target. Recompute its tree and risk at merge. Ordinary cases run one or two short paths, high risk or uncertainty the entire admitted set. Reserved paths stay with their authorized integrator. A PR result cannot clear an untested combination.

The queue pins final dev once, runs the full set once and confirms its same-attempt jobs and current tip before packaging. A missing predecessor blocks automatic merges until a verified final establishes the starting proof. On a failed final freeze merges, packaging and tagging, isolate the first bad change, add a regression, authorize a repair or forward revert, and require a fresh full result on the corrected final commit.

## Real package acceptance only

Follow the [release manual](../../docs/development/releasing.md). At release preparation only, bind the originals `AI7-<version>-win-x64-setup.exe` and `AI7-<version>-win-x64-portable.zip`, with `SHA256SUMS-win-x64.txt` and `provenance-win-x64.json`, to the same version, build, source, verified final, package run and attempt, artifact IDs and SHA-256 digests. The existing `node tools/package-preflight.mjs` read-only inputs are `host-source`, `host-pair`, `receive` and `cell <id>` with fresh evidence on stdin. They cannot authorize distribution.

Run `installer-empty`, `installer-0.7.9`, `portable-empty` and `portable-0.7.9` in separate disposable roots. Upgrade from independent backed-up 0.7.9 copies at Data Version 2, schema revision 120. Verify first start, bundled content, reopen, an authorized offline review and a real export in each cell. Unpack the actual DOCX and check nonempty approved outward text and absence of internal content in all parts. Verify interruption recovery and rollback on upgrades, uninstall or relocation as applicable. Recheck originals and approval immediately before any separately authorized release action. Missing files, any failed cell, expired evidence or mismatched identity block tagging and distribution.
