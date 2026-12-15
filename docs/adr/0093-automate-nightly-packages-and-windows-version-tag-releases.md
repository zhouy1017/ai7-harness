---
status: accepted
---

> [ADR 0098](0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md) owns version increments and the ledger. [ADR 0097](0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) limits the Gate, packaging and publication to Windows. [ADR 0112](0112-verify-both-windows-packages-before-tagging-and-promote-the-published-commit.md) amends tag eligibility, publication authority and recovery at the [Gate 0 cutover](../development/releasing.md#gate-0-cutover). Until then the existing controls remain in force.

# Automate nightly packages and Windows version-tag releases

On 2026-10-21 the Owner requested automatic builds after the nightly Gate passes, releases triggered by version tags, and consistent software version, Data Version and build number in GitHub and the running executable. The Owner selected **Windows releases only** and then deferred macOS releases **indefinitely, until the Owner explicitly requests resumption**. Signing readiness alone cannot lift the hold. [#1009](https://github.com/zhouy1017/ai7-harness/issues/1009) implements delivery and [#1015](https://github.com/zhouy1017/ai7-harness/issues/1015) implements identity. These decisions replaced the initial manual draft-only procedure.

## One identity, three meanings

Software version is the release SemVer in root `package.json`. A version tag must equal `v` followed by that version, using `vX.Y.Z` or `vX.Y.Z-rc.N`. Data Version keeps [ADR 0079 §1](0079-record-the-owner-s-decisions-of-2026-09-10-on-storage-policies-export-egress-providers-and-samplebooks.md)'s compatibility meaning. [ADR 0105 §§4–5](0105-fold-the-storage-baseline-undo-by-editor-step-and-upgrade-in-app.md) advanced the former Data Version 1 baseline to 2 with an in-app upgrade. A release, tag or new build does not itself change data compatibility, schema revision or protocol.

Build number is the count of commits reachable from the exact source commit in complete Git history. It is deterministic across local and hosted builds of that commit; shallow history is refused, never interpreted as a smaller build number. The full source commit disambiguates branches with the same count. A local modified checkout is visibly marked; release packaging requires clean source. GitHub run ID and attempt identify a packaging occurrence separately and never replace the source build number. [Versioning](../development/versioning.md) owns the executable format, validation and platform mappings.

Build tooling captures this identity once and carries it into the package, runtime display, diagnostics, native executable/bundle metadata and release provenance. There is no manually maintained second version in a workflow and no fallback to Electron's version. Rebuilding the same source does not create a new source build number; publication must still use the exact stored, verified artifact bytes from its selected nightly occurrence.

## Automatic delivery boundary

The nightly merge queue resolves final `dev` once after candidate processing. Its Windows full Gate must pass at that immutable commit before the Windows job packages it. Only the successful resolution, full Gate and packaging from one run and attempt can supply a release. This adds no hosted Gate or PR merge permission.

The code that reconciled an unpublished early tag when a nightly run completes was removed by [#1853](https://github.com/zhouy1017/ai7-harness/pull/1853), and no job can publish now. [Current controls](../development/releasing.md#current-controls) records which commits still carry the old code. GitHub publication is paused. **At cutover ADR 0112 replaces that behavior and the former standing publication scope.** Both actual packages must pass isolated acceptance before any tag. Only the separately authorized creation push bound to prior evidence may publish the exact originals. Reject early pushes permanently, including reruns. Nightly completion produces packages only. An interrupted draft stays bound to the original batch and published assets remain immutable.

The four assets are the **Windows installer and portable ZIP**, their named checksum file and build provenance. Verify source, version, Data Version, build, Gate, artifact origin and all digests before publication. Never rebuild from the tag or use PR artifacts. A stable `vX.Y.Z` produces a normal GitHub release. An RC `vX.Y.Z-rc.N` produces a prerelease. Disclose unsigned Windows packages in both. Signing and promotion to `main` are separate actions.

Only named package outputs, checksums and build provenance are admitted to their respective artifact/release channels; product data, private manuscripts, credentials and test-result payloads are excluded. [Releasing](../development/releasing.md) owns the operator procedure and recovery behavior.

## Exact amendments and preserved decisions

- [ADR 0052](0052-select-the-macos-v1-distribution-and-data-location-profile.md) retains Developer ID signing, hardened runtime and notarization for any future end-user macOS DMG. ADR 0097 defers even inspection builds until explicit Owner resumption.
- The Windows delivery exception in [ADR 0054](0054-defer-macos-evidence-until-after-initial-v1-0-0-development-milestone.md) and [Version iteration](../agents/incremental-development.md#version-iteration) preserves the milestone, historical evidence limits and separate action permissions. ADR 0112 governs eligibility after cutover.
- [Git conventions](../agents/git-conventions.md#tags-and-releases) retain automatic nightly packaging. After cutover no tag alone authorizes publication.

This does not alter product manuscript publication/Export authority, the provider-free Gate, supported Journeys, model-provider policy or repository merge receipts. Implementing the workflow does not attest that it has executed successfully on GitHub; the exact runtime evidence belongs in the implementing PR.
