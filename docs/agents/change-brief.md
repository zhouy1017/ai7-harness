# Change Brief

The GitHub Issue body is the bounded brief. Link the plan slice, accepted ADRs, contexts and predecessor work instead of repeating their rules. [Orca dispatch](orca-dispatch.md) owns assignment, model recommendations, startup, handoff and merge records.

## Work-ready Issue

```md
Brief revision: <n>
Class: T1 | T2 | T3
Plan slice: <existing slice or named follow-up> · Journey: <J-xx | N/A>
Stage: <Gate 0 front | Gate 0 back | Wave x | N/A> · Risk: <ordinary | high-risk: category in the trigger table>
Dependencies: <Issue/PR links; a business task always lists #1831 and its exit evidence>
Wave / slice / exact base: <recorded assignment or assignment link>

## Outcome
One user-visible result or exact non-product outcome; describe current and resulting behavior.

## Acceptance criteria
- [ ] Observable result and its appropriate check.

## Hint Paths
Starting owners, paths, schemas and synchronized projections; necessary related files and E2E runners may be edited to complete the outcome.

## Non-goals
Boundaries this slice does not expand.

## Verification selection
- Affected: <surfaces and direct consumers> -> <trigger-table entries selected>
- Not selected: <entry> - <reason>
- Per risk: <responsible layer and latest point that must stop it>; <positive case>; <counterexample that must fail>; <recovery case>
- Replaced assertion: <none | old assertion -> replacement, and the real desktop action that stays>

## Journey and Gate disposition
`exact reuse — checked unchanged` | `synchronized delta: <runner/stages>` | `N/A — documentation/CI governance; explain why no product Journey changes`

## Stop when
A genuinely unresolved outcome, missing external dependency or action outside current authorization needs a decision; related-file edits, historical ADR/UI wording and F-25 growth do not require a stop.

## Authority
Links to the plan, ADRs, context sections and predecessor work.
```

The trigger table in [CI and test boundaries](ci-test-boundaries.md) is the only source for triggers, risk categories and run sizes. A brief cites its entries and does not restate the rules. Before the Gate 0 cutover it cites the controls currently in force there. An unmapped or unclear effect takes the wider selection, never "not affected". Documentation and governance work writes `N/A` with a reason where a field does not apply.

The `#1831` line is the [Gate 0 precondition](orca-dispatch.md#gate-0-precondition-for-business-work). A business brief may be drafted before the exit, but it is not work-ready.

Increment the brief revision when outcome, class, risk, scope, dependencies or acceptance changes. Owner session instructions or delegated Commander dispatch take precedence without an exemption; record material outcome changes in the existing brief/PR, and routine base movement follows its candidate revalidation rule. Historical body hashes and receipts are evidence, not new launch prerequisites.

## Assignment prompt

Give the Issue URL, brief revision and the exact assigned workspace/base. Under [Orca dispatch](orca-dispatch.md), the Owner may manually dispatch one Issue at a time to a single coding agent without a cross-provider Reviewer handoff; repair is required only when E2E or CI tests fail.

## Pull-request closure

```md
### Change closure
- Outcome and linked Issue
- Planned versus actual change; owners touched; new owner and reason
- Stage, risk and any change from the brief's verification selection
- Exact tested head and base, and the merged tree when one was tested; control version that judged it
- Checks selected versus actually run: who or what produced each result, guest/host, result and disclosed skips; documentation checks for documentation-only work
- Positive, counterexample and recovery results; replaced assertions
- Limits: what was not verified, and no-result runs (not started, cancelled, stale) listed as such
- For defects: framework rejection of the bad sample and the product repair, reported separately
- Migration, cleanup, unresolved matters and next action
- Version: unchanged | raised to x.y.z with its ledger row (wave integration, ADR 0098)
- Integration status: slice in wave | final wave in dev
```

Product validation and guest requirements are owned by [CI and test boundaries](ci-test-boundaries.md); release responsibility and exact-candidate acceptance by Orca dispatch. Complete necessary related edits and repairs under the current outcome; escalate only a genuinely new outcome or unresolved authorization.
