# Software, data and build identity

Issue [#1015](https://github.com/zhouy1017/ai7-harness/issues/1015) unifies source, build, package and running-app identity. [ADR 0079](../adr/0079-record-the-owner-s-decisions-of-2026-09-10-on-storage-policies-export-egress-providers-and-samplebooks.md) and [ADR 0105](../adr/0105-fold-the-storage-baseline-undo-by-editor-step-and-upgrade-in-app.md) own data compatibility and upgrade. [ADR 0097](../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) keeps delivery Windows-only.

[Releasing](releasing.md#current-controls) distinguishes the current [ADR 0093](../adr/0093-automate-nightly-packages-and-windows-version-tag-releases.md) automation from [ADR 0112](../adr/0112-verify-both-windows-packages-before-tagging-and-promote-the-published-commit.md) after [Gate 0 cutover](releasing.md#gate-0-cutover). Every RC, stable or patch tag then needs prior acceptance of both exact packages, with their embedded version equal to the tag minus `v`. A new packaging attempt at the same commit needs fresh acceptance. A stable release needs fast-forward preflight before tagging and separate promotion authority after publication. RCs leave `main` unchanged.

## Version scheme (ADR 0098)

One `x.y.z` in root `package.json` names the software in the source, build, native metadata, release tag, plan, PROGRESS and milestones ([ADR 0098](../adr/0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md)). `x` rises for a new product generation or incompatible Data Version change, `y` for an integrated feature wave and `z` for a fix-only integration or hotfix. `-rc.N` precedes a stable version. A nightly build has no version of its own. The Commander raises the software version and adds its row in the final wave integration PR.

`tools/check-version.mjs` compares the complete `x.y.z` or `x.y.z-rc.N` in the package, ledger, PROGRESS and planned wave pairs. For each core version, RC numbers start at a positive integer without leading zeros and increase numerically before the stable row. The checker accepts candidate and integrated wording. Confirm integration from the PR and commit, tagging from its separate authorization and creation event, and publication from the release record.

Wave 23 integrated **0.5.0 Beta** under [#1279](https://github.com/zhouy1017/ai7-harness/issues/1279) and [#1280](https://github.com/zhouy1017/ai7-harness/issues/1280). S0–S9 retained `0.4.1`. [PR #1301](https://github.com/zhouy1017/ai7-harness/pull/1301) and [S10 evidence](wave23-beta-evidence.md) retain the exact Windows package checks for build563/source537f7365 and product432267ce/build603. [PR #1302](https://github.com/zhouy1017/ai7-harness/pull/1302) records integration. Schema revision 107 kept Data Version 1 and software `0.5.0`. Software `1.0.0` still requires human acceptance and explicit Owner authorization.

## Version ledger

| Version | Status | Wave or scope | Integrated dev commit | Tag / release |
| --- | --- | --- | --- | --- |
| 0.1.0 | integrated | Waves 1–20 and the governance wave `codex/integration-1098` (ADR 0097, ADR 0098) | `a40bf0b8acc4f67b14df08670df80dc509386978` and its successors until Wave 21 integrates | none |
| 0.2.0 | integrated | Wave 21 — the core completes and procedures become editable (W21-S1–S9, PRs #1182–#1187, #1190–#1193) | `9b40a6e8fef878167c6e226948fb4320cd7d8321` ([PR #1195](https://github.com/zhouy1017/ai7-harness/pull/1195)) | none |
| 0.3.0 | integrated | Wave 22 — desk work and derived deliverables (W22-S1–S10, PRs #1199, #1201–#1203, #1206–#1209, #1211, #1212, #1214, #1216, #1219, #1220, #1222) | `d01b5fc0fb6c95f5b793787d9ae29dcf4a95d16c` ([PR #1224](https://github.com/zhouy1017/ai7-harness/pull/1224)) | none |
| 0.4.0 | integrated | Wave 22b — the Wave 22 follow-up: Provider Processing v32 / active set v23, the admitted channels made usable, the search 备用来源 and the F-25 / F-27 maintenance sub-wave (W22b-A1–A3, PRs #1241, #1258, #1265; F-25 #1243, #1244; F-27 #1242, #1245–#1249, #1254–#1257, #1263, #1264, #1266, #1269, #1270) | the squash commit of the Wave 22b pull request on `dev`, named in that PR's closure (this row is raised by the candidate under orca-dispatch §5) | none |
| 0.4.1 | integrated | Hotfix between Wave 22b and Wave 23 — the ordinary-production service failed closed on the duplicated endpoint hosts of the v32 bindings ([#1274](https://github.com/zhouy1017/ai7-harness/issues/1274)); fix only, no feature | the squash commit of the hotfix pull request on `dev`, named in that PR's closure | none |
| 0.5.0 | integrated | Wave 23 — functional Beta (S0–S10, #1279, #1280–#1290); human testing pending | the dev squash commit recorded in [PR #1302](https://github.com/zhouy1017/ai7-harness/pull/1302); this row is raised by that integration candidate under orca-dispatch §5 | none |
| 0.6.0 | integrated | Wave 24 — UI 对齐 and Wave 23 human-feedback fixes ([#1313](https://github.com/zhouy1017/ai7-harness/issues/1313), [#1303](https://github.com/zhouy1017/ai7-harness/issues/1303)); human acceptance pending | the dev squash commit recorded in [PR #1367](https://github.com/zhouy1017/ai7-harness/pull/1367); this row is raised by that integration candidate under orca-dispatch §5 | none |
| 0.6.1 | integrated | Wave 24b — Owner-authorized Beta feedback closure ([#1373](https://github.com/zhouy1017/ai7-harness/issues/1373), all 13 child Issues); human acceptance pending | `b3fe090d3ba41a841bd0b1485bb5d4835018d25c` ([PR #1398](https://github.com/zhouy1017/ai7-harness/pull/1398)) | none |
| 0.6.2 | integrated | Owner [#1400](https://github.com/zhouy1017/ai7-harness/issues/1400) five-batch Beta closure (#1401–#1414; batch PRs #1417, #1418, #1421, #1422, #1424); human acceptance pending | `80845316e3d0a1c020f5f85bd4e1b76d7398bb07` ([PR #1425](https://github.com/zhouy1017/ai7-harness/pull/1425)) | none |
| 0.6.3 | integrated | Owner [#1426](https://github.com/zhouy1017/ai7-harness/issues/1426) after-wave-24c Beta closure (#1427–#1431; slice PRs #1436–#1440); human acceptance pending | `1d2487cda357118d4e619e5d2d077ade4ade9f43` ([PR #1442](https://github.com/zhouy1017/ai7-harness/pull/1442)) | none |
| 0.6.5 | integrated | Owner [#1444](https://github.com/zhouy1017/ai7-harness/issues/1444) fix-only Beta closure of the two known 0.6.3 issues (#1445, #1446; slice PRs #1447, #1448); human acceptance pending | `6fdb6a8bcadb6be58c82d10c22788faa16bf186d` ([PR #1457](https://github.com/zhouy1017/ai7-harness/pull/1457)) | none |
| 0.7.0 | integrated | Owner [#1459](https://github.com/zhouy1017/ai7-harness/issues/1459) R1 Alpha (#1451, #1452, #1454, #1435; slice PRs #1460, #1461, #1462, #1465, #1466; repair #1469); human acceptance pending | `2026a9ee952133e8927649419d3f537d6117d798` ([PR #1468](https://github.com/zhouy1017/ai7-harness/pull/1468)) | none |
| 0.7.1 | integrated | Owner [#1472](https://github.com/zhouy1017/ai7-harness/issues/1472) R2 Alpha (#1470, #1453, #1471, #1475, #1455, #1476, #1491; slice PRs #1473, #1480, #1474, #1478, #1477, #1485, #1487, #1488, #1489, #1493; stage repairs #1482, #1484, #1486, #1490 / PR #1492) | `dev@1654f386` ([PR #1495](https://github.com/zhouy1017/ai7-harness/pull/1495)) | none |
| 0.7.2 | integrated | Owner [#1496](https://github.com/zhouy1017/ai7-harness/issues/1496) R3 Alpha (#1433, #1434, #1497, #1498, #1500; #1504 repairs, #1508 and #1510; PRs #1499, #1501, #1502, #1503, #1505, #1507, #1509, #1511, #1512, #1514); human acceptance pending | `dev@790acbcbde8ca268217b152194f83241d1f13d10` ([PR #1515](https://github.com/zhouy1017/ai7-harness/pull/1515)) | none |
| 0.7.3 | integrated | Owner [#1517](https://github.com/zhouy1017/ai7-harness/issues/1517) R4 Alpha. Interface lane: #1518–#1531, #1542–#1546, the #1504 remainder, #1592 and the verification tooling #1602 and #1614 (PRs #1559, #1563, #1560, #1574, #1570, #1576, #1587, #1575, #1572, #1562, #1605, #1561, #1571, #1606, #1567, #1565, #1589, #1568, #1594, #1597, #1596, #1612, #1578, #1613, #1603, #1615, #1618). Service lane: #1532–#1537, #1573, #1556, #1557, #1538, #1074, #1506, the #1152 audit, #1599 and ADRs 0105–0107 (PRs #1558, #1564, #1566, #1577, #1584, #1569, #1580, #1586, #1591, #1581, #1583, #1595, #1593, #1601, #1600, #1607, #1609, #1610, #1611) | `dev@3031f87a1b7cf01899ff25e99fba94867d4ad31c` ([PR #1619](https://github.com/zhouy1017/ai7-harness/pull/1619)) | none |
| 0.7.4 | integrated | Owner [#1539](https://github.com/zhouy1017/ai7-harness/issues/1539) interface and pages round (Batches 0–5: #1551, #1553, M1, #1604, T1, #1547–#1550, #1552, #1554, I-1a/b, I-2, I-3, S-imp, I-4a/b, I-5a/b, I-6, I-7, I-8, I-9, I-10, I-11, I-12, N.1, #1616), integrated into codex/integration-0.8.0 | codex/integration-0.7.4@66b81f68b8ba95a55a129f5dbf8f44dddf2c113b | none |
| 0.7.9 | integrated | Alpha trial baseline combining the [0.7.4 interface round](https://github.com/zhouy1017/ai7-harness/issues/1539), [R5](https://github.com/zhouy1017/ai7-harness/issues/1540) upgrade, undo, history, 字表与词表 and Underlying Flash Service, review feedback, native search and skills. Service protocol 207, database revision 120, Data Version 2 | `dev@80e21ec698d0a9e3d762d4ab7b668fda6d3dd2da` ([PR #1754](https://github.com/zhouy1017/ai7-harness/pull/1754)) | none |
| 0.7.10 | integrated | Alpha, fix-only. Gate 0 front stage ([#1831](https://github.com/zhouy1017/ai7-harness/issues/1831)): verification, dispatch and release rules, test and tool deliveries, and the one approved product fix [#1845](https://github.com/zhouy1017/ai7-harness/issues/1845) ([#1846](https://github.com/zhouy1017/ai7-harness/pull/1846)). Service protocol 207, database revision 120, Data Version 2 | `dev@7f25ea114041a0e03181f513b81c11d6a7aa56d6` ([PR #1874](https://github.com/zhouy1017/ai7-harness/pull/1874)) | none |
| 0.7.11 | integrated | Alpha. Wave 1 of the redesign ([#1767](https://github.com/zhouy1017/ai7-harness/issues/1767)), including the two review corrections, the book brief, comprehensive review, a shared ledger and three delivery views. Service protocol 209, database revision 122, Data Version 2 | `dev@37eb5b80eeb62e79626d1cfd1ee5633cbe1f6bfc` ([PR #1889](https://github.com/zhouy1017/ai7-harness/pull/1889)) | none |
| 0.8.0 | integrated | Alpha. Wave 2 ([#1902](https://github.com/zhouy1017/ai7-harness/issues/1902)) brings a returned manuscript, its Word replies and the previous editorial decisions into the same workspace. Protocol 210, database revision 123, Data Version 2 | `dev@b387c1405ebd7733a51ade0183be8e5aee4387ff` ([PR #1929](https://github.com/zhouy1017/ai7-harness/pull/1929)) | none |
| 0.8.1 | integrated | Alpha. Wave 3 ([#1932](https://github.com/zhouy1017/ai7-harness/issues/1932)): confirmed author and editor identity, six-layer rule arbitration, learning from rework, reading again with another model, comparison over whole deliverables and faster long manuscripts. Protocol 213, database revision 125, Data Version 2 | the dev squash commit recorded in [PR #1971](https://github.com/zhouy1017/ai7-harness/pull/1971); this row is raised by that integration candidate under orca-dispatch §5 | none |
| 0.8.2 | integrated | Alpha. [Audit repairs](https://github.com/zhouy1017/ai7-harness/issues/1985) and [editor trials](https://github.com/zhouy1017/ai7-harness/issues/2005). Protocol 214, database revision 125, Data Version 2 | the dev squash commit of the repair integration candidate under orca-dispatch §5 | none |

### 0.8.2 Alpha

The 0.8.x repair line stays on Windows and Electron. Protocol 214 carries import and recovery information, task progress, cancellation choices and model selection for a single task. Historical reports retain their original identity. New local checks omit context-dependent homophone guesses. The [static handover](08-repair-handover.md) records the distinction between settled history and fresh permission. No package promotion, tag or release accompanies this version change.

### 0.8.1 Alpha

The Owner directed on 2026-12-17 that development stay on 0.8.x, an exception to the feature-wave increment recorded in [ADR 0098](../adr/0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md#decision). Database revision 124 adds the author and editor records, their links to Books and the events over them. Revision 125 adds the two append-only records of a model comparison. Both are additive, and Data Version stays at 2. Service protocol 211 adds the identity operations and the coverage and learning fields, 212 the comparison operations and 213 rules for a confirmed person and the note that explains a ruling. [#1932](https://github.com/zhouy1017/ai7-harness/issues/1932) records integration and trial evidence. No tag or release is authorized.

### 0.8.0 Alpha

Wave 2 resumes the feature-wave increment under [ADR 0098](../adr/0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md#decision). Database revision 123 adds records for reply files and claims, editorial agreements and reminders, and the editor’s confirmation or withdrawal of a return. Data Version stays at 2. Service protocol 210 adds the return operations, including the two desktop file choices. [#1902](https://github.com/zhouy1017/ai7-harness/issues/1902) records integration and trial evidence. No tag or release is authorized.

### 0.7.11 Alpha

The complete Windows matrix and package record passed together in [run 49782596793](https://github.com/zhouy1017/ai7-harness/actions/runs/49782596793) on `dev@7dbecb911589ca763389a269fd887a9f7266eb4a`. The fixed local trial build was refreshed from this commit. The Owner has not authorized a release.

The Owner chose to increment 0.7.10 for this wave on 2026-12-15. The [Wave 1 exception to ADR 0098](../adr/0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md#decision) applies to the development version only. Version 0.7.10 was integrated through [PR #1874](https://github.com/zhouy1017/ai7-harness/pull/1874) and used to refresh the local trial build. It has no release tag. [PROGRESS](../../PROGRESS.md#current-checkpoint) records the scope of each build.

### 0.7.9 Alpha baseline

On 2026-12-14 the Owner's one-time decision brought candidate `c5b698584340aa5aaf6b66b0d4b5159ac510fdaa` (build 1321) unchanged to `dev` via #1754 (build 494) and separately to `main@7adc61b30cb7ca305d3c2e5d9e3d1cc3ef8949bb` via [PR #1830](https://github.com/zhouy1017/ai7-harness/pull/1830) (build 21). All three share tree `60682e3b3b847993b27e680010f538fbeb86c36e`. Their histories, build identities and verification evidence remain distinct. This is the editor trial and development baseline. There was no version tag or GitHub Release. The exception ended with those integrations. The [join of 2026-12-17](../agents/development-lines.md#one-time-history-join) later made that `main` commit an ancestor of `dev`. The historical branch name `codex/integration-0.8.0` did not reserve a future version.

[#1767](https://github.com/zhouy1017/ai7-harness/issues/1767) records the candidate's offline pass (`20261213-062418`, checks, units, build, 15 desktop Journeys and three service groups).

Four hosted PR Gate runs for candidate `c5b698584` ended in `startup_failure` with zero jobs each ([49076446889](https://github.com/zhouy1017/ai7-harness/actions/runs/49076446889), [49078137569](https://github.com/zhouy1017/ai7-harness/actions/runs/49078137569), [49224201667](https://github.com/zhouy1017/ai7-harness/actions/runs/49224201667), [49224668026](https://github.com/zhouy1017/ai7-harness/actions/runs/49224668026)). Each run's annotation identifies [GitHub's default restriction on `pull_request_target` in public repositories](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution). The API returned no linked PR for any of the four, so the evidence is attributed to the candidate SHA. None produced a product verdict.

The [nightly result for `dev@80e21ec69`](e2e-journeys.md#evidence-at-the-integrated-079-baseline) covers the merged commit separately. That result, the candidate's offline pass and editor trials leave live model quality, unified recording and release acceptance unproven.

### Earlier integrations

Wave 24b → 0.6.1 Beta (the Owner's explicit #1373 target) is delivered on `dev` at `b3fe090d` through PR #1398 with schema 109, protocol 198 and Data Version 1.

#1400 → 0.6.2 Beta (the Owner's explicit #1400 target) is delivered on `dev` at `80845316` through PR #1425 with schema 111, protocol 200 and Data Version 1.

#1426 → 0.6.3 Beta (the Owner's explicit #1426 target) is delivered on `dev` at `1d2487cd` through PR #1442 with schema 113, protocol 201 and Data Version 1.

#1444 → **0.6.5 Beta** (the Owner's explicit number, 「标记为版本0.6.5beta」; 0.6.4 is intentionally unused) is delivered on `dev` at `6fdb6a8b` through PR #1457 with schema 113, protocol 201 and Data Version 1.

#1459 → **0.7.0 Alpha** (the Owner's R1 number) is delivered on `dev` at `2026a9ee` through PR #1468 with schema 113, protocol 202 (PR #1462 adds `guessed-anchor` to `ProposalDraftBatchProjection.excluded.reason`) and Data Version 1.

#1472 → **0.7.1 Alpha** is delivered at `dev@1654f386` through [PR #1495](https://github.com/zhouy1017/ai7-harness/pull/1495). Protocol 203 records reasoning effort in role inputs/settings (#1478), one-step review launch, scoped execution choice and frozen labels (#1487), six task launches, preview, remembered choices and result labels (#1488), and optional analysis `planEnvelope.procedureContent { editorInstruction, exemptionRules }` (#1489). #1491 / PR #1493 makes pre-start and frozen plans name this start’s model service and 「模型@思考强度」 from the chosen execution, without changing IPC or persisted plan digests. Schema 115 includes the two additive in-place migrations, 113 → 114 (#1478) and 114 → 115 (#1487); Data Version stays 1. No tag or release is claimed.

#1496 -> **0.7.2 Alpha** is the Owner's R3 number and is delivered at `dev@790acbcb` through [PR #1515](https://github.com/zhouy1017/ai7-harness/pull/1515). Protocol **204** closes the review synthesis/run/report/attention projections (#1503), optional non-activating Book-open IPC and `held-elsewhere` result (#1507), and optional frozen baseline-synopsis context on plan projections (#1512). Schema **116** includes #1503's single in-place 115 -> 116 migration; the delivery adds none and Data Version remains **1**. The closure PR records the final exact-head verification and the dev merge; no tag or release is claimed. The November 16–17 plan was R4 → 0.7.3, the interface and pages round → 0.7.4 and R5 → 0.8.0 ([#1516](https://github.com/zhouy1017/ai7-harness/issues/1516)); it put one human test after all of it.

#1517 -> **0.7.3 Alpha** is the Owner's R4 number and is delivered at `dev@3031f87a` through [PR #1619](https://github.com/zhouy1017/ai7-harness/pull/1619); its two lanes were merged on `codex/integration-0.7.3`, the service lane joining three times (`cef864f1`, `52f1cde3`, `e878be99`). Protocol **205** adds `generateReviewSynthesis` and three optional fields on the review synthesis projection (#1506, PR #1595); it is the round's one protocol change. Schema stays **116** — no R4 slice adds a migration — and Data Version remains **1**. That pull request records the final exact-head verification at the closure tip `1b16f224`; the fixed human-test folder was refreshed with the tester's data preserved. No tag or release is claimed.

## Canonical inputs

Root [`package.json`](../../package.json) owns software version `0.8.2` and `ai7.dataVersion` **2**. [The Data Version implementation](../../src/service/data-version.ts) keeps the compatibility freeze and classifies revision 117 as the breaking fold and 118–125 as additive. The [database revision](../../src/service/baseline-schema.ts) is **125** and [service protocol](../../src/shared/protocol.ts) is **214**. An ordinary rebuild does not create a software upgrade. Build identity is independent of store-version records, backup manifests and migration decisions.

`pnpm run version:identity` prints this closed shape:

```json
{
  "schema": 1,
  "softwareVersion": "0.8.2",
  "dataVersion": 2,
  "buildNumber": 1234,
  "sourceCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "dirty": false
}
```

The displayed count/SHA are illustrative. `tools/build-identity.mjs` exports `readBuildIdentity(root, { requireClean = false } = {})`, returning that shape asynchronously. `buildNumber` is `git rev-list --count HEAD`: all reachable ancestors, including merged parents and HEAD itself. It is neither first-parent count nor branch height. The full SHA distinguishes commits with equal counts; the count alone is not a globally unique identifier and can fall on a different history. Detached checkouts give the same identity. No clock, host, CI run/attempt or ambient `BUILD_NUMBER` affects it. Git replacement objects are disabled and grafted history is refused.

Full Git history is a build input. A shallow clone fails with `AI7_BUILD_IDENTITY_SHALLOW_HISTORY`; fetch full history (`git fetch --unshallow` for an existing shallow clone, or checkout `fetch-depth: 0` in the existing workflows). Missing Git/history or malformed/missing package identity fails instead of producing build zero or Electron's version. Background guests receive the complete source Git bundle. No build fetches missing source history itself.

Dirty means staged, unstaged or untracked nonignored files, including submodule changes. Local `build`/`inspect` supports dirty work and labels it `本地修改（未提交）`; ignored generated outputs and dependency caches do not dirty the source. `pnpm run version:identity --require-clean` and every packaging invocation refuse dirty source with `AI7_BUILD_IDENTITY_DIRTY_SOURCE`.

## Build and runtime

`build` validates one identity, writes `dist/build-identity.json`, and embeds the same value in main, service and renderer. Main and service validate the persisted manifest against their compiled identity before opening ordinary product data. Main additionally checks build-embedded SHA-256 digests of the service, preload and renderer outputs before choosing a data root, refusing mixed files even when their software and Data Versions match. Missing, malformed or mismatched manifests or bound outputs fail startup. The service uses this software version for its unchanged compatibility records. Help › About and Settings › Data and Storage show software version, Data Version and build provenance separately; they reject a service software/Data Version mismatch. The full SHA and dirty marker also reach diagnostics and new crash records. Older crash records retain unknown provenance rather than borrowing the current build's identity; contradictory recorded software/build identities also retain unknown provenance. The service IPC shape remains unchanged.

The bound files are `main/preload.cjs`, `service/index.mjs`, `renderer/index.html`, `renderer/renderer.js` and `renderer/styles.css`. Their digests are compiled into main after those outputs are built. This detects missing/stale components at startup, including replacing a renderer with an earlier build of the same software version. It is not signing or an attestation: it does not authenticate the source, cover every dependency or detect files changed after startup validation.

Packaging rebuilds clean source, checks the persisted identity, and copies it unchanged to the packaged `dist/build-identity.json`. The staged application `package.json` also contains `ai7.dataVersion` and `ai7.buildIdentity`. Self-check reports the identity. CI run and attempt belong to release provenance outside the identity, so reruns of one clean source commit do not change it.

## Native versions and unsigned resources

`nativeBuildVersions(identity)` projects the canonical identity into native numeric constraints:

| Field | Projection |
| --- | --- |
| Windows executable/NSIS numeric version | `major.minor.patch.buildNumber` |
| macOS `CFBundleShortVersionString` | Software SemVer's numeric `major.minor.patch` core |
| macOS `CFBundleVersion` | `(1 + floor(n / 10000)).(floor(n / 100) % 100).(n % 100)` for count `n` |

For count 1234, macOS receives `1.12.34`; count 10000 becomes `2.0.0`. This reversible encoding obeys Apple's positive first component and 4/2/2 digit limits, including before software 1.0.0. The complete SemVer (including prerelease), count, Data Version, SHA and dirty flag are retained as `AI7SoftwareVersion`, `AI7BuildNumber`, `AI7DataVersion`, `AI7SourceCommit`, `AI7Dirty` in the macOS plist and in the shared manifest. See Apple's [bundle-version reference](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/CoreFoundationKeys.html#//apple_ref/doc/uid/TP40009249-SW18).

The macOS projections stay in the build-identity code for a later resumption; no macOS package is built while [ADR 0097](../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) holds. The admitted software core has at most four digits per component. Windows count is capped at 65535; higher counts fail packaging with `AI7_BUILD_IDENTITY_WINDOWS_VERSION_OVERFLOW`, requiring an explicitly revised encoding instead of truncation. Build identity itself retains the full safe integer count. Both `buildNumber` and `buildVersion` are passed explicitly to electron-builder so hosted environment variables cannot substitute for them.

The actual pinned `electron-builder` / `app-builder-lib` **26.15.3** implementation was inspected: `out/appInfo.js` selects explicit build fields; `out/winPackager.js` skips all editing for `signAndEditExecutable: false`, while `signExecutable: false` preserves resource edits and bypasses signing; `out/util/resEdit.js` edits PE resources through the already-locked `resedit` JavaScript dependency; `out/macPackager.js` uses explicit `bundleVersion` and `bundleShortVersion`; NSIS uses the numeric Windows projection. Thus Windows enables resource editing and disables signing. It acquires no rcedit, signing bundle or new dependency. The existing declared, digested packager archives and offline packaging boundary remain in force. macOS signing/notarization remain disabled in this development package path.

## Verification

Focused unit checks cover full merge ancestry, detached/dirty/shallow/missing source, replacement/grafted/incomplete history, identity validation, persisted/compiled disagreement, missing/stale bound components, editor version mismatch, prerelease diagnostics and historical provenance, native overflow and numeric mapping. The package unit test runs the pinned builder's real Windows resource-editing path on a synthetic PE and reads back its numeric/string resources while refusing any signing call. Run `pnpm exec vitest run tests/unit/build-identity.test.ts tests/unit/package.test.ts tests/unit/help-screen.test.ts tests/unit/diagnostics.test.ts`, then the normal `check` and `build` commands. These developer checks add no hosted gate. Follow [CI and test boundaries](../agents/ci-test-boundaries.md) for applicable guest verification and [releasing](releasing.md#isolated-package-acceptance) for actual packages. Never launch foreground Electron for metadata inspection.
