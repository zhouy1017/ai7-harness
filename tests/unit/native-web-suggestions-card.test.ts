import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBaselineAnalysisCard } from '../../src/renderer/baseline-analysis-card.js';
import { ANALYSIS_MORE_REPORT_ROWS } from '../../src/renderer/analysis-paging-labels.js';
import { setTechnicalLayerVisible } from '../../src/renderer/technical-layer.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

// Google's search suggestions beside the Book's analysis result (ADR 0110, #1771), over a synthetic report: the main process
// is a stub that never answers, so no picture is drawn and nothing is opened.

const BOOK = '11111111-1111-4111-8111-111111111111';
const DIGEST = 'a'.repeat(64);
const CHARGES = { searches: 1, reads: null, basis: 'provider-reported' };
const report = { schema: 'ai7.analysis.run-report/1', runRecordId: '22222222-2222-4222-8222-222222222222', taskIntentId: 'task', attemptId: null, resultSetRevisionId: null, classification: 'completed',
  recordedAt: '2026-11-01T00:00:00Z', stages: [], units: { submitted: 1, reused: 0, recomputed: 1, gaps: 0, retried: 0 }, unitRows: [], unitPage: { shown: 0, total: 1, nextOrdinal: 0 },
  adaptations: [], failures: [], usagePerStage: {}, findingCounts: [], assurance: { state: 'not-run', size: 0, candidateCount: 0 }, ifRedone: { state: 'closed', items: [] },
  reportDigest: DIGEST, accountingDigest: 'b'.repeat(64),
  nativeWeb: { route: 'synthetic-route', model: 'synthetic-model', search: { source: 'model-native', state: 'worked' }, read: { source: 'this-computer', state: null }, charges: CHARGES,
    continuations: 0, unverified: [], steps: [{ step: 'with-task', states: { search: 'worked' }, failures: [], sources: [], citations: [], searchSuggestions: { state: 'provided' },
      charges: CHARGES, continuations: 0, unitOrdinal: 2, claimId: null, attemptIndex: 1 }] } };
// The Run of the result is also the Run of the newest history entry: with the technical layer open, one screen shows its report twice.
const HISTORY = { latestOrdinal: 1, resultSetId: 'result-set', kind: 'baseline', entries: [{ ordinal: 1, revisionId: 'revision-1', digest: 'c'.repeat(64), mode: 'baseline', modeLabel: '首次分析',
  current: true, freshness: 'current', freshnessLabel: '当前', predecessor: null, gapCount: 0, conflictCount: 0, unitsClosed: 1, unitsTotal: 1, counts: { reused: 0, recomputed: 1, invalidated: 0, bypassed: 0 },
  manuscriptPin: { revisionId: 'manuscript-1', revisionDigest: 'd'.repeat(64), revisionLabel: '第 1 版' }, createdAt: '2026-11-01T00:00:00Z', usage: { requests: 1, inputTokens: 1, outputTokens: 1 },
  producingRun: { runRecordId: report.runRecordId, classification: 'completed' }, report, reportAbsentReason: null }] };
const reading = { bookId: BOOK, state: 'settled', stateLabel: '完成', resultSetRevision: null, inspectedRevision: null, taskIntent: null, planEnvelope: null, planVersion: null, coverageManifest: null,
  run: null, checkpoint: null, history: HISTORY, actions: { canPrepare: false }, updateControls: null, listPages: {}, namedNonEffects: [],
  taskOutcome: { outcomeId: 'current', classification: 'completed', label: '完成', safeNextAction: '', report, reportAbsentReason: null },
} as unknown as Parameters<ReturnType<typeof createBaselineAnalysisCard>['renderBaselineAnalysis']>[1];

let uninstall: () => void;
beforeEach(() => { uninstall = installMiniDom(); vi.useFakeTimers(); setTechnicalLayerVisible(false); vi.stubGlobal('window', { setTimeout, clearTimeout, setInterval, clearInterval });
  // The card opens the paged report by its element kind, which the minimal DOM does not tell apart.
  vi.stubGlobal('HTMLDetailsElement', MiniElement); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); setTechnicalLayerVisible(true); uninstall(); });
const details = (className: string | undefined, ...rows: HTMLElement[]) => { const node = document.createElement('details'); node.className = className ?? 'technical-details'; node.append(document.createElement('summary'), ...rows); return node; };

/** The card drawn over a main process that never answers, with the technical layer open or closed. */
function drawn(technical: boolean): MiniElement {
  setTechnicalLayerVisible(technical);
  const root = miniDocument.createElement('section'); root.dataset['analysisBookId'] = BOOK; miniDocument.body.append(root);
  Object.assign(window, { ai7: { inspectBaselineAnalysis: async () => reading, inspectCustomAnalysisDimensions: async () => ({ dimensions: [] }), renderSearchSuggestions: vi.fn(() => new Promise<never>(() => undefined)),
    openSourceInBrowser: vi.fn(), getAnalysisRunReportRows: async () => ({ reportDigest: DIGEST, rows: [], next: null }) } });
  const card = createBaselineAnalysisCard({ screen: root as unknown as HTMLElement, technicalDetails: details, taskDrawer: { refresh: vi.fn() }, setStatus: vi.fn(), rendererErrorMessage: () => '' } as unknown as Parameters<typeof createBaselineAnalysisCard>[0]);
  card.renderBaselineAnalysis(root as unknown as HTMLElement, reading, '公开合成书');
  return root;
}
async function paged(place: MiniElement): Promise<void> { place.querySelectorAll('button').find((button) => button.textContent === ANALYSIS_MORE_REPORT_ROWS)!.click(); await vi.advanceTimersByTimeAsync(0); }

it('stands the strips before the closed Run Report, and keeps one strip when the report’s rows are paged', async () => {
  const outcome = drawn(false).querySelector('.analysis-outcome')!;
  const placed = (): Array<string | number | boolean> => { const fold = outcome.querySelector('details.analysis-run-report')!; const at = outcome.children.indexOf(fold);
    return [outcome.children[at - 1]!.className, fold.parentElement === outcome, fold.querySelectorAll('.native-web-strip').length, outcome.querySelectorAll('.native-web-suggestions-block').length]; };
  expect([...placed(), outcome.querySelector('details.analysis-run-report')!.open]).toEqual(['native-web-suggestions-block', true, 0, 1, false]);
  const strip = outcome.querySelector('.native-web-strip') as MiniElement;
  expect(strip.dataset['nativeWebStep']).toBe('0');
  await paged(outcome);
  // The report was replaced by its longer self, opened as before; the strip beside it is the same one, and still the only one.
  expect([...placed(), outcome.querySelector('details.analysis-run-report')!.open]).toEqual(['native-web-suggestions-block', true, 0, 1, true]);
  expect(outcome.querySelector('.native-web-strip')).toBe(strip);
});

it('gives the same Run’s report under its history entry a strip of its own, which paging either report leaves in place', async () => {
  const root = drawn(true);
  const places = [root.querySelector('.analysis-outcome')!, root.querySelector('.analysis-history-entry')!];
  const strips = (): Array<MiniElement | null> => places.map((place) => place.querySelector('.native-web-strip'));
  const first = strips();
  expect([first[0] !== null, first[1] !== null, first[0] !== first[1], root.querySelectorAll('.native-web-strip').length]).toEqual([true, true, true, 2]);
  for (const place of places) {
    await paged(place);
    expect(strips().map((strip, at) => strip === first[at])).toEqual([true, true]);
    expect(root.querySelectorAll('.native-web-suggestions-item').map((item) => item.querySelectorAll('.native-web-strip').length)).toEqual([1, 1]);
  }
});
