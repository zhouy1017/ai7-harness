# Agent document router

Read root [AGENTS](../../AGENTS.md), then the assigned Issue. Repository execution always loads [Orca dispatch](orca-dispatch.md); the Commander also reads [PROGRESS](../../PROGRESS.md), the [development plan](../development/development-plan.md) and the [Dispatch Register](dispatch-register.md). Load the smallest task row below.

## Session precedence and Wave 23

First read [#1279](https://github.com/zhouy1017/ai7-harness/issues/1279) for Wave 23, then the assigned Issue. Owner session instructions and their delegated Commander dispatch override default dispatch, model, branch, scope and verification conventions without a separate exemption. Continue necessary related-file and E2E-runner edits; [incremental development](incremental-development.md) owns the bounded implementation loop.

## Design authority

For BC work, start with `docs/prd/bc-redesign.md` ([initial design index](https://github.com/zhouy1017/ai7-harness/blob/932e49f8c91579c1d570f4722d178ce6723e1770/docs/prd/bc-redesign.md)) and follow its links to the owners for the assigned change. Read [Orca dispatch](orca-dispatch.md) for the transition from Gate 0 to Wave 1.

Resolve records at the intended integration target. `dev` is the canonical implementation-facing line. [Design authority](design-authority.md) owns precedence and action authorization.

## Read by task

| Task | Read after the entry set |
| --- | --- |
| Dispatch, handoff, review, merge, retention | [Orca dispatch](orca-dispatch.md); [Dispatch Register](dispatch-register.md) |
| Any product slice | [Change Brief](change-brief.md), [incremental development](incremental-development.md), linked ADRs and contexts, [four-layer triggers](ci-test-boundaries.md#four-layer-triggers) |
| Editor-facing surface, label or flow | [Editor surfaces](../ui-ux-v2/editor-surfaces.md), the screen's section and clause IDs; [ADR 0077](../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md); [ADR 0096](../adr/0096-edit-manuscript-structure-recognize-structure-and-remove-editor-facing-ceremony.md) for structure editing, recognition and ceremony; named clauses in [requirements](../ui-ux-v2/requirements.md) |
| Procedure, stage, governor, idle lane, harness tools or review contract | [ADR 0095](../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md); execution CONTEXT procedure and enrollment terms; `src/service/analysis/kind-definition.ts`, `execution.ts`, `src/service/harness/primary-agent-harness.ts` |
| Covered analysis, factual review, Run Report | ADRs [0047](../adr/0047-separate-targeted-retrieval-from-covered-manuscript-analysis.md), [0048](../adr/0048-enroll-and-evaluate-background-manuscript-analysis.md), [0066](../adr/0066-add-model-driven-cross-unit-reduction-and-assurance-sampling.md), [0095 §5](../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#5-review-contract-v2-evidence-on-the-card-and-the-derived-report); editorial CONTEXT analysis terms; J-04; `src/service/analysis/` |
| Provider scope, credentials, egress or live tests | [ADR 0089](../adr/0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md); [ADR 0067](../adr/0067-authorize-the-opencode-go-development-credential-with-live-once-testing.md); [policy selection](../policies/README.md); execution CONTEXT Provider terms; `src/service/provider/`, `src/service/launch-policy.ts` |
| Provider route, model profile or credential slot | [Provider support](../development/provider-support.md); [ADR 0102](../adr/0102-retire-runtime-policy-locks-and-frozen-fixture-admission.md); [ADR 0103](../adr/0103-send-role-reasoning-effort-through-protocol-families.md) |
| Task, plan, authorization or continuation | [ADR 0104](../adr/0104-launch-tasks-with-an-immutable-execution-snapshot.md); ADRs [0009](../adr/0009-use-authority-bearing-plan-envelopes.md), [0021](../adr/0021-single-execution-authority.md), [0034](../adr/0034-require-explicit-resume-after-interruption.md), [0095 §2–3](../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md); execution CONTEXT; [Harness integration](../architecture-v2/HARNESS-INTEGRATION.md); `src/service/task-authorization.ts` |
| Proposal, Apply, export or publication | ADRs [0007](../adr/0007-separate-decisions-authority-and-effect-proof.md), [0038](../adr/0038-separate-delivery-package-identity-from-local-export.md), [0039](../adr/0039-delegate-local-export-collisions-to-native-os-workflows.md); selected [export policy](../policies/README.md); J-05/J-07; [editor surfaces](../ui-ux-v2/editor-surfaces.md) sections 1, 7 and 9 |
| Storage baseline, data upgrade, undo or versions | [ADR 0105](../adr/0105-fold-the-storage-baseline-undo-by-editor-step-and-upgrade-in-app.md); ADRs [0079](../adr/0079-record-the-owner-s-decisions-of-2026-09-10-on-storage-policies-export-egress-providers-and-samplebooks.md) §1 and [0006](../adr/0006-preserve-manuscript-native-history-and-recovery.md); editorial CONTEXT Editor Step; execution CONTEXT Data Version |
| 字表与词表, 规范用语核查 or the local check's tables | [ADR 0106](../adr/0106-keep-standards-tables-as-an-importable-library-and-check-standard-usage-against-it.md); [ADR 0107](../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md); [deterministic checker rules](../development/deterministic-checker-rules.md); [dependency provenance](../development/dependency-provenance.md); editorial CONTEXT Standards Table |
| Underlying Flash Service, Model Role split or retrieval | [ADR 0107](../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md); execution CONTEXT Underlying Flash Role and Main Editorial Role; `src/service/fast-role/`, `src/service/retrieval/` |
| Conflicting rules, learning, or an author or editor across Books | [ADR 0115](../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md); [ADR 0116](../adr/0116-confirm-author-and-editor-identity-across-books.md); [ADR 0109](../adr/0109-learn-editorial-memory-in-the-background.md); [learning eligibility](../policies/learning-eligibility-policy.md); `src/service/learning/`, `src/service/book-people.ts` |
| Mechanical documentation edit | Bounded brief; named paths; applicable formatting or Git rule |
| Verification or Electron Journey | [Select checks](ci-test-boundaries.md#four-layer-triggers), [guest rules](ci-test-boundaries.md#where-the-ladder-runs), [ADR 0083](../adr/0083-run-every-agent-s-electron-journeys-on-the-background-test-guests.md) |
| Bug diagnosis | Nearest Journey and Issue; code path; [CI and test boundaries](ci-test-boundaries.md) |
| Domain or authority change | [CONTEXT-MAP](../../CONTEXT-MAP.md); context owner; root ADRs; [domain rules](domain.md); scoped Owner decision |
| Harness, dependency, pin, bootstrap, build or launch | ADRs 0020 and 0041; Runtime section of [project constraints](project-constraints.md); [source-checkout buildability](source-checkout-buildability.md) |
| Git, pull request, tag or release | [Git conventions](git-conventions.md); [issue tracker](issue-tracker.md); [CI and test boundaries](ci-test-boundaries.md); [nightly packages and Windows releases](../adr/0093-automate-nightly-packages-and-windows-version-tag-releases.md); [ADR 0097](../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) for the Windows-only platform scope; [ADR 0098](../adr/0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md) for the version scheme; [version identity](../development/versioning.md) |
| Documentation cleanup or handoff | [Document lifecycle](document-lifecycle.md) |
| Architecture or design fork | [Design authority](design-authority.md); [multi-session design workflow](multi-session-design-workflow.md) |

## Current and historical material

Frozen architecture/UI references, kick-in, contexts and glossary indexes supply baseline design; authorized current Issue/Owner changes take precedence under [design authority](design-authority.md), with affected owners updated alongside implementation. Current rules contain only applicable instructions; obsolete conflicting prose is removed under [ADR 0089](../adr/0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md), with Git retaining history. [PROGRESS](../../PROGRESS.md) and [E2E journeys](../development/e2e-journeys.md) own implementation status. Archives are excluded from default search and reading.

Use `rg -g '!docs/archive/**'` to locate exact symbols or clauses, read their owner and direct consumers, and expand only when that scan fails.
