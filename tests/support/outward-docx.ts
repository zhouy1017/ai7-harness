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

export interface OutwardDocxExpectation {
  /** What the recipient must be able to read, character for character. An empty list is itself refused. */
  readonly required: readonly NamedText[];
  /** What must be in no part, channel, property, attribute or name of the package. */
  readonly internal: readonly NamedText[];
  /** Parts this document may hold beyond the minimum, by exact name. Every other part is unexpected. */
  readonly parts?: readonly string[];
  /** Reviewer content this document was asked to carry. */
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
const REVISION = /^(?:ins|del|moveFrom|moveTo|cellIns|cellDel|cellMerge|\w+Change)$/u;

const local = (name: string): string => name.slice(name.indexOf(':') + 1);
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

/** Relationship targets are read from their part's own folder, or from the package root. */
function resolves(parts: ReadonlySet<string>, part: string, target: string): boolean {
  const folder = part.replace(/_rels\/[^/]*$/u, '');
  return parts.has(decodeURIComponent(new URL(target, `file:///${folder}`).pathname.slice(1)));
}

/**
 * The least that makes these parts one Word document: the main part, the type table that names it as one, and a root relationship that
 * leads to it and to no other document. Anything finer is an Office conformance check, which this is not.
 */
function structureProblems({ parts, relationships }: Pick<DocxReading, 'parts' | 'relationships'>, mainType: string | undefined): string[] {
  const held = new Set(parts), problems: string[] = [];
  if (!held.has(MAIN)) problems.push('DOCUMENT_MISSING');
  for (const part of [TYPES, ROOT]) if (!held.has(part)) problems.push(`PART_MISSING:${part}`);
  if (held.has(TYPES) && mainType?.endsWith('wordprocessingml.document.main+xml') !== true) problems.push('DOCUMENT_UNTYPED');
  const main = relationships.filter((entry) => entry.part === ROOT && entry.type.endsWith('/officeDocument'));
  if (held.has(ROOT) && (main.length !== 1 || main[0]!.external || !resolves(new Set([MAIN]), ROOT, main[0]!.target))) problems.push('DOCUMENT_UNRELATED');
  return problems;
}

/** Read one package whole. An unreadable one answers with the problem and no text, so it can never read as a clean document. */
export function readDocx(bytes: Uint8Array): DocxReading {
  const text: Array<{ part: string; channel: DocxChannel; text: string }> = [];
  const tables: string[][][] = [];
  const relationships: Array<{ part: string; type: string; target: string; external: boolean }> = [];
  const problems: string[] = [];
  let mainType: string | undefined;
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
    const stack: string[] = [];
    const open = { hidden: false, inserted: 0, deleted: 0 };
    const pending = new Map<DocxChannel, string>();
    // Tables may nest: each open one keeps its own rows, and a cell's text is its paragraphs joined by a line break.
    const openTables: string[][][] = [];
    const cells: string[][] = [];
    let paragraph = '';
    const write = (channel: DocxChannel, value: string): void => { pending.set(channel, (pending.get(channel) ?? '') + value); };
    const flush = (): void => { for (const [channel, value] of pending) if (value !== '') text.push({ part, channel, text: value }); pending.clear(); };
    const say = (value: string): void => {
      const shown = !open.hidden && open.deleted === 0;
      write(open.hidden ? 'hidden' : open.deleted > 0 ? 'deleted' : open.inserted > 0 ? 'inserted' : base, value);
      if (shown) paragraph += value;
    };
    const parser = new SaxesParser({ position: false });
    let failed = false;
    parser.on('error', () => { failed = true; });
    parser.on('comment', (value) => { text.push({ part, channel: 'markup', text: value }); });
    parser.on('processinginstruction', ({ target, body }) => { text.push({ part, channel: 'markup', text: `${target} ${body}` }); });
    parser.on('doctype', () => { problems.push(`PART_DOCTYPE:${part}`); });
    parser.on('opentag', ({ name, attributes }) => {
      const element = local(name);
      const values = Object.fromEntries(Object.entries(attributes).map(([key, value]) => [local(key), String(value)]));
      for (const [key, value] of Object.entries(attributes)) if (!key.startsWith('xmlns')) text.push({ part, channel: 'attribute', text: String(value) });
      if (part === TYPES && element === 'Override' && values.PartName === `/${MAIN}`) mainType = values.ContentType;
      if (element === 'Relationship') relationships.push({ part, type: values.Type ?? '', target: values.Target ?? '', external: values.TargetMode === 'External' });
      if (REVISION.test(element)) found.revisions = true;
      if (element === 'commentReference' || element === 'commentRangeStart' || base === 'comment') found.comments = true;
      if (element === 'r') open.hidden = false;
      // A run's own property hides its words; one in a style hides every run of that style, which this reading cannot resolve.
      if (['vanish', 'specVanish', 'webHidden'].includes(element) && on(values.val)) {
        found.hidden = true;
        if (stack.at(-1) === 'rPr' && stack.at(-2) === 'r') open.hidden = true;
      }
      if (element === 'ins' || element === 'moveTo') open.inserted += 1;
      if (element === 'del' || element === 'moveFrom') open.deleted += 1;
      if (element === 'br' || element === 'cr') say('\n');
      if (element === 'tab' && stack.at(-1) === 'r') say('\t');
      if (element === 'tbl') openTables.push([]);
      if (element === 'tr') openTables.at(-1)?.push([]);
      if (element === 'tc') cells.push([]);
      stack.push(element);
    });
    // A CDATA section is the same words to a reader of the document.
    const characters = (value: string): void => {
      const element = stack.at(-1);
      if (element === 't' || element === 'delText') say(value);
      else if (element === 'instrText' || element === 'delInstrText') write('field', value);
      else if (value.trim() !== '') write(base === 'visible' ? 'other' : base, value);
    };
    parser.on('text', characters);
    parser.on('cdata', characters);
    parser.on('closetag', ({ name }) => {
      const element = local(name);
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
  }
  problems.push(...structureProblems({ parts, relationships }, mainType));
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
    else if (!resolves(held, part, target)) refusals.add(`RELATIONSHIP_DANGLING:${part}`);
  }
  if (reading.hidden) refusals.add('HIDDEN_TEXT');
  if (reading.revisions && expected.allow?.revisions !== true) refusals.add('REVISION_MARKS');
  if (reading.comments && expected.allow?.comments !== true) refusals.add('COMMENTS');
  const readable = new Set<DocxChannel>(['visible', ...(expected.allow?.revisions === true ? ['inserted' as const] : []), ...(expected.allow?.comments === true ? ['comment' as const] : [])]);
  const shown = reading.text.filter((entry) => readable.has(entry.channel)).map((entry) => entry.text).join('\n');
  if (!reading.text.some((entry) => entry.channel === 'visible' && entry.text.trim() !== '')) refusals.add('BODY_EMPTY');
  for (const { name, text } of expected.required) if (!shown.includes(text)) refusals.add(`REQUIRED_MISSING:${name}`);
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
