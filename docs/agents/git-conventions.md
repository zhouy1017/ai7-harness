# Git conventions

[Development lines](development-lines.md) owns line roles. [Orca dispatch](orca-dispatch.md) owns branch assignment, writer handoff, role permissions, PR release and wave integration. These rules govern Git formatting, validation references and release boundaries.

## Branches

Protected `dev` and `main` require PRs and prohibit direct pushes in ordinary work. Use the session-assigned target and slice names. Orca dispatch names are defaults. A slice targets its wave and final development integration targets `dev`. The [Change Brief](change-brief.md) fixes the bounded outcome and hint paths. See [Development lines](development-lines.md#promotion-boundary) for the separately authorized history join and stable fast-forward after cutover.

## Commits

Use Conventional Commits: `type(scope): subject`.

| Type | Use |
| --- | --- |
| `feat` | User-visible capability |
| `fix` | Corrected behavior |
| `docs` | Documentation or design |
| `refactor` | Behavior-preserving change |
| `test` | Tests |
| `build` | Dependencies, pins or packaging |
| `ci` | Workflow |
| `chore` | Other maintenance |

Use an imperative lowercase subject, no trailing period, under 72 characters. Explain the reason in the body; name implemented decisions and meaningful tradeoffs.

Use truthful tool attribution for agent-authored commits. A Codex session may use `Co-authored-by: OpenAI Codex <codex@openai.com>`; a Claude Code session may use `Co-Authored-By: Claude <noreply@anthropic.com>`. Actual subscription channel, model and effort belong in the assigned task/Issue/PR records, not in a trailer claiming runtime-model verification.

## Pull requests and evidence

- Title describes the resulting change; body links the Issue and includes [Change closure](change-brief.md#pull-request-closure).
- Use Draft when useful for unfinished authoring or repair; session instructions and applicable verification determine readiness. [Orca dispatch](orca-dispatch.md) defines who can mark a PR Ready and who can merge it.
- Record checks at the final candidate's exact head and target base; changes invalidate evidence according to that rulebook.
- [CI and test boundaries](ci-test-boundaries.md) owns the applicable Local Verification Ladder, Journey admission, guest execution and provider-free hosted Gate. Documentation-only work uses the applicable documentation checks.
- [ADR 0058](../adr/0058-remove-actions-usage-observation-from-development-gating.md) excludes Actions usage, billing, balances and estimates from development gating. Read check conclusions needed for validation, not usage views.
- Existing workflow behavior is a runtime fact, not role authorization. The rulebook's runtime/CI readiness task owns adaptation to wave branches and released final candidates.

Use squash merges for ordinary slices and final integration. The PR body carries the outcome and validation. A squash cannot produce the required two-parent history join or preserve the tagged SHA during promotion. A green check grants neither publication nor `main` promotion authority.

## Branch and workspace retirement

After merge or abandonment, record the final commit and preserve needed work before retirement. Use Orca's documented managed-workspace lifecycle; do not replace it with raw worktree deletion. GitHub branch deletion and local workspace retirement are separate operations: verify both rather than assuming a merge command removed a checked-out branch. An abandoned branch's closing record retains its tip for Git recovery.

Run the scoped [document lifecycle](document-lifecycle.md) sweep at completion. Obsolete conflicting instructions are removed from the current tree; Git preserves history.

## Tags and releases

Reserve `vX.Y.Z` and `vX.Y.Z-rc.N` for the exact root `package.json` version at the tagged commit. [ADR 0098](../adr/0098-adopt-one-x-y-z-version-across-releases-and-internal-management.md) and [Versioning](../development/versioning.md) own increments and identity. [ADR 0093](../adr/0093-automate-nightly-packages-and-windows-version-tag-releases.md) retains automatic Windows packaging after the final full Gate. [Releasing](../development/releasing.md#current-controls) distinguishes existing automation from the accepted [ADR 0112](../adr/0112-verify-both-windows-packages-before-tagging-and-promote-the-published-commit.md) rules pending [Gate 0 cutover](../development/releasing.md#gate-0-cutover).

After cutover, require both original packages to pass before any tag. Preflight the stable fast-forward before tagging. Obtain separate exact tag and publication grants. Only the bound creation push may publish. Never reconcile an early tag or select a later batch. Stable versions produce normal Releases and RCs produce prereleases. Disclose unsigned Windows status for both. Only a verified, published stable release can seek a separate [promotion](development-lines.md#stable-promotion) to the same commit. Changing protection, joining histories, moving tags and signing each require their own scope.

The Initial v1.0.0 Development Milestone Boundary remains the exact record defined by [ADR 0054](../adr/0054-defer-macos-evidence-until-after-initial-v1-0-0-development-milestone.md). [ADR 0097](../adr/0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md) defers macOS verification, packaging, notarization, publication and re-entry until explicit Owner resumption. Earlier PRs receive no retrospective evidence. No additional hosted Gate is created.

## Protected material and fixtures

[AGENTS](../../AGENTS.md#protected-material) and [project constraints](project-constraints.md) own manuscript and credential boundaries. Owner admission under [ADR 0043](../adr/0043-allow-public-samplebooks-in-repository-and-ci.md) is required for exact-root Public SampleBooks; location or an ignore exception alone grants nothing.

Necessary development calls and cache reuse follow [ADR 0089](../adr/0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md) and [ADR 0067](../adr/0067-authorize-the-opencode-go-development-credential-with-live-once-testing.md). Raw Provider payloads remain outside Git. Repository fixture admission follows [ADR 0044](../adr/0044-use-sample1-as-compatibility-and-recording-baseline.md) and the applicable generation/review procedure; development authorization is not fixture, learning, export, publication or release authority.
