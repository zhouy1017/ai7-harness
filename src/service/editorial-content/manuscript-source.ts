import type { DatabaseSync } from 'node:sqlite';
import type { ContentAnchor, ContentRange, UnreadReason } from '../../shared/protocol/editorial-content.js';
import { aiLockedBlocks } from '../ai-edit-locks.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { paragraphCount, rowsFrom } from '../manuscript/working-positions.js';

const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'grapheme' });

/** One paragraph with its grapheme boundaries, the unit every anchor of the product counts in. */
export class SourceParagraph {
  #graphemes: readonly string[] | undefined;
  #index: ReadonlyMap<number, number> | undefined;
  constructor(readonly blockId: string, readonly position: number, readonly kind: string, readonly text: string) {}
  get graphemes(): readonly string[] { return this.#graphemes ??= Array.from(SEGMENTER.segment(this.text), (part) => part.segment); }
  get digest(): string { return sha256Hex(this.text); }
  slice(from: number, to: number): string { return this.graphemes.slice(from, to).join(''); }
  /** A UTF-16 range as an anchor; null when it starts or ends inside a grapheme. */
  anchor(from: number, to: number): ContentAnchor | null {
    if (this.#index === undefined) {
      const index = new Map<number, number>();
      let offset = 0;
      this.graphemes.forEach((part, at) => { index.set(offset, at); offset += part.length; });
      this.#index = index.set(offset, this.graphemes.length);
    }
    const fromGrapheme = this.#index.get(from); const toGrapheme = this.#index.get(to);
    return fromGrapheme === undefined || toGrapheme === undefined || toGrapheme <= fromGrapheme ? null
      : { blockId: this.blockId, fromGrapheme, toGrapheme, quote: this.text.slice(from, to) };
  }
}

/** The manuscript text every group reads back from. The program builds it; nothing a caller or a model says replaces it. */
export class ManuscriptSource {
  readonly #byId: ReadonlyMap<string, SourceParagraph>;
  readonly digest: string;
  constructor(readonly branchId: string, readonly paragraphs: readonly SourceParagraph[], readonly locked: ReadonlySet<string> = new Set()) {
    this.#byId = new Map(paragraphs.map((paragraph) => [paragraph.blockId, paragraph]));
    this.digest = sha256Hex(canonicalJson(paragraphs.map((paragraph) => [paragraph.blockId, paragraph.kind, paragraph.digest])));
  }
  paragraph(blockId: string): SourceParagraph | undefined { return this.#byId.get(blockId); }
  /** Whether the quoted words stand at exactly the named place. */
  unread(anchor: ContentAnchor): UnreadReason | null {
    const paragraph = this.paragraph(anchor.blockId);
    if (paragraph === undefined) return 'paragraph-missing';
    return anchor.quote.length > 0 && anchor.toGrapheme > anchor.fromGrapheme && paragraph.slice(anchor.fromGrapheme, anchor.toGrapheme) === anchor.quote ? null : 'text-differs';
  }
}

/** The working text of one branch with the editor's locks, read in the caller's transaction when there is one. */
export function readManuscriptSource(db: DatabaseSync, branchId: string): ManuscriptSource {
  const rows = rowsFrom(db, branchId, 1, Math.max(1, paragraphCount(db, branchId)));
  return new ManuscriptSource(branchId, rows.map((row) => new SourceParagraph(row.blockId, row.position, row.kind, row.text)), aiLockedBlocks(db, branchId).locked);
}

export function rangesOverlap(a: ContentRange, b: ContentRange): boolean {
  return a.blockId === b.blockId && a.fromGrapheme < b.toGrapheme && b.fromGrapheme < a.toGrapheme;
}
