import { join } from 'node:path';
import type { CapturedOrdinaryAnswer } from './captured-ordinary-transport.js';
import type { EditorialStore } from '../../src/service/store.js';
import type { ModelFixtureResponse } from '../../src/service/provider/model-fixture.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { READ_THROUGH_CHECK_RESULT_SCHEMA, READ_THROUGH_WINDOW_RESULT_SCHEMA, parseReadThroughCheckMessage, type ReadThroughCheckInput } from '../../src/service/review/read-through-contract.js';
import { importRehearsalDocx } from './upgrade-rehearsal.js';
import { writeSyntheticDocx, type SyntheticDocxParagraph } from './synthetic-docx.js';

/** Authored words only. The fifth chapter overturns one judgement of the second and weakens one of the first. */
export const CHAPTERS: ReadonlyArray<{ readonly title: string; readonly paragraphs: readonly string[] }> = [
  { title: '第一章 雨夜', paragraphs: ['林晚把门闩好，听见雨落在瓦上。', '镇上人都说她从没有出过青石镇。', '仓房的钥匙只有一把，一直挂在她的颈上。'] },
  { title: '第二章 老街', paragraphs: ['第二天清早，她搭船到了省城。', '她熟门熟路地穿过省城的老街，没有问过一个人。'] },
  { title: '第三章 旧账', paragraphs: ['账房先生说，这一年是民国二十年。', '她翻开旧账，上头记着十七笔欠款。'] },
  { title: '第四章 仓房', paragraphs: ['她人还在省城，仓房的门却被人用钥匙打开了。', '守夜人赌咒说没有看见谁进去。'] },
  { title: '第五章 坦白', paragraphs: ['她终于承认，十二岁那年在省城住过两年，只是从不肯对人提起。', '至于钥匙，母亲早年配过一把备用的，藏在灶台下面。'] },
];
export const RETURN_LINE = CHAPTERS[4]!.paragraphs[0]!, SPARE_KEY_LINE = CHAPTERS[4]!.paragraphs[1]!;
const USAGE = { inputTokens: 10, outputTokens: 5 };
export const answered = (value: unknown): ModelFixtureResponse => ({ kind: 'unit-result', text: JSON.stringify(value), usage: USAGE });
export const called = (...calls: ReadonlyArray<readonly [string, Record<string, unknown>]>): ModelFixtureResponse =>
  ({ kind: 'tool-calls', calls: calls.map(([name, args]) => ({ name, arguments: args })), usage: USAGE });

export async function importReadThroughBook(store: EditorialStore, inputRoot: string, title = '合成长篇', chapters = CHAPTERS) {
  const path = join(inputRoot, `${title}.docx`);
  const paragraphs: SyntheticDocxParagraph[] = chapters.flatMap((chapter) => [{ text: chapter.title, style: 'Heading1' }, ...chapter.paragraphs.map((text) => ({ text }))]);
  await writeSyntheticDocx(path, { paragraphs });
  return importRehearsalDocx(store, path, title);
}

/** What the windows raise: one judgement a later chapter overturns, one it weakens, one that stands, and one with invented words. */
export const WINDOW_CANDIDATES: Readonly<Record<number, readonly Record<string, unknown>[]>> = {
  1: [{ claim: '钥匙只有一把，后文却有人另行开门。', severity: 'must', clauseId: 'read-through/2', block: 4, quote: '钥匙只有一把', premises: [{ statement: '没有第二把钥匙', block: 4, quote: '一直挂在她的颈上' }], ask: '找备用钥匙的交代' }],
  2: [{ claim: '她从未出镇，却熟悉省城的老街。', severity: 'must', clauseId: 'read-through/1', block: 3, quote: '她熟门熟路地穿过省城的老街', risk: '读者会以为前后矛盾', ask: '找她到过省城的交代' }],
  3: [{ claim: '旧账的十七笔欠款没有下文。', severity: 'should', clauseId: 'read-through/3', block: 3, quote: '上头记着十七笔欠款', premises: [] }],
  4: [{ claim: '守夜人的证词前后不一。', severity: 'note', clauseId: 'read-through/1', block: 3, quote: '守夜人亲眼看见她进门' }],
};

export function windowAnswer(message: string): ModelFixtureResponse | undefined {
  const header = parseReviewCategoryUnitMessageHeader(message);
  if (header?.categoryId !== 'read-through') return undefined;
  return answered({ schema: READ_THROUGH_WINDOW_RESULT_SCHEMA, unitOrdinal: header.ordinal,
    ledger: [{ kind: 'event', text: `第 ${header.ordinal} 章的开头`, certainty: 'observed', block: 2, quote: CHAPTERS[header.ordinal - 1]!.paragraphs[0]!.slice(0, 6) }],
    candidates: WINDOW_CANDIDATES[header.ordinal] ?? [] });
}

const blockOf = (results: readonly string[], text: string): string => {
  const found = results.flatMap((result) => { try { return JSON.parse(result) as unknown; } catch { return []; } }).filter((entry): entry is { blockId: string; text?: string; lead?: string } =>
    typeof entry === 'object' && entry !== null && 'blockId' in entry).find((entry) => text.startsWith((entry.text ?? entry.lead ?? '\u0000').replace(/…$/u, '')));
  if (found === undefined) throw new Error(`no tool result holds ${text}`);
  return found.blockId;
};
export const refOf = (input: ReadThroughCheckInput, claim: string): string => input.candidates.find((candidate) => candidate.claim.startsWith(claim))!.ref;

/** Search for what could overturn each judgement, read those paragraphs back, then answer from them. */
export function checkAnswer(message: string, toolResults: readonly string[]): ModelFixtureResponse | undefined {
  const input = parseReadThroughCheckMessage(message);
  if (input === null) return undefined;
  if (toolResults.length === 0) return called(['search_manuscript', { query: '省城', mode: 'exact' }], ['search_manuscript', { query: '钥匙', mode: 'exact' }], ['search_manuscript', { query: '账', mode: 'exact' }]);
  if (toolResults.length === 3) return called(['read_blocks', { blockId: blockOf(toolResults, RETURN_LINE), radius: 0 }], ['read_blocks', { blockId: blockOf(toolResults, SPARE_KEY_LINE), radius: 0 }],
    ['read_blocks', { blockId: blockOf(toolResults, CHAPTERS[2]!.paragraphs[0]!), radius: 1 }]);
  const back = blockOf(toolResults, RETURN_LINE), key = blockOf(toolResults, SPARE_KEY_LINE), account = blockOf(toolResults, CHAPTERS[2]!.paragraphs[0]!);
  return answered({ schema: READ_THROUGH_CHECK_RESULT_SCHEMA, added: [], judgments: [
    { ref: refOf(input, '她从未出镇'), outcome: 'withdraw', reason: '第五章交代她在省城住过。', checkedBlocks: [back], counter: { statement: '她十二岁在省城住过两年', blockId: back, quote: '十二岁那年在省城住过两年' } },
    { ref: refOf(input, '钥匙只有一把'), outcome: 'downgrade', severity: 'should', reason: '后文有备用钥匙，交代偏晚。', checkedBlocks: [key], counter: { statement: '母亲配过备用钥匙', blockId: key, quote: '母亲早年配过一把备用的' }, outwardWording: '第一章写钥匙只有一把，是否考虑提前埋下备用钥匙？' },
    { ref: refOf(input, '旧账的十七笔'), outcome: 'keep', reason: '全书没有再提这些欠款。', checkedBlocks: [account] }] });
}

/** The whole read-through, with 全书审阅统合总结 left unanswered: the read-through never waits for it. */
export const readThroughAnswer: CapturedOrdinaryAnswer = (_request, message, toolResults = []) => windowAnswer(message) ?? checkAnswer(message, toolResults) ??
  { kind: 'adapter-failure', code: 'CAPTURED_OTHER_STEP', message: 'not part of the read-through', status: 400 };
