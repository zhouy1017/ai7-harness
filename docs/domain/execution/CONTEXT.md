# AI7 Execution

Status: **frozen design reference as of `dev@4c50ce31b0f15ff2bfadd2af17fc914c317e0f22` under [ADR 0064](../../adr/0064-reweight-repository-development-toward-value-first-delivery.md); canonical Execution context; term definitions change only through an ADR that names the clause**

The AI7 product language for Task Intents, native DSH artifacts, Task Ledger records, authority, Effects, and their exact bindings to Harness execution, kept distinct from Harness runtime primitives.

## Language

**Foundation Model**:
A replaceable, externally provided general-purpose language model invoked by AI7 through a governed model boundary; AI7 does not train or update its weights.
_Avoid_: AI7 model, learned editorial memory

**Editorial Intelligence Layer**:
The AI7-owned combination of professional knowledge, exact sources, approved memory, policies, skills, tools, provenance, feedback, and evaluations that adapts Foundation Model capability to editorial work.
_Avoid_: Fine-tuned model, prompt wrapper

**Model Training**:
Any process that updates or creates language-model weights from AI7 editorial materials or behavior; it is outside AI7's accepted product thesis.
_Avoid_: Editorial learning, retrieval, memory

**Agent Behavior**:
The observable way an AI7 agent assembles context, plans, selects and sequences tools, coordinates subagents, follows policy, handles approvals and recovery, and produces evidence and results.
_Avoid_: Foundation Model capability, editorial knowledge

**Agent Behavior Framework**:
A software framework whose extension and composition mechanisms shape, observe, and evaluate Agent Behavior without owning AI7 editorial truth or changing Foundation Model weights; DeepSeek Harness is the accepted foundation for this role.
_Avoid_: Foundation Model, Editorial Intelligence Layer

**Primary Agent Harness**:
The single production framework that supplies AI7's generic model conversation, context assembly, turn progression, model invocation, technical tool dispatch, streamed technical events, compaction, subagent mechanics where used, and in-turn recovery. DeepSeek Harness holds this role and is composed inside the AI7 Node service from an exactly pinned package subset; AI7 retains every product and business authority.
_中文_: 主代理执行框架
_Avoid_: AI7 runtime, product authority, second loop, Model Provider

**Primary Agent Harness Adapter**:
The AI7-owned module in the Node service that presents AI7-shaped execution operations while hiding DSH composition, Session, tool-event, provider-invocation, and storage details. It contains a composed in-process runtime, writes no AI7 domain record, and grants no authority.
_中文_: 主代理执行框架适配器
_Avoid_: Agent loop, AI7 Capability Facade, Provider broker, external process client

**Codex Interaction Model Reference**:
The non-runtime interaction and engineering reference from which AI7 may reinterpret task capture, context, progress, interruption, clarification, history, review, host boundaries, and extension ideas without adopting Codex branding, GUI code, coding defaults, or execution authority. It ships no dependency, process, Session, provider, fallback, adapter target, or source baseline.
_中文_: Codex 交互模型参考
_Avoid_: Codex runtime, Primary Agent Harness, UI baseline, component library, product shell

**Harness Agent Behavior Layer**:
AI7's configured use of the DeepSeek Harness Agent Behavior Framework, shaping Agent Behavior through profiles, bundles, presets, plugins, prompts/context, tools, policies, workflows, subagents, sessions, and hooks.
_Avoid_: Editorial Intelligence Layer, AI7 business authority

**Harness Behavior Composition**:
A versioned, reconstructable selection and configuration of Harness behavior-shaping components used by an agent or task.
_Avoid_: Hidden prompt, model weights

**Agent Behavior Improvement**:
An evaluation-driven, reviewable change to Harness Behavior Composition intended to improve how the agent performs work, without changing Foundation Model weights or silently promoting editorial knowledge.
_Avoid_: Model Training, Editorial Learning, runtime self-rewriting

**Policy Document**:
A versioned, human-reviewable and machine-validatable document that states product rules, scopes, authority boundaries, defaults, exceptions, and provenance; the active version governs behavior without hiding authority in prompts or code-only defaults.
_Avoid_: Configuration fragment, system prompt, informal guideline

**Post-run Policy Review**:
An evidence-based examination of a completed production run to determine whether a Policy Document should remain unchanged or receive a Proposed Policy Revision.
_Avoid_: Model self-training, automatic policy mutation

**Proposed Policy Revision**:
A new, non-destructive Policy Document version or diff authored by a user or AI agent, linked to its production-run evidence, rationale, evaluation, and expected effect; it does not rewrite historical versions.
_Avoid_: In-place policy edit, active policy

**Policy Revision Activation**:
The audited developer-reviewed transition that makes one Proposed Policy Revision the active Policy Document version. Under current authority, explicit user acceptance or non-expansive automatic calibration is insufficient without the developer review required by ADR 0018.
_Avoid_: File save, agent self-authorization

The existing ADRs disagree about whether even non-expansive Policy revisions may auto-activate. Until a separately authorized supersession resolves that conflict, the stricter developer-review rule in ADR 0018 governs every Policy revision; no native artifact, Artifact Update Rule, Default Execution Rule, or Background Analysis Enrollment can activate one.

**Task Intent**:
The exact goal, selected native DSH artifacts and revisions where applicable, inputs, Book or deliverable context, document/revision/selection pins, and expected Task Outcome of one requested task.
Wherever a Task names its range, the range reads as its latest plan version's, not as the range the Task Intent was first prepared with, which a Plan Revision leaves unchanged (Owner, 2026-10-07, Issue #288 甲).
_中文_: 任务意图
_Avoid_: Prompt, Run, Execution Plan

**Task Launch Snapshot**:
The immutable execution choice and exact manuscript state bound to one task by the editor's start action, shared by all categories and units of its Run. Later role-default changes do not retarget it ([ADR 0104](../../adr/0104-launch-tasks-with-an-immutable-execution-snapshot.md)).
_中文_: 任务启动快照
_Avoid_: Role default, prepared plan, per-category model choice

**Execution Plan**:
A versioned plan of capabilities, steps, expected artifacts, declared Effects and gates, stop conditions, and provider needs for one Task Intent.
_中文_: 执行计划
_Avoid_: Plan Preview, Plan Envelope, Harness plan-mode state

**Plan Preview**:
The concise human-readable projection of an Execution Plan and its uncertainties, authority boundaries, and expected outcomes; it carries no authority by itself.
_中文_: 计划预览
_Avoid_: Run Authorization, Plan Envelope

**Plan Envelope**:
The machine-authoritative limits within which Run Authorization permits execution, including capabilities, tools, sources, providers, privacy category, the exact Run Budget Ceiling state, fallback/retry rules, adaptation classes, and Effect gates.
_中文_: 计划权限边界
_Avoid_: Plan Preview, Effect Approval, standing permission

**Run Budget Ceiling**:
The optional AI7-owned hard monetary or usage ceiling for one Run, bound in the Plan Envelope as either an explicit value or `unset`; `unset` is the default and means only that AI7 applies no product-side per-Run ceiling, not that provider service is free, unlimited, or exempt from Provider Account Limits.
_中文_: 任务运行预算上限
_Avoid_: Provider Account Limit, cost estimate, Authority Ceiling, free service, unlimited provider account

**Run Budget Ceiling Reached**:
The terminal Task Outcome classification used when an explicit Run Budget Ceiling prevents further model dispatch; it preserves partial results and actual work but creates no new result-record type and cannot continue through Resume or Retry.
_中文_: 任务运行预算已达上限
_Avoid_: Provider Account Limit, Task success, paused Run, new Task Outcome type

**Plan Adaptation**:
A recorded adjustment to an Execution Plan that remains explicitly permitted by its unchanged Plan Envelope.
_中文_: 计划内调整
_Avoid_: Plan Revision, silent drift

**Plan Revision**:
A material change to a Task Intent, Execution Plan, or Plan Envelope that suspends execution until a renewed Run Authorization binds the new version.
_中文_: 计划修订
_Avoid_: Plan Adaptation, in-place historical edit

**Clarification Request**:
A durable typed wait asking the user for information needed to resolve ambiguity in intent, evidence, authority, or the next safe action.
_中文_: 澄清请求
_Avoid_: Ephemeral chat question, generic approval

**Task Outcome**:
A durable typed result recording actual-versus-planned work, evidence, artifacts or proposals, decisions, Effects and receipts, unresolved matters, and the safe next action.
_中文_: 任务结果
_Avoid_: Raw model response, Effect Receipt, authoritative manuscript state

**Task Ledger**:
The authoritative AI7 persistence plane for task-business facts and provenance links; each Workflow Instance, decision, Effect, and other domain record retains its own semantic ownership. It never duplicates the Harness execution event stream.
_中文_: 任务账本
_Avoid_: Harness Session Ledger, transcript, all AI7 domain storage

**Run Record**:
A stable-identity, append-only or versioned semantic provenance record for one authorized effort under an unchanged Task Intent and Plan Envelope; it may link multiple safe execution attempts or spans and one terminal Task Outcome.
_中文_: 任务运行记录
_Avoid_: Harness Session, Harness Execution Span, execution attempt, transcript

**Harness Session Ledger**:
The authoritative append-only Harness record of model-visible messages, effective requests, turns, steps, tool calls and results, execution events, and Session lineage.
_中文_: Harness 会话账本
_Avoid_: Task Ledger, editorial workflow state, Effect Receipt

**Harness Session**:
A durable Harness-native model-execution context whose Session Ledger records one evolving interaction history; it is not an AI7 Run Record or manuscript branch.
_中文_: Harness 会话
_Avoid_: Run Record, Workflow Instance, Manuscript Branch

**Harness Session Event**:
One ordered event in a Harness Session Ledger describing model or executor history without by itself establishing AI7 business authority or outcome truth.
_中文_: Harness 会话事件
_Avoid_: Domain event, Effect Receipt, editorial decision

**Execution Binding**:
A stable cross-ledger association between an AI7 Task Intent or Run Record and exact Harness identities, sequence ranges, and semantic-envelope digest without transferring authority or copying event content.
_中文_: 执行绑定
_Avoid_: Authorization, Effect Receipt, duplicated transcript

**Harness Execution Span**:
The exact contiguous Harness Session event range or explicit event-range set attributable to one AI7 dispatch, continuation, or retry.
_中文_: Harness 执行区段
_Avoid_: Run Record, execution attempt, whole Harness Session

**Event Projection**:
A non-authoritative, disposable, rebuildable AI7 read view derived from Harness Session Events; only an explicit AI7 domain transition may create business truth from observed execution.
_中文_: 事件投影视图
_Avoid_: Authoritative event, copied Session log, business decision

**Durable Session Watermark**:
The exact persisted Harness Session sequence through which one Event Projection has ingested events; it proves no correctness, completion, commit, progress, or continuation safety.
_中文_: 持久会话水位线
_Avoid_: Run Continuation Checkpoint, completion proof, progress

**Native DSH Artifact**:
A DSH-defined Skill, Plugin, Bundle, Profile, or Agent Preset preserved in its native carrier and identity while AI7 separately records provenance, compatibility, scope, authority ceilings, audit, rollback, and exact use. The AI7 records do not form a parallel artifact package or second runtime.
_中文_: 原生 DSH 构件
_Avoid_: AI7 Task Skill Package, authority grant, flattened extension file

**DSH Skill**:
A native declarative DSH instructional artifact containing its own supported instructions, resources, contracts, examples, or validation material. Its presence, acquisition, validation, enablement, or Session visibility grants no AI7 authority.
_中文_: DSH 技能
_Avoid_: Task Skill Package, DSH Plugin, Capability Grant

**DSH Plugin**:
A native DSH packaging, extension, or composition carrier that may distribute Skills and composition with optional code. AI7 may pin it as a technical dependency or, where applicable, a Capability Implementation, but it is never itself a Skill semantic unit, Policy Document, Model Provider, credential, authority source, or user-facing product brand. A Plugin carrying lifecycle hooks, dependency scripts, native code, or other executable behavior remains restricted until the applicable separate executable-admission and sandbox authority exists.
_中文_: DSH 插件
_Avoid_: DSH Skill, extension marketplace authority, product feature brand

**DSH Bundle**:
A native DSH packaging or composition carrier that groups exact compatible artifacts for technical reuse and may include optional code without merging artifact identities or conferring enablement, Run, Provider, Effect, background, or Apply authority. Any hooks, scripts, dependencies, native code, or other executable behavior remains subject to separate executable-admission and sandbox authority.
_中文_: DSH 构件包
_Avoid_: Delivery Package, authority bundle, AI7 workflow instance

**DSH Profile**:
A native DSH configuration artifact that selects or configures behavior-shaping components and may own or select an exact native Workflow definition and technical logic. It does not own AI7's durable Workflow Instance, phase/gate state, signoff, scheduling, or business transitions.
_中文_: DSH 配置档案
_Avoid_: Editorial Workflow Profile, Capability Profile, authority profile

**DSH Agent Preset**:
A native DSH artifact selecting an agent's technical behavior composition, prompts, tools, Profiles, Bundles, or defaults. It cannot create AI7 scope or authority and is not an AI7 Agent identity.
_中文_: DSH 代理预设
_Avoid_: AI7 Agent, Run Authorization, standing permission

AI7 preserves the exact native identity, revision, and carrier bytes of each acquired artifact. Separate AI7-owned metadata supplies provenance, compatibility/conversion findings, scope, authority ceilings, audit, and rollback. The final names and schemas for that metadata, catalog sources, conversion/reconciliation records, scoped enablement, and per-Run activation remain implementation decisions. Discovery, acquisition and pinning, compatibility/conversion validation, scoped enablement, exact per-Run activation, and formal Manuscript Apply are distinct stages: acquisition and validation execute no artifact code; installation or enablement grants no Run, manuscript, Provider, credential, network, Effect, background, or Apply authority.

**Source Skill Snapshot**:
The immutable exact source bytes and provenance captured when a foreign Skill is imported, retained independently from every AI7-compatible working revision.
_中文_: 源技能快照
_Avoid_: executable working copy, latest upstream Skill, mutable import

**Imported Skill Working Revision**:
One versioned, minimally derived DSH-valid working revision produced from a Source Skill Snapshot for AI7 compatibility, with transformation provenance and no authority beyond what AI7 separately grants.
_中文_: 导入技能工作修订
_Avoid_: Source Skill Snapshot, silent conversion, upstream replacement

**Artifact Update Rule**:
An explicit revocable rule that may adopt a reconciled Imported Skill Working Revision only when the candidate is trusted, conflict-free, validator-clean, and non-expansive relative to the currently executable revision. Reconciliation output is otherwise inert; expansive changes return to explicit review. The rule cannot update a code-bearing DSH Plugin or core DSH package, grant new authority, or restore authority revoked after the predecessor revision.
_中文_: 构件更新规则
_Avoid_: automatic upstream update, Plugin update channel, standing expansion authority

**Authority Ceiling**:
The maximum capabilities, eligible scope kinds, Model Role needs, and Effect classes AI7 permits one exact native DSH artifact revision — or one Captured Procedure version: its steps, their executors, output kinds, model and search-engine use, and the current-Book Run Source Scope ([ADR 0087](../../adr/0087-make-a-captured-procedure-runnable-through-the-review-run-path.md) §4) — to request; the Procedure Definition successor pins its declared stages, tools, outputs and eligible scope under [ADR 0095 §1](../../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#1-every-task-is-one-run-of-a-procedure). It is AI7-owned metadata, not a native-artifact claim or current Run authority.
_中文_: 权限上限
_Avoid_: Capability Grant, Run Authorization, standing permission

**AI7 Capability**:
A stable governed product operation available only through policy-aware AI7 boundaries, independent of how Harness exposes an invocation adapter.
_中文_: AI7 能力
_Avoid_: Harness Tool, Capability Implementation, feature screen

**Capability Implementation**:
One pinned installed implementation of an AI7 Capability, kept separate from native DSH instructional artifacts and runtime authority.
_中文_: 能力实现
_Avoid_: DSH Skill, Model Provider, Harness Skill Provider

**Harness Tool**:
A model-visible invocation adapter in the Harness tool pipeline; its visibility or successful call does not establish AI7 product authority or outcome proof.
_中文_: Harness 工具
_Avoid_: AI7 Capability, Capability Grant, Effect Receipt

**Capability Grant**:
Exact authority in one immutable per-Run activation binding to invoke an AI7 Capability under stated operation and scope constraints.
_中文_: 能力使用许可
_Avoid_: Authority Ceiling, Execution Grant, Effect Approval

The per-Run activation binding intersects exact native artifact revisions, their AI7-managed provenance/compatibility/scope/ceiling data, the Plan Envelope, Run Source Scope, Provider Resolution Plan, applicable policies, Capability Grants, and credential references. DSH Session or Plugin membership is not such a binding. Its final record name and schema remain deferred.

**DSH Analysis Contract**:
A versioned DSH-native declaration of an analysis kind's purpose, coverage and Analysis Unit requirements, Model Roles, reducer composition, typed outputs, evidence, and validation expectations. AI7 separately authorizes each Run, enforces Book/source/provider boundaries, and persists result provenance; the contract itself grants no dispatch, background, Provider, manuscript, Effect, or Apply authority.
_中文_: DSH 分析契约
_Avoid_: Background Analysis Enrollment, Manuscript Analysis Result Set, Workflow Instance

**Implementation Assumption**:
A design-stage expectation about DSH or platform behavior paired with the bounded response if implementation finds otherwise. It records uncertainty without creating an evidence task, validation gate, authority, or product promise.
_中文_: 实现假设
_Avoid_: Verified capability, defect, acceptance test, Owner blocker

**Run Source Scope**:
The exact Book, Series, Cross-project, source, and revision read boundary authorized for one Run. Its frozen record is never rewritten, while a later effective restriction may reduce executable access and force Plan Revision plus renewed Run Authorization but can never expand access silently.
_中文_: 任务运行来源范围
_Avoid_: Working Corpus, Outbound Data Category, mutation authority

Under `developer-live`, only an admitted Public SampleBook's Run Source Scope may ever reach Model Provider transmission (ADR 0065), and that boundary is enforced twice. The primary refusal is a lineage check the baseline-analysis owner (`src/service/analysis/baseline-analysis-store.ts`) applies at prepare time, before any workspace-profile pin, credential check, or Run Authorization exists; `tests/service/developer-live-analysis.test.ts` proves it reachable by preparing a Task on a Book outside the admitted lineage and asserting the `ANALYSIS_LINEAGE_UNAVAILABLE` refusal reaches the caller. The later transmittable-set check the execution owner (`src/service/analysis/execution.ts`) applies immediately before dispatch is defence in depth for the same boundary: no test can reach it while the earlier refusal stands, because a non-admitted Book is already refused before a Run Authorization can exist to dispatch. A weakened or removed lineage check therefore fails the covering test above, which is what points at it rather than at the later check.

**Model Role**:
A provider-independent function actually needed by a Task Intent, native DSH artifact, or DSH Analysis Contract, such as planner, writer, reviewer, embedder, or reranker.
_中文_: 模型角色
_Avoid_: Model Provider, model name, Provider Binding

**Foreground Pro Role**:
The Model Role for editor-facing deep reasoning and long-form editorial production: whole-book and ranged Review Runs and cross-unit synthesis, Factual Verification, Baseline and Custom Manuscript Analysis, Initial Evaluation, Reader's Reports and Evaluation Rewrite, and derivative document Writing Tasks ([ADR 0107](../../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md); `Pro` describes the high-reasoning capability tier, never a vendor's model branding; supersedes the historical `Main Editorial Role` / `主编辑角色`).
_中文_: 前台 Pro 角色
_Avoid_: Main Editorial Role (legacy alias), vendor-specific Pro model brand, editor, decision maker, factual authority

**Foreground Flash Role**:
The Model Role for editor-facing, low-latency interactive dialogue and localized text adjustments — manuscript Q&A and Editorial Dialogue (`editorial-dialogue`), Global AI Assistant dialogue (`global-agent-dialogue`, `global-agent-scoped-dialogue`), localized passage polish / scoped AI edit (`editorial-polish`, `scoped-edit`), and single-region conflict suggestion regeneration (`conflict-regenerate`) — inheriting the Foreground Pro Role binding by default when not separately configured ([ADR 0107](../../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md); `Flash` describes the low-latency capability tier, never a vendor's model branding).
_中文_: 前台 Flash 角色
_Avoid_: Underlying Flash Role, vendor-specific Flash model brand, factual authority

**Underlying Pro Role**:
The Model Role for behind-the-scenes high-capability induction, autonomous learning and knowledge distillation whose reasoning process is not part of foreground manuscript editing — specifically Autonomous Learning Rule Synthesis (`learning-curation` / `learning-synthesis`, inducing durable house/book `审阅偏好` proposals, resolving rule conflicts and producing the `审阅习惯总结` from pre-tidied editing examples and supervision directives) — inheriting the Foreground Pro Role by default while allowing a dedicated, even stronger reasoning model or higher reasoning effort to be configured ([ADR 0107](../../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md); replaces the unused `Difficult Escalation Role` / `Frontier Model Role` placeholders).
_中文_: 底层 Pro 角色
_Avoid_: Underlying Flash Role, Foreground Pro Role, automatic policy mutation, factual authority

**Underlying Flash Role**:
The Model Role for behind-the-scenes, non-user-facing structured tasks whose difficulty lies within a lightweight Flash model's capability and whose output is verified by deterministic code before taking effect — including unstructured standards-table and guideline-clause formatting (`standards-table-formatting`, `guideline-clause-formatting`), autonomous-learning sample pre-tidying and deduplication (`learning-sample-tidying`), retrieval query expansion and candidate reranking (`retrieval-query-expansion`, `retrieval-rerank`), non-Chinese material translation (`material-translation`), and channel connection probes (`model-connection-test`) ([ADR 0107](../../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md); `Flash` describes the lightweight capability tier, never a vendor's model branding; supersedes the historical `Fast Interaction Role` / `快速交互角色`).
_中文_: 底层 Flash 角色
_Avoid_: Fast Interaction Role (legacy alias), Foreground Flash Role, Underlying Pro Role, unverified free-form output, factual authority

Concrete provider/model defaults are configuration decisions owned by [ADR 0080](../../adr/0080-assign-a-provider-route-and-model-to-every-task-that-transmits.md), [ADR 0089](../../adr/0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md), [ADR 0094](../../adr/0094-unified-multi-provider-runtime-global-learning-agent-and-word-track-changes-intake.md) and [ADR 0107](../../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md), not part of these role definitions.

These four named roles (`Foreground Pro Role`, `Foreground Flash Role`, `Underlying Pro Role`, `Underlying Flash Role`) form the 2×2 Model Role matrix (`前台/底层 × Pro/Flash`; historical ledger and wire readers continue to recognize `Main Editorial Role`, `Fast Interaction Role`, `Difficult Escalation Role` and `Frontier Model Role` as legacy aliases). Task Intents, native DSH artifacts, and DSH Analysis Contracts may declare hard requirements and soft preferences, never a provider, model, endpoint, or credential. A default binding is a configuration fact, never factual authority; output remains a proposal or research lead.

**Model-role Requirement**:
A non-negotiable capability, context, policy, or compatibility condition for one used Model Role.
_中文_: 模型角色硬性要求
_Avoid_: Model-role Preference, provider choice

**Model Comparison Reading**:
A deliberate second reading of the same passages under the same recorded conditions with only the model changed, shown beside the first result. It is a linked attempt with its own recipient, authority and budget; it writes no finding, decision, coverage, default or learning evidence ([model routing](../../development/model-routing.md#compare-another-model-on-the-same-passages)).
_中文_: 换模型试读
_Avoid_: a retry, a fallback, a finding follow-up, a model ranking, a Full Manuscript Review

**Model-role Preference**:
A quality, cost, or speed ranking applied only after every hard user and policy constraint is satisfied.
_中文_: 模型角色偏好
_Avoid_: Model-role Requirement, hard budget override

**Model Provider**:
An external or local service offering concrete models through an adapter, distinct from skill sources and Capability Implementations.
_中文_: 模型服务提供方
_Avoid_: Provider, Harness Skill Provider, Capability Implementation

**Provider Binding**:
The exact Model Provider, model, profile or configuration revision, adapter version, and opaque credential binding used for one Model Role attempt.
_中文_: 模型提供方绑定
_Avoid_: Model Role, mutable provider preference, credential value

**Provider Resolution Plan**:
The immutable preflighted primary Provider Binding and ordered compatible fallback bindings for the Model Roles in one Run.
_中文_: 模型服务选用方案
_Avoid_: Plan Envelope, dynamic provider selection, skill-owned provider

**Provider Preflight**:
The review that resolves Model Roles and shows Provider Bindings, Outbound Data Category, Run Source Scope, exact Run Budget Ceiling state, and blockers before Run Authorization.
_中文_: 模型服务预检
_Avoid_: Run Authorization, provider picker, live model call

**Provider Account Limit**:
An external Model Provider account quota, spending control, or credit condition that can block dispatch independently of the Run Budget Ceiling and Plan Envelope.
_中文_: 模型服务账户限额
_Avoid_: Run Budget Ceiling, Run Budget Ceiling Reached, provider rate limit, AI7 scheduler capacity, automatic fallback authority, free-service claim

**Connectivity Wait State**:
The durable state of an exactly authorized deferred-start Run that has not begun model work because required network or Model Provider service connectivity is unavailable; it remains cancellable and carries no implication of provider transmission or usage.
_中文_: 联网等待状态
_Avoid_: Resume-ready Run State, Run Capacity Wait, paused Run, provider call in progress

**Reconnect Preflight**:
The deterministic revalidation after connectivity or model-service readiness returns that may automatically dispatch only a Start When Online Run whose exact authorized target, scope, provider, outbound category, Run Budget Ceiling state, credential reference, policies, and other material boundaries remain unchanged.
_中文_: 联网恢复预检
_Avoid_: Resume, new Run Authorization, connection test alone, silent fallback

**Approved Fallback Chain**:
The ordered compatible Provider Bindings already visible and frozen in an authorized Provider Resolution Plan.
_中文_: 已批准备用链
_Avoid_: Silent fallback, any available provider

**Credential Reference**:
An opaque non-secret identifier resolved only inside its authorized consumer boundary.
_中文_: 凭据引用
_Avoid_: API key, secret value, environment variable

**Credential Broker**:
The AI7 authority that maps an exact per-Run activation binding, AI7 Capability, Run or Domain Command, and logical credential slot to an approved Credential Reference and releases the value only to the final consumer.
_中文_: 凭据代理服务
_Avoid_: Protected Secret Store, credential catalog, prompt injection

**Protected Secret Store**:
The operating-system-protected store holding secret values behind Credential References without exposing them to native DSH artifacts or model-visible state.
_中文_: 安全凭据库
_Avoid_: Credential Broker, ordinary configuration, project data

**Outbound Data Category**:
A classification describing content sent for Model Provider processing. It does not grant or refuse processing authority.
_中文_: 外发数据类别
_Avoid_: Run Source Scope, Public Release Permission, credential

**Provider Processing Policy**:
A historical Policy Document recording former Model Provider content and scope admission. Runtime processing no longer selects or verifies it under ADR 0102.
_中文_: 模型服务数据处理策略
_Avoid_: External Export Policy, Public Release Permission

[ADR 0102](../../adr/0102-retire-runtime-policy-locks-and-frozen-fixture-admission.md) retires document and fingerprint admission. Trusted launch scope still controls the provider-free transport boundary.

**External Export Policy**:
A Policy Document governing transfer of an exact deliverable revision, source, or package across AI7-controlled storage to a named non-provider destination, including a user-chosen local filesystem destination. It is evaluated for each export Effect and is never a Delivery Package field, standing overwrite grant, Public Release Permission, or outcome proof.
_中文_: 对外导出策略
_Avoid_: Provider Processing Policy, Delivery Package authority, Effect Approval, Effect Receipt, Public Release Permission

[ADR 0102 clause 4](../../adr/0102-retire-runtime-policy-locks-and-frozen-fixture-admission.md) removes the historical document fingerprint from model launch while preserving export eligibility, preparation, approval and receipts.

<a id="local-export-preparation"></a>
**Local Export Preparation**:
A frozen per-file pre-Effect record created after platform-native destination and collision resolution, binding one exact eligible target — an Editorial Deliverable Revision, a Production Document version, a Book Delivery Package version, a Report, or a database export package — rendered format, filename, final local path, fidelity disposition, payload digest, create-or-replace disposition, and applicable External Export Policy. It supplies the exact target for a separate Effect Intent and Effect Approval; a changed path or disposition requires a new preparation.
_中文_: 本地导出准备
_Avoid_: Delivery Package, mutable file-dialog state, standing overwrite permission, Effect Approval, Effect Receipt, exported file

**Bundled Promotion Gate**:
The repository and release process that alone may assign bundled provenance to a validated native DSH artifact revision.
_中文_: 内置技能晋级关口
_Avoid_: scoped artifact enablement, in-product trust escalation, self-promotion

**Run Authorization**:
The exact authority record permitting one Run for one Task Intent and Plan Envelope digest, including its provider, data, source scope, exact Run Budget Ceiling state, adaptation, and other reviewed bindings. A newly user-initiated Task may receive it through the user's direct decision or a matching active Default Execution Rule. A new autonomous background manuscript-analysis dispatch instead requires a matching active Background Analysis Enrollment and creates its own exact Run. ADR 0094 separately permits automatic Curation Passes under the active disclosed learning authorization envelope, with exact source/outbound/provider/policy pins and preflight. Moving the same authorized Run into the background changes presentation only and does not create a new origin.
_中文_: 任务运行授权
_Avoid_: Execution Grant, Effect Approval, standing permission

Provider setup, credential configuration, manuscript import, artifact acquisition or enablement, DSH Session/Plugin membership, a Default Execution Rule without a newly user-initiated matching Task, and a Background Analysis Enrollment without a matching exact dispatch each remain non-authorizing. New autonomous manuscript-analysis dispatch requires a still-active matching Enrollment; automatic curation instead requires ADR 0094's active learning envelope and exact dispatch. Neither grants authority for the other or for unrelated background work.

**Global Agent Session**:
A project-independent dialogue identity for learning supervision, memory governance and explicitly scoped cross-workspace retrieval. It does not imply a current Book, manuscript mutation authority or an unrestricted source scope.
_中文_: 全域智能体会话
_Avoid_: Book-bound Agent Workspace, global Run Authorization, second agent loop

**Default Execution Rule**:
An explicit revocable rule that may issue the exact Run Authorization for a newly user-initiated matching Task without a second start decision, inside the rule's frozen task, artifact, scope, provider/data, budget, and capability constraints. It never originates, schedules, or expands work by itself.
_中文_: 默认执行规则
_Avoid_: scheduler, background authority, standing Provider permission

**Background Analysis Enrollment**:
An explicit revocable authority allowing new background Runs for named manuscript-analysis kinds within exact Book/source, Provider/data, budget, cadence or trigger, and DSH Analysis Contract bounds. Each dispatch remains separately recorded and policy-gated. Enrollment grants no formal manuscript mutation, external Effect, general background learning, background Policy work, or AI7 Apply, and setup, import, acquisition, installation, or enablement never creates or activates it.
_中文_: 后台分析登记
_Avoid_: Provider setup, artifact enablement, Default Execution Rule, general scheduler permission

**Background Processing Enrollment**:
The per-kind generalization of Background Analysis Enrollment ([ADR 0095 §3](../../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#3-an-idle-time-background-lane)): an explicit, disclosed, revocable authority with a mandatory budget ceiling under which named kinds that need no immediate result — analysis sync, index and embedding builds, learning curation passes, factual re-checks, custom analysis, deferred procedure stages — may dispatch during the editor's idle time, each dispatch separately recorded and policy-gated; ADR 0094's disclosed enabled-learning envelope remains an independent authority for automatic curation.
_中文_: 后台处理登记
_Avoid_: Background Analysis Enrollment (the manuscript-analysis special case), scheduler, standing Provider permission

**Deferred Start**:
The editor's choice, made when starting one task, that its Run waits for idle time instead of starting now; it is an explicit start, carries the same exact Plan and authorization, and yields its foreground place when the editor returns to the keyboard.
_中文_: 空闲时处理
_Avoid_: background authority, Enrollment, pause

**Procedure Definition**:
An AI7-owned, versioned, digest-pinned document (`ai7.procedure-definition/2`) stating a role and the editor's bounded task instruction, an ordered list of Procedure Stages with their stage types, inputs, tool whitelists, parallelism, output templates, exemption rules and budget shares, and the output kinds a run produces. Every task is one run of a Procedure Definition; pre-installed procedures re-express the built-in kinds, and the house may rewrite, create, capture, version and reuse procedures ([ADR 0095 §1](../../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#1-every-task-is-one-run-of-a-procedure)). It grants no Run, Provider, Apply or export authority.
_中文_: 工序定义
_Avoid_: Captured Procedure (its review-only predecessor), DSH Skill, prompt, template, automation

**Procedure Stage**:
One step of a Procedure Definition, of a stage type from the product-built registry — 通读记账, 分块审读, 确定性检查, 断言抽取, 联网取证, 跨单元归并与跨章一致性, 综合, 起草, 派生报告 — executed inside the Run's Plan Envelope as a declared operation class.
_中文_: 工序阶段
_Avoid_: Analysis Unit, turn, tool call

**Stage Artifact**:
The durable product of one Procedure Stage within one Run, carrying its source units and exact anchors, consumed by later stages and never itself a manuscript change.
_中文_: 阶段产物
_Avoid_: Result Set Revision, Editorial Artifact, mark

**Editorial Task Instruction**:
The editor's own instruction for one procedure run, bounded in length, attributed to the procedure version, free of any house person's name except as the editor's own original words under [ADR 0099 §1](../../adr/0099-distinguish-public-release-from-scoped-global-agent-processing.md#1-proposed-decision-ordinary-production-original-field-processing), transmitted under its own outbound data category 编辑任务说明, and never an override of AI7's contract framing.
_中文_: 编辑任务说明
_Avoid_: prompt, system instruction, Task Intent goal label

**Execution Grant**:
One-shot authority for an agent to execute one frozen guarded step within an authorized Run and unchanged Plan Envelope.
_中文_: 单次执行许可
_Avoid_: Run Authorization, durable Effect Approval, editorial acceptance

**AI7 Apply**:
The only AI7 boundary through which a formal agent-originated manuscript diff may commit to authoritative Manuscript state. One explicitly confirmed single-use Apply binds an exact Book, base Manuscript Revision pin, diff digest, and targets; immediately rechecks drift, requires explicit editor reconciliation or renewal when the base changed, and records the exact outcome. No native artifact, Artifact Update Rule, Default Execution Rule, Background Analysis Enrollment, Run, DSH Session, Plugin, or prior confirmation can contain, inherit, reuse, or broaden Apply authority.
_中文_: AI7 正式应用
_Avoid_: Proposal Decision, generic file write, reusable mutation permission, Effect Approval alone

**Effect**:
One declared authoritative or externally visible action whose identity, authority, outcome, and replay safety are tracked independently from other actions in a Run, workflow, or Domain Command.
_中文_: 受控动作
_Avoid_: Tool call, whole Run, generated suggestion

**Effect Intent**:
The exact pre-dispatch record of a planned Effect, binding its semantic envelope, target or destination, expected version, payload digest, policy, and required authority.
_中文_: 受控动作意图
_Avoid_: Attempt, Effect Receipt, generic plan step

**Effect Approval**:
Durable authority to attempt one exact governed Effect Intent; material target, payload, plan, scope, or policy drift invalidates it.
_中文_: 受控动作批准
_Avoid_: Proposal Decision, Execution Grant, proof of completion

**Effect Receipt**:
Durable outcome evidence binding one Effect identity and idempotency key to its exact authoritative result or classified external outcome without storing the payload itself.
_中文_: 受控动作回执
_Avoid_: Effect Approval, tool result, success toast

**Ambiguous External Outcome**:
The state in which an external Effect may have completed but available evidence cannot prove either completion or safe non-completion. A model request whose outcome is unknown is not an Ambiguous External Outcome: it settles its own unit as an outcome-unknown gap, the Run completes, nothing is resent automatically, and a later attempt for that unit is newly authorized with its possible double billing disclosed ([ADR 0095 §2](../../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#2-an-execution-governor-and-real-throughput)).
_中文_: 外部动作结果不明
_Avoid_: Failure, timeout, retryable error, unit outcome unknown

**Manual Outcome Resolution**:
An evidence-bound user determination about one Ambiguous External Outcome, retained with its manual evidence class rather than presented as system verification.
_中文_: 人工结果确认
_Avoid_: Effect Receipt without qualification, arbitrary override

**Domain Command**:
An exact request to change AI7 business state through its owning domain boundary; a direct deterministic Domain Command need not create a model-driven Run.
_中文_: 领域命令
_Avoid_: Prompt, Harness tool call, Task Intent

**Prepared Command**:
A frozen Domain Command whose target, version, payload, policy, authority, and idempotency conditions have been validated but whose Effect has not yet been proven.
_中文_: 已准备命令
_Avoid_: Effect Receipt, completed command, mutable draft

**Command Outbox**:
The durable Task Ledger record committed with a Domain Command and awaiting deduplicated delivery across the AI7-to-Harness persistence boundary.
_中文_: 命令发件箱
_Avoid_: Harness inbox, completion receipt, transient queue

**Run Continuation Checkpoint**:
A verified AI7 semantic boundary recording unchanged Run state, authoritative workflow and Effect references, and the next safe dispatch into a new Harness Execution Span.
_中文_: 运行续行检查点
_Avoid_: Durable Session Watermark, Session flush, Manuscript Checkpoint

**Resume-ready Run State**:
The settled interrupted-Run state in which unchanged semantics and pins plus a verified Run Continuation Checkpoint permit—but never dispatch—Resume after lightweight revalidation and explicit user action.
_中文_: 任务运行可续行状态
_Avoid_: Cooperative Run Pause, Connectivity Wait State, Run Capacity Wait, Retry availability, process restoration, Run invalidated by an effective source restriction

**Resume**:
User-requested continuation of the same Run under unchanged semantics from authoritative AI7 state after lightweight revalidation, possibly through a new Harness Session or Harness Execution Span; safe restart reconciliation alone never dispatches it.
_中文_: 续行
_Avoid_: Retry, Redo, automatic process restoration, continuation after a material source restriction

**Retry**:
A new explicitly linked execution attempt within the same unchanged Run when evidence proves repetition is safe; a model-request unit gap instead needs the separately authorized new attempt with possible double billing disclosed under [ADR 0095 §2](../../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#2-an-execution-governor-and-real-throughput).
_中文_: 重试
_Avoid_: Resume, Redo, automatic ambiguous-Effect repetition

**Redo**:
A new Run with renewed authorization when semantics change, the user requests a fresh result, or a terminal Run requires a changed Run Budget Ceiling.
_中文_: 重做
_Avoid_: Retry, Resume, in-place Run mutation

**Replay**:
Reconstruction or return of existing durable records without invoking the model, repeating an Effect, or creating a new execution attempt.
_中文_: 重放
_Avoid_: Retry, re-execution, regeneration

**Editorial Capability Profile**:
The shipped capability profile for editorial users, exposing domain-shaped AI7 Capabilities only and never a generic shell, roaming filesystem, or arbitrary network tool. Users cannot escalate out of it.
_中文_: 编辑端能力档案
_Avoid_: Editorial Profile (the Editorial-context dimension defaults), Harness Profile, a settings toggle

**Developer Capability Profile**:
The unshipped capability profile carrying the generic tool surface, used to build AI7 and by Repository Development Dispatch workers. A build and repository artifact, never a product setting.
_中文_: 开发端能力档案
_Avoid_: Editorial Capability Profile, an in-product power-user mode, an escalation path

**Agent Data Root**:
The one canonical AI7-owned directory shared by one running application/service instance and all its windows, intended as the platform filesystem boundary for AI7-controlled persistent business and technical state, governed Book stores and derivatives, and per-Run scratch. It excludes application binaries, OS-disposable state, and the Protected Secret Store and lives outside any repository working tree. Windows placement follows its portable/installed rules; macOS uses the OS-resolved per-user Application Support location for `io.github.zhouy1017.ai7` with no silent fallback. Run Source Scope is the nested semantic read boundary. Until a concrete Windows or macOS confinement mechanism is selected and shown sufficient for a stronger claim, AI7 capability and service facades are the enforceable boundary and AI7 assumes no whole-process OS filesystem isolation.
_中文_: 智能体数据根目录
_Avoid_: Run Source Scope, a general filesystem grant, a proven whole-process OS sandbox, a repository working tree

**Data Version**:
The identifier of AI7's stored data format, frozen at each release and changed only when necessary, separate from the software version, written into every store and export package, and governing upgrade backup, disclosure and rollback ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)). 0.7.9 raises it to Data Version 2 at schema revision 117; a Data Version 1 store reaches it only through the in-app upgrade tool ([ADR 0105](../../adr/0105-fold-the-storage-baseline-undo-by-editor-step-and-upgrade-in-app.md)).

> Owner 2026-11-24：本轮作为 0.7.9 交付，0.8.0 待 Owner 额外审阅后再定
_中文_: 数据版本
_Avoid_: the software version, a migration script, a Manuscript Revision, the Product Data Location

**Agent Behavior Asset**:
A versioned prompt, instructional text, task guidance, or bounded ranking parameter—possibly carried by a native DSH Skill, Bundle, Profile, or Agent Preset—that shapes output quality and never grants authority. An agent may propose a revision, but imported Skill reconciliation remains inert until explicit adoption or a matching Artifact Update Rule, and authority-expanding change always returns to review.
_中文_: 智能体行为资产
_Avoid_: Policy Document, House Editorial Memory, model weights, hidden runtime configuration

**E2E Functional Gate**:
The project's sole automated engineering-test surface: one logical provider-free gate running the same complete supported journey IDs and observed-bug regressions on Windows Server 2025 through the launchable product path (the macOS execution is deferred indefinitely under [ADR 0097](../../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md)). It uses only public test material admitted for the exact journey—public synthetic data or an Owner-designated Public SampleBook—fails when its Windows job fails, and makes no separate layer, performance, security, provider, packaging, replay, release, or architecture-closure claim.
_中文_: 端到端功能关口
_Avoid_: Factual Verification, Workflow Gate, Effect Receipt, architecture proof

**Check Coverage Record**:
The execution-side record of one Full Manuscript Review's required checks against the ranges they must cover: done, failed, unread, read only as a summary, or not applicable with its reason, each bound to the manuscript, check and content versions used. It decides whether the review may be called complete, under the same authorization and budget as the Run, and names what a resumed review still owes. Approved on 2026-12-14 and not implemented in 0.7.9 ([ADR 0077, amendment of 2026-12-14](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)).
_中文_: 检查覆盖记录
_Avoid_: Coverage Manifest (the plan of what to read), Working Reading Ledger, Task Ledger, the editor's 已处理 count, proof that every problem was found
