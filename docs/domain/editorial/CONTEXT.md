# AI7 Editorial

Status: **frozen design reference as of `dev@4c50ce31b0f15ff2bfadd2af17fc914c317e0f22` under [ADR 0064](../../adr/0064-reweight-repository-development-toward-value-first-delivery.md); canonical Editorial context; term definitions change only through an ADR that names the clause**

The domain language for Chinese literary-publishing work across Books, manuscripts, sources, revisions, editorial proposals, and related publication texts.

## Language

**Primary Editorial Role**:
The modeled AI7 operator is an editorial professional exercising literary and publication judgment in a leading literary publishing house in mainland China.
_Avoid_: Generic user, casual writing-app user

**Chinese-first Editorial Work**:
AI7 assumes Chinese for normal operator interaction and for the primary language of a Book and its Editorial Deliverables. Mixed-language material is explicit rather than silently normalized.
_Avoid_: Language-neutral default, English-first workflow

**Unpublished Editorial Material**:
Manuscripts, sources, working material, or derivatives that have not been authorized for public release. They require protection from unauthorized public disclosure but are not inherently classified or high-secrecy data.
_Avoid_: Confidential manuscript, classified data, secret document

**Public Release Permission**:
Explicit authority to make identified Unpublished Editorial Material accessible through an identified public channel. Internal editorial processing and public release are distinct actions.
_Avoid_: Generic approval, confidentiality clearance

**Book**:
The local source, privacy, and mutation authority for one intended published work, at most one primary Manuscript, its sources, Tasks, workflows, and related Editorial Deliverables; Book identity does not imply that the work has a Manuscript yet or has been delivered or published.
_中文_: 图书
_Avoid_: Manuscript, multi-work container, filesystem folder, workspace, generic project, publication status

**Editorial Deliverable**:
A Book-related text prepared or revised through editorial work: the primary Manuscript and the Book's Production Documents (news release, promotion article, review article, launch materials, marketing points and other house-configured types). The Manuscript alone carries Milestone Versions and a Publication Version; a Production Document carries versions and Delivery Records ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)).
_Avoid_: Edited manuscript when referring to the whole deliverable family, Generated output, a Delivery Package

**Editorial Deliverable Revision**:
An immutable exact content version of one Editorial Deliverable with stable identity, provenance, and revision lineage. Manuscript Revision is the authoritative manuscript realization of this term; Promotion Article, News Report, and Review Article revisions use the same exact-version boundary without becoming Manuscript Revisions. Milestone Versions, Publication Versions and Maintenance Cases bind Manuscript Revisions only; a Production Document's exact version is handed over through a Delivery Record ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)).
_中文_: 编辑交付成果修订版
_Avoid_: Editorial Deliverable identity, latest working state, Source Version, Delivery Package

**Manuscript**:
The sole primary long-form editable text of its Book, preserved through Manuscript Revisions and distinct from its supporting sources and related publication texts.
_中文_: 稿件
_Avoid_: second peer Manuscript in one Book, Source Version, every Editorial Deliverable

**Promotion Article**:
A Book-related Editorial Deliverable intended to introduce, position, or promote a Book to an identified audience or channel.
_中文_: 宣传文章
_Avoid_: Public Release Permission, generic production copy

**News Report**:
A Book-related factual Editorial Deliverable reporting an event, development, person, or publication context under explicit source, quotation, chronology, and correction requirements.
_中文_: 新闻报道
_Avoid_: Unverified publicity copy, press-release authority

**Review Article**:
An Editorial Deliverable discussing a work for readers or publication under explicit evidence, quotation, disclosure, and signoff requirements.
_中文_: 评论文章
_Avoid_: Editorial Review, Review Decision

**Deliverable Workflow**:
The durable, revision-addressed editorial process governing one Editorial Deliverable independently of the current phase of other deliverables in the same Book.
_中文_: 交付成果工作流程
_Avoid_: Book-wide scalar stage, Harness Workflow

**Workflow Profile**:
An AI7-facing versioned projection or selector over one exact DSH-native Workflow definition and its technical logic, exposing the applicable Workflow Phases, Workflow Gates, required Editorial Artifact types, and default responsibilities for one deliverable family. The native artifact owns the definition; AI7 owns every durable Workflow Instance, phase/gate state, signoff, scheduling decision, and deterministic business transition. The projection is not a parallel executable package, and the exact carrier-field mapping remains an implementation decision.
_中文_: 工作流程方案
_Avoid_: Editorial Profile, DSH Profile, native DSH workflow state

**Workflow Instance**:
One Editorial Deliverable's durable AI7-owned application of an exact Workflow Profile projection and pinned native definition, including phase history, evidence, gates, and signoff.
_中文_: 工作流程实例
_Avoid_: Harness Session, DSH workflow, Book lifecycle

**Workflow Phase**:
A named area of editorial work whose status, evidence, responsible actor, and next action are recorded without imposing one universal linear transition sequence.
_中文_: 工作阶段
_Avoid_: Progress percentage, universal publication stage

**Workflow Gate**:
A profile-defined point requiring identified evidence and a named Review Decision or Signoff Record before a specified transition or delivery.
_中文_: 工作关口
_Avoid_: Effect Approval, generic approval

**Editorial Artifact**:
A versioned, typed, provenance-bearing supporting record around an Editorial Deliverable, distinct from source/manuscript text and from a public-facing deliverable.
_中文_: 编辑工作资料
_Avoid_: Editorial Deliverable, arbitrary Run output

**Signoff Record**:
The exact human decision that identified workflow evidence and one exact Editorial Deliverable Revision are ready for a stated next use.
_中文_: 签发记录
_Avoid_: Public Release Permission, factual proof, generic approval

<a id="milestone-version"></a>

**Milestone Version**:
An immutable user-designated exact Manuscript Revision carrying a label, stated next-use purpose, actor and time, and optional note. It may be created alongside a separate Signoff Record but grants no workflow, export, delivery, factual, learning, or public-release authority. Under [ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md) only the primary Manuscript has Milestone Versions (V2-UX-MILE-014); a Production Document has versions and Delivery Records.
_中文_: 里程碑版本
_Avoid_: Manuscript Checkpoint, latest draft, Signoff Record, Delivery Package, Publication Version, a Production Document version

<a id="delivery-package"></a>

**Delivery Package**:
Superseded as a per-deliverable object by [ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md): a Production Document is handed over through a Delivery Record, and the one package is the Book Delivery Package. The term survives for the manifest rules the Book Delivery Package inherits (V2-UX-DPKG-001 to 015): a versioned destination- and format-independent prepared content manifest binding exact included Editorial Artifacts, applicable Workflow Gate and Signoff references, exclusions, and limitations, whose formats, filenames, paths, fidelity dispositions, Local Export Preparations, Effect Approvals, and Effect Receipts belong to separate local exports; the package copies no authority and proves no export, delivery, or publication.
_中文_: 交付包
_Avoid_: Exported file, Local Export Preparation, destination-bound archive, Effect Approval, Effect Receipt, proof of delivery or public release, a per-deliverable package, a Delivery Record

<a id="publication-version"></a>

**Publication Version**:
An append-only exact designation over one Milestone Version of the primary Manuscript (发稿) for a stated publication scope, linked to but distinct from a separate Public Release Permission ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)). It performs no export, sending, delivery, or publication, and later edits or designations never retarget its exact content.
_中文_: 发稿版本
_Avoid_: Latest draft, published artifact, local export, Public Release Permission, delivery proof

<a id="maintenance-case"></a>

**Maintenance Case**:
A stable Book-owned identity for one post-designation editorial maintenance matter bound permanently to one exact Publication Version and its exact Manuscript Revision, with one stable Maintenance Classification ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)). Its target and classification never move to a later revision; related work is linked through immutable Maintenance Case Revisions.
_中文_: 维护事项
_Avoid_: Workflow Phase, free-form note, mutable Publication Version, external recall request, moving target

**Maintenance Classification**:
The stable value identifying what one Maintenance Case is intended to accomplish. The values are not interchangeable status labels.
_中文_: 维护分类
_Avoid_: Workflow Phase, case status, free-form tag

| Stable value | Preferred Simplified Chinese | Exact meaning |
| --- | --- | --- |
| `correction` | 更正 | Propose a content change against the exact target; applying it creates a new Editorial Deliverable Revision and never changes or redesignates the prior version. |
| `errata` | 勘误 | Record a versioned Editorial Artifact that discloses identified errors and their stated corrections without mutating the target; it may link to a separate correction case. |
| `supersession` | 替代 | Record that a separately and manually designated newer Publication Version replaces the target for future AI7 use; no external copy is recalled. |
| `withdrawal` | 撤回 | Make the target ineligible for future AI7 publication use while retaining readable access and exact history. It does not block archival or a separately governed local recovery export and makes no external withdrawal, takedown, recall, or notice claim. |
| `reissue` | 再版 | Create a distinct manually designated Publication Version for a new issue or edition scope. It may designate the same exact Editorial Deliverable Revision or a separately created newer one; only a content-changing reissue uses the applicable proposal and mutation workflow to create that newer revision. |
| `archive` | 归档 | Close the target from ordinary active-maintenance visibility and queues while preserving its existing publication-use eligibility, authority state, readable history, and exact records. It is neither deletion nor proof of external archival. |

<a id="maintenance-case-revision"></a>

**Maintenance Case Revision**:
An immutable revision of one Maintenance Case recording its reason and evidence, linked Correction Proposals or Editorial Artifacts, exact resulting Editorial Deliverable Revisions or Publication Version designations, internal status, and unresolved or completed outcome. It cannot change the case target or Maintenance Classification, mutates no prior revision or Publication Version, creates no local export, and never claims external recall, takedown, delivery, or publication.
_中文_: 维护事项修订版
_Avoid_: Correction Proposal, Errata artifact, Publication Version, in-place maintenance note, reclassification, external outcome proof

**Editorial Review**:
Professional assessment of an Editorial Deliverable or Manuscript, producing findings and Review Decisions rather than a publishable article.
_中文_: 编辑审读
_Avoid_: Review Article, Factual Verification alone

**Review Report**:
A derived, versioned view of one review run's findings — overview, 必须处理, chapter-by-category statistics, duplicates merged, each finding with its quote, suggested text, reason and sources — exported in the manuscript's formats with every factual finding's evidence attached. The cards on the manuscript are the primary deliverable; the report never is ([ADR 0095 §5](../../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#5-review-contract-v2-evidence-on-the-card-and-the-derived-report)).
_中文_: 审阅报告
_Avoid_: 审稿意见, Editorial Deliverable, the primary output of a review

**Multi-aspect Editorial Task**:
An editorial task that judges or produces an Editorial Deliverable across the relevant literary and publication considerations rather than optimizing one isolated text property.
_Avoid_: Generic content task, single-pass text generation

**Editorial Dimension**:
A named consideration that a Multi-aspect Editorial Task can select, prioritize, and make visible in its evidence or result.
_Avoid_: Prompt fragment, mandatory score

**Baseline Editorial Dimension Set**:
The eight built-in Editorial Dimensions available as a starting catalog for professional work; production users may extend the catalog, and tasks need not apply every dimension equally.
_Avoid_: Fixed taxonomy, exhaustive rubric

**User-defined Editorial Dimension**:
An Editorial Dimension introduced by a production user to represent a house-, Book-, or task-relevant concern not adequately covered by the baseline.
_Avoid_: Ad hoc prompt instruction, hidden criterion

**Editorial Profile**:
A reusable, user-owned set of Editorial Dimension defaults and User-defined Editorial Dimensions that can seed a Book without silently controlling it forever.
_Avoid_: Global prompt, mandatory house policy

**Book Editorial Dimension Set**:
The Book-owned selection, display wording, and weighting of Editorial Dimensions used as defaults for its subsequent tasks.
_中文_: 图书编辑维度集
_Avoid_: Live profile view, global dimension catalog

**Task Editorial Dimension Snapshot**:
The immutable Editorial Dimension identities, wording, selection, and weights governing a task when it begins.
_Avoid_: Current Book settings, mutable rubric

**Archived Editorial Dimension**:
A dimension no longer offered for new selection but retained under its stable identity because historical Books or tasks reference it.
_Avoid_: Deleted dimension, active default

**Working Corpus**:
The collection of Books and related editorial work eligible to contribute patterns and feedback to cross-Book learning. Eligibility for learning does not grant a task direct source access to every member.
_Avoid_: Current Book, unrestricted source scope

**House Editorial Memory**:
The user-owned body of reusable editorial patterns, preferences, and feedback derived across the Working Corpus to improve future delivery quality.
_Avoid_: Raw corpus mirror, Harness memory, model weights

**Editorial Learning Signal**:
Recorded evidence that indicates a user's delivery-quality preference, such as explicit guidance, review feedback, or a meaningful edit to an AI7 result.
_Avoid_: Untracked inference, raw manuscript content

**Editorial Learning**:
The governed process that turns eligible Editorial Learning Signals into inspectable derived editorial memory and exemplars, with supported-pattern automatic activation inside ADR 0094's disclosed opt-out local envelope or explicit activation elsewhere. It changes no Foundation Model weights and does not replace explicit Series Knowledge promotion.
_Avoid_: Model Training, Agent Behavior Improvement

**Series**:
An explicitly related group of Books intended to share continuity, canon, publication identity, or other durable editorial knowledge.
_Avoid_: Cross-project Workspace, folder, inferred collection

**Series Knowledge**:
The versioned body of information intentionally promoted for shared use by one Series, such as canon, characters, places, chronology, terminology, continuity rules, shared style, or positioning. Neither membership nor another editorial or learning decision creates or activates it automatically.
_Avoid_: Series Knowledge Candidate, House Editorial Memory, unrestricted corpus access, automatic promotion

**Series Knowledge Candidate**:
A non-authoritative editor-authored draft or provenance-bound proposal derived from an exact member-Book Manuscript Revision, Source Version, or reviewed evidence for possible Series-wide use, targeting a proposed new or exact existing Series Knowledge Item identity.
_中文_: 书系知识候选项
_Avoid_: active Series Knowledge, Series Knowledge Item, Series Knowledge Revision, Memory Candidate, model answer, membership consequence

**Series Knowledge Item**:
A stable Series-owned identity for one coherent knowledge subject across its immutable Series Knowledge Revisions. A promotion either creates a new item with its first revision or appends a revision to one exact existing item; an exclusion against the item covers its current and future revisions without becoming a stable knowledge-class exclusion or a restriction on the whole Series Knowledge body.
_中文_: 书系知识项
_Avoid_: Series Knowledge Revision, Series Knowledge Candidate, stable knowledge class, whole Series Knowledge body

**Series Knowledge Revision**:
An immutable Series-owned snapshot of one exact Series Knowledge Item created by one Series Knowledge Promotion Decision, retaining exact content, authorship or source provenance, recorded conflicts, and intended reuse scope for later exact task pinning.
_中文_: 书系知识修订版
_Avoid_: Series Knowledge Item, Series Knowledge Candidate, current editable draft, member-Book source revision

**Series Knowledge Promotion Decision**:
The editor's explicit decision to create a new Series Knowledge Item with its first immutable revision or append one immutable revision to an exact existing item after reviewing the exact Series, item identity, content, authorship or source provenance, conflicts, and intended reuse scope. A disclosed unresolved conflict may be preserved only through an explicit conflict disposition and remains recorded rather than becoming factual resolution. Promotion makes the revision eligible for later exact Series-scoped selection but creates no Run Source Scope, retrieval authorization, performed retrieval, or provider-transmission authority.
_中文_: 书系知识纳入决定
_Avoid_: Review Decision, Learning Eligibility Decision, Proposal Decision, Series membership, automatic activation, factual proof, Run Source Scope, retrieval authorization, provider-transmission authority

**Series Corpus**:
The member Books and exact source revisions eligible for governed Series-scoped retrieval.
_Avoid_: Working Corpus, whole library

**Series-scoped Task**:
An editorial task whose declared authority includes one Series and may retrieve exact, provenance-bearing text across its Series Corpus while keeping every mutation targeted to an identified member Book.
_Avoid_: Cross-project task, ambient library task

**Series Retrieval Exclusion**:
A versioned append-only restriction with an exact member Book, Source Version, Series Knowledge Item or stable knowledge class, scope, effective time, and optional reason that prevents every later Series-scoped read after it takes effect. It leaves membership, already fetched evidence, frozen authorization records, and completed history immutable, but an affected queued or active Run must stop before further use and obtain a Plan Revision plus renewed Run Authorization or cancel; superseding or ending the exclusion never auto-resumes that Run.
_Avoid_: Series removal, hidden filter, history deletion, in-place Run Source Scope rewrite, automatic Resume

**Learning Material**:
An identifiable piece of editorial work or evidence considered for learning, such as guidance, feedback, an edit difference, a reviewed result, or a source passage.
_Avoid_: Whole Working Corpus, untracked content

**Learning Eligibility Decision**:
An attributable include or exclude judgment about whether identified Learning Material may contribute Editorial Learning Signals within a stated scope, made explicitly or under ADR 0094's disclosed automatic local basis. An explicit exclusion or narrower scope overrides that automatic basis.
_Avoid_: Memory approval, source-access permission

**Learning Eligibility Policy**:
A user-governed Policy Document determining Learning Material eligibility within disclosed material-type and scope boundaries, including ADR 0094's opt-out local admission and explicit overrides.
_Avoid_: Editorial preference, hidden classifier

**Learning Lineage**:
The traceable relationship from Learning Material and its explicit or automatic eligibility through signals, curation, candidates, activated memory, supervision/remediation and later tasks that used it.
_Avoid_: Generic activity log, model transcript

**Rework Event**:
The one learning event of a review finding the editor corrected: the suggestion as first given, the editor's own words or hand edit, and the version actually adopted, with the place and range. However many turns, versions or repeated clicks it has, it counts once; versions not adopted are history ([ADR 0115 §5](../../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md#5-learning-from-rework)).
_中文_: 返工事件
_Avoid_: a rejection without a correction, ordinary chat, an author's reply, 收起同因, a model comparison

**Rule Arbitration**:
The program's fixed decision about which of several conflicting rules governs one place, by six layers of authority and then by the narrower scope. It names the governing rule, the excluded and overridden ones and the reasons; a conflict it cannot settle stays open for the editor ([ADR 0115](../../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md)).
_中文_: 规则仲裁
_Avoid_: a model's judgement, retrieval ranking, confidence, the newest rule wins

**Global Editorial Memory Item**:
An inspectable, versioned editorial preference derived from eligible local decisions across the Working Corpus, with applicability, examples, confidence, source lineage and activation state. Global influence grants no whole-library manuscript access or factual authority.
_中文_: 全域审美记忆条目
_Avoid_: Raw decision copy, model weights, factual evidence

**Memory Provenance**:
What one exact version of a learned memory rests on as it stands today, told in facts beside the version and never stored in it: each recorded source's origin, time, visible Book, support or opposition and whether it still counts. Observations that share one editor decision count as one independent piece of evidence. A source that was excluded, withdrawn or replaced is named only as unavailable, with the reason; no manuscript text, dialogue, decision reason or digest is part of it.
_中文_: 记忆依据
_Avoid_: Source excerpt, activation vote count, stored evidence copy

**Editorial Exemplar**:
A governed before/after editorial example linked to eligible decisions or imported revisions and retained to guide later review or polish. It remains distinct from a whole-document Exemplar and carries its own scope and lineage.
_中文_: 精修范例
_Avoid_: Training dataset, automatic manuscript replacement

**Word Tracked Edit Sample**:
An exact source-attributed before/after editorial pair extracted from a preserved DOCX revision, independent of whether import chose the final baseline or suggestion marks.
_中文_: Word 修订对照样本
_Avoid_: Applied AI7 proposal, factual verification, loss of original Source Version

**Learning Supervision Directive**:
A versioned user instruction governing what local learning should generalize, constrain or stop, attributable to its originating decision. It governs subsequent curation and use without rewriting completed history.
_中文_: 学习监督指令
_Avoid_: Hidden prompt, manuscript mutation authority

**Learning Audit Log**:
The user-readable history and current projection of Learning Lineage, eligibility decisions, memory lifecycle changes, and downstream use.
_Avoid_: Operations log, raw prompt log

**Professional Editorial Knowledge**:
Knowledge or material supervised, produced, approved, or meaningfully modified by professional editors and governed for reuse in future editorial work.
_Avoid_: Raw training data, unreviewed model output

**Editor-comparable Delivery Quality**:
Delivery quality close enough to the user's professional standard to materially reduce subsequent editorial correction while preserving human judgment and approval.
_Avoid_: Editor replacement, unreviewed model quality

**Textual Source of Record**:
An identified source revision authoritative for the exact wording, ordering, and location of a text; it establishes what the document says, not whether its assertions are true.
_Avoid_: Truth oracle, verified fact, model reconstruction

**Manuscript Assertion**:
A factual, logical, referential, or semantic claim expressed or implied by manuscript text and therefore subject to editorial verification rather than presumed true.
_Avoid_: Source truth, verified claim

**Factual Verification**:
The evidence-based assessment of a Manuscript Assertion as supported, contradicted, or unresolved against appropriate factual authority.
_Avoid_: Textual matching, Foundation Model belief

**Factual Verification Policy Document**:
A versioned Policy Document defining admissible factual evidence, domain-specific authority and precedence, corroboration and freshness requirements, and conflict outcomes for Manuscript Assertions.
_Avoid_: Truth oracle, source-ranking prompt

**Semantic Review**:
Editorial assessment of meaning for incoherence, ambiguity, contradiction, referential failure, concept misuse, or unintended inconsistency within its relevant context.
_Avoid_: Grammar check, exact quotation verification

**Editorial Error Finding**:
A revision-bound, evidence-linked record of a suspected factual or semantic defect, including its rationale, confidence, and review status.
_Avoid_: Model verdict, applied correction

**Correction Proposal**:
A suggested change bound to one exact Editorial Deliverable Revision that addresses an Editorial Error Finding without altering active deliverable content until accepted through its applicable mutation workflow. For a Manuscript, it remains exact-Manuscript-Revision-bound and model-generated changes still begin on a Proposal Branch; the editor sees it as a 修改建议 mark and accepts it through one-click 接受并应用 ([ADR 0076](../../adr/0076-align-editor-facing-surfaces-to-the-owner-s-september-decisions.md)). For a factual finding, its card carries the source link, verbatim snippet, 来源译文 and note also archived in 来源与证据 and attached per finding on report export ([ADR 0095 §5](../../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#5-review-contract-v2-evidence-on-the-card-and-the-derived-report)).
_Avoid_: Silent rewrite, completed fix

**Source Version**:
An immutable identified Book-owned revision of explicitly retained source material that may seed or support editable manuscript work while remaining evidence rather than editable history. Eligible origins include a supported local file, exact editor-pasted or entered material, and a retention-permitted fully retrieved external research snapshot; selection, a snippet, a failed retrieval, a model answer, attachment, or Task use alone never creates it, although their separately governed Task or evidence records may persist.
_Avoid_: Manuscript Revision, current draft, transient search result, model response, Task attachment

**Source Acquisition Record**:
The durable Book-owned completion record for creating a Source Version—or explicitly selecting an exact existing version already owned by the same target Book—linking the acquisition path, exact origin and provenance, retained-content identity, target Book, resulting version, and named non-effects. It grants no Run Source Scope, factual status, Learning Eligibility, Workflow Instance, or publication authority; a Source Import Record is its local-file source-only specialization rather than a second record for the same acquisition.
_中文_: 来源获取记录
_Avoid_: Source Version, cross-Book Source Version reuse, Source Import Record duplicate, Task evidence snapshot, Evidence Link, Run Source Scope grant

**Existing-Book Import Relationship**:
The editor-selected role of one staged file for an exact existing Book: first Manuscript when none exists, reimport of its sole primary Manuscript, or source-only material. A distinct intended work requires another Book rather than a second peer Manuscript.
_中文_: 既有图书导入关系
_Avoid_: Target Book, inferred intent, second primary Manuscript, file-location choice

**Staged Import Snapshot**:
The complete exact local content and verified parse/preflight state retained for one non-authoritative import draft so it can survive restart without depending on later access to the originally selected file. It is import-draft continuity state under the Agent Data Root, not Book authority, manuscript recovery, or Run continuation state.
_中文_: 导入暂存快照
_Avoid_: Source Version, Manuscript Revision, Recovery Snapshot, Run Continuation Checkpoint, partial parse, committed import

**Source Relationship Unconfirmed**:
The explicit provenance state in which AI7 cannot verify that a staged external document descends from a prior Book-owned Source Version, so comparison remains conservative and makes no common-base or structural-continuity claim beyond exact unambiguous mappings.
_中文_: 来源关系未确认
_Avoid_: Proof that files are unrelated, parse failure, filename mismatch, verified lineage

**Import Commit Outcome Uncertain**:
The durable fail-closed reconciliation state in which AI7 cannot prove whether one atomic import transaction committed; it preserves the relevant staged evidence and blocks retry, cancellation cleanup, and duplicate dispatch until local reconciliation resolves the outcome.
_中文_: 导入提交结果待确认
_Avoid_: Proven import failure, proven import success, automatic retry, ambiguous external Effect

**Manuscript Import Record**:
The durable Book-owned completion record for one initial editable Manuscript import, linking the exact original Source Version, fidelity/degradation decisions, provenance, and resulting Manuscript Revision.
_中文_: 稿件导入记录
_Avoid_: Manuscript Checkpoint, Source Import Record, export receipt, success toast

**Manuscript Reimport Record**:
The durable Book-owned completion record for one reimport comparison, linking lineage status, exact prior/current states, the durable resulting Source Version, mapping resolutions, provenance, and either the descendant Manuscript Revision or an explicit no-change outcome.
_中文_: 稿件重新导入记录
_Avoid_: Manuscript Import Record, live synchronization, overwrite log, empty revision

**Source Import Record**:
The local-file source-only specialization of Source Acquisition Record, linking exact original identity, provenance, resulting Source Version, and the explicit absence of Manuscript or Workflow mutation.
_中文_: 来源导入记录
_Avoid_: Manuscript Import Record, non-file Source Acquisition Record, factual-verification result, Run Source Scope grant, manuscript creation

**Manuscript Block**:
A stable structural text identity, such as a title, heading, paragraph, quotation, list item, note or read-only table, whose lineage continues across edits and moves and is explicit across splits or merges; splitting, merging, inserting or deleting a block and changing one heading's level are ordinary structural edits recorded with that lineage ([ADR 0096 §1](../../adr/0096-edit-manuscript-structure-recognize-structure-and-remove-editor-facing-ceremony.md#1-structural-edits-are-ordinary-edits)).
_Avoid_: Source Index Chunk, line number, text hash

**Manuscript Revision**:
An immutable, reconstructable checkpoint of one complete ordered editable manuscript state with its origin and parent revision or revisions.
_Avoid_: Source Version, autosave, Run Continuation Checkpoint

**Manuscript Branch**:
A named line of editable Manuscript Revisions and working state for one complete manuscript; it does not duplicate or branch Book lifecycle authority.
_Avoid_: Harness Session, project copy

**Edit Journal**:
The durable ordered record of continuous changes to one Manuscript Branch since its base revision, used to reconstruct working state without making every saved edit a Manuscript Revision.
_Avoid_: Manuscript history, Operation journal

**Editor Step**:
One editor action — typing, a structural edit, a replacement, an accepted suggestion or batch, a replace-all, an AI edit, a card's 撤销本次修改, an in-place revision decision or a version restore — recorded as the unit Ctrl+Z takes back and redo replays, owning the command groups and Apply Effects it wrote; a step that can no longer be undone is set aside and the next Ctrl+Z moves on ([ADR 0105 §1](../../adr/0105-fold-the-storage-baseline-undo-by-editor-step-and-upgrade-in-app.md#1--undo-is-an-editor-step)).
_中文_: 编辑步骤
_Avoid_: Edit Journal entry, command group, Apply Effect

**Editor Revision**:
An editor's own change to manuscript text recorded as a Proposal Change Item and applied in the same action, so it keeps an Apply Effect, a card and its own reversal; it is how changes are made in Reading and Revision Mode and how each occurrence of a replacement is written. Typing under free direct editing stays an ordinary Edit Journal edit ([ADR 0096 §4.3–4.4](../../adr/0096-edit-manuscript-structure-recognize-structure-and-remove-editor-facing-ceremony.md#43-reading-and-revision-mode-by-default)).
_Avoid_: AI suggestion, Word tracked change, direct edit, Manuscript Checkpoint

**AI Edit Lock**:
A branch-scoped, append-only restriction naming one Manuscript Block, or a whole section from a heading to the next heading of its level or above, that no AI7 change may modify; the editor's own edits are not restricted, and an evaluation version may likewise lock individual items and parts against regeneration ([ADR 0096 §4.5](../../adr/0096-edit-manuscript-structure-recognize-structure-and-remove-editor-facing-ceremony.md#45-scoped-ai-edits-and-locks)).
_Avoid_: Protective Read-only State, permission, Series Retrieval Exclusion, finalized text

**Scoped AI Edit**:
An AI7 edit whose targets are frozen exact ranges — the selected words, or the unlocked blocks of a document or section — against an exact base and AI Edit Lock set, so that only those targets can change, each as its own applied Change Suggestion, and any drift applies nothing ([ADR 0096 §4.5](../../adr/0096-edit-manuscript-structure-recognize-structure-and-remove-editor-facing-ceremony.md#45-scoped-ai-edits-and-locks)).
_Avoid_: whole-document rewrite, writing task, free generation, polish of the window

**Manuscript Checkpoint**:
The validated transition that commits complete journal-reconstructed working state as a new Manuscript Revision. It may deterministically mark dependent analysis units and reducers stale or invalidated, but it dispatches no model work by itself. A checkpoint used to materialize journal-newer task input carries the exact purpose value `Task Input / 任务输入`; the purpose does not create another checkpoint type, Milestone Version, or Signoff.
_Avoid_: Edit Journal entry, Run Continuation Checkpoint, Recovery Snapshot

**Task Input (Manuscript Checkpoint purpose)**:
The exact Manuscript Checkpoint purpose value used whenever a Task would use journal-newer acknowledged manuscript state as target, range, source, or evidence and that state must become one immutable reconstructable revision before Plan Preview or Run Authorization. All attached manuscript target, range, source, and evidence references exact-resolve on that revision and create new task-bound pins while their original pins and provenance remain immutable; an unresolved changed or ambiguous reference blocks planning and authorization rather than being silently rebound.
_中文_: 任务输入
_Avoid_: Task Input Revision Preparation, Context-bound Task Composer, Task Intent, Task Input Checkpoint type, Milestone Version

**Proposal Branch**:
An isolated Manuscript Branch beginning at an exact base revision and containing one lineage of proposed generated text changes until an editor rejects, revises, promotes, or integrates it.
_Avoid_: Correction Proposal, active manuscript overwrite

**Manuscript Conflict**:
An explicit competing textual or structural choice that cannot be resolved automatically without risking editorial intent or provenance.
_Avoid_: Last-write-wins difference, model-selected wording

**Recovery Snapshot**:
Independently stored, verified pre-operation manuscript state sufficient to reconstruct the protected graph state if a high-risk operation or live store fails.
_Avoid_: Manuscript Checkpoint, backup claim without reconstruction proof

**Manuscript Pin**:
The exact Book, Manuscript Branch, Manuscript Revision, and digest identity to which a dependent finding, Run, approval, proposal, merge, or lifecycle record is bound.
_Avoid_: Current manuscript, latest revision

**Proposal Decision**:
The editor's exact content decision to accept, modify, selectively use, retain as an alternative, redo, or reject one generated proposal without implying that integration completed.
_中文_: 提案处理决定
_Avoid_: Approval, Effect Approval, publication receipt

A Proposal Decision never commits a formal agent-originated Manuscript diff. That mutation must cross one separately and explicitly confirmed single-use AI7 Apply bound to the exact Book, base Manuscript Pin, diff, and targets after drift revalidation. Direct human typing remains a separate human edit action.

**Review Decision**:
A professional editorial judgment at a review gate, such as accept, accept with conditions, revise, defer, or reject.
_中文_: 编辑评审决定
_Avoid_: Effect Approval, factual proof

**Quality Signal**:
A captured, attributable feedback event from explicit editor feedback, editor-authored content, or a proposal decision/version difference. When it concerns persisted manuscript analysis, it binds the exact Book, Manuscript Pin, Result Set Revision, analysis kind/dimension, native DSH artifact and effective execution/model provenance, and may target the whole set, a synthesis node, item, or omitted range. It is captured globally on the local instance by default and attributed for permitted per-Book, per-editor, or per-house aggregation.
_中文_: 质量信号
_Avoid_: Learning Material, Memory Candidate, a rating alone, factual proof, task authority

**Delivery Quality Metric**:
A versioned measure derived from Quality Signals over a defined window and scope, covering verbatim acceptance, revision distance, survival to delivery, dissatisfaction by Editorial Dimension, and phase-weighted workload displacement. Aggregating it globally never grants global retrieval access.
_中文_: 交付质量度量
_Avoid_: Editor-comparable Delivery Quality as a goal statement, factual correctness, acceptance rate alone

**Coverage Manifest**:
A deterministic, versioned plan enumerating the complete declared analysis coverage for one exact Manuscript Pin. It records the structure-aware ordered Analysis Units, exact ranges and digests, bounded overlaps, and coverage dependencies. Processing outcomes—including failed, skipped, cancelled, invalid, or uncovered units and the resulting gaps—belong to the immutable Manuscript Analysis Result Set Revision, not the Manifest. A native DSH analysis contract may set budgets and schema needs but cannot omit revision ranges from a whole-manuscript claim.
_中文_: 覆盖清单
_Avoid_: retrieval ranking, table of contents, semantic-completeness proof

**Analysis Unit**:
One completely enumerated bounded input unit in a Coverage Manifest. It prefers structural boundaries such as chapters, scenes, headings, and Manuscript Blocks, splits structures that exceed the attention budget, and may carry bounded overlap. Its size is an execution budget, not the editor-window limit, Retrieval Chunk size, or Exact Fetch range.
_中文_: 分析单元
_Avoid_: Manuscript Block, Manuscript Retrieval Chunk, editor window, fixed 32-block page

**Baseline Manuscript Analysis Contract**:
The product-built exact-versioned DSH Analysis Contract for manuscript-internal structure and coverage, structural-unit synopsis, entities/aliases/terms, events and chronology, relationships, internal-setting claims, exact ranges, confidence, conflicts, and unresolved items. It performs no external truth adjudication, interpretive Editorial Review, correction, Manuscript mutation, Series Knowledge promotion, or learning. It is the default selected analysis kind inside an already active matching Background Analysis Enrollment; the contract, Provider setup, and successful import never create Enrollment or dispatch authority.
_中文_: 基线稿件分析契约
_Avoid_: Factual Verification, mandatory eight-dimension review, import authority

The eight built-in Editorial Dimensions remain independently selectable optional background-analysis kinds, with a one-action all-eight selection. They are not forced into the Baseline Manuscript Analysis Contract. Plugin-provided and user-defined kinds likewise require explicit selection in a matching active Background Analysis Enrollment; artifact installation or enablement selects none.

**Manuscript Analysis Result Set**:
A stable Book-bound identity for one reusable manuscript-analysis kind across its immutable Result Set Revisions. It is neither a Task Outcome, Editorial Artifact, retrieval cache, Workflow Instance, nor authority source.
_中文_: 稿件分析结果集
_Avoid_: Task Outcome, Editorial Artifact, retrieval index, current manuscript truth

**Manuscript Analysis Result Set Revision**:
An immutable write-on-update revision binding an exact Manuscript Pin, Coverage Manifest, exact native DSH artifact and DSH Analysis Contract revisions, schema/reducer digests, unit results, synthesis/conflict/gap state, producing execution provenance, reuse-or-bypass lineage, and cost. A producing Task Outcome links it; only a separate explicit promotion may create an Editorial Artifact. Historical revisions are never rewritten or presented as current after manuscript drift.
_中文_: 稿件分析结果集修订版
_Avoid_: mutable cache entry, model transcript, automatic Editorial Artifact

Analysis updates have three distinct meanings and always append a Result Set Revision:

| User action | Exact update meaning |
| --- | --- |
| `同步到当前稿件` | Reuse dependency-compatible unchanged units and recompute the deterministic invalidation/dependency closure against the current Manuscript Pin. |
| `重新分析所选范围` | Bypass cached model results for the selected range and its local dependency closure while retaining explicit reuse lineage elsewhere. |
| `重新分析全书` | Bypass all prior model results and cover the complete current Coverage Manifest. |

A user-started Task may include synchronization in its exact authorized Run. Post-checkpoint, idle, scheduled, import-triggered, or cross-Run synchronization requires a matching active Background Analysis Enrollment. Successful import remains committed and visible with analysis pending when no Enrollment exists or when later analysis is offline, blocked, cancelled, or failed.

No generic `complete` flag is sufficient. Each Result Set Revision exposes four independent states:

| State axis | Meaning |
| --- | --- |
| Coverage | Whether every declared Coverage Manifest unit has an exact closed result or recorded gap. |
| Reducer/synthesis closure | Whether every required reducer, reconciliation, contradiction, and continuity node has closed. |
| Exact-revision freshness | Whether the completed analysis binds the current Manuscript Pin and dependency closure. |
| Semantic/evidence assurance | The qualified confidence and grounding claim supported by the analysis; never a guarantee of model attention, semantic correctness, or factual truth. |

Failures, skips, cancellation, invalid outputs, conflicts, and gaps persist exactly and support missing-only continuation without repeating successful work. A whole-revision coverage claim requires closed manifest coverage and required reducers; a current whole-Book claim additionally requires exact-revision freshness.

An exact analysis-bound Quality Signal may record a typed disposition or free text, but silence is never approval and feedback never overwrites historical model output, establishes factual truth or changes a native DSH artifact. Eligible decision signals may enter ADR 0094's automatic local learning pipeline under its governing basis and exclusions; the signal alone grants no source or egress authority. An explicit structured correction creates a provenance-marked successor Result Set Revision and recomputes affected synthesis; requested local or full reanalysis requires a new authorized Run.

**Analysis Quality Metric**:
A versioned measure family for persisted analysis, distinct from proposal-centric Delivery Quality Metrics. It may aggregate reviewed usefulness/correction/rejection, discovered omissions, entity merge/split, relationship/chronology and range/evidence corrections, schema/coverage/reducer/freshness closure, conflict/gap preservation, repair after rerun, reuse, cost, and latency by exact analysis contract, native artifact, model/provider, and permitted Book/editor/house scope. Its final snapshot record name and schema remain deferred; aggregation grants no cross-Book retrieval, learning, policy activation, behavior mutation, or factual authority.
_中文_: 分析质量度量
_Avoid_: Delivery Quality Metric, factual-verification disposition, automatic learning, cross-Book authority

**Manuscript Retrieval Chunk**:
A ranked, approximate retrieval unit over manuscript text used to assemble model context beyond the editing window. It may span or subdivide Manuscript Blocks, returns candidates rather than authoritative text, and is stamped with the Manuscript Revision it was built from so a stale hit is detectable. Authoritative text comes only from Exact Fetch against the current pin.
_中文_: 稿件检索片段
_Avoid_: Manuscript Block, Source Index Chunk, a quotation source, a truth path

**Exact Fetch**:
The deterministic resolution of an already-authorized stable reference against one exact pinned Manuscript Revision or Source Version, returning authoritative text for that record plus exact identity, range or offsets when applicable, and digest. It is never the name for initial external-research retrieval and grants no factual truth, Run Source Scope, provider transmission, mutation, learning, or publication authority.
_中文_: 精确获取
_Avoid_: source search, initial web/research retrieval, fuzzy match, factual verification, retrieval or egress permission


**Annotation**:
An exportable comment bound to an exact Manuscript Revision range, authored by an editor, by AI7 from a named Task, review category or analysis, or carried in from an imported file with its original author. It may be converted to a Proposal Change Item by an editor and is exported unless the export excludes annotations ([ADR 0076](../../adr/0076-align-editor-facing-surfaces-to-the-owner-s-september-decisions.md)). For a factual finding, its card carries the source link, verbatim snippet, 来源译文 and note also archived in 来源与证据 and attached per finding on report export ([ADR 0095 §5](../../adr/0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#5-review-contract-v2-evidence-on-the-card-and-the-derived-report)).
_中文_: 批注
_Avoid_: Editor Note, Proposal Change Item, Editorial Error Finding without a location, model context

**Editor Note**:
An editor-private note bound to an exact Manuscript Revision range that does not leave with an export by default and leaves only when the editor includes it in that export, is never transmitted to a Provider and is never part of a Run Source Scope; it may be converted to an Annotation explicitly (ADR 0076). Words an editor deliberately supplies in an independently admitted typed field, such as a question, a saved Editorial Task Instruction or a Proposal Decision's reason, are that field's content, not the Editor Note: they give AI7 no read of the note or its anchored manuscript, and [ADR 0099 §1](../../adr/0099-distinguish-public-release-from-scoped-global-agent-processing.md#1-proposed-decision-ordinary-production-original-field-processing) governs whether their original wording may keep names, house roles or private wording.
_中文_: 备注
_Avoid_: Annotation, exported comment, learning material by default

**Personal Highlight**:
An editor-applied highlight in one of three house-fixed personal colors carrying no product meaning, convertible to an Editor Note, Annotation or Proposal Change Item (ADR 0076).
_中文_: 自选高亮
_Avoid_: system mark color, review severity, finding

**Review Run**:
One Book-owned execution of Editorial Review over selected review categories and one scope against an exact Manuscript Revision, recording the Review Guideline Document and skill versions it used, its findings with severity and disposition, and its Report (ADR 0076).
_中文_: 审阅记录
_Avoid_: Baseline Manuscript Analysis, one Task alone, Review Decision, Report alone

**Review Guideline Document**:
A versioned, house- or authority-issued document with numbered clauses that review categories apply and findings cite, managed in the Knowledge Base and selected by Books; it is Professional Editorial Knowledge, not a Policy Document (ADR 0076).
_中文_: 审阅规范文件
_Avoid_: Policy Document, prompt fragment, Editorial Profile, style sheet artifact of one Book

**Standards Table**:
A versioned, house-wide table in the Knowledge Base class 字表与词表, of one kind — 规范字 or 字形对照 (a 字表), or 词形 or 常用词 (a 词表) — whose entries each carry a recommended form, discouraged forms (none for 规范字 and 常用词), a condition or note, a source and a strength (国家规范 / 辞书推荐 / 本社要求; the pre-installed GF 1001-2001, edited or not, reads 国家推荐规范); it is imported by the editor from any file, or pre-installed for the public national standards and the default 常用词表 《现代汉语常用词表（第2版）》, presented as one item together with its imported source, and deleted with it ([ADR 0106](../../adr/0106-keep-standards-tables-as-an-importable-library-and-check-standard-usage-against-it.md)).
_中文_: 字表 / 词表
_Avoid_: 本社词表 (the house literal risk list, rule H01), Review Guideline Document, a program constant

**Standard Usage Check**:
The deterministic part of the local text check that reads the enabled Standards Tables, pins each by table, version and digest, and presents every finding with its entry's strength and basis; it transmits nothing, and a place on which enabled tables disagree becomes an annotation listing them, never a suggestion; a 常用词 table only adds 「请核对」 annotations and never outranks a national standard ([ADR 0106](../../adr/0106-keep-standards-tables-as-an-importable-library-and-check-standard-usage-against-it.md)).
_中文_: 规范用语核查
_Avoid_: the model review category 错别字与规范用语, 本社词表 matching (H01), proof of standard compliance

**Finding Disposition**:
The editor's recorded handling of one Editorial Error Finding or Annotation — handled, reviewed, ignored with reason, or converted — shared by the manuscript mark, the Review Workspace and the Findings Center as one record (ADR 0076).
_中文_: 发现处置
_Avoid_: Proposal Decision, Review Decision, Effect Approval, dismissal of a projection

**Evaluation Record**:
A versioned Book-owned assessment of one Manuscript Revision: scored items with AI7 and editor scores and the editor's as record, risk items, readiness, conclusion, market section, labeled predictions, and its finalization actor and time; a later version compares item by item with the prior one (ADR 0076).
_中文_: 评估记录
_Avoid_: Delivery Quality Metric, Review Decision, factual truth, Editorial Review findings

**Evaluation Profile**:
The house-owned configuration of an Evaluation Record: scored items as a subset of Editorial Dimensions with their share of the 100-point total, band anchors, risk items, conclusion options; every Evaluation Record snapshots the version it used (ADR 0076, root ADR 0001).
_中文_: 评估方案
_Avoid_: Editorial Profile, universal rubric, exposed weights

**Reader's Report**:
The Editorial Artifact drafted from a finalized Evaluation Record by a fixed special task under one of two V1 templates — for the author, or for the editorial board — and then edited by the editor; it is the manuscript profile's revision letter or developmental review (ADR 0076).
_中文_: 审稿意见
_Avoid_: Review Article, Review Decision, Evaluation Record itself, marketing copy

**Report**:
The versioned, exportable document family shared by Review Runs (审阅报告), Evaluation Records and Reader's Reports, attachable to a Delivery Package and edited as an Editorial Artifact (ADR 0076).
_中文_: 报告
_Avoid_: Task Outcome, Effect Receipt, Delivery Package, transient notice

**Knowledge Base**:
The house-managed, centralized collection of professional material Books select from: Review Guideline Documents, Standards Tables (ADR 0106), Evaluation Profiles, expert skills, House Editorial Memory and Exemplars, each versioned and snapshotted by the work that uses it (ADR 0076).
_中文_: 知识库
_Avoid_: Working Corpus, Series Knowledge, Settings, a Book's own sources

**Exemplar**:
A past real document — a published Reader's Report, a news release, a writing sample — retained in the Knowledge Base under Learning Eligibility governance to seed Reader's Reports and writing tasks; it is never copied into a manuscript or deliverable (ADR 0076).
_中文_: 范例
_Avoid_: Source Version of a Book, template, training data

**Production Document**:
An Editorial Deliverable other than the primary Manuscript — a news release, promotion article, review article, launch materials, marketing points, or another house-configured type — with its own identity, editable title, versions, Workflow Instance, gates and Delivery Records; a Book may hold multiple documents of the same type (Owner #1378), and each is independently edited, delivered and exported; it never carries Milestone Version, Signoff or Publication Version language ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)).
_中文_: 生产文档
_Avoid_: the Manuscript, an Editorial Artifact of a document, a Delivery Package, a Task Outcome

**Delivery Record**:
One handover of one exact Production Document version to a named recipient, with actor, time, note, the profile conditions it met and the linked Local Export Receipt; independent of the Manuscript's Publication Version, immutable, and repeated by a new record after a later version ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)).
_中文_: 交付记录
_Avoid_: Publication Version, Delivery Package, Effect Approval, external delivery proof

**Book Delivery Package**:
The Book-level frozen bundle of the Manuscript's Publication Version, the latest delivered version of every Production Document not marked 本书不做, the finalized Reader's Report, the Evaluation Record, the review Reports and each document's artifacts and Delivery Records; prepared only when every condition holds, versioned on any change, with a separate export history ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)).
_中文_: 图书交付包
_Avoid_: a per-document package, an exported file, 发稿, 交付, release proof

**Materials Library Item**:
An editor-collected book, paper, document or web capture held in the Knowledge Base with its original, metadata, attribution to a Book, Series or the house, a Learning Eligibility decision and a Material Index; readable by a Task only when attributed and listed under 允许参考 ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)).
_中文_: 资料条目
_Avoid_: Source Version of a Book, Working Corpus entry, Run Source Scope, factual evidence by itself

**Material Index**:
The locally built five-layer index of a Materials Library Item or a retained external source: the original, metadata, extracted text with recognition and a labeled Source Translation, segments with page or position anchors citable at sentence level; 相似段落检索 ranks those segments on this machine by words, with no layer of its own to build, optionally widened and re-ordered by the Underlying Flash Role — which receives the search words and candidate snippets, as the search's own surface states ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md); since R5-F2c, [ADR 0107](../../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md) §4 point 5).
_中文_: 资料索引
_Avoid_: Manuscript Retrieval Chunk, a model context, a Run Source Scope grant, a cloud index

**Book People**:
A Book's 作者, 责编 and 相关人 — authors and editors possibly several, a 相关人 a name with a role from the house list — recorded on the Book and used as attribution dimensions in Editorial Learning and House Editorial Memory ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)). These are the names as signed. The same name in another Book identifies nobody.
_中文_: 图书人员
_Avoid_: an account, a permission, a Series member, a Learning Eligibility Decision, an Author Identity

**Author Identity**:
The person an editor confirmed behind an author signature in one or more Books (`Author`). It gathers pen names and keeps every Book's signature as written; it grants no access, learning or sending authority ([ADR 0116](../../adr/0116-confirm-author-and-editor-identity-across-books.md)).
_中文_: 作者档案
_Avoid_: an author's name, a search match, an account, a style profile inferred by a model

**Editor Profile**:
The person an editor confirmed behind a 责编 signature in one or more Books (`EditorProfile`). It is separate from an Author Identity even when one person holds both, and its merge with another profile joins no permissions ([ADR 0116](../../adr/0116-confirm-author-and-editor-identity-across-books.md)).
_中文_: 责编档案
_Avoid_: a login, a job title, a permission, Book People

**Book Person Link**:
The versioned record that ties one signature of one Book to an Author Identity or Editor Profile, with its role, order, chapters, first and last manuscript version and confirmation state. Without a confirmed link the answer is 未关联, 有歧义, 合著不明 or 已撤销, and automatic rules about the person stay off ([ADR 0116](../../adr/0116-confirm-author-and-editor-identity-across-books.md)).
_中文_: 人员关联
_Avoid_: a name comparison, a change to Book People, Series membership

**Writing Task**:
A Task that drafts a Production Document from the manuscript synopsis and characters, the Evaluation Record's conclusion and marketing points, house Exemplars organized by Book and Book metadata under the editor's audience, channel and requirements; its Task Outcome is an Editorial Artifact draft in the 起草 phase, and an Exemplar is referenced, never copied ([ADR 0077](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)).
_中文_: 写作任务
_Avoid_: a delivery, a publication, an Exemplar copy, a Reader's Report task

**Source Translation**:
A machine translation into the working language of a non-Chinese Source Version, stored beside it with segment alignment, labeled as translation, and never replacing the original or serving as evidence on its own (ADR 0076).
_中文_: 来源译文
_Avoid_: Source Version, verified quotation, editor-authored text

**Evidence Sentence Link**:
A sentence-level Evidence Link between one manuscript sentence range and one passage of a Source Version or its Source Translation, created by the External Evidence Retention Procedure and shown in evidence comparison (ADR 0076).
_中文_: 证据对应
_Avoid_: fuzzy citation, Manuscript Retrieval Chunk, factual verdict

**External Evidence Retention Procedure**:
A built-in skill used by review categories and evaluation that retains every external source a Task uses as a Book-owned Source Version with snapshot, link, time and route, creates Evidence Sentence Links, and produces Source Translations; its house settings cover retention, target language and enabled categories, and it decides how evidence is stored, not what counts as evidence (ADR 0076).
_中文_: 外部来源取证工序
_Avoid_: Factual Verification Policy Document, Exact Fetch, editor-initiated 保存为来源材料

**Pricing and First-print Actuals**:
The editor-entered price and first print run recorded after a Publication Version is designated; prediction of these values is disabled until a house-adjustable number of Books carry actuals (ADR 0076).
_中文_: 定价与首印实际数据
_Avoid_: prediction, market estimate, Delivery Package field

### Full review, ledger and delivery

Approved on 2026-12-14 and not implemented in 0.7.9 ([ADR 0077, amendment of 2026-12-14](../../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md)). The surfaces are in [editor surfaces §13](../../ui-ux-v2/editor-surfaces.md); execution of the review belongs to [AI7 Execution](../execution/CONTEXT.md).

**Full Manuscript Review**:
One commissioned review of the whole of one exact Manuscript Revision against every required check that applies, asking for no delivery purpose. It is complete only when every required check has ended in a stated result or a justified 不适用; its Review Runs and findings keep their own identities.
_中文_: 全面审阅
_Avoid_: a Review Run over chosen categories or chapters, a set of calls, a summary of the Book, a purpose-specific review

**Book Editorial Brief**:
The versioned five-field statement of a Book's editorial scale — genre, period and register, the author's protected style, current stage, and linked authors and editors from its Book People. Every field may stay 未定; the stage is background and removes no required check; each Full Manuscript Review fixes the version it used.
_中文_: 本书编辑简报
_Avoid_: a delivery-purpose choice, a task plan, a Run Authorization, an Author Identity, a fact about the author

**Working Reading Ledger**:
The Book-owned working record of what a whole-manuscript reading found, chapter by chapter — people and names, times, planted and answered threads, what the reader knows at that point — each entry with its exact source range and whether it is observed, inferred or disputed. It supports judgments and later premise checks and expires with the revision it read.
_中文_: 全书读书账本
_Avoid_: the manuscript text, the Review Ledger, a Check Coverage Record, Series Knowledge, House Editorial Memory, confirmed setting

**Review Ledger**:
The complete, revisioned record of one Full Manuscript Review for one exact Manuscript Revision: every member finding and Editorial Judgment, its evidence and counter-evidence, exceptions, and the editor's decisions, with links to the coverage that supports it. Changing a decision appends a revision; folding, filtering or grouping removes no member.
_中文_: 统一审阅底账
_Avoid_: Task Ledger, Working Reading Ledger, Report, a delivery, a filtered list, 待办汇总 as a second store

**Editorial Judgment**:
A professional claim about the manuscript with a verifiable primary passage, its recorded premises, its strongest counter-argument and the cost of leaving the text as it is. It may rest on several findings, one or none. The editor records 接受, 本处保留 or 拒绝 for one version; none of them writes the manuscript.
_中文_: 编辑判断
_Avoid_: Editorial Error Finding, Proposal Change Item, Review Decision, a model's confidence, hidden reasoning

**Delivery View**:
One of three ways to select, group and order the same Review Ledger when a delivery is prepared: 初审提纲, 逐章精编 and 终校核红. A view starts no review, changes no member, and may share items with another view.
_中文_: 交付视图
_Avoid_: a review mode, a workflow phase, a start-of-work choice, a separate result set

**Delivery Draft**:
The editable, versioned document prepared from one Delivery View for one audience. It records the ledger revision it came from, its chosen members, groups and order, and locks the passages the editor changed by hand. A merge lives only here and can be undone; exporting and recording that it reached the author are separate facts.
_中文_: 交付草稿
_Avoid_: the Review Ledger, Delivery Record, Book Delivery Package, Publication Version, proof that the author received it

**Author Discussion Outline**:
The Delivery Draft written for the author from selected judgments: shared aim, points worth discussing, options, and what the author is asked to confirm. It carries only wording chosen for the author and verified manuscript passages.
_中文_: 作者讨论提纲
_Avoid_: Reader's Report, the internal analysis, an export of the Review Ledger

**Author Agreement Record**:
The editor-confirmed outcome of an exchange with the author about one sent version — 双方共识, 尊重作者保留 or 升级终审 — with its source, scope and exceptions. A later draft may ask for it to be reviewed when a recorded premise changes and never cancels it.
_中文_: 作者协商记录
_Avoid_: a model's inference from a reply, Finding Disposition, a learned preference, automatic consent
