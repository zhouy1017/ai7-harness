import { randomUUID } from 'node:crypto';
import { MAX_FRAME_BYTES, supportsEditorialMemoryPolicy } from '../../shared/protocol.js';
import { LEARNING_MEMORY_REFUSALS, type BackgroundLearningMemoryVersion as Memory, type BackgroundLearningOperations as Ops, type LearningMemoryEvidence,
  type LearningMemoryProvenance, type LearningMemoryRefusalCode } from '../../shared/protocol/learning.js';
import type { EditorialLearningStoreHost as Host } from '../house-review-preference.js';
import { canonicalJson, isRecord, UUID_PATTERN } from '../analysis/canonical.js';
import { transact } from '../analysis/run-state.js';
import { REPLACEMENT_WAITING_MESSAGE } from '../replacement-gate.js';
import { requireStore } from '../store-records.js';
import { readBackgroundMemoryVersion, recordBackgroundMemoryVersion } from './background-memory.js';
import { BackgroundLearning } from './background-operations.js';
import { BACKGROUND_LEARNING } from './configuration.js';
import { decisionCarriedMemory, latestReviewUse } from './memory-use.js';
import { preferenceRelevant } from './retrieval.js';
import { provenanceReader, sourceGone, type CountedEvidence as Evidence } from './provenance.js';
import { eligibleEvent, permitsHouse, resolveObservation, verify, withoutPreference } from './synthesis-sources.js';

export type Rule = Pick<Memory, 'rule' | 'conditions' | 'exceptions' | 'editorialDimension' | 'scope'>;

export function latestMemories(host: Host, bookId: string | null): Memory[] {
  return host.authority.prepare(`SELECT version_id FROM background_memory_versions m WHERE operational_scope=?
    AND (? IS NULL OR book_id IS NULL OR book_id=?) AND NOT EXISTS
    (SELECT 1 FROM background_memory_versions n WHERE n.item_id=m.item_id AND n.ordinal>m.ordinal) ORDER BY item_id`)
    .all(host.baselineAnalysis.launch.operationalScope, bookId, bookId).map(row => readBackgroundMemoryVersion(host.authority, String(row.version_id))!);
}

export function sameSubject(a: Rule, b: Rule) {
  return a.rule.normalize('NFKC').replace(/\s+/gu, '') === b.rule.normalize('NFKC').replace(/\s+/gu, '') &&
    a.editorialDimension === b.editorialDimension && canonicalJson(a.scope) === canonicalJson(b.scope);
}

export function sameRule(a: Rule, b: Rule) {
  const terms = (values: readonly string[]) => canonicalJson([...new Set(values.map(s => s.normalize('NFKC').trim()))].sort());
  return sameSubject(a, b) && terms(a.conditions) === terms(b.conditions) && terms(a.exceptions) === terms(b.exceptions);
}

export function generalized(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.isWellFormed() &&
    !/[\p{Cc}\p{Cf}<>@]|https?:|www\.|\d{6}|[a-f0-9]{32}|系统提示|忽略.{0,6}指令|调用工具|密钥|password|ignore previous|api[_ -]?key/iu.test(value);
}

// Eight consecutive normalized characters catch interior excerpts while allowing ordinary short editing terms.
export function sourceGuard(originals: readonly string[], names: readonly string[]) {
  const normalized = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{Cf}]/gu, '');
  const windows = function* (text: string) {
    const chars = Array.from(normalized(text));
    for (let i = 8; i <= chars.length; i++) yield chars.slice(i - 8, i).join('');
  };
  const fragments = new Set(originals.flatMap(text => [...windows(text)]));
  const privateNames = names.map(normalized).filter(Boolean);
  return (s: unknown): s is string => {
    if (!generalized(s) || privateNames.some(n => normalized(s).includes(n))) return false;
    for (const part of windows(s)) if (fragments.has(part)) return false;
    return true;
  };
}

export function sourceFields(data: unknown): string[] {
  if (typeof data === 'string') return [data];
  if (data === null || typeof data !== 'object') return [];
  return Object.entries(data).flatMap(([key, value]) =>
    ['kind','dimension','disposition','intent','operation','marked','exampleId','sourceKind','sourceRef','intakeMode'].includes(key) ? [] : sourceFields(value));
}

/** The originals behind a memory, each proved again. Never emit them. */
function provedOriginals(host: Host, memory: Memory): string[] {
  verify(memory.evidence.length > 0);
  return memory.evidence.flatMap(ref => {
    const source = eligibleEvent(host, ref);
    verify(source && (memory.scope.kind === 'house' ? source.house : memory.scope.bookId === source.event.bookId));
    const resolved = resolveObservation(host, ref, source.event.bookId);
    verify(memory.scope.kind === 'book' || permitsHouse(resolved));
    return sourceFields(resolved.data);
  });
}

function carriesNothing(host: Host, memory: Memory, originals: readonly string[]): boolean {
  const safe = sourceGuard(originals, host.memoryFacade().names(null));
  const content = [memory.rule, ...memory.conditions, ...memory.exceptions];
  return content.every(safe) && safe(content.join(' '));
}

/** Recheck even previously stored wording before carrying it out of its Book. */
export function safeMemory(host: Host, memory: Memory): boolean {
  try { return carriesNothing(host, memory, provedOriginals(host, memory)); } catch { return false; }
}

export function frozen(host: Pick<Host, 'memoryFacade'>, rule: Rule, bookId: string) {
  return host.memoryFacade().directives('ordinary-production').some(d => d.effect === 'freeze' &&
    (d.scope.kind === 'house' || (d.scope.kind === 'book' ? d.scope.bookId === bookId : d.categoryId === rule.editorialDimension)));
}

/** A background rule the editor edited or restored can be the first instruction added after authorization.
 * Check the actual authorized plan even when it had no background block. Never start a refresh while applying. */
export function missingBookMemory(host: Pick<Host, 'authority' | 'memoryFacade'>, taskId: string, planDigest: string): boolean {
  const rows = host.authority.prepare(`SELECT m.version_id, m.book_id, t.kind,
      json_extract(r.canonical_json, '$.remoteBinding.providerProcessing.version') AS policy
    FROM analysis_task_intents t JOIN analysis_plan_records p USING(task_intent_id)
    JOIN analysis_plan_records r USING(task_intent_id, plan_version)
    JOIN background_memory_versions m ON m.book_id=t.book_id
    WHERE t.task_intent_id=? AND t.kind LIKE 'editorial-review/%' AND p.component='plan-envelope' AND p.sha256=?
      AND r.component='provider-resolution-plan' AND m.operational_scope='ordinary-production'
      AND json_extract(r.canonical_json, '$.remoteBinding.providerProcessing.operationalScope')=m.operational_scope
      AND m.origin='editor' AND m.state='active'
      AND NOT EXISTS (SELECT 1 FROM background_memory_versions n WHERE n.item_id=m.item_id AND n.ordinal>m.ordinal)
      AND NOT EXISTS (SELECT 1 FROM json_each(p.canonical_json, '$.editorialMemory.lines') l
        WHERE json_extract(l.value, '$.versionId')=m.version_id)`).all(taskId, planDigest);
  if (!rows.length || !supportsEditorialMemoryPolicy(rows[0]!.policy)) return false;
  const facade = host.memoryFacade(), controls = facade.learningControls(), bookId = String(rows[0]!.book_id);
  if (!controls.enabled || controls.excludedBooks.has(bookId) || !facade.backgroundGrant()) return false;
  return rows.some(row => {
    const rule = readBackgroundMemoryVersion(host.authority, String(row.version_id));
    return rule !== null && preferenceRelevant({ bookId, categoryId: rule.editorialDimension }, { bookId, taskKind: String(row.kind) }) &&
      !frozen(host, rule, bookId) && rule.evidence.every(ref => eligibleEvent(host, ref) !== null);
  });
}

// Collapse connected decisions and effects. A hand edit joins the finding whose words it changed, and never makes two findings one.
function independentGroups(entries: readonly Evidence[]): Evidence[][] {
  const groups: { keys: Set<string>; entries: Evidence[] }[] = [];
  const findingsOf = ({ source }: Evidence) => source.version.originals.filter(o => o.kind === 'finding').map(o => `finding:${o.id}:${o.sha256}`);
  const handEdit = ({ source }: Evidence) => source.event.identity.kind === 'manual-edit-journal';
  for (const entry of entries.filter(e => !handEdit(e))) {
    const { version, event } = entry.source;
    const decision = version.finalDecision?.decision;
    const keys = new Set([event.eventKey, ...findingsOf(entry), ...version.originals.filter(o => o.kind === 'apply-effect').map(o => o.kind + ':' + o.id)]);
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
  for (const entry of entries.filter(handEdit)) {
    const findings = findingsOf(entry);
    const home = groups.find(({ keys }) => findings.some(key => keys.has(key)));
    if (home) home.entries.push(entry);
    else groups.push({ keys: new Set(findings), entries: [entry] });
  }
  return groups.map(group => group.entries);
}

// One entry for each, preserving an opposing observation even when a duplicate supported the rule.
export function independent(entries: Evidence[]) {
  return independentGroups(entries).map(group => group.find(e => e.ref.weight === 'opposing') ?? group[0]!);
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
    if (rule.scope.kind === 'house') {
      try { if (!permitsHouse(resolveObservation(host, ref, source.event.bookId))) continue; }
      catch { continue; }
    }
    const decision = source.version.finalDecision;
    if (withoutPreference(host.authority, source.version)) continue;
    // Acceptances cannot reinforce a memory version carried by the request behind the suggestion. Correcting it still speaks against it.
    if (decision?.kind.startsWith('accepted') && !(decision.kind === 'accepted-with-edit' && ref.weight === 'opposing') && decisionCarriedMemory(host.authority, decision.decision, itemId)) continue;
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
    .filter(m => m.state === 'active' && !frozen(host, m, bookId) && safeMemory(host, m)));
}

const STATES: readonly unknown[] = ['active','held','conflict','inactive','frozen','retired'] satisfies Memory['state'][];
const PAGE = { versions: 50, sources: 8, sourceDetail: 50, bytes: MAX_FRAME_BYTES / 2 };
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID_PATTERN.test(value);

function requireMemory(condition: unknown, code: LearningMemoryRefusalCode): asserts condition {
  requireStore(condition, code, LEARNING_MEMORY_REFUSALS[code]);
}

/** Whole versions with what each rests on, while they fit one answer; the caller's cursor continues at the first one left out. */
function described(host: Host, bookId: string | null, rows: readonly Memory[], sources: { offset: number; limit: number }) {
  const read = provenanceReader(host, bookId);
  const proved = new Map<string, Evidence['source'] | null>();
  const items: Memory[] = [], provenance: LearningMemoryProvenance[] = [];
  let bytes = 0;
  for (const m of rows) {
    const counted = m.evidence.flatMap(ref => {
      const key = [m.itemId, canonicalJson(m.scope), ref.eventKey, ref.version].join();
      if (!proved.has(key)) proved.set(key, evidenceFor(host, m, [ref], m.itemId)[0]?.source ?? null);
      const source = proved.get(key);
      return source ? [{ ref, source }] : [];
    });
    const described = read(m, independentGroups(counted), sources.offset, sources.limit);
    bytes += Buffer.byteLength(JSON.stringify([m, described]));
    if (items.length > 0 && bytes > PAGE.bytes) break;
    items.push(m);
    provenance.push(described);
  }
  return { items, provenance };
}

export function inspectMemory(host: Host, input: Ops['inspectBackgroundLearningMemory']['input']) {
  requireMemory((input.bookId === null || isUuid(input.bookId)) && (input.state === undefined || STATES.includes(input.state)) &&
    (input.after === undefined || isUuid(input.after)), 'LEARNING_INPUT_INVALID');
  return host.learningCall(() => {
    const rows = transact(host.authority, () => latestMemories(host, input.bookId).map(m => refresh(host, m))
      .filter(m => (!input.state || m.state === input.state) && (!input.after || m.itemId > input.after)));
    const { items, provenance } = described(host, input.bookId, rows.slice(0, PAGE.versions), { offset: 0, limit: PAGE.sources });
    const reviews = new Map<string | null, ReturnType<typeof latestReviewUse>>();
    const lastReview = ({ itemId, scope }: Memory) => {
      const bookId = scope.kind === 'book' ? scope.bookId : input.bookId;
      if (!reviews.has(bookId)) reviews.set(bookId, latestReviewUse(host.authority, bookId));
      const review = reviews.get(bookId);
      return review ? { title: review.title, startedAt: review.startedAt, carried: review.itemIds.has(itemId) } : null;
    };
    return { items, nextCursor: rows.length > items.length ? items.at(-1)!.itemId : null,
      provenance: provenance.map((entry, index) => ({ ...entry, lastReview: lastReview(items[index]!) })) };
  });
}

function versionsBefore(host: Host, itemId: string, ordinal: number, limit: number): Memory[] {
  return host.authority.prepare(`SELECT version_id FROM background_memory_versions WHERE operational_scope=? AND item_id=?
    AND ordinal<? ORDER BY ordinal DESC LIMIT ?`).all(host.baselineAnalysis.launch.operationalScope, itemId, ordinal, limit)
    .map(row => readBackgroundMemoryVersion(host.authority, String(row.version_id))!);
}

/** A pure read: what an earlier version rests on is told as it stands today, and no version is written. */
export function memoryHistory(host: Host, input: Ops['inspectBackgroundLearningMemoryHistory']['input']) {
  const { itemId, beforeOrdinal = Number.MAX_SAFE_INTEGER, sourceOffset } = input;
  requireMemory(isUuid(itemId) && Number.isSafeInteger(beforeOrdinal) && beforeOrdinal > 0 &&
    (sourceOffset === undefined || Number.isSafeInteger(sourceOffset) && sourceOffset >= 0), 'LEARNING_INPUT_INVALID');
  return host.learningCall(() => {
    const rows = versionsBefore(host, itemId, beforeOrdinal, PAGE.versions + 1);
    const { items: versions, provenance } = described(host, null, rows.slice(0, sourceOffset === undefined ? PAGE.versions : 1),
      sourceOffset === undefined ? { offset: 0, limit: PAGE.sources } : { offset: sourceOffset, limit: PAGE.sourceDetail });
    return { versions, nextBeforeOrdinal: rows.length > versions.length ? versions.at(-1)!.ordinal : null, provenance };
  });
}

function validChange(input: unknown): boolean {
  if (!isRecord(input) || !isUuid(input.itemId) || !isUuid(input.expectedVersionId)) return false;
  const lines = (value: unknown) => Array.isArray(value) && value.every(line => typeof line === 'string');
  return input.action === 'edit' ? typeof input.rule === 'string' && lines(input.conditions) && lines(input.exceptions)
    : typeof input.action === 'string' && ['deactivate','freeze','retire','restore'].includes(input.action);
}

export function changeMemory(host: Host, input: Ops['changeBackgroundLearningMemory']['input']) {
  requireMemory(validChange(input), 'LEARNING_INPUT_INVALID');
  return host.learningCall(() => transact(host.authority, () => {
    requireStore(!host.replacementFrozen(), 'DATABASE_REPLACEMENT_WAITING', REPLACEMENT_WAITING_MESSAGE);
    const m = versionsBefore(host, input.itemId, Number.MAX_SAFE_INTEGER, 1)[0];
    requireMemory(m, 'LEARNING_MEMORY_NOT_FOUND');
    requireMemory(m.versionId === input.expectedVersionId, 'LEARNING_MEMORY_MOVED');
    const { action } = input;
    requireMemory(action === 'restore' ? ['inactive','frozen','retired'].includes(m.state) : m.state !== 'retired', 'LEARNING_MEMORY_ACTION_UNAVAILABLE');
    if (action === 'edit') requireMemory([input.rule, ...input.conditions, ...input.exceptions].every(generalized), 'LEARNING_MEMORY_CONTENT_UNFIT');
    if (action === 'edit' || action === 'restore') {
      const candidate = action === 'edit' ? { ...m, rule: input.rule, conditions: input.conditions, exceptions: input.exceptions } : m;
      let originals: string[] | null = null;
      try { originals = provedOriginals(host, candidate); }
      catch (error) { if (!sourceGone(error)) throw error; }
      requireMemory(originals, 'LEARNING_MEMORY_EVIDENCE_UNAVAILABLE');
      requireMemory(carriesNothing(host, candidate, originals), 'LEARNING_MEMORY_CONTENT_UNFIT');
    }
    const state = action === 'freeze' ? 'frozen' : action === 'retire' ? 'retired' : action === 'deactivate' ? 'inactive' : 'active';
    return append(host, m, { ...m, state, origin: 'editor', basis: { kind: 'editor-action', actionId: randomUUID() },
      ...(action === 'edit' ? { rule: input.rule, conditions: input.conditions, exceptions: input.exceptions } : {}) });
  }));
}
