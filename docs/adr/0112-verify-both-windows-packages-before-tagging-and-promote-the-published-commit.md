---
status: accepted
date: 2026-12-14
deciders: Owner
amends: ADR 0093 (Automatic delivery boundary and standing publication scope), ADR 0098 §4 (tagging and promotion), Git conventions and Development lines (protected updates)
---

# 0112 · Verify both Windows packages before tagging and promote the published commit

The Owner approved all ten decisions in the third revision §9 on 2026-12-14. Items 5, 7, 8 and 10 govern this change. [#1835](https://github.com/zhouy1017/ai7-harness/issues/1835) records the release decision. [#1831](https://github.com/zhouy1017/ai7-harness/issues/1831) records the Owner’s 2026-12-15 correction to the execution order.

## Scope and activation

**The design is accepted.** Implement and verify the package controls during real release preparation. Wave 1 starts independently of that work and of any Gate 0 evidence. Before any tag, require actual acceptance of both original packages and the trusted evidence below. The [trigger table](../agents/ci-test-boundaries.md#four-layer-triggers) under [ADR 0111](0111-adopt-four-layers-of-verification-after-gate-0-evidence.md) governs test selection and the final Gate. The [release procedure](../development/releasing.md) owns the package rehearsal and transition from legacy events. A rehearsal creates no real version tag and qualifies no future package.

This decision grants no permission to change protection, create or change a tag, publish, sign or promote. Each action requires its own explicit Owner scope. An unavailable or untrusted control blocks the affected delivery until the control is repaired and revalidated. Recovery must keep early tags ineligible.

## Why the evidence has to follow the files

The Windows packager rebuilds the tested source without launching the resulting installer or portable application. The same commit can produce different bytes on a retry. An early tag reconciled after a nightly build cannot establish that anyone accepted those files before tagging. Equal trees also leave history unresolved: the [0.7.9 baseline](../development/versioning.md#version-ledger) reached `dev` and `main` through distinct squash commits, which took a [separate join](../agents/development-lines.md#one-time-history-join) to repair.

## Decision

1. **Qualify one batch.** After the full final `dev` Gate passes at commit `T`, build the Windows installer and portable ZIP together in that same queue run and attempt. Before any RC, stable or patch tag, verify both original files independently on empty data and copies of 0.7.9 data. Stop before tagging or publishing if either original is missing or expired, an identity changes or any check is incomplete.
2. **Prove the order.** Once both packages pass, a trusted issuer binds the repository, version, `T`, build, queue run and attempt, artifact ID and both package digests to the two acceptance results. For stable releases first verify that `main` can legally fast-forward to `T`. Obtain separate exact tag and publication authorizations before creating the tag. Bind the evidence and authorizations to one tag object and its original creation push. Only that event may publish those bytes. A nightly completion cannot publish. An early event stays ineligible on every replay.
3. **Resume only that publication.** An interrupted authorized upload can fill missing files of its own draft from the original batch. Published assets are immutable and permit read-only verification. Never reselect by version or SHA, rebuild for a retry or repair a moved tag automatically.
4. **Keep the commit identity.** The [one-time join](../agents/development-lines.md#one-time-history-join) of 2026-12-17 reconciled the old divergence on `dev`. From here only a verified, published stable release and a separate exact promotion decision permit advancing `main`, under the [protected update procedure](../agents/development-lines.md#promotion-boundary), by fast-forward to the tag's commit `T`. RCs leave `main` untouched. Neither the one-time 0.7.9 exception nor an equal-tree squash supplies that authority.

## Preserved boundaries

[ADR 0093](0093-automate-nightly-packages-and-windows-version-tag-releases.md) retains automatic packaging, source verification, the four-file allowlist and unsigned disclosure. [ADR 0098](0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md) retains one software version and its ledger. The two Windows channels and data roots ([ADR 0023](0023-portable-release-with-self-contained-data-root.md)), Windows-only scope ([ADR 0097](0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md)) and upgrade and recovery semantics ([ADR 0105](0105-fold-the-storage-baseline-undo-by-editor-step-and-upgrade-in-app.md)) stand. Package acceptance is a distribution prerequisite outside the two provider-free hosted Gate lanes. It grants no manuscript or model authority.
