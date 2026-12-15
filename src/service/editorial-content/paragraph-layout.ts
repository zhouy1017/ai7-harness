import { strFromU8, unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';

/**
 * How one `w:p` of an imported Word file is set. `special`: verse, a quotation, centred, indented or columned text, a table or a
 * text box. `plain`: an ordinary body paragraph. `unknown`: its style says neither, so the words have to show what it is.
 */
export type ParagraphLayout = 'plain' | 'special' | 'unknown';

const WORD = new Set(['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main']);
const SPECIAL_NAME = /诗|词牌|歌|韵文|对联|引文|引用|题记|题注|代码|脚注|quot|verse|poe[mt]|lyric|epigraph|caption|preformatted|code|footnote/iu;
const BODY_NAME = /正文|^(?:normal|no spacing|无间隔|list paragraph|列表段落|列出段落)$|^(?:normal indent|body text)/iu;

interface Setting { align?: string; left?: number; right?: number; framed?: true }
interface Style extends Setting { name: string; basedOn?: string; byDefault?: true }
interface Paragraph extends Setting { index: number; style?: string; placed: boolean; uncertain: boolean }
interface Tag { readonly local: string; readonly uri: string; readonly attributes: Readonly<Record<string, { readonly local: string; readonly value: string }>> }

const attribute = (tag: Tag, ...names: string[]): string | undefined => Object.values(tag.attributes).find((item) => names.includes(item.local))?.value;
const amount = (tag: Tag, ...names: string[]): number | undefined => {
  const value = Number(attribute(tag, ...names));
  return Number.isFinite(value) ? value : undefined;
};
/** One property of `w:pPr`, on the paragraph or on its style. */
function set(target: Setting, tag: Tag): void {
  if (tag.local === 'jc') { const align = attribute(tag, 'val'); if (align !== undefined) target.align = align; }
  if (tag.local === 'framePr') target.framed = true;
  if (tag.local !== 'ind') return;
  const left = amount(tag, 'leftChars', 'startChars') ?? amount(tag, 'left', 'start');
  const right = amount(tag, 'rightChars', 'endChars') ?? amount(tag, 'right', 'end');
  if (left !== undefined) target.left = left;
  if (right !== undefined) target.right = right;
}

function readStyles(xml: string): Map<string, Style> {
  const styles = new Map<string, Style>();
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  let open: Style | undefined;
  parser.on('opentag', (tag) => {
    if (WORD.has(tag.uri)) {
      if (tag.local === 'style') {
        const id = attribute(tag, 'styleId');
        if (attribute(tag, 'type') === 'paragraph' && id !== undefined) {
          open = { name: id, ...(['1', 'true', 'on'].includes(attribute(tag, 'default') ?? '') ? { byDefault: true } : {}) };
          styles.set(id, open);
        }
      } else if (open !== undefined && stack.at(-1) === 'style') {
        if (tag.local === 'name') open.name = attribute(tag, 'val') ?? open.name;
        if (tag.local === 'basedOn') { const parent = attribute(tag, 'val'); if (parent !== undefined) open.basedOn = parent; }
      } else if (open !== undefined && stack.at(-1) === 'pPr') set(open, tag);
    }
    stack.push(tag.local);
  });
  parser.on('closetag', (tag) => { stack.pop(); if (tag.local === 'style') open = undefined; });
  parser.write(xml).close();
  return styles;
}

function judge(paragraph: Paragraph, styles: ReadonlyMap<string, Style>): ParagraphLayout {
  if (paragraph.placed) return 'special';
  const chain: Style[] = [];
  let id = paragraph.style ?? [...styles].find(([, style]) => style.byDefault)?.[0];
  while (id !== undefined) {
    const style: Style = styles.get(id) ?? { name: id };
    // A style that is based on itself through others gives no reliable answer.
    if (chain.includes(style) || chain.length > 32) return 'unknown';
    chain.push(style);
    id = style.basedOn;
  }
  const settings: readonly Setting[] = [paragraph, ...chain];
  const align = settings.find((item) => item.align !== undefined)?.align;
  if (settings.some((item) => item.framed) || align !== undefined && !['left', 'start', 'both'].includes(align) ||
      (settings.find((item) => item.left !== undefined)?.left ?? 0) > 0 || (settings.find((item) => item.right !== undefined)?.right ?? 0) > 0 ||
      chain.some((style) => SPECIAL_NAME.test(style.name))) return 'special';
  // Only the paragraph's own style counts as body: 「样式1」 based on 正文 may be anything.
  return paragraph.uncertain || chain[0] !== undefined && !chain[0].byDefault && !BODY_NAME.test(chain[0].name) ? 'unknown' : 'plain';
}

/**
 * The layout of every `w:p` of the retained Word file, by the paragraph index the import recorded: each `w:p` start tag takes the
 * next index, read or skipped, as the product's own parser counts them.
 */
export function readParagraphLayouts(docx: Uint8Array): ParagraphLayout[] {
  const files = unzipSync(docx, { filter: (file) => file.name === 'word/document.xml' || file.name === 'word/styles.xml' });
  const document = files['word/document.xml'];
  if (document === undefined) throw new Error('word/document.xml is absent');
  const styles = files['word/styles.xml'] === undefined ? new Map<string, Style>() : readStyles(strFromU8(files['word/styles.xml']));
  const paragraphs: Paragraph[] = [];
  const open: Paragraph[] = [];
  const stack: string[] = [];
  let tables = 0; let boxes = 0; let section = 0; let columns = false;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('opentag', (tag) => {
    const parent = stack.at(-1);
    stack.push(tag.local);
    if (tag.local === 'txbxContent') boxes++;
    // The import counts every element named `p`, so this does too.
    if (tag.local === 'p') { const paragraph = { index: paragraphs.length, placed: tables > 0 || boxes > 0, uncertain: false }; paragraphs.push(paragraph); open.push(paragraph); return; }
    if (!WORD.has(tag.uri)) return;
    if (tag.local === 'tbl') tables++;
    const current = open.at(-1);
    // The properties a formatting revision replaced are not the ones in force; which reading was imported is not settled here.
    if (tag.local === 'pPrChange' && current !== undefined) current.uncertain = true;
    if (stack.includes('pPrChange') || stack.includes('sectPrChange')) return;
    if (tag.local === 'cols' && parent === 'sectPr') columns ||= (amount(tag, 'num') ?? 1) > 1;
    if (current === undefined || parent !== 'pPr' || stack.at(-3) !== 'p') return;
    if (tag.local === 'pStyle') { const style = attribute(tag, 'val'); if (style !== undefined) current.style = style; }
    set(current, tag);
  });
  parser.on('closetag', (tag) => {
    stack.pop();
    if (tag.local === 'txbxContent') boxes--;
    if (tag.local === 'p') open.pop();
    if (!WORD.has(tag.uri)) return;
    if (tag.local === 'tbl') tables--;
    // A section's properties close it: they hold for every paragraph since the section before.
    if (tag.local === 'sectPr' && !stack.includes('sectPrChange')) {
      if (columns) for (const paragraph of paragraphs.slice(section)) paragraph.placed = true;
      columns = false; section = paragraphs.length;
    }
  });
  parser.write(strFromU8(document)).close();
  return paragraphs.map((paragraph) => judge(paragraph, styles));
}
