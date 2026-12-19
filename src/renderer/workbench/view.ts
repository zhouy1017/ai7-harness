import { Component, h, render, type ComponentChildren, type VNode as PreactNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { signal, type ReadonlySignal } from '@preact/signals';
import { REVIEW_LEDGER_UNRECORDED_PREMISES, type ReviewLedgerAnchor, type ReviewLedgerJudgmentProjection } from '../../shared/protocol/review-ledger.js';
import { BOOK_BRIEF_SCALES, BOOK_BRIEF_STAGES, type BookBriefFields, type BookBriefScale } from '../../shared/protocol/book-brief.js';
import { serviceWords } from '../service-wording.js';
import { anchorWords, coverageOf, isUnderWay, otherMembers, type CoverageRow, type GapRow } from './facts.js';
import { FIRST_JUDGMENTS, judgmentKeys, type WorkbenchState, type WorkbenchStore } from './store.js';
import {
  BRIEF_FIELD_LIMITS, briefChangeWords, BUDGET_TIERS, commissionWords, DECISION_LABELS, DECISIONS, decisionWords, FEEDBACK_STEP_LABELS, judgmentPlace, ledgerNotice,
  LEFT_TO_YOU, personKey, personWords, progressWords, recommendsRework, restartReviewLabel, RESUME_ACTIONS, severityWords, signatureOf, STANDING_LABELS, UNDECIDED, unfinishedHeading,
} from './words.js';

/**
 * The Preact + Signals trial (§14.4): it draws `WorkbenchStore` in the workbench's own container and calls the store's methods. It
 * holds no task state, and every text field is uncontrolled, so no update rewrites what is being typed.
 */
export interface WorkbenchViewOptions {
  readonly store: WorkbenchStore;
  readonly root: HTMLElement;
  /** The existing model chooser, one native element both views show. */
  readonly chooser: HTMLElement;
  /** A part threw while drawing: the caller withdraws to the native view. */
  readonly failed: (error: unknown) => void;
}
export type MountWorkbenchView = (options: WorkbenchViewOptions) => { destroy(): void };

type VNode = PreactNode<any>;
interface Drawn { readonly store: WorkbenchStore; readonly state: WorkbenchState }

/** An uncontrolled text field. A value that changed elsewhere is taken over only while the editor is not in the field. */
function Field(props: { name: string; label: string; value: string; rows?: number; limit?: number; placeholder?: string; hint?: string; commit(text: string): void; submit?: () => void }): VNode {
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = input.current!;
    if (element !== document.activeElement && element.value !== props.value) element.value = props.value;
  }, [props.value]);
  const take = (event: Event): void => props.commit((event.currentTarget as HTMLTextAreaElement).value);
  return h('label', { class: 'workbench-field' }, h('span', null, props.label),
    h('textarea', {
      ref: input, rows: props.rows ?? 1, ...(props.limit === undefined ? {} : { maxLength: props.limit }), placeholder: props.placeholder, 'data-workbench-field': props.name,
      onInput: (event: Event) => { if ((event as InputEvent).isComposing !== true) take(event); },
      // Lower case: no element has an `oncompositionend` property, and Preact would otherwise listen for a name no browser sends.
      oncompositionend: take,
      onKeyDown: (event: KeyboardEvent) => {
        if (props.submit === undefined || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        props.submit();
      },
    }),
    props.hint === undefined ? null : h('small', null, props.hint));
}

const Note = (props: { children?: ComponentChildren }): VNode => h('p', { class: 'workbench-note' }, props.children);
const Problem = (props: { text: string | null | undefined }): VNode | null =>
  props.text == null ? null : h('p', { class: 'workbench-note workbench-problem', role: 'alert' }, props.text);
const Title = (props: { text: string }): VNode => h('h3', { class: 'workbench-title', tabIndex: -1, 'data-workbench-title': '' }, props.text);
const Row = (props: { children?: ComponentChildren; label?: string }): VNode =>
  h('div', { class: 'workbench-row', ...(props.label === undefined ? {} : { role: 'group', 'aria-label': props.label }) }, props.children);

/** `action` is `<family>:<name>` and becomes `data-<family>="<name>"`, the mark tests and scenes find a control by. */
function Button(props: { action: string; label: string; tone?: 'primary' | 'secondary' | 'quiet'; disabled?: boolean; pressed?: boolean; title?: string; press(): void }): VNode {
  const [family, name] = props.action.split(':') as [string, string];
  return h('button', { type: 'button', class: `btn ${props.tone ?? 'secondary'}`, disabled: props.disabled === true, title: props.title,
    ...(props.pressed === undefined ? {} : { 'aria-pressed': String(props.pressed) as 'true' | 'false' }), [`data-${family}`]: name, onClick: props.press }, props.label);
}

const Section = (props: { title: string; name: string; children?: ComponentChildren }): VNode =>
  h('section', { class: 'workbench-section', 'data-commission-part': props.name }, h('h4', null, props.title), props.children);

// ---- 委托 -------------------------------------------------------------------------------------------------------------

function Brief({ store, state, notices }: Drawn & { notices: ReadonlyArray<string> }): VNode {
  const { brief } = state;
  if (brief === null) return h(Note, null, store.hasBrief ? '正在读取本书编辑简报…' : '这一版还不能在这里填写简报，这次不带入任何尺度。');
  const saved = brief.view.fields, fields = brief.edited ?? saved, now = (): BookBriefFields => store.get().brief?.edited ?? saved;
  const text = (name: keyof typeof BRIEF_FIELD_LIMITS, label: string, value: string | null, placeholder: string, change: (line: string) => Partial<BookBriefFields>, rows = 1): VNode =>
    h(Field, { name, label, value: value ?? '', rows, placeholder, limit: BRIEF_FIELD_LIMITS[name], commit: (line) => { if (line !== (value ?? '')) store.editBrief(change(line)); } });
  return h('div', { class: 'workbench-brief' },
    h(Note, null, '五项都可以不填，不填按「未定」处理。'),
    text('genre', '作品体裁', fields.genre, UNDECIDED, (line) => ({ genre: line })),
    text('background', '年代与语体尺度', fields.period.background, '时代背景，未定', (line) => ({ period: { ...now().period, background: line } })),
    h('fieldset', { class: 'workbench-choices' }, h('legend', null, '规范到什么程度'), [null, ...Object.keys(BOOK_BRIEF_SCALES) as BookBriefScale[]].map((scale) => h('label', { key: scale ?? '' },
      h('input', { type: 'radio', name: 'workbench-scale', value: scale ?? '', checked: fields.period.scale === scale, onChange: () => store.editBrief({ period: { ...now().period, scale } }) }), scale === null ? UNDECIDED : BOOK_BRIEF_SCALES[scale]))),
    text('protectedStyle', '作者风格禁区', fields.protectedStyle, '例如：保留方言对白与有意断句', (line) => ({ protectedStyle: line }), 2),
    h('label', { class: 'workbench-field' }, h('span', null, '当前阶段'), h('select', { 'data-workbench-field': 'stage', value: fields.stage ?? '',
      onChange: (event: Event) => store.editBrief({ stage: ((event.currentTarget as HTMLSelectElement).value || null) as BookBriefFields['stage'] }) },
    h('option', { value: '' }, UNDECIDED), Object.entries(BOOK_BRIEF_STAGES).map(([value, label]) => h('option', { key: value, value }, label))), h('small', null, '只作工作背景，不会少做检查。')),
    brief.view.offeredPeople.length === 0 ? null : h('fieldset', { class: 'workbench-choices' }, h('legend', null, '关联作者与责编'), brief.view.offeredPeople.map((person) => h('label', { key: personKey(person) },
      h('input', { type: 'checkbox', value: personKey(person), checked: fields.people.some((entry) => personKey(entry) === personKey(person)), onChange: (event: Event) => {
        const others = now().people.filter((entry) => personKey(entry) !== personKey(person));
        store.editBrief({ people: (event.currentTarget as HTMLInputElement).checked ? [...others, signatureOf(person)] : others });
      } }), personWords(person)))),
    brief.edited === null ? null : h(Row, null, h('span', { class: 'workbench-note', 'data-brief-change': '' }, briefChangeWords(saved, brief.edited)),
      h(Button, { action: 'brief-action:save', label: brief.saving ? '正在保存…' : '保存到书本档案', tone: 'quiet', disabled: brief.saving, press: () => void store.saveBrief() })),
    notices.map((line) => h(Note, { key: line }, line)),
    h(Problem, { text: brief.problem }));
}

function Commission({ store, state, chooser }: Drawn & { chooser: HTMLElement }): VNode {
  const words = commissionWords(state);
  const host = useRef<HTMLDivElement>(null);
  const shown = words !== null;
  useLayoutEffect(() => { if (host.current !== null && chooser.parentElement !== host.current) host.current.append(chooser); }, [shown, chooser]);
  const { plan, commission } = state;
  if (words === null) return h('section', { class: 'workbench-surface', 'data-workbench-surface': 'commission' }, h(Title, { text: '全面审阅' }), h(Note, null, state.readProblem ?? '正在读取这份稿件…'));
  const reimport = h(Button, { action: 'commission-action:reimport', label: '重新导入…', tone: 'quiet', press: () => store.host.reimport() });
  return h('section', { class: 'workbench-surface', 'data-workbench-surface': 'commission', 'aria-busy': commission.launching ? 'true' : 'false' },
    h(Title, { text: '全面审阅' }),
    h(Section, { title: '稿件', name: 'manuscript' }, h('p', null, `${words.manuscript}，${words.structure}`),
      words.previous ? h(Note, null, words.previous) : null,
      plan?.state !== 'needs-confirmation' ? null : h('div', null, h(Note, null, plan.message),
        h(Row, null, h(Button, { action: 'commission-action:confirm-continuous', label: '确认没有章名', press: () => void store.confirmWithoutChapters() }), reimport)),
      plan?.state !== 'blocked' ? null : h('div', null,
        h('ul', { class: 'workbench-problems' }, plan.problems.map((problem, index) => h('li', { key: index, 'data-import-problem': problem.blockId ?? '' }, h('span', null, problem.message),
          problem.blockId === null ? null : h(Button, { action: 'commission-action:locate', label: '到这一处', tone: 'quiet', press: () => void store.host.jump(problem.blockId!) })))),
        h(Row, null, h(Button, { action: 'commission-action:outline', label: '看目录', press: () => store.host.openOutline() }), reimport))),
    h(Section, { title: '本书编辑简报', name: 'brief' }, h(Brief, { store, state, notices: words.brief })),
    h(Section, { title: '工作提醒', name: 'note' }, h(Field, { name: 'note', label: '给自己留一句', value: store.draft('note'), rows: 2,
      hint: '只留在这台电脑上，不随审阅发出，也不会少做检查。', commit: (value) => store.setDraft('note', value) })),
    plan?.state !== 'ready' ? null : h(Section, { title: '必查项', name: 'checks' },
      h('ul', { class: 'workbench-checks' }, plan.checks.map((check) => h('li', { key: check.checkId, 'data-required-check': check.checkId }, check.label, check.unavailable === null ? null : h('small', null, serviceWords(check.unavailable))))),
      plan.readThrough ? null : h(Note, null, '这一版还没有按章通读。做完以上检查，也只能说完成了这几项。')),
    h(Section, { title: '会读什么，发往哪里', name: 'reads' }, words.reads.map((line) => h('p', { key: line }, line)), h('p', { 'data-commission-sends': '' }, words.sends),
      h('div', { ref: host, class: 'workbench-chooser' })),
    h(Section, { title: '用量', name: 'budget' }, words.usage.map((line) => h('p', { key: line }, line)),
      h('label', { class: 'workbench-field' }, h('span', null, '每项检查最多用到'), h('select', {
        'data-workbench-field': 'budget', 'aria-label': '每项检查最多用到', value: commission.maxTotalTokens === null ? '' : String(commission.maxTotalTokens),
        onChange: (event: Event) => { const value = (event.currentTarget as HTMLSelectElement).value; store.setBudget(value === '' ? null : Number(value)); },
      }, BUDGET_TIERS.map(([value, label]) => h('option', { key: value, value }, label))), h('small', null, '到了上限就停下，已经完成的会保留。'))),
    h('footer', { class: 'workbench-footer' },
      h(Problem, { text: commission.problem }),
      words.refusal === null ? null : h('p', { class: 'workbench-note', 'data-commission-refusal': '' }, words.refusal),
      h(Row, null,
        h(Button, { action: 'commission-action:start', label: words.start, tone: 'primary', disabled: commission.launching || words.refusal !== null, press: () => void store.start() }),
        !words.planAgain ? null : h(Button, { action: 'commission-action:preview', label: '重新看计划', press: () => void store.planAgain() }),
        !words.localFirst ? null : h(Button, { action: 'commission-action:local-first', label: '先做本地检查', disabled: commission.launching, title: '只在这台电脑上检查标点、数字和词表，不发送稿件', press: () => void store.startLocalCheck() }),
        plan?.state === 'ready' && plan.checks.some((check) => check.unavailable !== null) ? h(Button, { action: 'commission-action:settings', label: '去设置', tone: 'quiet', press: () => store.host.openSettings() }) : null)));
}

// ---- 进度与缺口 ----------------------------------------------------------------------------------------------------------

const Coverage = (props: { rows: ReadonlyArray<CoverageRow> }): VNode => h('ul', { class: 'workbench-coverage' }, props.rows.map((row) => h('li', { key: row.checkId, 'data-check': row.checkId, 'data-check-state': row.state },
  h('span', { class: 'workbench-state-mark', 'aria-hidden': 'true' }), h('span', { class: 'workbench-coverage-label' }, row.label), h('span', { class: 'workbench-coverage-state' }, row.stateLabel),
  row.detail === null ? null : h('small', null, row.detail))));

function Gap({ store, state, gap }: Drawn & { gap: GapRow }): VNode {
  const label = RESUME_ACTIONS[gap.resume], continues = gap.resume === 'continue-run';
  const press = (): void => {
    if (continues) void store.continueRun();
    else if (gap.resume === 'reconcile-first') store.host.openRun(state.full!.reviewRunId);
    else store.show('tasks', 'commission');
  };
  return h('li', { 'data-workbench-gap': gap.key, 'data-gap-resume': gap.resume }, h('strong', null, gap.chapters.length > 0 ? `${gap.label}：${gap.chapters.join('、')}` : gap.label), h('span', null, gap.detail), h('small', null, gap.resumeLabel),
    label === null ? null : h(Button, { action: `gap-action:${gap.resume}`, label: continues && state.continuing ? '正在继续…' : label, tone: 'quiet', disabled: continues && (state.continuing || !state.full!.canContinue), press }));
}

function Progress({ store, state }: Drawn): VNode {
  const { full, ledger } = state;
  const again = (label: string): VNode => h(Button, { action: 'progress-action:commission', label, tone: 'quiet', press: () => store.show('tasks', 'commission') });
  if (full === null) return h('section', { class: 'workbench-surface', 'data-workbench-surface': 'progress' }, h(Title, { text: '审阅进度' }), h(Note, null, progressWords(state)), h(Row, null, again('全面审阅')));
  const view = coverageOf(full, ledger, state.plan), note = store.draft('note').trim();
  return h('section', { class: 'workbench-surface', 'data-workbench-surface': 'progress' },
    h(Title, { text: '审阅进度' }),
    h('p', { 'data-progress-state': full.state }, progressWords(state, view)),
    h(Problem, { text: state.readProblem }),
    note === '' ? null : h(Note, null, `提醒：${note}`),
    h('h4', null, '扫描'), h(Coverage, { rows: view.scans }),
    h('h4', null, '通读'), h(Coverage, { rows: view.reading }),
    view.gaps.length === 0 ? null : h('div', null, h('h4', null, unfinishedHeading()), h('ul', { class: 'workbench-gaps' }, view.gaps.map((gap) => h(Gap, { key: gap.key, store, state, gap })))),
    ledger === null ? null : ledger.delivery.disclosures.map((line) => h(Note, { key: line }, line)),
    h('h4', null, '我的处理'), h('p', { 'data-editor-progress': '' }, `已处理 ${view.handled.done}/${view.handled.total} 条`),
    h(Row, null, h(Button, { action: 'progress-action:open-run', label: '看这次任务', tone: 'quiet', press: () => store.host.openRun(full.reviewRunId) }), isUnderWay(full) ? null : again(restartReviewLabel())));
}

// ---- 判断 -------------------------------------------------------------------------------------------------------------

function Anchor({ store, anchor, name }: { store: WorkbenchStore; anchor: ReviewLedgerAnchor | null; name: string }): VNode {
  const words = anchorWords(anchor), blockId = anchor?.blockId ?? null;
  return h('div', { class: 'workbench-anchor', 'data-anchor': name, 'data-anchor-kind': words.kind },
    words.text === null ? null : h(words.kind === 'quotation' ? 'blockquote' : 'p', null, words.text), words.note === null ? null : h('small', null, words.note),
    blockId === null ? null : h(Button, { action: 'judgment-action:locate', label: words.kind === 'context' ? '看上下文' : words.kind === 'candidates' ? '到稿件中选定' : '回原处', tone: 'quiet', press: () => void store.host.jump(blockId) }));
}

function Feedback({ store, state, judgment }: Drawn & { judgment: ReviewLedgerJudgmentProjection }): VNode {
  const id = judgment.judgmentId, key = `feedback:${id}`, feedback = state.feedback[id], answer = feedback?.answer ?? null, offer = feedback?.offer ?? null;
  const step = answer === null ? null : FEEDBACK_STEP_LABELS[answer.step];
  const follow = (): void => {
    const blockId = judgment.primaryAnchors.find((entry) => entry.blockId !== null)?.blockId ?? null;
    if (answer?.step === 'view-text' && blockId !== null) void store.host.jump(blockId);
    else if (answer?.step === 'view-gaps') store.show('tasks', 'progress');
    else if (answer?.step === 'keep-here') void store.decide(id, 'keep-here');
  };
  const recommended = recommendsRework(store.reworks(id));
  return h('div', { class: 'workbench-feedback' },
    h(Field, { name: key, label: '哪里不合适', value: store.draft(key), rows: 2, placeholder: '例如：别把悬念解释掉', hint: 'Ctrl+Enter 核对。先查这台电脑上的记录，不发送。',
      commit: (value) => store.setDraft(key, value), submit: () => void store.giveFeedback(id) }),
    h(Row, null, h(Button, { action: 'feedback-action:check', label: '核对', tone: 'quiet', press: () => void store.giveFeedback(id) })),
    answer === null ? null : h('div', { class: 'workbench-answer', role: 'status' }, h('p', { 'data-feedback-fact': '' }, answer.fact), step === null ? null : h(Button, { action: 'feedback-action:step', label: step, press: follow })),
    recommended ? null : h('p', { class: 'workbench-note', 'data-left-to-editor': '' }, LEFT_TO_YOU),
    offer === null ? null : h('div', { class: 'workbench-answer' }, h('p', { 'data-rework-offer': '' }, offer.statement), !offer.permitted ? null
      : h(Button, { action: 'feedback-action:rework', label: feedback!.sending ? '正在重新生成…' : recommended ? '按我说的再写一版' : '仍要再写一版', tone: recommended ? 'secondary' : 'quiet', disabled: feedback!.sending, press: () => void store.rework(id) })),
    h(Problem, { text: feedback?.problem }));
}

function JudgmentBody({ store, state, judgment }: Drawn & { judgment: ReviewLedgerJudgmentProjection }): VNode {
  const id = judgment.judgmentId, { counterexample } = judgment;
  const deciding = state.deciding?.id === id ? state.deciding : null, busy = deciding !== null && deciding.problem === null, locked = !store.canDecide() || busy;
  const other = state.side === 'counterexample' && counterexample !== null;
  return h('div', { class: 'workbench-judgment-body' },
    judgment.recheck.map((entry) => h(Note, { key: entry.detail }, `请复核：${entry.detail}${entry.recovery}`)),
    judgment.standingReason === null ? null : h(Note, null, judgment.standingReason),
    h(Row, { label: '依据与反例' }, h(Button, { action: 'judgment-side:primary', label: '主依据', tone: 'quiet', pressed: !other, press: () => store.showSide('primary') }),
      counterexample === null ? h('span', { class: 'workbench-note' }, '没有记录反例') : h(Button, { action: 'judgment-side:counterexample', label: '最强反例', tone: 'quiet', pressed: other, press: () => store.showSide('counterexample') })),
    other ? h('div', null, h('p', null, counterexample.statement), h(Anchor, { store, anchor: counterexample.anchor, name: 'counterexample' }))
      : judgment.primaryAnchors.length === 0 ? h(Anchor, { store, anchor: null, name: 'primary' }) : judgment.primaryAnchors.map((anchor, index) => h(Anchor, { key: index, store, anchor, name: 'primary' })),
    judgment.premises === null ? h(Note, null, `前提：${REVIEW_LEDGER_UNRECORDED_PREMISES}`) : judgment.premises.length === 0 ? null
      : h('details', null, h('summary', null, '前提'), h('ul', null, judgment.premises.map((premise, index) => h('li', { key: index }, premise.statement)))),
    judgment.risk === null ? null : h('p', null, h('strong', null, '不改会怎样：'), judgment.risk),
    h(Row, { label: '我的决定' }, DECISIONS.map((choice) => h(Button, { key: choice, action: `judgment-decision:${choice}`, label: DECISION_LABELS[choice], disabled: locked, pressed: judgment.decision?.choice === choice, press: () => void store.decide(id, choice) })),
      decisionWords(judgment) === null ? null : h(Button, { action: 'judgment-decision:withdraw', label: DECISION_LABELS.withdraw, tone: 'quiet', disabled: locked, press: () => void store.decide(id, 'withdraw') })),
    h(Note, null, busy ? '正在记录…' : '接受只记下决定，不改稿件。'),
    deciding?.problem == null ? null : h(Problem, { text: `${deciding.problem} 你刚才选的是「${DECISION_LABELS[deciding.choice]}」，还没有记录，请核对后再选。` }),
    h(Feedback, { store, state, judgment }));
}

function Judgment({ store, state, judgment }: Drawn & { judgment: ReviewLedgerJudgmentProjection }): VNode {
  const id = judgment.judgmentId, open = state.expandedId === id, decided = decisionWords(judgment), standing = STANDING_LABELS[judgment.standing];
  return h('article', { class: 'workbench-judgment', tabIndex: 0, 'data-judgment-id': id, 'data-expanded': String(open), 'data-decision': judgment.decision?.choice ?? '', 'aria-label': judgment.claim, onKeyDown: (event: KeyboardEvent) => judgmentKeys(store, id, event) },
    h('header', null, h('span', { class: 'workbench-severity' }, severityWords(judgment)), h('span', { class: 'workbench-place' }, judgmentPlace(judgment, state.ledger!)),
      standing === null ? null : h('span', { class: 'workbench-standing' }, standing), decided === null ? null : h('span', { class: 'workbench-decided' }, `已记录：${decided}`),
      h('button', { type: 'button', class: 'btn quiet', 'aria-expanded': open ? 'true' : 'false', 'data-judgment-action': 'toggle', onClick: () => store.toggle(id) }, open ? '收起' : '展开')),
    h('p', { class: 'workbench-claim' }, judgment.claim),
    open ? h(JudgmentBody, { store, state, judgment }) : null);
}

function Judgments({ store, state }: Drawn): VNode {
  const { ledger } = state;
  const byId = new Map(ledger?.judgments.map((judgment) => [judgment.judgmentId, judgment]));
  const all = state.order.flatMap((id) => byId.get(id) ?? []), first = state.showAll ? all : all.slice(0, FIRST_JUDGMENTS), notice = ledgerNotice(state), others = ledger === null ? 0 : otherMembers(ledger).length;
  return h('section', { class: 'workbench-surface', 'data-workbench-surface': 'judgments' },
    h(Title, { text: '重要判断' }),
    notice === null ? null : h('p', { class: 'workbench-note', 'data-ledger-notice': '' }, notice),
    ledger === null ? h(Note, null, '还没有可以决定的判断。') : all.length === 0 ? h(Note, null, '这一稿没有需要单独讨论的判断。') : null,
    state.arrived === 0 ? null : h('div', { class: 'workbench-row', role: 'status' }, h('span', null, `有 ${state.arrived} 条新判断`), h(Button, { action: 'judgments-action:take-arrived', label: '显示', tone: 'quiet', press: () => store.takeArrived() })),
    h('div', { class: 'workbench-judgments' }, first.map((judgment) => h(Judgment, { key: judgment.judgmentId, store, state, judgment }))),
    all.length === first.length ? null : h(Row, null, h(Button, { action: 'judgments-action:show-all', label: `再看其余 ${all.length - first.length} 条`, press: () => store.showEvery() })),
    h(Row, null, h(Button, { action: 'judgments-action:comments', label: others > 0 ? `看批注（另有 ${others} 条发现）` : '看批注', tone: 'quiet', press: () => store.host.openComments() })));
}

// ---- The container's one tree -------------------------------------------------------------------------------------------

function Workbench({ store, shown, chooser }: { store: WorkbenchStore; shown: ReadonlySignal<WorkbenchState>; chooser: HTMLElement }): VNode {
  const state = shown.value;
  if (state.panel === 'judgments') return h(Judgments, { store, state });
  return state.surface === 'commission' ? h(Commission, { store, state, chooser }) : h(Progress, { store, state });
}

class Boundary extends Component<{ failed(error: unknown): void; children?: ComponentChildren }, { broken: boolean }> {
  override state = { broken: false };
  override componentDidCatch(error: unknown): void { this.setState({ broken: true }); queueMicrotask(() => this.props.failed(error)); }
  override render(): ComponentChildren { return this.state.broken ? null : this.props.children; }
}

export const mountPreactView: MountWorkbenchView = ({ store, root, chooser, failed }) => {
  const shown = signal(store.get());
  const off = store.subscribe(() => { shown.value = store.get(); });
  render(h(Boundary, { failed }, h(Workbench, { store, shown, chooser })), root);
  return { destroy() { off(); render(null, root); } };
};
