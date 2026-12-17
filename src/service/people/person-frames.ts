import { MAX_BOOK_AUTHORS, MAX_BOOK_PERSON_NAME_CHARACTERS, MAX_BOOK_SUMMARY_FILTER_CHARACTERS, publicationText } from '../../shared/protocol.js';
import { PERSON_IDENTITY_OPERATIONS, type PersonIdentityOperation } from '../../shared/protocol/person-identity.js';
import { UUID_PATTERN, isRecord } from '../analysis/canonical.js';

/** The closed shape of each 跨书身份 request (Issue #1934, protocol 211). Whether a signature or a merge still stands is its owner's. */
type Rule = (value: unknown) => boolean;
const uuid: Rule = (value) => typeof value === 'string' && value.length === 36 && UUID_PATTERN.test(value);
const text = (maximum: number): Rule => (value) => { const read = publicationText(value, maximum); return read !== null && read === value && !/[\r\n]/u.test(read); };
const name = text(MAX_BOOK_PERSON_NAME_CHARACTERS);
const oneOf = (...values: string[]): Rule => (value) => values.includes(value as string);
const list = (rule: Rule, maximum: number): Rule => (value) => Array.isArray(value) && value.length <= maximum && value.every(rule);
const shape = (rules: Readonly<Record<string, Rule>>): Rule => (value) => isRecord(value) && Object.keys(value).length === Object.keys(rules).length &&
  Object.entries(rules).every(([key, rule]) => Object.hasOwn(value, key) && rule(value[key]));

const signature = { bookId: uuid, name };
const person = { ...signature, role: oneOf('author', 'editor') };
/** A person may sign many Books, each once for every name its list may hold. */
const MAX_ASSIGNMENTS = 500 * MAX_BOOK_AUTHORS;
const CHANGES: Readonly<Record<string, Rule>> = {
  confirm: shape({ kind: oneOf('confirm'), same: (value) => value === null || shape(signature)(value) }),
  merge: shape({ kind: oneOf('merge'), same: shape(signature) }),
  distinguish: shape({ kind: oneOf('distinguish'), other: shape(signature) }),
  withdraw: shape({ kind: oneOf('withdraw') }),
  chapters: shape({ kind: oneOf('chapters'), blockIds: list((value) => typeof value === 'string' && /^blk_[0-9a-f]{24}$/u.test(value), 500) }),
  split: shape({ kind: oneOf('split'), assignments: list(shape({ ...signature, to: oneOf('stay', 'apart', 'undecided') }), MAX_ASSIGNMENTS) }),
  'undo-merge': shape({ kind: oneOf('undo-merge'), mergeId: uuid }),
};
const FRAMES: { readonly [Name in PersonIdentityOperation]: Rule } = {
  inspectBookPersons: shape({ bookId: uuid }),
  inspectPersonProfile: shape(person),
  findPersonSignatures: shape({ ...person, text: text(MAX_BOOK_SUMMARY_FILTER_CHARACTERS) }),
  changeBookPerson: shape({ ...person, basis: (value) => Number.isSafeInteger(value) && (value as number) >= 0,
    change: (value) => isRecord(value) && typeof value.kind === 'string' && Object.hasOwn(CHANGES, value.kind) && CHANGES[value.kind]!(value) }),
};

export const isPersonIdentityOperation = (operation: string): operation is PersonIdentityOperation => PERSON_IDENTITY_OPERATIONS.some((name) => name === operation);
export const validPersonIdentityInput = (operation: PersonIdentityOperation, input: unknown): boolean => FRAMES[operation](input);
