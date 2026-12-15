# Learning Eligibility Policy

**Accepted design.** [ADR 0109](../adr/0109-learn-editorial-memory-in-the-background.md) governs intake, synthesis and activation. [#1871](https://github.com/zhouy1017/ai7-harness/issues/1871) records the approved M08 precedence and rework requirements. This document grants no new source, recipient or permission and installs no [runtime policy selector](README.md).

## Rule precedence

**Baseline.** [Retrieval](../../src/service/learning/retrieval.ts) ranks the task's dimension before authorship and Book scope. Twenty same-dimension House rules can crowd out a general Book exception. The following requirements govern the [Wave A correction](https://github.com/zhouy1017/ai7-harness/issues/1863) and the later Wave C expansion to confirmed people and Series scope. They make no claim that either has shipped.

**Wave A.** A 本处决定 takes effect immediately within its confirmed range and can be undone even with learning off. Reserve separate places for that decision and an explicit 本书例外 before ranking ordinary preferences for the remaining capacity. Even 20 same-dimension House rules cannot displace either. A local decision is enforceable without becoming learned memory. Where memory is admitted, carry at most **20 whole memories per request** across editor-authored and automatic entries. This imposes no word or library limit. Pin the versions actually carried and show omissions and reasons.

Enforce **all** applicable hard constraints locally. Two reserved positions alone cannot do that. Drop optional memories first under context, frame or cost pressure. If essential instructions still cannot fit, split safely or stop the affected work. Never truncate a rule or send unconstrained work. Check the real task snapshot and the resulting action against 19, 20 and 21 relevant House rules, both protections together and a change of Book. A refusal sends nothing.

**Full order.** First exclude unauthorized, expired, withdrawn or inapplicable material by source, version, Book, subject, genre, location and purpose. Resolve the following levels before composing any prompt.

| Priority | Applicable authority | Conflict handling |
| --- | --- | --- |
| 1 | Mandatory publishing rules and [verified facts](factual-verification-policy.md) in scope | A mandatory requirement cannot be waived. Preserve original wording and escalate a conflict. External facts cannot rewrite quotation, fiction or canon. |
| 2 | 本处决定, agreed locks and current instructions | A broad instruction leaves a local decision intact. Ask the editor before reopening an explicitly conflicting agreement. |
| 3 | Book brief, confirmed character settings and explicit 本书例外 | Limit protection to the matching speaker, register and range. Inferred settings remain candidates. |
| 4 | Confirmed author profile | Match verified identity, work type and purpose. Hold disputed attribution. |
| 5 | Responsible editor and Series conventions | Verify responsibility and Series scope. Apply a truly mandatory provision at level 1. |
| 6 | Discretionary House preferences | Use only where higher levels allow. Model judgment comes last. |

Automatic inference cannot override an editor-authored rule. At equal authority prefer the narrower applicable scope. Preserve unresolved conflicts side by side for human decision without breaking ties by confidence or recency. Record source, version, authority, applicability predicate, required or forbidden action, exception, expiry and reasons for applying or suppressing each rule. Free text without a verified predicate remains advice. Uncertain scope blocks disputed batch actions. Recheck after generation and immediately before Apply.

Require human confirmation of author and editor identities, aliases, coauthors, roles, covered chapters and effective versions before cross-Book matching. Names and search columns only suggest candidates. Merging identities never merges permissions. Withdrawal or a split suspends doubtful use and preserves historical attribution.

## Current authority boundary

Rule numbers are stable identities. A replacement retains its number.

1. Disclose the default local intake, possible future cross-Book influence, global off switch and Book, material and scope exclusions. Admit only eligible finding dialogue and decisions, proposal decisions, manual edits, admitted Word revisions and explicit instructions or supervision under ADR 0109.
2. Record the actual admission basis and provenance. Never fabricate consent. Collect reasons supplied in normal work without prompting for reasons or scope. A rejection alone implies no style preference.
3. Explicit exclusions and narrower choices take effect immediately. Ordinary chat, Editor Notes, internal remarks, `internalAnalysis`, author objections and unauthorized material stay out.
4. Hold ambiguous, conflicting or insufficiently supported inferences for review. New judgment, negotiation and rework sources remain local business records until their closed source contract, disclosure and learning grant cover them.
5. Keep rationale, confidence, rule version, exact source and decision revisions, attribution and Learning Lineage. For eligible rework link the original suggestion, editor's own correction and adopted revision with their anchor and scope as one event. Keep unadopted versions as history.
6. Explicit decisions and supervision constrain curation and use. Undo, changed decisions, exclusions and counterevidence trigger reevaluation. Suspend disputed automatic rules and invalidate dependent use when support fails.
7. Learning cannot enlarge its own source, scope or authority. Policy revisions follow the independent rules below.
8. Capture stores references and digests locally. It grants no transmission, activation, training, manuscript access, Series membership, Apply, export or publication. Each later use needs its own authority.
9. Preserve inspection, disabling, rollback and recommendation-only controls. Disabling learning stops further intake, processing and use while preserving completed history and explicit editorial protection.

## Governed curation and memory use

Only the background learning agent forms learned memory. Require the current ordinary-production [automatic learning grant](README.md#automatic-learning-v38-adr-0109) for the exact source classes, purpose, outbound fields, two bindings, scope and budget. An earlier candidate-only grant stays candidate-only. Missing authority, capacity or binding leaves work pending without blocking editing. Keep separate usage. Never activate old candidates on upgrade.

Use one idle pass at a time with foreground priority. Six ordinary events trigger evaluation. Include at most ten per pass. A smaller queue qualifies at the first idle opportunity after 24 hours. An explicit long-term instruction can queue for the next idle opportunity. Underlying Flash classifies and deduplicates. Underlying Pro proposes conditions, exceptions and conflicts. Neither uses tools or activates rules. The service rechecks independent evidence, consent, scope, sensitivity, conflicts, budget and retirement history. A pass may produce no rule. Label automatic activations and retain their versions, scope, basis, supporting and contrary evidence, learning Run and history.

| Basis for automatic activation | Required independent evidence |
| --- | --- |
| Explicit long-term instruction | One clear, conflict-free event in the stated scope, preserving the editor's words or exact button target |
| Observed Book preference | At least three valid events without a valid counterexample |
| Observed House preference | At least five valid events from at least two Books admitted to House learning without a valid counterexample |

Count a finding across all turns, revisions and repeated expressions once. Count a Word import batch at most once. Replays, repeated clicks, bulk hiding and reimports add nothing. Manual edits and Word pairs need attributable evidence before counting as observations. They imply no approval. Acceptance prompted by a memory cannot reinforce it.

Keep raw curation input within one Book and the [closed fields and bounds](../adr/0109-learn-editorial-memory-in-the-background.md#4-closed-review-finding-dialogue-source). No forwarding to search, tools or another Book. Generalized preferences carry no transcript or foreign manuscript. Any separately admitted exemplar retains its own [purpose and source checks](../adr/0101-admit-scoped-full-fidelity-learned-examples.md). Distinguish local effect, pending curation, activation and actual use. Recheck eligibility at consumption. A memory cannot establish a fact.

## Policy-document contract

Every production version must logically expose:

- stable policy and rule identities;
- version, digest, lifecycle status, effective time, and predecessor;
- material-type and scope boundaries established by the accepted envelope and any explicit user exclusions or narrower choices;
- each rule's conditions, action, rationale, confidence requirements, exceptions, and precedence;
- evidence and Learning Eligibility Decisions supporting or contradicting each rule;
- authoring user or agent, Post-run Policy Review, evaluation, activation decision, and rollback link;
- downstream eligibility decisions made under that version.

The exact file/schema format is deferred. A profile name, prompt fragment, classifier checkpoint, or hidden database row alone does not satisfy this document contract.

## Post-run agent revision

After a production run, an AI agent may inspect eligible run evidence, review how the active policy behaved, and create or edit a Proposed Policy Revision. The revision must show:

- a semantic diff from the active version;
- the supporting and contradicting run/material evidence;
- the reason for each rule change;
- replay and evaluation results;
- the expected effect on future material;
- any authority, scope, or confidence change;
- a rollback target.

Historical and active versions are immutable; an agent edits a new proposed version. Authorship never grants activation authority.

## Accepted revision activation

These conditions govern Proposed Policy Revision activation independently of the already approved curation and derived-memory operating envelope. A derived preference inside that envelope is not a new eligibility-policy semantic rule; a proposed change to policy semantics, scope or authority remains subject to the conditions below.

A Proposed Policy Revision may activate automatically only when every condition below holds:

- it calibrates an existing stable rule rather than adding or deleting a semantic rule;
- it keeps the same approved material types, scopes, action, and precedence;
- every parameter remains inside a user-approved adjustment envelope and confidence floor;
- it does not weaken review, explicit override, audit, notification, or rollback safeguards;
- replay and semantic evaluation gates pass over affected historical and synthetic cases;
- the complete diff, evidence, evaluation, activation reason, and rollback target are logged;
- the user is notified and can immediately roll back or disable further automatic activation.

Explicit user activation is required for a new rule, material type or scope; an include/exclude/review action change; a precedence change; a lower confidence floor; a weakened safeguard; or any new authority. The system treats uncertainty about this classification as requiring user activation.

Every activation creates a new immutable active version and retains the predecessor. No agent can make an out-of-envelope revision eligible by editing the envelope itself.

See the [Learning Audit and Eligibility design](../../kick-in/13-learning-audit-and-eligibility.md) and [future feedback-interaction handoff](../../kick-in/16-policy-documents-and-feedback-ux-handoff.md).
