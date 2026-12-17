# BC redesign: start here

Status: **approved design, 2026-12-14.** This page gives the approved decisions and points to the owner of each subject. It carries no second copy of their rules. Tracker: [#1767](https://github.com/zhouy1017/ai7-harness/issues/1767).

## What changes for the editor

**B** means an editor can hand AI7 a whole book to review. **C** means the next manuscript can come back without explaining everything again. They are stages of one product and never appear as modes in the interface.

A new manuscript is reviewed in full once. Every check, finding, judgement and decision goes into one ledger. The editor then prepares an author outline, a chapter-by-chapter edit or a proofreading list from that ledger without reviewing again.

```text
导入 → 本书简报 → 全面审阅（扫描＋通读） → 统一审阅底账 → 整理交付 → 返稿对照
                         ↑ 缺口：对账、补查、续审          └ 初审提纲｜逐章精编｜终校核红
```

## Where things stand

| Fact | Starting state on 2026-12-15 |
| --- | --- |
| Design | All ten decisions approved by the Owner on 2026-12-14 |
| Order | Corrected by the Owner on 2026-12-15 (below) |
| Product code | None of the BC product work is in `dev@80e21ec69` (0.7.9). Two known defects remain open there: unverified quotations in reports ([#1862](https://github.com/zhouy1017/ai7-harness/issues/1862)) and Book exceptions displaced by House rules ([#1863](https://github.com/zhouy1017/ai7-harness/issues/1863)). |
| Verification | The four-layer rules are approved. Their new controls are being rewritten with Wave 1 and have not yet been shown to work as a whole. |
| Release | No BC version has been packaged, accepted, tagged or published |

Approval, implementation, verification and release are separate facts. Update [PROGRESS](../../PROGRESS.md) when one of them changes; this table is only the starting snapshot.

## Order of work

On 2026-12-15 (12:50 and 12:51 UTC) the Owner closed the first part of Gate 0 as it stood and withdrew its exit as a precondition for product work. Old test, old Gate and old interface-timing evidence no longer holds up new work. It also proves nothing about new work.

1. **Governance first.** These documents, the ADRs and the plan merge into `dev`. Minimal document checks are enough for them.
2. **Wave 1 (Wave A) starts at once.** It absorbs the former second part of Gate 0: quotation truth, Book exceptions and the five-field brief. Full review, the ledger, the three delivery views, light correction and the first built-in content follow. The four verification layers are rewritten in parallel and judge the new work.
3. **Wave B.** A returned manuscript meets earlier decisions, author replies and changed premises.
4. **Wave C.** Stable author and editor identity, rule arbitration across books, learning from rework, same-condition model comparison and very long manuscripts. The Owner started it on 2026-12-17 ([#1932](https://github.com/zhouy1017/ai7-harness/issues/1932)).

Full automation of the installed packages waits for a real release. Every authorization and acceptance still applies. The [development plan](../development/development-plan.md) owns the detailed order, [Orca dispatch](../agents/orca-dispatch.md) owns dispatch and [CI and test boundaries](../agents/ci-test-boundaries.md) owns verification.

## The ten decisions

| # | Approved decision | Owner |
| --- | --- | --- |
| 1 | Two execution tracks, full-coverage scanning and commissioned read-through, inside one governed procedure. ADR 0095 §4 and existing authority stay. | [ADR 0113](../adr/0113-review-before-delivery.md) |
| 2 | Whole-book review and light correction first, then the returned manuscript, then cross-book reuse | [Development plan](../development/development-plan.md) |
| 3 | Try Preact + Signals on the new workbench only, with a way back to native DOM. ProseMirror and existing pages stay. | [UI/UX V2](../ui-ux-v2/README.md) |
| 4 | Eight first-level destinations, with all 18 existing destinations still reachable | [Editor surfaces](../ui-ux-v2/editor-surfaces.md) |
| 5 | 0.7.9 was merged unchanged. Its quotation and preference defects are repaired first. | #1862, #1863 |
| 6 | Full review and one ledger come before any choice of delivery purpose | [ADR 0113](../adr/0113-review-before-delivery.md) |
| 7 | Four verification layers. The Gate 0 order in this decision was corrected on 2026-12-15. | [CI and test boundaries](../agents/ci-test-boundaries.md) |
| 8 | Join `dev` and `main` once ([completed on 2026-12-17](../agents/development-lines.md#one-time-history-join)), then fast-forward `main` only to a published stable release. Both Windows packages are accepted before tagging. Each action needs its own authorization. | [ADR 0112](../adr/0112-verify-both-windows-packages-before-tagging-and-promote-the-published-commit.md) |
| 9 | Accept the first built-in content group by group, K01–K05, with source rights checked. Protection is on, style only suggests, and text changes need confirmation. | `docs/development/builtin-content.md` |
| 10 | Prove that release evidence cannot be added afterwards before fixing its tool. Set package retention from the trial period. | [Releasing](../development/releasing.md) |

## Product rules worth knowing first

**Book brief (本书编辑简报).** Five optional fields: 作品体裁, 年代与语体尺度, 作者风格禁区, 当前阶段, and 关联作者／责编档案. An empty field means 未定 and never triggers modernization. The stage is background and removes no check. People refer to this Book's own records, and to a person in other Books only after an editor confirmed the identity; equal names prove nothing. Each launch keeps the brief revision it used.

**Three delivery views.** All three read the same ledger and may overlap, so their counts are never added together.

| View | Selects and orders | Extra care |
| --- | --- | --- |
| 初审提纲 | The judgements most worth discussing, related items merged | Author wording is written separately from internal analysis |
| 逐章精编 | Non-mechanical opinions in manuscript order | Each item shows verified text, the proposal, reason and decision |
| 终校核红 | Mechanical items and their exceptions | Batch changes need exact locations, a preview and confirmation |

Switching views, merging and undoing a merge send no model request. Hand edits belong to their own draft.

**Evidence.** Quoted text is always taken from the manuscript by the program. Text accuracy, external facts, house rules and artistic judgement are shown as different things. A search hit is not a page that was read, and an accepted suggestion is not a proven fact.

**When something goes wrong.**

| Situation | What the editor gets | What AI7 must not do |
| --- | --- | --- |
| Missing or garbled chapter at import | The location and a safe way to import again | Start a whole-book review on it |
| A chapter failed or was only summarized | Saved results, the gap and a way to continue it | Call the book read |
| A request may have been sent | Its unknown state and possible cost | Resend it automatically |
| Offline, out of budget or permission missing | Local checks, saved work and one next step | Switch recipient, widen scope or raise the limit silently |
| The manuscript changed while a task ran | Results marked with their manuscript version | Write them onto the new text |
| A quotation cannot be located | The reason, and labelled context if the paragraph is known | Present model text as the original |
| A premise was deleted in the returned manuscript | Both places side by side and the earlier decision | Cancel an agreement with the author |

## Where to read next

| Subject | Owner |
| --- | --- |
| Review order, tracks, ledgers, staleness | [ADR 0113](../adr/0113-review-before-delivery.md) |
| Requirements and user stories 149–163 | [PRD](ai7-v2-prd.md) |
| Runtime seams, recovery, migration | [Architecture](../architecture-v2/README.md) |
| Terms | [Context map](../../CONTEXT-MAP.md) |
| Screens, navigation, focus | [UI/UX V2](../ui-ux-v2/README.md) |
| Model roles and routing | [ADR 0107](../adr/0107-rename-fast-interaction-to-underlying-flash-role-and-unify-low-level-model-services.md), `docs/development/model-routing.md` |
| Rule order and learning from rework | [ADR 0115](../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md), [ADR 0109](../adr/0109-learn-editorial-memory-in-the-background.md), [policy index](../policies/README.md) |
| Author and editor identity across Books | [ADR 0116](../adr/0116-confirm-author-and-editor-identity-across-books.md) |
| Reading the same passages with another model | [Model routing](../development/model-routing.md#compare-another-model-on-the-same-passages) |

Paths shown as code are written by parallel governance slices and may not be present yet.

## Open details

These need no Owner decision before work starts. Settle each in its implementation Issue.

- Stage type identifiers, record schemas and storage for the brief, both ledgers and the drafts.
- Default turn, read-back and spend limits for the read-through, and window sizes for each model. 8,000–24,000 Chinese characters is a test range.
- The comparison set and measures for the read-through against direct long-context reading, recorded before results are seen.
- Rights for each built-in content item, checked before distribution.

Trying a cheaper reading, narrowing a Wave or dropping an item that gives no gain follows the approved conditions. Removing full review, the single ledger or an approved editor outcome returns to the Owner.
