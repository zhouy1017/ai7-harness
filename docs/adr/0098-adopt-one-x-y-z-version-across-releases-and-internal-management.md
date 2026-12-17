---
status: accepted — proposed by the Commander on 2026-10-24 at the Owner's request (「现在开始给本项目制定一套x.y.z为基础的版本号管理机制，并且确保在打包发布与内部管理都统一」) and accepted by the Owner the same day (「同意建议并开始工作」) with every recommended choice, which this record names as its acceptance
date: 2026-10-24
deciders: Owner
amends: ADR 0093 §One identity, three meanings (adds when the software version is raised and the version ledger; identity and publication rules unchanged); ADR 0054's Initial v1.0.0 Development Milestone Boundary (clarified as a development record that is not software version 1.0.0); the development plan's programme naming; Git conventions §Tags and releases; Change Brief §Pull-request closure; Orca dispatch §5
---

# 0098 · Adopt one x.y.z version across releases and internal management

> [ADR 0112](0112-verify-both-windows-packages-before-tagging-and-promote-the-published-commit.md) amends §4 at the [Gate 0 cutover](../development/releasing.md#gate-0-cutover). The version scheme remains in force. Approval of the change does not execute a branch operation or release.

On 2026-10-24 the Owner asked for an x.y.z-based version-management scheme that is the same for packaging and releases as for internal management, and accepted the scheme below with every recommended choice. Until this record three namings coexisted: root `package.json` 0.1.0 with the build identity and the `vX.Y.Z` tag rule of [ADR 0093](0093-automate-nightly-packages-and-windows-version-tag-releases.md) (no tag, release or GitHub milestone had ever been created), the development plan's "v3.2-R2" and "Wave N" names, and the historical "Initial v1.0.0 Development Milestone" boundary of [ADR 0054](0054-defer-macos-evidence-until-after-initial-v1-0-0-development-milestone.md), which is a development record and not a release. One version now names the software everywhere.

## Decision

### 1 · One version, owned by `package.json`

The software version is the SemVer-shaped `x.y.z` in root `package.json` (`version`), as ADR 0093 already states. It is the one name used by the source, the build identity and native package metadata, the GitHub Release tag (`vX.Y.Z`, prerelease `vX.Y.Z-rc.N`), the development plan's wave targets, PROGRESS's checkpoint, GitHub milestones and the placement of feature and slice Issues. Data Version keeps its separate compatibility meaning ([ADR 0079 §1](0079-record-the-owner-s-decisions-of-2026-09-10-on-storage-policies-export-egress-providers-and-samplebooks.md)) and is shown beside the software version, never folded into it. The build number (commit count) and the source commit identify a build of a version; a nightly build has no version of its own.

### 2 · What raises which component

> **Wave 1 only.** In the 2026-12-15 version decision for [#1767](https://github.com/zhouy1017/ai7-harness/issues/1767), the Owner directed 「就在0.7.10基础上增加版本号」. This integration uses **0.7.11 Alpha** for the redesign. The usual feature-wave increment resumes after this integration. The decision concerns numbering only.
>
> **Until the Owner says otherwise, from Wave 3.** On 2026-12-17 the Owner directed the project to stay on `0.8.x` ([#1932](https://github.com/zhouy1017/ai7-harness/issues/1932)). A feature wave raises `z` in that series, so Wave 3 is **0.8.1 Alpha**. This too concerns numbering only.

- **x (major)** — a new product generation the Owner declares, or an incompatible Data Version change that needs migration with backup. Pre-1.0 the product is `0.y.z`.
- **y (minor)** — one integrated wave. Every wave's final integration PR into `dev` raises `y` by one; features enter the software only through a minor increment.
- **z (patch)** — a fix-only integration between waves, or a hotfix of a released version. A patch never carries a feature.
- **`-rc.N`** — the release candidates that precede a stable tag of the same `x.y.z`, as ADR 0093 publishes them.

### 3 · The route to 1.0.0

Wave 21 and Wave 22 integrated as 0.2.0 and 0.3.0. The Owner revised the original Wave 23 target to 0.5.0 Beta under [#1279](https://github.com/zhouy1017/ai7-harness/issues/1279). Software 1.0.0 requires completed human testing and explicit Owner authorization. The Initial v1.0.0 Development Milestone Boundary of ADR 0054 (`c2f4fff3`, 2026-10-18) remains a historical development record. The [ledger](../development/versioning.md#version-ledger) records actual integrations.

### 4 · Process

- **Wave integration raises the version.** The Commander's wave-to-`dev` integration PR raises `package.json` to the wave's version, adds the row to the version ledger in [versioning](../development/versioning.md) (version, status, wave or scope, integrated `dev` commit, tag/release state), states the version in PROGRESS and in the Change closure's `Version` line, and leaves packaging to the queue's verified final `dev` commit under ADR 0093.
- **The Owner controls tagging and publication separately.** The version in `package.json` at the exact integrated commit must match the tag. After cutover [ADR 0093](0093-automate-nightly-packages-and-windows-version-tag-releases.md) as amended requires acceptance of both Windows packages before every tag, including RCs and hotfixes.
- **`main` is the release line.** The [one-time history repair](../agents/development-lines.md#one-time-history-join) joined `main` into `dev` on 2026-12-17 and left no commits unique to `main`. For a stable version preflight the fast-forward before tagging. Only after verification, publication and a separate exact Owner grant may `main` fast-forward to the very commit named by the tag. RCs do not move `main`. An equal-tree squash cannot replace that fast-forward.
- **Internal management uses the same names.** A version milestone groups the feature and slice Issues of its wave and closes when its version is integrated. The development plan and PROGRESS name waves with their target versions.
- **A local check compares version numbers.** `tools/check-version.mjs`, run by `pnpm run check`, compares `package.json` with the latest non-planned ledger row and the candidate or integrated version in PROGRESS. It checks any next version and planned wave pairs against the plan. It cannot establish merge, Gate or release status.

## Consequences

- Version 0.1.0 names everything integrated through Wave 20 and the governance wave that carries ADR 0097 and this record; Wave 21's integration PR is the first to raise `package.json`, to 0.2.0.
- Readers see one number: a release note, an installer's properties, 设置 › 数据与存储, PROGRESS, the plan and a milestone all say the same version, and Data Version stays beside it as the compatibility fact.
- A hotfix of a released version takes a patch number, its own verification, original packages, tag and publication.
- Planning names that were not versions ("v3.2", "Wave N" alone) disappear from current documents; history keeps them.

## Clauses amended

| Owner | Affected clause and replacement |
| --- | --- |
| [ADR 0093](0093-automate-nightly-packages-and-windows-version-tag-releases.md) §One identity, three meanings | Unchanged identity; this record adds when `package.json` is raised (§2, §4) and the version ledger. |
| [ADR 0054](0054-defer-macos-evidence-until-after-initial-v1-0-0-development-milestone.md) Initial v1.0.0 Development Milestone Boundary; [milestone record](../development/milestone-1.0.0-scope.md) | A development record, not software version 1.0.0 (§3); the term and the record are unchanged. |
| [Development plan](../development/development-plan.md) programme naming and wave items | Waves carry their target versions; "v3.2" is retired (§3); the integration contract states the bump-and-ledger rule (§4). |
| [Versioning](../development/versioning.md) | Gains the scheme and the version ledger (§4). |
| [Git conventions](../agents/git-conventions.md) §Tags and releases; [Change Brief](../agents/change-brief.md) §Pull-request closure; [Orca dispatch](../agents/orca-dispatch.md) §5 | The tagged version equals `package.json` at that commit, raised at wave integration; `main` is the release line; the closure records the version; the Commander raises the version in the integration PR (§4). |
| [PROGRESS](../../PROGRESS.md), [README](../../README.md), documentation routers | State the integrated version and any approved next version and route to this record. |

## What this record does not do

This decision alone creates no milestone, tag, release or `main` promotion. It preserves build identity, native projections and ADR 0054’s historical term and grants no product authority.
