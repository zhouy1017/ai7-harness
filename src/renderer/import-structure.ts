import type {
  ImportHeadingRule,
  ImportSplitParagraphProjection,
  ImportStructureChoice,
  ImportStructureProjection,
  LongParagraphMethod,
} from '../shared/protocol.js';

/**
 * 结构候选与长段落 in the import fidelity review (Issue #1205; ADR 0096 §2). On the target screen the editor confirms candidate
 * headings — every checkbox unchecked, each level preset to the rules' suggestion — and makes the one choice for the paragraphs cut
 * at the block bound; the review then states what it was formed with. Every split paragraph reads 「第N段 来自原文第K段（共M段）」.
 */
export const STRUCTURE_HEADING_TITLE = '选择标题，未选的保留为段落';
export const STRUCTURE_HEADING_NOTE = 'AI7 只在本机识别标题。勾选后可调整层级，未勾选的行保留为正文。导入后仍可在正文中调整。';
export const LONG_PARAGRAPH_LEGEND = '超长段落的处理方式';
export const SOFT_BREAK_NOTE = '超长段落已按文件中的软换行分段：';
export const STRUCTURE_CHOICE_REQUIRED = '请选择按句子分段或按长度分段。';
const RULE_LABELS: Readonly<Record<ImportHeadingRule, string>> = { numbered: '编号行', named: '卷首或卷末标题', contents: '目录条目', 'short-line': '独立短行' };
const METHOD_LABELS: Readonly<Record<LongParagraphMethod, string>> = {
  sentences: '按句子分段，每段不超过上限',
  blocks: '按长度分段，可能在句中切开',
};

export function lineageLine(paragraph: ImportSplitParagraphProjection): string {
  return `第 ${paragraph.firstPosition} 段 · 来自原文第 ${paragraph.sourceOrdinal} 段 · 共 ${paragraph.pieceCount} 段`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

export interface StructureReviewView {
  readonly elements: ReadonlyArray<HTMLElement>;
  /** The choice as the editor has left it; undefined when the draft lists nothing. */
  choice(): ImportStructureChoice | undefined;
  /** False while the long-paragraph choice the draft asks for is unmade. */
  allowed(): boolean;
}

export function renderStructureReview(structure: ImportStructureProjection | undefined,
  stated?: ImportStructureChoice): StructureReviewView {
  if (structure === undefined) return { elements: [], choice: () => undefined, allowed: () => true };
  const section = el('section', 'review-section import-structure');
  section.dataset['importStructure'] = stated === undefined ? 'offered' : 'stated';
  const confirmed = new Map(stated?.headings.map((heading) => [heading.position, heading.level]) ?? []);
  const rows: Array<{ checkbox: HTMLInputElement; level: HTMLSelectElement; position: number }> = [];
  if (structure.opening?.length) {
    section.append(el('h3', undefined, '未识别出章节标题'),
      el('p', 'field-note', '可以直接导入。需要分章时，在正文中选中段落，改为相应级别的标题。'));
    for (const line of structure.opening) section.append(el('p', 'structure-lineage', `第 ${line.position} 段　${line.excerpt}`));
  }
  if (structure.headings.length > 0) {
    section.append(el('h3', undefined, structure.headingsTruncated ? `${STRUCTURE_HEADING_TITLE} · 前 ${structure.headings.length} 个` : STRUCTURE_HEADING_TITLE));
    const summary = el('p', 'field-note');
    summary.setAttribute('aria-live', 'polite');
    const update = () => {
      const selected = rows.filter(row => row.checkbox.checked).length;
      summary.textContent = selected ? `已选 ${selected} 个标题，按下列层级导入。` : '跳过分章，所有候选行按正文导入。';
    };
    if (stated === undefined) {
      const actions = el('div', 'button-row');
      for (const [label, checked] of [['选用这些标题', true], ['跳过分章', false]] as const) {
        const action = el('button', 'quiet', label);
        action.type = 'button';
        action.addEventListener('click', () => {
          for (const row of rows) row.checkbox.checked = checked;
          update();
        });
        actions.append(action);
      }
      section.append(el('p', 'field-note', STRUCTURE_HEADING_NOTE), actions);
    }
    section.append(summary);
    const list = el('ul', 'structure-candidates');
    list.style.maxHeight = 'min(48vh, 30rem)';
    list.style.overflowY = 'auto';
    list.style.paddingInlineStart = '0';
    for (const candidate of structure.headings) {
      const item = el('li', 'choice');
      const checkbox = el('input');
      checkbox.type = 'checkbox';
      checkbox.dataset['structureCandidate'] = String(candidate.position);
      checkbox.checked = confirmed.has(candidate.position);
      checkbox.setAttribute('aria-label', `将第${candidate.position}段作为标题`);
      checkbox.addEventListener('change', update);
      checkbox.disabled = stated !== undefined;
      const level = el('select');
      level.dataset['structureLevel'] = String(candidate.position);
      level.setAttribute('aria-label', `第${candidate.position}段的标题级别`);
      for (let value = 1; value <= 6; value += 1) level.append(new Option(`${value} 级`, String(value)));
      level.value = String(confirmed.get(candidate.position) ?? candidate.suggestedLevel);
      level.disabled = stated !== undefined;
      const copy = el('span');
      copy.append(el('strong', undefined, candidate.excerpt), el('small', undefined, `第${candidate.position}段 · ${RULE_LABELS[candidate.rule]}`));
      const indent = () => { copy.style.paddingInlineStart = `${Number(level.value) - 1}em`; };
      level.addEventListener('change', indent);
      indent();
      if (candidate.followingText) copy.append(el('small', 'field-note', `下段　${candidate.followingText}`));
      item.append(checkbox, copy, level);
      list.append(item);
      rows.push({ checkbox, level, position: candidate.position });
    }
    update();
    section.append(list);
  }
  if (structure.softBreakSplits.length > 0) {
    const splits = el('div', 'structure-splits');
    splits.dataset['softBreakSplits'] = String(structure.softBreakSplits.length);
    splits.append(el('p', 'field-note', SOFT_BREAK_NOTE), ...structure.softBreakSplits.map((paragraph) => el('p', 'structure-lineage', lineageLine(paragraph))));
    section.append(splits);
  }
  let method: LongParagraphMethod | null = stated?.longParagraphs ?? (structure.longParagraphs.length > 0 ? 'sentences' : null);
  if (structure.longParagraphs.length > 0) {
    const fieldset = el('fieldset', 'long-paragraph-choice');
    fieldset.setAttribute('role', 'radiogroup');
    fieldset.append(el('legend', undefined, LONG_PARAGRAPH_LEGEND));
    for (const paragraph of structure.longParagraphs) {
      const line = stated === undefined
        ? `原文第${paragraph.sourceOrdinal}段：按句子分段为 ${paragraph.choice!.sentences} 段，按长度分为 ${paragraph.choice!.blocks} 段。${paragraph.excerpt}`
        : lineageLine(paragraph);
      fieldset.append(el('p', 'structure-lineage', line));
    }
    for (const option of ['sentences', 'blocks'] as const) {
      const label = el('label', 'choice');
      const radio = el('input');
      radio.type = 'radio';
      radio.name = 'long-paragraph-method';
      radio.dataset['longParagraphChoice'] = option;
      radio.checked = method === option;
      radio.disabled = stated !== undefined;
      radio.addEventListener('change', () => { if (radio.checked) method = option; });
      const copy = el('span');
      copy.append(el('strong', undefined, METHOD_LABELS[option]));
      label.append(radio, copy);
      fieldset.append(label);
    }
    section.append(fieldset);
  }
  return {
    elements: [section],
    choice: () => ({
      headings: rows.filter((row) => row.checkbox.checked).map((row) => ({ position: row.position, level: Number(row.level.value) })),
      longParagraphs: method,
    }),
    allowed: () => structure.longParagraphs.length === 0 || method !== null,
  };
}
