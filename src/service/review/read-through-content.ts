import type { DatabaseSync } from 'node:sqlite';
import type { ContentGap, EditorialContentGroupId, EditorialContentPin, ReadingMethod } from '../../shared/protocol/editorial-content.js';
import type { CoverageManifestProjection } from '../../shared/protocol.js';
import { canonicalJson, canonicalRecord, isRecord, parseCanonicalJson, requireAnalysis, sha256Hex } from '../analysis/canonical.js';
import { embeddedCatalogue, type ContentRule } from '../editorial-content/catalogue.js';
import { EditorialContentService } from '../editorial-content/service.js';

/** The built-in content the read-through carries: 人物说话, 揭示时机 and 事实取证 (Issue #1882). */
export const READ_THROUGH_CONTENT_GROUPS = ['K01', 'K03', 'K04'] as const satisfies readonly EditorialContentGroupId[];

/** What one launch froze: the exact pin, the method texts it opened, and everything that will not be checked, by name. */
export interface ReadThroughContent {
  readonly pin: EditorialContentPin;
  readonly methods: readonly ReadingMethod[];
  readonly gaps: readonly ContentGap[];
}

/**
 * Freeze the content for one Book at the start. The methods grant no tool, scope or recipient: they are texts of the pinned
 * versions, kept with the Run's own category snapshot, so a later change of the content moves no running task.
 */
export function freezeReadThroughContent(db: DatabaseSync, bookId: string): ReadThroughContent {
  const service = new EditorialContentService(db), pin = service.freeze(bookId);
  const wanted: ReadonlySet<string> = new Set(READ_THROUGH_CONTENT_GROUPS);
  const off = embeddedCatalogue().groups.filter((group) => wanted.has(group.groupId) && pin.groups.some((entry) => entry.groupId === group.groupId && entry.version === group.version))
    .flatMap((group) => group.rules.filter((rule) => pin.rulesOff.includes(rule.id))
      .map((rule): ContentGap => ({ code: 'DISABLED', groupId: group.groupId, ruleId: rule.id, message: `${rule.title}：已经停用，没有检查。` })));
  return { pin, methods: service.methods(pin, READ_THROUGH_CONTENT_GROUPS), gaps: [...pin.gaps.filter((gap) => gap.groupId === null || wanted.has(gap.groupId)), ...off] };
}

/** One pinned rule with exactly its pinned bytes, for a judgement made on the pinned manuscript revision; `null` when it did not run. */
export function pinnedContentRule(content: ReadThroughContent | null, groupId: EditorialContentGroupId, predicate: string): ContentRule | null {
  const entry = content?.pin.groups.find((group) => group.groupId === groupId);
  const group = entry === undefined ? undefined : embeddedCatalogue().groups.find((item) => item.groupId === groupId && item.version === entry.version && item.digest === entry.digest);
  const rule = group?.rules.find((item) => item.predicate === predicate);
  return rule === undefined || content!.pin.rulesOff.includes(rule.id) ? null : rule;
}

export function contentGapReason(content: ReadThroughContent | null, groupId: EditorialContentGroupId): string {
  return content?.gaps.find((gap) => gap.groupId === groupId)?.message ?? `${groupId}没有启用，这部分没有检查。`;
}

/**
 * The one content pin of a whole review, for every track and for 轻改 (Issue #1885) to open: frozen at the start in the Run's own
 * snapshot, beside the brief the same start pins, and never written again. It covers K01 to K05, whatever each consumer reads.
 * `null` means this Book has no such Run on that manuscript revision, or a Run that froze no content; a damaged record is refused.
 * Reading it grants nothing: each use still goes through `EditorialContentService` with this pin, which refuses what was withdrawn.
 */
export function pinnedEditorialContent(db: DatabaseSync, bookId: string, reviewRunId: string, manuscriptRevisionId: string): EditorialContentPin | null {
  const read = (row: Record<string, unknown>): Record<string, unknown> => {
    const value = parseCanonicalJson(String(row.canonical_json));
    requireAnalysis(isRecord(value) && canonicalRecord(value).digest === row.sha256, 'ANALYSIS_RECORD_INVALID', '审阅记录与摘要不一致。');
    return value;
  };
  const run = db.prepare('SELECT canonical_json, sha256 FROM review_runs WHERE review_run_id = ? AND book_id = ?').get(reviewRunId, bookId);
  if (run === undefined) return null;
  const { categories } = read(run) as { categories: readonly { entry: { readThrough?: { content?: ReadThroughContent | null } }; task: { taskIntentId: string } | null }[] };
  const member = categories.find((category) => category.entry.readThrough?.content != null);
  const pin = member?.entry.readThrough?.content?.pin;
  if (member?.task == null || pin === undefined) return null;
  const manifest = db.prepare("SELECT canonical_json, sha256 FROM analysis_plan_records WHERE task_intent_id = ? AND component = 'coverage-manifest' ORDER BY plan_version DESC LIMIT 1").get(member.task.taskIntentId);
  if (manifest === undefined || (read(manifest) as unknown as CoverageManifestProjection).manuscript.revisionId !== manuscriptRevisionId) return null;
  const { digest, ...body } = pin;
  requireAnalysis(digest === sha256Hex(canonicalJson(body)), 'EDITORIAL_CONTENT_PIN_INVALID', '任务记录的内容版本已损坏，请重新开始这项检查。');
  return pin;
}
