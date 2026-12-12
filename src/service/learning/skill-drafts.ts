import type { BackgroundLearningMemoryVersion as Memory } from '../../shared/protocol/learning.js';
import type { EditorialLearningStoreHost as Host } from '../house-review-preference.js';
import { isSkillFile, requireSkill } from '../imported-skills.js';
import { reviewCategoryEntry } from '../review/category-configuration.js';
import { SkillAuthoring, type SkillDraft } from '../skill-authoring.js';
import { BackgroundLearning } from './background-operations.js';
import { readBackgroundMemoryVersion } from './background-memory.js';
import { BACKGROUND_LEARNING } from './configuration.js';
import type { CurationRun } from './curation.js';
import { assess, evidenceFor, frozen, safeMemory, sameSubject } from './governance.js';

// Only read active House heads. An obsolete version must never substitute for a withdrawn one.
function candidates(host: Host, itemId: string | null, runId: string | null) {
  const rows = host.authority.prepare(`SELECT version_id FROM background_memory_versions m
    WHERE operational_scope='ordinary-production' AND book_id IS NULL AND origin='automatic' AND state='active'
    AND (? IS NULL OR item_id=?) AND (? IS NULL OR synthesis_run_id=?)
    AND NOT EXISTS (SELECT 1 FROM background_memory_versions n WHERE n.item_id=m.item_id AND n.ordinal>m.ordinal)
    ORDER BY item_id`).all(itemId, itemId, runId, runId);
  return rows.map(row => readBackgroundMemoryVersion(host.authority, String(row.version_id))!);
}

// The approval path has no permanent Book ceiling. Even a disabled revision can later be granted to all Books.
function authorized(host: Host) {
  if (host.replacementFrozen() || !host.memoryFacade().learningControls().enabled) return null;
  const current = new BackgroundLearning(host).current();
  if (!current || !BACKGROUND_LEARNING.synthesisPolicies.includes(current.grant.policy.providerProcessingVersion)) return null;
  const { budget } = current.grant;
  const use = host.baselineAnalysis.curationBudgetUse(current.entryId);
  return use.passesUsed <= budget.maxPasses && use.reservedTokens <= budget.totalTokens ? current.entryId : null;
}

function eligible(host: Host, m: Memory, entryId: string): boolean {
  if (m.scope.kind !== 'house' || m.origin !== 'automatic' || m.state !== 'active' || !m.synthesisRunId ||
    !reviewCategoryEntry(m.editorialDimension)) return false;
  // A switch cycle invalidates the old pass even if the new grant has identical settings.
  const completed = host.authority.prepare(`SELECT 1 FROM analysis_task_outcomes o
    JOIN analysis_run_records r USING(run_record_id) JOIN analysis_run_authorizations a USING(authorization_id)
    WHERE o.run_record_id=? AND o.classification='completed' AND a.origin='enabled-learning'
    AND json_extract(a.canonical_json,'$.startWhen')='idle' AND json_extract(a.canonical_json,'$.controlEntryId')=?`)
    .get(m.synthesisRunId, entryId);
  if (!completed) return false;
  const entries = evidenceFor(host, m, m.evidence, m.itemId);
  return entries.length === m.evidence.length && assess(m.scope, entries, m.basis).state === 'active' &&
    entries.every(e => !frozen(host, m, e.source.event.bookId)) && safeMemory(host, m);
}

function related(a: Memory, b: Memory) {
  return a.editorialDimension === b.editorialDimension && !sameSubject(a, b) &&
    a.conditions.some(condition => b.conditions.includes(condition)) &&
    !a.evidence.some(left => b.evidence.some(right => right.eventKey === left.eventKey));
}

/** Use the freshly previewed head inside the same transaction as explicit confirmation. */
export function requireCurrentSkillMemories(host: Host, draft: SkillDraft): void {
  if (!draft.memories.length) return;
  const entryId = authorized(host);
  const pair = draft.memories.map(ref => candidates(host, ref.memoryId, null)
    .find(m => m.itemId === ref.memoryId && m.ordinal === ref.version));
  const [a, b] = pair;
  requireSkill(entryId && pair.length === 2 && a && b && related(a, b) &&
    eligible(host, a, entryId) && eligible(host, b, entryId),
  'SKILL_DRAFT_STALE', '学习授权或经验来源已变化，这份草稿暂时不能保存。你可以保留或放弃草稿。');
}

function method(pair: readonly Memory[], label: string) {
  const checks = pair.map((m, i) => [
    `### ${i + 1}. 核对适用条件`,
    `适用条件：${m.conditions.join('、')}。`,
    `例外：${m.exceptions.length ? m.exceptions.join('、') : '没有列明的例外，边界不清时留给编辑判断'}。`,
    `仅在条件满足且不属于例外时检查：${m.rule}`,
  ].join('\n'));
  return [`## 本社审阅经验 · ${label}`, '先定位与审阅目标有关的段落。逐项判断，跳过不适用的检查。', ...checks,
    '## 复核与交付', '对照上下文复核原意。合并重复建议，逐处说明依据与修改理由。遇到冲突时保留原文并注明疑点。'].join('\n\n');
}

function proposal(author: SkillAuthoring, pair: readonly Memory[]) {
  const dimension = pair[0]!.editorialDimension;
  const label = reviewCategoryEntry(dimension)!.label;
  const name = 'editorial-' + dimension;
  const body = method(pair, label);
  let before: string | null = null;
  do {
    const page = author.skills.inspect(null, before);
    for (const { revisionId, name: title } of page.skills) {
      const files = author.skills.revision(revisionId).workingFiles;
      const main = files.find(isSkillFile);
      if (!main) continue;
      const text = Buffer.from(main.base64, 'base64').toString('utf8');
      // Similarity only selects an edit target. Preserve every working file and leave authority to the editor.
      if (title !== name && title !== label && !pair.every(m => text.includes(m.rule))) continue;
      return { source: { kind: 'edit' as const, revisionId }, entries: files.map(file => ({
        path: file.path, text: Buffer.from(file.base64, 'base64').toString('utf8') + (file === main ? '\n\n' + body : ''),
      })) };
    }
    before = page.nextBefore;
  } while (before);
  return { entries: [{ path: 'SKILL.md', text: `---\nname: ${name}\ndescription: 用于${label}审阅，按适用条件检查并解释例外。\n---\n${body}\n` }] };
}

/** One local suggestion after a committed idle pass. Never turn a drafting failure into a failed or retried pass. */
export function draftLearnedSkill(host: Host, run: CurationRun): SkillDraft | null {
  try {
    if (host.authority.isTransaction || run.bundle.schema !== 'ai7.learning-synthesis/2' || run.envelope.schema !== 'ai7.learning-execution/2') return null;
    const author = new SkillAuthoring(host.authority);
    return host.learningCall(() => author.skills.transaction(() => {
      const entryId = authorized(host);
      if (!entryId || entryId !== run.controlEntryId || host.memoryFacade().learningControls().excludedBooks.has(run.bundle.bookId)) return null;
      const fresh = candidates(host, null, run.runRecordId);
      if (!fresh.length) return null;
      const current = candidates(host, null, null);
      // First versions survive discard and confirmation. Reinforcing unchanged practices does not reopen a decision.
      const seen = host.authority.prepare(`SELECT 1 FROM imported_skill_drafts d, json_each(d.canonical_json,'$.memories') refs
        JOIN background_memory_versions m ON m.item_id=json_extract(refs.value,'$.memoryId') AND m.ordinal=json_extract(refs.value,'$.version')
        WHERE d.version=1 AND (m.synthesis_run_id=? OR m.item_id IN (?,?))
        GROUP BY d.draft_id HAVING max(m.synthesis_run_id=?) OR count(DISTINCT m.item_id)=2`);
      for (const a of fresh) {
        if (!eligible(host, a, entryId)) continue;
        for (const b of current) {
          if (!related(a, b) || !eligible(host, b, entryId)) continue;
          if (seen.get(run.runRecordId, a.itemId, b.itemId, run.runRecordId)) continue;
          const pair = [a, b].sort((x, y) => x.itemId.localeCompare(y.itemId));
          const draft = author.start({ ...proposal(author, pair), memories: pair.map(m => ({ memoryId: m.itemId, version: m.ordinal })) });
          const { compatibility } = author.preview(draft);
          requireSkill(compatibility.verdict === 'compatible', 'SKILL_NOT_USABLE', '经验草稿暂不可用。');
          return draft;
        }
      }
      return null;
    }));
  } catch { return null; }
}
