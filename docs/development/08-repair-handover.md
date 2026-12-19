# 0.8.2 Alpha repair handover

The starting point for [#1985](https://github.com/zhouy1017/ai7-harness/issues/1985) is Windows 0.8.1 Alpha at `3cca32be5ab30a8cdb95d649ac7bd158cf772cfe`. [#2005](https://github.com/zhouy1017/ai7-harness/issues/2005) retains the original editor trial numbers. A successful development run gives no permission to tag or publish.

## What to preserve

| Input | Expected result | Evidence owner |
| --- | --- | --- |
| A Data Version 2, revision 120 store inherited via 0.7.0, 0.7.3 and 0.7.9 | Open at revision 125 with 8 findings. The existing report has SHA-256 `f4d2b0ce36dc574e788ca4162b34acccadb12365bf6e0bbd2a2c231f12e5e9ca` before and after reading. | [#1988](https://github.com/zhouy1017/ai7-harness/issues/1988), measured on a disposable admitted copy at `3a83ca72a6ea925a8bbf232f42ae979d109d0a2f` |
| Native 0.7.9, Data Version 2, revision 120, 9 findings, no saved report | Keep all 9. Opening the record must leave the report absent. In both cases compare the ordered canonical rows of reports, plans, authorizations, attempts, run states, task outcomes and result revisions. | [#2004](https://github.com/zhouy1017/ai7-harness/pull/2004) |
| An interrupted upgrade or failed backup, a repeated package merge with missing book preferences | Keep a recoverable original. Match the original package before restoring missing choices once. Preserve house defaults. | [Storage](../../tests/service/database-merge.test.ts) and [replacement](../../tests/service/database-replacement.test.ts) |
| A valid old report with an unavailable execution contract, or a corrupt report | Open the former read-only. Isolate the latter and offer a recovery route. Neither condition grants dispatch. Local checks through version 5 remain historical inputs. Version 6 excludes homophone guesses. | [#1993](https://github.com/zhouy1017/ai7-harness/issues/1993) and [#1997](https://github.com/zhouy1017/ai7-harness/issues/1997) |
| Six settled categories with a cross-unit answer still unconfirmed | Withhold relaunch until reconciled. Editing invalidates the old no-chapter confirmation. Use the task's own model choice without changing Settings. | [Comprehensive launch](../../tests/service/comprehensive-start.test.ts) |
| Full review with 640 synthetic annotations in the same book, or evaluation with 320 in another | Read all pages and the same saved report in either order. Counts are test parameters. The original abnormal service exit remains unexplained. | [Combined reads](../../tests/support/dense-report-reads.ts) and [#2017](https://github.com/zhouy1017/ai7-harness/issues/2017) |
| A service interruption while the editor has unsaved text | Indicate stale results, keep the editor's recovery actions reachable and refuse writes or automatic retries based on stale data. | [J-03](../../e2e/run-j03.mjs) |

## Operation inventory

The type checker's expanded `ServiceOperationMap` has 438 distinct operation names on both sides of protocol 213 → 214. Matching names alone cannot prove wire compatibility. Use the names, the input and output shapes and the refusal cases when reconciling [#1986](https://github.com/zhouy1017/ai7-harness/issues/1986). Keep the original revision for every result and bind later edits and retry permissions independently.

- Storage and import carry backup, repair, chapter-choice and scope information. Match each book and revision before applying a choice.
- Historical reads, editorial content, reviews and procedures carry recovery, inherited settings and selection information. Verify each review request at the service boundary. Unknown fields stay invalid.
- Task plans, attention and overview carry in-flight counts, timing, cancellation and model choices. Treat missing usage as unknown. Completed call details require developer mode.

[ADR 0117](../adr/0117-repair-08-and-validate-tauri-for-09.md) requires static inputs for the Rust successor. The TypeScript paths above identify where the expectations were established on 0.8. They add no runtime or test dependency to 0.9. Windows and macOS must each pass R0 before adopting Tauri. No platform trial or distribution qualification is claimed here.
