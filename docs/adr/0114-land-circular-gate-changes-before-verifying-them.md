---
status: accepted
date: 2026-12-16
deciders: Owner
amends: ADR 0111 (integration of changes that replace their own verifier and local repair scope)
---

# 0114 · Land circular Gate changes on dev and verify the new baseline

## Context

The old controller can require a full desktop run to activate the very workflow that replaces that requirement. It can also reject a new observer or a new test input until that observer or input already exists on the default branch. Repeating the old run cannot establish how the replacement will behave on `dev`.

On 2026-12-16 the Owner made two decisions in [#1767](https://github.com/zhouy1017/ai7-harness/issues/1767). The single failed hosted check for [#1889](https://github.com/zhouy1017/ai7-harness/pull/1889) had its own waiver. The following rule applies to future changes independently of that decision.

## Decision

Whenever a change to the test framework or Gate creates a circular dependency on the old Gate, **waive the old Gate and integrate directly into dev**. Verify and repair on the new baseline. This standing authorization applies every time the dependency arises. A failing product test, a slow run, a missing signal or a change to an ordinary test alone does not establish a cycle.

The trusted integrator identifies the incompatible check and exact change, keeps the original outcome visible, lands only the reviewed tree and restores strict protection immediately. Follow the [integration procedure](../agents/ci-test-boundaries.md#circular-verification-changes). The candidate has no power to grant itself a waiver or write a successful status.

Verify the replacement using its actual trusted entry point. Address failures before resuming unrelated work. For a small repair, use the repair diff and the affected contracts or desktop scenarios. Do not repeat the entire local ladder because an earlier product change shared the branch. Report exactly what was run on each revision.

## Consequences

There is a short interval when the new control has landed but its operation remains unverified. The integrator owns recovery. [ADR 0111](0111-adopt-four-layers-of-verification-after-gate-0-evidence.md) still governs normal PRs, isolated background guests, provider-free tests, complete final verification and package acceptance. There is still one required PR status. This decision grants no authority over `main`, tags, publication or distribution.
