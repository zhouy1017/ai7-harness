import { messageText, type AssembledModelPayload } from '../provider/payload.js';
import { canonicalJson, sha256Hex } from './canonical.js';
import type { ExecutionPlanFacts } from './baseline-analysis-types.js';
import type { DatabaseSync } from 'node:sqlite';
import type { CoverageManifestUnitProjection, OutboundDataCategoryId } from '../../shared/protocol.js';
import type { SkillTextFile } from '../imported-skill-compatibility.js';
import type { ImportedSkillExecution, SkillPin } from '../imported-skill-execution.js';
import { ImportedSkillError, recordOf, requireSkill } from '../imported-skills.js';
import type { AnalysisKindDefinition } from './kind-definition.js';
import type { ManifestBlockInput } from './coverage-manifest.js';
import type { FrozenSkills, Selection } from './task-skills.js';

/** Context construction admits nothing. Only the owner preparing an actual unit asks for its text. */
export function unitMessageReader(units: readonly CoverageManifestUnitProjection[], total: number,
  blocks: ReadonlyMap<string, ManifestBlockInput>, definition: Pick<AnalysisKindDefinition, 'buildUnitMessage'>,
  skills: ReturnType<typeof unitSkillSession> | null) {
  const submitted = new Map(units.map(unit => [unit.ordinal, unit]));
  skills?.reserve(submitted.keys());
  const prepared = new Map<number, string>();
  return { get(ordinal: number) {
    const unit = submitted.get(ordinal);
    if (!unit) return undefined;
    if (!prepared.has(ordinal)) {
      const text = definition.buildUnitMessage(unit, total, blocks);
      prepared.set(ordinal, skills?.message(ordinal, text, unit.blockIds.map(id => blocks.get(id)?.text ?? '').join('\n')) ?? text);
    }
    return prepared.get(ordinal);
  } };
}

const generic = new Set(['this', 'that', 'with', 'from', 'when', 'only', 'your', 'have', 'will', 'review', 'editorial', 'analysis', 'check', 'references', 'text', '检查', '审阅', '全书', '进行', '使用', '相关', '内容', '方法']);
function score(text: string, query: string, words: Set<string>) {
  const summary = text.toLowerCase().slice(0, 512);
  const tokens = new Set(summary.match(/[a-z]{4,}/gu));
  for (const match of summary.matchAll(/(?=([\u3400-\u9fff]{2}))/gu)) tokens.add(match[1]!);
  let hits = 0;
  for (const token of tokens) {
    if (generic.has(token)) continue;
    if (/^[a-z]/u.test(token) ? words.has(token) : query.includes(token)) hits++;
  }
  return hits;
}

/** Search just the Run's reserve. No instructions or reference contents participate in matching. */
function searchUnitSkills(use: ImportedSkillExecution, pins: readonly SkillPin[], text: string) {
  const query = text.slice(0, 32768).toLowerCase();
  const words = new Set(query.match(/[a-z]+/gu));
  const matches = pins.flatMap(pin => {
    const entry = use.summary(pin);
    if (!entry.ok) return [];
    const name = entry.name.toLowerCase();
    const named = name.length >= 2 && (/^[a-z]+$/u.test(name) ? words.has(name) : query.includes(name));
    const files = entry.references.map(({ path }) => ({ path, hits: score(path.split('/').at(-1)!.replace(/\.[^.]+$/u, ''), query, words) }))
      .filter(file => file.hits).sort((a, b) => b.hits - a.hits).slice(0, 3);
    const hits = (named ? 1000 : 0) + score(entry.description, query, words) + (files[0]?.hits ?? 0);
    return hits ? [{ pin, name, hits, references: files.map(file => file.path) }] : [];
  });
  // A shared name alone cannot choose between two revisions from different packages.
  return matches.filter(m => !matches.some(other => other !== m && other.name === m.name && other.hits >= m.hits))
    .sort((a, b) => b.hits - a.hits);
}

type Usage = { readonly pin: SkillPin; readonly files: readonly SkillTextFile[] };
type Send = { readonly requestId: string; readonly payloadDigest: string };
export interface UnitSkillRecord {
  readonly skillRequests?: readonly Send[];
  readonly skillBytes?: number;
  readonly skillUsage?: readonly Usage[];
}
export interface TaskSkillReceipt extends Send {
  readonly runRecordId: string;
  readonly unitOrdinal: number;
  readonly attemptIndex: number;
  readonly unitMessageDigest: string;
  readonly skillId: string;
  readonly revisionId: string;
  readonly files: readonly SkillTextFile[];
}

/** Only spans that witnessed entry into the transport. Admission or a replayed answer proves no send. */
function sentSkillSpans(db: DatabaseSync, runRecordId: string, bookId: string) {
  return db.prepare('SELECT s.canonical_json, s.sha256 FROM analysis_harness_spans s JOIN analysis_execution_attempts a USING(attempt_id) ' +
    'JOIN analysis_run_records r USING(run_record_id) JOIN analysis_task_intents t USING(task_intent_id) ' +
    "WHERE r.run_record_id=? AND t.book_id=? AND json_type(s.canonical_json,'$.skillBytes')='integer' ORDER BY s.ordinal")
    .all(runRecordId, bookId).map(row => recordOf(row) as unknown as UnitSkillRecord & Pick<TaskSkillReceipt, 'unitOrdinal' | 'attemptIndex' | 'unitMessageDigest'>);
}

export function readTaskSkillUsage(db: DatabaseSync, runRecordId: string, bookId: string): readonly TaskSkillReceipt[] {
  return sentSkillSpans(db, runRecordId, bookId).flatMap(({ unitOrdinal, attemptIndex, unitMessageDigest, skillRequests, skillUsage }) =>
    (skillRequests ?? []).flatMap(({ requestId, payloadDigest }) => (skillUsage ?? []).flatMap(({ pin, files }) =>
      pin.taskId !== runRecordId ? [] : [{ runRecordId, unitOrdinal, attemptIndex, unitMessageDigest, requestId, payloadDigest,
        skillId: pin.skillId, revisionId: pin.revisionId, files: files.map(({ path, sha256, bytes, characters }) => ({ path, sha256, bytes, characters })) }])));
}

interface Bundle {
  readonly suffix: string;
  readonly digest: string;
  readonly usage: readonly Usage[];
}

export function unitSkillSession(use: ImportedSkillExecution, frozen: FrozenSkills,
  facts: Pick<ExecutionPlanFacts, 'runRecordId' | 'bookId' | 'runBudgetCeiling'>, loaded: Bundle,
  compose: (selection: readonly Selection[]) => Bundle, limit: number, category: OutboundDataCategoryId) {
  const legacy = frozen.discoveryVersion === undefined;
  const automatic = frozen.selected.filter(entry => !entry.fromProcedure && !frozen.choices.requestedSkillIds.includes(entry.pin.skillId));
  const searchable = [...automatic.map(entry => entry.pin), ...frozen.candidates];
  const previous = new Map(sentSkillSpans(use.db, facts.runRecordId, facts.bookId).map(span => [span.unitOrdinal, span]));
  let remaining = facts.runBudgetCeiling === 'unset' ? Infinity : facts.runBudgetCeiling.maxTotalTokens;
  for (const span of previous.values()) remaining -= span.skillBytes ?? 0;
  const reserved = new Set<number>();
  const baseBytes = Buffer.byteLength(loaded.suffix);
  const submitted = new Map<string, Set<number>>();
  const byUnit = new Map<number, { selection: readonly Selection[]; bundle: Bundle; sends: Send[] }>();
  function prepare(ordinal: number, text: string) {
    const prior = previous.get(ordinal);
    if (prior) {
      // A receipt can identify earlier choices. Only the authorization can supply a pin.
      const selection = [...frozen.selected];
      for (const [index, entry] of (prior.skillUsage ?? []).entries()) {
        const fixed = frozen.selected[index];
        if (fixed) {
          if (automatic.includes(fixed)) selection[index] = { pin: fixed.pin, references: entry.files.slice(1).map(file => file.path) };
          continue;
        }
        const pin = frozen.candidates.find(candidate => candidate.skillId === entry.pin.skillId);
        requireSkill(pin && selection.length < limit, 'SKILL_PIN_INVALID', '任务固定的 Skill 版本对不上记录。');
        selection.push({ pin, references: entry.files.slice(1).map(file => file.path) });
      }
      const bundle = compose(selection);
      requireSkill(canonicalJson(bundle.usage) === canonicalJson(prior.skillUsage ?? []), 'SKILL_PIN_INVALID', '任务固定的 Skill 版本对不上记录。');
      return { selection, bundle, sends: [] };
    }
    if (reserved.delete(ordinal)) remaining += baseBytes;
    let selection = [...frozen.selected];
    let bundle = loaded;
    const query = legacy ? text.toLowerCase() : text;
    const matches = legacy ? frozen.candidates.filter(pin => {
      if (!use.skills.isLive(pin.skillId)) return false;
      const name = use.skills.revision(pin.revisionId).name.toLowerCase();
      return name.length >= 3 && query.includes(name);
    }).map(pin => ({ pin, references: [] })) : searchUnitSkills(use, searchable, query);
    for (const { pin, references } of matches) {
      const index = selection.findIndex(entry => entry.pin.skillId === pin.skillId);
      if (index < 0 && selection.length === limit) continue;
      const proposed = [...selection];
      if (index < 0) proposed.push({ pin, references });
      else {
        const fixed = selection[index]!;
        const paths = [...new Set([...fixed.references, ...references])].slice(0, 3);
        if (paths.length === fixed.references.length) continue;
        proposed[index] = { pin, references: paths };
      }
      try {
        const next = compose(proposed);
        if (!legacy && Buffer.byteLength(next.suffix) > remaining) continue;
        bundle = next;
        selection = proposed;
      } catch (error) {
        if (error instanceof ImportedSkillError && error.code === 'SKILL_TEXT_TOO_LONG') continue;
        throw error;
      }
    }
    remaining -= Buffer.byteLength(bundle.suffix);
    requireSkill(remaining >= 0, 'SKILL_TEXT_TOO_LONG', '任务预算不足以容纳所选技能，请减少技能或调整预算。');
    return { selection, bundle, sends: [] };
  }
  return {
    ...loaded,
    reserve(ordinals: Iterable<number>) {
      for (const ordinal of ordinals) {
        if (previous.has(ordinal) || reserved.has(ordinal)) continue;
        reserved.add(ordinal);
        remaining -= baseBytes;
      }
      requireSkill(remaining >= 0, 'SKILL_TEXT_TOO_LONG', '任务预算不足以容纳所选技能，请减少技能或调整预算。');
    },
    message(ordinal: number, unit: string, content = unit) {
      if (!byUnit.has(ordinal)) byUnit.set(ordinal, prepare(ordinal, legacy ? unit : content));
      return unit + byUnit.get(ordinal)!.bundle.suffix;
    },
    categories(ordinal: number | null | undefined, existing?: ReadonlySet<OutboundDataCategoryId>) {
      return ordinal != null && byUnit.get(ordinal)?.selection.length ? { contractCategories: new Set<OutboundDataCategoryId>([...(existing ?? []), category]) } : {};
    },
    usageFor(ordinal: number) { return byUnit.get(ordinal)?.bundle.usage; },
    sent(ordinal: number | null, requestId: string | null, payloadDigest: string | null, message: string) {
      // The ordinary transport, or a recording's after its guard admitted the request (#1829), is the only caller.
      if (frozen.scope === 'development-ci' || ordinal == null || !requestId || !payloadDigest) return;
      const unit = byUnit.get(ordinal);
      if (unit && message.includes(unit.bundle.suffix)) unit.sends.push({ requestId, payloadDigest });
    },
    receipt(ordinal: number, payloadDigest: string | null): UnitSkillRecord {
      const unit = byUnit.get(ordinal);
      if (!unit) return {};
      if (unit.sends.length && !unit.selection.length) { unit.sends.length = 0; return { skillBytes: 0 }; }
      if (unit.sends.length) return { skillRequests: unit.sends.splice(0), skillBytes: Buffer.byteLength(unit.bundle.suffix), skillUsage: unit.bundle.usage };
      // With no send to witness — the local adapter, or a recording's replay — a span states only which Skill text was used.
      return frozen.scope !== 'ordinary-production' && payloadDigest && unit.selection.length ? { skillUsage: unit.bundle.usage } : {};
    },
    // Index the exact prompt after any clarification or native-web additions, before it enters the session.
    noteSubmission(ordinal: number, prompt: string) {
      const digest = sha256Hex(prompt);
      const ordinals = submitted.get(digest) ?? new Set<number>();
      submitted.set(digest, ordinals.add(ordinal));
    },
    requestCurrent(turn: { stage: string; unitOrdinal: number | null; message: string } | null, payload: AssembledModelPayload | null) {
      // Only a standalone accounting message is independent of the now-terminal Run's Skill grants.
      const messages = payload?.messages;
      const sole = messages?.length === 1 ? messages[0] : undefined;
      if (turn?.stage === 'run-report-reflection' && turn.unitOrdinal === null && sole?.role === 'user' &&
          sole.source.kind === 'user' && messageText(sole) === turn.message) return true;
      // A shared session can carry earlier units, including Skills discovered only for those units.
      for (const message of messages ?? []) {
        if (message.role !== 'user') continue;
        const text = messageText(message);
        if (text === null) continue;
        for (const ordinal of submitted.get(sha256Hex(text)) ?? []) {
          if (ordinal !== turn?.unitOrdinal && !this.current(ordinal)) return false;
        }
      }
      return this.current(turn?.unitOrdinal);
    },
    current(ordinal?: number | null) {
      const unit = ordinal == null ? undefined : byUnit.get(ordinal);
      try { return unit ? compose(unit.selection).digest === unit.bundle.digest : compose(frozen.selected).digest === frozen.digest; }
      catch { return false; }
    },
  };
}
