import { setImmediate } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import type {
  ContentGap, ContentRuleLimit, DeliveryItemCheck, DeliveryTemplate, EditorialContentGroupId, EditorialContentPin, EditorialContentPinCheck, EditorialContentView,
  KnowledgeEntry, KnowledgeTimeline, MechanicalRecheck, MechanicalScan, PremiseRecheck, ReadingMethod, RevealCandidate, RevealJudgement, WordingAndFact,
} from '../../shared/protocol/editorial-content.js';
import { ResearchEvidenceLedger } from '../research-evidence.js';
import { enabledStandardTables, loadLibraryCheck, type LibraryHit, type LibraryPin } from '../review/deterministic/library-check.js';
import { EditorialContentError, embeddedCatalogue, type ContentCatalogue, type ContentGroup, type ContentRule } from './catalogue.js';
import { checkDeliveryItem, deliveryTemplates } from './delivery-templates.js';
import { mechanicalRules, scanMechanical, type FormEvidence, type MechanicalContext } from './mechanical.js';
import { rangesOverlap, readManuscriptSource, type ManuscriptSource } from './manuscript-source.js';
import { judgeReveal, knowledgeTimeline, recheckPremises } from './reveal-timing.js';
import { EditorialContentState, type ContentChoice } from './state.js';
import { assessWordingAndFact, keptPagesOf, type ClaimToAssess } from './wording-and-fact.js';

export { EditorialContentError } from './catalogue.js';
export type { MechanicalContext } from './mechanical.js';
export type { ContentChoice } from './state.js';
export type { ClaimToAssess } from './wording-and-fact.js';

/**
 * The one entry to the built-in content K01–K05 (Issue #1882). Each call names the pin its task froze, reads the manuscript, the
 * locks, the tables and the kept pages from this store, and returns an answer. It writes only the editor's choices about the
 * content: no manuscript, ledger, draft, request or permission.
 */
export class EditorialContentService {
  readonly #db: DatabaseSync;
  readonly #catalogue: ContentCatalogue;
  readonly #state: EditorialContentState;
  constructor(db: DatabaseSync, catalogue: ContentCatalogue = embeddedCatalogue()) {
    this.#db = db;
    this.#catalogue = catalogue;
    this.#state = new EditorialContentState(db, catalogue);
  }

  inspect(bookId: string | null): EditorialContentView { return this.#state.inspect(bookId); }
  choose(choice: ContentChoice): EditorialContentView { this.#state.record(choice); return this.#state.inspect(choice.bookId); }
  freeze(bookId: string | null): EditorialContentPin { return this.#state.freeze(bookId); }
  checkPin(pin: EditorialContentPin, bookId: string | null): EditorialContentPinCheck { return this.#state.check(pin, bookId); }

  #group(pin: EditorialContentPin, id: EditorialContentGroupId): { group: ContentGroup; enabled: (ruleId: string) => boolean; groups: ReadonlyMap<EditorialContentGroupId, ContentGroup> } {
    const open = this.#state.open(pin);
    const group = open.groups.get(id);
    if (group === undefined) {
      const gaps = open.gaps.filter((gap) => gap.groupId === id);
      throw new EditorialContentError('EDITORIAL_CONTENT_UNAVAILABLE', gaps[0]?.message ?? `${id}没有启用，这部分没有检查。`, gaps);
    }
    return { group, enabled: open.enabled, groups: open.groups };
  }
  #rule(pin: EditorialContentPin, id: EditorialContentGroupId, predicate: string): ContentRule {
    const { group, enabled } = this.#group(pin, id);
    const rule = group.rules.find((item) => item.predicate === predicate);
    if (rule !== undefined && enabled(rule.id)) return rule;
    const gap: ContentGap = { code: 'DISABLED', groupId: id, ruleId: rule?.id ?? null, message: `${rule?.title ?? id}：已经停用，没有检查。` };
    throw new EditorialContentError('EDITORIAL_CONTENT_UNAVAILABLE', gap.message, [gap]);
  }

  // ---- Scan: K01 and K02 -----------------------------------------------------------------------------------------------

  /** Which enabled tables FORM-01 may rest on: one the house brought with a stated source, or a shipped one whose rights are cleared. */
  #formTables(rule: ContentRule): { pins: LibraryPin[]; gaps: ContentGap[] } {
    const kinds = rule.params.tableKinds as readonly string[];
    const enabled = enabledStandardTables(this.#db).filter((pin) => kinds.includes(pin.kind));
    const gap = (code: ContentGap['code'], message: string): ContentGap => ({ code, groupId: 'K02', ruleId: rule.id, message });
    if (enabled.length === 0) return { pins: [], gaps: [gap('TABLE_MISSING', '没有启用字形对照表或词形表，字形和词形没有检查。')] };
    const origin = this.#db.prepare('SELECT origin, preinstalled_key AS key FROM standard_tables WHERE table_id = ?');
    const refused: ContentGap[] = [];
    const pins = enabled.filter((pin) => {
      const row = origin.get(pin.tableId) as { origin: string; key: string | null };
      if (row.origin === 'imported') {
        if (pin.source.trim() !== '' && pin.label.trim() !== '') return true;
        refused.push(gap('TABLE_SOURCE_UNSTATED', `“${pin.name}”没有写明版本或来源，未用于这项检查。`));
        return false;
      }
      if (this.#catalogue.sources.find((source) => source.key === row.key)?.cleared === true) return true;
      refused.push(gap('TABLE_RIGHTS_MISSING', `“${pin.name}”的使用权利还没有核清，未用于这项检查；可以改用本社自行导入的字表。`));
      return false;
    });
    // One usable table is enough for the rule to run; the shipped tables it left out stay visible in `inspect().sources`.
    return { pins, gaps: pins.length > 0 ? [] : refused };
  }

  async #forms(rule: ContentRule, source: ManuscriptSource, context: MechanicalContext): Promise<FormEvidence> {
    const { pins, gaps } = this.#formTables(rule);
    const hits = new Map<string, readonly LibraryHit[]>();
    if (gaps.length > 0) return { pins, hits, gaps };
    const check = loadLibraryCheck(this.#db, pins, context.bookTerms);
    for (const paragraph of source.paragraphs) {
      const found: LibraryHit[] = [];
      for await (const hit of check(paragraph.text, async () => { await setImmediate(); })) found.push(hit);
      if (found.length > 0) hits.set(paragraph.blockId, found);
    }
    return { pins, hits, gaps };
  }

  #pass(pin: EditorialContentPin, source: ManuscriptSource, context: MechanicalContext, forms: FormEvidence | null, without?: ContentRuleLimit): Generator<void, MechanicalScan> {
    const { group, enabled, groups } = this.#group(pin, 'K02');
    // K02 is only open together with the K01 version it requires.
    const guard = groups.get('K01')!.rules.find((rule) => rule.predicate === 'same-speaker-usage')!;
    const rules = mechanicalRules(group, enabled, forms, context.bookTerms).filter((entry) => entry.rule.limit !== without);
    return scanMechanical(source, { pinDigest: pin.digest, guard, guardOn: enabled(guard.id), rules }, context, forms);
  }

  /** The K02 scan of a branch's working text. `rules[].state === 'not-run'` is a gap, never a clean result. */
  async scanMechanical(pin: EditorialContentPin, branchId: string, context: MechanicalContext): Promise<MechanicalScan> {
    const { group, enabled } = this.#group(pin, 'K02');
    const source = readManuscriptSource(this.#db, branchId);
    const table = group.rules.find((rule) => rule.predicate === 'table-form');
    const forms = table !== undefined && enabled(table.id) ? await this.#forms(table, source, context) : null;
    const pass = this.#pass(pin, source, context, forms);
    for (let paragraphs = 1; ; paragraphs++) {
      const step = pass.next();
      if (step.done) return step.value;
      if (paragraphs % 64 === 0) await setImmediate();
    }
  }

  /**
   * Read everything again right before a batch is written: the content, the text, the locks, the exceptions and each chosen
   * place. Synchronous, so the writer (#1885) calls it inside its own transaction. It takes item ids only, finds them itself and
   * returns the exact edits; any change returns the whole batch to preview with no edit.
   */
  recheckMechanical(pin: EditorialContentPin, bookId: string | null, branchId: string, context: MechanicalContext, chosenItemIds: readonly string[]): MechanicalRecheck {
    const chosen = [...new Set(chosenItemIds)];
    const back = (changes: MechanicalRecheck['changes'], scanDigest = ''): MechanicalRecheck => ({ state: 'back-to-preview', edits: [], changes, scanDigest });
    if (chosen.length === 0) return back([{ itemId: '', code: 'NOTHING_CHOSEN', message: '没有选中任何一处。' }]);
    const moved = this.#state.check(pin, bookId).changes.find((change) => change.groupId === 'K01' || change.groupId === 'K02');
    if (moved !== undefined) return back(chosen.map((itemId) => ({ itemId, code: 'CONTENT_CHANGED', message: moved.message })));
    // The advisory rules propose no edit and need the tables; everything that can overlap an edit runs again.
    const pass = this.#pass(pin, readManuscriptSource(this.#db, branchId), context, null, 'advisory');
    let step = pass.next();
    while (!step.done) step = pass.next();
    const scan = step.value;
    const changes: MechanicalRecheck['changes'][number][] = [];
    const edits: MechanicalRecheck['edits'][number][] = [];
    for (const itemId of chosen) {
      const item = scan.items.find((entry) => entry.itemId === itemId);
      if (item === undefined) changes.push({ itemId, code: 'ITEM_GONE', message: '这一处的原文、位置或规则已经变动，请重新预览。' });
      else if (item.handling !== 'batch' || item.proposed === null) changes.push({ itemId, code: 'NOT_FOR_BATCH', message: item.reason });
      else if (edits.some((edit) => rangesOverlap(edit.anchor, item.anchor))) changes.push({ itemId, code: 'RANGES_OVERLAP', message: '这一处与另一处改动重叠，请分开处理。' });
      else edits.push({ itemId, anchor: item.anchor, proposed: item.proposed, ruleId: item.ruleId, ruleVersion: item.ruleVersion });
    }
    return changes.length > 0 ? back(changes, scan.digest) : { state: 'confirmed', edits, changes, scanDigest: scan.digest };
  }

  // ---- Read-through: K03 and K04 ---------------------------------------------------------------------------------------

  /** The method texts a stage may carry, from the pinned versions only. */
  methods(pin: EditorialContentPin, ids: readonly EditorialContentGroupId[]): ReadingMethod[] {
    const { groups, enabled } = this.#state.open(pin);
    return ids.flatMap((id) => {
      const group = groups.get(id);
      return group === undefined ? [] : group.methods.filter((method) => method.rules.some(enabled))
        .map((method) => ({ methodId: method.id, groupId: id, version: group.version, title: method.title, steps: method.steps, ruleIds: method.rules }));
    });
  }
  timeline(pin: EditorialContentPin, branchId: string, entries: readonly KnowledgeEntry[]): KnowledgeTimeline {
    return knowledgeTimeline(this.#rule(pin, 'K03', 'knowledge-order'), entries, readManuscriptSource(this.#db, branchId));
  }
  judgeReveal(pin: EditorialContentPin, branchId: string, candidate: RevealCandidate): RevealJudgement {
    return judgeReveal(this.#rule(pin, 'K03', 'strongest-counterexample'), candidate, readManuscriptSource(this.#db, branchId));
  }
  /** Needs no pin: a kept judgement can always be compared with the returned text, even after its content was withdrawn. */
  recheckPremises(branchId: string, judgement: Pick<RevealJudgement, 'evidence'>): PremiseRecheck {
    return recheckPremises(judgement, readManuscriptSource(this.#db, branchId));
  }
  assessClaim(pin: EditorialContentPin, bookId: string, branchId: string, claim: ClaimToAssess): WordingAndFact {
    return assessWordingAndFact(this.#rule(pin, 'K04', 'proposition-evidence'), claim, readManuscriptSource(this.#db, branchId), keptPagesOf(new ResearchEvidenceLedger(this.#db), bookId));
  }

  // ---- Delivery: K05 ---------------------------------------------------------------------------------------------------

  templates(pin: EditorialContentPin): DeliveryTemplate[] { return deliveryTemplates(this.#group(pin, 'K05').group); }
  /** Check one item. `internalTexts` is the internal analysis of the same members; none of it may reappear in an author item. */
  checkDeliveryItem(pin: EditorialContentPin, branchId: string, templateId: string, values: Readonly<Record<string, unknown>>, internalTexts: readonly string[] = []): DeliveryItemCheck {
    const template = this.templates(pin).find((item) => item.templateId === templateId);
    if (template === undefined) throw new EditorialContentError('EDITORIAL_CONTENT_TEMPLATE_UNKNOWN', '没有这个交付模板。');
    return checkDeliveryItem(this.#rule(pin, 'K05', 'delivery-fields'), template, values, readManuscriptSource(this.#db, branchId), internalTexts);
  }
}
