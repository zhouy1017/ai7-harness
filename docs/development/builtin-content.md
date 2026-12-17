# Built-in editorial content

The Owner approved K01–K05 as the first groups to assess individually ([#1871](https://github.com/zhouy1017/ai7-harness/issues/1871), M09). These are version 1 requirements. Approval of the design supplies no permission to redistribute an item. Implementation, rights clearance, package verification and release each need their own evidence.

## Baseline and scope

Preserve the five members of [全文审校 v1](../../src/service/procedures/preinstalled.ts) under one budget with their applicability and exemptions. They are `local-text-check`, `typos-and-usage`, `style-and-format`, `plot-consistency` and `factual-review`. Keep older tasks readable against their own versions. Add new reading stages under a new version. An unavailable required check remains a coverage gap, including when web access is denied.

Standards identify the basis. Rules define conditions and exceptions. Skills describe how to investigate. Procedures order the work and define completion. [ADR 0115](../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md) resolves conflicts. No method grants a tool, a new recipient, learning, network access or permission to edit. User-installed Skills retain their own provenance. Free-text exemptions alone cannot satisfy a program check.

## First groups and acceptance criteria

Enable applicable protections by default. Style guidance is advisory. Every manuscript change requires separate editor confirmation through Apply. K01–K04 run only in applicable, admitted review stages. K05 applies at delivery and return. Dependencies require compatible available versions and never schedule extra inference by themselves.

### K01 · Register and speaker protection

Compare speech with the same speaker's usage before judging dialect, ellipsis, historical forms or deliberate breaks. Preserve supported distinctions under 原貌保留. Under 轻度规范, route only unambiguous mechanical errors to correction preview. Under 当代标准, suggest changes subject to local, character and author exceptions. An unset register or uncertain speaker calls for clarification and suspends disputed batch actions.

Check that protection stays with the speaker and range, leaves narration and unrelated errors assessable, and escalates a mandatory conflict. Recheck changed text or attribution. Disabling the method leaves confirmed decisions intact.

### K02 · Mechanical checks and exceptions

Requires K01. Enable applicable checks with automatic writing off. Keep these IDs separate from the [existing checker registry](deterministic-checker-rules.md#registry).

| Rule | Positive case and permitted result | Exclusion or limit |
| --- | --- | --- |
| PUNC-01 | Exactly two consecutive U+3001 between ordinary list items. Preview reduction to one. Only this first-group rule may enter batch preview initially. | Exclude longer runs, quoted or expressive use, special layout, locks, uncertain scope and competing edits. |
| SPACE-01 | Exactly two ordinary spaces inside a confirmed continuous term with one required spelling. Preview removal. | Exclude code, columns, poetry, full-width spaces, names and ambiguous terms. Keep individual review until uniqueness is independently verified for batching. |
| FORM-01 | Show the matched form, alternatives, approved table edition and scope. | Advisory only. Defer classics, names, quotations, multiple alternatives and uncertain versions. |
| NUM-01 | Show conflicting representations among peer numbers of the same kind and level. | Advisory only. Exclude dates, measurements, eras, chapter titles and intentional mixtures. |

Show position, original, proposed result, basis and exclusions. Allow individual deselection. Before Apply re-read the original, locks, rule versions, exceptions and disjoint ranges. Any drift returns the batch to preview. Commit confirmed changes to a new revision in one transaction and support whole-batch undo. A missing table means the affected check did not run.

### K03 · Reveal timing and reader knowledge

Requires K01 and an admitted reading stage. Track what characters and readers know by chapter, distinguishing testimony, narration and inference. Locate the earliest clue and eventual confirmation. Re-read the primary passage and distant premise by authorized block ID. A summary cannot satisfy this step.

Test the strongest counterexample, including restricted viewpoint, misdirection and delayed revelation. With no remaining obstacle preserve the text. Otherwise give the primary anchor, premise, counterevidence, smallest change, cost of leaving it and an independent author question. Missing evidence stays pending. On return, a removed premise prompts review of the dependent judgment without unlocking it.

### K04 · Wording and fact

Enable local wording checks by default. Split real-world assertions by proposition, time and context. Record the source revision, anchor quality, exact reading extent, contrary evidence and reason for uncertainty under [factual verification](../policies/factual-verification-policy.md). A verified proposition cannot supply missing original words. An exact quotation cannot verify its claim. An unread page, contradictory sources and evidence for only one part must remain distinguishable. External research requires its own authorization.

### K05 · Delivery and returned work

Requires K03 and K04. Derive 初审, 逐章精编 and 终校核红 views from one ledger revision at delivery. Changing view, grouping or sorting leaves the underlying review and its request count unchanged. Templates with missing required fields stay drafts.

- Internal initial review records preserve premises, contrary evidence, impact and next action. Internal proof sheets separate exceptions from executable candidates and confer no Apply authority.
- Discussion outlines and chapter explanations use only the [author delivery projection](../policies/README.md#author-delivery). Omit a chapter item requiring original words when the excerpt cannot be verified. Never include rejected internal items automatically.
- Returned-work review links the last agreement, attributable reply, changed basis and open questions to the delivered revision. Preserve author disagreement. Refresh by comparing the previous generated text, manual edits and proposed update. Keep hand edits locked and conflicts visible. Never overwrite the delivered version. Manual matching remains available.

## Rights and admission

Review each [existing seed](../../src/service/standard-table-seed.cjs) against [dependency provenance](dependency-provenance.md) and [third-party notices](../../THIRD_PARTY_NOTICES.md). The following records identify what needs checking. They do not clear new distribution.

| Seed | Source to verify | Checker evidence required |
| --- | --- | --- |
| `tgh-2013` | 2013 membership and Unicode 17.0.0 Unihan attribution | C01 membership and an unlisted form receiving review only |
| `tgh-2013-annex-1` | Encoded Annex 1 correspondences, notes and Unihan supplements | C02 mapping and ambiguous or retained forms without automatic conversion |
| `gf-1001-2001` | Main and historical appendix entries with their conditions | V01 unconditional agreement and a conditional or disputed entry |
| `cycb-2` | Second-edition common-word transcription and ranks. The recorded source declares no licence. Prior inclusion by Owner direction grants no new rights. | V01 advisory and suppression by a Book term or overlapping finding |

For each item verify the actual edition, origin, permitted use and redistribution, attribution, evidence reference and applicable restrictions. Withhold unverified items from new distribution and identify the gap. Offer a lawful user-supplied table where applicable. A public title or a successful import confers no redistribution rights.

Both Windows packages target the logical location `resources/editorial/zh-CN/<group>/<version>/`. Use one content manifest for build and runtime. Bind each group's ID, language, version, files and digests, source and rights evidence, engine range, dependencies, defaults, applicability, exceptions, methods, rules, templates and positive and negative checks. Freeze the validated set, applicability and diagnostics with the work. The signature format remains open.

Reject design-only inputs, scripts, missing rights or signature evidence, missing files, digest mismatches, incompatible versions, broken references, disabled requirements and dependency cycles. Quarantine affected groups and explain the gap. Only trusted program state can establish exactness, completeness, identity or permission. A disabled optional method cannot waive a required check.

## Implementation at #1882

The first version is in `src/service/editorial-content/`, with the exchanged records in `src/shared/protocol/editorial-content.ts`. [EditorialContentService](../../src/service/editorial-content/service.ts) is the one entry. No screen, review Run or delivery draft calls it yet. #1880, #1881, #1884 and #1885 connect their own consumers.

- **Content.** `zh-CN/manifest.json` is the single list. Each `<group>/<version>/` folder holds `content.json` (rules, methods, templates) and `checks.json` (positive and negative cases, run through the product interpreter by the unit tests). The manifest records a SHA-256 digest of each file's canonical JSON, so every content edit needs a new digest. Rules are data and the program owns every predicate and the most it may do. The files are compiled into the service; the logical package location above still needs its carrier.
- **Admission.** Only the program's own compiled files run. Any other carrier is quarantined with `SIGNATURE_MISSING` while the signature format is open. Distribution is reported as not cleared.
- **Batch limit.** PUNC-01 enters a batch only in narration, under 轻度规范 or 当代标准. An unset register or 原貌保留 leaves it for individual review. `recheckMechanical` reads everything again inside the writer's transaction and returns no edit after any change.
- **What a batch leaves alone.** [lightEditProtections](../../src/service/editorial-content/light-edit-protections.ts) supplies the speakers, kept places and manual-only paragraphs for 轻改 (#1885). Speakers come only from the 人名 rows of the Book's word list in the newest local check the editor started. Paragraph styles and settings come from the retained Word file. The editor's own notes keep a place or mark verse. Imported comments, short-line runs, regular metre and text without layout evidence ask for individual review. An unreadable original, or a 作者风格禁区 that reaches beyond dialogue, returns null and closes batching for the Book. The first call must come before the write lock. A call inside the transaction only confirms the same checked file and rereads everything the editor can change.
- **FORM-01 tables.** A house-imported table with a stated edition and source can be used. None of the four seeds is cleared, so FORM-01 does not run on a default library. C01, C02 and V01 of the [registered checker](deterministic-checker-rules.md) continue unchanged, and a place they already report is linked to that finding.
- **Choices.** `editorial_content_events` keeps House and Book choices, adopted versions and withdrawals. `installEditorialContentSchema` is ready for the schema owner. Until the store has the relation, defaults apply and saving a choice is refused.

| Seed | Recorded facts | Missing before new distribution |
| --- | --- | --- |
| `tgh-2013` | 8,105 members from Unicode 17.0.0 `kTGH`; Unicode License v3 reproduced in the notices; 23 disputed members read in print | Sign-off for new distribution |
| `tgh-2013-annex-1` | Encoded forms from the public table with Unihan supplements; 129 printed rows sampled and four wrong targets corrected | Redistribution terms of the transcription; about 151 unencoded printed forms; a full row audit; sign-off |
| `gf-1001-2001` | 338 main and 44 appendix groups with their conditions; one doubtful group read in print | Redistribution terms of the transcription; sign-off |
| `cycb-2` | Words and ranks from a public transcription of a published book; the repository states no licence | Any licence; sign-off |

## Update, withdrawal and proof

Keep the immutable base, House overrides and Book selections separate. Compare the old base, local edits and new base on update. Keep an eligible old version on conflict until the editor resolves it. Preserve disablement and withdrawals across restart and rollback. Stop further use of withdrawn content. Restore only a compatible, cleared version. Retain historical references and flag any result that can no longer be rechecked. Retire old seed writers only after reading and recovery are verified.

Treat every runtime content change, including Markdown alone, as a product change. Verify each group and table with an actual trigger, exclusion and explanation. Exercise missing files, altered digests, disabled dependencies, conflicting overrides, rollback, reopening old work and author-package isolation. Before tagging, compare both original installer and portable payloads with the cleared manifest and verify defaults and behavior on empty and upgraded libraries. A catalogue entry or successful load alone cannot prove execution.

## Checking current choices (#1888)

Open **书本档案 → 工作概览 → 本书内置内容** to check one Book. For House defaults open **编辑经验与规范 → 质量与学习 → 审阅偏好 → 本社内置内容**. The same [panel](../../src/renderer/editorial-content.ts) appears under 审阅偏好 in 知识库. Expand a group to see its version, scope, exceptions, dependencies and rule choices. The table sources appear separately. A source awaiting rights clearance cannot supply the form check.

Enable or disable a group or an individual rule in the intended scope. A Book choice takes priority over the House default for that choice. Disabling a group also shows which dependent groups can no longer run. Restore the required group and version first. If someone else changed the settings, select **重新读取**, check the new values and decide again.

The panels show current settings. Earlier reviews keep the choices saved at launch. Editors can see withdrawals and version conflicts here. The service does not tell the panels who may approve a withdrawal or adopt a new version, so neither action is offered.
