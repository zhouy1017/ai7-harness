import type { DatabaseSync } from 'node:sqlite';
import type { GlobalMemoryItem, RulePerson, RulePersonChoice } from '../../shared/protocol/global-agent.js';
import { personRuleReaches, type BookPersonRole, type BookSignature, type PersonProfileProjection } from '../../shared/protocol/person-identity.js';
import { readBookPerson } from '../people/book-person.js';
import { PersonRecords } from '../people/person-records.js';

const COLUMN = { author: 'author_id', editor: 'editor_profile_id' } as const;

/**
 * The people a rule can be written for (Issue #1935; ADR 0115 §1 layers 4 and 5), read once. Who signs a Book comes from the identity
 * records alone; a name is only what the editor reads. Whether a rule holds in one Book is `readBookPerson`'s answer.
 */
export class RulePeople {
  readonly #records: PersonRecords;
  readonly #present: boolean;
  constructor(private readonly db: DatabaseSync) {
    this.#records = new PersonRecords(db);
    this.#present = PersonRecords.present(db);
  }

  /** The confirmed person behind a signature now, or `null`. */
  confirmed(role: BookPersonRole, { bookId, name }: BookSignature): string | null {
    const link = this.#present ? this.#records.standing(bookId, role, name) : null;
    return link?.state === 'confirmed' ? this.#records.graph(role).root(link.personId) : null;
  }

  #holders(role: BookPersonRole, personId: string): BookSignature[] {
    const graph = this.#records.graph(role), root = graph.root(personId);
    return this.#records.linkedBooks(role, graph.members(root)).flatMap((bookId) => this.#records.signatures(bookId, role)
      .filter((name) => this.confirmed(role, { bookId, name }) === root).map((name) => ({ bookId, name })));
  }
  #titles(bookIds: Iterable<string>): string[] {
    return [...new Set(bookIds)].map((bookId) => String(this.db.prepare('SELECT title FROM books WHERE book_id = ?').get(bookId)!.title));
  }

  choices(): RulePersonChoice[] {
    return !this.#present ? [] : (['author', 'editor'] as const).flatMap((role) => {
      const graph = this.#records.graph(role);
      const roots = new Set(this.db.prepare(`SELECT DISTINCT ${COLUMN[role]} AS id FROM book_person_links WHERE role = ?`).all(role).map((row) => graph.root(String(row.id))));
      return [...roots].flatMap((root): RulePersonChoice[] => {
        const holders = this.#holders(role, root);
        return holders.length === 0 ? [] : [{ role, signature: holders[0]!, ...this.#reach(role, holders, null) }];
      });
    });
  }

  /** Whose rule it is and the Books it holds in now. None means it is paused: the link was withdrawn, or the person was divided. */
  reach(person: RulePerson): NonNullable<GlobalMemoryItem['reach']> {
    return this.#reach(person.role, this.#present ? this.#holders(person.role, person.personId) : [], person);
  }
  /** `person` is the rule as it was attached; without one, a rule written now. */
  #reach(role: BookPersonRole, holders: readonly BookSignature[], person: RulePerson | null): NonNullable<GlobalMemoryItem['reach']> {
    const answers = [...new Set(holders.map(({ bookId }) => bookId))].map((bookId) => ({ bookId, answer: readBookPerson(this.db, { bookId, role }) }));
    const titles = (chosen: typeof answers): string[] => this.#titles(chosen.map(({ bookId }) => bookId));
    return { names: [...new Set(holders.map(({ name }) => name))], unclear: titles(answers.filter(({ answer }) => answer.state !== 'confirmed')),
      books: titles(answers.filter(({ answer }) => answer.state === 'confirmed' && (person === null || personRuleReaches(answer, person)))) };
  }
  /** The rules of the person behind one signature, for their profile. */
  rulesOf(role: BookPersonRole, signature: BookSignature, items: Iterable<GlobalMemoryItem>): NonNullable<PersonProfileProjection['rules']> {
    const own = this.confirmed(role, signature), graph = this.#records.graph(role);
    return [...items].flatMap(({ person, text, categoryId, state }) => person?.role !== role || graph.root(person.personId) !== own ? []
      : [{ text, categoryId, active: state === 'active' && personRuleReaches(readBookPerson(this.db, { bookId: signature.bookId, role }), person) }]);
  }
}
