---
status: accepted
date: 2026-12-18
deciders: Owner
amends: ADRs 0022, 0024 and 0097 for the 0.9 development line and later
---

# 0117 · Repair 0.8.x and validate Tauri first for 0.9

## Decision

Keep the current Windows, Electron and TypeScript implementation through 0.8.x. Repair the audited behavior first. See [#1985](https://github.com/zhouy1017/ai7-harness/issues/1985) and the [development plan](../development/development-plan.md#current-order). No 0.9 runtime enters this repair series.

From the first 0.9 development tree onward, Rust is the sole back end. The desktop client talks to a separate, bundled Rust App Server over a private versioned channel. That process owns storage, migration, credentials, authorization, execution, recovery and durable writes. No TypeScript service source, compiled copy, development harness, test invocation, fallback or download survives in 0.9. Retain historical Git commits. The 0.8 line supplies static synthetic or admitted examples, expected results and hashes. Never require old service code to open old Books.

The Owner resumes macOS for **0.9** under [ADR 0097](0097-defer-the-macos-platform-indefinitely-and-deliver-windows-only.md). Restore native platform tests, packaging and distribution preparation for the same version on both platforms. Start from Windows x64 installer and portable ZIP and the [macOS arm64 profile](0052-select-the-macos-v1-distribution-and-data-location-profile.md). Re-establish paired evidence on actual builds. Signing, release and promotion require separate authority.

## R0 first

Use the real editor, a disposable sample Book and an independent Rust service in a packaged Tauri prototype. Keep TypeScript on the Web front end and in its tooling. The Rust desktop host exposes only approved commands and events. Record native OS, WebView, exact source, package, steps, observed results and failures for each applicable platform in [#1986](https://github.com/zhouy1017/ai7-harness/issues/1986).

1. Commit and cancel Chinese composition while a save acknowledgment arrives. Check repeated quotations, paste, annotation offsets and undo after reopening.
2. Exercise long documents at 1024×720, 1440×900, 1920×1080 and high DPI. Preserve focus, navigation and reading position. Set latency and memory budgets from comparable baselines before judging the trial.
3. Check fonts, printing, PDF pagination, file dialogs, cancellation, permissions, clipboard and platform shortcuts.
4. Refuse unauthorized commands, a missing or mismatched service and duplicate writes after a lost acknowledgment. Preserve pending input.
5. Test clean installation, offline Windows runtime recovery, moving the ZIP and opening a signed, notarized DMG with the bundled service on a real Mac.
6. Repeat the core flow on both systems with automation and manual IME and print checks. Keep test drivers and fault injection out of production.

**Passing all six adopts Tauri.** Missing evidence is pending. Repair failures and repeat the affected cases. If blocked, return the evidence and alternative cost to the Owner. Do not switch to Electron automatically. Neither the Rust decision nor the platform pair depends on this choice.

## After adoption

R1 establishes process isolation and old report reads. R2 covers editing, import, backups and interruption recovery. R3 covers review, authorization and cancellation. R4 reconciles all 438 baseline operation declarations, subsequent changes, background work and desktop privileges. R5 repeats the trial and editor workflows on all three final packages at one revision, including Windows–Mac backup round trips. Do not ship one platform ahead of the other or equate an architecture decision with passing evidence.
