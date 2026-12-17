---
status: accepted
date: 2026-12-17
deciders: Owner
amends: ADR 0077 §3 as listed below (attribution by author and editor crosses Books only through a confirmed identity); extends ADR 0002
decides: when AI7 may treat an author or editor in two Books as the same person, and what that permits
---

# 0116 · Confirm author and editor identity across Books

The Owner approved stable identities with the third BC design on 2026-12-14 and started this round on 2026-12-17 ([#1932](https://github.com/zhouy1017/ai7-harness/issues/1932)). This record, for [#1933](https://github.com/zhouy1017/ai7-harness/issues/1933), is accepted design. [PROGRESS](../../PROGRESS.md) records what lands.

A Book's people are names today. The same name in two Books proves nothing, so nothing may follow a person from one Book to another until an editor says who it is.

## 1. Three records

| Record | Means | Is not |
| --- | --- | --- |
| **`Author`** (`author_id`) | The person an editor confirmed behind an author signature, in one or more Books | A name, an account, a claim about the author's taste |
| **`EditorProfile`** (`editor_profile_id`) | The person an editor confirmed behind a 责编 signature | A login, a permission, a job title |
| **Link to the Book** | Ties one signature of one Book to one of these, with the role, the signature as written, its order, the chapters covered (may be empty), the first and last manuscript version it holds for, the confirmation state, and who recorded it when | A change to the Book's own list of people |

The two kinds never merge with each other. Somebody who writes one Book and edits another has one record of each kind, and nothing passes between them. 相关人 keep names and roles only.

The Book's people record remains the owner of signatures, their order and their history. Old Books start with every signature unlinked, identified by people version and position in the list. Their text, search and digests stay as they are.

## 2. Confirmation

Only an editor confirms, distinguishes, merges, splits or withdraws. Equal or similar names may be offered as candidates. AI7 never links by itself, from a name, from writing style or while merging two libraries. Each act appends a record with its time, and nothing earlier is rewritten.

One reading point answers for a Book, a role and, where needed, a place. Every caller uses it, and no caller compares names. It returns one confirmed identity or exactly one of these reasons:

| Answer | When |
| --- | --- |
| 未关联 | No editor has linked this signature |
| 有歧义 | More than one identity remains possible, or the link was split and not settled |
| 合著不明 | Several authors signed and the person responsible for this place is not confirmed |
| 已撤销 | The link was withdrawn |

With any answer other than a confirmed identity, every automatic rule that depends on the person is off. The editor can still work, search by name and apply anything by hand.

## 3. Cases

| Case | Rule |
| --- | --- |
| 笔名 | Several signatures may link to one `Author`. Each Book keeps its own signature. |
| 同名不同人 | The editor records them as different people. The pair is not suggested again unless the editor reopens it. |
| 合著 | Each signature links separately. A place has a known author when the Book has one confirmed author, or when confirmed chapter responsibility gives the place to one confirmed author. Otherwise the answer is 合著不明. |
| 换责编 | The old link ends at a manuscript version and the new one starts. Earlier versions still show the earlier editor. |
| 合并 | One record redirects to the other and both histories stay readable. |
| 拆分 | Each Book's signature is assigned again. Rules whose owner is now in doubt pause until the editor assigns them. |
| 撤销合并 | The two records stand apart again, and whatever the merge made applicable stops at once. |

## 4. Identity is not permission

Merging identities never merges authority. Before and after a merge, each Book has exactly the same task authorizations, learning permission, recipients and outbound range, exclusions, and visible preferences.

- A rule attached to one record keeps the Books it already reached. Extending it to the Books of the other record is a separate act of the editor.
- An identity opens no manuscript, joins no Book to a Series, and gives no learning or sending authority.
- An identifier, a link or a profile never enters a model request. A rule that applies through an identity is sent as its own text, under the permissions that already cover rules.

## 5. Change affects the future only

Snapshots, results, deliveries and learning records keep the signature and attribution they recorded. A change of identity decides later matches. A running task keeps its snapshot, but a rule that rests on a withdrawn link fails the check before writing ([ADR 0115 §3](0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md#3-how-a-conflict-is-settled)).

Upgrade, backup, restore and whole-library replacement carry all three records. When two libraries merge, records from both sides arrive as separate people, even with equal names. Old and new readings of names, order, search and history are compared before any screen relies on the new one.

## Clauses amended

| Owner | Change |
| --- | --- |
| [ADR 0077 §3](0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md#3--navigation-knowledge-base-and-settings) and [V2-UX-FDBK-013](../ui-ux-v2/requirements.md) | Author and editor stay attribution and filter dimensions by signature inside a Book. Citing the same author's or editor's earlier decisions from another Book needs a confirmed identity on both sides. |
| [Editorial context](../domain/editorial/CONTEXT.md) | Adds **Author Identity**, **Editor Profile** and **Book Person Link**. **Book People** stays the list of names as signed. |
| [ADR 0002](0002-book-series-cross-project-and-house-learning-scopes.md) | Unchanged. Identity adds no fifth scope: it is a condition inside the existing ones. |

This record grants no manuscript access, learning source, recipient, provider call, release or `main` authority.
