---
status: accepted
date: 2026-12-15
deciders: Owner
amends: ADR 0095 §1 (stages may run as fixed steps or as a bounded dynamic stage; a new manuscript's review members never depend on delivery purpose); ADR 0047 and ADR 0066 as scoped in §Clauses amended; ADR 0104 (the launch snapshot also pins the Book brief revision)
---

# 0113 · Review the whole manuscript before preparing a delivery

The Owner approved all ten decisions in §9 of the third BC design on 2026-12-14. Decisions 1, 2 and 6 are recorded here, for [#1868](https://github.com/zhouy1017/ai7-harness/issues/1868). The [BC design index](../prd/bc-redesign.md) lists all ten and their owners.

**This is an accepted design with no product code yet.** At `dev@80e21ec69` (0.7.9) the product has the ordered 全文审校 procedure, a Coverage Manifest, bounded run synthesis, `read_blocks`, the launch snapshot and one egress gate. It has no Book brief, reading ledger, review ledger or delivery views. [PROGRESS](../../PROGRESS.md) records what lands.

## Why

An ordered procedure over short units finds local problems well. Its synthesis sees only bounded structured evidence, so it cannot go back to chapter 12 to test a judgement about chapter 1. The editor then receives many small findings and still has to form the whole-book view by hand.

Choosing the audience before the review adds a second loss. A check skipped because this week's job is 核红 is missing when the author outline is due, and the next manuscript version has nothing complete to compare with.

## 1. One full review, then delivery

Every new manuscript follows one order: **全面审阅 → 统一审阅底账 → 整理交付**.

- The start asks for the manuscript, the Book brief, source scope, recipients and budget. It never asks for a delivery purpose. A remark such as 「这周只交核红单」 is kept as a work note and removes no check.
- The set of required checks comes from the manuscript and its applicable rules. The brief's 当前阶段, the audience and the editor's post never shorten it.
- Purpose and audience are chosen when delivery starts. 初审提纲, 逐章精编 and 终校核红 select, merge and order the same ledger and send no review request.
- Local tools (a question on a selection, one check, a scoped edit) stay available at any time. Their results never count as a full review.

## 2. Two tracks inside one procedure Run

A stage now declares one of two execution forms. **Fixed steps** keep the ordered behaviour of ADR 0095 §1. A **bounded dynamic stage** runs the existing DSH loop toward a declared goal and chooses its next read within declared limits. Full review uses both forms.

| | Track 1 · 全覆盖扫描 | Track 2 · 委托型通读 |
| --- | --- | --- |
| Work | Enumerate every applicable block and grapheme interval for each check. Deterministic rules run locally. Context-dependent typos and claim extraction use model windows. | Read by chapter, keep the reading ledger, return to the source text, look for the strongest counterexample, then keep, downgrade or withdraw a judgement. |
| Output | Findings, claims, coverage by check and rule version | Reading-ledger entries and cross-chapter judgements with anchors and premises |
| Complete when | Every responsible interval has a terminal result | Every chapter was read as source text and every declared obligation is settled |
| Cannot claim | That full traversal found every problem, or that an extracted claim is true | That a chapter known only from a summary was read |

A dynamic stage declares its goal, tool whitelist, source scope, output contract and limits on turns, graphemes read back, spend and consecutive reads without new evidence. It stops when the goal is met, no new evidence appears, the same call repeats, a limit is reached, authority is missing or the editor cancels. It reports which one, and an early stop is shown as unfinished.

Its tools remain the declared read-only AI7 capabilities of [ADR 0095 §4](0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#4-dsh-is-the-harness-for-complex-tasks), which stands unchanged. A search hit or ledger entry is a lead. Only text fetched from the pinned manuscript is evidence. When the needed passage lies outside the authorized scope, the stage stops and asks.

Existing bounded synthesis keeps its contract and its ban on loading manuscript text. Read-back belongs to the new stage alone. Window size comes from the bound model's real capacity and the remaining budget. A new window algorithm makes a new Coverage Manifest and never inherits the old one's progress.

## 3. One snapshot, authority and budget

Both tracks, their tool turns, retries, sub-agents and later follow-ups belong to one Run family under the existing owners. No track gets its own task state, sender or allowance.

| Concern | Rule |
| --- | --- |
| Snapshot | [ADR 0104](0104-launch-tasks-with-an-immutable-execution-snapshot.md)'s launch snapshot also pins the brief revision, applicable rule and content versions, the required-check set and each stage's limits. A later change to any of them affects the next launch only. |
| Authority | One start authorizes the listed manuscript, scope, recipients, tools and ceiling. Wider material, another recipient, another tool or a higher ceiling needs the editor's explicit consent. Review grants no manuscript change, export, sending or learning authority. |
| Budget | Each request reserves its upper bound before sending, and settled spend plus open reservations plus the new bound stays within every declared limit. Each request settles once. Running out leaves saved work and named gaps. |
| Egress | Every final payload passes the existing gate, including text returned by `read_blocks`. |
| Unknown sends | ADR 0095 §2 applies. The reservation stays open, nothing is resent automatically, and a late receipt only reconciles the record. |
| Coverage | Planned, running, done with results, done without results, not applicable with its reason, 待核 (checked, evidence insufficient) and unfinished are separate states. An absent external check is unfinished. |

A Run may still complete with gaps under ADR 0095 §2. That Run supplies a partial ledger. The ledger is **deliverable** only when every required check has a terminal result, with 待核 items disclosed. Until then the editor can read findings, decide items and continue the missing parts, and no output may call the review complete.

## 4. Three records that never stand in for one another

| Record | Holds | Owner and changes | Must not become |
| --- | --- | --- | --- |
| **全书读书账本** (Working Reading Ledger) | People, aliases, events, time, setups and payoffs, what the reader knows, conflicts. Each entry carries its anchor and whether it is observed, inferred or disputed. | Written by the read-through stage for one manuscript revision | The manuscript, a confirmed character setting, cross-book memory or learning input |
| **统一审阅底账** (Review Ledger) | Every required check and state, all original findings, judgements with members, premises and counterexamples, exceptions and decisions | Append-only revisions bound to one manuscript revision. Editors decide; they never delete members. | A summary, a filtered to-do list or an approval to change text |
| **交付草稿** (Delivery Draft) | One audience's selection, grouping, order, wording and hand edits, with the ledger revision it came from | Independent per draft. Merging, splitting and reordering touch only that draft and can be undone. | A change to the ledger, a 定稿, a 交付 record or proof of sending |

A judgement may rest on one finding, several or none, and needs at least one verified primary anchor before delivery. Showing the 5–12 most important judgements is a display choice. Zero is valid, the rest stay reachable, and nothing is removed to reach a number.

Text presented as 原文 is fetched from the stated manuscript revision and verified once for every surface ([#1862](https://github.com/zhouy1017/ai7-harness/issues/1862)). A passage known only to its paragraph is labelled context. An unresolved location shows its reason and no quotation.

Author-facing wording is stored apart from internal analysis. An outward file is built only from selected, permitted fields, so risks, unselected findings and rejected history cannot reach it through hidden text, comments or metadata. Formal 审稿意见 still requires a finalized 评估, and 导出, 定稿, 交付 and 发稿 keep their existing separate meanings.

## 5. What becomes stale

A change marks dependents and deletes nothing. If the affected set cannot be established, the whole item returns for checking with that reason.

| Change | Effect |
| --- | --- |
| Manuscript text | The old ledger remains the record of its revision. Changed blocks, their neighbours and dependent judgements need a new check. Unchanged checks carry over only with compatible versions and valid evidence. |
| A premise elsewhere in the Book | Only judgements and decisions that recorded it ask for review. Agreements with the author stay in force until the editor reopens them. |
| Brief, rule or content version | The current Run keeps its snapshot. The next launch shows what would be checked again. |
| Withdrawn source or permission | Later reads stop and conclusions that used the source return to 待核. |
| An editor's decision | A new ledger revision. Affected drafts show 待刷新. |
| A refreshed draft | Previous generated text, hand edits and the new proposal are compared side by side. Hand edits stay until the editor chooses. |

Older findings without recorded premises show 「未记录依据」. Nothing is guessed to fill the gap, and an equal finding ID alone never carries a decision to a new manuscript.

## 6. Delivery order and withdrawal

Wave 1 (Wave A) carries quotation truth, Book exceptions, the brief, full review, the ledger, the three views, light correction and the first built-in content. Wave B follows with the returned manuscript and author agreement. Wave C follows with cross-book identity, rule arbitration and long-manuscript work. The [development plan](../development/development-plan.md) owns the detailed order and [Orca dispatch](../agents/orca-dispatch.md) owns dispatch.

Old records are first read through a projection. Their existing owners keep writing until reading, exit and recovery are proved for that record type. One record type has one writer at any time.

Compare Track 2 with a direct long-context reading on the same manuscript, base model and budget. Judge serious omissions, false alarms, cost and the editor's checking time. If the dynamic stage gives no clear gain, stop extending it and keep the simpler reading. Full review, the ledger and delivery views do not depend on that result. Disabling Track 2 leaves saved evidence readable and shows the read-through as unfinished; synthesis cannot replace it.

## Clauses amended

Only these clauses change. Other obligations stand.

| Owner | Change |
| --- | --- |
| [ADR 0095 §1](0095-make-procedures-the-central-object-govern-concurrent-execution-and-use-dsh-as-the-complex-task-harness.md#1-every-task-is-one-run-of-a-procedure) | The ordered list of stages gains the bounded dynamic form of §2. For a new manuscript's full review, purpose cannot remove a member (§1). A procedure remains the versioned unit of commission and authority. |
| ADR 0095 §4 and §5 | Unchanged. The 审阅报告 remains a derived view of one review Run, and manuscript cards remain the place where findings are decided. Delivery drafts are separate records (§4). |
| [ADR 0047](0047-separate-targeted-retrieval-from-covered-manuscript-analysis.md) | Coverage stays deterministic. A dynamic read-back adds evidence and never counts as coverage of an unread interval (§2). |
| [ADR 0066](0066-add-model-driven-cross-unit-reduction-and-assurance-sampling.md) | Bounded reduction and synthesis keep their inputs. They can propose a judgement candidate and cannot prove a read-through (§2). |
| [ADR 0104](0104-launch-tasks-with-an-immutable-execution-snapshot.md) | The snapshot gains the pins in §3. One-step start and replay rules stand. |

[ADR 0109 §3](0109-learn-editorial-memory-in-the-background.md#3-use-and-authority)'s precedence stays in force. Book exceptions and decisions on one passage are protected within it ([#1863](https://github.com/zhouy1017/ai7-harness/issues/1863)). The six-layer arbitration planned for Wave C needs a named amendment of that clause first.

This record grants no new material, recipient, credential, provider call, recording, export, release or `main` authority.
