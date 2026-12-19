# Four model roles and dispatch

[ADR 0107](../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md) defines the roles. [#1871](https://github.com/zhouy1017/ai7-harness/issues/1871) records the approved changes to routing (M02) and execution (M03). The table separates the 0.7.9 classification from the work to implement. A role describes responsibility. One approved connection can serve several roles. Configuring four connections creates no obligation to call them.

## From task to binding

| Role | [Current task classification](../../src/shared/protocol/model-roles.ts) | Approved responsibility for new work |
| --- | --- | --- |
| 前台 Pro · `foreground-pro` | Every review category including `editorial-review/read-through`, the review summary, finding follow-up, factual assessment, analysis, evaluation and writing, each registered by name. `chapter-read`, `cross-check` and `judgment-revise` are registered and not launched. | Read the authorized passages, check distant premises and counterevidence, and revise judgments. Reuse sufficient evidence within the commission. |
| 前台 Flash · `foreground-flash` | `editorial-dialogue`, `global-agent-dialogue`, `global-agent-scoped-dialogue`, `skill-writing`, `skill-label-translation`, `editorial-polish`, `scoped-edit`, `conflict-regenerate`. `explain-selection` is registered and not launched. | Independent `explain-selection` stays within the selected evidence. Missing reading goes back to the lead reviewer. A follow-up on a finding keeps the original binding. |
| 底层 Pro · `underlying-pro` | `material-index`, `review-reduction`, `learning-curation`. The registry also names `learning-synthesis` without a launch rule. | Reduce oversized evidence only when needed. Preserve every member reference or reject the reduction. A summary supplies no chapter-reading credit. Propose learned rules under a separate grant. |
| 底层 Flash · `underlying-flash` | `material-translation`, `model-connection-test`, `standards-table-formatting`, `guideline-clause-formatting`, `learning-sample-tidying`, `retrieval-query-expansion`, `retrieval-rerank` | Use narrow typed transformations with deterministic input and output checks. Where local processing suffices, skip the extra call. Preserve source identities. Translation and ranking establish neither wording nor fact. |

**Current resolution.** [Settings](../../src/service/model-search-settings.ts) take the chosen foreground Pro, otherwise a ready OpenCode Go connection. Underlying Pro inherits foreground Pro unless selected separately. An unset foreground Flash follows foreground Pro. An unset underlying Flash takes a ready Pro channel's recommended Flash, then foreground Flash, then foreground Pro. A chosen model that cannot be used resolves to nothing: the choice is kept, its tasks are not sent, and no other model takes them. Per-task overrides can change the result. In ordinary production [launch recipes](../../src/service/launch-policy.ts) resolve each member of a rule template by its own registered role ([#1887](https://github.com/zhouy1017/ai7-harness/issues/1887)). Members that share a recipient stay in one rule and the others split off. An unregistered kind, a kind that is not launched and a member without a usable binding get no rule, so nothing is sent for them. A developer launch keeps its one fixed binding, and a recording still chooses each rule's binding by the template's first kind. A settings preview therefore does not prove where a past member went.

**One whole-book review.** Unified dispatch uses the chosen foreground Pro model or the explicit override for this launch. Smart allocation in the ordinary review sheet takes the editor's configured low, medium and high choices. The four catalogue fields are text, streaming, function tools and reasoning effort availability. Text and streaming must be supported, and all four fields must be known. Medium checks also require tools. High checks also require reasoning support. These checks establish protocol compatibility. The editor decides which model is appropriate for each tier.

[The per-check mapping](../../src/shared/runtime-execution-config.ts) assigns proofreading and formatting to low, fact checking and references to medium, and literary expression and chapter reading to high. The optional synthesis uses the highest tier selected for that plan. A missing assignment requires an explicit choice. The preview names each recipient, scope and estimated reading volume. Changes to a match invalidate confirmation. Each member freezes its own binding. Reading, checking and revising run inside the one `editorial-review/read-through` task, so the three registered names open no request of their own. A role change after the start affects later work only.

**The frozen connection.** [One guard](../../src/service/model-search-settings.ts) reads the exact connection a Run froze before its start, before a continuation and before every request, tool round trip, search, retry and later stage. It also reads again after the secret is fetched. The connection must exist, be ready and still serve the frozen model at the frozen route, endpoint and slot.

| Code | Meaning |
| --- | --- |
| `MODEL_CONNECTION_REMOVED` | No connection holds the frozen credential reference. |
| `MODEL_CONNECTION_NEEDS_ATTENTION` | The connection is marked 需处理. |
| `MODEL_CONNECTION_CREDENTIAL_MISSING` | The connection has no key, or the key is gone from the secret store. |
| `MODEL_CONNECTION_RECIPIENT_CHANGED` | The channel no longer serves the frozen model at that recipient. |

A start is blocked before dispatch. A Run under way ends as interrupted with what it read kept as a partial result. A paused Review Run member does the same when continued. Any other paused Run stays paused and continues once the connection is usable. A Run waiting for its connection goes on waiting. Choosing another model for a role changes none of these.

**Choosing a model for one task.** New reviews, analyses, writing tasks and evaluations use the model selected in Settings. A launch can override it by choosing a connection, then a model on that connection. The override and its effort belong to this command alone. A missing connection, unavailable model or unsupported effort requires a new choice. Review plans bind the connection generation as well as the model. Scoped AI edits retain their separate shortcut preference.

Settings, dialogue and the AI assistant name a lost Flash choice and how to bring it back. A start receipt holds a review whose plan was read to the recipients that plan named.

**When the choice cannot be read.** The [chooser](../../src/renderer/components/dispatch-chooser.ts) blocks launches until Settings have been read. Favourites only sort the available models. Local text checks need no recipient. Developer live uses its fixed connection.

「润色这段」, regenerating a conflicting suggestion and the other lighter tasks name a lost Flash choice in their refusal. A follow-up on a finding keeps the connection that raised it and takes no reason from today's roles.

**Local edits.** When the editor leaves the model at its default, the [edit form](../../src/renderer/scoped-ai-edit.ts) passes the displayed connection, model and reasoning effort through the main process. The service compares them when starting a new command. A mismatch gives `SCOPED_EDIT_DEFAULT_CHANGED`, keeps the instructions and sends nothing. The form reads the settings again and waits for another press. An unreadable preference remains unknown unless the editor explicitly chose 「恢复默认」. Replaying the same command after a lost reply returns its original result. This check covers the three displayed values. Rotating only the key on the same connection leaves them unchanged.

**After the editor reads a plan.** Baseline analysis, custom analysis, writing, initial evaluation, readers' reports and evaluation rewrites now return a [receipt](../../src/service/review/start-receipt.ts) with the preview. During launch, the service compares it with the recipients the new plans actually freeze. A different model, connection or credential revision rolls back the launch with `TASK_PREVIEW_CHANGED`. No Task or request remains. The editor can read the plan again without losing the draft. A model the editor selects explicitly stays selected when the role default changes.

Changing the usage limit, timing or retry options keeps that recipient check. Choosing a different model clears the earlier receipt. These six tasks still allow a direct start without opening a plan. A restart with a preview checks the receipt before cancelling the old Run and again as the new one starts. A change between those two checks can leave the old Run cancelled and the new start refused.

A comprehensive review always requires its own receipt. It also binds the budget limit and checks the confirmation for a manuscript with no chapter headings. The [review launch](../../src/service/review/review-operations.ts) rejects a missing or changed plan before any request.

Read historical `main-editorial` as foreground Pro, `fast-interaction` as **underlying** Flash, and `difficult-escalation` and `frontier` as underlying Pro. Preserve original names and pins. Show an unknown recipient where only the role survives. Never reconstruct a receipt from today's settings.

## Approved resolution order

The service resolves each actual member, task kind and reading window. Preview and launch use the same decision rules. Preview creates no grant, reservation or request. Accept intent, object references and configuration choices from the editor. Read authority, scope and remaining budget from trusted records. [Provider support](provider-support.md) distinguishes declarations, live observations and bindable channels. None proves execution or supplies permission.

1. **Local.** Read exact graphemes, sort, filter, merge views, undo or export eligible existing work locally. Keep the [effect approvals](../policies/README.md) in force. These operations never enter a model queue.
2. **Blocked.** Require a registered task, permitted environment and matching composition for every member. Split mixed-role templates before use. Reject unknown kinds and unsplit mismatches. Stop on changed sources, excluded ranges, expired or revoked grants, disabled roles, invalid explicit choices or no usable connection. Keep local results and show the affected gap and recovery action.
3. **Resolve the binding.** Use the frozen finding binding first, then an explicit task override, explicit role choice and finally authorized inheritance for an unset choice. Show the origin, recipient, purpose and cost ceiling before start. A failed choice cannot silently become an unset one. An alternative must be explicitly allowed within the same scope, tools and cost. A conflicting override or cross-chapter rework requires a new linked attempt. Never substitute a different model for an original follow-up.
4. **Check capabilities and limits.** Require the task's tool protocol, output format and reliable cost bound. Use a tokenizer or a proven upper bound. The input window is the smaller of affordable input and context left after system instructions, tool schemas, history, output reserve and safety margin. Split safely and recalculate coverage or stop. Graphemes locate text only. [Search and reading](../policies/factual-verification-policy.md#research-and-page-evidence) have separate capability and fallback rules.
5. **Needs consent.** Show old and new values for a change of recipient, broader materials, additional tools or higher cost ceiling. Obtain fresh authority before any send, including a probe. Declining sends nothing. A prohibited request stays blocked.
6. **Ready.** Freeze the decision with the [Task Launch Snapshot](../adr/0104-launch-tasks-with-an-immutable-execution-snapshot.md). Pin Book, source revision and allowed blocks, structure, brief, applicable rule and content versions, purpose, data classes, task and stage, configuration and inheritance, route, recipient, model, effort, connection reference, capabilities, tools, composition, consent revision, revocation generation and bounds. Settings changes affect future work. [Historical policy documents](../policies/README.md) play no part in selection.

Resolve dialogue per turn and selected material. A Book title gives global chat no Book access. An original finding follow-up uses one explicit request on the frozen model, connection and effort, without tools, injected preferences or automatic retry. Pin Skill versions and reject whole manuscripts supplied to a narrow converter. A local tool's returned passages count toward the outbound payload when carried to a model. Background work needs its own authority. The composite procedure orders and aggregates members without a separate charge.

## Compare another model on the same passages

An editor who doubts a result may read the same passages again with another model and see both results side by side (换模型试读). This is accepted design for [#1937](https://github.com/zhouy1017/ai7-harness/issues/1937). It is a deliberate advanced action, never a suggestion to spend more.

- **A small sample.** Take the disputed passages and only the evidence they cannot do without. For a question about the whole book take a set of places that answer each other. Say that the sample does not stand for the whole book. Keep the first result as it is and do not run it again.
- **One change.** Only the model differs. The frozen record names the manuscript version, range, original request, evidence versions, reference rules, Skills, tools and budget of both readings. List every further difference, such as another tool, reasoning effort, rule version or web result, and then say 「不可直接比较」.
- **Unsupported is said first.** A missing tool, too small a window or an unavailable output form is stated before the start. A disputed or missing capability record shows 待核对, never as supported.
- **Its own consent.** Show the new recipient and the expected usage, or 未知, before the start. The comparison is a new linked attempt with its own launch snapshot, reservation and receipt. The original finding follow-up keeps its frozen model. Without authority nothing is sent, and an unknown outcome is never resent automatically.
- **Nothing is overwritten.** The result stays apart from findings, marks, the review ledger and coverage. It changes no manuscript text, decision, role default or remembered model choice, and it is no learning source. A result for an older manuscript version stays readable and cannot be applied to new text.
- **The editor concludes.** Show differences in wording, conclusion and evidence, what was missed, whether protected places were kept and what is left to do by hand. The model names may be hidden first. The wording speaks of this one time and never of a better model. The editor uses one item, repeats selected chapters under a new estimate, or stops.

The [policy index](../policies/README.md#rework-learning-and-model-comparison) records why the existing review kinds already admit this use.

## Sending, accounting and recovery

M02 returns the decision. M03 owns the outcome through the existing Run. Link work, Run, stage, unit, attempt and physical request IDs. Deduplicate by source revision, procedure version, unit, input version and action generation. Repeating an identical command returns its handle. Reusing the command ID with changed inputs fails. Allocate member budgets inside the common ceiling. Atomically reserve before each send so settled usage, open reservations and the new upper bound fit every applicable limit on money, tokens, requests, concurrency, time and tool calls.

Persist the attempt before transmission. At the [egress gate](../../src/service/provider/egress-gate.ts) recheck the final payload against the frozen binding and current authority, source, data classes, tools, budget and cancellation generation. Stop on drift. Record the observed target separately from the planned one, the route revision, outcome, metered usage when known, reservation and settlement. Distinguish pending, sent, confirmed and unknown usage. Local audit keeps only necessary opaque references, times, counters and reason codes. Omit content, prompts, responses, credentials, full addresses and reversible payloads from logs, diagnostics and audit replay.

| Condition | Required result |
| --- | --- |
| Refusal or cancellation before send | Release the unsent reservation. Cancellation advances the generation and stops further reservations for this work. |
| Cancellation after send or duplicate receipt | Block late writes. Settle actual charges once by request ID. |
| Transmission uncertain after interruption | Hold the upper bound and reconcile by request ID. Never assume zero cost or resend automatically. A separate retry decision discloses possible duplicate charges. |
| Resume or changed binding | Recheck the snapshot against withdrawals and stricter limits. Continue only missing eligible units. Keep results readable if the binding fails or request identity is missing. A replacement starts a linked attempt. |

## Evidence for cutover

Compare old and new decisions without a second send, then move one entry point at a time. Retire its private selector on cutover. Stop migration for unexplained routing differences, unauthorized sends or double settlement. Roll back the adapter only. Pause work with no legacy semantics and retain history, withdrawals and reconciliation.

For acceptance, compare preview, snapshot, observed transport and receipt with one shared binding and with four distinct bindings. Exercise aliases, mixed templates, a lost Flash connection, a changed recipient and an out-of-range window. Refused requests produce zero sends. Two windows competing for one remaining reservation admit at most one. Check cancellation, restart and lost receipts, then disable all connections. Local checks and eligible export remain available and missing reading stays visible. [Recording and replay](manual-model-fixture-recording.md) have a separate evidence boundary.
