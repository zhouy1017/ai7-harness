# Learning Eligibility Policy

**Accepted design.** [ADR 0109](../adr/0109-learn-editorial-memory-in-the-background.md) governs intake, synthesis and activation. [ADR 0115](../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md) owns the order between rules and the rework event. This document grants no new source, recipient or permission and installs no [runtime policy selector](README.md).

## Rule precedence

[ADR 0115](../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md) decides which rule governs a place. [ADR 0116](../adr/0116-confirm-author-and-editor-identity-across-books.md) decides when a rule about an author or editor may be used at all. This section owns only what a request carries.

- A 本处决定 takes effect immediately within its confirmed range and can be undone even with learning off. It is enforceable without becoming learned memory.
- Reserve places for the 本处决定 and the explicit 本书例外 before ranking ordinary preferences. No number of House rules can displace either ([#1863](https://github.com/zhouy1017/ai7-harness/issues/1863)).
- Carry at most **20 whole memories per request** across editor-authored and automatic entries. This limits neither the words of a memory nor the library. Pin the versions actually carried and show omissions with their reasons.
- Enforce **all** applicable hard constraints locally, whether or not they fit into the request.
- Under context, frame or cost pressure drop optional memories first. If essential instructions still do not fit, split safely or stop the affected work. Never truncate a rule or send unconstrained work. A refusal sends nothing.

Check the real task snapshot and the resulting action with 19, 20 and 21 relevant House rules, both protections together and a change of Book.

## Current authority boundary

Rule numbers are stable identities. A replacement retains its number.

1. Disclose the default local intake, possible future cross-Book influence, global off switch and Book, material and scope exclusions. Admit only eligible finding dialogue and decisions, proposal decisions, manual edits, admitted Word revisions and explicit instructions or supervision under ADR 0109.
2. Record the actual admission basis and provenance. Never fabricate consent. Collect reasons supplied in normal work without prompting for reasons or scope. A rejection alone implies no style preference.
3. Explicit exclusions and narrower choices take effect immediately. Ordinary chat, Editor Notes, internal remarks, `internalAnalysis`, author objections and unauthorized material stay out.
4. Hold ambiguous, conflicting or insufficiently supported inferences for review. Rework on a review finding is admitted under [ADR 0115 §5](../adr/0115-arbitrate-rules-in-six-layers-and-learn-from-rework.md#5-learning-from-rework). New judgment and negotiation sources remain local business records until their closed source contract, disclosure and learning grant cover them.
5. Keep rationale, confidence, rule version, exact source and decision revisions, attribution and Learning Lineage. Link eligible rework as the one event of ADR 0115 §5.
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

Count a finding across all turns, revisions and repeated expressions once. Count a Word import batch at most once. Replays, repeated clicks, bulk hiding and reimports add nothing. Manual edits and Word pairs need attributable evidence before counting as observations. They imply no approval. Acceptance prompted by a memory cannot reinforce it. A comparison between two models is no learning source.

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
