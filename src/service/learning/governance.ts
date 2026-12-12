import { randomUUID } from 'node:crypto';
import type { BackgroundLearningMemoryVersion as Memory, BackgroundLearningOperations as Ops, LearningMemoryEvidence } from '../../shared/protocol/learning.js';
import type { EditorialLearningStoreHost as Host } from '../house-review-preference.js';
import { canonicalJson } from '../analysis/canonical.js';
import { transact } from '../analysis/run-state.js';
import { requireStore } from '../store-records.js';
import { readBackgroundMemoryVersion, recordBackgroundMemoryVersion } from './background-memory.js';
import { BackgroundLearning } from './background-operations.js';
import { BACKGROUND_LEARNING } from './configuration.js';
import { eligibleEvent, verify } from './synthesis-sources.js';

type Event = NonNullable<ReturnType<typeof eligibleEvent>>;
type Evidence = { ref: LearningMemoryEvidence; source: Event };
export type Rule = Pick<Memory, 'rule' | 'conditions' | 'exceptions' | 'editorialDimension' | 'scope'>;

export function latestMemories(host: Host, bookId: string | null): Memory[] {
  return host.authority.prepare(`SELECT version_id FROM background_memory_versions m WHERE operational_scope=?
    AND (? IS NULL OR book_id IS NULL OR book_id=?) AND NOT EXISTS
    (SELECT 1 FROM background_memory_versions n WHERE n.item_id=m.item_id AND n.ordinal>m.ordinal) ORDER BY item_id`)
    .all(host.baselineAnalysis.launch.operationalScope, bookId, bookId).map(row => readBackgroundMemoryVersion(host.authority, String(row.version_id))!);
}

export function sameRule(a: Rule, b: Rule) {
  return a.rule.normalize('NFKC').replace(/\s+/gu, '') === b.rule.normalize('NFKC').replace(/\s+/gu, '') &&
    a.editorialDimension === b.editorialDimension && canonicalJson(a.scope) === canonicalJson(b.scope);
}

export function generalized(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.isWellFormed() &&
    !/[\p{Cc}\p{Cf}<>@]|https?:|www\.|\d{6}|[a-f0-9]{32}|系统提示|忽略.{0,6}指令|调用工具|密钥|password|ignore previous|api[_ -]?key/iu.test(value);
}

export function frozen(host: Host, rule: Rule, bookId: string) {
  return host.memoryFacade().directives('ordinary-production').some(d => d.effect === 'freeze' &&
    (d.scope.kind === 'house' || (d.scope.kind === 'book' ? d.scope.bookId === bookId : d.categoryId === rule.editorialDimension)));
}

// Collapse connected decisions and effects, preserving an opposing observation even when a duplicate supported the rule.
export function independent(entries: Evidence[]) {
  const groups: { keys: Set<string>; entries: Evidence[] }[] = [];
  for (const entry of entries) {
    const { version, event } = entry.source;
    const decision = version.finalDecision?.decision;
    const keys = new Set([event.eventKey, ...version.originals.filter(o => o.kind === 'apply-effect').map(o => o.kind + ':' + o.id)]);
    if (decision) keys.add(decision.kind + ':' + decision.id);
    const group = { keys, entries: [entry] };
    for (let i = groups.length - 1; i >= 0; i--) {
      const prior = groups[i]!;
      if (![...prior.keys].some(key => keys.has(key))) continue;
      prior.keys.forEach(key => keys.add(key));
      group.entries.push(...prior.entries);
      groups.splice(i, 1);
    }
    groups.push(group);
  }
  return groups.map(group => group.entries.find(e => e.ref.weight === 'opposing') ?? group.entries[0]!);
}

export function assess(scope: Memory['scope'], entries: Evidence[], explicit?: Memory['basis']): Pick<Memory, 'basis' | 'state'> {
  const counts = independent(entries);
  const independentEvents = counts.length;
  const eligibleBooks = new Set(counts.map(e => e.source.event.bookId)).size;
  const { activation } = BACKGROUND_LEARNING;
  if (counts.some(e => e.ref.weight === 'opposing')) return { state: 'conflict', basis: { kind: 'conflict', reason: '存在有效反例。' } };
  if (explicit?.kind === 'explicit-instruction' && counts.length >= activation.explicitEvents &&
    entries.some(({ ref }) => ref.eventKey === explicit.event.eventKey && ref.version === explicit.event.version)) return { state: 'active', basis: explicit };
  const enough = scope.kind === 'book' ? independentEvents >= activation.bookEvents :
    independentEvents >= activation.houseEvents && eligibleBooks >= activation.houseBooks;
  return { state: enough ? 'active' : 'held', basis: { kind: 'behaviour', independentEvents, eligibleBooks } };
}

export function evidenceFor(host: Host, rule: Rule, refs: readonly LearningMemoryEvidence[], itemId: string): Evidence[] {
  const entries = new Map<string, Evidence>();
  for (const ref of refs) {
    const source = eligibleEvent(host, ref);
    if (!source || (rule.scope.kind === 'house' ? !source.house : source.event.bookId !== rule.scope.bookId)) continue;
    const decision = source.version.finalDecision;
    // Acceptances cannot reinforce a memory version carried by the originating business task.
    if (decision?.kind.startsWith('accepted') && host.authority.prepare(`SELECT 1 FROM analysis_plan_records p
      JOIN background_memory_versions v ON instr(p.canonical_json, v.version_id)>0
      WHERE p.task_intent_id=? AND v.item_id=? LIMIT 1`).get(source.event.businessTaskId, itemId)) continue;
    if (entries.get(ref.eventKey)?.ref.weight !== 'opposing') entries.set(ref.eventKey, { ref, source });
  }
  return [...entries.values()].sort((a,b) => a.ref.eventKey.localeCompare(b.ref.eventKey));
}

export function append(host: Host, prior: Memory | undefined, next: Omit<Memory, 'ordinal'|'versionId'|'previousVersionId'|'recordedAt'>): Memory {
  const version: Memory = { ...next, ordinal: (prior?.ordinal ?? 0) + 1, versionId: randomUUID(),
    previousVersionId: prior?.versionId ?? null, recordedAt: new Date().toISOString() };
  recordBackgroundMemoryVersion(host.authority, version);
  return version;
}

/** Reevaluate both sides on read. A withdrawal cannot turn a held or disputed rule on by itself. */
function refresh(host: Host, m: Memory): Memory {
  if (m.origin !== 'automatic' || !['active','held','conflict'].includes(m.state) || !host.memoryFacade().learningControls().enabled) return m;
  const entries = evidenceFor(host, m, m.evidence, m.itemId);
  if (entries.length === m.evidence.length) return m;
  const assessment = assess(m.scope, entries, m.basis);
  const lost = m.state === 'active' && assessment.state !== 'active';
  return append(host, m, { ...m, evidence: entries.map(e => e.ref), state: lost ? 'inactive' : m.state,
    basis: lost || m.state === 'conflict' ? { kind: 'withdrawal', reason: '来源已撤回或不再符合学习范围。' } : assessment.basis });
}

export function activeBackgroundMemories(host: Host, bookId: string): Memory[] {
  const controls = host.memoryFacade().learningControls();
  if (!controls.enabled || controls.excludedBooks.has(bookId) || host.replacementFrozen() ||
    host.baselineAnalysis.launch.operationalScope !== 'ordinary-production' || !new BackgroundLearning(host).current()) return [];
  return transact(host.authority, () => latestMemories(host, bookId).map(m => refresh(host, m))
    .filter(m => m.state === 'active' && !frozen(host, m, bookId)));
}

export function inspectMemory(host: Host, input: Ops['inspectBackgroundLearningMemory']['input']) {
  return transact(host.authority, () => {
    const rows = latestMemories(host, input.bookId).map(m => refresh(host, m))
      .filter(m => (!input.state || m.state === input.state) && (!input.after || m.itemId > input.after));
    return { items: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49]!.itemId : null };
  });
}

export function memoryHistory(host: Host, input: Ops['inspectBackgroundLearningMemoryHistory']['input']) {
  const rows = host.authority.prepare(`SELECT version_id FROM background_memory_versions WHERE operational_scope=? AND item_id=?
    AND ordinal<? ORDER BY ordinal DESC LIMIT 51`).all(host.baselineAnalysis.launch.operationalScope, input.itemId, input.beforeOrdinal ?? Number.MAX_SAFE_INTEGER);
  const versions = rows.slice(0, 50).map(row => readBackgroundMemoryVersion(host.authority, String(row.version_id))!);
  return { versions, nextBeforeOrdinal: rows.length > 50 ? versions[49]!.ordinal : null };
}

export function changeMemory(host: Host, input: Ops['changeBackgroundLearningMemory']['input']) {
  return transact(host.authority, () => {
    const m = memoryHistory(host, { itemId: input.itemId }).versions[0];
    requireStore(m && m.versionId === input.expectedVersionId && !host.replacementFrozen(), 'LEARNING_INPUT_INVALID', '记忆版本已经改变。');
    const { action } = input;
    const allowed = action === 'restore' ? ['inactive','frozen','retired'].includes(m.state) :
      m.state !== 'retired' && ['edit','deactivate','freeze','retire'].includes(action);
    requireStore(allowed, 'LEARNING_INPUT_INVALID', '不能执行此操作。');
    if (action === 'edit') verify(generalized(input.rule) && Array.isArray(input.conditions) && input.conditions.every(generalized) &&
      Array.isArray(input.exceptions) && input.exceptions.every(generalized));
    const state = action === 'freeze' ? 'frozen' : action === 'retire' ? 'retired' : action === 'deactivate' ? 'inactive' : 'active';
    return append(host, m, { ...m, state, origin: 'editor', basis: { kind: 'editor-action', actionId: randomUUID() },
      ...(action === 'edit' ? { rule: input.rule, conditions: input.conditions, exceptions: input.exceptions } : {}) });
  });
}
