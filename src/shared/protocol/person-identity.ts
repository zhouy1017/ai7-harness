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
