import { vi } from 'vitest';
import type { ReviewRunProjection, ReviewWorkspaceProjection } from '../../src/shared/protocol.js';
import { REVIEW_LEDGER_REQUIRED_SCANS, type ReviewLedgerAnchor, type ReviewLedgerJudgmentProjection, type ReviewLedgerProjection } from '../../src/shared/protocol/review-ledger.js';
import type { BookBriefFields } from '../../src/shared/protocol/book-brief.js';
import type { BriefView, StartReady, WorkbenchCommands, WorkbenchHost, WorkbenchScope } from '../../src/renderer/workbench/contract.js';
import { mountWorkbench, type MountWorkbenchOptions, type WorkbenchSurface } from '../../src/renderer/workbench/mount.js';
import { localMemory } from '../../src/renderer/workbench/memory.js';
import type { WorkbenchMemoryStore } from '../../src/renderer/workbench/store.js';
import { miniDocument, MiniElement } from './mini-dom.js';

/** Synthetic records for the review workbench (Issue #1886): invented words only, in the service's own shapes. */
export const SCOPE: WorkbenchScope = { bookId: 'book-a', manuscriptId: 'manuscript-a', branchId: 'branch-a' };
export const REQUIRED = REVIEW_LEDGER_REQUIRED_SCANS.map((scan) => scan.checkId as string);
const COUNTS = { must: 0, should: 0, note: 0, pending: 0, handled: 0, ignored: 0 };
export const manuscript = (revision = 1) => ({ manuscriptId: SCOPE.manuscriptId, branchId: SCOPE.branchId, revisionId: `revision-${revision}`, revisionLabel: `r${revision}`, journalSequence: revision, workingDigest: `digest-${revision}` });

export function workspaceOf(change: Partial<ReviewWorkspaceProjection> = {}): ReviewWorkspaceProjection {
  const open = { available: true, unavailableReason: null };
  return {
    bookId: SCOPE.bookId, connectivity: 'online', manuscript: { ...manuscript(), totalBlocks: 40 }, configuration: { schema: 's', version: '1', digest: 'd' },
    categories: REVIEW_LEDGER_REQUIRED_SCANS.map((scan) => ({ categoryId: scan.checkId, label: scan.label, available: true, unavailableReason: null, scopes: { whole: open, chapters: open, changed: open, selection: open } })),
    coverage: [], scopeOptions: { whole: open, changed: open, selection: open, chapters: { ...open, basis: 'outline', chapters: ['第一章 渡口', '第二章 雨夜', '第三章 归人'].map((title, index) => ({ blockId: `chapter-${index + 1}`, title, level: 1, position: index * 10 + 1, endPosition: index * 10 + 10 })) } },
    newReview: open, runs: [], runsTruncated: false, run: null, ...change,
  } as unknown as ReviewWorkspaceProjection;
}

export function runOf(change: Partial<ReviewRunProjection> = {}, states: Readonly<Record<string, object>> = {}): ReviewRunProjection {
  return {
    reviewRunId: 'run-1', ordinal: 1, label: '第 1 次', state: 'settled', stateLabel: '已结束', canContinue: false, scope: { kind: 'whole', label: '全书', selectedRange: null, selection: null }, manuscript: manuscript(),
    categories: REVIEW_LEDGER_REQUIRED_SCANS.map((scan, position) => ({ categoryId: scan.checkId, label: scan.label, position, state: 'settled', stateLabel: '', detail: null, plan: null, progress: null, findingsCount: 0, excludedCount: 0, ...states[scan.checkId] })),
    findings: [], findingsTotal: 0, findingCounts: COUNTS, ...change,
  } as unknown as ReviewRunProjection;
}

export const quotation = (text: string, position = 12, blockId = `block-${position}`): ReviewLedgerAnchor => ({ state: 'verbatim', blockId, position, fromGrapheme: 0, toGrapheme: text.length, text, quotation: { level: 'verbatim' } });

export function judgmentOf(judgmentId: string, change: Partial<ReviewLedgerJudgmentProjection> = {}): ReviewLedgerJudgmentProjection {
  return { judgmentId, judgmentKey: judgmentId, producer: 'read-through', standing: 'standing', standingReason: null, severity: 'should', claim: `判断 ${judgmentId}`, primaryAnchors: [quotation('雨下了一夜。')], memberIds: [], premises: [],
    counterexample: { statement: '第三章又说那夜无雨。', anchor: quotation('那夜月色很好。', 25) }, risk: '读者会以为写错了。', outwardWording: null, relies: [], decision: null, recheck: [], delivery: { eligible: true, reason: null }, ...change };
}

export function ledgerOf(judgments: ReadonlyArray<ReviewLedgerJudgmentProjection>, change: Partial<ReviewLedgerProjection> = {}): ReviewLedgerProjection {
  const revision = change.revision ?? 1;
  return {
    schema: 'ai7.review-ledger/1', key: { ledgerId: 'ledger-1', ...SCOPE, manuscriptRevisionId: 'revision-1', manuscriptRevisionLabel: 'r1', primaryReviewRunId: 'run-1' }, latestRevision: revision, contributors: [],
    checks: REVIEW_LEDGER_REQUIRED_SCANS.map((scan) => ({ checkId: scan.checkId, label: scan.label, track: 'scan', required: true, state: 'done-no-findings', reason: null, findingCount: 0, intervals: [], coverage: { blocks: 40, coveredBlocks: 40, graphemes: 400, coveredGraphemes: 400 }, contributors: [] })),
    chapters: [1, 2, 3].map((ordinal) => ({ chapterBlockId: `chapter-${ordinal}`, title: `第${'一二三'[ordinal - 1]}章`, level: 1, startPosition: ordinal * 10 - 9, endPosition: ordinal * 10, state: 'read', stateLabel: '已通读原文', blocks: 10, readBlocks: 10 })),
    members: [], judgments, gaps: [], complete: true, delivery: { deliverable: true, blockers: [], disclosures: [] }, freshness: { state: 'current', changedBlocks: 0, label: '' }, ...change, revision,
  } as ReviewLedgerProjection;
}

/** What the plan on screen names as its recipients, unless a case answers another. */
export const RECEIPT = 'a'.repeat(64);
export const READY: StartReady = { state: 'ready', procedure: { procedureId: 'ai7-procedure/comprehensive-review', version: 1, digest: 'p' }, checks: REVIEW_LEDGER_REQUIRED_SCANS.map((scan) => ({ checkId: scan.checkId, label: scan.label, unavailable: null })), readThrough: true,
  categoryIds: [...REQUIRED, 'read-through'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, localCheck: {} as StartReady['localCheck'] };
export const FIELDS: BookBriefFields = { genre: null, period: { background: null, scale: null }, protectedStyle: null, stage: null, people: [] };
export const briefOf = (version: number, fields: Partial<BookBriefFields> = {}): BriefView => ({ version, fields: { ...FIELDS, ...fields }, offeredPeople: [{ field: 'authors', name: '甲' }] });
export const bridgeError = (code: string, message: string) => ({ code, message });

export interface Bench {
  readonly surface: WorkbenchSurface;
  readonly commands: { [K in 'readReview' | 'readPlan' | 'previewStart' | 'start' | 'startLocalCheck' | 'continueRun']: ReturnType<typeof vi.fn> };
  readonly host: { readonly [K in 'settle' | 'jump' | 'openRun' | 'openSettings' | 'reimport' | 'started' | 'setStatus']: ReturnType<typeof vi.fn> };
  readonly column: { readonly [K in 'showWorkbench' | 'hideWorkbench' | 'showComments' | 'showOutline']: ReturnType<typeof vi.fn> };
  readonly root: MiniElement;
  find(selector: string): HTMLElement;
  has(selector: string): boolean;
  text(): string;
  type(name: string, value: string, event?: object): void;
}

export interface BenchInput {
  readonly view?: 'preact' | 'native';
  readonly views?: MountWorkbenchOptions['views'];
  readonly review?: () => ReviewWorkspaceProjection;
  readonly commands?: Partial<WorkbenchCommands>;
  readonly host?: Partial<WorkbenchHost>;
  readonly memory?: WorkbenchMemoryStore;
  /** Why the model settings or the last choice could not be read; absent, they were. */
  readonly modelProblem?: string;
}

/** The real workbench over offline commands: every answer is a resolved promise, and each call is recorded. */
export function bench(input: BenchInput = {}): Bench {
  const review = input.review ?? (() => workspaceOf());
  const commands = {
    readReview: vi.fn(async () => review()), readPlan: vi.fn(async () => READY),
    previewStart: vi.fn(async () => ({ steps: [], scope: '当前稿件全书', units: 12, reference: [], send: '发往合成服务', usage: '', adaptations: [], estimate: { sentence: '预计 12 次调用' }, startReceipt: RECEIPT })),
    start: vi.fn(async () => workspaceOf({ run: runOf({ state: 'running' }) })), startLocalCheck: vi.fn(async () => workspaceOf({ run: runOf({ reviewRunId: 'run-local', categories: [] }) })), continueRun: vi.fn(async () => workspaceOf({ run: runOf({ state: 'running' }) })),
    ...input.commands,
  };
  const host = { settle: vi.fn(async () => true), jump: vi.fn(async () => true), openRun: vi.fn(), openSettings: vi.fn(), reimport: vi.fn(), started: vi.fn(), setStatus: vi.fn(),
    errorMessage: (error: unknown, fallback: string) => (error as { message?: string }).message ?? fallback, errorCode: (error: unknown) => (error as { code?: string }).code ?? null, ...input.host };
  const column = {
    showWorkbench: vi.fn(() => surface.columnShows('workbench')), hideWorkbench: vi.fn(() => surface.columnShows(null)),
    showComments: vi.fn(() => surface.columnShows('comments')), showOutline: vi.fn(() => surface.columnShows('outline')),
  };
  const surface: WorkbenchSurface = mountWorkbench({ scope: SCOPE, commands: commands as unknown as WorkbenchCommands, host, column, memory: input.memory ?? localMemory(undefined), chooser: document.createElement('div'),
    ...(input.view === undefined ? {} : { view: input.view }), ...(input.views === undefined ? {} : { views: input.views }) });
  const root = new MiniElement('main');
  miniDocument.body.append(root);
  root.append(surface.lead as unknown as MiniElement, surface.tabs as unknown as MiniElement, surface.panel as unknown as MiniElement);
  if (input.modelProblem === undefined) surface.store.setExecution({}, false); else surface.store.setModelProblem(input.modelProblem);
  const find = (selector: string): HTMLElement => {
    const found = root.querySelector(selector);
    if (found === null) throw new Error(`Nothing on the workbench answers ${selector}`);
    return found as unknown as HTMLElement;
  };
  return { surface, commands: commands as unknown as Bench['commands'], host: host as unknown as Bench['host'], column, root, find, has: (selector) => root.querySelector(selector) !== null, text: () => root.textContent,
    type(name, value, event = {}) {
      const field = find(`[data-workbench-field="${name}"]`) as HTMLTextAreaElement;
      field.focus();
      field.value = value;
      (field as unknown as MiniElement).dispatchEvent({ type: 'input', bubbles: true, isComposing: false, ...event });
    } };
}

/** Lets every answered command and Preact's own queued render finish. */
export async function settled(): Promise<void> { for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setImmediate(resolve)); }
export const key = (target: HTMLElement, name: string, change: object = {}): void => { (target as unknown as MiniElement).dispatchEvent({ type: 'keydown', bubbles: true, key: name, isComposing: false, ...change }); };
