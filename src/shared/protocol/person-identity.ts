/**
 * 跨书身份 (Issue #1934; ADR 0116): the person an editor confirmed behind a signature. `author` answers with an `Author`
 * (`author_id`), `editor` with an `EditorProfile` (`editor_profile_id`); the two kinds never meet. An identity is no account and
 * no permission, and a name proves nothing: only these records say that two Books share a person.
 */
export type BookPersonRole = 'author' | 'editor';

/** One record a rule may be attached to, as it stands behind this Book's signature. */
export interface PersonRecordReach {
  readonly personId: string;
  /**
   * `null`: every rule attached to this record reaches the Book. Otherwise only a rule attached at or after this time does,
   * because the record came to this Book by a merge, or was split, at that moment (ADR 0116 §§3–4).
   */
  readonly rulesFrom: string | null;
}

/** Why no identity holds here. Every automatic rule that depends on the person is off under any of them. */
export type BookPersonGap = 'unlinked' | 'ambiguous' | 'coauthors-unclear' | 'withdrawn';

/** The one answer about who signed a Book in a role, at one place when a place was asked about. */
export type BookPersonAnswer =
  | { readonly state: 'confirmed'; readonly role: BookPersonRole; readonly personId: string; readonly signatures: ReadonlyArray<string>;
    /** The Book's own record first, then each one it was merged into; `personId` is the last. */
    readonly records: ReadonlyArray<PersonRecordReach> }
  | { readonly state: BookPersonGap; readonly role: BookPersonRole; readonly reason: string };

export const BOOK_PERSON_GAP_REASONS: Readonly<Record<BookPersonGap, string>> = {
  unlinked: '还没有确认这本书的署名是谁，按人沿用的规则不启用。',
  ambiguous: '这本书的署名对应哪一位还没有定，按人沿用的规则不启用。',
  'coauthors-unclear': '这本书由多人署名，这一处由谁负责还不明确，按人沿用的规则不启用。',
  withdrawn: '这本书的署名关联已撤销，按人沿用的规则已停用。',
};

/** Whether a rule attached to a person's record at `attachedAt` reaches the place this answer is about. */
export function personRuleReaches(answer: BookPersonAnswer, rule: { readonly personId: string; readonly attachedAt: string }): boolean {
  return answer.state === 'confirmed' && answer.records.some((record) => record.personId === rule.personId &&
    (record.rulesFrom === null || rule.attachedAt >= record.rulesFrom));
}

/** How one signature of the Book stands now. `unsettled`: its person was split and this Book was left open. */
export type SignatureState = 'unlinked' | 'confirmed' | 'unsettled' | 'withdrawn';

/** One signature of a Book, named as that Book's people record names it. */
export interface BookSignature { readonly bookId: string; readonly name: string }
export interface ResponsibleChapter { readonly blockId: string; readonly title: string }

/** A signature of another Book the editor may say is, or is not, the same person. An equal name only puts it on this list. */
export interface PersonCandidate extends BookSignature {
  readonly bookTitle: string;
  readonly confirmed: boolean;
  /** `same` and `different` are the editor's own earlier word. */
  readonly relation: 'open' | 'same' | 'different';
}
export const MAX_PERSON_CANDIDATES = 200;

export interface BookSignatureProjection {
  readonly role: BookPersonRole;
  readonly name: string;
  /** Its place in the Book's list, from 1. */
  readonly position: number;
  readonly state: SignatureState;
  /** Other Books of the same person now. */
  readonly otherBooks: number;
  readonly chapters: ReadonlyArray<ResponsibleChapter>;
  /** The same name in other Books, the undecided ones first, at most {@link MAX_PERSON_CANDIDATES}. */
  readonly candidates: ReadonlyArray<PersonCandidate>;
  /** How many other Books carry the name, and how many of them the editor has not decided about. */
  readonly sameName: { readonly total: number; readonly open: number };
}

/** A signature the Book no longer carries, with the last manuscript version that was worked on under it. */
export interface FormerSignature { readonly role: BookPersonRole; readonly name: string; readonly confirmed: boolean; readonly until: ManuscriptVersionMark | null }
export interface ManuscriptVersionMark { readonly revisionId: string; readonly createdAt: string }

export interface BookPersonsProjection {
  readonly bookId: string;
  readonly peopleVersion: number;
  /** What the editor's next act is held to: it moves whenever an identity anywhere does. */
  readonly basis: number;
  readonly signatures: ReadonlyArray<BookSignatureProjection>;
  /** What the one reading point answers for the whole Book in each role. */
  readonly answers: Readonly<Record<BookPersonRole, BookPersonAnswer['state']>>;
  readonly former: ReadonlyArray<FormerSignature>;
  /** The manuscript's chapters, offered when a Book has several people in one role. */
  readonly chapters: ReadonlyArray<ResponsibleChapter>;
}

export interface PersonBook extends BookSignature {
  readonly bookTitle: string;
  readonly chapters: ReadonlyArray<ResponsibleChapter>;
  /** The first and last manuscript version of the Book under this signature; `until` is `null` while it still stands. */
  readonly from: ManuscriptVersionMark | null;
  readonly until: ManuscriptVersionMark | null;
  readonly current: boolean;
}
export interface PersonMerge {
  readonly mergeId: string;
  readonly mergedAt: string;
  readonly undoneAt: string | null;
  /** The signatures each side went by when they were merged. */
  readonly kept: ReadonlyArray<string>;
  readonly joined: ReadonlyArray<string>;
}
export interface PersonAct { readonly at: string; readonly text: string }

/** 个人档案: one confirmed person, as the Books that carry their signature show them. */
export interface PersonProfileProjection {
  readonly bookId: string;
  readonly role: BookPersonRole;
  readonly basis: number;
  readonly signatures: ReadonlyArray<string>;
  readonly books: ReadonlyArray<PersonBook>;
  readonly merges: ReadonlyArray<PersonMerge>;
  /** Newest first. */
  readonly acts: ReadonlyArray<PersonAct>;
  /** What the editor wrote for this person (Issue #1935). `active`: in use, and it holds in this Book now. */
  readonly rules?: ReadonlyArray<{ readonly text: string; readonly categoryId: string; readonly active: boolean }>;
}

export type SplitChoice = 'stay' | 'apart' | 'undecided';
export type BookPersonChange =
  /** This signature is a person of their own, or the same person as another Book's signature. */
  | { readonly kind: 'confirm'; readonly same: BookSignature | null }
  /** Both are confirmed already: the two records become one until the merge is undone. */
  | { readonly kind: 'merge'; readonly same: BookSignature }
  | { readonly kind: 'distinguish'; readonly other: BookSignature }
  | { readonly kind: 'withdraw' }
  | { readonly kind: 'chapters'; readonly blockIds: ReadonlyArray<string> }
  /** Every signature of the person is assigned again. */
  | { readonly kind: 'split'; readonly assignments: ReadonlyArray<BookSignature & { readonly to: SplitChoice }> }
  | { readonly kind: 'undo-merge'; readonly mergeId: string };

export interface ChangeBookPersonInput extends BookSignature {
  readonly role: BookPersonRole;
  readonly basis: number;
  readonly change: BookPersonChange;
}

export interface PersonIdentityOperationMap {
  inspectBookPersons: { input: { bookId: string }; output: BookPersonsProjection };
  inspectPersonProfile: { input: BookSignature & { readonly role: BookPersonRole }; output: PersonProfileProjection };
  /** Signatures found by their name or their Book's title, for a person who signs under another name. */
  findPersonSignatures: { input: BookSignature & { readonly role: BookPersonRole; readonly text: string }; output: { bookId: string; found: ReadonlyArray<PersonCandidate>; total: number } };
  changeBookPerson: { input: ChangeBookPersonInput; output: { completionLabel: string; persons: BookPersonsProjection } };
}
export type PersonIdentityOperation = keyof PersonIdentityOperationMap;
export const PERSON_IDENTITY_OPERATIONS = ['inspectBookPersons', 'inspectPersonProfile', 'findPersonSignatures', 'changeBookPerson'] as const satisfies ReadonlyArray<PersonIdentityOperation>;
export type PersonIdentityRendererApi = { [Name in PersonIdentityOperation]: (input: PersonIdentityOperationMap[Name]['input']) => Promise<PersonIdentityOperationMap[Name]['output']> };
