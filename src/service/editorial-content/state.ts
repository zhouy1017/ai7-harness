import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { EDITORIAL_CONTENT_GROUP_IDS, type ContentGap, type EditorialContentGroupId, type EditorialContentPin, type EditorialContentPinCheck, type EditorialContentView } from '../../shared/protocol/editorial-content.js';
import { appendOnly } from '../append-only.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { EditorialContentError, contentCycles, contentDigest, contentGap, type ContentCatalogue, type ContentGroup, type ContentRule } from './catalogue.js';

/**
 * The editor's choices over the built-in content: one append-only ledger beside the immutable base. House and Book choices stay
 * separate rows, each names the version it was made against, and a withdrawal is never taken back. A store without the relation
 * reads as having no choice, and refuses to record one.
 */
export const EDITORIAL_CONTENT_SCHEMA_SQL = {
  editorial_content_events: `CREATE TABLE editorial_content_events (
  event_id TEXT PRIMARY KEY,
  sequence INTEGER NOT NULL UNIQUE CHECK(sequence >= 1),
  book_id TEXT REFERENCES books(book_id),
  group_id TEXT NOT NULL CHECK(group_id IN ('K01', 'K02', 'K03', 'K04', 'K05')),
  group_version INTEGER NOT NULL CHECK(group_version >= 1),
  rule_id TEXT,
  action TEXT NOT NULL CHECK(action IN ('enable', 'disable', 'adopt', 'withdraw')),
  reason TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  CHECK(action IN ('enable', 'disable') OR (book_id IS NULL AND rule_id IS NULL))
) STRICT`,
} as const;
export const EDITORIAL_CONTENT_TRIGGER_SQL: Readonly<Record<string, string>> = appendOnly({ editorial_content_events: 'EDITORIAL_CONTENT_LEDGER_IMMUTABLE' });

/** For the schema owner (#1872): create the relation and its guards in the caller's open transaction. */
export function installEditorialContentSchema(db: DatabaseSync): void {
  for (const sql of [...Object.values(EDITORIAL_CONTENT_SCHEMA_SQL), ...Object.values(EDITORIAL_CONTENT_TRIGGER_SQL)]) db.exec(sql);
}

/**
 * Only called inside the database merge transaction, after the selected Books have been inserted with their original IDs (ADR 0079
 * §1.5). A Book's own choices come with it, each the same event, appended in their own order after everything recorded here; the
 * source house's choices and withdrawals stay behind, and none of this house's is touched.
 */
export function importBookContentChoices(db: DatabaseSync, selectedBook: (bookId: string) => boolean): number {
  const length = (schema: 'main' | 'src'): number => {
    const { total, last } = db.prepare(`SELECT count(*) AS total, coalesce(max(sequence), 0) AS last FROM ${schema}.editorial_content_events`).get() as { total: number; last: number };
    if (total !== last) throw new EditorialContentError('EDITORIAL_CONTENT_RECORD_INVALID', '内置内容的选择记录不完整。');
    return last;
  };
  // A merge prepared before an upgrade runs on two stores from before this relation: no Book there has made a choice.
  if (db.prepare("SELECT 1 FROM src.sqlite_schema WHERE type = 'table' AND name = 'editorial_content_events'").get() === undefined) return 0;
  length('src');
  const insert = db.prepare('INSERT INTO main.editorial_content_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  let sequence = length('main'), imported = 0;
  for (const row of db.prepare(`SELECT event_id, book_id, group_id, group_version, rule_id, action, reason, recorded_at
    FROM src.editorial_content_events WHERE book_id IS NOT NULL ORDER BY sequence`).iterate()) {
    if (!selectedBook(String(row.book_id))) continue;
    insert.run(row.event_id!, ++sequence, row.book_id!, row.group_id!, row.group_version!, row.rule_id!, row.action!, row.reason!, row.recorded_at!);
    imported += 1;
  }
  return imported;
}

interface ChoiceEvent {
  readonly sequence: number; readonly bookId: string | null; readonly groupId: EditorialContentGroupId; readonly version: number;
  readonly ruleId: string | null; readonly action: 'enable' | 'disable' | 'adopt' | 'withdraw';
}
export interface ContentChoice {
  readonly bookId: string | null; readonly groupId: EditorialContentGroupId; readonly version: number; readonly ruleId: string | null;
  readonly action: 'enable' | 'disable' | 'adopt' | 'withdraw'; readonly reason: string;
  /** `EditorialContentView.sequence` of the view the editor decided on. */
  readonly expectedSequence: number;
}

/** One group as it stands for one Book: the version in use, its rules after both layers of choices, and what stops it. */
export interface EffectiveGroup {
  readonly group: ContentGroup;
  readonly state: 'ready' | 'disabled' | 'withdrawn' | 'isolated';
  readonly gaps: readonly ContentGap[];
  readonly rules: readonly { readonly rule: ContentRule; readonly enabled: boolean; readonly decidedBy: 'base' | 'house' | 'book' }[];
  readonly update: { readonly version: number; readonly conflicts: readonly string[] } | null;
}

const latest = (events: readonly ChoiceEvent[], test: (event: ChoiceEvent) => boolean): ChoiceEvent | undefined => events.findLast(test);

export class EditorialContentState {
  readonly #db: DatabaseSync;
  readonly #catalogue: ContentCatalogue;
  constructor(db: DatabaseSync, catalogue: ContentCatalogue) { this.#db = db; this.#catalogue = catalogue; }

  #present(): boolean { return this.#db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'editorial_content_events'").get() !== undefined; }
  #events(bookId: string | null): ChoiceEvent[] {
    if (!this.#present()) return [];
    return this.#db.prepare(`SELECT sequence, book_id AS bookId, group_id AS groupId, group_version AS version, rule_id AS ruleId, action
      FROM editorial_content_events WHERE book_id IS NULL OR book_id = ? ORDER BY sequence`).all(bookId) as unknown as ChoiceEvent[];
  }
  sequence(): number { return this.#present() ? Number(this.#db.prepare('SELECT coalesce(max(sequence), 0) AS n FROM editorial_content_events').get()!.n) : 0; }

  record(choice: ContentChoice): void {
    const group = this.#catalogue.groups.find((entry) => entry.groupId === choice.groupId && entry.version === choice.version);
    const refuse = (code: string, message: string): never => { throw new EditorialContentError(code, message); };
    if (!this.#present()) refuse('EDITORIAL_CONTENT_STATE_UNAVAILABLE', '这份数据还不能保存内置内容的选择，内容按默认设置使用。');
    if (group === undefined) return refuse('EDITORIAL_CONTENT_VERSION_UNAVAILABLE', '没有这一版内置内容。');
    if (choice.ruleId !== null && !group.rules.some((rule) => rule.id === choice.ruleId)) refuse('EDITORIAL_CONTENT_RULE_UNKNOWN', '这一版内容里没有这条规则。');
    if (choice.reason.trim() === '' && choice.action === 'withdraw') refuse('EDITORIAL_CONTENT_REASON_REQUIRED', '请写明撤回的原因。');
    if (choice.action === 'adopt') {
      if (this.#withdrawn(this.#events(null), group)) refuse('EDITORIAL_CONTENT_WITHDRAWN', '这一版已经撤回，不能重新启用。');
      if (group.gaps.length > 0) throw new EditorialContentError('EDITORIAL_CONTENT_ISOLATED', '这一版内容还不能使用。', group.gaps);
    }
    this.#db.exec('SAVEPOINT editorial_content_choice');
    try {
      if (this.sequence() !== choice.expectedSequence) refuse('EDITORIAL_CONTENT_STATE_CHANGED', '内置内容的设置刚有变动，请重新查看后再决定。');
      this.#db.prepare('INSERT INTO editorial_content_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), choice.expectedSequence + 1,
        choice.bookId, choice.groupId, choice.version, choice.ruleId, choice.action, choice.reason, new Date().toISOString());
      this.#db.exec('RELEASE editorial_content_choice');
    } catch (error) {
      this.#db.exec('ROLLBACK TO editorial_content_choice; RELEASE editorial_content_choice');
      throw error;
    }
  }

  #withdrawn(events: readonly ChoiceEvent[], group: ContentGroup): boolean {
    return events.some((event) => event.action === 'withdraw' && event.groupId === group.groupId && event.version === group.version);
  }

  /** The version in use: the one the editor adopted, or the newest that disturbs no local choice. */
  #choose(events: readonly ChoiceEvent[], id: EditorialContentGroupId): { group: ContentGroup; update: EffectiveGroup['update'] } | null {
    const versions = this.#catalogue.groups.filter((group) => group.groupId === id).sort((a, b) => b.version - a.version);
    const usable = versions.filter((group) => group.gaps.length === 0 && !this.#withdrawn(events, group));
    const newest = usable[0];
    if (newest === undefined) return versions[0] === undefined ? null : { group: versions[0], update: null };
    const own = events.filter((event) => event.groupId === id);
    const basis = latest(own, (event) => event.action === 'adopt') ?? latest(own, (event) => event.action !== 'withdraw');
    const held = usable.find((group) => group.version === basis?.version);
    // A missing edition cannot establish that the replacement preserves the editor's choices.
    const original = versions.find(group => group.version === basis?.version);
    if (original?.gaps.length) return { group: original, update: null };
    if (basis && !original) {
      const gap = contentGap('FILE_MISSING', id, `原先选用的第${basis.version}版已经不在，请先核对第${newest.version}版再选用。`);
      return { group: { ...newest, gaps: [gap] }, update: null };
    }
    if (held === undefined || held.version >= newest.version) return { group: held ?? newest, update: null };
    const conflicts = held.rules.filter((rule) => own.some((event) => event.ruleId === rule.id) &&
      contentDigest(rule) !== contentDigest(newest.rules.find((next) => next.id === rule.id) ?? null)).map((rule) => rule.id);
    const keep = basis!.action === 'adopt' || conflicts.length > 0;
    return keep ? { group: held, update: { version: newest.version, conflicts } } : { group: newest, update: null };
  }

  effective(bookId: string | null): EffectiveGroup[] {
    const events = this.#events(bookId);
    const chosen = EDITORIAL_CONTENT_GROUP_IDS.flatMap((id) => this.#choose(events, id) ?? []);
    const cycles = contentCycles(chosen.map((entry) => entry.group));
    const built = new Map<EditorialContentGroupId, EffectiveGroup>();
    const decide = (group: ContentGroup, ruleId: string | null): { enabled: boolean; decidedBy: 'base' | 'house' | 'book' } => {
      const own = (event: ChoiceEvent): boolean => event.groupId === group.groupId && event.ruleId === ruleId && (event.action === 'enable' || event.action === 'disable');
      const book = bookId === null ? undefined : latest(events, (event) => own(event) && event.bookId === bookId);
      const choice = book ?? latest(events, (event) => own(event) && event.bookId === null);
      return choice === undefined ? { enabled: ruleId !== null || group.enabledByDefault, decidedBy: 'base' } : { enabled: choice.action === 'enable', decidedBy: book === undefined ? 'house' : 'book' };
    };
    const build = (id: EditorialContentGroupId): EffectiveGroup | undefined => {
      const known = built.get(id);
      if (known !== undefined) return known;
      const entry = chosen.find((item) => item.group.groupId === id);
      if (entry === undefined) return undefined;
      const { group, update } = entry;
      const gaps = [...group.gaps];
      let state: EffectiveGroup['state'] = gaps.length > 0 ? 'isolated' : 'ready';
      if (this.#withdrawn(events, group)) { state = 'withdrawn'; gaps.push(contentGap('WITHDRAWN', id, '这一版已经撤回，不再使用；原有记录仍可查看。')); }
      else if (state === 'ready' && !decide(group, null).enabled) { state = 'disabled'; gaps.push(contentGap('DISABLED', id, '已经停用，这部分没有检查。')); }
      if (cycles.has(id)) { state = 'isolated'; gaps.push(contentGap('DEPENDENCY_CYCLE', id, '与所需内容互相依赖，不能使用。')); }
      else for (const need of group.requires) {
        const other = build(need.groupId);
        const code = other === undefined || other.state !== 'ready' ? 'DEPENDENCY_MISSING' : other.group.version !== need.version ? 'DEPENDENCY_VERSION' : null;
        if (code === null) continue;
        gaps.push(contentGap(code, id, code === 'DEPENDENCY_MISSING' ? `需要先启用${need.groupId}，现在没有运行。` : `需要${need.groupId}第${need.version}版，现用的是第${other!.group.version}版。`));
        if (state === 'ready') state = 'isolated';
      }
      const result: EffectiveGroup = { group, state, gaps, update, rules: group.rules.map((rule) => ({ rule, ...decide(group, rule.id) })) };
      built.set(id, result);
      return result;
    };
    return EDITORIAL_CONTENT_GROUP_IDS.flatMap((id) => build(id) ?? []);
  }

  /** Like decide(), count an explicit choice even when its value matches the default or the version changed.
   * A rule and its group have separate switches. Dependencies still govern whether a check runs. */
  #houseImpact() {
    const total = Number(this.#db.prepare('SELECT count(*) AS n FROM books').get()!.n);
    const overrides = this.#present() ? this.#db.prepare(`SELECT group_id, rule_id, count(DISTINCT book_id) AS n
      FROM editorial_content_events JOIN books USING(book_id)
      WHERE action IN ('enable', 'disable') GROUP BY group_id, rule_id`).all() : [];
    return (group: EditorialContentGroupId, rule: string | null) => ({
      inheritingBookCount: total - Number(overrides.find(row => row.group_id === group && row.rule_id === rule)?.n ?? 0),
    });
  }

  inspect(bookId: string | null): EditorialContentView {
    const impact = bookId === null ? this.#houseImpact() : () => ({});
    return {
      language: 'zh-CN', sources: this.#catalogue.sources, sequence: this.sequence(),
      distribution: { cleared: false, gaps: ['签名格式尚未确定。', '安装版与便携版的原包还没有逐项核对。', ...this.#catalogue.sources.filter((source) => !source.cleared).map((source) => `${source.title}：${source.gaps.join('；')}。`)] },
      groups: this.effective(bookId).map(({ group, state, gaps, update, rules }) => ({
        ...impact(group.groupId, null),
        groupId: group.groupId, version: group.version, title: group.title, state, digest: group.digest, files: group.files, requires: group.requires,
        applicability: group.applicability, exceptions: group.exceptions, gaps, update,
        rules: rules.map(({ rule, enabled, decidedBy }) => ({ ...impact(group.groupId, rule.id),
          ruleId: rule.id, version: rule.version, title: rule.title, limit: rule.limit, enabled, decidedBy, applies: rule.applies, exclusions: rule.exclusions })),
      })),
    };
  }

  /** Freeze what one task uses. Content that cannot run is named in `gaps`, never left out silently. */
  freeze(bookId: string | null): EditorialContentPin {
    const groups = this.effective(bookId);
    const ready = groups.filter((entry) => entry.state === 'ready');
    const body = {
      schema: 'ai7.editorial-content.pin/1' as const, language: 'zh-CN' as const,
      groups: ready.map(({ group }) => ({ groupId: group.groupId, version: group.version, digest: group.digest })),
      rulesOff: ready.flatMap((entry) => entry.rules.filter((rule) => !rule.enabled).map((rule) => rule.rule.id)),
      gaps: [...groups.filter((entry) => entry.state !== 'ready').flatMap((entry) => entry.gaps),
        ...EDITORIAL_CONTENT_GROUP_IDS.filter(id => !groups.some(entry => entry.group.groupId === id))
          .map(id => contentGap('FILE_MISSING', id, `${id}的内置内容已经不在，这部分没有检查。`))],
    };
    return { ...body, digest: sha256Hex(canonicalJson(body)) };
  }

  /** The pinned groups with exactly their pinned bytes. A withdrawn or missing version stops its group, and those that need it. */
  open(pin: EditorialContentPin): { readonly groups: ReadonlyMap<EditorialContentGroupId, ContentGroup>; readonly gaps: readonly ContentGap[]; enabled(ruleId: string): boolean } {
    const { digest, ...body } = pin;
    if (digest !== sha256Hex(canonicalJson(body))) throw new EditorialContentError('EDITORIAL_CONTENT_PIN_INVALID', '任务记录的内容版本已损坏，请重新开始这项检查。');
    const events = this.#events(null);
    const groups = new Map<EditorialContentGroupId, ContentGroup>();
    const gaps = [...pin.gaps];
    for (const entry of pin.groups) {
      const group = this.#catalogue.groups.find((item) => item.groupId === entry.groupId && item.version === entry.version);
      if (group === undefined || group.gaps.length > 0) gaps.push(contentGap('FILE_MISSING', entry.groupId, `这项任务使用的第${entry.version}版已经不在，不能重新检查。`));
      else if (group.digest !== entry.digest) gaps.push(contentGap('DIGEST_MISMATCH', entry.groupId));
      else if (this.#withdrawn(events, group)) gaps.push(contentGap('WITHDRAWN', entry.groupId, '这一版已经撤回，不再使用；原有记录仍可查看。'));
      else groups.set(entry.groupId, group);
    }
    for (let dropped = true; dropped;) {
      dropped = false;
      for (const [id, group] of groups) if (group.requires.some((need) => groups.get(need.groupId)?.version !== need.version)) {
        groups.delete(id); dropped = true;
        gaps.push(contentGap('DEPENDENCY_MISSING', id, '所需内容已经不能使用，这部分没有检查。'));
      }
    }
    return { groups, gaps, enabled: (ruleId) => !pin.rulesOff.includes(ruleId) };
  }

  /** Compare a kept pin with today's content, so a result made under it is marked instead of silently reused. */
  check(pin: EditorialContentPin, bookId: string | null): EditorialContentPinCheck {
    const now = this.freeze(bookId);
    const usable = this.open(pin).groups;
    const withdrawn = this.#events(null);
    const changes: EditorialContentPinCheck['changes'][number][] = [];
    for (const entry of pin.groups) {
      const current = now.groups.find((item) => item.groupId === entry.groupId);
      const old = this.#catalogue.groups.find((item) => item.groupId === entry.groupId && item.version === entry.version);
      const recheckable = usable.has(entry.groupId);
      if (old !== undefined && this.#withdrawn(withdrawn, old)) changes.push({ groupId: entry.groupId, code: 'WITHDRAWN', recheckable, message: `${entry.groupId}第${entry.version}版已经撤回，据它得出的结论回到待核。` });
      else if (old === undefined || old.gaps.length > 0 || old.digest !== entry.digest) changes.push({ groupId: entry.groupId, code: 'VERSION_UNAVAILABLE', recheckable, message: `${entry.groupId}第${entry.version}版已经不在，原结果不能重新检查。` });
      else if (current !== undefined && current.version !== entry.version) changes.push({ groupId: entry.groupId, code: 'VERSION_CHANGED', recheckable, message: `${entry.groupId}现用第${current.version}版，这项结果出自第${entry.version}版。` });
      else if (current === undefined) changes.push({ groupId: entry.groupId, code: 'CHOICES_CHANGED', recheckable, message: `${entry.groupId}现在没有启用。` });
    }
    for (const entry of now.groups) if (!pin.groups.some((item) => item.groupId === entry.groupId)) changes.push({ groupId: entry.groupId, code: 'CHOICES_CHANGED', recheckable: true, message: `${entry.groupId}现在已经启用，这项结果没有用到它。` });
    const moved = [...new Set([...pin.rulesOff.filter((id) => !now.rulesOff.includes(id)), ...now.rulesOff.filter((id) => !pin.rulesOff.includes(id))])];
    for (const ruleId of moved) {
      const group = this.#catalogue.groups.find((item) => item.rules.some((rule) => rule.id === ruleId));
      if (group !== undefined && !changes.some((change) => change.groupId === group.groupId)) changes.push({ groupId: group.groupId, code: 'CHOICES_CHANGED', recheckable: usable.has(group.groupId), message: `${ruleId}的启用状态已经改变。` });
    }
    return { state: changes.length === 0 ? 'current' : 'changed', changes };
  }
}
