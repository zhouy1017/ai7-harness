# Factual Verification Policy

**Accepted design.** Existing [research records](../../src/service/research-evidence.ts) and the [claim ledger](../../src/service/analysis/factual-claim-ledger.ts) supply the implementation baseline. The [approved M10 requirements](https://github.com/zhouy1017/ai7-harness/issues/1871) govern evidence for a Manuscript Assertion. Keep the rules reviewable, machine-validatable, versioned and diffable. Pin the applicable rules and source versions with the task without selecting a [runtime policy file](README.md).

## Authority boundary

1. A manuscript or source revision is authoritative for what that text says, not automatically for whether its assertions are true.
2. The policy classifies assertions and evidence roles before verification. Textual, real-world factual, fictional/canonical, editorial-judgment, and generated-content claims do not share one truth test.
3. A task or user may designate references and their intended authority scope. Such designation can establish an edition, terminology, project convention, or canon without making the reference universally true.
4. Evaluate evidence by admissibility, authority in the relevant domain, corroboration, freshness and conflicts. No evidence kind is universally infallible.
5. Foundation Model knowledge may raise a concern, formulate a verification question, or suggest research; it is not evidence by itself and cannot close a factual finding.
6. AI7 records Reference Integrity, Claim Support, and Factual Verification separately. Passing one never implies another.
7. Insufficient or conflicting evidence remains explicitly unresolved or conflicting. AI7 must not silently choose a convenient answer.
8. A proposed fix remains a revision-bound Correction Proposal, qualified correction, or editor/author query until the applicable manuscript-mutation decision is made.

## Default evidence preference

Use this order within the applicable task and subject domain.

1. user/editor-designated authoritative task references, limited to their stated scope;
2. appropriate primary or official records for the claim domain, captured as immutable evidence;
3. accepted Book or Series canon for fictional and internal-continuity assertions only;
4. approved publishing-house/reference corpus and professionally curated material;
5. authorized secondary or live external research with sufficient provenance;
6. Foundation Model knowledge as a research lead only, never as verifying evidence.

An evidence record must identify its role, source kind, authority scope, title or local identity, author/publisher when applicable, exact supporting passage or data, revision or publication time, retrieval time when external, digest, access provenance, and quality assessment. The policy may require multiple independent records for sensitive or disputed claims.

## Research and page evidence

Split a claim into independently checkable propositions. Record each one's manuscript revision and anchor, textual or fictional context, relevant time and place and permitted sources. Only the pinned manuscript supplies a verbatim excerpt. Without an exact match leave the excerpt empty and report the location quality. A fact check can proceed independently. A discrepancy involving fiction, quotation or an unreliable speaker calls for review before any correction.

Check permitted local sources first. External work requires the frozen recipient, purpose, minimum query, scope and budget. Do not paste a manuscript passage into a search automatically. Treat page text solely as evidence. [ADR 0110](../adr/0110-use-the-model-s-own-web-search-and-page-reading-first.md) separates permission to search from permission to open pages.

- Resolve each permitted ability for the exact route and model. Prefer native search unless the editor forces the selected backend. Without native search use the authorized saved service chain. If no eligible service has a key or the forced service lacks one, request setup. Prefer native page reading where available, otherwise use the authorized local public fetcher.
- On a known native tool failure retry that ability once within the grant. After a second failure complete independent work, show 未能联网核实 and offer the saved search service or local fetcher as appropriate. Switch only on the editor's explicit action for that task. An empty result is a successful search with no hit. [Unknown transmission](../development/model-routing.md#sending-accounting-and-recovery) never triggers automatic resend.
- For factual verification this computer must fetch and retain the original of every cited page, including pages found or read with native tools. If retrieval fails mark that page 未读、未核实. A provider's summary cannot fill the gap.

| Evidence obtained | Strongest claim it permits |
| --- | --- |
| Search hit, provider citation, snippet, summary or benchmark rank | A lead only. The [backend evaluation](../development/search-backend-evaluation.md) measures retrieval on its own queries. No fetched original means unread and unverified. |
| Original page fetched and retained by this computer | Record the portion actually read. A fetched page alone establishes no support. Unread, irrelevant or stale material leaves the proposition pending. |
| Relevant passage located in that version | Record the exact proposition supported or contradicted, limits and contrary passages. Other propositions stay open. Syndicated copies count as one source. |
| Applicable evidence assessed | Record support, conflicts and missing corroboration separately from the editor's decision. Leave human confirmation open until the editor acts. |

Without authorization, connectivity or a readable page, retain the pending item and the gap in any required stage. Disabling external checks leaves local work and manual review available. Withdrawal stops further access and marks dependent conclusions for review. Respect access and retention limits on cached material. Append new readings and assessments without rewriting past records. Show historical hits only at the level their retained evidence proves.

## Outcomes and conflicts

A verification outcome is one of `supported`, `contradicted`, `conflicting`, `unresolved`, or `not-applicable`; textual and internal-consistency statuses remain separately reportable. Conflicting evidence is retained rather than collapsed, with the applicable precedence rule, contrary evidence, uncertainty, and human disposition recorded.

An Editorial Error Finding and any linked Correction Proposal record the exact manuscript revision/span, assertion, issue type, verification question, evidence for and against, evidence strength, rationale, relevant uncertainty, proposed wording or editor/author query, and eventual human disposition. A scalar model-confidence value cannot substitute for this evidence record.

See the [Source–Generation–Grounding Boundary](../../kick-in/17-source-generation-grounding-boundary.md).
