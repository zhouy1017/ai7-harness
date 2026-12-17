import { afterEach, beforeEach, expect, it } from 'vitest';
import { comparedWords, createFindingFeedback, type FeedbackFinding, type FindingFeedback } from '../../src/renderer/finding-feedback.js';
import {
  FEEDBACK_ANNOTATION_ONLY, FEEDBACK_BUSY_ELSEWHERE, FEEDBACK_ENTRY, FEEDBACK_ENTRY_SETTLED, FEEDBACK_ORIGINAL_APPLY_BLOCKED, FEEDBACK_ORIGINAL_UNDONE,
  FEEDBACK_PASSAGE_BLOCKED, FEEDBACK_REMEMBER, FEEDBACK_REMEMBERED, originalApplyBlock,
  FEEDBACK_SETTLED, FEEDBACK_STALE, FEEDBACK_UNCONFIRMED, FEEDBACK_UNKNOWN, FEEDBACK_WAITING, feedbackAdoptedLine, feedbackApplyLabel,
} from '../../src/renderer/finding-feedback-labels.js';
import type { FindingDialogueOperations, FindingDialogueRendererApi, ReviewFindingAdoption, ReviewFindingDialogueProjection,
  ReviewFindingDialogueTurn, ReviewFindingFeedbackTarget, ReviewFindingRevision } from '../../src/shared/protocol/finding-dialogue.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';
import { expectNoTechnicalText } from '../support/technical-layer-scan.js';

// Synthetic samples only: no manuscript, no provider, no recorded answer.
const FINDING = 'f0000000-0000-4000-8000-000000000001';
// What a window keeps for a finding (open region, unsent words, an awaited reply) outlives a mount, so each test has its own Run.
const ID = { reviewRunId: '', findingId: FINDING };
let runs = 0;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const BINDING = { route: 'synthetic-route-name', model: 'synthetic-model-name' } as unknown as ReviewFindingDialogueTurn['binding'];
const SUGGESTION: FeedbackFinding = { findingId: FINDING, output: 'change-suggestion', status: 'pending', note: '此处用词与上文不一致。', replacement: '示例替换甲',
  markId: 'mark-1', markStatus: 'open' };

type Reply = { kind: 'explanation'; answer: string } | { kind: 'revision'; answer: string; observation: string; replacement: string | null } | { kind: 'unknown' };

/** The four operations as the service answers them, over one finding's record kept here. */
function service() {
  const record = { turns: [] as ReviewFindingDialogueTurn[], revisions: [] as ReviewFindingRevision[], adoption: null as ReviewFindingAdoption | null, adoptedWording: undefined as ReviewFindingDialogueProjection['adoptedWording'],
    stale: false, settled: false, rememberUnavailable: null as string | null, rememberedTarget: null as ReviewFindingFeedbackTarget | null };
  const calls = { inspect: [] as FindingDialogueOperations['inspectReviewFindingDialogue']['input'][],
    followUp: [] as FindingDialogueOperations['followUpReviewFinding']['input'][],
    adopt: [] as FindingDialogueOperations['adoptReviewFindingRevision']['input'][],
    remember: [] as FindingDialogueOperations['rememberReviewFindingFeedback']['input'][] };
  const waiting: Array<{ input: FindingDialogueOperations['followUpReviewFinding']['input']; resolve(page: ReviewFindingDialogueProjection): void; reject(error: Error): void }> = [];
  const adopting: Array<{ resolve(): void; reject(error: Error): void }> = [];
  let failInspect = false;
  let holdAdopt = false;
  const page = (after = 0): ReviewFindingDialogueProjection => {
    const turns = record.turns.slice(after, after + 25);
    const shown = new Set(turns.map((turn) => turn.turnId));
    return { finding: { ...ID }, turns, revisions: record.revisions.filter((revision) => shown.has(revision.turnId)), adoption: record.adoption, ...(record.adoptedWording === undefined ? {} : { adoptedWording: record.adoptedWording }), stale: record.stale,
      pending: !record.settled && record.adoption === null, rememberUnavailable: record.rememberUnavailable, rememberedTarget: record.rememberedTarget,
      nextTurnOrdinal: after + turns.length < record.turns.length ? after + turns.length : null };
  };
  /** Records a turn as the service would, with its 修正 when the reply carries one. */
  const append = (input: { clientCommandId: string; question: string; basedOnRevisionId: string | null }, reply: Reply): void => {
    const ordinal = record.turns.length + 1;
    const turnId = `turn-${ordinal}`;
    const base = { ...ID, turnId, ordinal, clientCommandId: input.clientCommandId, basedOnRevisionId: input.basedOnRevisionId, binding: BINDING,
      question: input.question, recordedAt: '2026-12-13T00:00:00.000Z' };
    record.turns.push(reply.kind === 'unknown' ? { ...base, outcome: 'outcome-unknown', answer: null } : { ...base, outcome: reply.kind, answer: reply.answer });
    if (reply.kind === 'revision') record.revisions.push({ ...ID, revisionId: `revision-${record.revisions.length + 1}`, ordinal: record.revisions.length + 1, turnId,
      previousRevisionId: input.basedOnRevisionId, observation: reply.observation, replacement: reply.replacement, recordedAt: base.recordedAt });
  };
  const api: FindingDialogueRendererApi = {
    inspectReviewFindingDialogue: async (input) => {
      calls.inspect.push(input);
      if (failInspect) throw new Error('synthetic read failure');
      return page(input.afterTurnOrdinal ?? 0);
    },
    followUpReviewFinding: (input) => {
      calls.followUp.push(input);
      return new Promise((resolve, reject) => { waiting.push({ input, resolve, reject }); });
    },
    adoptReviewFindingRevision: async (input) => {
      calls.adopt.push(input);
      if (holdAdopt) await new Promise<void>((resolve, reject) => { adopting.push({ resolve, reject }); });
      if (record.stale) throw new Error('原文已变，请重新审阅。');
      record.adoption ??= { ...ID, revisionId: input.revisionId, effectId: 'effect-1', recordedAt: '2026-12-13T00:00:01.000Z' };
      return record.adoption;
    },
    rememberReviewFindingFeedback: async (input) => {
      calls.remember.push(input);
      const same = JSON.stringify(record.rememberedTarget) === JSON.stringify(input.target);
      record.rememberedTarget = input.target;
      return { state: same ? 'already-recorded' : 'recorded', target: input.target };
    },
  };
  return {
    api, record, calls, append, adopting,
    seed(count: number, reply: (index: number) => Reply = () => ({ kind: 'explanation', answer: '示例回复' })): void {
      for (let index = 0; index < count; index += 1) append({ clientCommandId: `seed-${index}`, question: `示例追问 ${index + 1}`, basedOnRevisionId: null }, reply(index));
    },
    /** The pending send is received and answered: recorded, then the page from it on. */
    answer(reply: Reply): void {
      const next = waiting.shift()!;
      const before = record.turns.length;
      append(next.input, reply);
      next.resolve(page(before));
    },
    /** The pending send fails; `received` says whether the service had recorded it first. */
    fail(message: string, received: Reply | null = null): void {
      const next = waiting.shift()!;
      if (received !== null) append(next.input, received);
      next.reject(new Error(message));
    },
    set failInspect(value: boolean) { failInspect = value; },
    set holdAdopt(value: boolean) { holdAdopt = value; },
  };
}

let uninstall: () => void;
let statuses: Array<{ message: string; tone: string | undefined }>;
let working: boolean;
let adoptions: boolean[];
let feedback: FindingFeedback | null;
beforeEach(() => {
  uninstall = installMiniDom(); statuses = []; working = false; adoptions = []; feedback = null;
  ID.reviewRunId = `a0000000-0000-4000-8000-${String(++runs).padStart(12, '0')}`;
});
afterEach(() => { feedback?.destroy(); uninstall(); });

const flush = async (): Promise<void> => { for (let turn = 0; turn < 6; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };

function mount(backend: ReturnType<typeof service>, finding: FeedbackFinding = SUGGESTION) {
  const setStatus = Object.assign((message: string, tone?: string) => { statuses.push({ message, tone }); }, { settle: () => undefined });
  const surface = feedback = createFindingFeedback({
    api: backend.api, setStatus: setStatus as never, errorMessage: (error, fallback) => error instanceof Error ? error.message : fallback, working: () => working,
    workspaceReports: () => false,
    adopt: async (_finding, perform) => { adoptions.push(await perform()); },
  });
  /** Draws the finding's card again, as the workspace does on every repaint. */
  const draw = (next: FeedbackFinding = finding): MiniElement => {
    const article = miniDocument.createElement('article');
    const actions = miniDocument.createElement('div');
    const more = miniDocument.createElement('details');
    more.className = 'review-card-more';
    actions.append(more);
    article.append(actions);
    surface.attach(article as never, actions as never, ID.reviewRunId, next);
    miniDocument.body.replaceChildren(article);
    return article;
  };
  let article = draw();
  const one = (name: string): MiniElement => article.querySelector(`[data-finding-feedback="${name}"]`)!;
  const all = (name: string): MiniElement[] => article.querySelectorAll(`[data-finding-feedback="${name}"]`);
  return {
    surface, one, all,
    get article() { return article; },
    redraw(next?: FeedbackFinding) { article = draw(next); },
    async open() { one('toggle').click(); await flush(); },
    async say(text: string) { one('field').value = text; one('field').dispatchEvent({ type: 'input' }); one('send').click(); await flush(); },
    turns: () => article.querySelectorAll('[data-feedback-turn]'),
    version: (name: string) => article.querySelector(`[data-feedback-version="${name}"]`)!,
  };
}

it('opens only at the editor\'s press, reads every page of a long record, and gives focus back when closed', async () => {
  const backend = service();
  backend.seed(60);
  const card = mount(backend);
  expect(card.one('toggle').textContent).toBe(FEEDBACK_ENTRY);
  expect(card.one('toggle').getAttribute('aria-expanded')).toBe('false');
  expect(card.one('region').hidden).toBe(true);
  expect(backend.calls.inspect).toEqual([]);
  // The entry stands before the card's ⋯ menu, never inside it.
  expect(card.one('toggle').parentElement!.children.map((child) => child.className)).toEqual(['quiet finding-feedback-toggle', 'review-card-more']);

  card.one('toggle').focus();
  await card.open();
  expect(backend.calls.inspect).toEqual([{ ...ID }, { ...ID, afterTurnOrdinal: 25 }, { ...ID, afterTurnOrdinal: 50 }]);
  expect(card.turns()).toHaveLength(60);
  expect(card.one('toggle').getAttribute('aria-expanded')).toBe('true');
  expect(card.one('toggle').getAttribute('aria-controls')).toBe(card.one('region').id);
  expect(miniDocument.activeElement).toBe(card.one('field'));
  // An explanation adds no version: there is nothing to compare and nothing to apply.
  expect(card.article.querySelector('.finding-feedback-versions')).toBeNull();
  expect(card.all('apply')).toEqual([]);
  // However long, the record is one Tab stop — its newest entry's control — and ↑, ↓, Home and End move within it.
  const stops = (): number[] => card.all('remember').map((control) => control.tabIndex);
  expect(card.one('history').tabIndex).toBe(-1);
  expect(stops()).toEqual([...Array.from({ length: 59 }, () => -1), 0]);
  card.all('remember')[59]!.focus();
  card.all('remember')[59]!.dispatchEvent({ type: 'keydown', key: 'ArrowUp', bubbles: true });
  expect(miniDocument.activeElement).toBe(card.all('remember')[58]);
  expect(stops().indexOf(0)).toBe(58);
  card.all('remember')[58]!.dispatchEvent({ type: 'keydown', key: 'Home', bubbles: true });
  expect(miniDocument.activeElement).toBe(card.all('remember')[0]);
  card.all('remember')[0]!.dispatchEvent({ type: 'keydown', key: 'ArrowUp', bubbles: true });
  expect(miniDocument.activeElement).toBe(card.all('remember')[0]);
  card.all('remember')[0]!.dispatchEvent({ type: 'keydown', key: 'End', bubbles: true });
  expect(miniDocument.activeElement).toBe(card.all('remember')[59]);
  expect(stops().filter((value) => value === 0)).toHaveLength(1);
  expect(backend.calls.remember).toEqual([]);
  card.one('toggle').focus();
  card.one('toggle').click();
  await card.open();
  expectNoTechnicalText(card.one('region'));
  expect(card.one('region').textContent).not.toContain('synthetic-route-name');
  expect(card.one('region').textContent).not.toContain('synthetic-model-name');

  card.one('field').dispatchEvent({ type: 'keydown', key: 'Escape', bubbles: true });
  expect(card.one('region').hidden).toBe(true);
  expect(miniDocument.activeElement).toBe(card.one('toggle'));
  expect(backend.calls.followUp).toEqual([]);
});

it('sends one follow-up per press without holding the workspace, and an explanation adds no version', async () => {
  const backend = service();
  const card = mount(backend);
  await card.open();
  // Another workspace action in flight does not hold a send; nothing here goes through the workspace's one-at-a-time action.
  working = true;
  card.one('field').value = '  为什么这样判断？ ';
  card.one('field').dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true, ctrlKey: true });
  card.one('field').dispatchEvent({ type: 'keydown', key: 'Enter', keyCode: 229, ctrlKey: true });
  card.one('field').dispatchEvent({ type: 'keydown', key: 'Enter' });
  expect(backend.calls.followUp).toEqual([]);
  card.one('field').dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true });
  expect(backend.calls.followUp).toHaveLength(1);
  expect(backend.calls.followUp[0]).toEqual({ ...ID, clientCommandId: expect.stringMatching(UUID), question: '为什么这样判断？', basedOnRevisionId: null });
  expect(card.one('status').textContent).toBe(FEEDBACK_WAITING);
  expect(card.one('field').readOnly).toBe(true);
  // Pressed again while the reply is awaited: nothing more is sent.
  card.one('send').click();
  card.one('field').dispatchEvent({ type: 'keydown', key: 'Enter', ctrlKey: true });
  expect(backend.calls.followUp).toHaveLength(1);
  expect(adoptions).toEqual([]);

  const focused = miniDocument.activeElement;
  backend.answer({ kind: 'explanation', answer: '示例回复：因为上文用了另一种写法。' });
  await flush();
  expect(card.turns()).toHaveLength(1);
  expect(card.turns()[0]!.dataset['outcome']).toBe('explanation');
  expect(card.one('field').value).toBe('');
  expect(card.one('field').readOnly).toBe(false);
  expect(card.article.querySelector('.finding-feedback-versions')).toBeNull();
  // The reply took no focus.
  expect(miniDocument.activeElement).toBe(focused);
  expect(backend.calls.followUp).toHaveLength(1);
});

it('compares a 修正 with 原建议, returns to any version, and applies exactly one with an explicit press', async () => {
  const backend = service();
  const card = mount(backend);
  await card.open();
  await card.say('这里应保留原词。');
  backend.answer({ kind: 'revision', answer: '示例回复：已调整。', observation: '此处用词可保留。', replacement: '示例替换乙' });
  await flush();
  // The 修正 stands beside 原建议, not in its place.
  expect(card.version('original').getAttribute('aria-pressed')).toBe('false');
  expect(card.version('revision-1').getAttribute('aria-pressed')).toBe('true');
  const compare = card.article.querySelector('.finding-feedback-compare')!;
  expect(compare.dataset['feedbackCompare']).toBe('revision');
  expect(compare.querySelector('[data-feedback-side="original"]')!.textContent).toContain('示例替换甲');
  expect(compare.querySelector('[data-feedback-side="selected"]')!.textContent).toContain('示例替换乙');
  expect(compare.querySelectorAll('del').map((node) => node.textContent).join('')).toContain('甲');
  expect(compare.querySelectorAll('ins').map((node) => node.textContent).join('')).toContain('乙');
  expect(card.one('apply').textContent).toBe(feedbackApplyLabel('修正 1'));
  expect(backend.calls.adopt).toEqual([]);

  // A second 修正 is asked of the version in view.
  await card.say('再短一些。');
  expect(backend.calls.followUp[1]!.basedOnRevisionId).toBe('revision-1');
  backend.answer({ kind: 'revision', answer: '示例回复：已缩短。', observation: '可保留。', replacement: '示例丙' });
  await flush();
  expect(card.version('revision-2').getAttribute('aria-pressed')).toBe('true');

  // 退回: the earlier version is in view again, and the next question and the Apply are about it.
  card.version('revision-1').focus();
  card.version('revision-1').click();
  expect(card.version('revision-1').getAttribute('aria-pressed')).toBe('true');
  expect(miniDocument.activeElement).toBe(card.version('revision-1'));
  expect(card.one('about').textContent).toContain('修正 1');
  card.version('original').click();
  expect(card.article.querySelector('.finding-feedback-compare')!.dataset['feedbackCompare']).toBe('original');
  expect(card.one('apply').textContent).toBe(feedbackApplyLabel('原建议'));
  card.version('revision-1').click();
  expect(backend.calls.adopt).toEqual([]);

  // While another workspace action runs, Apply says to wait and applies nothing.
  working = true;
  card.one('apply').click();
  await flush();
  expect(backend.calls.adopt).toEqual([]);
  expect(statuses.at(-1)).toEqual({ message: FEEDBACK_BUSY_ELSEWHERE, tone: undefined });
  working = false;

  backend.holdAdopt = true;
  card.one('apply').click();
  card.one('apply').click();
  await flush();
  expect(backend.calls.adopt).toEqual([{ ...ID, clientCommandId: expect.stringMatching(UUID), revisionId: 'revision-1' }]);
  backend.adopting.shift()!.resolve();
  await flush();
  expect(adoptions).toEqual([true]);
  // The workspace settles the card; the region then says which version was adopted and offers no other.
  card.redraw({ ...SUGGESTION, status: 'handled', markStatus: 'applied' });
  await flush();
  expect(card.one('toggle').textContent).toBe(FEEDBACK_ENTRY_SETTLED);
  expect(card.one('adopted').textContent).toBe(feedbackAdoptedLine('修正 1'));
  expect(card.all('apply')).toEqual([]);
  expect(card.article.querySelector('.finding-feedback-composer')!.hidden).toBe(true);
  expect(card.version('revision-1').textContent).toContain('已采纳');
  // The other versions stay readable.
  card.version('revision-2').click();
  expect(card.version('revision-2').getAttribute('aria-pressed')).toBe('true');
  expect(card.all('apply')).toEqual([]);
  expect(card.all('adoption-undone')).toEqual([]);
  // The Apply undone on the manuscript: the card is pending again, the adoption still stands, and the region says so.
  card.redraw(SUGGESTION);
  await flush();
  // The sentence as the editor reads it, written out: the Journey reads these same words on the page.
  expect(card.one('adoption-undone').textContent).toBe('对修正 1 的这次应用后来已撤销。这条发现不再接收反馈，也不能再次应用。');
  expect(card.all('apply')).toEqual([]);
  expect(card.article.querySelector('.finding-feedback-composer')!.hidden).toBe(true);
  expect(backend.calls.adopt).toHaveLength(1);
});

it('does not call 原建议 adopted when other words were written, undone or not (#1958 B1)', async () => {
  const backend = service();
  backend.record.adoption = { ...ID, revisionId: null, effectId: 'effect-1', recordedAt: '2026-12-17T00:00:01.000Z' };
  backend.record.adoptedWording = { text: '另一句', from: 'trial', model: '模型乙' };
  const card = mount(backend, { ...SUGGESTION, status: 'handled', markStatus: 'applied' });
  await card.open();
  expect(card.one('adopted').textContent).toBe('编辑采用了「另一句」，来自换模型试读。不能再应用其他版本，记录保留。');
  expect(card.article.textContent).not.toContain('已采纳原建议');
});

it('keeps the words of a refused send, reads the record once, and never sends again by itself', async () => {
  const backend = service();
  const card = mount(backend);
  await card.open();
  const reads = backend.calls.inspect.length;
  await card.say('请说明依据。');
  backend.fail('原审阅使用的模型目前不可用，请检查模型服务设置。');
  await flush();
  expect(backend.calls.followUp).toHaveLength(1);
  expect(backend.calls.inspect).toHaveLength(reads + 1);
  expect(card.one('field').value).toBe('请说明依据。');
  expect(card.one('status').textContent).toBe('原审阅使用的模型目前不可用，请检查模型服务设置。');
  expect(card.one('status').dataset['tone']).toBe('error');
  expect(card.turns()).toHaveLength(0);
  // The retry is the editor's own press, and a new send.
  card.one('send').click();
  expect(backend.calls.followUp).toHaveLength(2);
  expect(backend.calls.followUp[1]!.clientCommandId).not.toBe(backend.calls.followUp[0]!.clientCommandId);
  expect(backend.calls.followUp[1]!.question).toBe('请说明依据。');
});

it('says an unknown outcome plainly and resends only at a deliberate press', async () => {
  const backend = service();
  const card = mount(backend);
  await card.open();
  await card.say('请说明依据。');
  // The window lost the answer, but the service had recorded the send: the record, not the failure, is what is shown.
  backend.fail('synthetic transport failure', { kind: 'unknown' });
  await flush();
  expect(backend.calls.followUp).toHaveLength(1);
  expect(card.turns()).toHaveLength(1);
  expect(card.turns()[0]!.dataset['outcome']).toBe('outcome-unknown');
  expect(card.turns()[0]!.textContent).toContain(FEEDBACK_UNKNOWN);
  expect(card.one('field').value).toBe('');
  expect(card.all('remember')).toEqual([]);
  await flush();
  expect(backend.calls.followUp).toHaveLength(1);

  card.one('resend').click();
  card.one('resend').click();
  expect(backend.calls.followUp).toHaveLength(2);
  expect(backend.calls.followUp[1]).toEqual({ ...ID, clientCommandId: expect.stringMatching(UUID), question: '请说明依据。', basedOnRevisionId: null });
  expect(backend.calls.followUp[1]!.clientCommandId).not.toBe(backend.calls.followUp[0]!.clientCommandId);
  backend.answer({ kind: 'explanation', answer: '示例回复' });
  await flush();
  expect(card.turns()).toHaveLength(2);
  // The send that was repeated offers no second repeat.
  expect(card.all('resend')).toEqual([]);
});

it('assumes nothing when neither the send nor the record can be read', async () => {
  const backend = service();
  const card = mount(backend);
  await card.open();
  await card.say('请说明依据。');
  backend.failInspect = true;
  backend.fail('synthetic transport failure', { kind: 'explanation', answer: '示例回复' });
  await flush();
  expect(card.one('status').textContent).toBe(FEEDBACK_UNCONFIRMED);
  expect(card.one('field').value).toBe('请说明依据。');
  expect(backend.calls.followUp).toHaveLength(1);
  // Read again at the editor's press, the record shows the words were received: they leave the field, and nothing was resent.
  backend.failInspect = false;
  card.one('toggle').click();
  await card.open();
  expect(card.turns()).toHaveLength(1);
  expect(card.one('field').value).toBe('');
  expect(backend.calls.followUp).toHaveLength(1);
});

it('offers neither a send nor an Apply once the text changed or the finding is decided', async () => {
  const backend = service();
  backend.seed(1, () => ({ kind: 'revision', answer: '示例回复', observation: '可保留。', replacement: '示例替换乙' }));
  backend.record.stale = true;
  const card = mount(backend);
  await card.open();
  expect(card.one('stale').textContent).toBe(FEEDBACK_STALE);
  expect(card.article.querySelector('.finding-feedback-composer')!.hidden).toBe(true);
  expect(card.all('apply')).toEqual([]);
  expect(card.all('resend')).toEqual([]);
  card.one('send').click();
  expect(backend.calls.followUp).toEqual([]);

  // Decided another way meanwhile (the card's own 接受并应用, say): the record stays readable and nothing more is offered.
  backend.record.stale = false;
  backend.record.settled = true;
  card.redraw({ ...SUGGESTION, status: 'handled', markStatus: 'applied' });
  await flush();
  expect(card.one('settled').textContent).toBe(FEEDBACK_SETTLED);
  expect(card.all('apply')).toEqual([]);
  expect(card.article.querySelector('.finding-feedback-composer')!.hidden).toBe(true);
});

it('reports a text that changed under an Apply and applies nothing a second time', async () => {
  const backend = service();
  backend.seed(1, () => ({ kind: 'revision', answer: '示例回复', observation: '可保留。', replacement: '示例替换乙' }));
  const card = mount(backend);
  await card.open();
  backend.record.stale = true;
  card.one('apply').click();
  await flush();
  expect(adoptions).toEqual([false]);
  expect(backend.calls.adopt).toHaveLength(1);
  expect(card.one('stale').textContent).toBe(FEEDBACK_STALE);
  expect(card.all('apply')).toEqual([]);
  await flush();
  expect(backend.calls.adopt).toHaveLength(1);
});

it('shows a version of a 批注 for comparison only', async () => {
  const backend = service();
  backend.seed(1, () => ({ kind: 'revision', answer: '示例回复', observation: '可保留。', replacement: null }));
  const card = mount(backend, { ...SUGGESTION, output: 'annotation', replacement: null });
  await card.open();
  expect(card.one('not-applicable').textContent).toBe(FEEDBACK_ANNOTATION_ONLY);
  expect(card.all('apply')).toEqual([]);
});

it('remembers the exact reply or 修正 at the editor\'s press, and a repeated press records nothing more', async () => {
  const backend = service();
  backend.seed(2, (index) => index === 0 ? { kind: 'explanation', answer: '示例回复一' } : { kind: 'revision', answer: '示例回复二', observation: '可保留。', replacement: '示例替换乙' });
  const card = mount(backend);
  await card.open();
  expect(card.all('remember').map((control) => control.textContent)).toEqual([FEEDBACK_REMEMBER, FEEDBACK_REMEMBER]);
  expect(backend.calls.remember).toEqual([]);

  card.all('remember')[1]!.focus();
  card.all('remember')[1]!.click();
  await flush();
  expect(backend.calls.remember).toEqual([{ ...ID, target: { kind: 'revision', revisionId: 'revision-1' } }]);
  expect(card.all('remember').map((control) => [control.textContent, control.getAttribute('aria-pressed')])).toEqual([[FEEDBACK_REMEMBER, 'false'], [FEEDBACK_REMEMBERED, 'true']]);
  expect(miniDocument.activeElement).toBe(card.all('remember')[1]);
  expect(statuses.at(-1)).toEqual({ message: FEEDBACK_REMEMBERED, tone: 'success' });

  // The same press again: the same words, the same single target.
  card.all('remember')[1]!.click();
  await flush();
  expect(backend.calls.remember).toHaveLength(2);
  expect(backend.calls.remember[1]).toEqual(backend.calls.remember[0]);
  expect(card.all('remember').map((control) => control.textContent)).toEqual([FEEDBACK_REMEMBER, FEEDBACK_REMEMBERED]);
  expect(statuses.at(-1)).toEqual({ message: FEEDBACK_REMEMBERED, tone: 'success' });

  // The explanation instead names its own turn.
  card.all('remember')[0]!.click();
  await flush();
  expect(backend.calls.remember[2]).toEqual({ ...ID, target: { kind: 'turn', turnId: 'turn-1' } });
  expect(card.all('remember').map((control) => control.textContent)).toEqual([FEEDBACK_REMEMBERED, FEEDBACK_REMEMBER]);
});

it('says in one sentence why 记为长期偏好 is unavailable and asks the service nothing', async () => {
  const backend = service();
  backend.seed(3);
  backend.record.rememberUnavailable = '本书已排除学习。';
  const card = mount(backend);
  await card.open();
  expect(card.all('remember')).toHaveLength(1);
  expect(card.one('remember').disabled).toBe(true);
  expect(card.one('remember-reason').textContent).toBe('本书已排除学习。');
  expect(card.one('remember').getAttribute('aria-describedby')).toBe(card.one('remember-reason').id);
  card.one('remember').click();
  await flush();
  expect(backend.calls.remember).toEqual([]);
  // With no control in it, the record itself is the Tab stop a keyboard scrolls.
  expect(card.one('history').tabIndex).toBe(0);
  // The reason takes nothing else away: the dialogue goes on.
  expect(card.article.querySelector('.finding-feedback-composer')!.hidden).toBe(false);
});

it('keeps the region, its words and its focus when the card is drawn again', async () => {
  const backend = service();
  backend.seed(2);
  const card = mount(backend);
  await card.open();
  const region = card.one('region');
  const field = card.one('field');
  field.value = '未发出的话';
  field.dispatchEvent({ type: 'input' });
  field.focus();
  field.setSelectionRange(2, 3);
  const reads = backend.calls.inspect.length;
  card.redraw();
  await flush();
  expect(card.one('region')).toBe(region);
  expect(card.one('field')).toBe(field);
  expect(field.value).toBe('未发出的话');
  expect(miniDocument.activeElement).toBe(field);
  expect(card.one('toggle').getAttribute('aria-expanded')).toBe('true');
  // A repaint alone reads nothing again.
  expect(backend.calls.inspect).toHaveLength(reads);
});

it('carries an awaited reply and the unsent words across the destination being left and entered again', async () => {
  const backend = service();
  const card = mount(backend);
  await card.open();
  await card.say('请说明依据。');
  card.surface.destroy();
  // 回到原文 and back: a new drawing of the same finding still awaits the one send, and sends nothing itself.
  const again = mount(backend);
  await flush();
  expect(again.one('region').hidden).toBe(false);
  expect(again.one('field').value).toBe('请说明依据。');
  expect(again.one('status').textContent).toBe(FEEDBACK_WAITING);
  again.one('send').click();
  expect(backend.calls.followUp).toHaveLength(1);
  backend.answer({ kind: 'explanation', answer: '示例回复' });
  await flush();
  expect(again.turns()).toHaveLength(1);
  expect(again.one('field').value).toBe('');
  expect(backend.calls.followUp).toHaveLength(1);
});

it('marks only what differs between two versions', () => {
  expect(comparedWords('示例替换甲', '示例替换乙')).toEqual({ before: [['示例替换', false], ['甲', true]], after: [['示例替换', false], ['乙', true]] });
  expect(comparedWords('相同', '相同')).toEqual({ before: [['相同', false]], after: [['相同', false]] });
  expect(comparedWords('', '新增')).toEqual({ before: [], after: [['新增', true]] });
});

it('opens again on the record as it now reads: an earlier refusal is not said twice, and the words wait', async () => {
  const backend = service();
  const card = mount(backend);
  await card.open();
  await card.say('示例追问');
  backend.fail('示例拒绝。');
  await flush();
  expect(card.one('status').textContent).toBe('示例拒绝。');
  card.one('close').click();
  await card.open();
  expect(card.one('status').hidden).toBe(true);
  expect(card.one('status').textContent).toBe('');
  expect(card.one('field').value).toBe('示例追问');
  // Opening is a read: the refused send is not made again.
  expect(backend.calls.followUp).toHaveLength(1);
});

it('says an undone Apply of 原建议 can be made again from the card, and offers neither feedback nor Apply itself', async () => {
  const backend = service();
  backend.seed(1);
  // The card's own 接受并应用 was pressed and then undone: the card is pending again, and the adoption stands.
  backend.record.adoption = { ...ID, revisionId: null, effectId: 'effect-0', recordedAt: '2026-12-13T00:00:02.000Z' };
  const card = mount(backend);
  await card.open();
  expect(card.one('adopted').textContent).toBe(feedbackAdoptedLine('原建议'));
  expect(card.one('adoption-undone').textContent).toBe(FEEDBACK_ORIGINAL_UNDONE);
  expect(card.all('apply')).toEqual([]);
  expect(card.all('resend')).toEqual([]);
  expect(card.article.querySelector('.finding-feedback-composer')!.hidden).toBe(true);
});

// The service's fact (`originalApplyBlockedByRevision`): the passage adopted a 修正 once, so nothing more is sent or applied from this
// finding — also when the finding is a later one on the same mark, with a record but no adoption of its own.
const BLOCKED: FeedbackFinding = { ...SUGGESTION, originalApplyBlockedByRevision: true };

it('reads the fact wherever a projection carries it, and nothing where it is absent', () => {
  expect(originalApplyBlock(BLOCKED)).toBe(FEEDBACK_ORIGINAL_APPLY_BLOCKED);
  expect(originalApplyBlock(SUGGESTION)).toBeNull();
  expect(originalApplyBlock({})).toBeNull();
});

it('takes no new feedback and offers no Apply on a blocked passage with no adoption of its own, and keeps the record to read', async () => {
  const backend = service();
  backend.seed(2, (index) => index === 0 ? { kind: 'explanation', answer: '示例回复一' } : { kind: 'revision', answer: '示例回复二', observation: '可保留。', replacement: '示例替换乙' });
  const card = mount(backend, BLOCKED);
  // Before it is ever opened the entry already names a record, not an invitation.
  expect(card.one('toggle').textContent).toBe(FEEDBACK_ENTRY_SETTLED);
  await card.open();
  expect(card.one('passage-blocked').textContent).toBe(FEEDBACK_PASSAGE_BLOCKED);
  expect(card.all('adopted')).toEqual([]);
  expect(card.all('settled')).toEqual([]);
  expect(card.turns().length).toBe(2);
  expect(card.version('revision-1')).not.toBeNull();
  expect(card.all('apply')).toEqual([]);
  expect(card.all('resend')).toEqual([]);
  expect(card.article.querySelector('.finding-feedback-composer')!.hidden).toBe(true);
  // A press that reaches the field anyway sends nothing.
  await card.say('示例追问');
  expect(backend.calls.followUp).toEqual([]);
  expect(backend.calls.adopt).toEqual([]);
  expectNoTechnicalText(card.one('region'));
});

it('does not point at the card\'s 接受并应用 for an undone 原建议 once the passage is blocked', async () => {
  const backend = service();
  backend.seed(1);
  backend.record.adoption = { ...ID, revisionId: null, effectId: 'effect-0', recordedAt: '2026-12-13T00:00:02.000Z' };
  const card = mount(backend, BLOCKED);
  await card.open();
  expect(card.one('adopted').textContent).toBe(feedbackAdoptedLine('原建议'));
  expect(card.one('adoption-undone').textContent).toBe(FEEDBACK_PASSAGE_BLOCKED);
  expect(card.all('passage-blocked')).toEqual([]);
  expect(card.all('apply')).toEqual([]);
});

it('reads as a record alone once an adopted 修正 was undone: every exchange and version, which one was applied, no field, Apply or resend', async () => {
  const backend = service();
  // The Journey's own record in small: explanations, 修正 1 of 原建议, 修正 2 of 修正 1, and one send never answered.
  backend.seed(4, (index) => index === 1 ? { kind: 'revision', answer: '示例回复二', observation: '可保留。', replacement: '示例替换乙' }
    : index === 2 ? { kind: 'revision', answer: '示例回复三', observation: '可保留。', replacement: '示例替换丙' } : index === 3 ? { kind: 'unknown' } : { kind: 'explanation', answer: '示例回复一' });
  backend.record.adoption = { ...ID, revisionId: 'revision-1', effectId: 'effect-0', recordedAt: '2026-12-13T00:00:02.000Z' };
  const card = mount(backend, BLOCKED);
  expect(card.one('toggle').textContent).toBe(FEEDBACK_ENTRY_SETTLED);
  await card.open();
  const notes = card.article.querySelectorAll('.finding-feedback-note').map((node) => [node.dataset['findingFeedback'], node.textContent]);
  expect(notes).toEqual([['adopted', '已采纳修正 1。不能再应用其他版本，记录保留。'], ['adoption-undone', '对修正 1 的这次应用后来已撤销。这条发现不再接收反馈，也不能再次应用。']]);
  expect(card.article.querySelectorAll('[data-feedback-version]').map((chip) => chip.textContent)).toEqual(['原建议', '修正 1 · 已采纳', '修正 2']);
  expect(card.turns().length).toBe(4);
  expect(card.all('apply')).toEqual([]);
  expect(card.all('resend')).toEqual([]);
  expect(card.article.querySelector('.finding-feedback-composer')!.hidden).toBe(true);
  expectNoTechnicalText(card.one('region'));
});
