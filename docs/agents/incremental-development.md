# Incremental development lifecycle

This is the default implementation loop under [Orca dispatch](orca-dispatch.md), subject to current Owner/session instructions: add one accepted outcome to the current system while preserving design intent, working behavior, and ownership boundaries.

## 1. Admit one bounded outcome

Work starts from one plan slice in the [development plan](../development/development-plan.md), one GitHub Issue carrying the one-page [Change Brief](./change-brief.md), one slice branch and pull request under [Orca dispatch](orca-dispatch.md). That rulebook owns assignments, handoff, review and integration. Product work states one user-visible outcome or one observed defect; documentation, dependency, and repository work states one exact decision or operational outcome. Layer-only activity ("rewrite the service", "port all tests", "clean the architecture") is not an outcome.

Before dispatch the Commander resolves design authority and action authorization. Business work also needs the [Gate 0 exit](orca-dispatch.md#gate-0-precondition-for-business-work); before it, only separate governance, counterexample, test-framework and tooling slices proceed. T0 ambiguity, an unaccepted dependency, or a missing Owner decision stays with the Commander or Owner. The assigned writer verifies the Issue, exact baseline and current branch ownership before editing.

## 2. Map the existing state narrowly

Locate the current owner module, seam, configuration, persisted record, and applicable Journey; inspect direct callers and the nearest boundary above and below; note reusable code, fixtures, and adapters; note contradictions with accepted ADRs or contexts; stop when an adequate seam is found. Start with `rg` and exact symbols. A whole-repository audit needs a concrete blocking question and its own scope.

## 3. Choose the earliest adequate change

Stop at the first safe option:

1. reuse current behavior, configuration, types, APIs, or composition;
2. extend the existing owner within its responsibility;
3. make the smallest behavior-preserving local refactor that exposes a seam;
4. use an accepted framework or dependency extension seam;
5. reuse a selected predecessor asset after provenance and sanitization are recorded;
6. add a new module only for a responsibility no current owner can truthfully hold;
7. add a dependency only for an identified capability gap under the exact-pin rules;
8. request replacement authorization.

Do not add a parallel store, ledger, agent loop, scheduler, policy authority, proposal path, editor authority, provider path, or UI state owner for convenience. Deepen an existing module when moving complexity behind its interface makes the system easier to change without widening the interface.

## 4. Replacement authorization

The Commander may authorize a bounded internal replacement through a revised Change Brief when user behavior, domain ownership, public interfaces, data meaning, authority, privacy and egress, and process boundaries stay unchanged. Judge replacement by cumulative intent, not Issue size. Changing a framework, the Primary Agent Harness or generic loop, the editor foundation, process topology, storage authority, a public API, the domain data model, platform scope, dependency strategy, the capability or credential boundary, a privacy rule, or outbound-data authority is Foundation Replacement and needs an Owner decision only when outside current scoped authorization; record applicable decisions alongside implementation. A replacement request states the exact seam, why extension cannot meet the outcome, preserved behavior, the cutover and rollback path, the obsolete path's deletion point, and the smallest vertical outcome that proves the new path. Big-bang rewrites need explicit Owner authorization.

## 5. Execute the bounded outcome (no defensive ceremony or test bloat)

Change only what the outcome requires. Preserve unrelated work in the worktree. Do not rename, move, generalize, format, or clean neighboring code opportunistically. Do not widen a public interface when behavior can stay behind it. One exact dependency pin changes at a time. Keep migrations forward, bounded, and reversible where the domain contract requires it.

**Anti-defensive development rules:**
- **No startup full-database JSON/hash scans:** Never iterate whole SQLite tables on `EditorialStore.open` or schema initialization to re-parse JSON or recompute SHA-256 digests over historical rows. Trust SQLite constraints and write-time validation.
- **No empty schema version bumps or external migration carriers:** Increment `LATEST_SCHEMA_VERSION` only when a SQL table/column/index definition actually changes, and test migrations through existing `database-replacement.test.ts` / `database-merge.test.ts` rather than inventing standalone external diagnostic carrier scripts.
- **No policy-version churn or clone-downgrade wrappers:** One wave changes policy bytes at most once when genuinely required. Never clone a newer policy JSON in memory to strip fields and masquerade as an older policy version, and never embed test-fixture SHA-256 inventories inside `development-ci` policy JSON files.
- **Test proportionality and behavior-only assertions:** Keep test additions proportional to production code changes. Assert user-visible and public-API behavior (`inspect*`, `prepare*`, `start*`), never internal SQLite `canonical_json`/`sha256` column dumps or artificial corruption created via `DROP TRIGGER` / manual `.jsonl` byte mutation. Keep each `it(...)` focused on one behavior (≤ 50 lines).

Treat the E2E Gate as a direct consumer: every implementation Issue records either `exact reuse — checked unchanged` or a `synchronized delta` that updates every affected runner, controller location, local `e2e:all` orchestration, hidden cross-Journey pin, and `.github/workflows/e2e.yml` projection in the same pull request. Never defer a required projection delta to a follow-up.

Hint Paths (including older `Allowed to change` lists) locate the initial owners; they are not an allowlist. Complete necessary upstream/downstream edits, E2E-runner changes and related compile/test repairs without stopping for re-scoping. Under [#1279](https://github.com/zhouy1017/ai7-harness/issues/1279), current Issue/Owner intent resolves historical ADR/UI wording conflicts; update the affected owners with the implementation. F-25 line-count growth does not block a feature or experience slice or require an unrelated extraction in that PR; Wave 23 Stage 4 W23-S9 owns the separate cleanup.

Escalate only a real unresolved outcome/dependency or action beyond current authorization, an ambiguous external result, or a protected-material/secret boundary. Continue independent authorized work while awaiting a decision.

## 6. Verify the outcome

Follow [CI and test boundaries](./ci-test-boundaries.md) for applicable checks, supported Journeys and guest execution, and recompute the brief's verification selection from the complete diff before each commit and PR. A change with no mapped test needs a new test or a wider run; it is not a pass. [Orca dispatch](orca-dispatch.md) owns validation of each slice candidate and the cumulative final candidate. Repair is required **only when E2E tests or CI tests fail**; mandatory cross-provider review is retired. Documentation-only work uses documentation checks; product checks stay provider-free.

Research answers one named blocking question; a spike is allowed only when the current seams cannot answer it and has a stated exit and deletion disposition. Issue-specific probes are deleted before integration; full-fidelity debug output stays under ignored `test-results/` and, for a guest run, in the runner's results directories outside every repository.

## 7. Return a finished unit

Record the outcome, planned versus actual change, owners reused or added, migration and authority impact, exact checks, their head/base and disclosed skips, cleanup and unresolved matters in the existing Issue/PR. [Orca dispatch](orca-dispatch.md) owns the assigned writer and serial slice/final integration. Report each state truthfully; a slice in a wave is not yet integrated into dev.

At completion run the scoped [document lifecycle](document-lifecycle.md) sweep. Keep payloads, secrets and protected material out of reports.

## Version iteration

Every release starts from the last integrated implementation, never a new bootstrap. Build it from independently accepted slices; keep incomplete work out of the release line rather than adding permanent flags or parallel implementations; change one dependency or Harness pin at a time with the prior pin as rollback; make data and schema migration explicit in the owning brief; a version number never authorizes destructive migration. The Initial v1.0.0 Development Milestone Boundary is the exact repository record defined by [ADR 0054](../adr/0054-defer-macos-evidence-until-after-initial-v1-0-0-development-milestone.md); the consolidated Windows and macOS re-entry is deferred with the macOS platform under [ADR 0097](../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md); `dev` to `main` promotion, tags, signing, notarization and releases keep their own authorizations, and [ADR 0093](../adr/0093-automate-nightly-packages-and-windows-version-tag-releases.md)'s automatic native nightly packaging and Windows publication follow the Windows nightly Gate.
