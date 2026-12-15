import { unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';

// An independent reading of a DOCX for the outward and verbatim contracts (Issue #1847). It unpacks the file itself and takes
// nothing from `src/`, so no expectation here can come from the writer under test. Every refusal is a closed code naming the
// part, channel or expectation, never the document's words: a failing check prints no manuscript text.
//
// Erasable TypeScript over two runtime dependencies only, so a Node 24 script can import it as it stands (#1850).

/** Where a piece of text stands in the package. Only `visible` is what a reader of the document is shown. */
export type DocxChannel = 'visible' | 'header' | 'footer' | 'note' | 'comment' | 'hidden' | 'inserted' | 'deleted' | 'field' | 'property'
  | 'attribute' | 'markup' | 'other';

export interface NamedText { readonly name: string; readonly text: string }

/** A text the recipient must be able to read, and the one place it must stand. Found anywhere else it is still missing. */
export interface RequiredText extends NamedText {
  /** The main document's own words unless said otherwise; a comment or an inserted suggestion only where the caller asks for one. */
  readonly channel?: 'visible' | 'comment' | 'inserted';
}

export interface OutwardDocxExpectation {
  /** What the recipient must be able to read, character for character. An empty list is itself refused. */
  readonly required: readonly RequiredText[];
  /** What must be in no part, channel, property, attribute or name of the package. */
  readonly internal: readonly NamedText[];
  /** Parts this document may hold beyond the minimum, by exact name. Every other part is unexpected. */
  readonly parts?: readonly string[];
  /** Reviewer content this document was asked to carry. It never stands in for words required of the document itself. */
  readonly allow?: { readonly comments?: true; readonly revisions?: true };
}

export interface DocxReading {
  readonly parts: readonly string[];
  /** Text in document order, one entry per paragraph or value. */
  readonly text: ReadonlyArray<{ readonly part: string; readonly channel: DocxChannel; readonly text: string }>;
  /** Every table of the main document: its rows, each a list of cell texts. */
  readonly tables: ReadonlyArray<ReadonlyArray<readonly string[]>>;
  readonly relationships: ReadonlyArray<{ readonly part: string; readonly type: string; readonly target: string; readonly external: boolean }>;
  readonly revisions: boolean;
  readonly comments: boolean;
  readonly hidden: boolean;
  /** What stopped or limited the reading, as codes. */
  readonly problems: readonly string[];
}

const MAIN = 'word/document.xml', TYPES = '[Content_Types].xml', ROOT = '_rels/.rels';
const MINIMUM_PARTS: readonly string[] = [TYPES, ROOT, 'docProps/core.xml', MAIN, 'word/_rels/document.xml.rels', 'word/styles.xml'];
/** Word's vocabulary in the two forms an export may carry. A prefix is the writer's choice, so elements are told apart by this, never by `w:`. */
const WORD: readonly string[] = ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main'];
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const MAIN_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
/** The relationship to the main document, again in both forms. */
const MAIN_RELATIONSHIP: readonly string[] = ['http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument'];
const REVISION = /^(?:ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge|\w+Change)$/u;

/** The vocabulary a part is read in. */
const vocabularyOf = (part: string): readonly string[] =>
  part === TYPES ? [`${PACKAGE}/content-types`] : part.endsWith('.rels') ? [`${PACKAGE}/relationships`] : WORD;
const on = (value: string | undefined): boolean => value === undefined || !['0', 'false', 'off'].includes(value);

function channelOf(part: string): DocxChannel {
  if (part === MAIN) return 'visible';
  if (/^word\/header\d*\.xml$/u.test(part)) return 'header';
  if (/^word\/footer\d*\.xml$/u.test(part)) return 'footer';
  if (/^word\/(?:footnotes|endnotes)\.xml$/u.test(part)) return 'note';
  if (/^word\/comments\w*\.xml$/u.test(part)) return 'comment';
  if (part.startsWith('docProps/')) return 'property';
  return 'other';
}

/** The archive as its own end record states it: what a ZIP can hold beside the entries a reader lists. */
function archiveProblems(bytes: Uint8Array, entries: number): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.byteLength - 22;
  if (view.getUint32(0, true) !== 0x04034b50 || view.getUint32(end, true) !== 0x06054b50) return ['ARCHIVE_RESIDUE'];
  return view.getUint16(end + 10, true) === entries ? [] : ['ARCHIVE_ENTRY_REPEATED'];
}

/**
 * The part name a relationship target leads to, read from its part's own folder or from the package root. `null` is an address outside
 * the package, whatever mode it states; `undefined` is no part name at all. Nothing is ever looked up.
 */
function targetPart(part: string, target: string): string | null | undefined {
  try {
    const { protocol, host, pathname, search, hash } = new URL(target, `package:/${part.replace(/_rels\/[^/]*$/u, '')}`);
    if (protocol !== 'package:' || host !== '') return null;
    return search + hash !== '' || /%(?:2f|5c)/iu.test(pathname) ? undefined : decodeURIComponent(pathname.slice(1));
  } catch { return undefined; }
}

/**
 * The least that makes these parts one Word document: the main part, the type table that names it as one, a root relationship that
 * leads to it and to no other document, and in it one body under a Word document element. Anything finer is an Office conformance
 * check, which this is not.
 */
function structureProblems({ parts, relationships }: Pick<DocxReading, 'parts' | 'relationships'>, mainTypes: readonly (string | undefined)[],
  main: { readonly document: boolean; readonly bodies: number } | undefined): string[] {
  const held = new Set(parts), problems: string[] = [];
  if (!held.has(MAIN)) problems.push('DOCUMENT_MISSING');
  for (const part of [TYPES, ROOT]) if (!held.has(part)) problems.push(`PART_MISSING:${part}`);
  if (held.has(TYPES) && (mainTypes.length !== 1 || mainTypes[0] !== MAIN_TYPE)) problems.push('DOCUMENT_UNTYPED');
  const leads = relationships.filter((entry) => entry.part === ROOT && entry.type.endsWith('/officeDocument'));
  if (held.has(ROOT) && (leads.length !== 1 || !MAIN_RELATIONSHIP.includes(leads[0]!.type) || leads[0]!.external ||
    targetPart(ROOT, leads[0]!.target) !== MAIN)) problems.push('DOCUMENT_UNRELATED');
  if (main?.document === false) problems.push('DOCUMENT_ELEMENT_MISSING');
  else if (main !== undefined && main.bodies !== 1) problems.push(main.bodies === 0 ? 'BODY_MISSING' : 'BODY_REPEATED');
  return problems;
}

/** Read one package whole. An unreadable one answers with the problem and no text, so it can never read as a clean document. */
export function readDocx(bytes: Uint8Array): DocxReading {
  const text: Array<{ part: string; channel: DocxChannel; text: string }> = [];
  const tables: string[][][] = [];
  const relationships: Array<{ part: string; type: string; target: string; external: boolean }> = [];
  const problems: string[] = [];
  const mainTypes: Array<string | undefined> = [];
  let main: { document: boolean; bodies: number } | undefined;
  const found = { revisions: false, comments: false, hidden: false };
  const reading = (parts: readonly string[]): DocxReading => ({ parts, text, tables, relationships, ...found, problems });
  if (bytes.byteLength === 0) { problems.push('PACKAGE_EMPTY'); return reading([]); }
  let archive: Record<string, Uint8Array>;
  try { archive = unzipSync(bytes); } catch { problems.push('PACKAGE_UNREADABLE'); return reading([]); }
  const parts = Object.keys(archive);
  problems.push(...archiveProblems(bytes, parts.length));
  for (const part of parts) {
    if (!/\.(?:xml|rels)$/u.test(part)) {
      // No reader here for a binary part: its bytes are searched as the two encodings text is stored in.
      for (const encoding of ['utf-8', 'utf-16le']) text.push({ part, channel: 'other', text: new TextDecoder(encoding).decode(archive[part]) });
      continue;
    }
    let source: string;
    try { source = new TextDecoder('utf-8', { fatal: true }).decode(archive[part]); } catch { problems.push(`PART_UNREADABLE:${part}`); continue; }
    const base = channelOf(part);
    // Open elements by local name, one of another vocabulary marked with a colon: what only shares a name with the part's own is never taken for it.
    const vocabulary = vocabularyOf(part);
    const named = (name: string, uri: string): string => vocabulary.includes(uri) ? name : `:${name}`;
    const stack: string[] = [];
    const outline = { document: false, bodies: 0 };
    const open = { hidden: false, inserted: 0, deleted: 0 };
    const pending = new Map<DocxChannel, string>();
    // Tables may nest: each open one keeps its own rows, and a cell's text is its paragraphs joined by a line break.
    const openTables: string[][][] = [];
    const cells: string[][] = [];
    let paragraph = '';
    const write = (channel: DocxChannel, value: string): void => { pending.set(channel, (pending.get(channel) ?? '') + value); };
    const flush = (): void => { for (const [channel, value] of pending) if (value !== '') text.push({ part, channel, text: value }); pending.clear(); };
    // Words of the main part are the document's only in a run of a paragraph of its body, with nothing but Word elements around them.
    // Elsewhere, a text box included, they are still searched for internal text, but stand for nothing the recipient must read.
    const placed = (parents: readonly string[]): boolean => part !== MAIN || (parents[0] === 'document' && parents[1] === 'body' &&
      parents.includes('p') && parents.at(-1) === 'r' && !parents.some((name) => name.startsWith(':')));
    const say = (value: string, parents: readonly string[]): void => {
      const shown = !open.hidden && open.deleted === 0 && placed(parents);
      write(open.hidden ? 'hidden' : open.deleted > 0 ? 'deleted' : !shown ? 'other' : open.inserted > 0 ? 'inserted' : base, value);
      if (shown) paragraph += value;
    };
    const parser = new SaxesParser({ xmlns: true, position: false });
    let failed = false;
    parser.on('error', () => { failed = true; });
    parser.on('comment', (value) => { text.push({ part, channel: 'markup', text: value }); });
    parser.on('processinginstruction', ({ target, body }) => { text.push({ part, channel: 'markup', text: `${target} ${body}` }); });
    parser.on('doctype', () => { problems.push(`PART_DOCTYPE:${part}`); });
    parser.on('opentag', ({ local: name, uri, attributes }) => {
      const element = named(name, uri);
      // An attribute is its name and its vocabulary: the package's are in none, Word's in Word's, and a namesake never answers for one.
      const attribute = (key: string, uris: readonly string[] = ['']): string | undefined =>
        Object.values(attributes).find((entry) => entry.local === key && uris.includes(entry.uri))?.value;
      const entry = (container: string): boolean => stack.length === 1 && stack[0] === container;
      for (const [key, { value }] of Object.entries(attributes)) if (!key.startsWith('xmlns')) text.push({ part, channel: 'attribute', text: value });
      if (stack.length === 0) outline.document = element === 'document';
      if (stack.length === 1 && element === 'body') outline.bodies += 1;
      if (part === TYPES && element === 'Override' && entry('Types') && attribute('PartName') === `/${MAIN}`) mainTypes.push(attribute('ContentType'));
      if (part.endsWith('.rels') && name === 'Relationship') {
        const target = attribute('Target') ?? '';
        if (element !== name || !entry('Relationships')) problems.push(`RELATIONSHIP_UNRECOGNIZED:${part}`);
        else relationships.push({ part, type: attribute('Type') ?? '', target, external: attribute('TargetMode') === 'External' || targetPart(part, target) === null });
      }
      // These refuse by name alone, in whatever vocabulary.
      if (REVISION.test(name)) found.revisions = true;
      if (name === 'commentReference' || name === 'commentRangeStart' || base === 'comment') found.comments = true;
      if (element === 'r') open.hidden = false;
      // A run's own property hides its words; one in a style hides every run of that style, which this reading cannot resolve.
      if (['vanish', 'specVanish', 'webHidden'].includes(name) && on(attribute('val', WORD))) {
        found.hidden = true;
        if (stack.at(-1) === 'rPr' && stack.at(-2) === 'r') open.hidden = true;
      }
      if (element === 'ins' || element === 'moveTo') open.inserted += 1;
      if (element === 'del' || element === 'moveFrom') open.deleted += 1;
      if (element === 'br' || element === 'cr') say('\n', stack);
      if (element === 'tab' && stack.at(-1) === 'r') say('\t', stack);
      if (element === 'tbl') openTables.push([]);
      if (element === 'tr') openTables.at(-1)?.push([]);
      if (element === 'tc') cells.push([]);
      stack.push(element);
    });
    // A CDATA section is the same words to a reader of the document.
    const characters = (value: string): void => {
      const element = stack.at(-1);
      if (element === 't') say(value, stack.slice(0, -1));
      else if (element === 'delText') write(open.hidden ? 'hidden' : 'deleted', value);
      else if (element === 'instrText' || element === 'delInstrText') write('field', value);
      else if (value.trim() !== '') write(base === 'visible' ? 'other' : base, value);
    };
    parser.on('text', characters);
    parser.on('cdata', characters);
    parser.on('closetag', ({ local: name, uri }) => {
      const element = named(name, uri);
      stack.pop();
      if (element === 'r') open.hidden = false;
      if (element === 'ins' || element === 'moveTo') open.inserted -= 1;
      if (element === 'del' || element === 'moveFrom') open.deleted -= 1;
      if (element === 'p') { cells.at(-1)?.push(paragraph); paragraph = ''; flush(); }
      if (element === 'tc') openTables.at(-1)?.at(-1)?.push((cells.pop() ?? []).join('\n'));
      if (element === 'tbl') { const rows = openTables.pop(); if (rows !== undefined && part === MAIN) tables.push(rows); }
    });
    try { parser.write(source).close(); } catch { failed = true; }
    flush();
    if (failed) problems.push(`PART_UNREADABLE:${part}`);
    else if (part === MAIN) main = outline;
  }
  problems.push(...structureProblems({ parts, relationships }, mainTypes, main));
  return reading(parts);
}

/** Compared without spacing, zero-width characters or normalization form, so a marker broken across runs or lines is still seen. */
const squashed = (value: string): string => value.normalize('NFKC').replace(/[\s​-‍⁠﻿]/gu, '');

/**
 * Why this file may not go out, as sorted codes; `[]` is the only pass. An empty or unreadable file, a document with no words, an
 * expectation that asks for nothing, a part nobody named, and an internal text anywhere are each refused under their own code.
 */
export function refuseOutwardDocx(bytes: Uint8Array, expected: OutwardDocxExpectation): string[] {
  const refusals = new Set<string>();
  if (expected.required.length === 0 || [...expected.required, ...expected.internal].some(({ text }) => squashed(text) === '')) refusals.add('EXPECTATION_EMPTY');
  const reading = readDocx(bytes);
  for (const problem of reading.problems) refusals.add(problem);
  if (reading.parts.length === 0) return [...refusals].sort();
  const held = new Set(reading.parts), known = new Set([...MINIMUM_PARTS, ...expected.parts ?? []]);
  for (const part of reading.parts) if (!known.has(part)) refusals.add(`PART_UNEXPECTED:${part}`);
  for (const { part, target, external } of reading.relationships) {
    if (external) refusals.add(`RELATIONSHIP_EXTERNAL:${part}`);
    else if (!held.has(targetPart(part, target) ?? '')) refusals.add(`RELATIONSHIP_DANGLING:${part}`);
  }
  if (reading.hidden) refusals.add('HIDDEN_TEXT');
  if (reading.revisions && expected.allow?.revisions !== true) refusals.add('REVISION_MARKS');
  if (reading.comments && expected.allow?.comments !== true) refusals.add('COMMENTS');
  if (!reading.text.some((entry) => entry.channel === 'visible' && entry.text.trim() !== '')) refusals.add('BODY_EMPTY');
  for (const { name, text, channel = 'visible' } of expected.required) {
    if (!reading.text.filter((entry) => entry.channel === channel).map((entry) => entry.text).join('\n').includes(text)) refusals.add(`REQUIRED_MISSING:${name}`);
  }
  for (const { name, text } of expected.internal) {
    const marker = squashed(text);
    const seen = new Set<string>();
    for (const part of reading.parts) {
      const own = reading.text.filter((entry) => entry.part === part);
      for (const channel of new Set(own.map((entry) => entry.channel))) {
        if (squashed(own.filter((entry) => entry.channel === channel).map((entry) => entry.text).join('')).includes(marker)) seen.add(channel);
      }
      // Split between channels of one part, as a half-hidden word is.
      if (seen.size === 0 && squashed(own.filter((entry) => !['attribute', 'markup'].includes(entry.channel)).map((entry) => entry.text).join('')).includes(marker)) seen.add('interleaved');
      if (squashed(part).includes(marker)) seen.add('part-name');
    }
    for (const channel of seen) refusals.add(`INTERNAL_TEXT:${name}:${channel}`);
  }
  return [...refusals].sort();
}
