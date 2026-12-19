import type { ReviewLedgerJudgmentProjection } from '../../shared/protocol/review-ledger.js';
import { BOOK_BRIEF_SCALES, BOOK_BRIEF_STAGES, type BookBriefFields } from '../../shared/protocol/book-brief.js';
import { serviceWords } from '../service-wording.js';
import { anchorWords, coverageOf } from './facts.js';
import { FIRST_JUDGMENTS, judgmentKeys } from './store.js';
import type { MountWorkbenchView } from './view.js';
import {
  BRIEF_FIELD_LIMITS, briefChangeWords, BUDGET_TIERS, commissionWords, DECISION_LABELS, DECISIONS, decisionWords, FEEDBACK_STEP_LABELS, judgmentPlace, ledgerNotice, LEFT_TO_YOU,
  personKey, personWords, progressWords, recommendsRework, restartReviewLabel, RESUME_ACTIONS, severityWords, signatureOf, UNDECIDED,
} from './words.js';

/**
 * The way back from the component trial (§14.4): the same store, the same commands and the same marks, drawn with the DOM alone. It
 * is plainer than the Preact view on purpose. A redraw keeps each text field's own element, so withdrawing loses no typed words.
 */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string | null, data: Readonly<Record<string, string>> = {}, className = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className !== '') node.className = className;
  for (const [key, value] of Object.entries(data)) node.setAttribute(`data-${key}`, value);
  return node;
}

export const mountNativeView: MountWorkbenchView = ({ store, root, chooser }) => {
  const fields = new Map<string, { label: HTMLLabelElement; input: HTMLTextAreaElement; commit: (text: string) => void }>();

  const button = (family: string, name: string, label: string, press: () => void, disabled = false, tone = 'secondary'): HTMLButtonElement => {
    const node = el('button', label, { [family]: name }, `btn ${tone}`);
    node.type = 'button'; node.disabled = disabled;
    node.addEventListener('click', press);
    return node;
  };
  const row = (...nodes: Array<HTMLElement | null>): HTMLElement => { const node = el('div', null, {}, 'workbench-row'); node.append(...nodes.filter((entry) => entry !== null)); return node; };
  const note = (text: string, alert = false): HTMLElement => { const node = el('p', text, {}, alert ? 'workbench-note workbench-problem' : 'workbench-note'); if (alert) node.setAttribute('role', 'alert'); return node; };
  /** One element per field for as long as this view stands; only a field the editor is not in takes another value. */
  const field = (name: string, label: string, value: string, commit: (text: string) => void): HTMLElement => {
    let kept = fields.get(name);
    if (kept === undefined) {
      const input = el('textarea', null, { 'workbench-field': name }), wrap = el('label', null, {}, 'workbench-field');
      input.rows = 2;
      const made = { label: wrap, input, commit };
      input.addEventListener('input', (event) => { if (!(event as InputEvent).isComposing) made.commit(input.value); });
      input.addEventListener('compositionend', () => made.commit(input.value));
      wrap.append(el('span', label), input);
      fields.set(name, made);
      kept = made;
      input.value = value;
    }
    kept.commit = commit;
    if (kept.input !== document.activeElement && kept.input.value !== value) kept.input.value = value;
    return kept.label;
  };

  const brief = (): HTMLElement[] => {
    const held = store.get().brief;
    if (held === null) return [note(store.hasBrief ? '正在读取本书编辑简报…' : '这一版还不能在这里填写简报，这次不带入任何尺度。')];
    const saved = held.view.fields, shown = held.edited ?? saved, now = (): BookBriefFields => store.get().brief?.edited ?? saved;
    const text = (name: keyof typeof BRIEF_FIELD_LIMITS, label: string, value: string | null, change: (line: string) => Partial<BookBriefFields>): HTMLElement => {
      const wrap = field(name, label, value ?? '', (line) => store.editBrief(change(line)));
      wrap.querySelector('textarea')!.maxLength = BRIEF_FIELD_LIMITS[name];
      return wrap;
    };
    const choice = (name: string, label: string, options: Readonly<Record<string, string>>, value: string | null, change: (next: string | null) => void): HTMLElement => {
      const select = el('select', null, { 'workbench-field': name });
      select.setAttribute('aria-label', label);
      for (const [key, words] of [['', UNDECIDED], ...Object.entries(options)] as const) { const option = el('option', words); option.value = key; select.append(option); }
      select.value = value ?? '';
      select.addEventListener('change', () => change(select.value || null));
      return select;
    };
    const people = held.view.offeredPeople.map((person) => {
      const label = el('label'), box = el('input'); box.type = 'checkbox'; box.value = personKey(person); box.checked = shown.people.some((entry) => personKey(entry) === personKey(person));
      box.addEventListener('change', () => { const others = now().people.filter((entry) => personKey(entry) !== personKey(person)); store.editBrief({ people: box.checked ? [...others, signatureOf(person)] : others }); });
      label.append(box, personWords(person)); return label;
    });
    return [text('genre', '作品体裁', shown.genre, (line) => ({ genre: line })), text('background', '年代与语体尺度', shown.period.background, (line) => ({ period: { ...now().period, background: line } })),
      choice('scale', '规范到什么程度', BOOK_BRIEF_SCALES, shown.period.scale, (scale) => store.editBrief({ period: { ...now().period, scale: scale as BookBriefFields['period']['scale'] } })),
      text('protectedStyle', '作者风格禁区', shown.protectedStyle, (line) => ({ protectedStyle: line })), choice('stage', '当前阶段', BOOK_BRIEF_STAGES, shown.stage, (stage) => store.editBrief({ stage: stage as BookBriefFields['stage'] })), ...people,
      ...(held.edited === null ? [] : [row(el('span', briefChangeWords(saved, held.edited), { 'brief-change': '' }, 'workbench-note'), button('brief-action', 'save', '保存到书本档案', () => void store.saveBrief(), held.saving, 'quiet'))]), ...(held.problem === null ? [] : [note(held.problem, true)])];
  };

  const commission = (): HTMLElement[] => {
    const state = store.get(), words = commissionWords(state), { plan } = state;
    if (words === null) return [note(state.readProblem ?? '正在读取这份稿件…')];
    const reimport = (): HTMLElement => button('commission-action', 'reimport', '重新导入…', () => store.host.reimport(), false, 'quiet');
    const budget = el('select', null, { 'workbench-field': 'budget' }); budget.setAttribute('aria-label', '每项检查最多用到');
    for (const [value, label] of BUDGET_TIERS) { const option = el('option', label); option.value = value; budget.append(option); }
    budget.value = state.commission.maxTotalTokens === null ? '' : String(state.commission.maxTotalTokens);
    budget.addEventListener('change', () => store.setBudget(budget.value === '' ? null : Number(budget.value)));
    return [el('p', `${words.manuscript}，${words.structure}`),
      ...(words.previous ? [note(words.previous)] : []),
      ...(plan?.state === 'needs-confirmation' ? [note(plan.message), row(button('commission-action', 'confirm-continuous', '确认没有章名', () => void store.confirmWithoutChapters()), reimport())] : []),
      ...(plan?.state === 'blocked' ? [...plan.problems.map((problem) => row(note(problem.message), problem.blockId === null ? null : button('commission-action', 'locate', '到这一处', () => void store.host.jump(problem.blockId!)))), row(reimport())] : []),
      el('h4', '本书编辑简报'), ...brief(), ...words.brief.map((line) => note(line)), field('note', '给自己留一句', store.draft('note'), (value) => store.setDraft('note', value)),
      ...(plan?.state === 'ready' ? [el('h4', '必查项'), ...plan.checks.map((check) => el('p', check.unavailable === null ? check.label : `${check.label}：${serviceWords(check.unavailable)}`, { 'required-check': check.checkId }))] : []),
      el('h4', '会读什么，发往哪里'), ...words.reads.map((line) => el('p', line)), el('p', words.sends, { 'commission-sends': '' }), chooser, ...words.usage.map((line) => el('p', line)), budget,
      ...(state.commission.problem === null ? [] : [note(state.commission.problem, true)]), ...(words.refusal === null ? [] : [el('p', words.refusal, { 'commission-refusal': '' }, 'workbench-note')]),
      row(button('commission-action', 'start', words.start, () => void store.start(), state.commission.launching || words.refusal !== null, 'primary'),
        words.planAgain ? button('commission-action', 'preview', '重新看计划', () => void store.planAgain()) : null,
        words.localFirst ? button('commission-action', 'local-first', '先做本地检查', () => void store.startLocalCheck(), state.commission.launching) : null)];
  };

  const progress = (): HTMLElement[] => {
    const state = store.get(), { full, ledger } = state;
    const again = (): HTMLElement => button('progress-action', 'commission', full === null ? '全面审阅' : restartReviewLabel(), () => store.show('tasks', 'commission'), false, 'quiet');
    if (full === null) return [note(progressWords(state)), row(again())];
    const view = coverageOf(full, ledger, state.plan);
    return [el('p', progressWords(state, view), { 'progress-state': full.state }), ...(state.readProblem === null ? [] : [note(state.readProblem, true)]),
      ...[...view.scans, ...view.reading].map((entry) => el('p', `${entry.label}：${entry.stateLabel}${entry.detail === null ? '' : `，${entry.detail}`}`, { check: entry.checkId, 'check-state': entry.state })),
      ...view.gaps.map((gap) => {
        const label = RESUME_ACTIONS[gap.resume], node = el('div', null, { 'workbench-gap': gap.key, 'gap-resume': gap.resume });
        node.append(el('p', `${gap.label}：${gap.detail}。${gap.resumeLabel}`));
        if (label !== null) node.append(button('gap-action', gap.resume, label, () => { if (gap.resume === 'continue-run') void store.continueRun(); else if (gap.resume === 'reconcile-first') store.host.openRun(full.reviewRunId); else store.show('tasks', 'commission'); },
          gap.resume === 'continue-run' && (state.continuing || !full.canContinue)));
        return node;
      }),
      el('p', `已处理 ${view.handled.done}/${view.handled.total} 条`, { 'editor-progress': '' }), row(button('progress-action', 'open-run', '看这次任务', () => store.host.openRun(full.reviewRunId), false, 'quiet'), again())];
  };

  const body = (judgment: ReviewLedgerJudgmentProjection): HTMLElement[] => {
    const id = judgment.judgmentId, state = store.get(), deciding = state.deciding?.id === id ? state.deciding : null, locked = !store.canDecide() || deciding !== null && deciding.problem === null;
    const places = [...judgment.primaryAnchors.map((anchor) => ['primary', anchor, null] as const), ...(judgment.counterexample === null ? [] : [['counterexample', judgment.counterexample.anchor, judgment.counterexample.statement] as const])];
    const feedback = state.feedback[id], step = feedback?.answer == null ? null : FEEDBACK_STEP_LABELS[feedback.answer.step];
    return [...judgment.recheck.map((entry) => note(`请复核：${entry.detail}${entry.recovery}`)),
      ...places.map(([name, anchor, statement]) => {
        const words = anchorWords(anchor), node = el('div', null, { anchor: name, 'anchor-kind': words.kind }, 'workbench-anchor');
        node.append(el('strong', name === 'primary' ? '主依据' : '最强反例'));
        if (statement !== null) node.append(el('p', statement));
        if (words.text !== null) node.append(el(words.kind === 'quotation' ? 'blockquote' : 'p', words.text));
        if (words.note !== null) node.append(el('small', words.note));
        const blockId = anchor?.blockId ?? null;
        if (blockId !== null) node.append(button('judgment-action', 'locate', '回原处', () => void store.host.jump(blockId), false, 'quiet'));
        return node;
      }),
      ...(judgment.risk === null ? [] : [el('p', `不改会怎样：${judgment.risk}`)]),
      row(...DECISIONS.map((choice) => { const node = button('judgment-decision', choice, DECISION_LABELS[choice], () => void store.decide(id, choice), locked); node.setAttribute('aria-pressed', String(judgment.decision?.choice === choice)); return node; }),
        decisionWords(judgment) === null ? null : button('judgment-decision', 'withdraw', DECISION_LABELS.withdraw, () => void store.decide(id, 'withdraw'), locked, 'quiet')),
      note('接受只记下决定，不改稿件。'), ...(deciding?.problem == null ? [] : [note(`${deciding.problem} 你刚才选的是「${DECISION_LABELS[deciding.choice]}」，还没有记录，请核对后再选。`, true)]),
      field(`feedback:${id}`, '哪里不合适', store.draft(`feedback:${id}`), (value) => store.setDraft(`feedback:${id}`, value)), row(button('feedback-action', 'check', '核对', () => void store.giveFeedback(id), false, 'quiet')),
      ...(feedback?.answer == null ? [] : [el('p', step === null ? feedback.answer.fact : `${feedback.answer.fact}。可以：${step}`, { 'feedback-fact': '' })]),
      ...(recommendsRework(store.reworks(id)) ? [] : [el('p', LEFT_TO_YOU, { 'left-to-editor': '' }, 'workbench-note')]),
      ...(feedback?.offer == null ? [] : [el('p', feedback.offer.statement, { 'rework-offer': '' }), ...(feedback.offer.permitted ? [row(button('feedback-action', 'rework', '再写一版', () => void store.rework(id), feedback.sending))] : [])])];
  };

  const judgments = (): HTMLElement[] => {
    const state = store.get(), { ledger } = state, notice = ledgerNotice(state);
    const all = state.order.flatMap((id) => ledger?.judgments.find((entry) => entry.judgmentId === id) ?? []), list = state.showAll ? all : all.slice(0, FIRST_JUDGMENTS);
    return [...(notice === null ? [] : [el('p', notice, { 'ledger-notice': '' }, 'workbench-note')]), ...(list.length === 0 ? [note('还没有可以决定的判断。')] : []),
      ...(state.arrived === 0 ? [] : [row(note(`有 ${state.arrived} 条新判断`), button('judgments-action', 'take-arrived', '显示', () => store.takeArrived(), false, 'quiet'))]),
      ...list.map((judgment) => {
        const id = judgment.judgmentId, open = state.expandedId === id, node = el('article', null, { 'judgment-id': id, expanded: String(open), decision: judgment.decision?.choice ?? '' }, 'workbench-judgment'), decided = decisionWords(judgment);
        node.tabIndex = 0; node.setAttribute('aria-label', judgment.claim);
        node.addEventListener('keydown', (event) => judgmentKeys(store, id, event));
        node.append(el('p', `${severityWords(judgment)} · ${judgmentPlace(judgment, ledger!)}${decided === null ? '' : ` · 已记录：${decided}`}`), el('p', judgment.claim, {}, 'workbench-claim'), button('judgment-action', 'toggle', open ? '收起' : '展开', () => store.toggle(id), false, 'quiet'), ...(open ? body(judgment) : []));
        return node;
      }),
      ...(all.length === list.length ? [] : [row(button('judgments-action', 'show-all', `再看其余 ${all.length - list.length} 条`, () => store.showEvery()))]),
      row(button('judgments-action', 'comments', '看批注', () => store.host.openComments(), false, 'quiet'))];
  };

  const draw = (): void => {
    const state = store.get(), active = document.activeElement;
    const mark = active instanceof HTMLElement && root.contains(active) ? Object.entries(active.dataset)[0] : undefined;
    const name = state.panel === 'judgments' ? 'judgments' : state.surface;
    const section = el('section', null, { 'workbench-surface': name }, 'workbench-surface');
    const title = el('h3', { judgments: '重要判断', commission: '全面审阅', progress: '审阅进度' }[name], { 'workbench-title': '' }, 'workbench-title');
    title.tabIndex = -1;
    section.append(title, ...(name === 'judgments' ? judgments() : name === 'commission' ? commission() : progress()));
    root.replaceChildren(section);
    // Detaching an element takes its focus away: the control the editor was on, or its successor, has it again.
    if (mark !== undefined && active instanceof HTMLElement && (document.activeElement !== active || !active.isConnected)) {
      const name = mark[0].replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
      (active.isConnected ? active : root.querySelector<HTMLElement>(`[data-${name}="${CSS.escape(mark[1] ?? '')}"]`))?.focus();
    }
  };
  // Detaching a field the editor composes in would end the composition: the store holds arrivals then, and this view draws nothing.
  const off = store.subscribe(draw);
  draw();
  return { destroy() { off(); fields.clear(); root.replaceChildren(); } };
};
