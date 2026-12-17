# AI7 V2 architecture

Status: **frozen design reference as of `dev@4c50ce31b0f15ff2bfadd2af17fc914c317e0f22` under [ADR 0064](../adr/0064-reweight-repository-development-toward-value-first-delivery.md); product and component boundaries; action authority remains Issue-bound**

AI7 V2 is one Chinese-first desktop publishing product on Windows and macOS; under [ADR 0097](../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) the macOS half is suspended indefinitely and Windows is the only delivery platform. Both platforms share product identity, domain and authority semantics, workflows, core features, document fidelity, data meaning, and UI/UX outcomes while native OS adapters handle platform conventions. AI7 owns the product, its business truth, and every consequential action. **DeepSeek Harness (DSH)** supplies the one generic agent loop, composed inside the AI7 Node service behind an AI7-owned boundary. **Provider selection is unified and capability-matched under [ADR 0094](../adr/0094-unified-multi-provider-runtime-global-learning-agent-and-word-track-changes-intake.md)**, and every admitted configured model runs through that same loop and the same AI7 provider, scope, Run Budget Ceiling, and egress boundaries.

Product Model Roles remain provider-independent capability requirements. [ADR 0080](../adr/0080-assign-a-provider-route-and-model-to-every-task-that-transmits.md) owns task assignments; [ADR 0094](../adr/0094-unified-multi-provider-runtime-global-learning-agent-and-word-track-changes-intake.md) admits the intended unified provider selector. The [policy index](../policies/README.md) owns current executable bindings; intended support does not activate them.

Windows retains its zip-portable and NSIS distribution adapters. When the Owner resumes macOS (ADR 0097), the selected macOS V1 adapter is macOS 15+ on Apple Silicon arm64 with bundle `io.github.zhouy1017.ai7`, delivered as a direct-download Developer ID-signed, hardened-runtime, notarized DMG and updated by manual application replacement that preserves product data. Source-checkout execution reports its actual form and performs none of those packaging or release actions.

Codex is not part of the product. It remains the **Codex Interaction Model Reference**: a non-runtime interaction and engineering reference for task capture, progress, interruption, clarification, history, review, host boundaries, and extension design.

This is a design-stage architecture. Unknown DSH details are recorded in [Assumptions](./ASSUMPTIONS.md) and handled during implementation through the simplest suitable AI7-owned adapter, capability implementation, or DSH extension seam. They are not evidence gates.

## Architectural principles

1. **AI7 is the authority.** A Book, Manuscript Revision, Workflow Instance, Policy Document, Task Intent, Plan Envelope, decision, Effect, receipt, provider binding, or capability grant exists only because AI7 creates and persists it.
2. **DSH is the executor.** DSH owns generic conversation state, context assembly, turn progression, model invocation, technical tool dispatch, streaming, compaction, subagent mechanics where used, and in-turn recovery. Its technical success never becomes business success by implication.
3. **One loop, many Runs.** DSH is the sole Primary Agent Harness. AI7 may run many isolated executions concurrently; many instances of one loop are not a second loop. AI7 implements no generic loop and configures no automatic harness fallback.
4. **AI7 schedules, DSH converses.** AI7 owns which Runs exist, workflow state, continuation, concurrency, usage observation, optional explicit Run Budget Ceiling enforcement, Effects, and model-free background jobs. Its governor admits several units of one Run and several Runs across Books under a global in-flight cap, and an idle-time background lane carries work that needs no immediate result ([ADR 0095 §2–3](../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md)). The ceiling defaults to `unset`; Provider Account Limits stay external. AI7's business scheduling does not use the Harness `schedule`, `jobs`, or workflow packages. Every task is one run of a procedure (ADR 0095 §1). A stage runs as fixed steps or as a bounded dynamic stage inside the same loop, scope and budget ([ADR 0113 §2](../adr/0113-review-before-delivery.md#2-two-tracks-inside-one-procedure-run)).
5. **Unified model selection.** The user selects an eligible channel/model and may configure Model Roles separately under ADR 0094. Every provider uses the same DSH loop, Provider Resolution Plan, credential broker and final egress boundary; no silent spend fallback or second authority path is created.
6. **Full engine, narrow tool surface.** AI7 adopts DSH composition machinery—profiles, bundles, presets, plugins, context assembly, tool pipelines, policy seams, replay—and rejects its coding-agent purpose, default presets and prompts, default tool set, and web surface. Editorial Runs receive AI7 Capabilities, not a shell, roaming filesystem, arbitrary network, coding presets, or developer-profile escalation.
7. **One authority, many projections.** The Manuscript Revision is authoritative. Editor windows, indexes, outlines, retrieval chunks, embeddings, progress views, and assembled model context are rebuildable projections.
8. **Functional completeness over proof machinery.** One logical provider-free E2E Functional Gate covers complete user journeys and observed-bug regressions on Windows (macOS deferred under ADR 0097). Architecture assumptions and native platform differences do not create separate qualification or verification programmes.
9. **Native artifacts, AI7 authority.** DSH Skill, Plugin, Bundle, Profile, and Agent Preset identities remain native. AI7 overlays provenance, compatibility/conversion, scope, Authority Ceiling, audit, rollback, update, scoped enablement, and exact per-Run activation; no parallel Task Skill package/runtime exists.
10. **Relevance is not coverage.** Ranked retrieval plus Exact Fetch serves targeted context. A whole-manuscript claim instead requires deterministic complete Analysis Units, typed provenance-preserving synthesis, durable immutable results, explicit gaps, and separate coverage, closure, freshness, and assurance state. A chapter known only from a summary was not read, and a full mechanical pass does not prove that every problem was found (ADR 0113 §2).
11. **Authority follows an exact Run; Apply remains separate.** A foreground Run follows a newly user-initiated Task, directly or through a matching Default Execution Rule. Every new autonomous background manuscript-analysis Run requires a matching active Background Analysis Enrollment. ADR 0094 separately permits automatic curation under the disclosed enabled-learning envelope with exact source/outbound/provider/policy pins and preflight. Setup/install/enablement alone grants none of these, and every formal agent-originated Manuscript mutation still requires one exact single-use AI7 Apply.

## Product boundary

AI7 owns:

- Books, explicitly acquired Source Versions and acquisition records, Series Knowledge candidates/items/revisions/promotion decisions, Series Retrieval Exclusions, manuscripts, revisions, branches, edit journals, checkpoints, and recovery snapshots;
- Editorial Deliverables and immutable revisions, AI7-facing Workflow Profile projections/selectors, durable Workflow Instances, phase/gate state, artifacts, signoffs, the Manuscript's Milestone and Publication Versions, Production Document versions and Delivery Records, the Book-level delivery package, and versioned Maintenance Cases (ADR 0077);
- Task Intents, Execution Plans, Plan Envelopes, Run Records, continuation meaning, scheduling, concurrency, budgets, and Task Outcomes;
- native DSH artifact acquisition records and selected exact source/digest pins plus AI7-owned provenance/compatibility/scope/authority/audit/rollback overlays, imported-Skill working revisions and update rules, Capability Implementations, scoped enablement, exact per-Run activation, grants, Run Source Scope, and the Agent Data Root;
- Policy Documents, Default Execution Rules, Background Analysis Enrollments, editorial decisions, Run Authorization, Execution Grants, AI7 Apply, Local Export Preparations, Effect Approval, Effects, receipts, and Public Release Permission;
- Model Role definitions, provider resolution, approved fallback, credential brokering, outbound-data classification, and provider-processing policy;
- retrieval, Exact Fetch, Coverage Manifests, Analysis Units, DSH Analysis Contract bindings, durable Manuscript Analysis Result Sets/Revisions, analysis feedback/metrics, Factual Verification, Quality Signals, Editorial Learning, and Learning Lineage;
- the editor, information architecture, Chinese-first language, accessibility outcomes, import/export behavior, and product lifecycle;
- the AI7-owned composed-runtime selection, the selected core package subset pins, and each selected exact native artifact binding plus its AI7-managed metadata—not the native artifact's identity, content, definition, or technical logic.

DSH owns generic technical execution inside the composed runtime. Native DSH artifacts additionally own their identities, carrier content, versioned Workflow definitions and technical logic, and may retain self-contained presentation, in-memory, or artifact-local behavior. AI7 owns which exact revisions are selected and pinned and every separate compatibility/authority boundary. Any operation crossing into AI7 business state, unpublished material, credentials, Provider egress, background dispatch, an Effect, or formal Manuscript Apply must use the applicable AI7 facade and authority. DSH Session, turn, step, tool-call, model-message, and technical-event records are not AI7 business records.

Codex owns nothing in the product. AI7 may reinterpret Codex interaction and host/runtime-boundary patterns in AI7-owned design and behavior assets. No Codex package, process, Session, tool, branding, GUI source, layout, asset, coding preset, or coding-agent purpose enters AI7.

## Runtime topology

AI7 retains the accepted three-process product topology:

```text
┌─────────────────────────────────────────────────────────────┐
│ Electron main                                               │
│ windows, native lifecycle, service supervision, safe IPC    │
└───────────────────────┬─────────────────────────────────────┘
                        │ typed IPC: stdio or private local adapter
┌───────────────────────▼─────────────────────────────────────┐
│ Renderer                                                    │
│ AI7 UI, ProseMirror bounded window, task/review projections │
│ context isolation on; Node integration off                  │
└───────────────────────┬─────────────────────────────────────┘
                        │ typed commands, queries, event views
┌───────────────────────▼─────────────────────────────────────┐
│ AI7 Node service — sole local product authority             │
│ domain services · stores · policies · capabilities · runs   │
│ provider/credential brokers · scheduling · usage/ceiling    │
│ ┌─────────────────────────────────────────────────────────┐ │
│ │ PrimaryAgentHarness boundary (AI7-owned)                │ │
│ │ ┌─────────────────────────────────────────────────────┐ │ │
│ │ │ composed DeepSeek Harness runtime                   │ │ │
│ │ │ one generic agent loop, pinned package subset       │ │ │
│ │ └─────────────────────────────────────────────────────┘ │ │
│ └─────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────┘
```

The composed DSH runtime is a library inside the AI7 service process, not a fourth product authority. DSH never communicates directly with the renderer or the Electron main process, and no AI7 or DSH component exposes a TCP listener. If concurrency isolation later requires supervised child processes, that is a topology response behind the same boundary, not a second loop.

### Electron main

The main process is deliberately thin. It creates windows, owns native application lifecycle, one serialized exact-Book Workbench registry, main-owned Product Data Location reveal, user-chosen file and destination dialogs, and native rename/cancel/replace conflict presentation; it supervises the Node service and exposes only a small typed IPC bridge. At most one full Book Workbench exists per exact Book, distinct Books may coexist, and only an explicit editor route may create, reveal, or focus one; background work/state never does. It returns normalized user choices to the service but owns no manuscript model, Task Ledger, agent loop, provider secret, Local Export Preparation, Effect Approval, commit, reconciliation, receipt, or other Effect semantics.

### Renderer

The renderer owns interaction and ephemeral display state. ProseMirror edits a bounded manuscript window mapped to global Manuscript Block identities. Whole-manuscript operations are service commands with progress and cancellation. The renderer never treats its window, an index hit, or model output as authoritative text.

The UI reinterprets the Codex Interaction Model Reference at the principle level: clear task capture, visible context and scope, progressive activity, interruption, durable history, focused clarification, and review before consequential change. AI7 designs these interactions for professional Chinese editors around Books, manuscripts, evidence, proposals, and workflows. It copies no Codex layout, source, assets, branding, coding-agent purpose, or generic chat hierarchy.

The optional Book-bound Agent Workspace may give admitted native DSH composition and compatible admitted DSH UI Plugins the central inner surface after explicit user entry. The AI7 shell always retains Book binding, Active Work Object, safety/authority state, native artifact lifecycle controls, direct return navigation, and the exact Apply boundary. A rendered Plugin cannot bypass typed IPC, call Providers, read manuscript state, or mutate AI7 records except through the same scoped AI7 capabilities and Run/Effect/Apply checks.

### AI7 Node service

The service is the only local product authority and contains these cohesive modules:

| Module | Responsibility |
| --- | --- |
| Book, Source and Series | Book identity, Book People and confirmed author and editor identities with their single reading point ([ADR 0116](../adr/0116-confirm-author-and-editor-identity-across-books.md)), explicit Source Version acquisition/provenance, Source Acquisition Records, Series membership, Series Knowledge candidate/promotion/revision lifecycle, and current retrieval exclusions. |
| Manuscript | Blocks, revisions, branches, journals, checkpoints, recovery, bounded editor windows, import/export fidelity. |
| Projection and Retrieval | Disk-backed or bounded lexical/outline indexes, retrieval chunks and embeddings, revision freshness, Exact Fetch. |
| Covered Manuscript Analysis | Coverage Manifests, structure-aware Analysis Units, exact DSH Analysis Contract bindings, typed unit/reducer results, immutable Result Set Revisions, invalidation/reuse lineage, gaps/conflicts/currentness, feedback and analysis-quality measures. |
| Review Ledger and Delivery (accepted, not implemented) | Book brief revisions, required-check state, reading ledger, review-ledger revisions, judgements with their premises, delivery drafts and the separate author-facing projection ([ADR 0113 §4](../adr/0113-review-before-delivery.md#4-three-records-that-never-stand-in-for-one-another)). Executes nothing and sends nothing itself. |
| Workflow and Artifacts | Deliverable-owned workflow state and immutable revisions, deterministic commands, gates, decisions, signoffs, Milestone/Publication Versions, destination-independent packages, and versioned Maintenance Cases. |
| Native Artifact Lifecycle | Exact DSH carrier identities/revisions, acquisition/source pins, imported-Skill working revisions, AI7 provenance/compatibility/scope/authority/audit/rollback overlay, inert update candidates, Artifact Update Rules, scoped enablement and per-Run bindings. Final record schemas remain deferred. |
| Task and Run | Task Ledger, Plan Envelopes, Run Records, attempts, continuation, clarification, outcomes. |
| Scheduling, Usage and Ceiling | Which Runs exist and when they execute, Default Execution Rule matching after user Task creation, Background Analysis Enrollment matching for new autonomous analysis Runs, instance-level concurrency, usage observation, optional explicit per-Run ceiling enforcement, and strict non-sharing of scratch, cache, usage, and ceiling state between concurrent Runs. |
| Policy and Authority | Policy Documents, stricter developer-reviewed activation, trusted operational-scope selection, named decisions, AI7 Apply, Local Export Preparations, Effect intents/approvals, replay policy, receipts and reconciliation. |
| Capability Facade | Domain-shaped operations, scope enforcement, per-Run activation, bounded import/export, native-file-adapter coordination and research boundaries; never roaming filesystem access. |
| Provider and Credential | Model Role resolution, Provider Preflight, approved fallback, outbound-data category, opaque credentials. |
| Provider Payload/Egress Gate | AI7-owned final inspection of the complete model-bound payload immediately before transmission. |
| Editorial Intelligence | Context assembly inputs, factual review, proposal formation, quality signals, editorial memory, learning lineage and the deterministic arbitration between rules, shared by selection, checking a result and Apply ([ADR 0115](../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md)). |
| `PrimaryAgentHarness` boundary | The AI7-owned composition and containment boundary around the DSH runtime: technical sessions, turns, tool registry, events, interruption, and compaction. |

The service may schedule multiple Runs, model-free background work, indexing, and explicitly enrolled background manuscript-analysis Runs. DSH owns only the generic agent turns inside agent executions; AI7 owns why those executions exist and what may follow from them. AI7 still does not adopt DSH `schedule`, `jobs`, or workflow packages as product authorities.

Indexing, Exact Fetch, deterministic policy evaluation, persistence, and other model-free work may run directly in AI7 services. **Every model-driven operation**—including editorial analysis, factual review, proposal generation, learning or policy candidates, and subagent work—must run through the sole `PrimaryAgentHarness`. No AI7 module, plugin, or capability implementation calls a model provider around it.

## Model Roles and providers

Task Intents, native DSH artifacts, DSH Analysis Contracts, and AI7 services declare **Model Roles** with hard requirements and soft preferences. They never name a provider, model, endpoint, or credential. Provider Preflight resolves roles to exact bindings and freezes them in the Plan Envelope before Run Authorization.


A role or binding grants no factual authority. No model, DeepSeek or otherwise, becomes a source of truth: output remains a proposal or a research lead, and Factual Verification still requires admissible evidence, provenance, and Exact Fetch where applicable.

Configuring an alternative frontier provider changes the binding inside one Provider Resolution Plan. It does not change the harness, the ledgers, the capability surface, the authority model, or the egress rules. Escalation between roles is an AI7 policy and plan decision, not something a model or a DSH default may perform for itself.

Provider Processing selection is orthogonal to Provider configuration. Trusted build/launch authority binds exactly one immutable operational scope: development/CI→v1, fixture recording→v2, or ordinary production→v3. An ordinary setting, environment variable, Provider, artifact/Plugin, or cross-scope fallback cannot select it. Missing/unknown scope denies Provider Processing, and this design makes no claim that the executable selector exists today.

## Ownership and authority

| Concern | AI7 | DeepSeek Harness | Codex |
| --- | --- | --- | --- |
| Product requirements and UX | Sole owner | None | Non-runtime interaction reference |
| Books, manuscripts, workflows | Sole product/business authority and persistence, including durable Workflow Instances, phase/gate state, signoff, scheduling and transitions | Native artifacts own versioned Workflow definitions/technical logic; execution receives scoped context | None |
| Native DSH artifacts | Owns acquisition records, selection/digest pins, compatibility, scope, authority ceilings, enablement, update/adoption, exact Run binding and rollback semantics | Native carriers own identity, content, definitions, technical logic and eligible self-contained behavior; DSH supplies composition machinery | None |
| Covered analysis and reusable results | Owns coverage, exact revision/range lineage, authority, persistence, gaps/conflicts/currentness, feedback and metrics | Executes the bound analysis/reducer contract inside exact Runs | None |
| Tasks, Runs, scheduling and budgets | Creates, authorizes, schedules and records | Executes turns inside one bound attempt | None |
| Policies and permissions | Defines and enforces | Receives effective constraints | None |
| Capabilities | Defines, grants, validates and commits | Dispatches among the tools exposed for that execution | None |
| Providers and credentials | Resolves Model Roles, bindings and secrets | Invokes only the frozen binding supplied at the boundary | None |
| Effects and receipts | Sole intent, approval, commit and evidence authority | May request a capability; cannot approve or prove an Effect | None |
| Technical conversation history | References exact spans without copying transcripts | Owns Session/turn/step history and technical events | None |
| Generic agent loop | Decides when an execution exists; does not reimplement the loop | Sole implementation | None |
| Composition and dependencies | Owns the pinned core subset and selected exact native-artifact bindings plus AI7 metadata | Publishes upstream packages/formats; native artifacts retain exact revision identity and content | None |
| Engineering reference | Owns adopted rules | Composition patterns are adopted deliberately, defaults are not | Interaction and host-boundary patterns may be reinterpreted |

## Main flows

### Local editing and recovery

1. The renderer requests a bounded window from the service at an exact Manuscript Revision and branch position.
2. User edits append to the branch Edit Journal through deterministic service commands.
3. The service acknowledges durable journal state; that acknowledgment is not a Manuscript Checkpoint.
4. A meaningful checkpoint reconstructs the complete manuscript state and commits a new immutable Manuscript Revision.
5. Recovery reads journals and Recovery Snapshots from service-owned persistence. It creates a descendant state rather than rewriting history.

Local manuscript access and editing work without DSH, a model provider, credentials, or network access.

### Task to agent execution

1. AI7 captures a newly user-initiated Task Intent Draft bound to a Book, deliverable, manuscript/source selection, selected exact native artifact revisions, and requested outcome. Whenever the Task would use acknowledged journal state newer than the latest Manuscript Revision as target, range, source, or evidence, a Manuscript Checkpoint with purpose `Task Input / 任务输入` first materializes the exact revision. Every attached prior-revision or pending manuscript target/range/source/evidence reference must exact-resolve there into a new task-bound pin without mutating its original provenance; checkpoint or resolution failure preserves the draft and blocks Plan Preview/authorization.
2. Provider Preflight resolves Model Roles to exact provider bindings, the Approved Fallback Chain, Outbound Data Category, credentials, exact Run Budget Ceiling state, and any Provider Account Limit blocker.
3. AI7 creates an Execution Plan, a machine-authoritative Plan Envelope, and a human-readable Plan Preview.
4. Run Authorization creates a Run Record. The user may authorize directly, or a matching active Default Execution Rule may authorize only this newly user-initiated Task without a second start decision. A new autonomous background manuscript-analysis path instead begins only after AI7 matches a still-active Background Analysis Enrollment and creates its own exact Task/Plan/Run provenance. Moving the same already-authorized Run out of the foreground changes presentation only and may continue asynchronously inside its unchanged envelope; it is not a new authority origin. Provider setup, import, artifact acquisition/install/enablement, DSH Session/Plugin membership, a Default Execution Rule without a new user Task, or Enrollment without a matching dispatch creates no Run. Run Authorization grants no Effect Approval, AI7 Apply, Proposal Decision, Review Decision, or Public Release Permission.
5. The scheduler decides when the Run executes against instance concurrency. AI7 observes usage and enforces an explicit Run Budget Ceiling when present; the default is `unset`, Provider Account Limits remain external blockers, and scratch/cache/usage/ceiling state never cross concurrent Runs.
6. AI7 creates an execution attempt and persists its one immutable Execution Binding to one DSH Session lineage before a model turn can invoke a capability. The binding also pins the exact native DSH artifact revisions, their applicable AI7-managed provenance/compatibility/scope/ceiling state, Capability Grants, Policy/Enrollment origin where applicable, and the exact AI7 behavior-composition version/digest: instructions, context-selection rules, compaction policy, subagent policy, disabled-default policy, and composed DSH configuration.
7. Immediately before every model call, the AI7-owned **Provider Payload/Egress Gate** evaluates the final complete payload—not only newly selected context—including prior Session content, compaction summaries, tool results, default instructions, and subagent context. It transmits only when the payload matches the Run Source Scope, current effective restrictions, Provider Resolution Plan, and Outbound Data Category; otherwise it fails closed.
8. The boundary submits the turn and translates DSH technical events into a small AI7 event projection for the UI.
9. Every capability request passes both the DSH-facing tool guard and the AI7 Capability Facade. The facade rechecks the exact per-Run activation binding, grant, scope, current Series Retrieval Exclusions, plan, provider, policy, and—before any new background dispatch—Enrollment state.
10. Capability and Effect outcomes return to the waiting tool call only after AI7 classifies and persists the authoritative result or ambiguity.
11. AI7 persists proposals, findings, clarification requests, usage, and the Task Outcome in their owning records. A DSH terminal event is only technical history.

### Proposal and Effect

Model-generated manuscript changes begin on a Proposal Branch pinned to an exact Manuscript Revision. A Proposal Decision records editorial judgment but does not apply text. Every formal agent-originated Manuscript mutation crosses the one AI7 Apply command: one explicitly confirmed single-use boundary bound to exact Book, base Manuscript Pin, diff digest and targets, with immediate drift recheck and explicit reconciliation/renewal on change. The commit remains a deterministic AI7 Effect with exact target/payload, applicable Effect Approval, atomic commit, and an Effect Receipt or classified ambiguous outcome. No artifact, Artifact Update Rule, Default Execution Rule, Background Analysis Enrollment, Run, Session, Plugin, prior confirmation, or DSH result inherits or reuses Apply; a Default Execution Rule grants neither Effect Approval nor Apply, and direct human typing remains separate.

### Source acquisition

A supported local file, exact editor-pasted or entered material, or retention-permitted fully retrieved external research snapshot becomes a Book-owned Source Version only after an exact selected-Book action: file-specific `作为来源材料导入` or pasted/entered-and-research `保存为来源材料`. Search snippets, failed retrievals, model answers, attachments, and Task use do not create a Source Version by themselves; separately retained Task/evidence records remain governed by their own authority. An exact existing Source Version identity may be selected only when already owned by that same target Book; cross-Book acquisition creates a new target-owned version with its own provenance. The authoritative commit persists exact provenance and a Source Acquisition Record; the local-file source-only path keeps its specialized Source Import Record. With no Book, a reviewed source-bound Book Creation Draft may atomically create a zero-Manuscript Book and its first Source Version without creating a Manuscript, Workflow Instance, Run Source Scope, factual status, learning authority, or publication authority.

### Series knowledge and retrieval restrictions

Editor-authored drafts and provenance-bound proposals from exact member-Book Manuscript Revisions, Source Versions, or reviewed evidence enter as non-authoritative Series Knowledge Candidates. One explicit Series Knowledge Promotion Decision reviews the exact Series, proposed new or existing stable Series Knowledge Item, content, provenance, conflicts, and reuse scope and then creates the item with its first immutable revision or appends one revision to that exact item. A disclosed conflict must be edited and re-reviewed, explicitly preserved, or cancelled; preserving it records rather than resolves the conflict. Membership, accepted Proposals, Milestone Versions, Learning Eligibility, and model output never promote a candidate automatically. Promotion only makes the revision eligible for later exact Series-scoped selection and does not itself create Run Source Scope, authorize retrieval, or permit Provider transmission.

Every Series-scoped capability read rechecks the current versioned Series Retrieval Exclusions. An item-targeted exclusion covers that stable Series Knowledge Item's current and future revisions, while a stable-class exclusion covers later matching items. A newly effective restriction blocks the next affected read and suspends queued or active work for Plan Revision plus renewed Run Authorization or cancellation while preserving the old binding, already fetched evidence, and history. Superseding or ending an exclusion never restores an old authorization or auto-resumes. This Series-path restriction is not global Book/source deletion, Learning Eligibility, or an automatic Cross-project denial.

### Factual review

Retrieval produces candidates stamped with their derivation revision. AI7 uses Exact Fetch only against an already retained pinned Manuscript Revision or Source Version before quoting or asserting textual fidelity; initially retrieving external research is a separate research-capability action. Reference Integrity, Claim Support, and Factual Verification remain separate. Foundation Model knowledge—at any Model Role, including the Frontier Model Role—may raise a question or guide research, but it is not evidence. Corrections remain exact-revision proposals until an editor decides and one exact AI7 Apply commits them.

### Covered manuscript analysis

For a Task that claims whole-manuscript, comprehensive, or complete review, AI7 deterministically derives a Coverage Manifest from one exact Manuscript Pin. It prefers chapters, scenes, headings, and Manuscript Blocks; splits structures exceeding the attention budget; adds bounded overlap; and completely enumerates exact ranges/digests. A DSH Analysis Contract may declare context budgets, typed partial-result schema, reducer stages, and validation requirements, but it cannot omit a revision range or replace coverage with top-K retrieval.

Every unit result stays bound to exact range and evidence. Typed chapter/part/book reducers preserve source-unit lineage, confidence, conflicts, gaps, and unresolved items; required contradiction/continuity reconciliation precedes final prose. AI7 persists each generation as one immutable Manuscript Analysis Result Set Revision carrying its Manuscript Pin, Coverage Manifest, exact native artifact/contract and schema/reducer digests, unit/synthesis state, execution provenance, reuse-or-bypass lineage, and cost. A Task Outcome links it, while only separate explicit promotion creates an Editorial Artifact.

Incremental `同步到当前稿件` reuses dependency-compatible unchanged units and closes deterministic invalidation; `重新分析所选范围` bypasses model-result reuse for the selected/local dependency closure; `重新分析全书` bypasses all prior model results and covers the complete manifest. All append revisions. Coverage, reducer/synthesis closure, exact-revision freshness, and semantic/evidence assurance remain independent. Failures, skips, cancellations, and invalid output persist exact gaps and support missing-only continuation.

A Manuscript Checkpoint marks local invalidation only. A user-started Task may synchronize inside its exact authorized Run. New post-checkpoint, idle, scheduled, import-triggered, or cross-Run background analysis requires a matching active Background Analysis Enrollment. The product-built Baseline Manuscript Analysis Contract is the default selection inside such an Enrollment; the eight Editorial Dimensions and Plugin/user-defined kinds remain optional independent selections. Successful import commits first and shows analysis pending if no Enrollment exists or later analysis fails. Result feedback creates immutable exact-result Quality Signals and, for structured corrections/reanalysis, successor revisions; it is not factual proof, Policy activation or artifact mutation. Eligible decision signals may enter ADR 0094's automatic local learning pipeline under its governing basis and exclusions, without supplying source or egress authority themselves.

### Full review and delivery

[ADR 0113](../adr/0113-review-before-delivery.md) owns this flow. It is accepted design; `dev@80e21ec69` has only its starting points (the ordered 全文审校 procedure, Coverage Manifest, bounded synthesis, `read_blocks` and launch snapshot).

1. The editor confirms the manuscript, Book brief, scope, recipients and ceiling. One command freezes them in the launch snapshot. No delivery purpose is asked for.
2. One procedure Run carries two tracks. The scan enumerates every applicable interval. The read-through fills the reading ledger, fetches source text again and tests each important judgement against its strongest counterexample. Both use the same scheduler, reservations, egress gate and request records.
3. Results enter a review-ledger revision bound to that manuscript revision. Every required check keeps its own state, and merging findings keeps every member.
4. The ledger becomes deliverable when every required check has a terminal result. Until then the editor may read and decide, and continues only the missing parts.
5. A delivery draft selects from one ledger revision for one audience. Switching, merging and undoing send no request and leave the ledger untouched. The author-facing file is built from permitted fields only.
6. A later manuscript, premise, source or decision change marks its recorded dependents. Earlier ledgers, drafts and delivered files stay as they were.

| Record | Writer | Invalidated by |
| --- | --- | --- |
| 全书读书账本 (Working Reading Ledger) | Read-through stage | Changed text in an entry's range, or a conflicting entry |
| 统一审阅底账 (Review Ledger) | Review Ledger module, with editors' decisions | Never rewritten. A change creates a revision and names what needs checking. |
| 交付草稿 (Delivery Draft) | The editor, through the draft's own commands | A newer ledger or manuscript revision marks it 待刷新 and keeps hand edits |

### Workflow and delivery

AI7 advances a deliverable through deterministic workflow commands. Every exact Editorial Deliverable Revision is immutable; Manuscript Revision is the manuscript realization of that shared boundary. Review Decisions, Signoff Records, Milestone Versions (Manuscript only), Delivery Records (Production Documents), the Book Delivery Package, Publication Versions, External Export Policy, local-export Effects, receipts, and Public Release Permission remain separate. Workflow completion and DSH turn completion prove none of the others.

The Book Delivery Package is one versioned destination- and format-independent manifest over the Manuscript's Publication Version, the latest delivered version of every Production Document and the work records ([ADR 0077](../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)); a Production Document's handover is a Delivery Record of one exact version plus its exported file. Each rendered file instead receives a frozen Local Export Preparation after native destination/collision resolution, followed by an exact AI7 Effect Intent and Effect Approval before commit. Electron main presents the platform's familiar rename, cancel, or replace workflow, but the AI7 service owns the normalized exact target, authority, commit, verification, per-file receipt, and reconciliation. Cancellation attempts no file Effect; changed target or disposition invalidates preparation and approval; an ambiguous outcome stops retry. No export receipt means sent, handed off, delivered, or published.

After a Publication Version is designated, `correction / 更正`, `errata / 勘误`, `supersession / 替代`, `withdrawal / 撤回`, `reissue / 再版`, and `archive / 归档` remain distinct stable Maintenance Classifications on versioned Maintenance Cases. A Correction Proposal, accepted through 接受并应用, may create a new Manuscript Revision, Errata remains a versioned Editorial Artifact, and Supersession or Reissue requires a separately manual newer Publication Version. Prior revisions and records never move; withdrawal or archive changes only future AI7 use/visibility and proves no external recall, takedown, notice, delivery, or publication.

## Failure and continuation boundaries

| Failure or user action | Durable truth | Required response |
| --- | --- | --- |
| Renderer crash or reload | Service-owned manuscript journal, Task Ledger, and workflow state | Recreate projections and reopen the bounded editor window; do not infer lost or committed work from renderer state. |
| Electron main exit | Service persistence and last acknowledged journal state | Shut down supervised children when possible; on restart reconcile from authoritative stores. |
| AI7 service crash | On-disk manuscript, domain ledgers, command outbox, receipts, and continuation checkpoints | Recover and reconcile the service first. An ordinary safely resumable Run settles as `任务已中断 · 可续行` and awaits explicit Resume; renderer or harness state cannot advance business records independently. |
| DSH runtime failure inside the service | AI7 Run and attempt plus the last exact Harness Execution Span reference | Mark technical execution interrupted or indeterminate; preserve the Run; require explicit Resume after safe reconciliation; never fabricate Task Outcome or Effect failure. |
| Provider failure before any ambiguous external action | Frozen Approved Fallback Chain and policy | Use only the next compatible approved binding when AI7 classifies retry as safe. There is no harness fallback, only a provider one. |
| Final provider payload violates scope or egress policy | Complete assembled payload plus the bound Run Source Scope, Provider Resolution Plan, and Outbound Data Category | Refuse transmission, pause the execution, and expose a safe AI7 reason without sending any part of the payload. |
| Ambiguous provider or external Effect outcome | Effect identity, attempt, request and observed evidence | Stop automatic retry and fallback; require reconciliation or Manual Outcome Resolution. |
| Capability refusal or scope drift | Current Plan Envelope, activation, grants and Run Source Scope | Refuse with no side effect. Material drift requires Plan Revision and renewed Run Authorization. |
| Series Retrieval Exclusion becomes effective | Versioned current exclusion plus immutable original Plan Envelope, authorization, binding and evidence | Refuse every later affected Series read; suspend queued/active work for Plan Revision plus renewed authorization or cancellation; retain and impact-mark history; never ordinary-Resume or auto-resume from a superseding exclusion. |
| Native artifact revision or AI7 binding metadata does not match the Execution Binding | Immutable Execution Binding, exact carrier/source pin and AI7-managed provenance/compatibility/scope/ceiling state | Refuse to start or continue on an unknown identity; do not resolve an unpinned or silently reconciled artifact. |
| New background analysis dispatch has no matching active Enrollment | Import/checkpoint/result history plus current Enrollment projection | Create no model Run or cost; keep the successful import or manuscript state intact and show the affected analysis kind as pending. |
| Analysis unit/reducer fails, is skipped, cancelled, or invalid | Immutable partial unit/reducer results, Coverage Manifest and exact gap/conflict state | Append/persist the qualified incomplete revision; continue missing-only work only through a matching authorized Run, never repeat successful work silently or claim whole-revision completeness. |
| Required review check missing or known only from a summary | Review-ledger revision with the check's state and reason | Show saved findings and the gap, continue only that part, and refuse any complete-review claim or formal delivery of it (ADR 0113 §3). |
| Read-through reaches a limit, repeats itself or needs text outside its scope | Saved entries, judgements and the recorded stop reason | Stop the stage as unfinished. Ask before widening scope, recipient, tool or ceiling. Never substitute a synthesis. |
| Manuscript changes while a review runs | Launch snapshot and the new revision | Finish or stop against the pinned revision. A late result never overwrites newer text or marks it reviewed. |
| Delivery draft refresh conflicts with hand edits | Previous generated text, hand edits and the new proposal | Show all three. Keep the hand edit until the editor chooses. |
| User pause | Same Run and current attempt state | Stop dispatch at a safe boundary and retain a continuation checkpoint. |
| User cancel | Same Run plus already committed Effects/receipts | Interrupt pending execution; never claim cancellation reversed a committed Effect. |
| Resume | Explicit user action on the same Task Intent, Plan Envelope and Run | Revalidate authoritative AI7 state and, when unchanged, continue through a new technical span; restart safety alone never dispatches. |
| Retry | Same unchanged Run, new safe attempt | Create an explicitly linked attempt only when repetition is safe. |
| Redo | New semantics or fresh requested result | Create a new authorized Run. |
| Replay | Existing durable records | Perform no model call, capability invocation, or Effect. |

## Persistence boundary

The logical causal graph has two ledgers:

- the **AI7 Task Ledger** owns Task Intents, Run Records, attempts, commands, decisions, Effects, outcomes, workflow references, and provenance; and
- the **Harness Session Ledger** owns DSH model messages, Sessions, turns, steps, tool calls/results, compaction, diagnostics, and technical attempt history.

Book/manuscript stores separately own Coverage Manifests, immutable Manuscript Analysis Result Sets/Revisions and, once implemented, the reading ledger, review ledger and delivery drafts of ADR 0113; the Task Ledger links the producing Run/Task Outcome and Background Analysis Enrollment without copying those result bodies. Native-artifact storage separately owns exact carrier/source pins, imported-Skill working revisions, inert reconciliation candidates, AI7 binding metadata, update/adoption history, and rollback lineage. DSH Session history owns none of those business facts.

The cardinality is explicit: one Run owns one or more attempts; each attempt owns exactly one immutable Execution Binding and exactly one DSH Session lineage; each binding may reference one or more Harness Execution Spans. A Session lineage may never cross Run, Book, Run Source Scope, Provider Resolution Plan, or Outbound Data Category boundaries. Explicit Resume within the same attempt may add a new span only after lightweight revalidation proves the identical binding; reconciliation never submits it automatically. Retry creates a new attempt, binding, and Session lineage. Permission expansion requires a Plan Revision and renewed Run Authorization and can never mutate an existing binding; continuing work receives a newly bound attempt, or Redo when Run semantics change. A current permission reduction must refuse the affected call and pause or interrupt execution; a Series Retrieval Exclusion specifically invalidates same-binding Resume and requires Plan Revision plus renewed authorization while the historical binding remains immutable. The already-authorized deferred-connectivity path remains the narrow auto-dispatch exception only when Reconnect Preflight finds no such drift.

Bindings pin exact identities and semantic digests, including native DSH artifact revisions, their applicable AI7-managed provenance/compatibility/scope/ceiling state, the AI7 behavior composition, and the composed DSH configuration. Harness Execution Spans identify the exact technical ranges for dispatch, Resume, or Retry. Bindings carry references, never copied transcript content or transferred authority.

All product persistence sits under AI7-controlled locations inside one canonical Agent Data Root shared by the application/service instance and all windows except the Protected Secret Store, and this includes governed manuscript derivatives, the Harness Session Ledger, Book-bound analysis results, and the AI7-controlled native-artifact store. Application binaries and OS-disposable state are outside it. For a buildable launch, bootstrap creates a manifest-bound, digest-bound snapshot of required core runtime dependencies; before the product no-network interval, the launch path atomically materializes and re-verifies it into the selected Agent Data Root. A prefilled global store or another development root never supplies correctness. On Windows, the portable channel keeps data inside the AI7 folder and the installer normally uses `%LOCALAPPDATA%\AI7`. On macOS 15+ arm64, the root is the OS-resolved per-user Application Support location for `io.github.zhouy1017.ai7`, never beside the `.app`, with no silent fallback. Secrets remain outside copied product data and are resolved through Windows Credential Manager or macOS Keychain behind the same Credential Broker. Manuscripts, analysis results/indexes, and their other derivatives never enter repositories, hosted CI, build artifacts, or shipped fixtures.

## Composition and dependency boundary

DSH is consumed as exactly pinned public npm packages: ADR 0020's accepted `0.1.0-rc.6` baseline, the selected subset AI7's composition needs, one coherent version across that subset, and a committed lockfile. AI7 never depends on the `@deepseek-ai/dsh` CLI aggregate, because it transitively installs the generic shell, pwsh, terminal, and web tool packages the editorial surface excludes; absence from the dependency graph is a stronger guarantee than absence from the wiring. No `^`, `~`, branch, mutable tag, or `latest` is used. Pin bumps are explicit, one-at-a-time development changes, never automatic updates.

Adopting the framework is not adopting its defaults. Every DSH default that would reach an editorial Run must be justified for publishing work rather than inherited because it shipped, and AI7's Agent Behavior Assets are authored for editorial work rather than adapted from coding presets.

The product-facing DSH ecosystem preserves native Skill, Plugin, Bundle, Profile, and Agent Preset identities and versions while AI7 keeps their provenance, compatibility, scope, authority, audit, rollback, and current executable binding separate. Discovery/catalog visibility grants nothing. Acquisition and compatibility/conversion validation execute no artifact code. A compatible artifact may offer one visible install-and-enable action, but internal acquisition, validation, scoped enablement, and per-Run activation remain distinct. Any lifecycle hook, dependency script, or native code requiring execution is at least restricted until a separately authorized executable-admission and sandbox mechanism exists; exact catalog sources, adapters, trust tiers, and sandbox details remain deferred.

Foreign Skill import retains an immutable Source Skill Snapshot and produces a minimally derived versioned DSH working revision. Upstream reconciliation creates an inert candidate. Only explicit adoption or a matching Artifact Update Rule may change the executable working revision, and that rule is limited to trusted, conflict-free, validator-clean, non-expansive Skill changes. It cannot update code-bearing Plugins or core DSH packages. Every adoption appends provenance/working metadata; rollback restores artifact revisions but never revoked grants, rules, Enrollments, Provider permission, or Apply authority.

Each versioned Workflow definition and its technical logic remains owned by its exact native DSH artifact. An AI7 Workflow Profile, if retained, is only a projection or selector over that pinned definition, never a parallel executable definition. The built-in Manuscript baseline maps exactly to the read-only declarative native Profile `manuscript-editorial@1.0.0`, whose native ID is its carrier-directory basename, plus the separate AI7 projection `ai7.manuscript.editorial.zh-CN@2.0.0`; other carrier mappings remain deferred. AI7 alone owns every durable Workflow Instance, phase/gate state, signoff, scheduling decision, and deterministic business transition. DSH UI Plugins may retain self-contained presentation, in-memory, or artifact-local behavior and may render only inside the Book-bound Agent Workspace; any AI7 business-state, unpublished-data, credential, Provider, Effect, background, or Apply crossing remains behind the same AI7 shell, capability, and authority boundaries.

## Engineering verification

[ADR 0111](../adr/0111-adopt-four-layers-of-verification-after-gate-0-evidence.md) divides verification into four layers, and [CI and test boundaries](../agents/ci-test-boundaries.md) owns when each applies. The standing hosted CI surface is one logical E2E Functional Gate, executed on Windows Server 2025 (macOS deferred indefinitely under [ADR 0097](../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md)), covering complete user-facing journeys and regressions for observed bugs. Each platform execution follows the [Source Checkout Buildability Contract](../agents/source-checkout-buildability.md): fresh checkout, empty job-local dependency-store/build-output roots, the same documented developer bootstrap/build/readiness/lifecycle path, then a provider-free and network-free product execution interval containing no unpublished manuscript text or secret. Approved package-registry and immutable-artifact restoration precedes that interval, including declared integrity-bound secondary downloads; optional caches remain job-local and non-authoritative, and platform-native setup may differ inside the same gate. Build or packaging runs only when needed to launch each platform's E2E subject and has no independent gate or success record.

No other hosted gate stands beside it: none for architecture-closure, unit, integration, contract, property, coverage, static-analysis, performance, security, provider, plugin, schema, ABI, packaging, replay, provenance, reproducibility, or release-proof. Unit and service checks, guest scenes and package acceptance run as layers under ADR 0111. The accepted product behaviors above remain requirements.

## Design boundary

This accepted specification selects responsibilities and seams and retains ADR 0020's exact core DSH `0.1.0-rc.6` baseline. Beyond the exact built-in Manuscript Profile mapping, it does not select the final package list, catalog-source set, artifact/Plugin, sidecar or general artifact persistence schema, other DSH carrier mappings, sandbox, provider endpoint, credential, trusted launch-selector implementation, or package layout. Exact action authority comes from the applicable Owner instruction, Issue, and Commander dispatch; no design statement permits adjacent source copying, dependency/artifact installation, GitHub search, Provider call, manuscript handling outside the standing exceptions, implementation Issue decomposition, PR/integration, external action, release, or promotion to `main`.
