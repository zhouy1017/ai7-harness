# AI7 V2 UI/UX baseline handoff

Status: **frozen design reference as of `dev@4c50ce31b0f15ff2bfadd2af17fc914c317e0f22` under [ADR 0064](../adr/0064-reweight-repository-development-toward-value-first-delivery.md); design handoff, not implementation or validation evidence**

## Authority and provenance

- Root ADRs, `docs/domain/*/CONTEXT.md`, and root `GLOSSARY.md` own shared architecture, authority, and domain language. This package owns V2 presentation and interaction only.
- The normalized package comes from exact frozen source `design-doc@6895f02d2983865516d267809d8cdda77026f62c` through the Issue #20 allowlist. Git history preserves the earlier Issue #5, #8, and #12 design lineage; those old integration routes are complete and are not current work.
- ADR 0028 governs one AI7 product on Windows and macOS with shared outcomes and explicit native variation. ADR 0052 selects macOS 15+ on arm64, bundle `io.github.zhouy1017.ai7`, direct-download Developer ID-signed/hardened/notarized DMG, manual application replacement, per-user Application Support data with no silent fallback, and Keychain separation. It grants no packaging, signing-secret, notarization-upload or release action.
- Issue #86 normalization preserves the target baseline and records successor presentation for native DSH artifacts, Agent Workspace, covered analysis, Enrollment and Apply. It does not itself grant provider processing, external export, Public Release Permission, implementation, release, or promotion to `main`.
- [ADR 0076](../adr/0076-align-editor-facing-surfaces-to-the-owner-s-september-decisions.md) (2026-09-09) aligns the editor-facing surfaces to the Owner's design-session decisions — manuscript-first entry, marks, review, evaluation, knowledge base, findings center, external evidence retention — and names every clause it changes. The per-screen execution standard is [`editor-surfaces.md`](./editor-surfaces.md) (ADR 0077); there is no separate handoff document.
- [ADR 0077](../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md) (2026-09-09) adopts [`editor-surfaces.md`](./editor-surfaces.md) as the execution standard for every editor-facing surface, names the clauses the second half of the design session changed, and carries the backend alignment list the development plan draws from.
- [ADR 0078](../adr/0078-align-the-remaining-references-the-plan-and-the-tracker-to-the-editor-facing-specification.md) (2026-09-10) aligns the remaining references, the development plan and the tracker to the specification and names the clauses it re-reads or rewrites.
- [ADR 0077's amendment of 2026-12-14](../adr/0077-adopt-the-editor-facing-surface-specification-as-the-execution-standard.md) sets full review first, one review ledger, delivery views last, eight navigation items and the workbench trial.

## Package map

- [`README.md`](./README.md): accepted directions D-001–D-095 and the target-qualified presentation boundary.
- [`editor-surfaces.md`](./editor-surfaces.md): the execution standard for editor-facing surfaces — per screen the final form, states, wording, data, backend alignment and the Owner's dated decisions (ADR 0077).
- [`CONTEXT.md`](./CONTEXT.md) and [`GLOSSARY.md`](./GLOSSARY.md): package-local presentation language and bilingual routing.
- [`requirements.md`](./requirements.md): the V2 UI/UX requirements by stable ID.
- [`information-architecture.md`](./information-architecture.md), [`interaction-spec.md`](./interaction-spec.md), and [`visual-direction.md`](./visual-direction.md): the Book-anchored workbench, interaction contract, and AI7-owned visual language.
- [`journeys.md`](./journeys.md): J-01–J-16 design journeys. A journey design is not evidence that its branches are implemented.
- [`migration-from-v1.md`](./migration-from-v1.md): exact retain/reshape/drop provenance; the excluded V1 UI tree is not a baseline.
- [`DECISION-QUEUE.md`](./DECISION-QUEUE.md) and [`MISSING-DESIGN-DECISION-MAP.md`](./MISSING-DESIGN-DECISION-MAP.md): closed interview/delta decisions and resolved omissions.
- [`adr/`](./adr/): seventeen accepted UI/UX ADRs for hard-to-reverse presentation boundaries; ADRs 0015–0017 are the Issue #86 successor set.

## Retained invariants

The package defines one Chinese-first professional publishing workbench anchored by Book and Manuscript. It covers bounded long-manuscript navigation/editing, an explicitly Book-bound DSH-composed Agent Workspace, native artifact acquisition/validation/scoped enablement/update/rollback, Task/Plan review, foreground/default-rule/background-Enrollment authority, targeted retrieval and coverage-aware Result Sets, parallel Run controls, clarification, manuscript-anchored Proposals, exact single-use AI7 Apply/receipt, evidence work, Milestone/Publication Versions, recovery/offline/learning/audit, role-first Model Service setup, platform-native work, detached manuscript-window transfer and wait-by-default answer delivery.

Artifact discovery/acquisition/validation/install/scoped enablement, Artifact Update Rule, Default Execution Rule, Background Analysis Enrollment, Run Authorization, Proposal Decision, Review Decision, Effect Approval/Receipt, AI7 Apply, Signoff Record, Milestone Version, Publication Version and Public Release Permission remain distinct. Retrieval candidates, Coverage Manifest/Result Set, Reference Integrity, Claim Support and Factual Verification remain distinct. Model, Harness, tool, Session, feedback or metric success is never business proof.

## Current implementation route

Interface work starts from [`editor-surfaces.md`](./editor-surfaces.md) §13 and §14, approved by the Owner on 2026-12-14 and not implemented in 0.7.9:

- A new manuscript gets one full review first. **Do not build a purpose choice at the start of work**: no 初审 / 精编 / 核红 selector in import, the brief, the start surface or a reminder. Those three are delivery views chosen after the review ledger is complete.
- The stage field of the five-field brief is background only and never reduces the required checks.
- The sidebar target is eight items with all 18 present destinations reachable; the two Book groups elsewhere in this package describe 0.7.9.
- The component trial is limited to the new review workbench, can be withdrawn to native DOM, and leaves the manuscript text to ProseMirror.

Provider and export policy selection belongs to the [policy index](../policies/README.md); this package selects none.

Implementation status lives only in root `PROGRESS.md` and `docs/development/e2e-journeys.md` under ADR 0064; this package claims no implementation.

## Action boundary

Commander remains the sole integrator and external-action authority. This handoff creates no code, prototype, Figma artifact, dependency, provider call, export Effect, test gate, publication, release, or `main` promotion authority. Use the active Issue and Change Brief for exact action permission.
