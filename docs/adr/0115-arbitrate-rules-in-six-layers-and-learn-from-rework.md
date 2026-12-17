---
status: accepted
date: 2026-12-17
deciders: Owner
amends: ADR 0109 §§1–4 and the closing paragraphs of ADR 0113, as listed in §6 below
decides: which rule governs one place when several apply, and which editor corrections become learning evidence
---

# 0115 · Arbitrate rules in six layers and learn from rework

The Owner approved the six-layer order and learning from rework with the third BC design on 2026-12-14 and started this round on 2026-12-17 ([#1932](https://github.com/zhouy1017/ai7-harness/issues/1932)). This record, for [#1933](https://github.com/zhouy1017/ai7-harness/issues/1933), writes both down. It is accepted design. [PROGRESS](../../PROGRESS.md) records what lands.

A program decides between rules. The model receives the result and never takes part in the decision.

## 1. Six layers

Permission comes before any layer. Material that is unauthorized, withdrawn, expired, or meant for another Book, person, genre, purpose or place is excluded first, and no layer can restore it. Where the remaining rules conflict at one place, the lowest number governs.

| Layer | Holds | Limits |
| --- | --- | --- |
| 1 | Verified external facts in scope, and mandatory publishing rules | Cannot be waived (§3) |
| 2 | 本处决定, the agreements reached with the author, and the instructions of the current task | A general instruction leaves a settled place alone (§3) |
| 3 | The Book brief, confirmed character settings and explicit 本书例外, including any Book rule an editor wrote | Protects only the speaker, register and range it names. An inference in the reading ledger is never a confirmed setting. |
| 4 | Rules attached to a confirmed author | [ADR 0116](0116-confirm-author-and-editor-identity-across-books.md) must answer with one confirmed identity. Work type and purpose must match. |
| 5 | The responsible editor's habits and the Series conventions | Needs the confirmed editor identity or Series membership. A mandatory provision in a Series rule belongs to layer 1. |
| 6 | Discretionary House preferences and every automatically learned memory, Book memories included | Used only where no higher layer speaks |

Model judgement comes after all six. Artistic judgement stays with the editor: the order limits what AI7 does or proposes by itself.

Layers 4 and 5 hold rules an editor deliberately attached to that person or Series. Nothing learned automatically enters them (§5).

## 2. What an executable rule states

| Field | Meaning |
| --- | --- |
| Source | The record the rule comes from |
| Version | The exact version used |
| Authority | Who issued it and with what force: mandatory, written by an editor, or learned automatically |
| Scope predicate | The Book, person, Series, genre, purpose, check, speaker, register and range it covers |
| Action | The one action it requires or forbids |
| Exceptions | The cases it names as outside, or none |
| Validity | When it starts and ends, and whether it was withdrawn |

A rule takes part in arbitration only when the program can fill every field from a record. Free text without a verified scope, an unknown speaker or register, and an unconfirmed reading of natural language remain advice. They may be shown and sent as context, they never act as a hard constraint, and any batch action they dispute waits for the editor.

A rule belongs to layer 1 only with a named issuing authority and version. A rule that claims to be mandatory without them keeps its present effect and is listed for a human decision. The program neither promotes nor demotes it.

## 3. How a conflict is settled

1. Two rules conflict when they cover the same place and one forbids what the other requires, or they require different results. Rules that do not conflict all apply.
2. The lower layer number governs.
3. Within a layer, a rule written by an editor precedes a learned one. Then the narrower scope governs: every place it covers is also covered by the other rule, and the reverse is false.
4. Otherwise the conflict stays open. Both rules are shown side by side as 待决, the automatic action stops and the original words stay.
5. Confidence, recency and input order never settle a conflict. They may still order which optional memories fit into a request.

Four cases have their own outcome:

- **A mandatory rule against a protected place.** The requirement is not waived and the words are not changed. The original stays and the case goes to the editor.
- **An external fact against the manuscript.** [ADR 0005](0005-separate-textual-and-factual-authority.md) keeps what the text says apart from what is true. A difference starts a factual check. It never rewrites a quotation, fiction or an unreliable narrator.
- **An agreement with the author.** 双方共识 and 尊重作者保留 stay locked until the editor reopens that agreement. A current instruction that clearly says the opposite first asks whether to reopen it.
- **A local decision against a clear instruction for the same place.** Ask before replacing the decision.

Example: the House prefers standard Mandarin, the brief keeps dialect, and the task covers narration only. Dialogue stays as written and only narration is checked.

The result names the rule that governs, the rules that were excluded or overridden, and the reason for each. The same arbitration runs when rules are selected for a request, when a result returns, and again inside the transaction that writes the manuscript. A rule withdrawn between preview and writing stops the write. Every applicable hard constraint is enforced locally even when it does not fit into a request. [ADR 0109 §3](0109-learn-editorial-memory-in-the-background.md#3-use-and-authority) still bounds how many memories one request carries.

## 4. Earlier plans keep their order

A plan or launch snapshot is read under the order in force when it was frozen. New snapshots pin the arbitration version with the rule versions. A record without that pin uses the earlier order: mandatory rules and permissions, current task instructions, explicit editor-authored rules, Book preferences, House preferences, then model judgement. Nothing already recorded is recalculated. The current checks for withdrawal, permission and protected places still apply before anything is written.

New launches use the six layers once their implementation has landed. Until then the product keeps the earlier order.

## 5. Learning from rework

**One event.** Rework is a completed form of the existing [Review Finding Dialogue](0109-learn-editorial-memory-in-the-background.md#4-closed-review-finding-dialogue-source) source, under the same finding identity. It links three versions:

1. the suggestion as first given;
2. the editor's own correction, in their words on the card or by hand when accepting it with edits;
3. the version actually adopted.

The event records the editorial dimension, the anchor in the original words and the range actually adopted. All three parts are needed. A decision without a correction stays the ordinary decision event of ADR 0109, a direct edit of the manuscript stays a manual edit, and a rejection without a reason implies no preference. Versions the editor did not adopt stay as history, are marked as not adopted and never count as support.

**Two additions to the closed source.** The packet may also carry the editor's own edited text when the suggestion was accepted with edits, and a marker naming the adopted version. The first is already a listed field of the Native Proposal Decision family of [ADR 0101 §2](0101-admit-scoped-full-fidelity-learned-examples.md#2-three-closed-source-families). It follows the 2,048-grapheme ceiling of the other text fields. The recipients, purpose, one-Book boundary and other bounds are unchanged.

**Counting.** [ADR 0109 §2](0109-learn-editorial-memory-in-the-background.md#2-synthesis-and-activation) keeps its thresholds: one clear long-term instruction, at least three independent events for a Book rule, and at least five from at least two Books admitted to House learning for a House rule, each without a valid counterexample. Rework adds no extra vote:

- one finding counts once across its dialogue, versions, hand edit and decision;
- repeated clicks, the same point in other words and 收起同因 add nothing;
- adopting a suggestion that an existing memory prompted never strengthens that memory.

**What stays out.** These never enter collection, tidying or synthesis: ordinary chat, internal notes, an author's reply or objection, agreement records, `internalAnalysis`, hand edits in a delivery draft and model comparison results. Revisions and comments in a Word file count as the author's while the editor's confirmation that the import is the author's return stands. 本处保留 and the other decisions on an 编辑判断 take effect at their place and remain local records. Another source needs its own closed contract, disclosure and learning authorization first.

**Scope.** Rework supports Book and House rules only. Automatic learning creates no author, editor or Series rule.

**Re-evaluation.** Undoing the adoption, changing the decision, excluding the Book or material and withdrawing a source each change what the event says. Every memory resting on it is counted again, as it is when a counterexample arrives. One that falls below its threshold stops applying at once and keeps its history. Turning learning off stops collection, processing and use. A decision at its own place works with learning off.

**Admission.** Local collection needs no new grant. Processing uses the existing automatic-learning authorization, whose disclosure already names review feedback and the text before and after a change, and its two existing task kinds. The [policy index](../policies/README.md#rework-learning-and-model-comparison) records this reading.

## 6. Clauses amended

| Owner | Affected sentences |
| --- | --- |
| [ADR 0109 §3](0109-learn-editorial-memory-in-the-background.md#3-use-and-authority) | The first two sentences, beginning “Precedence is mandatory rules” and “Automatic memory cannot override”, are replaced by §§1–3. The rest of §3 stands. |
| [ADR 0109 §1](0109-learn-editorial-memory-in-the-background.md#1-editorial-work-and-learning) | “A card's turns and versions form one event” and the two sentences after it include the completed rework event. “Ordinary chat, Editor Notes, internal notes…” gains the exclusions of §5, and “admitted Word revision imports” leaves out a confirmed author's return. |
| [ADR 0109 §2](0109-learn-editorial-memory-in-the-background.md#2-synthesis-and-activation) | “Every turn and revision of one finding together counts once” includes the hand edit and the adopted version. The thresholds are unchanged. |
| [ADR 0109 §4](0109-learn-editorial-memory-in-the-background.md#4-closed-review-finding-dialogue-source) | The lists beginning “Its exact original text fields” and “Its typed structural fields”, and “the quoted anchor and versions' text are the only admitted finding or manuscript wording”, gain the two additions of §5. |
| [ADR 0113](0113-review-before-delivery.md#clauses-amended) | The paragraph that kept the precedence of ADR 0109 §3 in force until Wave C now names this record. |
| [Editorial context](../domain/editorial/CONTEXT.md) | Adds **Rework Event** and **Rule Arbitration**. |

This record grants no new recipient, credential, provider call, manuscript change, export, release or `main` authority.
