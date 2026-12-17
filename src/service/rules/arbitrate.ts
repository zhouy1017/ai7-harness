import type { ContentRange, SpeechAttribution } from '../../shared/protocol/editorial-content.js';
import { personRuleReaches, type BookPersonAnswer, type BookPersonRole } from '../../shared/protocol/person-identity.js';

/**
 * Six layers of rules (Issue #1935; ADR 0115 §§1–3). One pure function says which rule governs one place, which were left out or
 * overridden and why. The caller reads every rule and fact from its record. Confidence, age and the order of the input settle nothing.
 */
export const RULE_ARBITRATION = 'ai7.rule-arbitration/1';
export const RULE_LAYER = { mandatory: 1, 'this-place': 2, book: 3, author: 4, 'editor-or-series': 5, house: 6 } as const;
export type RuleLayer = (typeof RULE_LAYER)[keyof typeof RULE_LAYER];

export type SpeechScope = { readonly kind: 'narration' } | { readonly kind: 'dialogue' } | { readonly kind: 'speaker'; readonly name: string };
/** Every field narrows; `null` leaves it open. */
export interface RuleScope {
  readonly bookId: string | null;
  readonly person: { readonly role: BookPersonRole; readonly personId: string; readonly attachedAt: string } | null;
  readonly seriesId: string | null;
  readonly genre: string | null;
  readonly purpose: string | null;
  readonly categoryId: string | null;
  readonly speech: SpeechScope | null;
  readonly range: ContentRange | null;
}
export const EVERYWHERE: RuleScope = Object.freeze({ bookId: null, person: null, seriesId: null, genre: null, purpose: null, categoryId: null, speech: null, range: null });

/** `require` one result, or `forbid` any change. Free text has no action a program can check: it is `null` and stays advice. */
export type RuleAction = { readonly kind: 'require'; readonly result: string } | { readonly kind: 'forbid' };
export interface ArbitrationRule {
  readonly ruleId: string;
  readonly kind: 'mandatory' | 'external-fact' | 'local-decision' | 'agreement' | 'task' | 'preference';
  readonly layer: RuleLayer;
  readonly source: string;
  readonly version: string;
  readonly authority: { readonly force: 'mandatory' | 'editor' | 'learned'; readonly issuer: string | null };
  readonly scope: RuleScope;
  readonly action: RuleAction | null;
  readonly exceptions: readonly RuleScope[];
  readonly validity: { readonly from: string | null; readonly until: string | null; readonly withdrawn: boolean };
}
export interface ArbitrationPlace {
  readonly bookId: string;
  /** What the one reading point answered for this place. */
  readonly people: readonly BookPersonAnswer[];
  readonly seriesIds: readonly string[];
  readonly genre: string | null;
  readonly purpose: string | null;
  readonly categoryId: string | null;
  readonly speech: SpeechAttribution;
  readonly range: ContentRange;
  readonly at: string;
}

export type ExclusionReason = 'withdrawn' | 'expired' | 'not-in-force' | 'other-book' | 'person-unconfirmed' | 'other-person' | 'other-series'
  | 'other-genre' | 'other-purpose' | 'other-check' | 'other-speech' | 'other-place' | 'excepted';
export type ArbitrationOutcome =
  | 'proceed' | 'hold'
  /** Two rules of one layer disagree: both are shown, the words stay. */
  | 'undecided'
  /** A mandatory rule meets a protected place. */
  | 'escalate'
  | 'ask-reopen' | 'ask-replace' | 'check-fact'
  /** Something applies here that the program cannot check; only a batch must wait for it. */
  | 'unclear';
interface Because<Reason> { readonly rule: ArbitrationRule; readonly reason: Reason }
export interface Arbitration {
  readonly outcome: ArbitrationOutcome;
  readonly governing: readonly { readonly rule: ArbitrationRule }[];
  readonly overridden: readonly (Because<'lower-layer' | 'learned' | 'wider-scope'> & { readonly by: string })[];
  readonly excluded: readonly Because<ExclusionReason>[];
  readonly open: readonly { readonly rule: ArbitrationRule }[];
  readonly advice: readonly Because<'no-action' | 'speaker-unknown'>[];
  /** Claims to be mandatory without an issuer and version: listed for a decision, neither promoted nor demoted. */
  readonly unowned: readonly { readonly rule: ArbitrationRule }[];
}

export const overlaps = (a: ContentRange, b: ContentRange): boolean => a.blockId === b.blockId && a.fromGrapheme < b.toGrapheme && b.fromGrapheme < a.toGrapheme;
const differs = (wanted: string | null, actual: string | null): boolean => wanted !== null && wanted !== actual;

function outside(scope: RuleScope, place: ArbitrationPlace): ExclusionReason | 'speaker-unknown' | null {
  if (differs(scope.bookId, place.bookId)) return 'other-book';
  if (scope.person !== null) {
    const answer = place.people.find((person) => person.role === scope.person!.role);
    if (answer?.state !== 'confirmed') return 'person-unconfirmed';
    if (!personRuleReaches(answer, scope.person)) return 'other-person';
  }
  if (scope.seriesId !== null && !place.seriesIds.includes(scope.seriesId)) return 'other-series';
  if (differs(scope.genre, place.genre)) return 'other-genre';
  if (differs(scope.purpose, place.purpose)) return 'other-purpose';
  if (differs(scope.categoryId, place.categoryId)) return 'other-check';
  if (scope.range !== null && !overlaps(scope.range, place.range)) return 'other-place';
  const speech = place.speech;
  if (scope.speech === null) return null;
  if (scope.speech.kind === 'narration' || speech.state === 'narration') return (scope.speech.kind === 'narration') === (speech.state === 'narration') ? null : 'other-speech';
  // All speech is named whoever speaks. One speaker's is not, until that speaker is confirmed.
  if (scope.speech.kind === 'dialogue') return null;
  return speech.state === 'uncertain' ? 'speaker-unknown' : speech.speaker === scope.speech.name ? null : 'other-speech';
}

function leftOut(rule: ArbitrationRule, place: ArbitrationPlace): ExclusionReason | 'speaker-unknown' | null {
  const { from, until, withdrawn } = rule.validity;
  if (withdrawn) return 'withdrawn';
  if (until !== null && place.at >= until) return 'expired';
  if (from !== null && place.at < from) return 'not-in-force';
  return outside(rule.scope, place) ?? (rule.exceptions.some((exception) => outside(exception, place) === null) ? 'excepted' : null);
}

const samePerson = (a: RuleScope['person'], b: RuleScope['person']): boolean => a?.role === b?.role && a?.personId === b?.personId;
const within = (inner: RuleScope, outer: RuleScope): boolean =>
  (['bookId', 'seriesId', 'genre', 'purpose', 'categoryId'] as const).every((field) => outer[field] === null || outer[field] === inner[field]) &&
  (outer.person === null || samePerson(inner.person, outer.person)) &&
  (outer.speech === null || inner.speech !== null && (outer.speech.kind === inner.speech.kind
    ? outer.speech.kind !== 'speaker' || inner.speech.kind === 'speaker' && outer.speech.name === inner.speech.name
    : outer.speech.kind === 'dialogue' && inner.speech.kind === 'speaker')) &&
  (outer.range === null || inner.range !== null && outer.range.blockId === inner.range.blockId &&
    outer.range.fromGrapheme <= inner.range.fromGrapheme && outer.range.toGrapheme >= inner.range.toGrapheme);
/** Every place `a` covers is covered by `b`, and the reverse is false. A wider rule with exceptions of its own proves nothing. */
const narrower = (a: ArbitrationRule, b: ArbitrationRule): boolean => b.exceptions.length === 0 && within(a.scope, b.scope) && !within(b.scope, a.scope);

const conflict = (a: ArbitrationRule, b: ArbitrationRule): boolean => a.action!.kind === 'forbid' ? b.action!.kind === 'require'
  : b.action!.kind === 'forbid' || b.action!.result !== a.action!.result;
const order = (a: ArbitrationRule, b: ArbitrationRule): number => a.layer - b.layer || (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0);

export function arbitrate(rules: readonly ArbitrationRule[], place: ArbitrationPlace): Arbitration {
  const governing: ArbitrationRule[] = [], open: ArbitrationRule[] = [], overridden: Arbitration['overridden'][number][] = [];
  const excluded: Because<ExclusionReason>[] = [], advice: Arbitration['advice'][number][] = [], unowned: ArbitrationRule[] = [];
  const active: ArbitrationRule[] = [];
  for (const rule of [...rules].sort(order)) {
    const reason = leftOut(rule, place);
    if (reason === 'speaker-unknown') advice.push({ rule, reason });
    else if (reason !== null) excluded.push({ rule, reason });
    else if (rule.layer === 1 && !(rule.authority.force === 'mandatory' && rule.authority.issuer && rule.version)) unowned.push(rule);
    else if (rule.action === null) advice.push({ rule, reason: 'no-action' });
    else active.push(rule);
  }

  let special: ArbitrationOutcome | null = null;
  const lose = (rule: ArbitrationRule, by: ArbitrationRule, reason: 'lower-layer' | 'learned' | 'wider-scope'): void => { overridden.push({ rule, by: by.ruleId, reason }); };
  for (const layer of Object.values(RULE_LAYER)) {
    let standing = active.filter((rule) => rule.layer === layer).filter((rule) => {
      const above = [...governing, ...open].sort(order).find((other) => conflict(rule, other));
      if (above === undefined) return true;
      // The requirement is not waived and the protection is not broken: the editor decides between them.
      if (above.kind === 'mandatory' && layer <= RULE_LAYER.book && rule.action!.kind === 'forbid') { special = 'escalate'; open.push(rule); }
      else if (above.kind === 'external-fact') open.push(rule);
      else lose(rule, above, 'lower-layer');
      return false;
    });
    for (const learned of [false, true]) {
      let pending = standing.filter((rule) => (rule.authority.force === 'learned') === learned);
      while (pending.length > 0) {
        const tops = pending.filter((rule) => !pending.some((other) => conflict(rule, other) && narrower(other, rule)));
        const settledPlace = tops.filter((rule) => rule.action!.kind === 'forbid' && (rule.kind === 'agreement' || rule.kind === 'local-decision'));
        const tied = tops.filter((rule) => tops.some((other) => conflict(rule, other)));
        for (const rule of tops) {
          if (!tied.includes(rule)) { governing.push(rule); continue; }
          const held = settledPlace.find((other) => other !== rule && conflict(rule, other));
          if (rule.kind === 'task' && held !== undefined) {
            special ??= settledPlace.some((other) => other.kind === 'agreement') ? 'ask-reopen' : 'ask-replace';
            open.push(rule);
          } else if (settledPlace.includes(rule) && tied.every((other) => other === rule || other.kind === 'task' || !conflict(rule, other))) governing.push(rule);
          else open.push(rule);
        }
        pending = pending.filter((rule) => {
          if (tops.includes(rule)) return false;
          const by = tops.find((other) => conflict(rule, other) && narrower(other, rule));
          if (by !== undefined) {
            if (by.kind === 'agreement' && rule.kind === 'task') { special ??= 'ask-reopen'; open.push(rule); } else lose(rule, by, 'wider-scope');
          }
          return by === undefined;
        });
      }
      standing = standing.filter((rule) => {
        if (learned || rule.authority.force !== 'learned') return true;
        const by = [...governing, ...open].find((other) => other.layer === layer && conflict(rule, other));
        if (by !== undefined) lose(rule, by, 'learned');
        return by === undefined;
      });
    }
  }

  const outcome: ArbitrationOutcome = special ?? (governing.some((rule) => rule.kind === 'external-fact') ? 'check-fact'
    : governing.some((rule) => rule.action!.kind === 'forbid') ? 'hold' : open.length > 0 ? 'undecided'
    // House wording is optional everywhere; anything nearer the place waits for the editor.
    : advice.some(({ rule }) => rule.layer < RULE_LAYER.house) ? 'unclear' : 'proceed');
  const listed = (found: readonly ArbitrationRule[]) => [...found].sort(order).map((rule) => ({ rule }));
  return { outcome, governing: listed(governing), overridden: overridden.sort((a, b) => order(a.rule, b.rule)), excluded, open: listed(open), advice, unowned: listed(unowned) };
}
