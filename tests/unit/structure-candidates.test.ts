import { describe, expect, it } from 'vitest';
import { headingCandidates, type CandidateSourceBlock } from '../../src/service/manuscript/structure-candidates.js';

// The two candidate rules the Public SampleBook variants do not reach (Issue #1205): a table of contents and a short standalone
// line. Every text is test-authored structure — titles, numbers and filler — never manuscript prose.
function blocks(texts: ReadonlyArray<string>): CandidateSourceBlock[] {
  return texts.map((text, index) => ({ position: index + 1, kind: 'paragraph', text, graphemeLength: Array.from(text).length }));
}
const LONG = '甲'.repeat(90);

describe('candidate structure rules (#1205)', () => {
  it('offers the body lines a table of contents names, never the contents lines themselves', () => {
    const found = headingCandidates(blocks(['目录', '序言……1', '起源……3', '尾声……9', LONG, '起源', LONG, '尾声', LONG]));
    expect(found.map((candidate) => [candidate.position, candidate.rule, candidate.suggestedLevel])).toEqual([[6, 'contents', 1], [8, 'contents', 1]]);
  });

  it('offers a short line between long paragraphs one level below the deepest numbered family', () => {
    const found = headingCandidates(blocks(['第一章 起源', LONG, '一、缘起', LONG, '插曲', LONG, '短句，带逗号', LONG]));
    expect(found.map((candidate) => [candidate.position, candidate.rule, candidate.suggestedLevel]))
      .toEqual([[1, 'numbered', 1], [3, 'numbered', 2], [5, 'short-line', 3]]);
  });

  it('nests volumes, chapters and sections by role, leaving front and back matter at the root (#2012)', () => {
    const found = headingCandidates(blocks(['序言', '前言', '第一节　引子', '第一卷　起', '第 １ 章　甲', '第二节：乙', '卷二', '后记', '附录 A　表格']));
    expect(found.map(c => c.suggestedLevel)).toEqual([1, 1, 3, 1, 2, 3, 1, 1, 1]);
    expect(found.filter(c => c.rule === 'named').map(c => c.position)).toEqual([1, 2, 8, 9]);
  });

  it('skips narrative prefixes and unmarked prose, including a short line between long paragraphs (#2012)', () => {
    expect(headingCandidates(blocks([LONG, '第一节课', LONG, '第一章提到过', LONG, '第一卷纸用完了', LONG,
      '附录中列出表格', LONG, '第六章，另见例题', '1.23 元', '第三章。']))).toEqual([]);
    expect(headingCandidates(blocks(['第一段文字。', '第二段文字。']))).toEqual([]);
    const toc = headingCandidates(blocks(['目录', '第一卷……1', '第一章……2', '第一节……3', '第一卷', '第一章', '第一节', '正文。']));
    expect(toc.map(c => [c.position, c.suggestedLevel])).toEqual([[5, 1], [6, 2], [7, 3]]);
  });

  it('offers nothing when the reading already made a heading', () => {
    expect(headingCandidates([...blocks(['第一章 起源', LONG]), { position: 3, kind: 'heading', text: '第二章', graphemeLength: 3 }])).toEqual([]);
  });
});
