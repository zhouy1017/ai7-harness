import type { DatabaseSync } from 'node:sqlite';
import {
  MAX_PERSON_CANDIDATES, type BookPersonRole, type BookPersonsProjection, type BookSignature, type BookSignatureProjection, type FormerSignature, type PersonAct, type PersonBook, type PersonCandidate,
  type PersonIdentityOperation, type PersonIdentityOperationMap, type PersonProfileProjection, type ResponsibleChapter,
} from '../../shared/protocol/person-identity.js';
import { requireStore } from '../store-records.js';
import { readBookPerson } from './book-person.js';
import { PersonRecords, type LinkAct, type PairedSignature, type PersonLink } from './person-records.js';

/**
 * 跨书身份 as the editor works with it (Issue #1934; ADR 0116 §§2–3): who signs this Book, who in other Books is or is not the same
 * person, and one person's Books. Only these acts write a link; an equal name does no more than put a signature on the list to choose
 * from. Nothing here reads or writes a permission, a learning choice or a preference.
 */
const ROLES = ['author', 'editor'] as const;
const ROLE_WORDS = { author: '作者', editor: '责编' } as const;
const COLUMN = { author: 'authors_text', editor: 'editors_text' } as const;
const ACT_WORDS: Readonly<Record<LinkAct, string>> = { confirmed: '确认了署名', distinguished: '确认了署名，并与同名的人区分', chapters: '改了负责的章节', split: '拆分时重新认定了署名', withdrawn: '撤销了署名的关联', ended: '署名从本书人员中移除' };
const MAX_CHAPTERS = 500, MAX_ACTS = 50;

type Input<Name extends PersonIdentityOperation> = PersonIdentityOperationMap[Name]['input'];
type Output<Name extends PersonIdentityOperation> = PersonIdentityOperationMap[Name]['output'];

export class PersonIdentities {
  readonly #records: PersonRecords;
  constructor(readonly db: DatabaseSync) { this.#records = new PersonRecords(db); }

  inspectBookPersons({ bookId }: Input<'inspectBookPersons'>): BookPersonsProjection {
    this.#title(bookId);
    const versions = this.#records.versions(bookId);
    return { bookId, peopleVersion: versions.at(-1)?.version ?? 0, basis: this.#basis(), chapters: this.#chapters(bookId),
      signatures: ROLES.flatMap((role) => this.#records.signatures(bookId, role).map((name, index) => {
        const link = this.#records.standing(bookId, role, name), root = this.#person(link);
        return { role, name, position: index + 1, state: link?.state === 'ended' || link === null ? 'unlinked' as const : link.state,
          otherBooks: root === null ? 0 : this.#otherBooks(bookId, role, root),
          chapters: link?.state === 'confirmed' ? link.chapters : [], ...this.#sameName(bookId, role, name) };
      })),
      answers: { author: readBookPerson(this.db, { bookId, role: 'author' }).state, editor: readBookPerson(this.db, { bookId, role: 'editor' }).state },
      former: ROLES.flatMap((role) => this.#former(bookId, role)) };
  }

  inspectPersonProfile({ bookId, role, name }: Input<'inspectPersonProfile'>): PersonProfileProjection {
    this.#title(bookId);
    const link = this.#records.standing(bookId, role, name) ?? this.#records.links(bookId).findLast((entry) => entry.role === role && entry.signature === name) ?? null;
    requireStore(link !== null && (link.state === 'confirmed' || link.state === 'ended'), 'BOOK_PERSON_UNCONFIRMED', '还没有确认这位署名是谁。');
    const graph = this.#records.graph(role), members = graph.members(graph.root(link.personId));
    const books: PersonBook[] = [], acts: PersonAct[] = [];
    for (const id of this.#records.linkedBooks(role, members)) {
      const bookTitle = this.#title(id);
      for (const entry of this.#records.links(id)) {
        if (entry.role !== role || !members.has(entry.personId)) continue;
        acts.push({ at: entry.recordedAt, text: `《${bookTitle}》：${ACT_WORDS[entry.act]}「${entry.signature}」` });
        const current = this.#records.standing(id, role, entry.signature)?.linkId === entry.linkId && entry.state === 'confirmed';
        if (current || entry.state === 'ended') {
          const held = current ? this.#records.held(id, this.#records.run(id, role, entry.signature)!) : { from: this.#mark(entry.fromRevisionId), until: this.#mark(entry.throughRevisionId) };
          books.push({ bookId: id, name: entry.signature, bookTitle, chapters: entry.chapters, ...held, current });
        }
      }
    }
    for (const event of graph.events) {
      if (event.kind !== 'distinct' || event.signatures === undefined) continue;
      const mine = event.signatures.find((entry) => members.has(this.#subject(role, entry))), other = event.signatures.find((entry) => entry !== mine);
      if (mine !== undefined) acts.push({ at: event.recordedAt, text: `${event.apart ? '记为' : '不再记为'}与《${this.#title(other!.bookId)}》的「${other!.name}」不是同一个人` });
    }
    const merges = graph.events.flatMap((event) => {
      if (event.kind !== 'merge' || !(members.has(event.keptId) || members.has(event.joinedId))) return [];
      const undone = graph.events.find((later) => later.kind === 'merge-undone' && later.mergeId === event.eventId);
      acts.push({ at: event.recordedAt, text: `与「${[...new Set([...event.kept, ...event.joined])].join('、')}」合并为同一人` });
      if (undone !== undefined) acts.push({ at: undone.recordedAt, text: '撤销了合并' });
      return [{ mergeId: event.eventId, mergedAt: event.recordedAt, undoneAt: undone?.recordedAt ?? null, kept: event.kept, joined: event.joined }];
    });
    return { bookId, role, basis: this.#basis(), signatures: [...new Set(books.map((entry) => entry.name))], books, merges: merges.reverse(),
      acts: acts.sort((left, right) => left.at < right.at ? 1 : left.at > right.at ? -1 : 0).slice(0, MAX_ACTS) };
  }

  findPersonSignatures({ bookId, role, name, text }: Input<'findPersonSignatures'>): Output<'findPersonSignatures'> {
    this.#title(bookId);
    const found = this.#candidates(bookId, role, name, text.normalize('NFC').trim());
    return { bookId, found: found.slice(0, MAX_PERSON_CANDIDATES), total: found.length };
  }

  /** How many other Books the confirmed person behind a signature signs; `null` while nobody is confirmed. */
  sharedWith(bookId: string, role: BookPersonRole, name: string): number | null {
    const person = this.#person(this.#records.standing(bookId, role, name));
    return person === null ? null : this.#otherBooks(bookId, role, person);
  }

  /** One act of the editor, whole or not at all; the caller holds the transaction. */
  changeBookPerson({ bookId, role, name, basis, change }: Input<'changeBookPerson'>): Output<'changeBookPerson'> {
    this.#title(bookId);
    requireStore(basis === this.#basis(), 'BOOK_PERSON_CHANGED', '人员的关联在查看后有了新的记录，请看过再确认。');
    const records = this.#records, graph = records.graph(role), word = ROLE_WORDS[role], own = { bookId, name };
    const link = this.#signature(role, own), person = this.#person(link);
    const confirm = (signature: BookSignature, personId: string, act: LinkAct = 'confirmed'): void => records.link(signature.bookId, role, signature.name, { personId, state: 'confirmed', act });
    const other = (signature: BookSignature): string | null => {
      requireStore(signature.bookId !== bookId, 'BOOK_PERSON_INVALID', '请从另一本书里选择。');
      return this.#person(this.#signature(role, signature));
    };
    const done = (completionLabel: string): Output<'changeBookPerson'> => ({ completionLabel, persons: this.inspectBookPersons({ bookId }) });
    switch (change.kind) {
      case 'confirm': {
        if (change.same === null) {
          requireStore(person === null, 'BOOK_PERSON_ALREADY', `这位${word}已经确认过了。`);
          confirm(own, records.newPerson(role));
          return done(`已确认这位${word}`);
        }
        const theirs = other(change.same);
        requireStore(person === null || theirs === null || person !== theirs, 'BOOK_PERSON_ALREADY', '这两处署名已经确认是同一人。');
        requireStore(person === null || theirs === null, 'BOOK_PERSON_MERGE_NEEDED', '两处署名各有档案，请先看过涉及的书，再合并。');
        const personId = person ?? theirs ?? records.newPerson(role);
        if (person === null) confirm(own, personId);
        if (theirs === null) confirm(change.same, personId);
        // Once told apart, now the same: the earlier word is withdrawn, so it does not come back when this link is.
        const pair = [this.#paired(role, own), this.#paired(role, change.same)] as const;
        if (graph.saidApart(pair)) records.append(role, { kind: 'distinct', signatures: pair, apart: false });
        return done('已确认是同一个人');
      }
      case 'merge': {
        const theirs = other(change.same);
        requireStore(person !== null && theirs !== null && person !== theirs, 'BOOK_PERSON_INVALID', '只有两份不同的档案才能合并。');
        records.append(role, { kind: 'merge', keptId: person, joinedId: theirs, kept: this.#names(role, person), joined: this.#names(role, theirs) });
        return done('两份档案已合并，各书的授权和学习设置不变');
      }
      case 'distinguish': {
        const theirs = other(change.other);
        requireStore(person === null || person !== theirs, 'BOOK_PERSON_SAME', '这两处现在是同一人。请先撤销合并，或拆分档案。');
        requireStore(!this.#apartFrom(role, own).has(this.#subject(role, change.other)), 'BOOK_PERSON_ALREADY', '这两处已经记为不是同一个人了。');
        // It says who somebody is not. Neither signature is confirmed by it, and no record is made for either.
        records.append(role, { kind: 'distinct', signatures: [this.#paired(role, own), this.#paired(role, change.other)], apart: true });
        return done('已记为不是同一个人');
      }
      case 'withdraw': {
        requireStore(link?.state === 'confirmed' || link?.state === 'unsettled', 'BOOK_PERSON_UNCONFIRMED', '还没有确认这位署名是谁。');
        records.link(bookId, role, name, { personId: link.personId, state: 'withdrawn', act: 'withdrawn' });
        return done('已撤销，这本书不再按这个人沿用任何内容');
      }
      case 'chapters': {
        requireStore(link?.state === 'confirmed', 'BOOK_PERSON_UNCONFIRMED', '还没有确认这位署名是谁。');
        const chapters = this.#chapters(bookId).filter((chapter) => change.blockIds.includes(chapter.blockId));
        requireStore(chapters.length === new Set(change.blockIds).size, 'BOOK_PERSON_CHAPTERS_CHANGED', '章节已有变化，请重新选择。');
        records.link(bookId, role, name, { personId: link.personId, state: 'confirmed', act: 'chapters', chapters });
        return done('负责的章节已保存');
      }
      case 'split': {
        requireStore(person !== null, 'BOOK_PERSON_UNCONFIRMED', '还没有确认这位署名是谁。');
        const holders = this.#holders(role, person), key = (signature: BookSignature): string => `${signature.bookId}\n${signature.name}`;
        const choice = new Map(change.assignments.map((entry) => [key(entry), entry.to]));
        requireStore(choice.size === change.assignments.length && choice.size === holders.length && holders.every((holder) => choice.has(key({ bookId: holder.bookId, name: holder.signature }))),
          'BOOK_PERSON_SPLIT_INCOMPLETE', '拆分时，每本书的署名都要重新认定。');
        const choices = new Set(choice.values());
        requireStore(choices.size > 1 || choices.has('undecided'), 'BOOK_PERSON_SPLIT_EMPTY', '至少有一本书要与其他书分开。');
        const apart = choices.has('apart') ? records.newPerson(role) : null;
        records.append(role, { kind: 'split', personIds: [...graph.members(person)] });
        for (const holder of holders) {
          const to = choice.get(key({ bookId: holder.bookId, name: holder.signature }))!;
          records.link(holder.bookId, role, holder.signature, { personId: to === 'apart' ? apart! : holder.personId, state: to === 'undecided' ? 'unsettled' : 'confirmed', act: 'split', chapters: holder.chapters });
        }
        return done('档案已拆分，以前按这个人定的规则先停用');
      }
      case 'undo-merge': {
        const merge = graph.events.find((event) => event.eventId === change.mergeId);
        requireStore(merge?.kind === 'merge' && graph.standingMerge(merge.eventId) && person !== null && graph.root(merge.joinedId) === person, 'BOOK_PERSON_MERGE_GONE', '这次合并已经不在，请重新查看。');
        records.append(role, { kind: 'merge-undone', mergeId: merge.eventId });
        return done('已撤销合并，两份档案重新分开');
      }
    }
  }

  // ---- What the projections and the acts both read --------------------------------------------------------------------

  #basis(): number {
    const { links, events } = this.db.prepare('SELECT (SELECT count(*) FROM book_person_links) links, (SELECT count(*) FROM person_identity_events) events').get()!;
    return Number(links) + Number(events);
  }
  #title(bookId: string): string {
    const row = this.db.prepare('SELECT title FROM books WHERE book_id = ?').get(bookId);
    requireStore(row !== undefined, 'BOOK_NOT_FOUND', '图书不存在。');
    return String(row.title);
  }
  #mark(revisionId: string | null): PersonBook['from'] {
    const row = revisionId === null ? undefined : this.db.prepare('SELECT created_at FROM manuscript_revisions WHERE revision_id = ?').get(revisionId);
    return row === undefined ? null : { revisionId: revisionId!, createdAt: String(row.created_at) };
  }
  #signature(role: BookPersonRole, { bookId, name }: BookSignature): PersonLink | null {
    requireStore(this.#records.signatures(bookId, role).includes(name), 'BOOK_PERSON_GONE', '所选署名已不在那本书的人员中，请重新查看。');
    return this.#records.standing(bookId, role, name);
  }
  /** The record a confirmed link stands for now; `null` for any other link. */
  #person(link: PersonLink | null): string | null { return link?.state === 'confirmed' ? this.#records.graph(link.role).root(link.personId) : null; }

  /** Each signature that is this person now, over every Book. */
  #holders(role: BookPersonRole, root: string): PersonLink[] {
    return this.#records.linkedBooks(role, this.#records.graph(role).members(root)).flatMap((bookId) => this.#records.signatures(bookId, role)
      .map((name) => this.#records.standing(bookId, role, name)).filter((link): link is PersonLink => this.#person(link) === root));
  }
  #otherBooks(bookId: string, role: BookPersonRole, root: string): number {
    return new Set(this.#holders(role, root).map((holder) => holder.bookId).filter((id) => id !== bookId)).size;
  }
  #names(role: BookPersonRole, root: string): string[] { return [...new Set(this.#holders(role, root).map((link) => link.signature))]; }

  #former(bookId: string, role: BookPersonRole): FormerSignature[] {
    const versions = this.#records.versions(bookId), now = this.#records.signatures(bookId, role), left = new Map<string, number>();
    versions.forEach((version, index) => { for (const name of version[`${role}s`]) if (!now.includes(name)) left.set(name, index); });
    return [...left].map(([name, at]) => {
      const run = this.#records.run(bookId, role, name, at)!;
      return { role, name, until: this.#records.held(bookId, run).until,
        confirmed: this.#records.links(bookId).findLast((link) => link.role === role && link.signature === name && link.peopleVersion >= run.first.version)?.state === 'ended' };
    });
  }

  #chapters(bookId: string): ResponsibleChapter[] {
    return this.db.prepare(`SELECT o.block_id, o.text FROM manuscript_outline o JOIN manuscript_branches b ON b.branch_id = o.branch_id JOIN manuscripts m ON m.manuscript_id = b.manuscript_id
      WHERE m.book_id = ? AND m.role = 'primary' AND o.kind = 'heading' ORDER BY o.order_key LIMIT ${MAX_CHAPTERS}`).all(bookId)
      .map((row) => ({ blockId: String(row.block_id), title: String(row.text) }));
  }

  #paired(role: BookPersonRole, { bookId, name }: BookSignature): PairedSignature { return { bookId, name, peopleVersion: this.#records.run(bookId, role, name)!.last.version }; }
  /** Whom a signature stands for when two are compared: its confirmed person, else itself alone. */
  #subject(role: BookPersonRole, { bookId, name }: BookSignature): string { return this.#person(this.#records.standing(bookId, role, name)) ?? `${bookId}\n${name}`; }
  /** Everyone the editor told apart from whom this signature stands for. */
  #apartFrom(role: BookPersonRole, signature: BookSignature): ReadonlySet<string> {
    const graph = this.#records.graph(role), own = this.#subject(role, signature), apart = new Set<string>();
    const pairs = [...graph.distinctRecords.map((pair) => pair.map((id) => graph.root(id))), ...[...graph.distinctSignatures].flatMap((pair) =>
      // A name that has left its Book since is another signature when it returns.
      pair.every(({ bookId, name, peopleVersion }) => (this.#records.run(bookId, role, name)?.first.version ?? Number.POSITIVE_INFINITY) <= peopleVersion)
        ? [pair.map((entry) => this.#subject(role, entry))] : [])];
    for (const [left, right] of pairs) if (left !== right && (left === own || right === own)) apart.add(left === own ? right! : left!);
    return apart;
  }

  #sameName(bookId: string, role: BookPersonRole, name: string): Pick<BookSignatureProjection, 'candidates' | 'sameName'> {
    const all = this.#candidates(bookId, role, name, null);
    return { candidates: all.slice(0, MAX_PERSON_CANDIDATES), sameName: { total: all.length, open: all.filter((entry) => entry.relation === 'open').length } };
  }

  /** The same name in other Books, undecided ones first, or with `text` the signatures whose name or Book title holds it. */
  #candidates(bookId: string, role: BookPersonRole, name: string, text: string | null): PersonCandidate[] {
    const column = `p.${COLUMN[role]}`, listed = `char(10) || ${column} || char(10)`;
    const rows = this.db.prepare(`SELECT b.book_id, b.title, instr(lower(b.title), lower(?2)) titled FROM books b JOIN book_people_versions p ON p.book_id = b.book_id
      AND p.version = (SELECT max(q.version) FROM book_people_versions q WHERE q.book_id = b.book_id)
      WHERE b.book_id <> ?1 AND ${text === null ? `instr(${listed}, char(10) || ?2 || char(10)) > 0` : `${column} <> '' AND (instr(lower(${column}), lower(?2)) > 0 OR titled > 0)`}
      ORDER BY b.created_at DESC, b.book_id`).all(bookId, text ?? name);
    const own = this.#subject(role, { bookId, name }), apart = this.#apartFrom(role, { bookId, name });
    const found = rows.flatMap((row) => {
      const other = String(row.book_id), names = this.#records.signatures(other, role).filter((entry) => text === null ? entry === name : Number(row.titled) > 0 || entry.toLowerCase().includes(text.toLowerCase()));
      return names.map((entry): PersonCandidate => {
        const theirs = this.#person(this.#records.standing(other, role, entry));
        return { bookId: other, bookTitle: String(row.title), name: entry, confirmed: theirs !== null,
          relation: own === theirs ? 'same' : apart.has(this.#subject(role, { bookId: other, name: entry })) ? 'different' : 'open' };
      });
    });
    return (['open', 'different', 'same'] as const).flatMap((relation) => found.filter((entry) => entry.relation === relation));
  }
}
