import { describe, expect, it } from 'vitest';
import { composeEditorialMemoryBlock, editorialMemoryDigest, editorialMemoryOf, fitEditorialMemory, editorialMemoryPrompt, withEditorialMemoryDefinition } from '../../src/service/learning/editorial-memory.js';
import { baselineAnalysisKindDefinition } from '../../src/service/analysis/kind-definition.js';
import { selectPreferenceLines, type PreferenceLineCandidate } from '../../src/service/learning/retrieval.js';

const rule = (lineIndex: number, categoryId = 'style-and-format', bookId: string | null = null): PreferenceLineCandidate => ({
  versionId: 'rules', ordinal: 1, lineIndex, text: `保留编辑确认的规则${lineIndex}`, categoryId, bookId,
  active: true, confidence: 0, recordedAt: '2026-11-01T00:00:00Z',
});

describe('shared editorial memory envelope', () => {
  it.each([
    ['editorial-review/typos-and-usage', 'typos-and-usage'], ['factual-review', 'factual-review'],
    ['editorial-dialogue', 'literary-expression'], ['agent-workspace', 'publication-risk'],
    ['global-agent', 'publication-risk'], ['writing', 'literary-expression'], ['readers-report', 'publication-risk'],
    ['evaluation', 'style-and-format'], ['evaluation-rewrite', 'style-and-format'],
    ['baseline-manuscript-analysis', 'plot-consistency'], ['custom-analysis/academic-integrity', 'academic-integrity'],
  ])('recalls confirmed relevant rules for %s with the same authority and format boundary', (taskKind, categoryId) => {
    const bookId = taskKind === 'global-agent' ? null : 'book';
    const memory = composeEditorialMemoryBlock([rule(0, categoryId, bookId), { ...rule(1), active: false }, rule(2, categoryId, 'other')], { bookId, taskKind });
    expect(memory?.lines.map((line) => line.lineIndex)).toEqual([0]);
    if (taskKind === 'editorial-review/typos-and-usage') {
      expect(memory?.block).toContain('本书编辑规则优先于本社规则');
      expect(memory?.block).toContain('（v1 第1条）');
    } else {
      expect(memory?.block).toContain('必须优先遵循以下本社偏好');
      expect(memory?.block.split('\n')).toContain(`- [${categoryId}] 保留编辑确认的规则0`);
    }
    expect(memory?.block).toContain('不改变本任务要求的输出格式（如 JSON 结构或字段约束）');
  });

  it('keeps the twenty most relevant whole rules of a 70-line, 80,000-character library, this Book\'s first', () => {
    const candidates = Array.from({ length: 70 }, (_, index) => ({ ...rule(index), text: `${index}${'字'.repeat(1_300)}` }));
    const book = { ...rule(70, 'style-and-format', 'book'), text: '书'.repeat(1_300) };
    const selected = selectPreferenceLines([...candidates, book], { bookId: 'book', taskKind: 'writing' });
    expect(selected).toHaveLength(20); expect(selected[0]).toEqual(book);
    // A tie on every fact keeps the recorded order, so one library always gives one choice.
    expect(selected.slice(1).map((line) => line.lineIndex)).toEqual(Array.from({ length: 19 }, (_, index) => index));
    expect(selectPreferenceLines([book, ...candidates.toReversed()], { bookId: 'book', taskKind: 'writing' })).toEqual(selected);
    expect(selected.slice(1).every((line) => candidates[line.lineIndex]!.text === line.text)).toBe(true);
  });

  it('reserves both applicable Book exceptions before same-dimension house rules and automatic advice', () => {
    const automatic = (index: number, categoryId: string, bookId: string | null) => ({ ...rule(index, categoryId, bookId), confidence: 1, origin: 'automatic' as const });
    const lines = [automatic(0, 'typos-and-usage', null), automatic(1, 'typos-and-usage', 'book'), rule(2, 'typos-and-usage'), rule(3, 'typos-and-usage', 'book'),
      rule(4, 'style-and-format', 'book'), automatic(5, 'plot-consistency', 'book'), automatic(6, 'typos-and-usage', 'other')];
    const memory = composeEditorialMemoryBlock(lines, { bookId: 'book', taskKind: 'editorial-review/typos-and-usage' })!;
    expect(memory.lines.map((line) => line.lineIndex)).toEqual([3, 4, 2, 1, 0]);
    expect(memory.block).toContain('- [编辑规则·本书·typos-and-usage] 保留编辑确认的规则3');
    expect(memory.block).toContain('- [自动归纳·本社·typos-and-usage] 保留编辑确认的规则0');
    expect(memory.block).toContain('当前任务的明确要求始终优先');
    expect(memory.block).not.toContain('编辑确认生效');
  });

  it('leaves out only the whole rules one real context has no room for, in priority order', () => {
    const lines = [{ ...rule(0), text: '甲'.repeat(300) }, { ...rule(1), text: '乙'.repeat(3_000) }, { ...rule(2), text: '丙'.repeat(300) }];
    const memory = editorialMemoryOf(lines)!;
    expect(fitEditorialMemory(memory, null, '合成指令', 1_000_000)).toBe(memory);
    expect(fitEditorialMemory(memory, 1_000_000, '合成指令', 1_000)).toBe(memory);
    const fitted = fitEditorialMemory(memory, 10_000, '合成指令', 1_000)!;
    expect(fitted.lines).toEqual([lines[0], lines[2]]);
    expect(Buffer.byteLength(fitted.block, 'utf8')).toBeLessThanOrEqual(10_000 - 1_000);
    expect(fitEditorialMemory(memory, 5_000, '合成指令', 1_000)).toBeNull();
  });

  it('keeps the selected task format when refitting a separate background block, including after serialization', () => {
    const advice = { ...rule(1), origin: 'automatic' as const };
    const large = { ...rule(2), origin: 'automatic' as const, text: '大'.repeat(3000) };
    for (const versioned of [false, true]) {
      const block = editorialMemoryOf([advice, large], versioned)!;
      const fitted = fitEditorialMemory(structuredClone(block), 10_000, '合成指令', 1_000)!;
      expect(fitted.lines).toEqual([advice]);
      const text = '- [自动归纳·本社·style-and-format] 保留编辑确认的规则1';
      expect(fitted.block.split('\n')).toContain(versioned ? text + '（v1 第2条）' : text);
      expect(fitted).toEqual(editorialMemoryOf([advice], versioned));
    }
  });

  it('leaves empty-memory identities exact and freezes nonempty request identities without changing the base', () => {
    const base = baselineAnalysisKindDefinition();
    expect(composeEditorialMemoryBlock([], { bookId: null, taskKind: 'global-agent' })).toBeNull();
    expect(withEditorialMemoryDefinition(base, null)).toBe(base);
    expect(editorialMemoryPrompt(base.systemPrompt, null)).toBe(base.systemPrompt);
    expect(editorialMemoryDigest(base.promptContractDigest, null)).toBe(base.promptContractDigest);
    const memory = composeEditorialMemoryBlock([rule(0, 'plot-consistency')], { bookId: 'book', taskKind: base.kind })!;
    const definition = withEditorialMemoryDefinition(base, memory);
    expect(definition.systemPrompt).toContain(memory.block);
    expect(definition.requestDigest(1, 'a'.repeat(64))).not.toBe(base.requestDigest(1, 'a'.repeat(64)));
    expect(base.systemPrompt).not.toContain(memory.block);
    expect(withEditorialMemoryDefinition(base, structuredClone(memory)).promptContractDigest).toBe(definition.promptContractDigest);
  });
});
