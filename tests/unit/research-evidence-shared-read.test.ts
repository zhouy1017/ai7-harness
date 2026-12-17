import { describe, expect, it } from 'vitest';
import { readFindingSources } from '../../src/renderer/research-evidence-labels.js';

// Issue #1967: every review card of a run reads that run's factual-verification pages for its own finding. Cards read at once share
// one read of a Book's run, which ends with it: a failure reaches each card, and any card may read again afterwards.
type Page = { results: Array<{ resultId: string; reviewFindingId: string; taskIntentId: string }>; nextCursor: number | null };
const results = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ resultId: `${prefix}-r${index}`, reviewFindingId: `${prefix}-f${index}`, taskIntentId: `${prefix}-t${index}` }));

function fakeApi(pages: Record<string, Page[]>, fail: { next: boolean } = { next: false }) {
  const reads: string[] = [];
  let release: () => void = () => undefined;
  const open = new Promise<void>((resolve) => { release = resolve; });
  const api = {
    inspectFactualVerification: async (input: { bookId: string; reviewRunId: string; after: number | null }) => {
      reads.push(`${input.bookId}/${input.reviewRunId}@${input.after}`);
      await open;
      if (fail.next) throw new Error('unavailable');
      const run = pages[`${input.bookId}/${input.reviewRunId}`]!;
      return run[input.after ?? 0]!;
    },
    inspectEvidenceWorkspace: async (input: { resultId: string }) => ({ sources: [{ cardId: `card-${input.resultId}`, sourceKind: 'web', sourceRef: 'https://example.org/a', title: 'T', excluded: false, evidenceId: 'e', url: 'https://example.org/a' }], nextSourceCursor: null }),
    inspectResearchEvidence: async () => ({ records: [], next: null }),
  };
  return { api: api as never, reads, release };
}
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('cards of one review run share one read of its pages', () => {
  const pages = { 'b/run': [{ results: results('a', 2), nextCursor: 1 }, { results: results('a', 2).map((row) => ({ ...row, reviewFindingId: `${row.reviewFindingId}x`, resultId: `${row.resultId}x` })), nextCursor: null }] as Page[] };

  it('reads each page once for many cards at once, and each card gets its own finding', async () => {
    const { api, reads, release } = fakeApi(pages);
    const cards = ['a-f0', 'a-f1x', 'a-f0', 'a-f1', 'a-f1x', 'a-f0'].map((finding) => readFindingSources(api, 'b', 'run', undefined, finding));
    await settle();
    release();
    const read = await Promise.all(cards);
    expect(reads).toEqual(['b/run@null', 'b/run@1']);
    expect(read.map((sources) => [...sources.keys()])).toEqual([['a-f0'], ['a-f1x'], ['a-f0'], ['a-f1'], ['a-f1x'], ['a-f0']]);
  });

  it('keeps nothing once the read ends: a later card reads the pages again', async () => {
    const { api, reads, release } = fakeApi(pages);
    release();
    await readFindingSources(api, 'b', 'run', undefined, 'a-f0');
    await readFindingSources(api, 'b', 'run', undefined, 'a-f0');
    expect(reads).toEqual(['b/run@null', 'b/run@1', 'b/run@null', 'b/run@1']);
  });

  it('gives every card the failure of a shared read and lets each read again', async () => {
    const fail = { next: true };
    const { api, reads, release } = fakeApi(pages, fail);
    const cards = ['a-f0', 'a-f1', 'a-f0x'].map((finding) => readFindingSources(api, 'b', 'run', undefined, finding));
    await settle();
    release();
    expect((await Promise.all(cards)).map((sources) => sources.size)).toEqual([0, 0, 0]);
    expect(reads).toEqual(['b/run@null']);
    fail.next = false;
    const again = await Promise.all(['a-f0', 'a-f1'].map((finding) => readFindingSources(api, 'b', 'run', undefined, finding)));
    expect(again.map((sources) => [...sources.keys()])).toEqual([['a-f0'], ['a-f1']]);
    expect(reads.filter((read) => read === 'b/run@null')).toHaveLength(2);
  });

  it('never lends one run’s or Book’s read to another', async () => {
    const other = { ...pages, 'b/run2': [{ results: results('c', 1), nextCursor: null }] as Page[], 'b2/run': [{ results: results('d', 1), nextCursor: null }] as Page[] };
    const { api, reads, release } = fakeApi(other);
    const reading = [readFindingSources(api, 'b', 'run', undefined, 'a-f0'), readFindingSources(api, 'b', 'run2', undefined, 'c-f0'), readFindingSources(api, 'b2', 'run', undefined, 'd-f0'), readFindingSources(api, 'b', 'run2', undefined, 'a-f0')];
    await settle();
    release();
    const read = await Promise.all(reading);
    expect(read.map((sources) => [...sources.keys()])).toEqual([['a-f0'], ['c-f0'], ['d-f0'], []]);
    expect([...reads].sort()).toEqual(['b/run2@null', 'b/run@1', 'b/run@null', 'b2/run@null']);
  });
});
