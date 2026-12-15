import { appendOnly } from './append-only.js';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { RuntimeExecutionConfig, DispatchTaskKind } from '../shared/runtime-execution-config.js';
import { canonicalJson } from './analysis/canonical.js';
import type { NativeWebSwitchChoice } from './provider/web-access.js';
import type { ConfiguredProviderBinding } from './launch-policy.js';
import { transact } from './analysis/run-state.js';
import type { BookBriefPin } from '../shared/protocol/book-brief.js';

export const TASK_LAUNCH_SCHEMA_SQL = {
  task_launch_snapshots: `CREATE TABLE task_launch_snapshots (
  client_command_id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL UNIQUE,
  book_id TEXT NOT NULL,
  task_kind TEXT NOT NULL CHECK(task_kind IN ('review-run', 'baseline-analysis', 'custom-analysis', 'writing', 'initial-evaluation', 'readers-report', 'evaluation-rewrite', 'scoped-ai-edit')),
  input_digest TEXT NOT NULL CHECK(length(input_digest) = 64),
  run_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK(length(sha256) = 64)
) STRICT`,
};
export const TASK_LAUNCH_TRIGGER_SQL: Readonly<Record<string, string>> = appendOnly({
  task_launch_snapshots: 'TASK_LAUNCH_IMMUTABLE',
});

export type LaunchTaskKind = DispatchTaskKind;
/** Beside a launch's own input when 改用 starts it (ADR 0110 §3). The request frames admit it from no caller. */
export interface SwitchedLaunch { readonly nativeWebSwitch?: NativeWebSwitchChoice }
export interface LaunchChoice {
  /** A command recorded before #1887 may carry 「已使用角色默认模型」, which its replay still says; no new choice gives way like that. */
  readonly notice?: string;
  readonly executionConfig: RuntimeExecutionConfig;
  readonly binding: ConfiguredProviderBinding | null;
}

export class TaskLaunchError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const digest = (value: string): string => createHash('sha256').update(value).digest('hex');

/** The command identity is instance-local. Resolve settings only for a new command, inside its write transaction. */
export function launchFromSnapshot(db: DatabaseSync, command: { clientCommandId: string; bookId: string; kind: LaunchTaskKind; input: SwitchedLaunch & Readonly<Record<string, unknown>> },
  resolve: () => LaunchChoice, create: (choice: LaunchChoice, snapshotId: string) => { runId: string; manuscript: unknown; bookBrief?: BookBriefPin; confirmedWithoutChapters?: string }): { runId: string; repeated: boolean; notice?: string } {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(command.clientCommandId)) {
    throw new TaskLaunchError('TASK_LAUNCH_COMMAND_INVALID', '任务启动标识无效。');
  }
  const inputDigest = digest(canonicalJson({ bookId: command.bookId, kind: command.kind, input: command.input }));
  return transact(db, () => {
    const existing = db.prepare('SELECT input_digest, run_id, canonical_json FROM task_launch_snapshots WHERE client_command_id = ?').get(command.clientCommandId);
    if (existing !== undefined) {
      if (existing.input_digest !== inputDigest) throw new TaskLaunchError('TASK_LAUNCH_COMMAND_CHANGED', '这次启动标识已用于另一项任务；请重新发起。');
      const notice = JSON.parse(String(existing.canonical_json)).notice;
      return { runId: String(existing.run_id), repeated: true, ...(typeof notice === 'string' ? { notice } : {}) };
    }
    const choice = resolve();
    const snapshotId = randomUUID();
    const created = create(choice, snapshotId);
    const createdAt = new Date().toISOString();
    const json = canonicalJson({ schema: 'ai7.task-launch-snapshot/1', snapshotId, clientCommandId: command.clientCommandId,
      bookId: command.bookId, kind: command.kind, inputDigest, ...choice, ...created, createdAt,
      ...(command.input.nativeWebSwitch === undefined ? {} : { nativeWebSwitch: command.input.nativeWebSwitch }) });
    db.prepare('INSERT INTO task_launch_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(command.clientCommandId, snapshotId, command.bookId, command.kind, inputDigest, created.runId, createdAt, json, digest(json));
    return { runId: created.runId, repeated: false, ...(choice.notice === undefined ? {} : { notice: choice.notice }) };
  });
}
