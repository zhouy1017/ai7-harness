# Nightly packages and Windows version-tag releases

Windows x64 ships as an unsigned NSIS installer and portable ZIP. Stable `vX.Y.Z` releases are normal GitHub Releases. RC `vX.Y.Z-rc.N` releases are prereleases and never latest. Disclose the unsigned status in both. A checksum cannot establish a publisher's identity. [ADR 0097](../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) defers the entire macOS platform until explicit Owner resumption.

## Current controls

**GitHub publication is paused.** On 2026-12-14 at 09:55 UTC the Commander disabled [Publish Windows release](https://github.com/zhouy1017/ai7-harness/actions/workflows/release.yml) (workflow `391446794`, confirmed `disabled_manually`). At the pause there were no tags, releases, drafts or pending publication runs. The last [nightly-triggered run](https://github.com/zhouy1017/ai7-harness/actions/runs/49251111889) completed tag selection and skipped publication. The other four workflows remained active. Branch protection and the PR trigger restriction were unchanged. A read on 2026-12-15 found the workflow still `disabled_manually`, with no tag or release.

**Nightly verification and packaging remain active** under [ADR 0093](../adr/0093-automate-nightly-packages-and-windows-version-tag-releases.md). [Run 49243214861](https://github.com/zhouy1017/ai7-harness/actions/runs/49243214861) passed the full Gate and packaged merged `dev@80e21ec69` with the [J-01 coverage limit](e2e-journeys.md#evidence-at-the-integrated-079-baseline). Hosted packaging rebuilds with `--build-only` and launches neither package. It provides no L4 acceptance or authority to tag or publish. The fixed human-test folder remains a development snapshot.

**The publication logic differs by commit.**

- **`dev@80e21ec69`, before the front stage lands.** `release.yml` reacts to version-tag pushes and to nightly `workflow_run` completion. Its `tools/release.mjs` can reconcile an unpublished tag on completion, select the latest completed run with matching source, and wait for nightly packages.
- **`codex/integration-bc-g0` since [#1853](https://github.com/zhouy1017/ai7-harness/pull/1853) (`64521afa9`).** Nightly reconciliation, waiting, latest-by-SHA selection and the publication job are removed. [`release.yml`](../../.github/workflows/release.yml) keeps one read-only job for the first attempt of a version-tag creation push. The `select` and `publish` commands of [`tools/release.mjs`](../../tools/release.mjs) always refuse, because no trusted source of prior acceptance and authorization is connected. The binding checks have run only against offline substitutes.

Neither version can publish a qualified release today. Landing the new files on `dev` does not isolate old events: a rerun, or a tag on an older commit, still uses the workflow file of its own commit. Keep the workflow disabled until the [cutover steps](#gate-0-cutover) are met.

The existing queue may report a failed PR candidate and still produce final `dev` inspection packages if resolution, final Gate and packaging all succeeded in order in the same attempt. A PR, fork, candidate ref or standalone full Gate cannot supply the files. The queue's initial `head_sha` may predate merges. Use the final resolved source for package identity.

## Gate 0 cutover

[ADR 0112](../adr/0112-verify-both-windows-packages-before-tagging-and-promote-the-published-commit.md) is accepted. **The new procedure is pending [#1831](https://github.com/zhouy1017/ai7-harness/issues/1831).** The [order of 2026-12-15](../agents/orca-dispatch.md#from-gate-0-to-wave-1) opens Wave 1 without this procedure, and leaves the automation of real-package checks until a release is actually prepared. It waives nothing in this manual: before any tag, both packages, trusted prior evidence, isolation of old events and the separate tag and publication grants are still required. The offline package checks are merged ([#1865](https://github.com/zhouy1017/ai7-harness/pull/1865)), and real package acceptance stands at 0 of 4 cells. For publication, keep the existing trusted checks until the rules, runner and trusted controls are verified together on `dev`. The [trigger table](../agents/ci-test-boundaries.md#four-layer-triggers) defines verification scope after cutover. The [cutover criteria](../agents/ci-test-boundaries.md#gate-0-cutover) define the required evidence and recovery. Package acceptance adds no hosted Gate.

1. Validate governance changes with the current trusted controls. In isolation, then through the test-only cutover exercise, use one allowed pair of actual packages and the four cases below. Verify both a passing control and rejection of missing files or content, only one package passing, failed recovery, expired originals, wrong digests and a different attempt at the same SHA. Record required and completed steps, environment, control revision, rejection reasons, recovery and residual risk. Known-bad input correctly rejected is still an unqualified product. No real version tags or releases in this exercise.
2. Exercise event order with offline events and a substitute destination. An early push followed by packaging, acceptance and replay of the old event must yield **zero publication writes**. Reject a wrong version, mismatched provenance, moved tag or missing published asset. Verify that duplicate delivery adds nothing, a compliant partial draft resumes with only its missing files, stable assets match the accepted files and an RC leaves `main` unchanged. Prove that no nightly completion publishes.
3. Before enabling writes, inventory and isolate legacy pending and retryable events, unpublished tags and drafts. Block obsolete writers and retries, including runs pinned to old controls. Require explicit disposition of unresolved cases. Never import a legacy tag or draft as pre-authorized. Verify historical published assets read-only. If isolation or a critical check is unavailable, keep distribution stopped. Restore trusted validation and repeat the exercise without restoring early-tag publication.

Keep publication disabled through acceptance. Recheck the live workflow state at integration. Before any authorized reactivation, verify that the deployed trusted revision removes nightly publication, waiting and latest-by-SHA selection. Require proof that legacy events and reruns cannot write and that the isolated two-package rehearsal passed. Each release batch still needs independent acceptance, with separate Owner authorization for tagging and publication. This guide authorizes no workflow change, retry or change of protection.

## Operator sequence

After cutover, apply this order to RCs, stable releases and patches. Each version needs its own matching `package.json`, batch and evidence. Renaming an RC or substituting another build is forbidden.

1. Resolve the batch's final `dev` commit `T` once. Verify actual completion of the full admitted set and required steps at that exact commit under the trusted control revision. A PR or candidate result, even a full one, cannot qualify `T`. A missing, cancelled, stale or failed final result freezes further automatic merges, packaging and tagging. Diagnose missing evidence before retrying. For a regression, identify the introducing change, fix it or revert it forward under authorization, then run the full set on the new final commit.
2. Build both packages from clean `T` in the same queue run and attempt as the successful final Gate. Verify the [original files](#source-identity-and-artifact-verification) and reserve them for the trial and approval window. For a designated candidate or release, complete [isolated acceptance](#isolated-package-acceptance). Record the two results. A previously accepted candidate can advance only with every binding reverified.
3. For a stable version, [preflight promotion](../agents/development-lines.md#stable-promotion) to `T` before tagging. Obtain distinct Owner authorizations for this exact tag and publication. Recheck original availability and [prior acceptance](#tag-creation-and-publication), then create the tag through the controlled entry point.
4. Only the authorized creation push can publish. Recheck the original event, evidence, authorizations, tag and bytes before writing. Verify all four published assets. Only then may a stable release seek a separate Owner grant to fast-forward `main` to `T`. An RC ends at prerelease.

## Source, identity and artifact verification

`e2e-nightly-queue.yml` resolves final `dev` after the candidates, once, to a full 40-character SHA and software version. The Windows Gate job and the Windows packager consume those outputs. Full Git history is fetched by every build consumer. `tools/build-identity.mjs` supplies the canonical identity: schema, software version, Data Version, full Git ancestor-count build number, source commit and dirty status. The source must be clean, and `dist/build-identity.json` must equal that identity before assets are staged. Workflow run ID, run attempt and pre-merge workflow SHA are separate provenance fields, never substitutes for build number or source commit.

The canonical identity may admit other valid SemVer forms. Source resolution and the full Gate still run for them; this packaging/publication lane is deliberately limited to the reserved `X.Y.Z` and `X.Y.Z-rc.N` version forms. Other forms skip native packaging and cannot become releases through this lane.

The package phase uses `doctor`, `bootstrap` and the existing native packager through `release:prepare` / `tools/package.mjs --build-only`. It does not launch the packaged application or add a Gate. The existing provider-free Journeys run earlier in the full Gate. No signing or product/provider secret is supplied to packaging.

The immutable upload name is `inspection-<source-sha>-<queue-run-id>-<attempt>-win-x64`. Overwriting is disabled. The current [queue](../../.github/workflows/e2e-nightly-queue.yml) retains it for seven days. Before trials, plan to retain the original archive, both packages and their evidence through trial, approval and publication recovery. Set the required window from that schedule and obtain approval for any extension before expiry. No new duration is assumed. If the window cannot be covered, stop and arrange a fresh, fully verified batch.

| Platform | Exact nightly files | GitHub Release |
| --- | --- | --- |
| Windows x64 | `AI7-<version>-win-x64-setup.exe`, `AI7-<version>-win-x64-portable.zip`, `SHA256SUMS-win-x64.txt`, `provenance-win-x64.json` | All four files, unchanged |

Preparation requires an empty/absent `release/`. It refuses unexpected top-level files, redirected directories, linked/empty assets and populated Windows portable `data/`. Only the named files are staged; the checkout, build scratch trees, unpacked apps, self-check output, logs, credentials and product data are not uploaded. The portable archive is made before product launch.

Each provenance file records the canonical identity, repository, platform/architecture, package/lock/dependency-manifest hashes, exact queue run/attempt, workflow SHA, asset sizes and SHA-256 digests, plus explicit signing/notarization flags; `inspectionOnly` is `false` for the Windows package. These records are descriptive provenance, not signed attestations or reproducible-build claims.

Publication checks GitHub's repository/workflow/event/branch metadata, the exact attempt's final-dev jobs and their successful steps, and ordering from resolution through the Gate job to packaging. It separately verifies the artifact run/repository/workflow-head binding, exact source in names and canonical identity, the Windows file set, input hashes and every file's size/digest. Downloads use immutable artifact IDs. GitHub's archive SHA-256 is verified **before** parsing ZIP entries; digest mismatch is fatal, not a warning. Unexpected ZIP paths, extra/missing/expired/duplicate artifacts and changed bytes fail closed.

The present tag check and packaging have contents read only, and no job can write a release. A publication job added at cutover must be isolated and alone hold contents write, with Actions read. It executes trusted `dev` helper code pinned by the trusted selection, reads the candidate checkout as data, installs nothing and never executes downloaded artifacts. All third-party Actions use full commit pins; checkout does not persist credentials.

## Isolated package acceptance

For each designated batch use the host runner and isolated background Windows test guests under [ADR 0083](../adr/0083-run-every-agent-s-electron-journeys-on-the-background-test-guests.md). Verify runner capabilities first. Give each cell a disposable data root outside the checkout, separate from every editor and human-test directory. Use only admitted public test inputs and authorized offline execution. No live provider, product credential, private library, modified package, source checkout substitute or foreground desktop. If the actual package cannot run a required step under those conditions, block acceptance.

| Input | Original NSIS installer | Original portable ZIP |
| --- | --- | --- |
| Empty library | Install, launch from the installed entry, verify the per-user data location and persistence after restart. After the common checks, uninstall and confirm data survives. | Extract, launch and verify the writable relative `data/` root, then reopen and confirm persistence. |
| Separate copies of 0.7.9, revision 120, Data Version 2 | Back up, upgrade and reopen through the installed entry. Compare content, decisions and house material. Interrupt the upgrade on a fresh copy and demonstrate recovery. | Back up, replace `app/` while preserving `data/` and reopen from another location. Compare the same state. Exercise interrupted migration and restore from backup. |

**In all four cases**, check installed version, build, Data Version, runtime resources and the approved inventory and versions of bundled content. Exercise authorization and a complete review through real file export. Unpack the DOCX, check original text against the admitted source independently, verify the selected outward fields and exclude internal material. As the three delivery views ship, verify that initial review, detailed editing and final proofing reuse the same review results without rerunning. Never credit an unimplemented path.

Before each upgrade check backup readability. Keep the source intact. After an interruption reopen the recovered copy and compare text, decisions and house content. Rehearse application rollback separately from data restoration. Never assume older software can open upgraded data. Preserve later work separately for a recovery decision and never overwrite an editor's original directory by default. [ADR 0023](../adr/0023-portable-release-with-self-contained-data-root.md) owns channel storage and [ADR 0105](../adr/0105-fold-the-storage-baseline-undo-by-editor-step-and-upgrade-in-app.md) owns upgrades. The 0.7.9 cases start at Data Version 2 and cannot substitute for a required cross-version conversion test.

## Tag creation and publication

**Before creation.** A trusted verifier issues unique, tamper-evident evidence after both independent package results pass. Neither candidate code nor the tagger can self-certify those results. Before creating a tag, the controlled tagger verifies the issuer and prior issuance, checks the ref is absent, rechecks validity and both original digests, and binds the evidence to both exact Owner grants. Retain only sanitized evidence in the existing release record, outside the four distributed files.

| Binding | Required evidence |
| --- | --- |
| Source and control | Repository identity, intended tag and full software version, `T` reachable from `dev`, build number, Data Version, trusted workflow and test policy revisions, actual successful final Gate and packaging jobs, queue run ID and attempt |
| Originals | Immutable artifact ID and archive SHA-256, names, sizes and SHA-256 of the installer, portable ZIP, checksum file and provenance file, verified source metadata and expiry |
| Acceptance and authority | Two results, each covering both inputs, checks expected and completed, bundled content versions, isolated environment, verifier, trusted issuance and completion times, validity, authorized actor and separate tag and publication grants |

**Creation.** Bind the prior record and authorization reference to an annotated tag, for example by embedding the record digest. Reserve its exact object ID and target before the controlled push. Match that reservation once to the originating repository, tag ref, authorized actor and unique creation push. Use trusted event identity and ordering to prove issuance and reservation preceded that push. Reject ambiguous order. Preserve the original event identity across retries. Verify creation from an absent ref, `after` equal to the reserved tag object, and the peeled commit equal to `T`. Never rely on the tagger's date, a later version lookup or the peeled SHA alone. Legacy lightweight tags are historical. A new lightweight path would need equivalent proof of prior authorization, identity and event order.

**Selection and each write.** The trusted selector and isolated writer must independently verify the entire binding, event order, current ref and object, live grants, valid acceptance and exact original files. Serialize by tag. Accept only the original authorized creation push. Refuse updates, forced pushes, deletion, recreation, a replaced annotation even at `T`, and unknown or stale evidence. Remove nightly `workflow_run` as a publication trigger while retaining the artifact's `workflow_run` provenance checks and `verifyGate`. Select the recorded packaging run **and attempt** directly. A publication retry cannot change either value. If the bound batch is unavailable, fail immediately. Never wait for later packages, search for the latest build of `T`, rebuild or substitute manual output. Bind the draft to the event and batch at creation, before uploading. Publish only after the complete asset set and tag verify again.

## Tags, retries and recovery

| Observed state | Permitted response after cutover |
| --- | --- |
| Early or unbound tag | Reject the event and every replay permanently, even after later builds, approval or acceptance. Stop for an explicit recovery decision. Never move, delete or recreate a tag to unlock publication. |
| Missing step, failed acceptance, expired originals or changed source, artifact, bytes or attempt | Stop tagging and publication. A new batch needs full qualification from the final Gate onward. It cannot complete an old draft or inherit its event. |
| Interrupted authorized publication | Retry only the original compliant event under the same binding. Recheck the successful attempt and unexpired originals. Read back ambiguous uploads. Fill only missing files of the same draft. Existing names, uploaded states, sizes and digests must match. Stop on conflicting, failed, extra or changed assets. Never overwrite or delete. |
| Already published, including legacy releases | Read-only verification against the frozen publication record, tag object, source identity and all four durable Release asset records and digests. Expired inspection archives need no replacement for this audit. If any evidence is missing or inconsistent, stop and escalate. Never repair in place. |
| Defect after publication | Pause affected distribution, notify users of risks, provide supported recovery guidance and qualify a new patch separately. For failed promotion follow [stable promotion recovery](../agents/development-lines.md#stable-promotion). |

Record the verified version, source and batch, scope, known gaps, upgrade and recovery instructions, authorization and publication status alongside the [version ledger](versioning.md#version-ledger). Keep manuscripts, raw model responses, secrets and test payloads out of records and distributions.

## Local preparation and inspection

For source inspection use [local inspection](local-inspection.md). It requires no tag, GitHub release or package.

To inspect the release helper without preparing files, run

```text
pnpm run release:prepare -- --help
```

For authorized local preparation on a supported clean checkout with full Git history, run `doctor` and `bootstrap` first. Then run

```text
pnpm run release:prepare -- --sha <exact-commit> --version <exact-version> --gate-run <existing-run-id>
```

This builds only the current native platform and stages named files under ignored `release/upload/`. It records the supplied Gate ID without contacting GitHub or asserting remote verification. It does not remove stale `release/` content. Use a fresh checkout or inspect known generated output before moving/removing it. Local output is never accepted in place of the nightly artifact provenance.

## Technical references

GitHub documents [workflow-run/default-branch events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run), [reusable workflow caller context and token restrictions](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations), [attempt-specific workflow jobs](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt), [artifact metadata, expiry and archive download](https://docs.github.com/en/rest/actions/artifacts), [Release asset digests](https://docs.github.com/en/rest/releases/assets), [release flags and latest selection](https://docs.github.com/en/rest/releases/releases#update-a-release), and [existing-tag verification](https://cli.github.com/manual/gh_release_create). GitHub's ordinary artifact download action only warns on digest mismatch; the publication helper enforces its own fatal verification as required here.
