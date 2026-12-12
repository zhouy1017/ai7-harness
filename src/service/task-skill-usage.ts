import type { DatabaseSync } from 'node:sqlite';
import type { TaskPlanProjection, TaskWorkProjection } from '../shared/protocol/task-plan.js';
import type { TaskSkillUsage } from '../shared/protocol/task-skill-usage.js';
import { readTaskSkillUsage } from './analysis/unit-skills.js';

const MAX_BYTES = 8192;
const safeLabel = (text: string) => /^[\p{L}\p{M}\p{N} ().·_—-]{1,120}$/u.test(text) &&
  !/(?:[a-f\d]{32}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}|\.key\.txt|^sk-)/iu.test(text) && text.trim() === text && text !== '.' && text !== '..';

type Entry = TaskSkillUsage['entries'][number];

/** Keep each identity before allocating space to whole file labels. Only the drawer is shortened. */
export function taskSkillDisplay(records: readonly Entry[]): TaskSkillUsage | undefined {
  if (!records.length) return undefined;
  const entries: (Omit<Entry, 'files'> & { files: string[] })[] = [];
  const pending: { files: string[]; paths: readonly string[] }[] = [];
  let remaining = MAX_BYTES - Buffer.byteLength(JSON.stringify({ entries, truncated: false }));
  let truncated = false;
  for (const { runOrdinal, categoryLabel, name, version, files: paths } of records) {
    if (!safeLabel(name)) { truncated = true; continue; }
    const label = categoryLabel !== null && safeLabel(categoryLabel) ? categoryLabel : null;
    if (label !== categoryLabel) truncated = true;
    const files: string[] = [];
    const entry = { runOrdinal, categoryLabel: label, name, version, files };
    const bytes = Buffer.byteLength(JSON.stringify(entry)) + (entries.length ? 1 : 0);
    if (bytes > remaining) { truncated = true; continue; }
    entries.push(entry);
    pending.push({ files, paths });
    remaining -= bytes;
  }
  for (const { files, paths } of pending) for (const path of paths) {
    const bytes = Buffer.byteLength(JSON.stringify(path)) + (files.length ? 1 : 0);
    if (bytes > remaining || !path.split('/').every(safeLabel)) { truncated = true; continue; }
    files.push(path);
    remaining -= bytes;
  }
  return { entries, truncated };
}

/** A drawer read only. Keep history independent of the current grant and current revision. */
export function withTaskSkillUsage(db: DatabaseSync, plan: Pick<TaskPlanProjection, 'bookId' | 'ref' | 'kind'>,
  work: TaskWorkProjection | null): TaskWorkProjection | null {
  if (!work?.finished || !plan.ref || (plan.kind !== 'baseline-analysis' && plan.kind !== 'review-run')) return work;
  const categories = plan.kind === 'baseline-analysis' ? [{ task: plan.ref, label: null }] :
    db.prepare("SELECT json_extract(c.value, '$.task.taskIntentId') task, json_extract(c.value, '$.entry.label') label " +
      "FROM review_runs rr, json_each(rr.canonical_json, '$.categories') c WHERE rr.review_run_id=? AND rr.book_id=? ORDER BY c.key").all(plan.ref, plan.bookId);
  const runs = db.prepare('SELECT r.run_record_id FROM analysis_run_records r JOIN analysis_task_intents t USING(task_intent_id) ' +
    'WHERE t.task_intent_id=? AND t.book_id=? ORDER BY r.rowid');
  const revision = db.prepare("SELECT ordinal, json_extract(canonical_json, '$.name') name FROM imported_skill_revisions WHERE revision_id=? AND skill_id=?");
  const records: Entry[] = [];
  for (const category of categories) {
    if (typeof category.task !== 'string') continue;
    for (const [index, run] of runs.all(category.task, plan.bookId).entries()) {
      const grouped = new Map<string, { skillId: string; paths: Set<string> }>();
      for (const { skillId, revisionId, files } of readTaskSkillUsage(db, String(run.run_record_id), plan.bookId)) {
        const group = grouped.get(revisionId) ?? { skillId, paths: new Set<string>() };
        for (const { path } of files) group.paths.add(path);
        grouped.set(revisionId, group);
      }
      for (const [revisionId, { skillId, paths }] of grouped) {
        const row = revision.get(revisionId, skillId);
        records.push({ runOrdinal: index + 1, categoryLabel: typeof category.label === 'string' ? category.label : null,
          name: typeof row?.name === 'string' ? row.name : '', version: Number(row?.ordinal), files: [...paths] });
      }
    }
  }
  const skillUsage = taskSkillDisplay(records);
  return skillUsage ? { ...work, finished: { ...work.finished, skillUsage } } : work;
}
