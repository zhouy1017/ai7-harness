# Issue tracker: GitHub

GitHub Issues own bounded work outcomes. The PRD lives at [AI7 V2 PRD](../prd/ai7-v2-prd.md); the [development plan](../development/development-plan.md) owns delivery order. [Orca dispatch](orca-dispatch.md) owns assignments, role permissions, handoff and integration.

## Work records

- Use authenticated Issue/PR tooling; prefer `--body-file` for multiline shell submissions.
- Reuse the slice's existing Issue. A new bounded follow-up links its predecessor; completed implementation is not reopened merely because an old checkpoint omitted it.
- Each work-ready body carries the [Change Brief](change-brief.md), dependencies, relevant design links and its current plan slot. Remove obsolete conflicting instructions from the active body; GitHub history retains them.
- Apply `ready-for-agent` when the brief is complete and actual dependencies have landed. Wave 1 opens with the governance and design integration on `dev` under [Orca dispatch](orca-dispatch.md). Do not require the former #1831 exit evidence or prior framework acceptance. Leave a complete brief awaiting a real dependency unlabelled. Use `needs-info` for missing facts and `ready-for-human` for unresolved Owner decisions. Resolve T0 ambiguity before dispatch.
- Record actual branch, workspace, PR and exact validation and merge evidence in the existing GitHub records. Apply [Orca dispatch](orca-dispatch.md) to current repairs and handoffs.
- The assigned coding agent updates implementation and test evidence under Orca dispatch. A slice merged into a wave is not yet implemented on dev. Issue closure and PROGRESS updates follow final integration. Record rule approval, implementation, observed verification, product repair and release separately.

## Pull requests as a triage surface

A PR represents a concrete change, not an incoming feature request. GitHub shares Issue and PR numbering; resolve an ambiguous `#N` before acting. Each PR links its Issue and states its target and integration status.
