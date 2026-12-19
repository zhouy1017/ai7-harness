import { baselineProcedureDefinition, fullReviewProcedureDefinition } from '../../src/service/procedures/preinstalled.js';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProtocolError, decodeRequest } from '../../src/service/request-frames.js';
import { MAX_SKILL_PACKAGE_BYTES } from '../../src/service/imported-skills.js';
import { BUILTIN_REVIEW_CATEGORY_CONFIGURATION } from '../../src/service/review/category-configuration.js';
import {
  BASELINE_ANALYSIS_MODE_GOALS,
  BASELINE_ANALYSIS_TASK_GOAL,
  MAX_BOOK_DELIVERY_PACKAGE_PURPOSE_CHARACTERS,
  MAX_EDIT_CODE_UNITS,
  MAX_EXPORT_DESTINATION_CODE_UNITS,
  MAX_MARK_BODY_CODE_UNITS,
  MAX_MILESTONE_PURPOSE_CODE_UNITS,
  MAX_PRODUCTION_DOCUMENT_DELIVERY_NOTE_CHARACTERS,
  MAX_PRODUCTION_DOCUMENT_PHASE_REASON_CHARACTERS,
  MAX_PRODUCTION_DOCUMENT_RECIPIENT_CHARACTERS,
  MAX_PROPOSAL_CONFLICT_UNITS,
  MAX_PUBLICATION_BASIS_CHARACTERS,
  MAX_PUBLICATION_SCOPE_CHARACTERS,
  MAX_REPLACEMENT_EXCLUSIONS,
  MAX_REVIEW_FINDING_REASON_CHARACTERS,
  MAX_REVIEW_RUN_CATEGORIES,
} from '../../src/shared/protocol.js';
import type { ReviewOperation, ServiceOperation, ServiceOperationMap, ServiceRequest } from '../../src/shared/protocol.js';

const encoder = new TextEncoder();

describe('one-step drawer launch frames (#1455)', () => {
  const bookId = '11111111-1111-4111-8111-111111111111';
  const commands = [
    ['launchBaselineAnalysis', { goal: BASELINE_ANALYSIS_TASK_GOAL, update: null }],
    ['launchCustomAnalysis', { dimensionId: bookId, update: null }],
    ['launchWritingTask', { typeId: 'promotion-article', audience: '读者', channel: '本社', requirements: null }],
    ['launchInitialEvaluation', {}], ['launchReadersReport', { template: 'author' }],
    ['launchEvaluationRewrite', { recordId: bookId }],
  ] as const;
  it('admits review options and both new preview operations with closed inputs (#1657)', () => {
    const input = { bookId, categoryIds: ['typos-and-usage'], clientCommandId: randomUUID(),
      scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, startWhen: 'idle',
      planEdits: { removedSteps: ['assurance-sampling'], disallowedAdaptations: [], askFirstAdaptations: ['safe-retry'], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 1000 } } };
    const decode = (op: string, input: unknown) => decodeRequest(encoder.encode(JSON.stringify({ id: bookId, op, input })));
    expect(decode('launchReviewRun', input).input).toEqual(input);
    const low = { modelConnectionId: bookId, modelId: 'model', reasoningEffort: 'off' };
    const matched = { ...input, reviewModelTiers: { low } };
    expect(decode('launchReviewRun', matched).input).toEqual(matched);
    for (const reviewModelTiers of [{ low: { modelId: 'model' } }, { low: { ...low, route: 'extra' } }, { other: low }, []]) {
      expect(() => decode('launchReviewRun', { ...input, reviewModelTiers })).toThrow(ProtocolError);
    }
    for (const bad of [{ ...input, startWhen: 'later' }, { ...input, planEdits: { ...input.planEdits, extra: true } },
      { ...input, planEdits: { ...input.planEdits, evidenceAssuranceLevel: 'quick' } }]) expect(() => decode('launchReviewRun', bad)).toThrow(ProtocolError);
    const { bookId: _book, ...review } = input;
    const scoped = { manuscriptId: bookId, branchId: bookId, baseRevisionId: bookId, expectedJournalSequence: 0,
      expectedLocksDigest: 'a'.repeat(64), instruction: '检查选中文字', scope: { mode: 'unlocked-only', range: { kind: 'document' } } };
    for (const [operation, launchInput] of [['launchReviewRun', review], ['startScopedAiEdit', scoped]]) {
      const preview = { bookId, launch: { operation, input: launchInput } };
      expect(decode('previewTaskLaunch', preview).input).toEqual(preview);
    }
    expect(() => decode('previewTaskLaunch', { bookId, launch: { operation: 'prepareReviewRun', input: review } })).toThrow(ProtocolError);
    // The default a composer had on screen is a model choice's shape, and empty where none was set (#1887).
    for (const shownDefault of [{}, { modelConnectionId: 'connection', modelId: 'account/model', reasoningEffort: 'off' }]) expect(decode('startScopedAiEdit', { ...scoped, bookId, shownDefault }).input).toEqual({ ...scoped, bookId, shownDefault });
    for (const shownDefault of [null, 'model', { modelId: '' }, { modelId: 'm', extra: true }]) expect(() => decode('startScopedAiEdit', { ...scoped, bookId, shownDefault })).toThrow(ProtocolError);
  });
  it('decodes review relaunch through the existing review launch operation (#1656)', () => {
    const frame = { id: randomUUID(), op: 'launchReviewRun', input: { bookId, categoryIds: ['typos-and-usage'],
      scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, clientCommandId: randomUUID(),
      relaunchOf: { kind: 'review-run', ref: bookId, runRecordId: bookId, revision: `0:0:0:${'a'.repeat(64)}`, cancelsFirst: false } } };
    expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
    expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: { ...frame.input, relaunchOf: { ...frame.input.relaunchOf, revision: 'invalid' } } })))).toThrow(ProtocolError);
  });
  it.each(commands)('decodes %s relaunch source and redo metadata additively (#1656)', (op, task) => {
    const kind = op === 'launchWritingTask' ? 'writing' : op === 'launchInitialEvaluation' ? 'initial-evaluation'
      : op === 'launchReadersReport' ? 'readers-report' : op === 'launchEvaluationRewrite' ? 'evaluation-rewrite' : 'baseline-analysis';
    const relaunchOf = { kind, ref: bookId, runRecordId: bookId, revision: 'a'.repeat(64), cancelsFirst: false };
    const frame = { id: randomUUID(), op, input: { bookId, ...task, clientCommandId: randomUUID(), redoOf: bookId, relaunchOf } };
    expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
    for (const invalid of [{ ...relaunchOf, extra: true }, { ...relaunchOf, revision: 'broken' }, { ...relaunchOf, runRecordId: 'broken' }, { ...relaunchOf, cancelsFirst: 'yes' }]) {
      expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: { ...frame.input, relaunchOf: invalid } })))).toThrow(ProtocolError);
    }
  });
  it.each(commands)('decodes %s with a closed choice and command identity', (op, task) => {
    const input = { bookId, ...task, clientCommandId: randomUUID(), executionConfig: { modelConnectionId: 'instance-reference', modelId: 'account/model', reasoningEffort: 'high' }, rememberedChoice: true };
    const frame = { id: randomUUID(), op, input };
    expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
    const { bookId: _book, ...previewRequest } = input;
    const preview = { id: randomUUID(), op: 'previewTaskLaunch', input: { bookId, launch: { operation: op, input: previewRequest } } };
    expect(decodeRequest(encoder.encode(JSON.stringify(preview)))).toEqual(preview);
    expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...preview, input: { ...preview.input, launch: { ...preview.input.launch, input: { ...previewRequest, bookId } } } })))).toThrow(ProtocolError);
    const options = { removedSteps: [], disallowedAdaptations: [], runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 50_000 } };
    expect(decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: { ...input, planEdits: options, startWhen: 'idle' } })))).toMatchObject({ input: { planEdits: options, startWhen: 'idle' } });
    expect(decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: { ...input, startWhen: 'when-online' } })))).toMatchObject({ input: { startWhen: 'when-online' } });
    for (const invalid of [{ ...input, clientCommandId: 'broken' }, { ...input, executionConfig: { endpoint: 'private' } },
      { ...input, rememberedChoice: 'yes' }, { ...input, startWhen: 'later' }, { ...input, authorize: true },
      { ...input, planEdits: { ...options, endpoint: 'private' } }, { ...input, planEdits: { ...options, runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 0 } } }]) {
      expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: invalid })))).toThrow(ProtocolError);
    }
    if (op === 'launchBaselineAnalysis') expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: { ...input, reconfirm: false } })))).toThrow(ProtocolError);
  });
});

it('carries the factual assurance and offline start in one review launch without widening legacy preparation (#1455)', () => {
  const input = { bookId: randomUUID(), clientCommandId: randomUUID(), categoryIds: ['factual-review'],
    scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, evidenceAssuranceLevel: 'strict', startWhen: 'when-online' };
  const frame = { id: randomUUID(), op: 'launchReviewRun', input };
  expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
  for (const invalid of [{ ...input, evidenceAssuranceLevel: 'unknown' }, { ...input, startWhen: 'later' },
    { ...input, categoryIds: ['typos-and-usage'] }]) {
    expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: invalid })))).toThrow(ProtocolError);
  }
  expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frame, op: 'prepareReviewRun' })))).toThrow(ProtocolError);
});

describe('editable procedure commands (#1170)', () => {
  it('carries exact version selections and new versions without accepting execution authority', () => {
    const document = baselineProcedureDefinition();
    const procedure = { procedureId: document.id, version: 1, digest: 'a'.repeat(64) };
    const input = { procedureId: null, basedOn: procedure, title: '新工序', editorInstruction: '保留短句', stages: document.stages };
    for (const command of [{ action: 'inspect' }, { action: 'save', input }, { action: 'stop', procedure },
      { action: 'select', bookId: randomUUID(), procedure }]) {
      const frame = { id: randomUUID(), op: 'procedureLibrary', input: command };
      expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
    }
    for (const invalid of [{ ...input, provider: 'live' }, { ...input, basedOn: { ...procedure, digest: 'latest' } },
      { ...input, stages: [{ ...document.stages[0], run: true }] }]) {
      expect(() => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), op: 'procedureLibrary', input: { action: 'save', input: invalid } })))).toThrow(ProtocolError);
    }
  });

  it('carries 空闲时处理 as a stage’s literal true and nothing else (#1200)', () => {
    const document = fullReviewProcedureDefinition();
    const decode = (mark: object) => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), op: 'procedureLibrary', input: { action: 'save', input: {
      procedureId: document.id, basedOn: { procedureId: document.id, version: 1, digest: 'a'.repeat(64) }, title: document.title, editorInstruction: document.editorInstruction,
      stages: document.stages.map((stage, index) => index === 1 ? { ...stage, ...mark } : stage) } } }))) as { input: { input: { stages: readonly object[] } } };
    expect(decode({ deferred: true }).input.input.stages[1]).toEqual({ ...document.stages[1], deferred: true });
    expect(decode({}).input.input.stages).toEqual(document.stages);
    for (const deferred of [false, null, 'true', 1]) expect(() => decode({ deferred }), String(deferred)).toThrow(ProtocolError);
  });
});

describe('explicit local review options (#1119)', () => {
  it('binds finite affirmative options only to the local entry and rejects resource/model additions', () => {
    const options = { punctuation: 'chinese-prose', numerals: 'off', publication: 'unknown', numeralRules: [], numeralsConfirmed: false, excludedRanges: [], doubledEllipsisBlockIds: [] };
    const input = { bookId: randomUUID(), categoryIds: ['local-text-check'], scope: { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null }, localCheck: options };
    const frame = { id: randomUUID(), op: 'prepareReviewRun', input };
    expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
    for (const invalid of [
      { ...input, localCheck: undefined }, { ...input, categoryIds: ['typos-and-usage'] },
      { ...input, categoryIds: ['local-text-check', 'style-and-format'] }, { ...input, seriesId: randomUUID() },
      { ...input, materialIds: [randomUUID()] }, { ...input, localCheck: { ...options, numerals: 'editor-convention', numeralRules: ['N01'] } },
      { ...input, localCheck: { ...options, provider: 'fixture' } },
    ]) expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: invalid })))).toThrow(ProtocolError);
  });
});

describe('whole package archive frames (#953)', () => {
  it('accepts the archive review, exact destination, approval and cancellation through the real decoder', () => {
    const bookId = randomUUID();
    const packageVersionId = randomUUID();
    const options = { includeAnnotations: true, includeSuggestions: false };
    for (const body of [
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId, options, route: 'archive', offset: 40 } },
      { op: 'prepareBookDeliveryPackageArchiveExport', input: { bookId, packageVersionId, options, reviewDigest: 'a'.repeat(64), destination: resolve('package.zip') } },
      { op: 'approveBookDeliveryPackageArchiveExport', input: { bookId, exportId: randomUUID() } },
      { op: 'cancelBookDeliveryPackageArchiveExport', input: { jobId: randomUUID() } },
    ]) {
      const frame = { id: randomUUID(), ...body };
      expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
    }
  });

  it('refuses an unknown route or a relative archive destination before dispatch', () => {
    const base = { bookId: randomUUID(), packageVersionId: randomUUID(), options: { includeAnnotations: true, includeSuggestions: true } };
    for (const body of [
      { op: 'reviewBookDeliveryPackageExport', input: { ...base, route: 'network' } },
      { op: 'prepareBookDeliveryPackageArchiveExport', input: { ...base, reviewDigest: 'a'.repeat(64), destination: 'package.zip' } },
      // The archive names no members (Issue #959): an ignored list is refused, not carried.
      { op: 'prepareBookDeliveryPackageArchiveExport', input: { ...base, memberKeys: [], reviewDigest: 'a'.repeat(64), destination: resolve('package.zip') } },
      { op: 'approveBookDeliveryPackageArchiveExport', input: { bookId: base.bookId, exportId: 'not-an-id' } },
    ]) expect(() => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), ...body })))).toThrow(ProtocolError);
  });
});

describe('Book findings and paragraph analysis read boundaries (#952)', () => {
  it('accepts exact bounded read inputs and refuses forged actions, identities, offsets and radii', () => {
    const bookId = randomUUID();
    const input = { bookId, manuscriptId: randomUUID(), blockId: `blk_${'a'.repeat(24)}`, radius: 1 };
    for (const frame of [
      { id: randomUUID(), op: 'inspectBookFindings', input: { bookId, offset: 40 } },
      { id: randomUUID(), op: 'inspectParagraphAnalysis', input },
    ]) expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
    for (const invalid of [{ offset: -1 }, { offset: 0.5 }, { offset: 0, dispose: true }, { offset: 0, bookId: 'invalid' },
      { since: '' }, { since: 'z'.repeat(64) }, { since: null }, { whole: 1 }, { filters: null },
      { filters: { category: 'review:unknown' } }, { filters: { severity: 'unknown' } }, { filters: { status: 'unknown' } }, { filters: { extra: '' } }]) {
      expect(() => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), op: 'inspectBookFindings', input: { bookId, ...invalid } })))).toThrow(ProtocolError);
    }
    const merged = { id: randomUUID(), op: 'inspectBookFindings', input: { bookId, whole: true, since: 'a'.repeat(64), filters: { category: 'review:typos-and-usage', severity: '必须处理', status: '待处理' } } };
    expect(decodeRequest(encoder.encode(JSON.stringify(merged)))).toEqual(merged);
    for (const invalid of [{ radius: 5 }, { radius: -1 }, { radius: 1.5 }, { blockId: '' }, { manuscriptId: 'invalid' }, { write: true }]) {
      expect(() => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), op: 'inspectParagraphAnalysis', input: { ...input, ...invalid } })))).toThrow(ProtocolError);
    }
  });
});

// Issue #936: historical Run detail and link paging stay reads of the existing usage op.
describe('usage input bounds', () => {
  it('accepts closed filters, a safe link offset and an exact Run id only', () => {
    const base = { range: 'all', groupBy: 'book' } as const;
    for (const input of [base, { ...base, runOffset: 50, asOf: '2026-10-17T12:00:00.000Z' }, { ...base, runRecordId: randomUUID() }]) {
      const frame = { id: randomUUID(), op: 'inspectUsage', input } satisfies ServiceRequest;
      expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
    }
    for (const invalid of [{ range: 'year' }, { groupBy: 'route' }, { runOffset: -1 }, { runOffset: 0.5 }, { runOffset: null }, { runRecordId: 'not-an-id' }, { asOf: '2026-02-30' }, { asOf: null }, { write: true }]) {
      const frame = { id: randomUUID(), op: 'inspectUsage', input: { ...base, ...invalid } };
      expect(() => decodeRequest(encoder.encode(JSON.stringify(frame)))).toThrow(ProtocolError);
    }
  });
});

describe('Proposal workspace commands (#902)', () => {
  it('decodes the six exact inputs and refuses forged write or approval fields', () => {
    const common = { manuscriptId: randomUUID(), branchId: randomUUID(), resultId: null };
    const frames: ServiceRequest[] = [
      { id: randomUUID(), op: 'inspectProposalWorkspace', input: common },
      { id: randomUUID(), op: 'saveProposalDecisionDraft', input: { ...common, markIds: [randomUUID()], disposition: 'deferred', atomicGroupId: null, expectedScopeDigest: 'a'.repeat(64) } },
      { id: randomUUID(), op: 'batchProposalDecisionDraft', input: { ...common, scope: 'filter', markIds: [], chapterBlockId: null, changeType: null, review: 'unreviewed', disposition: 'accepted', confirmDigest: null } },
      { id: randomUUID(), op: 'recordProposalDecision', input: { ...common, expectedScopeDigest: 'a'.repeat(64), clientDecisionId: randomUUID() } },
      { id: randomUUID(), op: 'inspectApplyReceipt', input: { manuscriptId: common.manuscriptId, branchId: common.branchId, clientEffectId: randomUUID(), recovery: 'confirming' } },
      { id: randomUUID(), op: 'inspectApplyReceipt', input: { manuscriptId: common.manuscriptId, branchId: common.branchId, clientEffectId: randomUUID(), recovery: 'recheck' } },
      { id: randomUUID(), op: 'prepareReverseApply', input: { manuscriptId: common.manuscriptId, branchId: common.branchId, markId: randomUUID() } },
    ];
    for (const frame of frames) {
      expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
      expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frame, input: { ...frame.input, approved: true } })))).toThrow(ProtocolError);
    }
    // A re-check is a read: no value outside the four names, and no dispatch-shaped field rides along.
    expect(() => decodeRequest(encoder.encode(JSON.stringify({ ...frames[4], input: { ...frames[4]!.input, recovery: 'retry' } })))).toThrow(ProtocolError);
  });

  it('admits editor revision creation IDs only on a matching Apply shape', () => {
    const common = { manuscriptId: randomUUID(), branchId: randomUUID(), windowStartBlockId: `blk_${'1'.repeat(24)}`, clientEffectId: randomUUID() };
    const editorRevision = { kind: 'replace-current', clientMarkIds: [randomUUID()] } as const;
    const single = { ...common, markId: randomUUID(), interaction: 'accept-and-apply', editedText: null, reason: null, editorRevision } as const;
    const batch = { ...common, markIds: [randomUUID(), randomUUID()], editorRevision: { kind: 'revise', clientMarkIds: [randomUUID(), randomUUID()] } } as const;
    expectAcceptedInputs([{ op: 'applyChangeSuggestion', input: single }, { op: 'applyChangeSuggestionBatch', input: batch }]);
    expectRejectedInputs([
      ['applyChangeSuggestion', { ...single, interaction: 'apply-recorded-decision' }],
      ['applyChangeSuggestion', { ...single, editorRevision: { ...editorRevision, extra: true } }],
      ['applyChangeSuggestion', { ...single, editorRevision: { ...editorRevision, kind: 'other' } }],
      ['applyChangeSuggestionBatch', { ...batch, editorRevision }],
      ['applyChangeSuggestionBatch', { ...batch, editorRevision: { ...batch.editorRevision, clientMarkIds: ['x', 'y'] } }],
    ]);
  });

  it('preserves the existing batch Apply request bytes', () => {
    const frame: ServiceRequest = { id: '00000000-0000-4000-8000-000000000001', op: 'applyChangeSuggestionBatch', input: {
      manuscriptId: '00000000-0000-4000-8000-000000000002', branchId: '00000000-0000-4000-8000-000000000003', windowStartBlockId: `blk_${'1'.repeat(24)}`,
      markIds: ['00000000-0000-4000-8000-000000000004'], clientEffectId: '00000000-0000-4000-8000-000000000005',
    } };
    const bytes = encoder.encode(JSON.stringify(frame));
    expect(decodeRequest(bytes)).toEqual(frame);
    expect(bytes).toEqual(encoder.encode('{"id":"00000000-0000-4000-8000-000000000001","op":"applyChangeSuggestionBatch","input":{"manuscriptId":"00000000-0000-4000-8000-000000000002","branchId":"00000000-0000-4000-8000-000000000003","windowStartBlockId":"blk_111111111111111111111111","markIds":["00000000-0000-4000-8000-000000000004"],"clientEffectId":"00000000-0000-4000-8000-000000000005"}}'));
  });
});

/**
 * Every accepted frame in this suite is typed against the protocol (Issue #746): a frame literal is `satisfies
 * ServiceRequest`, a table of accepted rows is `ReadonlyArray<AcceptedInput>`, and a shared input is an `InputOf<op>`.
 * A key the protocol adds to an operation's input then fails `node tools/check.mjs` on the stale frame here, and
 * fixing the frame fails the decoder test until `requireInput`'s key list follows — the pin that would have caught the
 * 7a5b4bca regression, where `startEvaluation` was decoded with its old two keys while the main process sent three.
 * Rejection rows stay untyped on purpose: they are frames the protocol never sends.
 */
type InputOf<Operation extends ServiceOperation> = ServiceOperationMap[Operation]['input'];
type AcceptedInput = { [Operation in ServiceOperation]: { op: Operation; input: InputOf<Operation> } }[ServiceOperation];

/** The built-in configuration's categories, in its order; the frame bound must admit all of them at once. */
const BUILTIN_CATEGORY_IDS = BUILTIN_REVIEW_CATEGORY_CONFIGURATION.categories.map((entry) => entry.categoryId);
const WHOLE_SCOPE: InputOf<'prepareReviewRun'>['scope'] = { kind: 'whole', fromChapterBlockId: null, toChapterBlockId: null };
const CHAPTER_BLOCK = `blk_${'1'.repeat(24)}`;
const FINDING_ID = `rvf_${'0'.repeat(24)}`;

function frameOf(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

/** An accepted frame: only a request the protocol types can be encoded through here. */
function acceptedFrameOf(request: ServiceRequest): Uint8Array {
  return frameOf(request);
}

function rejectionFor(frame: Uint8Array): ProtocolError {
  try {
    decodeRequest(frame);
  } catch (error) {
    if (error instanceof ProtocolError) return error;
    throw error;
  }
  throw new Error('expected decodeRequest to reject this frame');
}

function expectAcceptedInputs(inputs: ReadonlyArray<AcceptedInput>): void {
  for (const entry of inputs) {
    const request = { id: randomUUID(), ...entry };
    expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
  }
}

function expectRejectedInputs(inputs: ReadonlyArray<readonly [string, unknown]>): void {
  const id = randomUUID();
  for (const [op, input] of inputs) {
    const error = rejectionFor(frameOf({ id, op, input }));
    expect(error).toBeInstanceOf(ProtocolError);
    expect(error.requestId).toBe(id);
  }
}

function flushJournalEditInput(insertText: string): InputOf<'flushJournalEdit'> {
  return {
    clientEditId: randomUUID(),
    manuscriptId: randomUUID(),
    branchId: randomUUID(),
    baseRevisionId: randomUUID(),
    blockId: `blk_${'0'.repeat(24)}`,
    windowStartBlockId: `blk_${'0'.repeat(24)}`,
    baseBlockDigest: 'a'.repeat(64),
    expectedJournalSequence: 3,
    fromGrapheme: 0,
    toGrapheme: 2,
    insertText,
  };
}

describe('decodeRequest accepts well-formed frames', () => {
  it('binds the partial result choice exclusively to cancellation of a named run', () => {
    const cancellation = { runRecordId: randomUUID(), partial: 'discard' } as const;
    const input = { bookId: randomUUID(), ref: randomUUID(), kind: 'baseline-analysis', action: 'cancel', cancellation } as const;
    const request = { id: randomUUID(), op: 'controlTaskRun', input } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    for (const change of [{ action: 'resume' }, { cancellation: { ...cancellation, partial: 'delete' } },
      { cancellation: { ...cancellation, extra: true } }, { cancellation: { partial: 'keep' } }]) {
      expect(() => decodeRequest(frameOf({ ...request, input: { ...input, ...change } }))).toThrow(ProtocolError);
    }
  });

  it('routes controls, edits and redo for every planned kind with bounded identities', () => {
    for (const kind of ['review-run', 'writing', 'initial-evaluation', 'readers-report', 'evaluation-rewrite'] as const) {
      const target = { bookId: randomUUID(), kind, ref: randomUUID() };
      for (const action of ['pause', 'resume', 'cancel'] as const) {
        const request = { id: randomUUID(), op: 'controlTaskRun', input: { ...target, action } } satisfies ServiceRequest;
        expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
        expect(() => decodeRequest(frameOf({ ...request, input: { ...request.input, action: 'rewind' } }))).toThrow(ProtocolError);
      }
      const edit = { id: randomUUID(), op: 'editTaskPlan', input: { ...target, planEnvelopeDigest: 'a'.repeat(64),
        removedSteps: [], disallowedAdaptations: ['safe-retry'] } } satisfies ServiceRequest;
      const redo = { id: randomUUID(), op: 'redoTaskPlan', input: target } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(edit))).toEqual(edit);
      expect(decodeRequest(acceptedFrameOf(redo))).toEqual(redo);
      expect(() => decodeRequest(frameOf({ ...redo, input: { ...target, kind: 'fixed-task' } }))).toThrow(ProtocolError);
    }
    const quick = { id: randomUUID(), op: 'quickStartReviewRun', input: { bookId: randomUUID(), reviewRunId: randomUUID(),
      planEnvelopeDigest: 'b'.repeat(64), ruleVersionId: randomUUID() } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(quick))).toEqual(quick);
  });
  it('accepts an operation that takes no input', () => {
    const request = { id: randomUUID(), op: 'ready', input: {} } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
  });

  it('accepts each shape of a discriminated input', () => {
    const bookRoute = { id: randomUUID(), op: 'resolveBookWorkbenchRoute', input: { kind: 'book', bookId: randomUUID() } } satisfies ServiceRequest;
    const revisionRoute = {
      id: randomUUID(),
      op: 'resolveBookWorkbenchRoute',
      input: { kind: 'revision', revisionId: randomUUID() },
    } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(bookRoute))).toEqual(bookRoute);
    const feedbackRoute = { ...bookRoute, input: { ...bookRoute.input, feedbackEntryId: `proposal-decision:${randomUUID()}` } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(feedbackRoute))).toEqual(feedbackRoute);
    for (const input of [
      { ...feedbackRoute.input, feedbackEntryId: 'x'.repeat(161) },
      { ...feedbackRoute.input, feedbackEntryId: null },
      { ...feedbackRoute.input, target: { kind: 'mark' } },
      { ...revisionRoute.input, feedbackEntryId: feedbackRoute.input.feedbackEntryId },
    ]) expect(() => decodeRequest(frameOf({ ...bookRoute, input }))).toThrow(ProtocolError);
    const materialRoute = { ...bookRoute, input: { ...bookRoute.input, learningMaterialKey: `proposal-decision:${randomUUID()}` } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(materialRoute))).toEqual(materialRoute);
    for (const input of [
      { ...materialRoute.input, learningMaterialKey: 'x'.repeat(161) },
      { ...materialRoute.input, learningMaterialKey: null },
      { ...materialRoute.input, target: { kind: 'mark' } },
      { ...revisionRoute.input, learningMaterialKey: materialRoute.input.learningMaterialKey },
    ]) expect(() => decodeRequest(frameOf({ ...bookRoute, input }))).toThrow(ProtocolError);
    expect(decodeRequest(acceptedFrameOf(revisionRoute))).toEqual(revisionRoute);
  });

  it('accepts an import review with each text-box choice (ADR 0086)', () => {
    for (const textBoxDisposition of ['retain', 'merge'] as const) {
      const request = {
        id: randomUUID(),
        op: 'prepareNewBookReview',
        input: {
          draftId: randomUUID(),
          expectedDraftVersion: 2,
          target: { kind: 'new-book', choiceId: 'new-book', confirmedTitle: '书名' },
          acceptDegradation: false,
          textBoxDisposition,
        },
      } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
  });

  it('accepts a nullable cursor', () => {
    const request = {
      id: randomUUID(),
      op: 'getHistoricalRevision',
      input: { revisionId: randomUUID(), cursor: null },
    } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
  });

  it('accepts a foreground-boundary inspection that names a Book and a Run record', () => {
    const request = {
      id: randomUUID(),
      op: 'inspectForegroundExecutionBoundary',
      input: { bookId: randomUUID(), runRecordId: randomUUID() },
    } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
  });

  it('accepts the three baseline-analysis operations with their exact inputs', () => {
    const inspect = { id: randomUUID(), op: 'inspectBaselineAnalysis', input: { bookId: randomUUID(), revisionId: null } } satisfies ServiceRequest;
    const inspectRevision = { id: randomUUID(), op: 'inspectBaselineAnalysis', input: { bookId: randomUUID(), revisionId: randomUUID() } } satisfies ServiceRequest;
    const prepare = { id: randomUUID(), op: 'prepareBaselineAnalysis', input: { bookId: randomUUID(), goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, reconfirm: false } } satisfies ServiceRequest;
    const sync = { id: randomUUID(), op: 'prepareBaselineAnalysis', input: { bookId: randomUUID(), goal: BASELINE_ANALYSIS_MODE_GOALS['sync-current'], update: { mode: 'sync-current', selectedRange: null }, reconfirm: false } } satisfies ServiceRequest;
    const range = { id: randomUUID(), op: 'prepareBaselineAnalysis', input: { bookId: randomUUID(), goal: BASELINE_ANALYSIS_MODE_GOALS['reanalyze-range'], update: { mode: 'reanalyze-range', selectedRange: { startPosition: 26, endPosition: 43 } }, reconfirm: true } } satisfies ServiceRequest;
    const whole = { id: randomUUID(), op: 'prepareBaselineAnalysis', input: { bookId: randomUUID(), goal: BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'], update: { mode: 'reanalyze-book', selectedRange: null }, reconfirm: false } } satisfies ServiceRequest;
    const authorize = {
      id: randomUUID(),
      op: 'authorizeBaselineAnalysis',
      input: { bookId: randomUUID(), taskIntentId: randomUUID(), planEnvelopeDigest: 'a'.repeat(64) },
    } satisfies ServiceRequest;
    // 改计划重做 (Issue #422, S76c): a preparation may name the cancelled Run it redoes, or say plainly that it redoes none.
    const redo = { id: randomUUID(), op: 'prepareBaselineAnalysis', input: { bookId: randomUUID(), goal: BASELINE_ANALYSIS_MODE_GOALS['sync-current'], update: { mode: 'sync-current', selectedRange: null }, reconfirm: false, redoOf: randomUUID() } } satisfies ServiceRequest;
    const redoNone = { id: randomUUID(), op: 'prepareBaselineAnalysis', input: { bookId: randomUUID(), goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, reconfirm: false, redoOf: null } } satisfies ServiceRequest;
    for (const request of [inspect, inspectRevision, prepare, sync, range, whole, authorize, redo, redoNone]) {
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
  });

  it('accepts 重新分析这段 by its paragraphs\' block identities instead of a range, and never both (Issue #423 review, P3-3)', () => {
    const BLOCK = `blk_${'a'.repeat(24)}`;
    const ask = (update: unknown) => ({ id: randomUUID(), op: 'prepareBaselineAnalysis', input: { bookId: randomUUID(), goal: BASELINE_ANALYSIS_MODE_GOALS['reanalyze-range'], update, reconfirm: false } });
    const named = {
      id: randomUUID(),
      op: 'prepareBaselineAnalysis',
      input: {
        bookId: randomUUID(),
        goal: BASELINE_ANALYSIS_MODE_GOALS['reanalyze-range'],
        update: { mode: 'reanalyze-range', selectedRange: null, selectedBlocks: { fromBlockId: BLOCK, toBlockId: BLOCK } },
        reconfirm: false,
      },
    } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(named))).toEqual(named);
    // A range and the blocks together, neither, a short identity, another mode, and an extra key are each refused.
    expect(rejectionFor(frameOf(ask({ mode: 'reanalyze-range', selectedRange: { startPosition: 2, endPosition: 2 }, selectedBlocks: { fromBlockId: BLOCK, toBlockId: BLOCK } })))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf(ask({ mode: 'reanalyze-range', selectedRange: null, selectedBlocks: null })))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf(ask({ mode: 'reanalyze-range', selectedRange: null, selectedBlocks: { fromBlockId: 'blk_short', toBlockId: BLOCK } })))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf(ask({ mode: 'reanalyze-range', selectedRange: null, selectedBlocks: { fromBlockId: BLOCK, toBlockId: BLOCK, extra: 1 } })))).toBeInstanceOf(ProtocolError);
    const sync = { id: randomUUID(), op: 'prepareBaselineAnalysis', input: { bookId: randomUUID(), goal: BASELINE_ANALYSIS_MODE_GOALS['sync-current'], update: { mode: 'sync-current', selectedRange: null, selectedBlocks: { fromBlockId: BLOCK, toBlockId: BLOCK } }, reconfirm: false } };
    expect(rejectionFor(frameOf(sync))).toBeInstanceOf(ProtocolError);
    const plainSync = {
      ...sync,
      op: 'prepareBaselineAnalysis',
      input: { ...sync.input, update: { mode: 'sync-current', selectedRange: null, selectedBlocks: null } },
    } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(plainSync))).toEqual(plainSync);
  });

  it('accepts the three Connectivity Wait operations with their exact inputs, and refuses anything more (Issue #502)', () => {
    const startWhenOnline = {
      id: randomUUID(),
      op: 'startBaselineAnalysisWhenOnline',
      input: { bookId: randomUUID(), taskIntentId: randomUUID(), planEnvelopeDigest: 'b'.repeat(64) },
    } satisfies ServiceRequest;
    const cancel = { id: randomUUID(), op: 'cancelWaitingBaselineAnalysis', input: { bookId: randomUUID(), taskIntentId: randomUUID() } } satisfies ServiceRequest;
    const preflight = { id: randomUUID(), op: 'runReconnectPreflight', input: {} } satisfies ServiceRequest;
    for (const request of [startWhenOnline, cancel, preflight]) expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    // Reconnect Preflight names no Book; a waiting Run is named by its Task Intent; a digest is 64 hex digits.
    expect(rejectionFor(frameOf({ ...preflight, input: { bookId: randomUUID() } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...cancel, input: { ...cancel.input, runRecordId: randomUUID() } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...cancel, input: { bookId: randomUUID(), taskIntentId: 'not-a-uuid' } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...startWhenOnline, input: { ...startWhenOnline.input, planEnvelopeDigest: 'b'.repeat(63) } }))).toBeInstanceOf(ProtocolError);
  });

  it('accepts 联网后开始任务 and its 取消 for every other kind by kind, binding exactly what 开始任务 would (Issue #760, S74c)', () => {
    const ledger = {
      id: randomUUID(),
      op: 'startTaskWhenOnline',
      input: { bookId: randomUUID(), kind: 'writing', ref: randomUUID(), planEnvelopeDigest: 'c'.repeat(64), planDigests: [] },
    } satisfies ServiceRequest;
    const review = {
      id: randomUUID(),
      op: 'startTaskWhenOnline',
      input: { bookId: randomUUID(), kind: 'review-run', ref: randomUUID(), planEnvelopeDigest: null, planDigests: [{ categoryId: 'typos-and-usage', planEnvelopeDigest: 'd'.repeat(64) }] },
    } satisfies ServiceRequest;
    const cancel = { id: randomUUID(), op: 'cancelWaitingTask', input: { bookId: randomUUID(), kind: 'initial-evaluation', ref: randomUUID() } } satisfies ServiceRequest;
    for (const request of [ledger, review, cancel]) expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    for (const kind of ['initial-evaluation', 'readers-report', 'evaluation-rewrite', 'writing'] as const) {
      expect(decodeRequest(acceptedFrameOf({ ...ledger, input: { ...ledger.input, kind } }))).toMatchObject({ input: { kind } });
    }
    // The baseline keeps its own operation, and J-03's fixed Task never waits: neither is a kind here.
    for (const kind of ['baseline-analysis', 'fixed-task', 'dialogue']) {
      expect(rejectionFor(frameOf({ ...ledger, input: { ...ledger.input, kind } })), kind).toBeInstanceOf(ProtocolError);
      expect(rejectionFor(frameOf({ ...cancel, input: { ...cancel.input, kind } })), kind).toBeInstanceOf(ProtocolError);
    }
    // A ledger Task binds one envelope and no categories; a Review Run every category and no envelope; never both.
    expect(rejectionFor(frameOf({ ...ledger, input: { ...ledger.input, planEnvelopeDigest: null } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...ledger, input: { ...ledger.input, planDigests: review.input.planDigests } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...review, input: { ...review.input, planEnvelopeDigest: 'c'.repeat(64) } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...review, input: { ...review.input, planDigests: [{ categoryId: 'typos-and-usage', planEnvelopeDigest: 'd'.repeat(63) }] } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...review, input: { ...review.input, planDigests: [...review.input.planDigests, ...review.input.planDigests] } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...ledger, input: { ...ledger.input, ref: 'not-a-uuid' } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...cancel, input: { ...cancel.input, runRecordId: randomUUID() } }))).toBeInstanceOf(ProtocolError);
  });

  it('accepts 取消任务 by the Task Intent within the route\'s Book, and nothing more (Issue #422)', () => {
    const cancel = { id: randomUUID(), op: 'cancelBaselineAnalysisRun', input: { bookId: randomUUID(), taskIntentId: randomUUID() } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(cancel))).toEqual(cancel);
    expect(rejectionFor(frameOf({ ...cancel, input: { ...cancel.input, runRecordId: randomUUID() } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...cancel, input: { bookId: randomUUID(), taskIntentId: 'not-a-uuid' } }))).toBeInstanceOf(ProtocolError);
    expect(rejectionFor(frameOf({ ...cancel, input: { taskIntentId: randomUUID() } }))).toBeInstanceOf(ProtocolError);
  });

  it('accepts 更新计划 with the version read and what the plan leaves out, each a short identity once (Issue #419)', () => {
    const edit = {
      id: randomUUID(),
      op: 'editBaselineAnalysisPlan',
      input: { bookId: randomUUID(), taskIntentId: randomUUID(), planEnvelopeDigest: 'a'.repeat(64), removedSteps: ['assurance-sampling'], disallowedAdaptations: [] },
    } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(edit))).toEqual(edit);
    // The frame carries identities only; which of them a plan can leave out is the ledger's to decide.
    const unitsRemoved = { ...edit, input: { ...edit.input, removedSteps: ['units'] } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(unitsRemoved))).toMatchObject({ op: 'editBaselineAnalysisPlan' });
    for (const input of [
      { ...edit.input, planEnvelopeDigest: 'A'.repeat(64) },
      { ...edit.input, removedSteps: 'assurance-sampling' },
      { ...edit.input, removedSteps: ['assurance-sampling', 'assurance-sampling'] },
      { ...edit.input, disallowedAdaptations: ['Safe Retry'] },
      { ...edit.input, disallowedAdaptations: Array.from({ length: 9 }, (_, index) => `item-${'x'.repeat(index + 1)}`) },
      { ...edit.input, runRecordId: randomUUID() },
      { bookId: edit.input.bookId, taskIntentId: edit.input.taskIntentId, planEnvelopeDigest: edit.input.planEnvelopeDigest, removedSteps: [] },
      // 先问你 (Issue #422, S76d) is a list of identities too, when it is named.
      { ...edit.input, askFirstAdaptations: 'safe-retry' },
      { ...edit.input, askFirstAdaptations: ['safe-retry', 'safe-retry'] },
      // 设置上限… (Issue #51, S16a): a whole count of tokens from one up, or `null`; nothing else.
      { ...edit.input, runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 0 } },
      { ...edit.input, runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 1.5 } },
      { ...edit.input, runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 1_000_000_000_000 } },
      { ...edit.input, runBudgetCeiling: { kind: 'usd', maxTotalTokens: 5000 } },
      { ...edit.input, runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 5000, currency: 'CNY' } },
      { ...edit.input, runBudgetCeiling: 'unset' },
      { ...edit.input, runBudgetCeiling: 5000 },
    ]) {
      expect(rejectionFor(frameOf({ ...edit, input }))).toBeInstanceOf(ProtocolError);
    }
    const asked = { ...edit, input: { ...edit.input, askFirstAdaptations: ['safe-retry'] } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(asked))).toEqual(asked);
    const bounded = { ...edit, input: { ...edit.input, runBudgetCeiling: { kind: 'tokens', maxTotalTokens: 5000 } } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(bounded))).toEqual(bounded);
    const unbounded = { ...edit, input: { ...edit.input, runBudgetCeiling: null } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(unbounded))).toEqual(unbounded);
  });

  it('accepts 提交回答 with the question, one option and a note or none, and refuses anything else (Issue #422, S76d)', () => {
    const answer = {
      id: randomUUID(),
      op: 'answerBaselineAnalysisClarification',
      input: { bookId: randomUUID(), taskIntentId: randomUUID(), requestId: randomUUID(), optionId: 'retry', note: null },
    } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(answer))).toEqual(answer);
    const noted = { ...answer, input: { ...answer.input, optionId: 'record-gap', note: '先看看服务状态' } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(noted))).toEqual(noted);
    for (const input of [
      { ...answer.input, optionId: 'maybe' },
      { ...answer.input, requestId: 'not-a-uuid' },
      { ...answer.input, note: 'x'.repeat(501) },
      { ...answer.input, note: 7 },
      { bookId: answer.input.bookId, taskIntentId: answer.input.taskIntentId, requestId: answer.input.requestId, optionId: 'retry' },
      { ...answer.input, runRecordId: randomUUID() },
    ]) {
      expect(rejectionFor(frameOf({ ...answer, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('answers a model question by option, free text or 不回答 in graphemes, and keeps the safe-retry note bound exactly (Issue #865)', () => {
    const answer = {
      id: randomUUID(),
      op: 'answerBaselineAnalysisClarification',
      input: { bookId: randomUUID(), taskIntentId: randomUUID(), requestId: randomUUID(), optionId: 'model-option-3', note: null },
    } satisfies ServiceRequest;
    // 500 composed graphemes are 3,500 UTF-16 code units: a model answer counts graphemes.
    const composed = '👩🏽‍💻'.repeat(500);
    for (const input of [answer.input, { ...answer.input, optionId: 'no-answer' }, { ...answer.input, optionId: 'free-text', note: composed }] as const) {
      const request = { ...answer, input } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
    for (const input of [
      { ...answer.input, optionId: 'model-option-4' },
      { ...answer.input, optionId: 'free-text', note: `${composed}a` },
      // S76d's own answers keep their predecessor bound: at most 500 UTF-16 code units and never an empty note.
      { ...answer.input, optionId: 'retry', note: '👩🏽‍💻'.repeat(72) },
      { ...answer.input, optionId: 'record-gap', note: '' },
    ]) {
      expect(rejectionFor(frameOf({ ...answer, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 暂停 and 续行 by the Task Intent within the route\'s Book, and nothing more (Issue #422, S76b)', () => {
    for (const op of ['pauseBaselineAnalysisRun', 'resumeBaselineAnalysisRun'] as const) {
      const request = { id: randomUUID(), op, input: { bookId: randomUUID(), taskIntentId: randomUUID() } } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
      expect(rejectionFor(frameOf({ ...request, input: { ...request.input, runRecordId: randomUUID() } }))).toBeInstanceOf(ProtocolError);
      expect(rejectionFor(frameOf({ ...request, input: { bookId: randomUUID(), taskIntentId: 'not-a-uuid' } }))).toBeInstanceOf(ProtocolError);
      expect(rejectionFor(frameOf({ ...request, input: { taskIntentId: randomUUID() } }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts each 审阅 operation only with its own fields, including inside previews', () => {
    const bookId = randomUUID();
    const reviewRunId = randomUUID();
    const launch = { categoryIds: ['typos-and-usage'], scope: WHOLE_SCOPE, clientCommandId: randomUUID() };
    const inputs: ReadonlyArray<Extract<AcceptedInput, { op: ReviewOperation }>> = [
      { op: 'launchReviewRun', input: { bookId, ...launch } },
      { op: 'quickStartReviewRun', input: { bookId, reviewRunId, planEnvelopeDigest: 'a'.repeat(64), ruleVersionId: randomUUID() } },
      { op: 'cancelReviewRun', input: { bookId, reviewRunId } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId } },
      // The page cursor and the four filters of the results are each optional, and `null` is none.
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId, findingsAfterOrdinal: 300 } },
      {
        op: 'inspectReviewWorkspace',
        input: { bookId, reviewRunId, findingsAfterOrdinal: null, categoryId: 'typos-and-usage', severity: 'must', status: 'pending', chapterBlockId: CHAPTER_BLOCK },
      },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, categoryId: null, severity: null, status: 'ignored', chapterBlockId: null } },
      { op: 'prepareReviewRun', input: { bookId, categoryIds: ['typos-and-usage'], scope: WHOLE_SCOPE } },
      { op: 'prepareReviewRun', input: { bookId, categoryIds: ['typos-and-usage', 'plot-consistency'], scope: { kind: 'chapters', fromChapterBlockId: CHAPTER_BLOCK, toChapterBlockId: `blk_${'2'.repeat(24)}` } } },
      { op: 'prepareReviewRun', input: { bookId, categoryIds: ['literary-expression'], scope: { kind: 'changed', fromChapterBlockId: null, toChapterBlockId: null } } },
      // 当前选区 names its first and last block (Issue #423, S77b); the store says whether they stand in the manuscript.
      { op: 'prepareReviewRun', input: { bookId, categoryIds: ['style-and-format'], scope: { kind: 'selection', fromChapterBlockId: CHAPTER_BLOCK, toChapterBlockId: CHAPTER_BLOCK } } },
      // A Run of the leads alone has no Task, so its one approval names no plan.
      { op: 'authorizeReviewRun', input: { bookId, reviewRunId, planDigests: [] } },
      {
        op: 'authorizeReviewRun',
        input: {
          bookId,
          reviewRunId,
          planDigests: [{ categoryId: 'typos-and-usage', planEnvelopeDigest: 'a'.repeat(64) }, { categoryId: 'factual-review', planEnvelopeDigest: 'b'.repeat(64) }],
        },
      },
      { op: 'continueReviewRun', input: { bookId, reviewRunId } },
      { op: 'recordReviewFindingDisposition', input: { bookId, reviewRunId, findingId: FINDING_ID, disposition: 'ignored', reason: '与本书体例一致' } },
      { op: 'generateReviewReport', input: { bookId, reviewRunId } },
      { op: 'generateReviewSynthesis', input: { bookId, reviewRunId, clientCommandId: randomUUID(), executionConfig: { modelId: 'deepseek-v4-flash', reasoningEffort: 'high' } } },
      { op: 'inspectReviewFindingOfMark', input: { bookId, markId: randomUUID() } },
    ];
    expectAcceptedInputs(inputs);
    expect(new Set(inputs.map((entry) => entry.op)).size).toBe(11);
    for (const { op, input } of inputs) {
      const { bookId: _book, ...missingBook } = input;
      expectRejectedInputs([[op, { ...input, extra: false }], [op, missingBook], [op, { ...input, constructor: true }]]);
    }
    expectRejectedInputs([
      ['previewTaskLaunch', { bookId, launch: { operation: 'launchReviewRun', input: { ...launch, extra: true } } }],
      ['generateReviewSynthesis', { bookId, reviewRunId, clientCommandId: randomUUID(), relaunchOf: {
        kind: 'review-run', ref: reviewRunId, runRecordId: randomUUID(), revision: '1:1:1:' + 'a'.repeat(64), cancelsFirst: false,
      } }],
    ]);
  });

  it('accepts a milestone save with a frozen purpose and no words, and with 自行输入 and the editor\'s words', () => {
    const binding = { manuscriptId: randomUUID(), branchId: randomUUID(), label: '二审前', note: '' };
    for (const purposeKind of ['stage-archive', 'review-candidate', 'delivery-candidate', 'other'] as const) {
      const request = { id: randomUUID(), op: 'saveMilestone', input: { ...binding, purposeKind, purpose: null } } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
    const own = { id: randomUUID(), op: 'saveMilestone', input: { ...binding, purposeKind: 'custom', purpose: '途'.repeat(MAX_MILESTONE_PURPOSE_CODE_UNITS), note: '说明' } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(own))).toEqual(own);
  });

  it('accepts the two 交付物 operations with their exact inputs, 发稿范围 and 依据 at their bounds however padded', () => {
    const bookId = randomUUID();
    const milestoneId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectDeliverables', input: { bookId } },
      { op: 'designatePublicationVersion', input: { bookId, milestoneId, scope: '纸质版首印', basis: '三审通过，社领导同意' } },
      {
        op: 'designatePublicationVersion',
        input: { bookId, milestoneId, scope: `  ${'范'.repeat(MAX_PUBLICATION_SCOPE_CHARACTERS)}\n`, basis: '据'.repeat(MAX_PUBLICATION_BASIS_CHARACTERS) },
      },
      // Characters outside the Basic Multilingual Plane count once each, as the store counts them.
      { op: 'designatePublicationVersion', input: { bookId, milestoneId, scope: '𠀀'.repeat(MAX_PUBLICATION_SCOPE_CHARACTERS), basis: '𠀀'.repeat(MAX_PUBLICATION_BASIS_CHARACTERS) } },
    ]);
  });

  it('accepts the 生产文档 read and commands with a house type, a material, a document and a delivery by their identities', () => {
    const bookId = randomUUID();
    const delivery: Pick<InputOf<'recordProductionDocumentDelivery'>, 'bookId' | 'documentId' | 'version'> = {
      bookId, documentId: randomUUID(), version: { kind: 'saved', revisionId: randomUUID() },
    };
    expectAcceptedInputs([
      { op: 'inspectProductionDocuments', input: { bookId } },
      // The Book's 任务 panel (Issue #423, S77a).
      { op: 'inspectBookTasks', input: { bookId } },
      { op: 'createProductionDocument', input: { bookId, typeId: 'news-release', sourceVersionId: randomUUID() } },
      { op: 'decideProductionDocumentType', input: { bookId, typeId: 'marketing-points', notForThisBook: true } },
      { op: 'decideProductionDocumentType', input: { bookId, typeId: 'promotion-article', notForThisBook: false } },
      { op: 'saveProductionDocumentVersion', input: { bookId, documentId: randomUUID(), branchId: randomUUID() } },
      // Issue #415 (S66b): 交付 to a recipient from the house's list or in the editor's own words, with a note or none.
      { op: 'recordProductionDocumentDelivery', input: { ...delivery, recipient: { kind: 'publicity', custom: null }, note: null } },
      { op: 'recordProductionDocumentDelivery', input: { ...delivery, recipient: { kind: 'external-media', custom: null }, note: '发布会前一周。' } },
      // The current text, bound to the working digest the form read (DELIV-003).
      {
        op: 'recordProductionDocumentDelivery',
        input: { ...delivery, version: { kind: 'current', workingDigest: 'a'.repeat(64) }, recipient: { kind: 'other', custom: null }, note: null },
      },
      {
        op: 'recordProductionDocumentDelivery',
        input: { ...delivery, recipient: { kind: 'custom', custom: '𠀀'.repeat(MAX_PRODUCTION_DOCUMENT_RECIPIENT_CHARACTERS) },
          note: '𠀀'.repeat(MAX_PRODUCTION_DOCUMENT_DELIVERY_NOTE_CHARACTERS) },
      },
    ]);
  });

  it('takes a workflow move\'s reason within the one bound the service holds it to, and refuses one past it (Issue #626)', () => {
    const move: Omit<InputOf<'transitionProductionDocumentPhase'>, 'reason'> = {
      bookId: randomUUID(), documentId: randomUUID(), phaseId: 'drafting', action: 'skip', expectedTransitions: 3,
    };
    const taken: ReadonlyArray<InputOf<'transitionProductionDocumentPhase'>> = [
      { ...move, reason: { choice: 'custom', text: '𠀀'.repeat(MAX_PRODUCTION_DOCUMENT_PHASE_REASON_CHARACTERS) } },
      { ...move, reason: { choice: 'later', text: null } },
      { ...move, action: 'start', reason: null },
    ];
    for (const input of taken) {
      const request = { id: randomUUID(), op: 'transitionProductionDocumentPhase', input } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
    const refused: ReadonlyArray<unknown> = [
      { ...move, reason: { choice: 'custom', text: '字'.repeat(MAX_PRODUCTION_DOCUMENT_PHASE_REASON_CHARACTERS + 1) } },
      { ...move, reason: { choice: 'Custom Reason', text: null } },
      { ...move, reason: { choice: 'later' } },
      { ...move, reason: 'later' },
    ];
    for (const input of refused) {
      expect(() => decodeRequest(frameOf({ id: randomUUID(), op: 'transitionProductionDocumentPhase', input }))).toThrowError(ProtocolError);
    }
  });

  it('rejects malformed production-document commands and Book reads', () => {
    const bookId = randomUUID();
    const create = { bookId, typeId: 'news-release', sourceVersionId: randomUUID() };
    expectRejectedInputs([
      ['createProductionDocument', { ...create, typeId: '' }],
      ['createProductionDocument', { ...create, typeId: 'News Release' }],
      ['createProductionDocument', { ...create, typeId: 'x'.repeat(65) }],
      ['createProductionDocument', { ...create, sourceVersionId: 'latest' }],
      ['createProductionDocument', { typeId: 'news-release', sourceVersionId: create.sourceVersionId }],
      ['createProductionDocument', { ...create, text: '一段文字' }],
      ['decideProductionDocumentType', { bookId, typeId: 'news-release', notForThisBook: 'true' }],
      ['decideProductionDocumentType', { bookId, typeId: 'news-release' }],
      ['saveProductionDocumentVersion', { bookId, documentId: 'not-a-uuid', branchId: randomUUID() }],
      ['saveProductionDocumentVersion', { bookId, documentId: randomUUID() }],
      ['inspectProductionDocuments', {}],
      ['inspectProductionDocuments', { bookId: 'current' }],
      ['inspectProductionDocuments', { bookId, typeId: 'news-release' }],
      ['inspectBookTasks', {}],
      ['inspectBookTasks', { bookId: 'current' }],
      ['inspectBookTasks', { bookId, group: 'waiting' }],
    ]);
  });

  it('rejects delivery recipients, notes and version bindings outside their closed shapes', () => {
    const bookId = randomUUID();
    const delivery = { bookId, documentId: randomUUID(), version: { kind: 'saved', revisionId: randomUUID() } };
    expectRejectedInputs([
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'press', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'publicity', custom: '宣传部' }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'custom', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'custom', custom: '   ' }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'custom', custom: '字'.repeat(MAX_PRODUCTION_DOCUMENT_RECIPIENT_CHARACTERS + 1) }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'publicity' }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: 'publicity', note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'publicity', custom: null }, note: '字'.repeat(MAX_PRODUCTION_DOCUMENT_DELIVERY_NOTE_CHARACTERS + 1) }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'publicity', custom: null } }],
      ['recordProductionDocumentDelivery', { ...delivery, version: { kind: 'saved', revisionId: 'latest' }, recipient: { kind: 'publicity', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, version: { kind: 'current' }, recipient: { kind: 'publicity', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, version: { kind: 'current', workingDigest: 'A'.repeat(64) }, recipient: { kind: 'publicity', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, version: { kind: 'current', workingDigest: 'a'.repeat(64), revisionId: randomUUID() }, recipient: { kind: 'publicity', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, version: { kind: 'latest' }, recipient: { kind: 'publicity', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, version: randomUUID(), recipient: { kind: 'publicity', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { bookId, documentId: randomUUID(), revisionId: randomUUID(), recipient: { kind: 'publicity', custom: null }, note: null }],
      ['recordProductionDocumentDelivery', { ...delivery, recipient: { kind: 'publicity', custom: null }, note: null, sent: true }],
    ]);
  });

  it('accepts the read of 图书交付包, and 准备 with a purpose in its bound and the digest of the content read (Issue #416)', () => {
    const bookId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectBookDeliveryPackage', input: { bookId } },
      { op: 'prepareBookDeliveryPackage', input: { bookId, purpose: '交出版社存档', expectedContentDigest: 'a'.repeat(64) } },
      { op: 'prepareBookDeliveryPackage', input: { bookId, purpose: '𠀀'.repeat(MAX_BOOK_DELIVERY_PACKAGE_PURPOSE_CHARACTERS), expectedContentDigest: 'b'.repeat(64) } },
    ]);
  });

  it('rejects a 图书交付包 read or 准备 whose Book, purpose, digest or key set is wrong (Issue #416)', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const prepare = { bookId, purpose: '交出版社存档', expectedContentDigest: 'a'.repeat(64) };
    const refused: ReadonlyArray<{ op: string; input: unknown }> = [
      { op: 'inspectBookDeliveryPackage', input: {} },
      { op: 'inspectBookDeliveryPackage', input: { bookId: 'current' } },
      { op: 'inspectBookDeliveryPackage', input: { bookId, version: 1 } },
      { op: 'prepareBookDeliveryPackage', input: { ...prepare, purpose: '   ' } },
      { op: 'prepareBookDeliveryPackage', input: { ...prepare, purpose: '字'.repeat(MAX_BOOK_DELIVERY_PACKAGE_PURPOSE_CHARACTERS + 1) } },
      { op: 'prepareBookDeliveryPackage', input: { ...prepare, purpose: null } },
      { op: 'prepareBookDeliveryPackage', input: { ...prepare, expectedContentDigest: 'A'.repeat(64) } },
      { op: 'prepareBookDeliveryPackage', input: { ...prepare, expectedContentDigest: 'a'.repeat(63) } },
      { op: 'prepareBookDeliveryPackage', input: { bookId, purpose: '交出版社存档' } },
      { op: 'prepareBookDeliveryPackage', input: { ...prepare, destination: 'C:/导出' } },
    ];
    for (const { op, input } of refused) {
      expect(rejectionFor(frameOf({ id, op, input })).requestId).toBe(id);
    }
  });

  it('accepts a 图书交付包 version\'s export: its review, the folder the dialog returned within its bound, and its approval (Issue #416, S67b)', () => {
    const bookId = randomUUID();
    const folder = resolve('交付包导出');
    const options = { includeAnnotations: true, includeSuggestions: false };
    expectAcceptedInputs([
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID(), options } },
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID(), options: { includeAnnotations: false, includeSuggestions: true } } },
      { op: 'prepareBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID(), options, memberKeys: ['manifest'], reviewDigest: 'a'.repeat(64), folder } },
      {
        op: 'prepareBookDeliveryPackageExport',
        input: {
          bookId, packageVersionId: randomUUID(), options, memberKeys: ['manifest'], reviewDigest: 'b'.repeat(64),
          folder: `${folder}${'径'.repeat(MAX_EXPORT_DESTINATION_CODE_UNITS - folder.length)}`,
        },
      },
      { op: 'approveBookDeliveryPackageExport', input: { bookId, exportId: randomUUID() } },
    ]);
  });

  it('accepts a Book\'s people and 书库\'s search within their bounds (Issue #431, S83)', () => {
    const bookId = randomUUID();
    expectAcceptedInputs([
      { op: 'updateBookPeople', input: { bookId, expectedVersion: 0, authors: ['周一', '吴二'], editors: ['郑三'], related: [{ roleId: 'proofreader', name: '王四' }] } },
      { op: 'updateBookPeople', input: { bookId, expectedVersion: 3, authors: [], editors: [], related: [] } },
      { op: 'updateBookPeople', input: { bookId, expectedVersion: 1, authors: ['𠀀'.repeat(40)], editors: [], related: [] } },
      { op: 'listBooks', input: { after: null } },
      { op: 'listBooks', input: { after: null, filter: { field: 'author', text: '吴二' } } },
      { op: 'listBooks', input: { after: { title: '人员之书甲', bookId }, filter: { field: 'all', text: '郑' } } },
    ]);
  });

  it('rejects a people frame or a search whose names, bounds, role or key set is wrong (Issue #431, S83)', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const people = { bookId, expectedVersion: 0, authors: ['周一'], editors: [], related: [] };
    const refused: ReadonlyArray<{ op: string; input: unknown }> = [
      { op: 'updateBookPeople', input: { ...people, expectedVersion: -1 } },
      { op: 'updateBookPeople', input: { ...people, authors: ['   '] } },
      { op: 'updateBookPeople', input: { ...people, authors: ['名'.repeat(41)] } },
      { op: 'updateBookPeople', input: { ...people, authors: Array.from({ length: 11 }, (_, index) => `作者${index}`) } },
      { op: 'updateBookPeople', input: { ...people, editors: 'Zheng San' } },
      { op: 'updateBookPeople', input: { ...people, related: [{ roleId: 'Proofreader', name: '王四' }] } },
      { op: 'updateBookPeople', input: { ...people, related: [{ roleId: 'proofreader', name: '王四', note: '' }] } },
      { op: 'updateBookPeople', input: { bookId, expectedVersion: 0, authors: [], editors: [] } },
      // 书系 is a field since Issue #63 (S28a); a field no Book has is still refused.
      { op: 'listBooks', input: { after: null, filter: { field: 'publisher', text: '书系' } } },
      { op: 'listBooks', input: { after: null, filter: { field: 'author', text: '' } } },
      { op: 'listBooks', input: { after: null, filter: { field: 'author', text: '一\n吴' } } },
      { op: 'listBooks', input: { after: null, filter: { field: 'author', text: '字'.repeat(41) } } },
      { op: 'listBooks', input: { after: null, filter: { field: 'author' } } },
      { op: 'listBooks', input: { after: null, page: 2 } },
    ];
    for (const { op, input } of refused) {
      expect(rejectionFor(frameOf({ id, op, input })).requestId).toBe(id);
    }
  });

  it('accepts 维护事项: a case read, recorded on a designation, its steps and its 勘误 (Issue #426, S68a)', () => {
    const bookId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectMaintenanceCase', input: { bookId, caseId: randomUUID() } },
      { op: 'inspectMaintenanceCase', input: { bookId, caseId: randomUUID(), beforeRevision: 61, afterPublicationOrdinal: 30, errataVersionId: randomUUID() } },
      { op: 'listMaintenanceCases', input: { bookId, publicationVersionId: randomUUID(), beforeOrdinal: 22 } },
      { op: 'recordMaintenanceCase', input: { bookId, publicationVersionId: randomUUID(), classification: 'errata', reason: '读者来信指出有误', evidence: null } },
      { op: 'recordMaintenanceCase', input: { bookId, publicationVersionId: randomUUID(), classification: 'withdrawal', reason: '𠀀'.repeat(500), evidence: '质检单' } },
      { op: 'appendMaintenanceCaseRevision', input: { bookId, caseId: randomUUID(), expectedRevision: 1, step: { kind: 'link-proposal', markId: randomUUID() } } },
      { op: 'appendMaintenanceCaseRevision', input: { bookId, caseId: randomUUID(), expectedRevision: 2, step: { kind: 'link-publication', publicationVersionId: randomUUID() } } },
      { op: 'appendMaintenanceCaseRevision', input: { bookId, caseId: randomUUID(), expectedRevision: 3, step: { kind: 'conclude', status: 'complete', outcome: '已记录' } } },
      { op: 'saveMaintenanceErrata', input: { bookId, caseId: randomUUID(), expectedRevision: 1, body: '第三段「甲」应为「乙」。' } },
    ]);
  });

  it('rejects a 维护事项 frame whose classification, words, revision, step or key set is wrong (Issue #426, S68a)', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const record = { bookId, publicationVersionId: randomUUID(), classification: 'errata', reason: '有误', evidence: null };
    const append = { bookId, caseId: randomUUID(), expectedRevision: 1, step: { kind: 'conclude', status: 'complete', outcome: '已记录' } };
    const refused: ReadonlyArray<{ op: string; input: unknown }> = [
      { op: 'inspectMaintenanceCase', input: { bookId } },
      { op: 'inspectMaintenanceCase', input: { bookId, caseId: 'first' } },
      ...[0, -1, 1.5, '2'].map((beforeRevision) => ({ op: 'inspectMaintenanceCase', input: { bookId, caseId: randomUUID(), beforeRevision } })),
      { op: 'inspectMaintenanceCase', input: { bookId, caseId: randomUUID(), afterPublicationOrdinal: -1 } },
      { op: 'inspectMaintenanceCase', input: { bookId, caseId: randomUUID(), errataVersionId: 'first' } },
      { op: 'listMaintenanceCases', input: { bookId, publicationVersionId: randomUUID() } },
      { op: 'listMaintenanceCases', input: { bookId, publicationVersionId: randomUUID(), beforeOrdinal: 0 } },
      { op: 'listMaintenanceCases', input: { bookId, publicationVersionId: randomUUID(), beforeOrdinal: 2.5 } },
      { op: 'listMaintenanceCases', input: { bookId, publicationVersionId: randomUUID(), beforeOrdinal: '22' } },
      { op: 'listMaintenanceCases', input: { bookId, publicationVersionId: 'first', beforeOrdinal: 22 } },
      { op: 'listMaintenanceCases', input: { bookId, publicationVersionId: randomUUID(), beforeOrdinal: 22, limit: 100 } },
      { op: 'recordMaintenanceCase', input: { ...record, classification: 'recall' } },
      { op: 'recordMaintenanceCase', input: { ...record, reason: '   ' } },
      { op: 'recordMaintenanceCase', input: { ...record, reason: '由'.repeat(501) } },
      { op: 'recordMaintenanceCase', input: { ...record, evidence: '据'.repeat(501) } },
      { op: 'recordMaintenanceCase', input: { bookId, publicationVersionId: record.publicationVersionId, classification: 'errata', reason: '有误' } },
      { op: 'recordMaintenanceCase', input: { ...record, status: 'complete' } },
      { op: 'appendMaintenanceCaseRevision', input: { ...append, expectedRevision: 0 } },
      { op: 'appendMaintenanceCaseRevision', input: { ...append, step: { kind: 'conclude', status: 'waiting', outcome: '已记录' } } },
      { op: 'appendMaintenanceCaseRevision', input: { ...append, step: { kind: 'conclude', status: 'complete', outcome: '' } } },
      { op: 'appendMaintenanceCaseRevision', input: { ...append, step: { kind: 'link-proposal', markId: 'mark' } } },
      { op: 'appendMaintenanceCaseRevision', input: { ...append, step: { kind: 'link-publication', publicationVersionId: randomUUID(), markId: randomUUID() } } },
      { op: 'appendMaintenanceCaseRevision', input: { ...append, step: { kind: 'recorded' } } },
      { op: 'saveMaintenanceErrata', input: { bookId, caseId: randomUUID(), expectedRevision: 1, body: '误'.repeat(4001) } },
      { op: 'saveMaintenanceErrata', input: { bookId, caseId: randomUUID(), expectedRevision: 1 } },
    ];
    for (const { op, input } of refused) {
      expect(rejectionFor(frameOf({ id, op, input })).requestId).toBe(id);
    }
  });

  it('rejects a 图书交付包 export whose version, switches, digest, folder or key set is wrong (Issue #416, S67b)', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const options = { includeAnnotations: true, includeSuggestions: true };
    const prepare = { bookId, packageVersionId: randomUUID(), options, memberKeys: ['manifest'], reviewDigest: 'a'.repeat(64), folder: resolve('交付包导出') };
    const refused: ReadonlyArray<{ op: string; input: unknown }> = [
      ...[-1, 0.5, Number.MAX_SAFE_INTEGER, null].map((offset) => ({ op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: prepare.packageVersionId, options, offset } })),
      ...[undefined, [], ['manifest', 'manifest'], Array(41).fill('manifest'), ['x'.repeat(81)], [false]].map((memberKeys) => ({ op: 'prepareBookDeliveryPackageExport', input: { ...prepare, memberKeys } })),
      { op: 'reviewBookDeliveryPackageExport', input: { bookId } },
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID() } },
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: 'v2', options } },
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID(), options, folder: prepare.folder } },
      // 备注 never go with a package, and each switch is a switch.
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID(), options: { ...options, includeEditorNotes: false } } },
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID(), options: { includeAnnotations: true } } },
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID(), options: { includeAnnotations: 1, includeSuggestions: true } } },
      { op: 'reviewBookDeliveryPackageExport', input: { bookId, packageVersionId: randomUUID(), options: null } },
      { op: 'prepareBookDeliveryPackageExport', input: { bookId, packageVersionId: prepare.packageVersionId, reviewDigest: prepare.reviewDigest, folder: prepare.folder } },
      { op: 'prepareBookDeliveryPackageExport', input: { ...prepare, options: { includeAnnotations: true, includeSuggestions: 'yes' } } },
      { op: 'prepareBookDeliveryPackageExport', input: { ...prepare, reviewDigest: 'A'.repeat(64) } },
      { op: 'prepareBookDeliveryPackageExport', input: { ...prepare, reviewDigest: 'a'.repeat(63) } },
      { op: 'prepareBookDeliveryPackageExport', input: { ...prepare, folder: '交付包导出' } },
      { op: 'prepareBookDeliveryPackageExport', input: { ...prepare, folder: `${prepare.folder}${'径'.repeat(MAX_EXPORT_DESTINATION_CODE_UNITS)}` } },
      { op: 'prepareBookDeliveryPackageExport', input: { bookId, packageVersionId: prepare.packageVersionId, options, memberKeys: ['manifest'], reviewDigest: prepare.reviewDigest } },
      { op: 'prepareBookDeliveryPackageExport', input: { ...prepare, fileNames: ['交付包清单.md'] } },
      { op: 'approveBookDeliveryPackageExport', input: { bookId, exportId: 'last' } },
      { op: 'approveBookDeliveryPackageExport', input: { bookId, exportId: randomUUID(), folder: prepare.folder } },
    ];
    for (const { op, input } of refused) {
      expect(rejectionFor(frameOf({ id, op, input })).requestId).toBe(id);
    }
  });

  it('accepts 待我处理, which reads across every Book and names none', () => {
    const request = { id: randomUUID(), op: 'inspectGlobalAttention', input: {} } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
  });

  it('accepts the Task Drawer read for each of the three kinds, naming the Task or the current one', () => {
    const bookId = randomUUID();
    const inputs: ReadonlyArray<InputOf<'inspectTaskPlan'>> = [
      { bookId, kind: 'fixed-task', ref: null },
      { bookId, kind: 'fixed-task', ref: randomUUID() },
      { bookId, kind: 'baseline-analysis', ref: null },
      { bookId, kind: 'baseline-analysis', ref: randomUUID() },
      { bookId, kind: 'review-run', ref: randomUUID() },
    ];
    for (const input of inputs) {
      const request = { id: randomUUID(), op: 'inspectTaskPlan', input } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
  });

  it('accepts the four 导出 operations with their exact inputs (Issue #413)', () => {
    const bookId = randomUUID();
    const options = { includeAnnotations: true, includeSuggestions: true, includeEditorNotes: false };
    const milestone: InputOf<'reviewManuscriptExport'>['target'] = { kind: 'milestone', milestoneId: randomUUID() };
    const destination = process.platform === 'win32' ? 'C:\\导出\\稿件.docx' : '/导出/稿件.docx';
    expectAcceptedInputs([
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'current' }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: milestone, options: { ...options, includeEditorNotes: true } } },
      { op: 'prepareManuscriptExport', input: { bookId, revisionId: randomUUID(), target: milestone, options, reviewDigest: 'd'.repeat(64), destination } },
      {
        op: 'prepareManuscriptExport',
        input: { bookId, revisionId: randomUUID(), target: { kind: 'current' }, options, reviewDigest: 'e'.repeat(64),
          destination: `${destination.slice(0, -'稿件.docx'.length)}${'径'.repeat(MAX_EXPORT_DESTINATION_CODE_UNITS - destination.length)}.docx`.slice(0, MAX_EXPORT_DESTINATION_CODE_UNITS) },
      },
      { op: 'approveManuscriptExport', input: { bookId, preparationId: randomUUID() } },
      { op: 'inspectManuscriptExportReceipt', input: { bookId, preparationId: randomUUID() } },
      // Issue #500 (S64b): the format, named or not, and the main process's staging step for a PDF.
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'current' }, options, format: 'pdf' } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'current' }, options, format: 'markdown' } },
      // Issue #500 (S64b part 2): one recorded version of a 审阅报告, in any of the three formats.
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'report', reportId: randomUUID() }, options, format: 'markdown' } },
      // Issue #1430: 导出审阅报告（DOCX） records the Book's report, or one Run's, as it reviews the export.
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'book-review-report' }, options, format: 'docx' } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'book-review-report', reviewRunId: randomUUID() }, options, format: 'docx' } },
      { op: 'prepareManuscriptExport', input: { bookId, revisionId: randomUUID(), target: milestone, options, reviewDigest: 'f'.repeat(64), destination, format: 'docx' } },
      { op: 'stageManuscriptExport', input: { bookId, preparationId: randomUUID() } },
      // Issue #415 (S66b): one saved version of a Production Document, named by the document and its revision.
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'document', documentId: randomUUID(), revisionId: randomUUID() }, options } },
      {
        op: 'prepareManuscriptExport',
        input: { bookId, revisionId: randomUUID(), target: { kind: 'document', documentId: randomUUID(), revisionId: randomUUID() }, options,
          reviewDigest: 'c'.repeat(64), destination },
      },
    ]);
  });

  it('accepts the three 稿件冲突 operations with their exact inputs, and a draft of every resolution at its bounds', () => {
    const conflict = { manuscriptId: randomUUID(), branchId: randomUUID(), markId: randomUUID() };
    const basisDigest = 'b'.repeat(64);
    const units: InputOf<'saveProposalConflictDraft'>['units'] = [
      { resolution: null, text: null },
      { resolution: 'unresolved', text: null },
      { resolution: 'current', text: null },
      { resolution: 'proposed', text: null },
      { resolution: 'both-current-first', text: null },
      { resolution: 'both-proposed-first', text: null },
      { resolution: 'edited', text: '' },
      { resolution: 'edited', text: '合'.repeat(MAX_MARK_BODY_CODE_UNITS) },
    ];
    expectAcceptedInputs([
      { op: 'inspectProposalConflict', input: conflict },
      { op: 'saveProposalConflictDraft', input: { ...conflict, basisDigest, units } },
      { op: 'saveProposalConflictDraft', input: { ...conflict, basisDigest, units: Array.from({ length: MAX_PROPOSAL_CONFLICT_UNITS }, () => ({ resolution: null, text: null })) } },
      { op: 'resolveProposalConflict', input: { ...conflict, basisDigest, outcome: 'keep-current', draftOrdinal: null } },
      { op: 'resolveProposalConflict', input: { ...conflict, basisDigest, outcome: 'defer', draftOrdinal: null } },
      { op: 'resolveProposalConflict', input: { ...conflict, basisDigest, outcome: 'new-version', draftOrdinal: 7 } },
    ]);
  });
});

describe('decodeRequest enforces size limits', () => {
  it('accepts an edit at the code-unit bound and rejects one past it', () => {
    const id = randomUUID();
    const atBound = { id, op: 'flushJournalEdit', input: flushJournalEditInput('x'.repeat(MAX_EDIT_CODE_UNITS)) } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(atBound))).toEqual(atBound);

    const pastBound = { id, op: 'flushJournalEdit', input: flushJournalEditInput('x'.repeat(MAX_EDIT_CODE_UNITS + 1)) };
    expect(rejectionFor(frameOf(pastBound)).requestId).toBe(id);
  });

  it('accepts an empty edit, which the bound explicitly allows', () => {
    const request = { id: randomUUID(), op: 'flushJournalEdit', input: flushJournalEditInput('') } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
  });

  it('accepts the exclusion list at its bound and rejects one entry past it', () => {
    const id = randomUUID();
    const exclusion = `hit_${'0'.repeat(24)}`;
    const atBound = {
      id,
      op: 'prepareReplacement',
      input: {
        searchId: randomUUID(),
        replacement: '替换文本',
        excludedMatchIds: Array.from({ length: MAX_REPLACEMENT_EXCLUSIONS }, () => exclusion),
      },
    } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(atBound))).toEqual(atBound);

    const pastBound = {
      id,
      op: 'prepareReplacement',
      input: {
        searchId: randomUUID(),
        replacement: '替换文本',
        excludedMatchIds: Array.from({ length: MAX_REPLACEMENT_EXCLUSIONS + 1 }, () => exclusion),
      },
    };
    expect(rejectionFor(frameOf(pastBound)).requestId).toBe(id);
  });

  it('admits every category of the built-in configuration in one Review Run and refuses one more', () => {
    expect(BUILTIN_CATEGORY_IDS).toHaveLength(MAX_REVIEW_RUN_CATEGORIES);
    const id = randomUUID();
    const bookId = randomUUID();
    const all = { id, op: 'prepareReviewRun', input: { bookId, categoryIds: BUILTIN_CATEGORY_IDS, scope: WHOLE_SCOPE } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(all))).toEqual(all);
    const oneMore = { id, op: 'prepareReviewRun', input: { bookId, categoryIds: [...BUILTIN_CATEGORY_IDS, 'house-category'], scope: WHOLE_SCOPE } };
    expect(rejectionFor(frameOf(oneMore)).requestId).toBe(id);
    const approvals = BUILTIN_CATEGORY_IDS.map((categoryId) => ({ categoryId, planEnvelopeDigest: 'c'.repeat(64) }));
    const approveAll = { id, op: 'authorizeReviewRun', input: { bookId, reviewRunId: randomUUID(), planDigests: approvals } } satisfies ServiceRequest;
    expect(decodeRequest(acceptedFrameOf(approveAll))).toEqual(approveAll);
    const approveOneMore = { ...approveAll, input: { ...approveAll.input, planDigests: [...approvals, { categoryId: 'house-category', planEnvelopeDigest: 'c'.repeat(64) }] } };
    expect(rejectionFor(frameOf(approveOneMore)).requestId).toBe(id);
  });

  it('accepts a reason of 忽略并说明 at its character bound, however it is padded or encoded, and refuses one past it', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const reviewRunId = randomUUID();
    const dispose = (reason: string) => ({
      id,
      op: 'recordReviewFindingDisposition',
      input: { bookId, reviewRunId, findingId: FINDING_ID, disposition: 'ignored', reason },
    }) satisfies ServiceRequest;
    for (const reason of [
      '理'.repeat(MAX_REVIEW_FINDING_REASON_CHARACTERS),
      `  ${'理'.repeat(MAX_REVIEW_FINDING_REASON_CHARACTERS)}\n`,
      // Characters outside the Basic Multilingual Plane count once each, as the store counts them.
      '𠀀'.repeat(MAX_REVIEW_FINDING_REASON_CHARACTERS),
    ]) {
      const request = dispose(reason);
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
    expect(rejectionFor(frameOf(dispose('理'.repeat(MAX_REVIEW_FINDING_REASON_CHARACTERS + 1)))).requestId).toBe(id);
    expect(rejectionFor(frameOf(dispose('𠀀'.repeat(MAX_REVIEW_FINDING_REASON_CHARACTERS + 1)))).requestId).toBe(id);
  });
});

describe('decodeRequest rejects malformed frames', () => {
  it('reports one protocol error code and message for every rejection', () => {
    const failure = rejectionFor(encoder.encode('not json'));
    expect(failure.code).toBe('PROTOCOL_INVALID');
    expect(failure.name).toBe('ProtocolError');
    expect(failure.message).toBe('服务请求格式无效。');
  });

  it('rejects bytes that are not valid UTF-8 without a request id', () => {
    expect(rejectionFor(Uint8Array.from([0xc3, 0x28])).requestId).toBe('invalid');
  });

  it('rejects a frame that is not a JSON object', () => {
    expect(rejectionFor(frameOf('a string')).requestId).toBe('invalid');
    expect(rejectionFor(frameOf([1, 2, 3])).requestId).toBe('invalid');
    expect(rejectionFor(frameOf(null)).requestId).toBe('invalid');
  });

  it('echoes a syntactically usable id and falls back to invalid otherwise', () => {
    expect(rejectionFor(frameOf({ id: 'not-a-uuid', op: 'ready', input: {} })).requestId).toBe('not-a-uuid');
    expect(rejectionFor(frameOf({ id: 42, op: 'ready', input: {} })).requestId).toBe('invalid');
    expect(rejectionFor(frameOf({ id: 'x'.repeat(65), op: 'ready', input: {} })).requestId).toBe('invalid');
    expect(rejectionFor(frameOf({ id: '', op: 'ready', input: {} })).requestId).toBe('invalid');
  });

  it('rejects missing and extra top-level keys', () => {
    const id = randomUUID();
    expect(rejectionFor(frameOf({ id, op: 'ready' })).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'ready', input: {}, extra: 1 })).requestId).toBe(id);
    expect(rejectionFor(frameOf({ op: 'ready', input: {} })).requestId).toBe('invalid');
  });

  it('rejects an operation that is not a string and one that is unknown', () => {
    const id = randomUUID();
    expect(rejectionFor(frameOf({ id, op: 7, input: {} })).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'thisOperationDoesNotExist', input: {} })).requestId).toBe(id);
  });

  it('rejects an input that does not match its operation', () => {
    const id = randomUUID();
    expect(rejectionFor(frameOf({ id, op: 'ready', input: { unexpected: true } })).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'ready', input: null })).requestId).toBe(id);
    expect(
      rejectionFor(frameOf({ id, op: 'resolveBookWorkbenchRoute', input: { kind: 'book', bookId: 'not-a-uuid' } }))
        .requestId,
    ).toBe(id);
    expect(
      rejectionFor(frameOf({ id, op: 'resolveBookWorkbenchRoute', input: { kind: 'unknown', bookId: randomUUID() } }))
        .requestId,
    ).toBe(id);
    expect(
      rejectionFor(frameOf({ id, op: 'getHistoricalRevision', input: { revisionId: randomUUID(), cursor: 7 } }))
        .requestId,
    ).toBe(id);
  });

  it('rejects an import review without a text-box choice, or with one that is not retain or merge', () => {
    const id = randomUUID();
    const input = {
      draftId: randomUUID(),
      expectedDraftVersion: 2,
      target: { kind: 'existing-book', bookId: randomUUID(), relationship: 'first-manuscript' },
      acceptDegradation: true,
    };
    // The protocol-38 key set, with no choice at all, is refused rather than read as a default.
    expect(rejectionFor(frameOf({ id, op: 'prepareNewBookReview', input })).requestId).toBe(id);
    for (const textBoxDisposition of [null, '', 'keep', 'Retain', true]) {
      expect(rejectionFor(frameOf({ id, op: 'prepareNewBookReview', input: { ...input, textBoxDisposition } })).requestId).toBe(id);
    }
    expect(rejectionFor(frameOf({
      id, op: 'prepareNewBookReview', input: { ...input, textBoxDisposition: 'retain', extra: 1 },
    })).requestId).toBe(id);
  });

  it('binds the Word detail read to an explicit Book/sample and exact code-unit cursor without coercion or extra authority', () => {
    const input: InputOf<'inspectWordTrackedEditSample'> = { bookId: randomUUID(), sampleId: `wts_${'1'.repeat(64)}`,
      sampleDigest: '2'.repeat(64), after: null };
    const frame = { id: randomUUID(), op: 'inspectWordTrackedEditSample', input } satisfies ServiceRequest;
    expect(decodeRequest(frameOf(frame))).toEqual(frame);
    const after = { schema: 'ai7.word-sample-cursor/1', sampleDigest: input.sampleDigest, detailDigest: '3'.repeat(64),
      section: 'events', entryOrdinal: 4, field: 'rawAuthor', codeUnitOffset: 1_500_000 } as const;
    const continued = { ...frame, input: { ...input, after } } satisfies ServiceRequest;
    expect(decodeRequest(frameOf(continued))).toEqual(continued);
    for (const invalid of [null, {}, [], { ...input, bookId: null }, { ...input, sampleId: 'wts_1' },
      { ...input, activeBookId: input.bookId }, { ...input, path: 'original.docx' },
      ...[{ ...after, schema: 'ai7.word-sample-cursor/2' }, { ...after, sampleDigest: '4'.repeat(64) },
        { ...after, section: ['events'] }, { ...after, field: ['rawAuthor'] }, { ...after, field: 'author' },
        { ...after, entryOrdinal: -1 }, { ...after, codeUnitOffset: 0.5 }, { ...after, codeUnitOffset: Number.MAX_SAFE_INTEGER + 1 },
        { ...after, field: 'record', codeUnitOffset: 1 }, { ...after, sourceVersionId: randomUUID() }].map((cursor) => ({ ...input, after: cursor }))]) {
      expect(rejectionFor(frameOf({ ...frame, input: invalid })).requestId).toBe(frame.id);
    }
  });

  it('decodes only the exact explicitly confirmed Word reading choice without changing ordinary preparation frames', () => {
    const input: InputOf<'prepareNewBookReview'> = { draftId: randomUUID(), expectedDraftVersion: 1,
      target: { kind: 'new-book', choiceId: 'new-book', confirmedTitle: '原始修订导入' }, acceptDegradation: false, textBoxDisposition: 'retain' };
    const id = randomUUID();
    const ordinary = { id, op: 'prepareNewBookReview', input } satisfies ServiceRequest;
    expect(decodeRequest(frameOf(ordinary))).toEqual(ordinary);
    for (const trackedChanges of [
      { mode: 'suggestions', learnFromEdits: true, acceptedBaselineConfirmed: false },
      { mode: 'accepted-baseline', learnFromEdits: false, acceptedBaselineConfirmed: true },
    ] satisfies Array<NonNullable<InputOf<'prepareNewBookReview'>['trackedChanges']>>) {
      const frame = { ...ordinary, input: { ...input, trackedChanges } } satisfies ServiceRequest;
      expect(decodeRequest(frameOf(frame))).toEqual(frame);
    }
    for (const trackedChanges of [null, {}, [], { mode: 'suggestions', learnFromEdits: true },
      { mode: 'suggestions', learnFromEdits: true, acceptedBaselineConfirmed: true },
      { mode: 'accepted-baseline', learnFromEdits: true, acceptedBaselineConfirmed: false },
      { mode: 'suggestions', learnFromEdits: 'true', acceptedBaselineConfirmed: false },
      { mode: 'suggestions', learnFromEdits: true, acceptedBaselineConfirmed: false, approved: true }]) {
      expect(rejectionFor(frameOf({ ...ordinary, input: { ...input, trackedChanges } })).requestId).toBe(id);
    }
  });

  it('rejects a baseline-analysis preparation whose goal, mode, or range is inconsistent, or whose digest is malformed', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const prepare = (goal: string, update: unknown, reconfirm: unknown = false) => frameOf({ id, op: 'prepareBaselineAnalysis', input: { bookId, goal, update, reconfirm } });
    expect(rejectionFor(prepare('其他目标', null)).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'prepareBaselineAnalysis', input: { bookId, goal: BASELINE_ANALYSIS_TASK_GOAL } })).requestId).toBe(id);
    // `reconfirm` is required and boolean: a frame without it or with a non-boolean is refused.
    expect(rejectionFor(frameOf({ id, op: 'prepareBaselineAnalysis', input: { bookId, goal: BASELINE_ANALYSIS_TASK_GOAL, update: null } })).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_TASK_GOAL, null, 'yes')).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_TASK_GOAL, null, 1)).requestId).toBe(id);
    // `redoOf` names a Run by its record id, and nothing else joins it.
    for (const redoOf of ['not-a-uuid', 7, '', { runRecordId: randomUUID() }]) {
      expect(rejectionFor(frameOf({ id, op: 'prepareBaselineAnalysis', input: { bookId, goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, reconfirm: false, redoOf } })).requestId).toBe(id);
    }
    expect(rejectionFor(frameOf({ id, op: 'prepareBaselineAnalysis', input: { bookId, goal: BASELINE_ANALYSIS_TASK_GOAL, update: null, reconfirm: false, redoOf: null, taskIntentId: randomUUID() } })).requestId).toBe(id);
    // A goal that names another mode than `update.mode`, a range for a non-range mode, a missing range, and an inverted range.
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_MODE_GOALS['sync-current'], null)).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_TASK_GOAL, { mode: 'sync-current', selectedRange: null })).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'], { mode: 'sync-current', selectedRange: null })).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_MODE_GOALS['sync-current'], { mode: 'sync-current', selectedRange: { startPosition: 1, endPosition: 2 } })).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_MODE_GOALS['reanalyze-range'], { mode: 'reanalyze-range', selectedRange: null })).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_MODE_GOALS['reanalyze-range'], { mode: 'reanalyze-range', selectedRange: { startPosition: 5, endPosition: 4 } })).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_MODE_GOALS['reanalyze-range'], { mode: 'reanalyze-range', selectedRange: { startPosition: 0, endPosition: 4 } })).requestId).toBe(id);
    expect(rejectionFor(prepare(BASELINE_ANALYSIS_MODE_GOALS['reanalyze-book'], { mode: 'reanalyze-book' })).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'authorizeBaselineAnalysis', input: { bookId, taskIntentId: randomUUID(), planEnvelopeDigest: 'short' } })).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'inspectBaselineAnalysis', input: { bookId, extra: 1 } })).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'inspectBaselineAnalysis', input: { bookId } })).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'inspectBaselineAnalysis', input: { bookId, revisionId: 'not-a-uuid' } })).requestId).toBe(id);
  });

  it('rejects a 审阅 workspace inspection, continuation, report or mark lookup whose identities or key set are wrong', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const refused: ReadonlyArray<{ op: string; input: unknown }> = [
      { op: 'inspectReviewWorkspace', input: { bookId } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: 'not-a-uuid' } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, extra: 1 } },
      { op: 'inspectReviewWorkspace', input: { bookId: 'not-a-uuid', reviewRunId: null } },
      // The page cursor is a finding ordinal, and each filter names what a finding can be.
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, findingsAfterOrdinal: 0 } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, findingsAfterOrdinal: 1.5 } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, findingsAfterOrdinal: '300' } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, categoryId: 'Typos' } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, severity: '必须处理' } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, status: 'open' } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, chapterBlockId: 'blk_short' } },
      { op: 'inspectReviewWorkspace', input: { bookId, reviewRunId: null, filter: { severity: 'must' } } },
      // Only inspecting opens "the latest" Run; every other operation names its Run.
      { op: 'continueReviewRun', input: { bookId, reviewRunId: null } },
      { op: 'continueReviewRun', input: { reviewRunId: randomUUID() } },
      { op: 'generateReviewReport', input: { bookId, reviewRunId: null } },
      { op: 'generateReviewReport', input: { bookId, reviewRunId: randomUUID(), version: 2 } },
      // 生成统合总结 (Issue #1506) is a launch: it names its command, and its choice is a dispatch choice.
      { op: 'generateReviewSynthesis', input: { bookId, reviewRunId: randomUUID() } },
      { op: 'generateReviewSynthesis', input: { bookId, reviewRunId: randomUUID(), clientCommandId: randomUUID(), executionConfig: { provider: 'x' } } },
      { op: 'inspectReviewFindingOfMark', input: { bookId, markId: 'not-a-uuid' } },
      // The service is asked within the Book only; the manuscript capability is the main process's to check.
      { op: 'inspectReviewFindingOfMark', input: { bookId, markId: randomUUID(), manuscriptId: randomUUID() } },
    ];
    for (const { op, input } of refused) {
      expect(rejectionFor(frameOf({ id, op, input })).requestId).toBe(id);
    }
  });

  it('rejects a Review Run preparation whose categories or scope are malformed', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const prepare = (categoryIds: unknown, scope: unknown) => frameOf({ id, op: 'prepareReviewRun', input: { bookId, categoryIds, scope } });
    // No category, a repeated one, one that is not a category identity, and a list that is not a list.
    expect(rejectionFor(prepare([], WHOLE_SCOPE)).requestId).toBe(id);
    expect(rejectionFor(prepare(['typos-and-usage', 'typos-and-usage'], WHOLE_SCOPE)).requestId).toBe(id);
    expect(rejectionFor(prepare(['Typos'], WHOLE_SCOPE)).requestId).toBe(id);
    expect(rejectionFor(prepare(['editorial-review/typos-and-usage'], WHOLE_SCOPE)).requestId).toBe(id);
    expect(rejectionFor(prepare(['x'.repeat(49)], WHOLE_SCOPE)).requestId).toBe(id);
    expect(rejectionFor(prepare('typos-and-usage', WHOLE_SCOPE)).requestId).toBe(id);
    // 选章 names both chapters by their first blocks; every other scope names neither, and the key set is exact.
    const categories = ['typos-and-usage'];
    expect(rejectionFor(prepare(categories, { kind: 'chapters', fromChapterBlockId: null, toChapterBlockId: null })).requestId).toBe(id);
    expect(rejectionFor(prepare(categories, { kind: 'chapters', fromChapterBlockId: CHAPTER_BLOCK, toChapterBlockId: 'blk_short' })).requestId).toBe(id);
    expect(rejectionFor(prepare(categories, { kind: 'whole', fromChapterBlockId: CHAPTER_BLOCK, toChapterBlockId: CHAPTER_BLOCK })).requestId).toBe(id);
    expect(rejectionFor(prepare(categories, { kind: 'selection', fromChapterBlockId: CHAPTER_BLOCK, toChapterBlockId: null })).requestId).toBe(id);
    // 当前选区 names its paragraphs (Issue #423 review, P2-4, P3-8): with neither, the frame is refused at the boundary.
    expect(rejectionFor(prepare(categories, { kind: 'selection', fromChapterBlockId: null, toChapterBlockId: null })).requestId).toBe(id);
    expect(rejectionFor(prepare(categories, { kind: 'everything', fromChapterBlockId: null, toChapterBlockId: null })).requestId).toBe(id);
    expect(rejectionFor(prepare(categories, { kind: 'whole' })).requestId).toBe(id);
    expect(rejectionFor(prepare(categories, null)).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'prepareReviewRun', input: { bookId, categoryIds: categories } })).requestId).toBe(id);
  });

  it('rejects a Review Run approval whose plan digests are malformed, repeated or not a list', () => {
    const id = randomUUID();
    const authorize = (planDigests: unknown) =>
      frameOf({ id, op: 'authorizeReviewRun', input: { bookId: randomUUID(), reviewRunId: randomUUID(), planDigests } });
    const approval = { categoryId: 'typos-and-usage', planEnvelopeDigest: 'a'.repeat(64) };
    expect(rejectionFor(authorize([{ ...approval, planEnvelopeDigest: 'short' }])).requestId).toBe(id);
    expect(rejectionFor(authorize([{ ...approval, planEnvelopeDigest: 'A'.repeat(64) }])).requestId).toBe(id);
    expect(rejectionFor(authorize([approval, { ...approval, planEnvelopeDigest: 'b'.repeat(64) }])).requestId).toBe(id);
    expect(rejectionFor(authorize([{ ...approval, categoryId: 'Typos' }])).requestId).toBe(id);
    expect(rejectionFor(authorize([{ ...approval, taskIntentId: randomUUID() }])).requestId).toBe(id);
    expect(rejectionFor(authorize([{ categoryId: 'typos-and-usage' }])).requestId).toBe(id);
    expect(rejectionFor(authorize(['a'.repeat(64)])).requestId).toBe(id);
    expect(rejectionFor(authorize(approval)).requestId).toBe(id);
    expect(rejectionFor(authorize(null)).requestId).toBe(id);
    expect(rejectionFor(frameOf({ id, op: 'authorizeReviewRun', input: { bookId: randomUUID(), planDigests: [] } })).requestId).toBe(id);
  });

  it('rejects 忽略并说明 without a reason, with another disposition, or for an identity that is not a review finding', () => {
    const id = randomUUID();
    const dispose = (input: Record<string, unknown>) => frameOf({
      id,
      op: 'recordReviewFindingDisposition',
      input: { bookId: randomUUID(), reviewRunId: randomUUID(), findingId: FINDING_ID, disposition: 'ignored', reason: '已人工核对', ...input },
    });
    for (const reason of ['', '   ', '\n\t', '\uD800', 42, null]) {
      expect(rejectionFor(dispose({ reason })).requestId).toBe(id);
    }
    expect(rejectionFor(dispose({ disposition: 'reopened' })).requestId).toBe(id);
    expect(rejectionFor(dispose({ disposition: 'handled' })).requestId).toBe(id);
    // The kind-level identities a finding is derived from are not the Review Run's own finding identity.
    for (const findingId of [`rfd_${'0'.repeat(24)}`, `fnd_${'0'.repeat(24)}`, `lead_${'0'.repeat(24)}`, `rvf_${'0'.repeat(23)}`, `rvf_${'G'.repeat(24)}`]) {
      expect(rejectionFor(dispose({ findingId })).requestId).toBe(id);
    }
    expect(rejectionFor(frameOf({
      id,
      op: 'recordReviewFindingDisposition',
      input: { bookId: randomUUID(), reviewRunId: randomUUID(), findingId: FINDING_ID, reason: '已人工核对' },
    })).requestId).toBe(id);
  });

  it('rejects a milestone save whose purpose kind is not a purpose, whose words do not match its kind, or that uses the old key set', () => {
    const id = randomUUID();
    const binding = { manuscriptId: randomUUID(), branchId: randomUUID(), label: '二审前', note: '' };
    const refused: ReadonlyArray<Record<string, unknown>> = [
      // The key set before the kinds: a purpose without its kind.
      { ...binding, purpose: '确认结构复核后的状态' },
      { ...binding, purposeKind: 'final', purpose: null },
      { ...binding, purposeKind: '阶段留档', purpose: null },
      { ...binding, purposeKind: null, purpose: '确认结构复核后的状态' },
      // A frozen purpose carries no words; 自行输入 carries words within the bound.
      { ...binding, purposeKind: 'stage-archive', purpose: '阶段留档' },
      { ...binding, purposeKind: 'other', purpose: '' },
      { ...binding, purposeKind: 'custom', purpose: null },
      { ...binding, purposeKind: 'custom', purpose: '' },
      { ...binding, purposeKind: 'custom', purpose: '途'.repeat(MAX_MILESTONE_PURPOSE_CODE_UNITS + 1) },
      { ...binding, purposeKind: 'custom', purpose: '\uD800' },
      { ...binding, purposeKind: 'custom', purpose: '确认', extra: 1 },
    ];
    for (const input of refused) {
      expect(rejectionFor(frameOf({ id, op: 'saveMilestone', input })).requestId).toBe(id);
    }
  });

  it('rejects a 交付物 read or 设为发稿版本 whose identities, key set, 发稿范围 or 依据 are wrong', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const designation = { bookId, milestoneId: randomUUID(), scope: '纸质版首印', basis: '三审通过' };
    const refused: ReadonlyArray<{ op: string; input: unknown }> = [
      { op: 'inspectDeliverables', input: {} },
      { op: 'inspectDeliverables', input: { bookId: 'not-a-uuid' } },
      { op: 'inspectDeliverables', input: { bookId, milestoneId: randomUUID() } },
      // The Book is the route's; the milestone is named, never "the latest".
      { op: 'designatePublicationVersion', input: { ...designation, milestoneId: null } },
      { op: 'designatePublicationVersion', input: { ...designation, milestoneId: 'latest' } },
      { op: 'designatePublicationVersion', input: { milestoneId: designation.milestoneId, scope: '纸质版首印', basis: '三审通过' } },
      { op: 'designatePublicationVersion', input: { ...designation, revisionId: randomUUID() } },
      // Both are required, and bounded once trimmed.
      { op: 'designatePublicationVersion', input: { ...designation, scope: '' } },
      { op: 'designatePublicationVersion', input: { ...designation, scope: ' \n\t ' } },
      { op: 'designatePublicationVersion', input: { ...designation, scope: '范'.repeat(MAX_PUBLICATION_SCOPE_CHARACTERS + 1) } },
      { op: 'designatePublicationVersion', input: { ...designation, scope: '\uD800' } },
      { op: 'designatePublicationVersion', input: { ...designation, basis: '' } },
      { op: 'designatePublicationVersion', input: { ...designation, basis: '据'.repeat(MAX_PUBLICATION_BASIS_CHARACTERS + 1) } },
      { op: 'designatePublicationVersion', input: { ...designation, basis: null } },
      { op: 'designatePublicationVersion', input: { ...designation, scope: 42 } },
    ];
    for (const { op, input } of refused) {
      expect(rejectionFor(frameOf({ id, op, input })).requestId).toBe(id);
    }
  });

  it('rejects a Task Drawer read whose kind, Task or key set is wrong, and a review that is not named', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const refused: ReadonlyArray<unknown> = [
      {},
      { bookId, kind: 'fixed-task' },
      { kind: 'fixed-task', ref: null },
      { bookId: 'not-a-uuid', kind: 'fixed-task', ref: null },
      // A kind with no ledger of its own has no plan to read yet (S72 D1); 写作任务 has one since Issue #432 (S84a), named by
      // its Task or read as the Book's latest, but never by anything else.
      { bookId, kind: 'writing', ref: 'latest' },
      { bookId, kind: 'selection-task', ref: null },
      { bookId, kind: null, ref: null },
      { bookId, kind: 'baseline-analysis', ref: 'latest' },
      { bookId, kind: 'baseline-analysis', ref: 42 },
      // A Review Run is always named: there is no "current" review.
      { bookId, kind: 'review-run', ref: null },
      { bookId, kind: 'review-run', ref: randomUUID(), findingsAfterOrdinal: 1 },
    ];
    for (const input of refused) {
      expect(rejectionFor(frameOf({ id, op: 'inspectTaskPlan', input })).requestId).toBe(id);
    }
  });

  it('rejects a 导出 operation whose version, options, digest or destination is not exactly one it can name (Issue #413)', () => {
    const id = randomUUID();
    const bookId = randomUUID();
    const options = { includeAnnotations: true, includeSuggestions: true, includeEditorNotes: false };
    const destination = process.platform === 'win32' ? 'C:\\导出\\稿件.docx' : '/导出/稿件.docx';
    const preparation = { bookId, revisionId: randomUUID(), target: { kind: 'current' }, options, reviewDigest: 'a'.repeat(64), destination };
    const refused: ReadonlyArray<{ op: string; input: unknown }> = [
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'latest' }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'current', milestoneId: randomUUID() }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'milestone', milestoneId: 'first' }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'report', reportId: 'latest' }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'report', reportId: randomUUID(), version: 1 }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'book-review-report', reviewRunId: 'latest' }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'book-review-report', reportId: randomUUID() }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'report' }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'document', documentId: randomUUID() }, options } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'document', documentId: randomUUID(), revisionId: '版本 2' }, options } },
      {
        op: 'reviewManuscriptExport',
        input: { bookId, target: { kind: 'document', documentId: randomUUID(), revisionId: randomUUID(), typeId: 'news-release' }, options },
      },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'current' }, options: { ...options, includeHighlights: true } } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'current' }, options: { ...options, includeEditorNotes: 'yes' } } },
      { op: 'reviewManuscriptExport', input: { target: { kind: 'current' }, options } },
      // The renderer never names a path: a relative one, an overlong one, or none is refused.
      { op: 'prepareManuscriptExport', input: { ...preparation, destination: '稿件.docx' } },
      { op: 'prepareManuscriptExport', input: { ...preparation, destination: `${destination}${'径'.repeat(MAX_EXPORT_DESTINATION_CODE_UNITS)}` } },
      { op: 'prepareManuscriptExport', input: { ...preparation, destination: null } },
      { op: 'prepareManuscriptExport', input: { ...preparation, reviewDigest: 'A'.repeat(64) } },
      { op: 'prepareManuscriptExport', input: { ...preparation, revisionId: 'current' } },
      // Issue #500: a format is optional, and only one of the three.
      { op: 'prepareManuscriptExport', input: { ...preparation, format: 'odt' } },
      { op: 'reviewManuscriptExport', input: { bookId, target: { kind: 'current' }, options, format: 'PDF' } },
      { op: 'stageManuscriptExport', input: { bookId, preparationId: 'last' } },
      { op: 'approveManuscriptExport', input: { bookId, preparationId: 'last' } },
      { op: 'approveManuscriptExport', input: { bookId, preparationId: randomUUID(), destination } },
      { op: 'inspectManuscriptExportReceipt', input: { preparationId: randomUUID() } },
    ];
    for (const { op, input } of refused) {
      expect(rejectionFor(frameOf({ id, op, input })).requestId).toBe(id);
    }
  });

  it('rejects a 稿件冲突 operation whose identities, basis, key set, draft or outcome are wrong', () => {
    const id = randomUUID();
    const conflict = { manuscriptId: randomUUID(), branchId: randomUUID(), markId: randomUUID() };
    const basisDigest = 'c'.repeat(64);
    const draft = { ...conflict, basisDigest, units: [{ resolution: 'current', text: null }] };
    const resolution = { ...conflict, basisDigest, outcome: 'keep-current', draftOrdinal: null };
    const refused: ReadonlyArray<{ op: string; input: unknown }> = [
      { op: 'inspectProposalConflict', input: { manuscriptId: conflict.manuscriptId, branchId: conflict.branchId } },
      { op: 'inspectProposalConflict', input: { ...conflict, markId: 'not-a-mark' } },
      { op: 'inspectProposalConflict', input: { ...conflict, windowStartBlockId: `blk_${'0'.repeat(24)}` } },
      // A draft is bound to a basis digest and holds one entry per unit, each exactly a resolution and its words.
      { op: 'saveProposalConflictDraft', input: { ...draft, basisDigest: 'C'.repeat(64) } },
      { op: 'saveProposalConflictDraft', input: { ...draft, basisDigest: 'c'.repeat(63) } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [] } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: Array.from({ length: MAX_PROPOSAL_CONFLICT_UNITS + 1 }, () => ({ resolution: null, text: null })) } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [{ resolution: 'guessed', text: null }] } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [{ resolution: 'current', text: '多余' }] } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [{ resolution: null, text: '' }] } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [{ resolution: 'edited', text: null }] } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [{ resolution: 'edited', text: '合'.repeat(MAX_MARK_BODY_CODE_UNITS + 1) }] } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [{ resolution: 'edited', text: '\uD800' }] } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [{ resolution: 'current' }] } },
      { op: 'saveProposalConflictDraft', input: { ...draft, units: [{ resolution: 'current', text: null, extra: 1 }] } },
      // An outcome is one of three; only a new version names the draft it saves.
      { op: 'resolveProposalConflict', input: { ...resolution, outcome: 'auto-resolve-all' } },
      { op: 'resolveProposalConflict', input: { ...resolution, draftOrdinal: 1 } },
      { op: 'resolveProposalConflict', input: { ...resolution, outcome: 'defer', draftOrdinal: 1 } },
      { op: 'resolveProposalConflict', input: { ...resolution, outcome: 'new-version' } },
      { op: 'resolveProposalConflict', input: { ...resolution, outcome: 'new-version', draftOrdinal: 0 } },
      { op: 'resolveProposalConflict', input: { ...resolution, outcome: 'new-version', draftOrdinal: 1.5 } },
      { op: 'resolveProposalConflict', input: { ...conflict, basisDigest, outcome: 'defer' } },
      { op: 'resolveProposalConflict', input: { ...resolution, basisDigest: null } },
    ];
    for (const { op, input } of refused) {
      expect(rejectionFor(frameOf({ id, op, input })).requestId).toBe(id);
    }
  });

  it('accepts 知识库 › 审阅规范文件: the read naming nothing, a preview by document and absolute path, a confirmation by preview (Issue #427)', () => {
    expectAcceptedInputs([
      { op: 'inspectReviewGuidelines', input: {} },
      { op: 'inspectReviewGuidelines', input: { page: { documentId: 'ai7-builtin/typos-and-usage', versionsBefore: 9, clausePage: 2 } } },
      { op: 'inspectReviewGuidelines', input: { page: { documentId: 'ai7-builtin/typos-and-usage', versionsBefore: null } } },
      { op: 'previewReviewGuidelineVersion', input: { documentId: 'ai7-builtin/typos-and-usage', previewId: randomUUID(), clausePage: 3 } },
      { op: 'previewReviewGuidelineVersion', input: { documentId: 'ai7-builtin/typos-and-usage', path: `${process.cwd()}/规范/文字.docx` } },
      { op: 'importReviewGuidelineVersion', input: { previewId: randomUUID() } },
    ]);
    const absolute = `${process.cwd()}/规范/文字.docx`;
    for (const [op, input] of [
      ['inspectReviewGuidelines', { bookId: randomUUID() }],
      ['inspectReviewGuidelines', { page: { documentId: 'ai7-builtin/typos-and-usage', versionsBefore: 1 } }],
      ['inspectReviewGuidelines', { page: { documentId: 'ai7-builtin/typos-and-usage', clausePage: -1 } }],
      ['inspectReviewGuidelines', { page: { documentId: 'ai7-builtin/typos-and-usage', clausePage: null } }],
      ['inspectReviewGuidelines', { page: { documentId: 'ai7-builtin/typos-and-usage', clauses: [] } }],
      ['previewReviewGuidelineVersion', { documentId: 'ai7-builtin/typos-and-usage', previewId: randomUUID(), path: absolute }],
      ['previewReviewGuidelineVersion', { documentId: 'ai7-builtin/typos-and-usage', previewId: randomUUID(), clausePage: -1 }],
      ['previewReviewGuidelineVersion', { documentId: 'ai7-builtin/typos-and-usage' }],
      ['previewReviewGuidelineVersion', { documentId: 'ai7-builtin/typos-and-usage', path: '规范/文字.docx' }],
      ['previewReviewGuidelineVersion', { documentId: '../escape', path: absolute }],
      ['previewReviewGuidelineVersion', { documentId: 'x'.repeat(65), path: absolute }],
      ['previewReviewGuidelineVersion', { documentId: 'ai7-builtin/typos-and-usage', path: absolute, clauses: [] }],
      ['importReviewGuidelineVersion', { previewId: 'latest' }],
      ['importReviewGuidelineVersion', {}],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 知识库 › 范例 only as a page start: none, or a title and Book as 书库 pages (Issue #427)', () => {
    const pages: ReadonlyArray<InputOf<'inspectExemplars'>> = [{ after: null }, { after: { title: '出版之书', bookId: randomUUID() } }];
    for (const input of pages) {
      const request = { id: randomUUID(), op: 'inspectExemplars', input } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
    for (const input of [
      {},
      { after: null, bookId: randomUUID() },
      { after: { title: '出版之书' } },
      { after: { title: '出版之书', bookId: 'not-a-book' } },
      { after: { title: 'x'.repeat(181), bookId: randomUUID() } },
      { after: '出版之书' },
    ]) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op: 'inspectExemplars', input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('decodes evaluation reads and starts with exact version, cursor and skip choices', () => {
    const bookId = randomUUID();
    const recordId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectEvaluationProfiles', input: {} },
      { op: 'inspectEvaluation', input: { bookId, recordId: null } },
      { op: 'inspectEvaluation', input: { bookId, recordId: null, recordsBefore: 11 } },
      { op: 'inspectEvaluation', input: { bookId, recordId: null, recordsBefore: null } },
      { op: 'inspectEvaluation', input: { bookId, recordId } },
      { op: 'startEvaluation', input: { bookId, fromInitial: false, skipDamaged: false } },
      { op: 'startEvaluation', input: { bookId, fromInitial: true, skipDamaged: false } },
      { op: 'startEvaluation', input: { bookId, fromInitial: false, skipDamaged: true } },
    ]);
    expectRejectedInputs([
      ['inspectEvaluationProfiles', { bookId }],
      ['inspectEvaluation', { bookId }],
      ['inspectEvaluation', { bookId, recordId: null, recordsBefore: 1 }],
      ['inspectEvaluation', { bookId, recordId: null, recordsBefore: 2.5 }],
      ['inspectEvaluation', { bookId, recordId: null, recordsBefore: '11' }],
      ['inspectEvaluation', { bookId: 'book', recordId: null }],
      ['startEvaluation', { bookId, recordId }],
      ['startEvaluation', { bookId }],
      ['startEvaluation', { bookId, fromInitial: 'yes', skipDamaged: false }],
      ['startEvaluation', { bookId, fromInitial: false }],
      ['startEvaluation', { bookId, fromInitial: false, skipDamaged: 'yes' }],
      ['startEvaluation', { bookId, fromInitial: false, skipDamaged: null }],
    ]);
  });

  it('decodes evaluation saves with bounded content and score adjustments', () => {
    const bookId = randomUUID();
    const recordId = randomUUID();
    const content: InputOf<'saveEvaluation'>['content'] = {
      items: [{ itemId: 'literary-quality', score: 16.5, notRated: null, comment: '评语' }, { itemId: 'readers-and-market', score: null, notRated: '资料不足', comment: null }],
      risks: [{ riskId: 'facts-and-sources', level: 'high', statement: '需法务看过', reviewed: true }],
      readiness: ['第三章结尾需要重写'], strengths: [], weaknesses: ['节奏偏慢'], verdict: null, conclusion: 'revise',
    };
    expectAcceptedInputs([
      { op: 'saveEvaluation', input: { bookId, recordId, expectedEntries: 1, content, finalize: false } },
      { op: 'saveEvaluation', input: { bookId, recordId, expectedEntries: 3, content, finalize: true } },
      { op: 'saveEvaluation', input: { bookId, recordId, expectedEntries: 2, finalize: false, content: { ...content, items: [{ itemId: 'literary-quality', score: 18, notRated: null, comment: null, adjustment: { reasons: ['too-high', 'own'], note: '另有考虑' } }] } } },
      { op: 'saveEvaluation', input: { bookId, recordId, expectedEntries: 2, finalize: false, content: { ...content, items: [{ itemId: 'literary-quality', score: 18, notRated: null, comment: null, adjustment: null }] } } },
      // 🔒 锁定 (Issue #1412): the locked parts travel with the version, present only when some part is locked.
      { op: 'saveEvaluation', input: { bookId, recordId, expectedEntries: 4, finalize: false, content: { ...content, aiLocked: ['literary-quality', 'verdict'] } } },
    ]);
    expectRejectedInputs([
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, finalize: false, content: { ...content, items: [{ itemId: 'x', score: 18, notRated: null, comment: null, adjustment: { reasons: ['too-strict'], note: null } }] } }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, finalize: false, content: { ...content, items: [{ itemId: 'x', score: 18, notRated: null, comment: null, adjustment: { reasons: [] } }] } }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 0, content, finalize: false }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, content, finalize: 'yes' }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, content: { ...content, weight: 1 }, finalize: false }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, content: { ...content, aiLocked: [] }, finalize: false }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, content: { ...content, aiLocked: [7] }, finalize: false }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, content: { ...content, conclusion: 'publish' }, finalize: false }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, content: { ...content, items: [{ itemId: 'x', score: '18', notRated: null, comment: null }] }, finalize: false }],
      ['saveEvaluation', { bookId, recordId, expectedEntries: 1, content: { ...content, risks: [{ riskId: 'x', level: 'severe', statement: null, reviewed: false }] }, finalize: false }],
    ]);
  });

  it('decodes initial-evaluation and rewrite authorization without extra authority', () => {
    const bookId = randomUUID();
    const recordId = randomUUID();
    expectAcceptedInputs([
      { op: 'prepareInitialEvaluation', input: { bookId } },
      { op: 'authorizeInitialEvaluation', input: { bookId, taskIntentId: recordId, planEnvelopeDigest: 'a'.repeat(64) } },
      { op: 'prepareEvaluationRewrite', input: { bookId, recordId } },
      { op: 'authorizeEvaluationRewrite', input: { bookId, taskIntentId: recordId, planEnvelopeDigest: 'b'.repeat(64) } },
      { op: 'decideEvaluationRewrite', input: { bookId, revisionId: recordId, decision: 'accept' } },
      { op: 'decideEvaluationRewrite', input: { bookId, revisionId: recordId, decision: 'discard' } },
    ]);
    expectRejectedInputs([
      ['prepareInitialEvaluation', { bookId, mode: 'evaluation-first' }],
      ['authorizeInitialEvaluation', { bookId, taskIntentId: recordId, planEnvelopeDigest: 'A'.repeat(64) }],
      ['authorizeInitialEvaluation', { bookId, taskIntentId: 'task', planEnvelopeDigest: 'a'.repeat(64) }],
      ['prepareEvaluationRewrite', { bookId }],
      ['prepareEvaluationRewrite', { bookId, recordId: 'record' }],
      ['prepareEvaluationRewrite', { bookId, recordId, entry: 2 }],
      ['authorizeEvaluationRewrite', { bookId, taskIntentId: recordId, planEnvelopeDigest: 'b'.repeat(63) }],
      ['decideEvaluationRewrite', { bookId, revisionId: recordId, decision: 'keep' }],
      ['decideEvaluationRewrite', { bookId, revisionId: recordId }],
      ['decideEvaluationRewrite', { bookId, revisionId: 'revision', decision: 'accept' }],
      ['decideEvaluationRewrite', { bookId, revisionId: recordId, decision: 'accept', comment: '改' }],
    ]);
  });

  it('decodes writing-task preparation, authorization and draft identities', () => {
    const bookId = randomUUID();
    const recordId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectWritingTask', input: { bookId } },
      { op: 'prepareWritingTask', input: { bookId, typeId: 'promotion-article', audience: '读者', channel: '公众号', requirements: null } },
      { op: 'prepareWritingTask', input: { bookId, typeId: 'news-release', audience: '', channel: '', requirements: '一千字以内' } },
      { op: 'prepareWritingTask', input: { bookId, typeId: 'news-release', audience: '读者', channel: '公众号', requirements: null, materialIds: [randomUUID(), randomUUID()] } },
      { op: 'prepareWritingTask', input: { bookId, typeId: 'news-release', audience: '读者', channel: '公众号', requirements: null, materialIds: [] } },
      { op: 'prepareWritingTask', input: { bookId, typeId: 'news-release', audience: '读者', channel: '公众号', requirements: null, materialIds: Array.from({ length: 4 }, () => randomUUID()) } },
      { op: 'authorizeWritingTask', input: { bookId, taskIntentId: recordId, planEnvelopeDigest: 'c'.repeat(64) } },
      { op: 'createWritingDraft', input: { bookId, revisionId: recordId } },
      { op: 'quickStartWritingTask', input: { bookId, taskIntentId: recordId, planEnvelopeDigest: 'c'.repeat(64), ruleVersionId: bookId } },
    ]);
    expectRejectedInputs([
      ['inspectWritingTask', { bookId: 'book' }],
      ['inspectWritingTask', { bookId, typeId: 'news-release' }],
      ['prepareWritingTask', { bookId, typeId: 'promotion-article', audience: '读者', channel: '公众号' }],
      ['prepareWritingTask', { bookId, typeId: '', audience: '读者', channel: '公众号', requirements: null }],
      ['prepareWritingTask', { bookId, typeId: 't'.repeat(65), audience: '读者', channel: '公众号', requirements: null }],
      ['prepareWritingTask', { bookId, typeId: 'promotion-article', audience: 1, channel: '公众号', requirements: null }],
      ['prepareWritingTask', { bookId, typeId: 'promotion-article', audience: '读者', channel: '公'.repeat(1_001), requirements: null }],
      ['prepareWritingTask', { bookId, typeId: 'promotion-article', audience: '读者', channel: '公众号', requirements: '' }],
      ['prepareWritingTask', { bookId: 'book', typeId: 'promotion-article', audience: '读者', channel: '公众号', requirements: null }],
      ['prepareWritingTask', { bookId, typeId: 'news-release', audience: '读者', channel: '公众号', requirements: null, materialIds: Array.from({ length: 5 }, () => randomUUID()) }],
      ['prepareWritingTask', { bookId, typeId: 'news-release', audience: '读者', channel: '公众号', requirements: null, materialIds: Array.from({ length: 17 }, () => randomUUID()) }],
      ['prepareWritingTask', { bookId, typeId: 'news-release', audience: '读者', channel: '公众号', requirements: null, materialIds: ['not-a-uuid'] }],
      ['prepareWritingTask', { bookId, typeId: 'news-release', audience: '读者', channel: '公众号', requirements: null, materialIds: randomUUID() }],
      ['authorizeWritingTask', { bookId, taskIntentId: recordId, planEnvelopeDigest: 'c'.repeat(65) }],
      ['createWritingDraft', { bookId, revisionId: 'revision' }],
      ['createWritingDraft', { bookId }],
      ['quickStartWritingTask', { bookId, taskIntentId: recordId, planEnvelopeDigest: 'c'.repeat(64) }],
      ['quickStartWritingTask', { bookId, taskIntentId: recordId, planEnvelopeDigest: 'c'.repeat(64), ruleVersionId: 'rule' }],
      ['quickStartWritingTask', { bookId, taskIntentId: recordId, planEnvelopeDigest: 'C'.repeat(64), ruleVersionId: bookId }],
      ['quickStartWritingTask', { bookId: 'book', taskIntentId: recordId, planEnvelopeDigest: 'c'.repeat(64), ruleVersionId: bookId }],
    ]);
  });

  it('decodes learning-material reads with exact Book, cursor and material identities', () => {
    const bookId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectLearningMaterials', input: { bookId: null, after: null } },
      { op: 'inspectLearningMaterials', input: { bookId, after: null } },
      { op: 'inspectLearningMaterials', input: { bookId: null, after: { bookTitle: '学习之书', bookId, orderedAt: '2026-09-26T01:02:03.004Z', materialKey: `proposal-decision:${randomUUID()}` } }, },
      { op: 'inspectLearningMaterial', input: { bookId, materialKey: `review-disposition:${randomUUID()}/rvf_${'9c'.repeat(12)}` } },
    ]);
    expectRejectedInputs([
      ['inspectLearningMaterials', {}],
      ['inspectLearningMaterials', { bookId: null }],
      ['inspectLearningMaterials', { bookId: 'book', after: null }],
      ['inspectLearningMaterials', { bookId: null, after: { bookTitle: '学习之书', bookId, orderedAt: 'yesterday', materialKey: `proposal-decision:${randomUUID()}` } }],
      ['inspectLearningMaterials', { bookId: null, after: { bookTitle: '学习之书', bookId, orderedAt: '2026-09-26T01:02:03.004Z', materialKey: 'library:x' } }],
      ['inspectLearningMaterial', { bookId, materialKey: `review-disposition:${randomUUID()}/finding-7` }],
      ['inspectLearningMaterial', { materialKey: `proposal-decision:${randomUUID()}` }],
    ]);
  });

  it('decodes learning eligibility decisions only for exact material versions', () => {
    const bookId = randomUUID();
    const decision: InputOf<'decideLearningMaterial'> = {
      bookId, materialKey: `proposal-decision:${randomUUID()}`, materialDigest: 'b'.repeat(64), expectedDecisions: 0, choice: 'book', note: null,
    };
    expectAcceptedInputs([
      { op: 'decideLearningMaterial', input: decision },
      { op: 'decideLearningMaterial', input: { ...decision, materialKey: `analysis-feedback:${randomUUID()}/entities/12`, expectedDecisions: 3, choice: 'deferred', note: '以后再说' }, },
      { op: 'decideLearningMaterial', input: { ...decision, materialKey: `analysis-feedback:${randomUUID()}/synopsis`, choice: 'house' } },
      { op: 'decideLearningMaterial', input: { ...decision, materialKey: `review-disposition:${randomUUID()}/rvf_${'9c'.repeat(12)}`, choice: 'excluded' } },
    ]);
    expectRejectedInputs([
      ['decideLearningMaterial', { ...decision, materialKey: `review-disposition:${randomUUID()}/finding-7` }],
      ['decideLearningMaterial', { ...decision, materialKey: `proposal-decision:${randomUUID()}/entities/1` }],
      ['decideLearningMaterial', { ...decision, materialKey: `analysis-feedback:${randomUUID()}/chapters/1` }],
      ['decideLearningMaterial', { ...decision, choice: 'series' }],
      ['decideLearningMaterial', { ...decision, choice: null }],
      ['decideLearningMaterial', { ...decision, materialKey: 'library:x' }],
      ['decideLearningMaterial', { ...decision, materialKey: 'proposal-decision:' }],
      ['decideLearningMaterial', { ...decision, materialDigest: 'B'.repeat(64) }],
      ['decideLearningMaterial', { ...decision, expectedDecisions: -1 }],
      ['decideLearningMaterial', { ...decision, note: 7 }],
      ['decideLearningMaterial', { ...decision, scope: 'house' }],
    ]);
  });

  it('decodes feedback-history filters and cursors without coercion', () => {
    const bookId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectFeedbackHistory', input: {} },
      { op: 'inspectFeedbackHistory', input: { bookId, origin: 'analysis-feedback', author: '周一', editor: null, after: null } },
      { op: 'inspectFeedbackHistory', input: { bookId, origin: 'analysis-feedback', dimension: '人物与名称', recordedFrom: '2026-09-25T16:00:00.000Z', recordedBefore: '2026-09-26T16:00:00.000Z' }, },
      { op: 'inspectFeedbackHistory', input: { dimension: null, recordedFrom: null, recordedBefore: null } },
      { op: 'inspectFeedbackHistory', input: { signal: '修改后接受', origin: 'proposal-decision' } },
      { op: 'inspectFeedbackHistory', input: { signal: '准确', dimension: '人物与名称' } },
      { op: 'inspectFeedbackHistory', input: { signal: null } },
      { op: 'inspectFeedbackHistory', input: { after: { recordedAt: '2026-09-26T01:02:03.004Z', entryId: `proposal-decision:${randomUUID()}` } } },
    ]);
    expectRejectedInputs([
      ['inspectFeedbackHistory', { bookId: 'invalid' }],
      ['inspectFeedbackHistory', { origin: 'unknown' }],
      ['inspectFeedbackHistory', { author: 'a'.repeat(201) }],
      ['inspectFeedbackHistory', { dimension: 'a'.repeat(201) }],
      ['inspectFeedbackHistory', { dimension: 7 }],
      ['inspectFeedbackHistory', { signal: '稍后决定' }],
      ['inspectFeedbackHistory', { signal: 7 }],
      ['inspectFeedbackHistory', { recordedFrom: '2026-02-30T00:00:00.000Z' }],
      ['inspectFeedbackHistory', { recordedBefore: '2026-09-26' }],
      ['inspectFeedbackHistory', { recordedFrom: '2026-09-27T00:00:00.000Z', recordedBefore: '2026-09-26T00:00:00.000Z' }],
      ['inspectFeedbackHistory', { recordedFrom: '2026-09-26T00:00:00.000Z', recordedBefore: '2026-09-26T00:00:00.000Z' }],
      ['inspectFeedbackHistory', { after: { recordedAt: 'yesterday', entryId: `proposal-decision:${randomUUID()}` } }],
      ['inspectFeedbackHistory', { after: { recordedAt: '2026-09-26T01:02:03.004Z', entryId: 'unknown' } }],
    ]);
  });

  it('accepts 本社审阅偏好 with no input and 编辑改动质量信号 for the house or one Book (Issue #911)', () => {
    expectAcceptedInputs([
      { op: 'inspectHouseReviewPreference', input: {} },
      { op: 'rebuildHouseReviewPreference', input: {} },
      { op: 'inspectEditQualitySignals', input: { bookId: null } },
      { op: 'inspectEditQualitySignals', input: { bookId: randomUUID() } },
    ]);
    for (const [op, input] of [
      ['inspectHouseReviewPreference', { scope: 'ordinary-production' }],
      ['rebuildHouseReviewPreference', { bookId: null }],
      ['inspectEditQualitySignals', {}],
      ['inspectEditQualitySignals', { bookId: 'book' }],
      ['inspectEditQualitySignals', { bookId: null, operationalScope: 'developer-live' }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts rule text of any length in both memory forms, with their names and confidence still bounded (Issue #1768)', () => {
    const older = { clientMemoryId: randomUUID(), signalId: randomUUID(), title: '合'.repeat(1_300), editorialDimension: '语言', confidence: 0.5 };
    expectAcceptedInputs([
      { op: 'createEditorialMemory', input: older },
      { op: 'createEditorialMemory', input: { schema: 'ai7.global-editorial-memory/2', actionId: randomUUID(), signalIds: [randomUUID()],
        applicability: { kind: 'house' }, title: older.title, editorialDimension: 'typos-and-usage', confidence: 0.5 } },
    ]);
    for (const change of [{ title: '' }, { title: '\ud800' }, { editorialDimension: '维'.repeat(81) }, { confidence: 2 }, { extra: true }]) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op: 'createEditorialMemory', input: { ...older, ...change } }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 外部 Skill 的更新 — disclosure or keeping, candidates, the rule and the way back — and nothing off its shape (Issue #89; ADR 0090 §3)', () => {
    const [skillId, candidateId, revisionId] = [randomUUID(), randomUUID(), randomUUID()];
    const accepted: ReadonlyArray<AcceptedInput> = [
      { op: 'checkImportedSkillUpdate', input: { skillId, path: '/synthetic/skill-v2', keep: null } },
      { op: 'checkImportedSkillUpdate', input: { skillId, path: null, keep: randomUUID() } },
      { op: 'inspectImportedSkillUpdate', input: { candidateId } },
      { op: 'adoptImportedSkillUpdate', input: { candidateId, reviewDigest: 'a'.repeat(64), acceptItems: [], upstreamPaths: [] } },
      { op: 'adoptImportedSkillUpdate', input: { candidateId, reviewDigest: 'b'.repeat(64), acceptItems: ['文件冲突：SKILL.md'], upstreamPaths: ['SKILL.md'] } },
      { op: 'dismissImportedSkillUpdate', input: { candidateId } },
      { op: 'createImportedSkillUpdateRule', input: { skillId, confirmation: '自动采纳无冲突、校验通过、未扩权的更新' } },
      { op: 'revokeImportedSkillUpdateRule', input: { skillId } },
      { op: 'rollbackImportedSkill', input: { skillId, revisionId } },
    ];
    for (const entry of accepted) {
      const request = { id: randomUUID(), ...entry };
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
    for (const [op, input] of [
      ['checkImportedSkillUpdate', { skillId, path: '/synthetic/skill-v2', keep: randomUUID() }],
      ['checkImportedSkillUpdate', { skillId, path: null, keep: null }],
      ['checkImportedSkillUpdate', { skillId, path: '', keep: null }],
      ['checkImportedSkillUpdate', { skillId: 'not-a-skill', path: '/synthetic/skill-v2', keep: null }],
      ['checkImportedSkillUpdate', { path: '/synthetic/skill-v2', keep: null }],
      ['inspectImportedSkillUpdate', { candidateId: 'c' }],
      ['dismissImportedSkillUpdate', { candidateId: 'c' }],
      ['adoptImportedSkillUpdate', { candidateId, reviewDigest: 'A'.repeat(64), acceptItems: [], upstreamPaths: [] }],
      ['adoptImportedSkillUpdate', { candidateId, reviewDigest: 'a'.repeat(64), acceptItems: 'x', upstreamPaths: [] }],
      ['adoptImportedSkillUpdate', { candidateId, reviewDigest: 'a'.repeat(64), acceptItems: [], upstreamPaths: [1] }],
      ['adoptImportedSkillUpdate', { candidateId, reviewDigest: 'a'.repeat(64), acceptItems: Array.from({ length: MAX_SKILL_PACKAGE_BYTES + 1 }, () => 'x'), upstreamPaths: [] }],
      ['adoptImportedSkillUpdate', { candidateId, reviewDigest: 'a'.repeat(64), acceptItems: ['x'.repeat(MAX_SKILL_PACKAGE_BYTES + 1)], upstreamPaths: [] }],
      ['adoptImportedSkillUpdate', { candidateId, reviewDigest: 'a'.repeat(64), acceptItems: [] }],
      ['createImportedSkillUpdateRule', { skillId }],
      ['createImportedSkillUpdateRule', { skillId, confirmation: 'x'.repeat(201) }],
      ['revokeImportedSkillUpdateRule', { skillId: 's' }],
      ['rollbackImportedSkill', { skillId, revisionId: 'r' }],
      ['rollbackImportedSkill', { skillId }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 外部 Skill disclosure or keeping, its staged lifecycle, and 工序推荐 (Issue #66; ADR 0090)', () => {
    const revisionId = randomUUID();
    expectAcceptedInputs([
      { op: 'importSkillPackage', input: { path: '/synthetic/skill', keep: null } },
      { op: 'importSkillPackage', input: { path: null, keep: randomUUID() } },
      { op: 'validateImportedSkill', input: { revisionId } },
      { op: 'installImportedSkill', input: { revisionId, previewDigest: 'a'.repeat(64) } },
      { op: 'enableImportedSkill', input: { revisionId, bookId: randomUUID(), previewDigest: 'b'.repeat(64) } },
      { op: 'inspectImportedSkills', input: { revisionId: null, before: null } },
      { op: 'inspectImportedSkills', input: { revisionId, before: randomUUID() } },
      { op: 'recommendProcedures', input: { bookId: randomUUID(), goal: '体例审阅', taskKind: 'review-run', scope: 'whole', categoryIds: ['style-and-format'] } },
      { op: 'recommendProcedures', input: { bookId: randomUUID(), goal: 'a'.repeat(64), taskKind: 'unclassified', scope: 'selection', categoryIds: [] } },
    ]);
    for (const [op, input] of [
      ['importSkillPackage', { path: '/synthetic/skill', keep: randomUUID() }],
      ['importSkillPackage', { path: null, keep: null }],
      ['importSkillPackage', { path: '', keep: null }],
      ['importSkillPackage', { path: null, keep: 'not-an-acquisition' }],
      ['importSkillPackage', { path: '/synthetic/skill' }],
      ['validateImportedSkill', { revisionId: 'r' }],
      ['installImportedSkill', { revisionId, previewDigest: 'A'.repeat(64) }],
      ['enableImportedSkill', { revisionId, previewDigest: 'a'.repeat(64) }],
      ['inspectImportedSkills', { revisionId: null }],
      ['recommendProcedures', { bookId: randomUUID(), goal: '', taskKind: 'review-run', scope: 'whole', categoryIds: [] }],
      ['recommendProcedures', { bookId: randomUUID(), goal: 'x', taskKind: 'review', scope: 'whole', categoryIds: [] }],
      ['recommendProcedures', { bookId: randomUUID(), goal: 'x', taskKind: 'review-run', scope: 'whole-book', categoryIds: [] }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 学习回溯: filters before the page, one lineage, and 停止今后使用 on exact versions (Issue #62, S27a)', () => {
    const bookId = randomUUID();
    const item: InputOf<'previewLearningRemediation'>['items'][number] = {
      materialKey: `proposal-decision:${randomUUID()}`, materialDigest: 'a'.repeat(64), expectedDecisions: 1,
    };
    const after = { bookTitle: '回溯之书', bookId, orderedAt: '2026-10-08T01:02:03.004Z', materialKey: `analysis-feedback:${randomUUID()}/synopsis` };
    expectAcceptedInputs([
      { op: 'inspectLearningAudit', input: {} },
      { op: 'inspectLearningAudit', input: { bookId, seriesId: null, kind: 'review-disposition', standing: 'excluded', query: '原因', after } },
      {
        op: 'inspectLearningAudit',
        input: { seriesId: randomUUID(), standing: 'pending', recordedFrom: '2026-10-07T16:00:00.000Z', recordedBefore: '2026-10-08T16:00:00.000Z' },
      },
      { op: 'inspectLearningAudit', input: { query: '' } },
      { op: 'inspectLearningLineage', input: { bookId, materialKey: item.materialKey } },
      { op: 'previewLearningRemediation', input: { bookId, items: [item] } },
      { op: 'previewLearningRemediation', input: { bookId, items: Array.from({ length: 40 }, () => item) } },
      { op: 'recordLearningRemediation', input: { bookId, items: [item, { ...item, expectedDecisions: 0 }], previewDigest: 'b'.repeat(64) } },
    ]);
    for (const [op, input] of [
      ['inspectLearningAudit', { standing: 'memory' }],
      ['inspectLearningAudit', { kind: 'library' }],
      ['inspectLearningAudit', { seriesId: 'series' }],
      ['inspectLearningAudit', { query: 'a'.repeat(101) }],
      ['inspectLearningAudit', { query: 7 }],
      ['inspectLearningAudit', { downstream: 'used' }],
      ['inspectLearningAudit', { recordedFrom: '2026-10-08T00:00:00.000Z', recordedBefore: '2026-10-08T00:00:00.000Z' }],
      ['inspectLearningAudit', { after: { ...after, materialKey: 'library:x' } }],
      ['inspectLearningLineage', { bookId }],
      ['inspectLearningLineage', { bookId, materialKey: 'proposal-decision:' }],
      ['previewLearningRemediation', { bookId, items: [] }],
      ['previewLearningRemediation', { bookId, items: Array.from({ length: 41 }, () => item) }],
      ['previewLearningRemediation', { bookId, items: [{ ...item, materialDigest: 'A'.repeat(64) }] }],
      ['previewLearningRemediation', { bookId, items: [{ ...item, expectedDecisions: -1 }] }],
      ['previewLearningRemediation', { bookId, items: [{ ...item, choice: 'excluded' }] }],
      ['previewLearningRemediation', { bookId, items: [item], previewDigest: 'b'.repeat(64) }],
      ['recordLearningRemediation', { bookId, items: [item] }],
      ['recordLearningRemediation', { bookId, items: [item], previewDigest: 'b'.repeat(63) }],
      ['recordLearningRemediation', { bookId: 'book', items: [item], previewDigest: 'b'.repeat(64) }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 不说明 and 改原因 after a Proposal Decision in their own shapes (Issue #61, S26a)', () => {
    const binding = { manuscriptId: randomUUID(), branchId: randomUUID(), windowStartBlockId: `blk_${'a'.repeat(24)}` };
    const dismiss: InputOf<'recordProposalDecisionFeedback'> = {
      ...binding, markId: randomUUID(), decisionId: randomUUID(), expectedFeedback: 0, action: 'dismiss', reason: null, reasonSource: null,
    };
    const revise: InputOf<'recordProposalDecisionFeedback'> = { ...dismiss, expectedFeedback: 2, action: 'revise', reason: '其实是篇幅所限', reasonSource: 'free-text' };
    const accepted: ReadonlyArray<InputOf<'recordProposalDecisionFeedback'>> = [dismiss, revise, { ...revise, reasonSource: 'suggested' }];
    for (const input of accepted) {
      const request = { id: randomUUID(), op: 'recordProposalDecisionFeedback', input } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
    for (const input of [
      { ...dismiss, reason: '顺带一句' },
      { ...dismiss, reasonSource: 'suggested' },
      { ...revise, reason: null },
      { ...revise, reasonSource: null },
      { ...revise, reasonSource: 'reason-field' },
      { ...revise, action: 'withdraw' },
      { ...dismiss, expectedFeedback: -1 },
      { ...dismiss, expectedFeedback: 1.5 },
      { ...dismiss, decisionId: 'decision' },
      { ...dismiss, rating: 5 },
    ]) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op: 'recordProposalDecisionFeedback', input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts ②A 分析反馈: a read of one revision, and a judgment of one item by its place and digest (Issue #94, S38)', () => {
    const bookId = randomUUID();
    const revisionId = randomUUID();
    const itemDigest = 'a'.repeat(64);
    const judged: InputOf<'recordAnalysisFeedback'> = { bookId, revisionId, itemKey: 'entities/0', itemDigest, expectedLatestSignalId: null, judgment: 'accurate', reason: null, correction: null };
    expectAcceptedInputs([
      { op: 'inspectAnalysisFeedback', input: { bookId, revisionId } },
      { op: 'recordAnalysisFeedback', input: judged },
      { op: 'recordAnalysisFeedback', input: { ...judged, itemKey: 'synopsis', expectedLatestSignalId: randomUUID(), judgment: 'incomplete', reason: { choice: 'ending-missing', text: null }, correction: '结尾的和解没有写到' } },
      { op: 'recordAnalysisFeedback', input: { ...judged, itemKey: 'settings/12', judgment: 'inaccurate', reason: { choice: 'other', text: '年代写错了' }, correction: null } },
    ]);
    for (const [op, input] of [
      ['inspectAnalysisFeedback', { bookId }],
      ['inspectAnalysisFeedback', { bookId, revisionId: 'latest' }],
      ['recordAnalysisFeedback', { ...judged, itemKey: 'chapters/0' }],
      ['recordAnalysisFeedback', { ...judged, itemKey: 'entities' }],
      ['recordAnalysisFeedback', { ...judged, itemKey: 'entities/-1' }],
      ['recordAnalysisFeedback', { ...judged, itemDigest: 'A'.repeat(64) }],
      ['recordAnalysisFeedback', { ...judged, judgment: 'approved' }],
      ['recordAnalysisFeedback', { ...judged, judgment: null }],
      ['recordAnalysisFeedback', { ...judged, reason: { choice: 'Misnamed', text: null } }],
      ['recordAnalysisFeedback', { ...judged, reason: { choice: 'misnamed' } }],
      ['recordAnalysisFeedback', { ...judged, expectedLatestSignalId: 'none' }],
      ['recordAnalysisFeedback', { ...judged, rating: 5 }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 设置 › 评估校准与预测: the read naming nothing, 定价与首印 in whole 分 and copies, and the two switches (Issue #430, S82)', () => {
    const bookId = randomUUID();
    const actuals = { bookId, publicationVersionId: randomUUID(), expectedEntries: 0, priceFen: 4500, firstPrint: 3000 };
    const preferences = { expectedEntries: 2, predictionEnabled: false, calibrationEnabled: true };
    expectAcceptedInputs([
      { op: 'inspectEvaluationCalibration', input: { after: null, focusBookId: null } },
      { op: 'inspectEvaluationCalibration', input: { after: { title: '图书', bookId }, focusBookId: bookId } },
      { op: 'recordPublicationActuals', input: actuals },
      { op: 'recordPublicationActuals', input: { ...actuals, expectedEntries: 3, priceFen: 1, firstPrint: 1 } },
      { op: 'setEvaluationPreferences', input: preferences },
      { op: 'setEvaluationPreferences', input: { ...preferences, expectedEntries: 0, predictionEnabled: true, calibrationEnabled: false } },
    ]);
    for (const [op, input] of [
      ['inspectEvaluationCalibration', { bookId }],
      ['inspectEvaluationCalibration', { after: null, focusBookId: 'book' }],
      ['inspectEvaluationCalibration', { after: { title: '图书', bookId: 'book' }, focusBookId: null }],
      ['inspectEvaluationCalibration', { after: { title: '图书', bookId, hidden: true }, focusBookId: null }],
      ['recordPublicationActuals', { ...actuals, bookId: 'book' }],
      ['recordPublicationActuals', { ...actuals, expectedEntries: -1 }],
      ['recordPublicationActuals', { ...actuals, priceFen: 0 }],
      ['recordPublicationActuals', { ...actuals, priceFen: 45.5 }],
      ['recordPublicationActuals', { ...actuals, priceFen: '4500' }],
      ['recordPublicationActuals', { ...actuals, firstPrint: 0 }],
      ['recordPublicationActuals', { ...actuals, firstPrint: 3000.5 }],
      // The 发稿版本 the page listed, always (Issue #430 review).
      ['recordPublicationActuals', { ...actuals, publicationVersionId: 'version' }],
      ['recordPublicationActuals', { bookId, expectedEntries: 0, priceFen: 4500, firstPrint: 3000 }],
      ['recordPublicationActuals', { ...actuals, publicationOrdinal: 1 }],
      ['recordPublicationActuals', { bookId, expectedEntries: 0, priceFen: 4500 }],
      ['setEvaluationPreferences', { ...preferences, predictionEnabled: 'on' }],
      ['setEvaluationPreferences', { ...preferences, calibrationEnabled: 1 }],
      ['setEvaluationPreferences', { ...preferences, expectedEntries: 1.5 }],
      ['setEvaluationPreferences', { predictionEnabled: false, calibrationEnabled: true }],
      ['setEvaluationPreferences', { ...preferences, threshold: 10 }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('decodes Series pages with a cursor belonging to that list', () => {
    const seriesId = randomUUID();
    const bookId = randomUUID();
    const instant = '2026-09-26T01:02:03.004Z';
    const record = { recordedAt: instant, seriesId, bookId, ordinal: 2 };
    expectAcceptedInputs([
      { op: 'inspectSeriesList', input: { after: null } },
      { op: 'inspectSeriesList', input: { after: { title: '星河三部曲', seriesId } } },
      { op: 'inspectSeriesMembers', input: { seriesId, after: null } },
      { op: 'inspectSeriesMembers', input: { seriesId, after: { joinedAt: instant, bookId } } },
      { op: 'inspectSeriesCandidates', input: { seriesId, text: '', after: null } },
      { op: 'inspectSeriesCandidates', input: { seriesId, text: '星河', after: { title: '星河之一', bookId } } },
      { op: 'inspectSeriesHistory', input: { seriesId, bookId: null, after: null } },
      { op: 'inspectSeriesHistory', input: { seriesId: null, bookId, after: record } },
    ]);
    expectRejectedInputs([
      ['inspectSeriesList', {}],
      ['inspectSeriesList', { seriesId }],
      ['inspectSeriesList', { after: { title: '', seriesId } }],
      ['inspectSeriesList', { after: { title: '星'.repeat(81), seriesId } }],
      ['inspectSeriesMembers', { seriesId, after: { joinedAt: 'yesterday', bookId } }],
      ['inspectSeriesMembers', { seriesId }],
      ['inspectSeriesCandidates', { seriesId, text: '星河\n之一', after: null }],
      ['inspectSeriesCandidates', { seriesId, text: '星'.repeat(81), after: null }],
      ['inspectSeriesCandidates', { seriesId, after: null }],
      ['inspectSeriesCandidates', { seriesId, text: '', after: { title: '星河之一', bookId, seriesId } }],
      ['inspectSeriesHistory', { seriesId, bookId, after: null }],
      ['inspectSeriesHistory', { seriesId: null, bookId: null, after: null }],
      ['inspectSeriesHistory', { seriesId, bookId: null, after: { ...record, ordinal: 0 } }],
      ['inspectSeriesHistory', { seriesId, bookId: null, after: { recordedAt: instant, seriesId, bookId } }],
    ]);
  });

  it('decodes Series creation and identity reads without extra fields', () => {
    const seriesId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectDataVersion', input: {} },
      { op: 'createSeries', input: { title: '星河三部曲', note: '' } },
      { op: 'createSeries', input: { title: '星河三部曲', note: '三部长篇' } },
      { op: 'inspectSeries', input: { seriesId } },
    ]);
    expectRejectedInputs([
      ['inspectDataVersion', { dataVersion: 1 }],
      ['createSeries', { title: '星河三部曲' }],
      ['createSeries', { title: '', note: '' }],
      ['createSeries', { title: 7, note: '' }],
      ['createSeries', { title: '星河三部曲', note: null }],
      ['inspectSeries', { seriesId: 'series' }],
    ]);
  });

  it('decodes Series membership previews, changes and Book filters', () => {
    const seriesId = randomUUID();
    const bookId = randomUUID();
    const change: InputOf<'changeSeriesMembership'> = { seriesId, bookId, kind: 'add', previewDigest: 'c'.repeat(64) };
    expectAcceptedInputs([
      { op: 'previewSeriesMembershipChange', input: { seriesId, bookId, kind: 'add' } },
      { op: 'previewSeriesMembershipChange', input: { seriesId, bookId, kind: 'remove' } },
      { op: 'changeSeriesMembership', input: change },
      { op: 'changeSeriesMembership', input: { ...change, kind: 'remove' } },
      { op: 'inspectBookSeries', input: { bookId } },
      { op: 'inspectBookSeries', input: { bookId, membershipsAfter: null } },
      { op: 'inspectBookSeries', input: { bookId, membershipsAfter: { title: '书系', seriesId } } },
      { op: 'listBooks', input: { after: null, filter: { field: 'series', text: '星河' } } },
    ]);
    expectRejectedInputs([
      ['previewSeriesMembershipChange', { seriesId, bookId, kind: 'join' }],
      ['previewSeriesMembershipChange', { seriesId, kind: 'add' }],
      ['changeSeriesMembership', { ...change, previewDigest: 'C'.repeat(64) }],
      ['changeSeriesMembership', { ...change, previewDigest: 'c'.repeat(63) }],
      ['changeSeriesMembership', { seriesId, bookId, kind: 'add' }],
      ['changeSeriesMembership', { ...change, bookId: 'book' }],
      ['inspectBookSeries', { bookId, seriesId }],
      ['inspectBookSeries', { bookId, membershipsAfter: { title: '', seriesId } }],
      ['inspectBookSeries', { bookId, membershipsAfter: { title: '书系', seriesId: 'bad-id' } }],
      ['inspectBookSeries', { bookId, membershipsAfter: { title: '书系', seriesId, extra: true } }],
      ['listBooks', { after: null, filter: { field: 'imprint', text: '星河' } }],
    ]);
  });

  it('accepts 导出数据库: an absolute destination, the one preparation it approves, and the records naming nothing (Issue #434, S86a)', () => {
    const destination = process.platform === 'win32' ? 'C:\\Users\\编辑\\Documents\\AI7 数据库.ai7db' : '/Users/编辑/Documents/AI7 数据库.ai7db';
    expectAcceptedInputs([
      { op: 'prepareDatabaseExport', input: { destination } },
      { op: 'approveDatabaseExport', input: { preparationId: randomUUID() } },
      { op: 'inspectDatabaseExports', input: {} },
      // 定期自动备份 (Issue #434, S86b): the switch and its state as the editor saw it.
      { op: 'inspectScheduledBackups', input: {} },
      { op: 'setScheduledBackup', input: { enabled: true, expectedOrdinal: 0 } },
      { op: 'setScheduledBackup', input: { enabled: false, expectedOrdinal: 3 } },
      // 取消导出 (Issue #434 review, V2-UX-EXP-011): the one export under way it stops.
      { op: 'cancelDatabaseExport', input: { activityId: randomUUID() } },
    ]);
    for (const [op, input] of [
      ['prepareDatabaseExport', { destination: 'AI7 数据库.ai7db' }],
      ['prepareDatabaseExport', { destination: 'x'.repeat(1025) }],
      ['prepareDatabaseExport', { destination: 7 }],
      ['prepareDatabaseExport', {}],
      ['prepareDatabaseExport', { destination, format: 'docx' }],
      ['approveDatabaseExport', { preparationId: 'preparation' }],
      ['approveDatabaseExport', {}],
      ['inspectDatabaseExports', { total: 1 }],
      ['inspectScheduledBackups', { enabled: true }],
      ['setScheduledBackup', { enabled: 'yes', expectedOrdinal: 0 }],
      ['setScheduledBackup', { enabled: true, expectedOrdinal: -1 }],
      ['setScheduledBackup', { enabled: true, expectedOrdinal: 1.5 }],
      ['setScheduledBackup', { enabled: true }],
      ['cancelDatabaseExport', { activityId: 'activity' }],
      ['cancelDatabaseExport', {}],
      ['cancelDatabaseExport', { activityId: randomUUID(), preparationId: randomUUID() }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 导入数据库: an absolute package, the one preview it replaces with, and the one replacement each change names (Issue #434, S86c)', () => {
    const source = process.platform === 'win32' ? 'C:\\Users\\编辑\\Documents\\AI7 数据库.ai7db' : '/Users/编辑/Documents/AI7 数据库.ai7db';
    expectAcceptedInputs([
      { op: 'inspectDatabaseImport', input: { source } },
      { op: 'prepareDatabaseReplacement', input: { previewId: randomUUID() } },
      { op: 'cancelDatabaseReplacement', input: { replacementId: randomUUID() } },
      { op: 'rollBackDatabaseReplacement', input: { replacementId: randomUUID() } },
      { op: 'inspectDatabaseReplacements', input: {} },
      // 只导入其中的图书 (Issue #434, S86d): the one preview it merges from.
      { op: 'prepareDatabaseMerge', input: { previewId: randomUUID() } },
    ]);
    for (const [op, input] of [
      ['inspectDatabaseImport', { source: 'AI7 数据库.ai7db' }],
      ['inspectDatabaseImport', { source: 'x'.repeat(1025) }],
      ['inspectDatabaseImport', { source: 7 }],
      ['inspectDatabaseImport', {}],
      ['inspectDatabaseImport', { source, previewId: randomUUID() }],
      ['prepareDatabaseReplacement', { previewId: 'preview' }],
      ['prepareDatabaseReplacement', { previewId: randomUUID(), choice: 'replace' }],
      ['prepareDatabaseReplacement', {}],
      ['cancelDatabaseReplacement', { replacementId: 'replacement' }],
      ['cancelDatabaseReplacement', {}],
      ['rollBackDatabaseReplacement', { replacementId: 7 }],
      ['rollBackDatabaseReplacement', {}],
      ['inspectDatabaseReplacements', { pending: true }],
      ['prepareDatabaseMerge', { previewId: 'preview' }],
      ['prepareDatabaseMerge', { previewId: randomUUID(), bookIds: [] }],
      ['prepareDatabaseMerge', {}],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('decodes Series Knowledge proposals and promotions with exact candidate bindings', () => {
    const seriesId = randomUUID();
    const candidateId = randomUUID();
    const span: NonNullable<InputOf<'proposeSeriesKnowledge'>['span']> = {
      manuscriptId: randomUUID(), branchId: randomUUID(), windowStartBlockId: `blk_${'a'.repeat(24)}`, baseRevisionId: randomUUID(), expectedJournalSequence: 3,
      blockId: `blk_${'b'.repeat(24)}`, baseBlockDigest: 'c'.repeat(64), fromGrapheme: 0, toGrapheme: 4, selectedText: '海边小城',
    };
    const newItem: InputOf<'proposeSeriesKnowledge'>['target'] = { kind: 'new', subject: '林默', knowledgeClass: 'characters' };
    const promote: InputOf<'promoteSeriesKnowledge'> = { seriesId, candidateId, candidateVersion: 2, reviewDigest: 'd'.repeat(64), reuseScope: 'series-tasks', conflictDisposition: 'none' };
    expectAcceptedInputs([
      { op: 'proposeSeriesKnowledge', input: { seriesId, target: newItem, content: '三部曲里的年龄以第一部为准。', span: null } },
      { op: 'proposeSeriesKnowledge', input: { seriesId, target: newItem, content: '海边小城', span } },
      { op: 'proposeSeriesKnowledge', input: { seriesId, target: { kind: 'existing', itemId: randomUUID() }, content: '改', span: null } },
      { op: 'inspectSeriesKnowledgeReview', input: { seriesId, candidateId } },
      { op: 'inspectSeriesKnowledgeReview', input: { seriesId, candidateId, conflictsPage: { after: 50, candidateVersion: 2, reviewDigest: 'd'.repeat(64) } } },
      { op: 'editSeriesKnowledgeCandidate', input: { seriesId, candidateId, expectedVersion: 1, target: newItem, content: '改过' } },
      { op: 'promoteSeriesKnowledge', input: promote },
      { op: 'promoteSeriesKnowledge', input: { ...promote, reuseScope: 'consistency-review', conflictDisposition: 'preserved' } },
    ]);
    expectRejectedInputs([
      ['proposeSeriesKnowledge', { seriesId, target: newItem, content: '话' }],
      ['proposeSeriesKnowledge', { seriesId, target: { ...newItem, knowledgeClass: 'people' }, content: '话', span: null }],
      ['proposeSeriesKnowledge', { seriesId, target: { kind: 'existing', itemId: 'item' }, content: '话', span: null }],
      ['proposeSeriesKnowledge', { seriesId, target: { kind: 'existing', itemId: randomUUID(), subject: '林默' }, content: '话', span: null }],
      ['proposeSeriesKnowledge', { seriesId, target: newItem, content: '', span: null }],
      ['proposeSeriesKnowledge', { seriesId, target: newItem, content: '话', span: { ...span, blockId: 'block' } }],
      ['proposeSeriesKnowledge', { seriesId, target: newItem, content: '话', span: { ...span, extra: true } }],
      ['inspectSeriesKnowledgeReview', { seriesId }],
      ['inspectSeriesKnowledgeReview', { seriesId, candidateId, conflictsPage: { after: -1, candidateVersion: 2, reviewDigest: 'd'.repeat(64) } }],
      ['inspectSeriesKnowledgeReview', { seriesId, candidateId, conflictsPage: { after: 0, candidateVersion: 0, reviewDigest: 'd'.repeat(64) } }],
      ['inspectSeriesKnowledgeReview', { seriesId, candidateId, conflictsPage: { after: 0, candidateVersion: 2, reviewDigest: 'D'.repeat(64) } }],
      ['inspectSeriesKnowledgeReview', { seriesId, candidateId, conflictsPage: { after: 0, candidateVersion: 2, reviewDigest: 'd'.repeat(64), all: true } }],
      ['editSeriesKnowledgeCandidate', { seriesId, candidateId, expectedVersion: 0, target: newItem, content: '改' }],
      ['promoteSeriesKnowledge', { ...promote, reuseScope: 'everywhere' }],
      ['promoteSeriesKnowledge', { ...promote, conflictDisposition: 'resolved' }],
      ['promoteSeriesKnowledge', { ...promote, reviewDigest: 'D'.repeat(64) }],
    ]);
  });

  it('decodes Series Knowledge pages with bounded cursors and identities', () => {
    const seriesId = randomUUID();
    const candidateId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectSeriesKnowledgeItems', input: { seriesId, text: '', after: null } },
      { op: 'inspectSeriesKnowledgeItems', input: { seriesId, text: '林', after: { subject: '林默', itemId: randomUUID() } } },
      { op: 'inspectSeriesKnowledgeCandidates', input: { seriesId, after: null } },
      { op: 'inspectSeriesKnowledgeCandidates', input: { seriesId, after: { firstAt: '2026-09-26T01:02:03.004Z', candidateId } } },
      { op: 'inspectSeriesKnowledgeRevisions', input: { seriesId, itemId: randomUUID(), before: null } },
      { op: 'inspectSeriesKnowledgeRevisions', input: { seriesId, itemId: randomUUID(), before: 3 } },
      { op: 'inspectSeriesKnowledgeConflicts', input: { seriesId, itemId: randomUUID(), revisionId: randomUUID(), after: 0 } },
      { op: 'inspectSeriesKnowledgeConflicts', input: { seriesId, itemId: randomUUID(), revisionId: randomUUID(), after: 50 } },
    ]);
    expectRejectedInputs([
      ['inspectSeriesKnowledgeItems', { seriesId, text: '林\n默', after: null }],
      ['inspectSeriesKnowledgeItems', { seriesId, after: null }],
      ['inspectSeriesKnowledgeItems', { seriesId, text: '', after: { subject: '', itemId: randomUUID() } }],
      ['inspectSeriesKnowledgeCandidates', { seriesId, after: { firstAt: 'yesterday', candidateId } }],
      ['inspectSeriesKnowledgeRevisions', { seriesId, itemId: randomUUID(), before: 0 }],
      ['inspectSeriesKnowledgeRevisions', { seriesId, itemId: 'item', before: null }],
      ['inspectSeriesKnowledgeConflicts', { seriesId, itemId: randomUUID(), revisionId: randomUUID(), after: -1 }],
      ['inspectSeriesKnowledgeConflicts', { seriesId, itemId: randomUUID(), revisionId: 'latest', after: 0 }],
      ['inspectSeriesKnowledgeConflicts', { seriesId, itemId: randomUUID(), revisionId: randomUUID(), after: 0, all: true }],
    ]);
  });

  it('accepts 书系检索排除: a page of one kind\'s targets, a page of revisions, and a revision with its preview and digest (Issue #64, S29b)', () => {
    const seriesId = randomUUID();
    const exclusionId = randomUUID();
    const add: InputOf<'previewSeriesExclusion'> = { seriesId, action: 'add', exclusionId: null, target: { kind: 'knowledge-item', id: randomUUID() }, reason: '待核对' };
    expectAcceptedInputs([
      { op: 'inspectSeriesExclusionTargets', input: { seriesId, kind: 'knowledge-item', after: null } },
      { op: 'inspectSeriesExclusionTargets', input: { seriesId, kind: 'source-version', after: { key: '2026-10-08T01:02:03.004Z', id: randomUUID() } } },
      { op: 'inspectSeriesExclusionTargets', input: { seriesId, kind: 'knowledge-class', after: null } },
      { op: 'inspectSeriesExclusionHistory', input: { seriesId, after: { recordedAt: '2026-10-08T01:02:03.004Z', revisionId: randomUUID() } } },
      { op: 'previewSeriesExclusion', input: add },
      { op: 'previewSeriesExclusion', input: { ...add, target: { kind: 'knowledge-class', id: 'places' }, reason: '' } },
      { op: 'previewSeriesExclusion', input: { seriesId, action: 'change', exclusionId, target: null, reason: '另有安排' } },
      { op: 'previewSeriesExclusion', input: { seriesId, action: 'end', exclusionId, target: null, reason: '' } },
      { op: 'recordSeriesExclusion', input: { ...add, previewDigest: 'e'.repeat(64) } },
      { op: 'cancelReviewRun', input: { bookId: randomUUID(), reviewRunId: randomUUID() } },
    ]);
    for (const [op, input] of [
      ['inspectSeriesExclusionTargets', { seriesId, kind: 'members', after: null }],
      ['inspectSeriesExclusionTargets', { seriesId, kind: 'book' }],
      ['inspectSeriesExclusionTargets', { seriesId, kind: 'book', after: { key: '', id: '', extra: 1 } }],
      ['inspectSeriesExclusionHistory', { seriesId, after: null }],
      ['inspectSeriesExclusionHistory', { seriesId, after: { recordedAt: 'yesterday', revisionId: randomUUID() } }],
      ['previewSeriesExclusion', { ...add, action: 'remove' }],
      ['previewSeriesExclusion', { ...add, target: { kind: 'cross-project', id: 'x' } }],
      ['previewSeriesExclusion', { ...add, target: { kind: 'knowledge-item', id: 'x'.repeat(65) } }],
      ['previewSeriesExclusion', { ...add, exclusionId: 'exclusion' }],
      ['previewSeriesExclusion', { seriesId, action: 'add', target: null, reason: '' }],
      ['previewSeriesExclusion', { ...add, reason: 1 }],
      ['previewSeriesExclusion', { ...add, previewDigest: 'e'.repeat(64) }],
      ['recordSeriesExclusion', add],
      ['recordSeriesExclusion', { ...add, previewDigest: 'E'.repeat(64) }],
      ['cancelReviewRun', { reviewRunId: randomUUID() }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 可复用工序的确切版本: a run read of the latest or one exact version, 停用… of one version or all, and 停用 by its preview digest (Issue #66, S31)', () => {
    const bookId = randomUUID();
    const procedureId = randomUUID();
    const versionId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectCapturedProcedureRun', input: { bookId, procedureId, versionId: null } },
      { op: 'inspectCapturedProcedureRun', input: { bookId, procedureId, versionId } },
      // The steps resolved for a 当前选区 instead of the version's slot (Issue #423, S77 deferred item a): `'selection'`, or `null` for the slot.
      { op: 'inspectCapturedProcedureRun', input: { bookId, procedureId, versionId, scope: 'selection' } },
      { op: 'inspectCapturedProcedureRun', input: { bookId, procedureId, versionId: null, scope: null } },
      { op: 'previewCapturedProcedureStop', input: { procedureId, versionId } },
      { op: 'previewCapturedProcedureStop', input: { procedureId, versionId: null } },
      { op: 'stopCapturedProcedure', input: { procedureId, versionId, previewDigest: 'a'.repeat(64) } },
      { op: 'stopCapturedProcedure', input: { procedureId, versionId: null, previewDigest: '0123456789abcdef'.repeat(4) } },
    ]);
    for (const [op, input] of [
      // The run read names its version, or `null` for the latest; never left out, never a number or a non-UUID.
      ['inspectCapturedProcedureRun', { bookId, procedureId }],
      ['inspectCapturedProcedureRun', { bookId, procedureId, versionId: 2 }],
      ['inspectCapturedProcedureRun', { bookId, procedureId, versionId: 'version-2' }],
      ['inspectCapturedProcedureRun', { bookId: 'book', procedureId, versionId: null }],
      ['inspectCapturedProcedureRun', { bookId, procedureId: 'procedure', versionId: null }],
      ['inspectCapturedProcedureRun', { bookId, procedureId, versionId: null, before: null }],
      // The scope is a 当前选区 or nothing: never a slot of the version's own, never a number.
      ['inspectCapturedProcedureRun', { bookId, procedureId, versionId: null, scope: 'whole' }],
      ['inspectCapturedProcedureRun', { bookId, procedureId, versionId: null, scope: 1 }],
      // 停用… is a read: it carries no digest, and names one version or `null` for all.
      ['previewCapturedProcedureStop', { procedureId, versionId, previewDigest: 'a'.repeat(64) }],
      ['previewCapturedProcedureStop', { procedureId }],
      ['previewCapturedProcedureStop', { procedureId: 'procedure', versionId: null }],
      ['previewCapturedProcedureStop', { procedureId, versionId: 'version' }],
      // 停用 confirms exactly one preview: 64 lowercase hex characters, never left out.
      ['stopCapturedProcedure', { procedureId, versionId }],
      ['stopCapturedProcedure', { procedureId, versionId, previewDigest: 'A'.repeat(64) }],
      ['stopCapturedProcedure', { procedureId, versionId, previewDigest: 'a'.repeat(63) }],
      ['stopCapturedProcedure', { procedureId, versionId, previewDigest: 'a'.repeat(65) }],
      ['stopCapturedProcedure', { procedureId, versionId, previewDigest: 'g'.repeat(64) }],
      ['stopCapturedProcedure', { procedureId, versionId, previewDigest: null }],
      ['stopCapturedProcedure', { procedureId: 'procedure', versionId, previewDigest: 'a'.repeat(64) }],
      ['stopCapturedProcedure', { procedureId, versionId: 'version', previewDigest: 'a'.repeat(64) }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts the applicability read naming exactly one Book (Issue #66, S31b), scoped to a 当前选区 or not (Issue #423)', () => {
    const reads: ReadonlyArray<InputOf<'inspectCapturedProcedureApplicability'>> = [
      { bookId: randomUUID() }, { bookId: randomUUID(), scope: 'selection' }, { bookId: randomUUID(), scope: null },
    ];
    for (const input of reads) {
      const request = { id: randomUUID(), op: 'inspectCapturedProcedureApplicability', input } satisfies ServiceRequest;
      expect(decodeRequest(acceptedFrameOf(request))).toEqual(request);
    }
    for (const input of [{}, { bookId: 'book' }, { bookId: null }, { bookId: randomUUID(), procedureId: randomUUID() }, { bookId: randomUUID(), scope: 'chapters' }, { bookId: randomUUID(), scope: true }]) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op: 'inspectCapturedProcedureApplicability', input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('decodes library reads, reason offsets and segment cursors within their bounds', () => {
    const materialId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectLibraryMaterials', input: { after: null } },
      { op: 'inspectLibraryMaterials', input: { after: { recordedAt: '2026-09-26T01:02:03.004Z', materialId: randomUUID() } } },
      { op: 'inspectLibraryMaterial', input: { materialId } },
      { op: 'readLibraryDecisionReason', input: { materialId, ordinal: 2, offset: 1024 } },
      { op: 'inspectLibraryMaterialSegments', input: { materialId, from: 1 } },
      { op: 'inspectLibraryMaterialSegments', input: { materialId, from: 17 } },
    ]);
    expectRejectedInputs([
      ['inspectLibraryMaterials', { bookId: randomUUID() }],
      ['inspectLibraryMaterials', {}],
      ['inspectLibraryMaterials', { after: { recordedAt: 'yesterday', materialId } }],
      ['inspectLibraryMaterials', { after: { recordedAt: '2026-09-26T01:02:03.004Z', materialId: 'first' } }],
      ['inspectLibraryMaterials', { after: { recordedAt: '2026-09-26T01:02:03.004Z' } }],
      ['inspectLibraryMaterial', { materialId: 'first' }],
      ['inspectLibraryMaterial', {}],
      ['readLibraryDecisionReason', { materialId, ordinal: 0, offset: 0 }],
      ['readLibraryDecisionReason', { materialId, ordinal: 2, offset: -1024 }],
      ['readLibraryDecisionReason', { materialId, ordinal: 2, offset: 1 }],
      ['readLibraryDecisionReason', { materialId: 'first', ordinal: 2, offset: 0 }],
      ['readLibraryDecisionReason', { materialId, ordinal: 2, offset: 0, extra: true }],
      ['inspectLibraryMaterialSegments', { materialId, from: 0 }],
      ['inspectLibraryMaterialSegments', { materialId, from: 1.5 }],
      ['inspectLibraryMaterialSegments', { materialId: 'first', from: 1 }],
      ['inspectLibraryMaterialSegments', { materialId }],
      ['inspectLibraryMaterialSegments', { materialId, from: 1, bookId: randomUUID() }],
    ]);
  });

  it('decodes 相似段落检索 within the lexical ranker bounds and translation requests without model fields; 构建相似索引 is gone (R5-F2c)', () => {
    const materialId = randomUUID();
    expectAcceptedInputs([
      { op: 'requestMaterialTranslation', input: { materialId } },
      { op: 'queryMaterialVectors', input: { materialId, text: '河边的老人', k: 5 } },
      { op: 'queryMaterialVectors', input: { materialId, text: '字'.repeat(1_000), k: 8 } },
    ]);
    expectRejectedInputs([
      ['buildMaterialVectors', { materialId }],
      ['requestMaterialTranslation', {}],
      ['requestMaterialTranslation', { materialId, model: 'x' }],
      ['queryMaterialVectors', { materialId, text: '字'.repeat(1_001), k: 5 }],
      ['queryMaterialVectors', { materialId, text: '河边', k: 0 }],
      ['queryMaterialVectors', { materialId, text: '河边', k: 9 }],
      ['queryMaterialVectors', { materialId, text: '河边' }],
      ['queryMaterialVectors', { materialId: 'first', text: '河边', k: 5 }],
    ]);
  });

  it('decodes library import previews and arrivals with exact paths and identities', () => {
    expectAcceptedInputs([
      { op: 'previewLibraryMaterial', input: { path: `${process.cwd()}/资料/样书.pdf` } },
      { op: 'addLibraryMaterial', input: { previewId: randomUUID(), title: '样书一', kind: 'book' } },
    ]);
    expectRejectedInputs([
      ['previewLibraryMaterial', { path: '资料/样书.pdf' }],
      ['previewLibraryMaterial', {}],
      ['addLibraryMaterial', { previewId: randomUUID(), title: '样书一', kind: 'magazine' }],
      ['addLibraryMaterial', { previewId: 'latest', title: '样书一', kind: 'book' }],
      ['addLibraryMaterial', { previewId: randomUUID(), title: '样书一' }],
    ]);
  });

  it('decodes library attribution and eligibility decisions with exact versions', () => {
    const materialId = randomUUID();
    const house = { kind: 'attribution', attribution: { scope: 'house' } };
    expectAcceptedInputs([
      { op: 'decideLibraryMaterial', input: { materialId, expectedDecisions: 1, decision: { kind: 'eligibility', choice: 'house', reason: '👨‍👩‍👧‍👦'.repeat(300) } } },
      { op: 'decideLibraryMaterial', input: { materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId: randomUUID() } } } },
      { op: 'decideLibraryMaterial', input: { materialId, expectedDecisions: 1, decision: { kind: 'attribution', attribution: { scope: 'house' } } } },
      { op: 'decideLibraryMaterial', input: { materialId, expectedDecisions: 2, decision: { kind: 'eligibility', choice: 'deferred', reason: null } } },
      { op: 'decideLibraryMaterial', input: { materialId, expectedDecisions: 3, decision: { kind: 'eligibility', choice: 'excluded', reason: '版权未清' } } },
      { op: 'decideLibraryMaterial', input: { materialId, expectedDecisions: 4, decision: { kind: 'not-used' } } },
    ]);
    expectRejectedInputs([
      ['decideLibraryMaterial', { materialId, expectedDecisions: -1, decision: house }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0.5, decision: house }],
      ['decideLibraryMaterial', { materialId: 'm', expectedDecisions: 0, decision: house }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'series', seriesId: randomUUID() } } }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'house', bookId: randomUUID() } } }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'attribution', attribution: { scope: 'book', bookId: 'first' } } }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'eligibility', choice: 'series', reason: null } }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'eligibility', choice: 'house' } }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'eligibility', choice: 'house', reason: null, inferred: true } }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'not-used', reason: null } }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'not-used', choice: 'deferred' } }],
      ['decideLibraryMaterial', { materialId, expectedDecisions: 0, decision: { kind: 'unused' } }],
    ]);
  });

  it('accepts 来源与证据: a Book’s page by rowid cursor and staleness days, and 保存为来源材料 of one source (Issue #425, S70)', () => {
    const bookId = randomUUID();
    const evidenceId = randomUUID();
    expectAcceptedInputs([
      { op: 'inspectResearchEvidence', input: { bookId, after: null, staleAfterDays: null } },
      { op: 'inspectResearchEvidence', input: { bookId, after: 33, staleAfterDays: 90 } },
      { op: 'inspectResearchEvidence', input: { bookId, after: null, staleAfterDays: 3650 } },
      { op: 'inspectResearchEvidence', input: { bookId, after: null, staleAfterDays: null, taskIntentId: randomUUID(), reviewFindingId: `rvf_${'a'.repeat(24)}` } },
      { op: 'saveEvidenceAsMaterial', input: { bookId, evidenceId, title: null } },
      { op: 'saveEvidenceAsMaterial', input: { bookId, evidenceId, title: '馆藏页' } },
    ]);
    for (const [op, input] of [
      ['inspectResearchEvidence', { bookId }],
      ['inspectResearchEvidence', { bookId: 'book', after: null, staleAfterDays: null }],
      ['inspectResearchEvidence', { bookId, after: 0, staleAfterDays: null }],
      ['inspectResearchEvidence', { bookId, after: 1.5, staleAfterDays: null }],
      ['inspectResearchEvidence', { bookId, after: null, staleAfterDays: 0 }],
      ['inspectResearchEvidence', { bookId, after: null, staleAfterDays: 3651 }],
      ['inspectResearchEvidence', { bookId, after: null, staleAfterDays: null, url: 'https://example.org' }],
      ['inspectResearchEvidence', { bookId, after: null, staleAfterDays: null, taskIntentId: 'latest' }],
      ['inspectResearchEvidence', { bookId, after: null, staleAfterDays: null, reviewFindingId: `rvf_${'a'.repeat(24)}` }],
      ['inspectResearchEvidence', { bookId, after: null, staleAfterDays: null, taskIntentId: randomUUID(), reviewFindingId: 'latest' }],
      ['saveEvidenceAsMaterial', { bookId, evidenceId }],
      ['saveEvidenceAsMaterial', { bookId, evidenceId: 'latest', title: null }],
      ['saveEvidenceAsMaterial', { bookId: 'book', evidenceId, title: null }],
      ['saveEvidenceAsMaterial', { bookId, evidenceId, title: 7 }],
      ['saveEvidenceAsMaterial', { bookId, evidenceId, title: null, publish: true }],
    ] as const) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op, input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts 在浏览器中打开’s address read for exactly one source identity and never an address (Issue #1641)', () => {
    const bookId = randomUUID();
    const resultId = randomUUID();
    const evidenceId = randomUUID();
    const cardId = `src_${'0a'.repeat(10)}`;
    // A page of a sealed Run Report (Issue #1771).
    const page = { bookId, runRecordId: randomUUID(), reportDigest: 'a1'.repeat(32), step: 0, source: 3 };
    expectAcceptedInputs([
      { op: 'inspectSourceAddress', input: { bookId, resultId, cardId } },
      { op: 'inspectSourceAddress', input: { bookId, evidenceId } },
      { op: 'inspectSourceAddress', input: page },
    ]);
    for (const input of [
      { bookId }, { bookId, resultId }, { bookId, cardId }, { resultId, cardId }, { evidenceId },
      { bookId, resultId, cardId, evidenceId }, { bookId, evidenceId, resultId }, { bookId, evidenceId, cardId },
      { bookId, resultId, cardId, address: 'https://example.org/' }, { bookId, evidenceId, url: 'https://example.org/' },
      { bookId: 'book', evidenceId }, { bookId, evidenceId: 'latest' }, { bookId, resultId: 'latest', cardId },
      { bookId, resultId, cardId: 'src_0A0A0A0A0A0A0A0A0A0A' }, { bookId, resultId, cardId: `${cardId}0` }, { bookId, resultId, cardId: 7 },
      { ...page, url: 'https://example.org/' }, { ...page, evidenceId }, { ...page, step: -1 }, { ...page, reportDigest: 'latest' }, { ...page, source: undefined },
    ]) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op: 'inspectSourceAddress', input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('accepts the read of one step\'s Search Suggestions for exactly its place in one report (Issue #1771)', () => {
    const place = { bookId: randomUUID(), runRecordId: randomUUID(), reportDigest: 'a1'.repeat(32), step: 2 };
    expectAcceptedInputs([{ op: 'inspectSearchSuggestions', input: place }]);
    for (const input of [null, { ...place, link: 0 }, { ...place, width: 600, scale: 1 }, { ...place, html: '<b>合成</b>' }, { ...place, step: -1 }, { ...place, reportDigest: 'latest' },
      { ...place, bookId: 'book' }, { bookId: place.bookId, runRecordId: place.runRecordId, step: 2 }]) {
      expect(rejectionFor(frameOf({ id: randomUUID(), op: 'inspectSearchSuggestions', input }))).toBeInstanceOf(ProtocolError);
    }
  });

  it('rejects a 待我处理 read that names a Book, a group, a filter or anything else', () => {
    const id = randomUUID();
    const refused: ReadonlyArray<unknown> = [
      // It reads across every Book: a Book, a group or a filter would make it a different read.
      { bookId: randomUUID() },
      { group: 'exceptions' },
      { since: '2026-09-01T00:00:00.000Z' },
      { claim: true },
      null,
      [],
      'all',
    ];
    for (const input of refused) {
      expect(rejectionFor(frameOf({ id, op: 'inspectGlobalAttention', input })).requestId).toBe(id);
    }
    // The input is required, as for every operation.
    expect(rejectionFor(frameOf({ id, op: 'inspectGlobalAttention' })).requestId).toBe(id);
  });

  it('rejects a foreground-boundary inspection whose Run identity or key set is wrong', () => {
    const id = randomUUID();
    expect(
      rejectionFor(
        frameOf({ id, op: 'inspectForegroundExecutionBoundary', input: { bookId: randomUUID(), runRecordId: 'not-a-uuid' } }),
      ).requestId,
    ).toBe(id);
    expect(
      rejectionFor(
        frameOf({
          id,
          op: 'inspectForegroundExecutionBoundary',
          input: { bookId: randomUUID(), runRecordId: randomUUID(), extra: 1 },
        }),
      ).requestId,
    ).toBe(id);
  });
});


describe('evaluation profile version commands (KB-002)', () => {
  it('accepts bounded edits and history cursors, and refuses forged profile fields', () => {
    const input: InputOf<'saveEvaluationProfile'> = { expectedSha256: 'a'.repeat(64), items: [{ itemId: null, label: '作品品质', description: '合成说明。' }], readiness: ['完成复核。'] };
    expect(decodeRequest(acceptedFrameOf({ id: randomUUID(), op: 'saveEvaluationProfile', input }))).toMatchObject({ op: 'saveEvaluationProfile', input });
    expect(decodeRequest(acceptedFrameOf({ id: randomUUID(), op: 'inspectEvaluationProfiles', input: { before: 3 } }))).toMatchObject({ input: { before: 3 } });
    for (const forged of [{ ...input, total: 200 }, { ...input, risks: [] }, { ...input, items: [{ ...input.items[0], fullMarks: 100 }] }, { ...input, expectedSha256: 'bad' }, { ...input, items: Array(11).fill(input.items[0]) }]) {
      expect(() => decodeRequest(frameOf({ id: randomUUID(), op: 'saveEvaluationProfile', input: forged }))).toThrow(ProtocolError);
    }
  });
});


describe('search backend settings frames', () => {
  it('decodes exactly the five settings operations, with opaque references and no secret field', () => {
    const frames: ServiceRequest[] = [
      { id: randomUUID(), op: 'getSearchBackendSettings', input: {} },
      { id: randomUUID(), op: 'selectSearchBackend', input: { backendId: 'search-tinyfish' } },
      { id: randomUUID(), op: 'probeSearchBackend', input: { backendId: 'search-brave' } },
      { id: randomUUID(), op: 'probeSearchBackend', input: { backendId: 'search-deepseek', candidateId: 'deepseek-direct-search-v1' } },
      { id: randomUUID(), op: 'removeSearchBackendCredential', input: { backendId: 'search-brave' } },
      { id: randomUUID(), op: 'saveSearchBackendCredential', input: { backendId: 'search-brave', credentialReference: null, credentialOperationState: 'needs-attention' } },
      { id: randomUUID(), op: 'saveSearchBackendCredential', input: { backendId: 'search-brave', credentialReference: randomUUID(), credentialOperationState: 'ready' } },
    ];
    for (const frame of frames) expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
  });

  it('refuses malformed references, states, backend shapes and additional fields', () => {
    for (const frame of [
      { op: 'getSearchBackendSettings', input: { backendId: 'search-tinyfish' } },
      { op: 'selectSearchBackend', input: { backendId: '' } },
      { op: 'probeSearchBackend', input: { backendId: 'search-tinyfish', query: 'untrusted query' } },
      // The candidate is a closed identifier (Issue #1055): no other id, and no caller query, URL, body or credential beside it.
      ...[{ candidateId: 'deepseek-direct-search-v2' }, { candidateId: null }, { candidateId: 'deepseek-direct-search-v1', query: 'untrusted query' },
        { candidateId: 'deepseek-direct-search-v1', url: 'https://example.invalid/' }, { candidateId: 'deepseek-direct-search-v1', body: '{}' },
        { candidateId: 'deepseek-direct-search-v1', credentialReference: randomUUID() }].map((extra) => ({ op: 'probeSearchBackend', input: { backendId: 'search-deepseek', ...extra } })),
      { op: 'saveSearchBackendCredential', input: { backendId: 'search-tinyfish', credentialReference: 'not-a-reference', credentialOperationState: 'ready' } },
      { op: 'saveSearchBackendCredential', input: { backendId: 'search-tinyfish', credentialReference: null, credentialOperationState: 'other' } },
      { op: 'saveSearchBackendCredential', input: { backendId: 'search-tinyfish', credentialReference: null, credentialOperationState: 'ready', secret: 'synthetic-placeholder' } },
    ]) expect(() => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), ...frame })))).toThrow(ProtocolError);
  });
});


describe('the exact model Settings commands (Issue #1044)', () => {
  it('admits only channel/model identity, with no arbitrary test question or endpoint', () => {
    for (const op of ['selectFastRoleModel', 'testModelServiceConnection']) {
      const input = { route: 'openai-platform', modelId: 'gpt-5.6-luna' };
      expect(decodeRequest(Buffer.from(JSON.stringify({ id: '00000000-0000-4000-8000-000000000104', op, input })))).toMatchObject({ op, input });
      for (const extra of [{ question: 'arbitrary words' }, { bookId: '00000000-0000-4000-8000-000000000001' },
        { endpoint: 'https://example.invalid' }, { secret: 'synthetic-placeholder' }]) {
        expect(() => decodeRequest(Buffer.from(JSON.stringify({ id: '00000000-0000-4000-8000-000000000104', op, input: { ...input, ...extra } })))).toThrow();
      }
    }
  });
});


it('accepts editable derivative categories and workspace metadata, and refuses malformed commands (#1427)', () => {
  const bookId = randomUUID(); const documentId = randomUUID(); const typeId = `custom-${randomUUID()}`;
  for (const body of [
    { op: 'saveProductionDocumentType', input: { name: '人物小传', description: '人物资料' } },
    { op: 'saveProductionDocumentType', input: { typeId, name: '媒体稿' } },
    { op: 'deleteProductionDocumentType', input: { typeId } },
    { op: 'reorderProductionDocumentTypes', input: { typeIds: ['news-release', typeId] } },
    { op: 'updateProductionDocumentMeta', input: { bookId, documentId, typeId, finalized: true } },
  ]) {
    const frame = { id: randomUUID(), ...body };
    expect(decodeRequest(encoder.encode(JSON.stringify(frame)))).toEqual(frame);
  }
  for (const body of [
    { op: 'saveProductionDocumentType', input: { name: '' } },
    { op: 'reorderProductionDocumentTypes', input: { typeIds: [false] } },
    { op: 'updateProductionDocumentMeta', input: { bookId, documentId, finalized: 'yes' } },
  ]) expect(() => decodeRequest(encoder.encode(JSON.stringify({ id: randomUUID(), ...body })))).toThrow(ProtocolError);
});


it('decodes independent two-role efforts only on the atomic two-role selector (#1453 review)', () => {
  const input = { route: 'openai-platform', modelId: 'custom-model', reasoningEffort: 'high', fastReasoningEffort: 'low' };
  const frame = { id: randomUUID(), op: 'selectBothRoleModels', input };
  expect(decodeRequest(new TextEncoder().encode(JSON.stringify(frame)))).toMatchObject(frame);
  for (const op of ['selectMainRoleModel', 'selectFastRoleModel', 'testModelServiceConnection'])
    expect(() => decodeRequest(new TextEncoder().encode(JSON.stringify({ ...frame, op })))).toThrow(ProtocolError);
  expect(() => decodeRequest(new TextEncoder().encode(JSON.stringify({ ...frame, input: { ...input, fastReasoningEffort: 'invalid value' } })))).toThrow(ProtocolError);
});

it('decodes the Pro / Flash tier selectors and the Flash clear with their own inputs only (#1620)', () => {
  const decode = (op: string, input: unknown) => decodeRequest(new TextEncoder().encode(JSON.stringify({ id: randomUUID(), op, input })));
  for (const op of ['selectProModel', 'selectFlashModel']) {
    expect(decode(op, { route: 'opencode-go', modelId: 'kimi-k3' })).toMatchObject({ op, input: { route: 'opencode-go', modelId: 'kimi-k3' } });
    expect(decode(op, { route: 'opencode-go', modelId: 'kimi-k3', reasoningEffort: 'high' })).toMatchObject({ input: { reasoningEffort: 'high' } });
    for (const input of [{ route: 'opencode-go', modelId: 'kimi-k3', fastReasoningEffort: 'low' }, { route: 'opencode-go', modelId: 'kimi-k3', tier: 'pro' },
      { route: 'not-a-channel', modelId: 'kimi-k3' }, { route: 'opencode-go', modelId: 'kimi-k3', reasoningEffort: 'invalid value' }, { route: 'opencode-go' }])
      expect(() => decode(op, input), `${op} ${JSON.stringify(input)}`).toThrow(ProtocolError);
  }
  expect(decode('clearFlashModel', {})).toMatchObject({ op: 'clearFlashModel', input: {} });
  for (const input of [{ route: 'opencode-go' }, { modelId: 'kimi-k3' }]) expect(() => decode('clearFlashModel', input)).toThrow(ProtocolError);
});

it('decodes 重新启用 / 删除 of one 审阅偏好 row by its own pin, and keeps both out of the supervision request (#1655)', () => {
  const decode = (op: string, input: unknown) => decodeRequest(new TextEncoder().encode(JSON.stringify({ id: randomUUID(), op, input })));
  const actionId = randomUUID();
  for (const op of ['reenableReviewPreference', 'deleteReviewPreference']) {
    for (const input of [{ itemId: randomUUID(), expectedRevisionId: randomUUID(), actionId }, { itemId: 'preference:house:typos-and-usage', expectedRevisionId: randomUUID(), actionId }])
      expect(decode(op, input)).toMatchObject({ op, input });
    for (const input of [{ itemId: randomUUID(), expectedRevisionId: randomUUID() }, { itemId: randomUUID(), expectedRevisionId: randomUUID(), actionId: 'again' },
      { itemId: '', expectedRevisionId: randomUUID(), actionId }, { itemId: randomUUID(), expectedRevisionId: 'x'.repeat(181), actionId },
      { itemId: randomUUID(), expectedRevisionId: randomUUID(), actionId, state: 'retired' }])
      expect(() => decode(op, input), `${op} ${JSON.stringify(input)}`).toThrow(ProtocolError);
  }
  const directive = { actionId, targets: [{ itemId: 'preference:house:typos-and-usage', revisionId: randomUUID() }],
    scope: { kind: 'category', categoryId: 'typos-and-usage' }, categoryId: 'typos-and-usage', text: '', effect: 'guide' };
  expect(decode('recordLearningSupervision', { ...directive, operation: 'deactivate' })).toMatchObject({ op: 'recordLearningSupervision' });
  for (const operation of ['reactivate', 'retire']) expect(() => decode('recordLearningSupervision', { ...directive, operation })).toThrow(ProtocolError);
});

it('accepts return-to-editing and optional fidelity acceptance only on reimport submissions (#1638)', () => {
  const input = { draftId: '11111111-1111-4111-8111-111111111111', expectedDraftVersion: 2 };
  const frame = (op: string, value: object) => Buffer.from(JSON.stringify({ id: randomUUID(), op, input: value }));
  expect(decodeRequest(frame('returnImportToEditing', input)).op).toBe('returnImportToEditing');
  const commit = { ...input, reviewDigest: 'a'.repeat(64), commitId: '22222222-2222-4222-8222-222222222222' };
  for (const value of [commit, { ...commit, acceptDegradation: true }, { ...commit, acceptDegradation: false }]) {
    expect(decodeRequest(frame('commitManuscriptReimport', value)).op).toBe('commitManuscriptReimport');
  }
  expect(() => decodeRequest(frame('commitManuscriptReimport', { ...commit, acceptDegradation: 'yes' }))).toThrow();
  expect(() => decodeRequest(frame('commitSourceImport', { ...commit, acceptDegradation: true }))).toThrow();
});
