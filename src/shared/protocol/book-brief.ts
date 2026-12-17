import { publicationText } from './deliverables.js';

/**
 * 本书编辑简报 (Issue #1872; ADR 0113 §2, editor surfaces §13.2): exactly five optional fields of one Book, versioned. An empty
 * field reads 未定 and is never guessed. The brief asks for no delivery purpose, removes no required check and grants nothing.
 */
export const BOOK_BRIEF_SCALES = { original: '原貌保留', light: '轻度规范', contemporary: '当代标准' } as const;
export type BookBriefScale = keyof typeof BOOK_BRIEF_SCALES;

/** 当前阶段: background for the editor and a later delivery's order, never a choice of checks. */
export const BOOK_BRIEF_STAGES = { 'first-review': '初审', structure: '结构调整', 'line-edit': '精编', proof: '校样' } as const;
export type BookBriefStage = keyof typeof BOOK_BRIEF_STAGES;

export const MAX_BOOK_BRIEF_GENRE_CHARACTERS = 60;
export const MAX_BOOK_BRIEF_PERIOD_CHARACTERS = 80;
export const MAX_BOOK_BRIEF_STYLE_CHARACTERS = 200;
export const BOOK_BRIEF_UNDECIDED = '未定';

/** One of this Book's own 作者 or 责编, named as its people record names them. The name alone is never an identity shared with another Book. */
export interface BookBriefPerson { readonly field: 'authors' | 'editors'; readonly name: string }
/** `sharedWith`: how many other Books the editor confirmed the same person in (Issue #1934); left out while nobody is confirmed. */
export interface BookBriefOfferedPerson extends BookBriefPerson { readonly sharedWith?: number }

/** `作者 周一`, and once the person is confirmed what stands behind the name. */
export function bookBriefPersonText(person: BookBriefOfferedPerson): string {
  const name = `${person.field === 'authors' ? '作者' : '责编'} ${person.name}`;
  return person.sharedWith === undefined ? name : `${name}（${person.sharedWith === 0 ? '已确认' : `已确认，另有 ${person.sharedWith} 本书`}）`;
}

export interface BookBriefFields {
  readonly genre: string | null;
  readonly period: { readonly background: string | null; readonly scale: BookBriefScale | null };
  readonly protectedStyle: string | null;
  readonly stage: BookBriefStage | null;
  readonly people: ReadonlyArray<BookBriefPerson>;
}

export const EMPTY_BOOK_BRIEF: BookBriefFields = Object.freeze({
  genre: null, period: Object.freeze({ background: null, scale: null }), protectedStyle: null, stage: null, people: Object.freeze([]),
});

/** The three fields a request can carry, and the only ones one launch may set for itself. */
export const BOOK_BRIEF_CARRIED_FIELDS = ['genre', 'period', 'protectedStyle'] as const;
export type BookBriefCarriedField = (typeof BOOK_BRIEF_CARRIED_FIELDS)[number];
export type BookBriefOverride = Partial<Pick<BookBriefFields, BookBriefCarriedField>>;

export const BOOK_BRIEF_FIELD_LABELS = {
  genre: '作品体裁', period: '年代与语体尺度', protectedStyle: '作者风格禁区', stage: '当前阶段', people: '关联作者与责编',
} as const satisfies Record<keyof BookBriefFields, string>;

export interface BookBriefProjection {
  readonly bookId: string;
  /** 0 before the first save: every field 未定. */
  readonly version: number;
  readonly recordedAt: string | null;
  readonly fields: BookBriefFields;
  /** The Book's 作者 and 责编 now, which the form offers. */
  readonly offeredPeople: ReadonlyArray<BookBriefOfferedPerson>;
}

/** What a launch says about the brief: the version its editor saw, and what holds for this one task alone. */
export interface BookBriefLaunchChoice {
  readonly expectedVersion: number;
  readonly onlyThisRun?: BookBriefOverride;
}

/** The exact brief one launch was made under. It never moves when the Book's brief does. */
export interface BookBriefPin {
  readonly schema: 'ai7.book-brief-pin/1';
  readonly bookId: string;
  readonly versionId: string | null;
  readonly version: number;
  readonly digest: string | null;
  readonly fields: BookBriefFields;
  readonly onlyThisRun: ReadonlyArray<BookBriefCarriedField>;
}

export interface BookBriefCategoryUse {
  readonly categoryId: string;
  readonly label: string;
  readonly carried: boolean;
  /** Why the brief did not go with this check's requests; `null` when it did. */
  readonly reason: string | null;
}

/** `conflict` and `not-carried` change what the results can be relied on for; `background` only explains a field. */
export interface BookBriefNotice { readonly kind: 'undecided' | 'conflict' | 'not-carried' | 'background'; readonly text: string }

/** One launch's brief as the editor reads it back: what was chosen, what each check carried, and what stayed out and why. */
export interface BookBriefUseProjection {
  readonly version: number;
  readonly fields: BookBriefFields;
  readonly onlyThisRun: ReadonlyArray<BookBriefCarriedField>;
  readonly categories: ReadonlyArray<BookBriefCategoryUse>;
  readonly notices: ReadonlyArray<BookBriefNotice>;
}

export interface BookBriefOperationMap {
  /** The Book's brief now and, with `reviewRunId`, what that Review Run was started under. */
  inspectBookBrief: {
    input: { bookId: string; reviewRunId: string | null };
    output: { brief: BookBriefProjection; run: { reviewRunId: string; use: BookBriefUseProjection | null } | null };
  };
  updateBookBrief: {
    input: { bookId: string; expectedVersion: number; fields: BookBriefFields };
    output: { outcome: 'recorded' | 'unchanged'; completionLabel: '编辑简报已保存，下次启动生效' | '编辑简报没有变化'; brief: BookBriefProjection };
  };
}

const record = (value: unknown, keys: ReadonlyArray<string>): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

/** One line of the editor's words, NFC and trimmed; `undefined` when it cannot be recorded. */
function line(value: unknown, maximum: number): string | null | undefined {
  if (value === null) return null;
  const text = publicationText(value, maximum);
  return text === null || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) ? undefined : text;
}

function period(value: unknown): BookBriefFields['period'] | undefined {
  if (!record(value, ['background', 'scale'])) return undefined;
  const background = line(value.background, MAX_BOOK_BRIEF_PERIOD_CHARACTERS);
  const scale = value.scale;
  if (background === undefined || !(scale === null || (typeof scale === 'string' && Object.hasOwn(BOOK_BRIEF_SCALES, scale)))) return undefined;
  return { background, scale: scale as BookBriefScale | null };
}

/** The five fields as they are recorded, or `null` for anything that is not exactly them. */
export function readBookBriefFields(value: unknown): BookBriefFields | null {
  if (!record(value, ['genre', 'period', 'protectedStyle', 'stage', 'people'])) return null;
  const genre = line(value.genre, MAX_BOOK_BRIEF_GENRE_CHARACTERS);
  const scale = period(value.period);
  const protectedStyle = line(value.protectedStyle, MAX_BOOK_BRIEF_STYLE_CHARACTERS);
  if (genre === undefined || scale === undefined || protectedStyle === undefined ||
      !(value.stage === null || (typeof value.stage === 'string' && Object.hasOwn(BOOK_BRIEF_STAGES, value.stage))) || !Array.isArray(value.people)) return null;
  const people: BookBriefPerson[] = [];
  for (const entry of value.people) {
    if (!record(entry, ['field', 'name']) || (entry.field !== 'authors' && entry.field !== 'editors')) return null;
    const name = line(entry.name, 40);
    if (typeof name !== 'string' || people.some((person) => person.field === entry.field && person.name === name)) return null;
    people.push({ field: entry.field, name });
  }
  return { genre, period: scale, protectedStyle, stage: value.stage as BookBriefStage | null, people };
}

/** What one launch sets for itself: one to three of the carried fields, and no other. */
export function readBookBriefLaunchChoice(value: unknown): BookBriefLaunchChoice | null {
  const withOverride = typeof value === 'object' && value !== null && Object.hasOwn(value, 'onlyThisRun');
  if (!record(value, withOverride ? ['expectedVersion', 'onlyThisRun'] : ['expectedVersion']) ||
      !Number.isSafeInteger(value.expectedVersion) || (value.expectedVersion as number) < 0) return null;
  const expectedVersion = value.expectedVersion as number;
  if (!withOverride) return { expectedVersion };
  const raw = value.onlyThisRun;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || Object.keys(raw).length === 0 ||
      !Object.keys(raw).every((key) => BOOK_BRIEF_CARRIED_FIELDS.some((field) => field === key))) return null;
  const fields = readBookBriefFields({ ...EMPTY_BOOK_BRIEF, ...raw });
  if (fields === null) return null;
  return { expectedVersion, onlyThisRun: Object.fromEntries(Object.keys(raw).map((key) => [key, fields[key as BookBriefCarriedField]])) as BookBriefOverride };
}

export function bookBriefFieldText(fields: BookBriefFields, field: keyof BookBriefFields): string {
  switch (field) {
    case 'period': {
      const parts = [fields.period.background, fields.period.scale === null ? null : BOOK_BRIEF_SCALES[fields.period.scale]].filter((part) => part !== null);
      return parts.length === 0 ? BOOK_BRIEF_UNDECIDED : fields.period.scale === null ? `${parts[0]!} · 尺度${BOOK_BRIEF_UNDECIDED}` : parts.join(' · ');
    }
    case 'stage': return fields.stage === null ? BOOK_BRIEF_UNDECIDED : BOOK_BRIEF_STAGES[fields.stage];
    case 'people': return fields.people.length === 0 ? '未关联'
      : fields.people.map((person) => bookBriefPersonText({ field: person.field, name: person.name })).join('、');
    default: return fields[field] ?? BOOK_BRIEF_UNDECIDED;
  }
}

export const BRIEF_LOCAL_CHECK_REASON = '在本机按规则比对，不读取简报';
export const BRIEF_ROUTE_REASON = '当前模型服务路线不允许发送本书简报';

/** What the editor must know about these fields and these checks: the form says it before a start, the service after. */
export function bookBriefNotices(fields: BookBriefFields, categories: ReadonlyArray<BookBriefCategoryUse>): BookBriefNotice[] {
  const carried = categories.filter((entry) => entry.carried);
  const withheld = categories.filter((entry) => entry.reason === BRIEF_ROUTE_REASON);
  const local = categories.filter((entry) => entry.reason === BRIEF_LOCAL_CHECK_REASON);
  const named = (entries: ReadonlyArray<BookBriefCategoryUse>): string => entries.map((entry) => `「${entry.label}」`).join('');
  const { scale } = fields.period;
  const notices: BookBriefNotice[] = [];
  const say = (kind: BookBriefNotice['kind'], text: string): void => { notices.push({ kind, text }); };
  if (carried.length > 0 && scale === null) say('undecided', `${BOOK_BRIEF_FIELD_LABELS.period}未定：不按当代写法统一，拿不准的表述以提问列出。`);
  if (scale === 'original' && carried.some((entry) => entry.categoryId === 'typos-and-usage')) {
    say('conflict', `「${BOOK_BRIEF_SCALES.original}」与规范用语的统一写法冲突时，以${BOOK_BRIEF_SCALES.original}为准：有疑义处只提问，不给替换。`);
  }
  if (local.length > 0 && (fields.protectedStyle !== null || scale === 'original' || scale === 'light')) {
    say('not-carried', `${named(local)}${BRIEF_LOCAL_CHECK_REASON}；涉及旧时写法或作者风格的建议请逐条核对。`);
  }
  if (withheld.length > 0) say('not-carried', `${named(withheld)}未携带简报：${BRIEF_ROUTE_REASON}。`);
  if (fields.protectedStyle !== null) say('background', '风格禁区只保护写明的范围；范围不清时逐处提问，不作整本豁免。');
  if (fields.stage !== null) say('background', `${BOOK_BRIEF_FIELD_LABELS.stage}只作工作背景，不减少检查，也不随请求发出。`);
  if (fields.people.length > 0) say('background', '关联作者与责编只用本书记录，姓名不随请求发出。');
  return notices;
}
