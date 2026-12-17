import { technicalWords, technicalDisclosure, technicalLayerVisible } from './technical-layer.js';
import { holdWhilePressed } from './press-hold.js';
import { mountSkillInstall, readSkillInstallWish, type SkillInstallCard } from './skill-install.js';
import { mountSkillWorkbench, type SkillConversation } from './skill-conversation.js';
import { routeSkillRequest } from '../shared/skill-writing-request.js';
import { MODEL_SERVICE_SETUP_REQUIRED_REASON, type RendererApi, type GlobalAgentDialogueProjection, type GlobalAgentProcedure, type GlobalAgentProjection, type GlobalAgentRendererApi, type GlobalAgentScopeInput, type GlobalMemoryItem, type GlobalAgentSourceCandidate, type PrepareGlobalAgentTurnInput, type RecordLearningSupervisionInput } from '../shared/protocol.js';
import { globalAgentAnswerStatus, shellDestinationLabel } from './shell-labels.js';
import { serviceGoalWords } from './service-wording.js';
import { visibleQualityLearningTabs } from './quality-learning-labels.js';
import { localInstantLabel } from '../shared/report-wording.js';
import { CONFIGURED_RUNTIME_MODEL_LABELS } from '../shared/provider-configuration.generated.js';
import { MODEL_SERVICE_ROUTE_BINDINGS, modelServiceChannelOf } from '../shared/protocol/model-service.js';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}
function field(label: string, input: HTMLElement): HTMLLabelElement {
  const node = el('label');
  node.className = input instanceof HTMLInputElement && input.type === 'checkbox' ? 'global-agent-choice' : 'global-agent-field';
  if (input instanceof HTMLInputElement && input.type === 'checkbox') node.append(input, el('span', label));
  else node.append(el('span', label), input);
  return node;
}
function technical(...lines: string[]): HTMLDetailsElement {
  const details = el('details'); details.className = 'global-agent-technical';
  details.append(el('summary', '查看技术详情'), ...lines.map((line) => el('pre', line)));
  return technicalDisclosure(details);
}
function providerLabel(provider: { route: string; model: string }): string {
  const channel = modelServiceChannelOf(provider.route);
  const model = (CONFIGURED_RUNTIME_MODEL_LABELS as Readonly<Record<string, string>>)[`${provider.route}/${provider.model}`]
    ?? provider.model.split(/[-_/]/u).map((word) => /^(gpt|glm)$/iu.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
  return `${channel === null ? '模型服务' : MODEL_SERVICE_ROUTE_BINDINGS[channel].providerLabel} · ${model}`;
}
const TOOL_LABELS: Readonly<Record<string, string>> = {
  retrieve: '检索图书与审阅偏好', exact_fetch: '读取精确原文', read_procedure: '读取工序定义', propose_learning_supervision: '提出学习监督建议',
};
const EFFECT_LABELS = { guide: '引导方向', freeze: '冻结规则', correct: '纠正偏好' } as const;
function toolLabel(tool: string): string {
  return tool === 'propose_learning_supervision' ? technicalWords('提出学习监督建议', '整理审阅偏好建议') : TOOL_LABELS[tool] ?? '本机工具';
}
function toolResultSummary(tool: string, result: string | null): string {
  if (result === null) return '等待返回结果';
  try {
    const value = JSON.parse(result) as Record<string, unknown>;
    if (Array.isArray(value)) return `返回 ${value.length} 条结果`;
    const rows = value['candidates'] ?? value['results'];
    if (Array.isArray(rows)) return `返回 ${rows.length} 条结果`;
  } catch { /* The raw response remains available in technical details. */ }
  return tool === 'propose_learning_supervision' ? technicalWords('返回 1 条学习监督建议', '返回 1 条审阅偏好建议') : '返回 1 项结果';
}
/** The 审阅习惯总结 question (#1171): an ordinary scoped ask over the listed memory, so it is disclosed and sent like any other. */
const HABITS_QUESTION = '请总结本社的审阅习惯：每条习惯用一句话说明，并注明它依据的记忆或偏好版本；只依据本次列出的来源。';

/** The global destination has no Book route, selection capability, conversion or Apply action. */
export function mountGlobalAgent(options: {
  readonly api: GlobalAgentRendererApi;
  readonly setStatus: (message: string, tone?: 'busy' | 'success' | 'error') => void;
  readonly errorMessage: (error: unknown, fallback: string) => string;
  readonly openAudit: () => void;
  /** 去设置 › 模型服务: the key and the model are set there. */
  readonly openModelService: () => void;
  readonly dialogueId?: string;
  /** 安装技能 (Issue #1772): the card 知识库 › 技能库 has, over the same service; `open` shows an installed Skill there. Absent: no such entry. */
  readonly skills?: { readonly api: Pick<RendererApi, 'skillLibrary' | 'listBooks'>; readonly open: (skillId: string) => void };
}): HTMLElement {
  const root = el('section');
  root.className = 'panel global-agent';
  root.dataset['globalAgent'] = 'destination';
  const heading = el('header'); heading.className = 'global-agent-heading';
  heading.append(el('h2', shellDestinationLabel('global-agent')),
    el('p', technicalWords('讨论审阅习惯、参考选入的图书与工序，或管理审阅偏好。', '讨论审阅习惯，或就选入的图书、工序与审阅偏好提问。')));
  root.append(heading);
  const state = el('p');
  state.className = 'global-agent-status';
  state.setAttribute('role', 'status');
  state.dataset['globalAgentPolicy'] = 'state';
  const setup = el('button', '去设置 › 模型服务'); setup.type = 'button'; setup.className = 'btn secondary'; setup.hidden = true;
  setup.dataset['globalAgentSetup'] = 'model-service';
  setup.addEventListener('click', options.openModelService);
  const items = el('fieldset');
  items.className = 'global-agent-sources';
  items.append(el('legend', '审阅偏好'),
    el('p', technicalWords('勾选后用于提问或管理。', '勾选后用于提问。')));
  const list = el('div');
  list.className = 'global-agent-choice-list';
  items.append(list);
  const form = el('form');
  form.className = 'global-agent-governance';
  form.dataset['globalAgentGovernance'] = 'form';
  const operation = el('select');
  operation.dataset['globalAgentOperation'] = 'select';
  for (const [value, label] of [['create', '新建偏好'], ['merge', '合并'], ['correct', '修正'], ['deactivate', '停用'], ['supervise', '记录学习监督指令']]) {
    const option = el('option', label); option.value = value!; operation.append(option);
  }
  const scope = el('select');
  for (const [value, label] of [['house', '本社'], ['category', '本审阅类别'], ['book', '指定图书']]) {
    const option = el('option', label); option.value = value!; scope.append(option);
  }
  const category = el('select');
  const book = el('select');
  const effect = el('select');
  effect.dataset['globalAgentEffect'] = 'select';
  for (const [value, label] of [['guide', '指导后续学习'], ['freeze', '冻结所选审阅偏好'], ['correct', '用指令修正所选审阅偏好']]) {
    const option = el('option', label); option.value = value!; effect.append(option);
  }
  const text = el('textarea');
  text.rows = 3;
  text.dataset['globalAgentText'] = 'input';
  const save = el('button', '新建审阅偏好');
  save.type = 'submit';
  save.className = 'btn ' + ('secondary');
  save.dataset['globalAgentSave'] = 'submit';
  const effectField = field('监督作用', effect);
  const bookField = field('图书', book);
  form.append(el('h3', '管理所选审阅偏好'), field('操作', operation), field('作用范围', scope), field('审阅类别', category), bookField,
    field('审阅偏好内容 / 监督指令', text), effectField,
    el('p', '勾选「引用范围」里的审阅偏好后管理。'), save);
  const directives = el('section');
  directives.className = 'global-agent-directives';
  const history = el('section');
  history.className = 'global-agent-history';
  history.append(el('h3', '对话历史'));
  const historyList = el('div');
  historyList.className = 'global-agent-history-list';
  const answer = el('section');
  answer.className = 'global-agent-answer'; answer.hidden = true;
  answer.setAttribute('aria-label', '对话回答');
  history.append(historyList);
  const conversation = el('section'); conversation.className = 'global-agent-conversation';
  const previousTurns = el('div'); previousTurns.className = 'global-agent-previous-turns';
  conversation.append(previousTurns, answer);
  let foreground = options.dialogueId ?? null;
  let poll: ReturnType<typeof setTimeout> | undefined;
  const answerQuestion = el('p');
  answerQuestion.className = 'global-agent-question-bubble';
  const answerStatus = el('p');
  const prose = el('div');
  prose.className = 'global-agent-answer-bubble'; prose.setAttribute('aria-live', 'polite');
  const answerActions = el('div');
  answerActions.className = 'global-agent-actions';
  const tools = el('section'); tools.dataset['globalAgentToolCalls'] = 'list';
  const proposals = el('section'); proposals.dataset['globalAgentProposals'] = 'list';
  const confirmed = new Set<string>();
  const submitted = el('details'); submitted.append(el('summary', '本次提交内容'));
  const submittedContent = el('div'); submitted.append(submittedContent);
  answer.append(answerQuestion, answerStatus, prose, answerActions, tools, proposals, submitted);
  const holdProposals = holdWhilePressed(proposals);
  let displayedAttempt: string | null = null;
  let displayedFragments = 0;
  let latestDialogue: GlobalAgentDialogueProjection | null = null;
  let reading = 0;
  const answerButtons = new Map<'stop' | 'continue' | 'regenerate', HTMLButtonElement>();
  for (const [operation, label] of [['stop', '停止回答'], ['continue', '继续回答'], ['regenerate', '重新回答']] as const) {
    const button = el('button', label); button.type = 'button'; button.disabled = true;
    button.className = 'btn ' + ('quiet');
    button.addEventListener('click', () => {
      const last = latestDialogue?.attempts.at(-1);
      if (last === undefined || latestDialogue === null) return;
      const input = { dialogueId: latestDialogue.dialogueId, attemptId: last.attemptId };
      if (operation === 'stop') {
        button.disabled = true;
        void options.api.stopGlobalAgentAnswer(input).then(() => showDialogue())
          .catch((error: unknown) => options.setStatus(options.errorMessage(error, '对话操作未能完成。'), 'error'));
      } else void sendTurn({ ...input, kind: operation });
    });
    answerButtons.set(operation, button); answerActions.append(button);
  }
  const isForeground = (): boolean => root.isConnected && document.visibilityState !== 'hidden';
  const showDialogue = async (): Promise<void> => {
    if (foreground === null || !isForeground()) return;
    if (poll !== undefined) clearTimeout(poll);
    const generation = ++reading;
    const id = foreground;
    try {
      const dialogue = await options.api.inspectGlobalAgentDialogue({ dialogueId: id });
      if (foreground !== id || !isForeground() || generation !== reading) return;
      latestDialogue = dialogue;
      answer.hidden = false;
      const last = dialogue.attempts.at(-1);
      answerQuestion.textContent = dialogue.question ?? '问题记录暂不可读';
      answerStatus.textContent = globalAgentAnswerStatus(last);
      submittedContent.replaceChildren();
      for (const [index, submission] of (dialogue.submissions ?? []).entries()) {
        submittedContent.append(el('h4', `第 ${index + 1} 次回答`),
          el('p', submission.provider === null ? '尚无模型服务绑定记录' : providerLabel(submission.provider)),
          el('p', submission.question), ...submission.sources.map((entry) => {
            const candidate = current?.sourceCandidates?.find((source) => source.itemId === entry.itemId && source.revisionId === entry.revisionId);
            const row = el('div'); row.className = 'global-agent-source-card';
            row.append(el('h4', candidate?.title ?? '已选审阅偏好'), el('p', entry.text), technical(`条目：${entry.itemId}`, `版本：${entry.revisionId}`));
            return row;
          }), technical(`回答：${submission.attemptId}`));
        if (submission.kept !== null) submittedContent.append(el('p', `接着回答时保留的内容：${submission.kept}`));
      }
      if (displayedAttempt !== (last?.attemptId ?? null)) {
        displayedAttempt = last?.attemptId ?? null; displayedFragments = 0; prose.replaceChildren();
      }
      for (const fragment of (last?.fragments ?? []).slice(displayedFragments)) prose.append(el('p', fragment.text));
      // Ordinary mode: what was consulted and the preference suggested (Issue #1431 item 115); tool execution and the supervision
      // protocol stay in the developer layer.
      tools.replaceChildren(...(dialogue.toolCalls?.length ? [el('h3', technicalWords('本次对话的工具调用', '查阅的资料'))] : []),
        ...(dialogue.toolCalls ?? []).map((call) => {
          const card = el('article'); card.className = 'global-agent-tool-card';
          card.append(el('h4', toolLabel(call.tool)),
            el('p', call.tool === 'retrieve' ? '在所选图书与审阅偏好中查找相关内容。' : call.tool === 'exact_fetch' ? '读取检索结果对应的原文。' : call.tool === 'read_procedure' ? '读取选入工序的说明与阶段。' : technicalWords('整理可由你确认的学习监督建议。', '整理可由你采用的审阅偏好建议。')),
            el('p', call.outcome === 'returned' ? toolResultSummary(call.tool, call.result) : call.outcome === 'refused' ? '未能读取，请检查所选范围。' : '正在读取所选范围…'),
            technical(`工具：${call.tool}`, `参数：${call.arguments}`, `结果：${call.result ?? '等待返回'}`, `回答：${call.attemptId}`, `调用：${call.callId}`));
          return card;
        }));
      // Each reading of a running answer draws these again; a button the editor is pressing is not replaced until it is released (#1867).
      holdProposals.draw(() => {
        proposals.replaceChildren();
        for (const proposal of dialogue.supervisionProposals ?? []) {
          const key = `${proposal.attemptId}/${proposal.callId}`;
          const confirm = el('button', confirmed.has(key) ? technicalWords('已记录', '已采用') : technicalWords('确认并记录为学习监督指令', '采用这条偏好')); confirm.type = 'button'; confirm.disabled = confirmed.has(key);
          confirm.className = 'btn ' + ('secondary');
          confirm.dataset['globalAgentConfirmProposal'] = key;
          confirm.addEventListener('click', () => {
            confirm.disabled = true;
            const memory = proposal.input.targets.some((pin) => current?.items.find((item) => item.itemId === pin.itemId)?.kind === 'memory');
            void options.api.recordLearningSupervision({ ...(memory ? { actionId: crypto.randomUUID() } : {}), ...proposal.input }).then((projection) => {
              confirmed.add(key);
              if (root.isConnected) { render(projection); options.setStatus(technicalWords('已按你的确认记录学习监督指令。', '已采用这条偏好。'), 'success'); }
            }).catch((error: unknown) => { confirm.disabled = false; options.setStatus(options.errorMessage(error, technicalWords('学习监督指令未能记录。', '未能采用这条偏好。')), 'error'); });
          });
          const card = el('article'); card.className = 'global-agent-proposal-card';
          card.append(el('h4', `${technicalWords('学习监督建议', '审阅偏好建议')} · ${EFFECT_LABELS[proposal.input.effect]}`), el('p', proposal.input.text), confirm);
          proposals.append(card);
        }
      });
      displayedFragments = last?.fragments.length ?? 0;
      updateSendControls();
      for (const [operation, button] of answerButtons) button.disabled = last === undefined || !dialogue.actions[operation] ||
        operation !== 'stop' && current?.dialogueState !== 'available';
      if (last?.state === 'answering') poll = setTimeout(() => void showDialogue(), 250);
    } catch (error) {
      if (root.isConnected) options.setStatus(options.errorMessage(error, '无法读取对话。'), 'error');
    }
  };
  const questionForm = el('form'); questionForm.className = 'global-agent-composer';
  questionForm.dataset['globalAgentQuestionForm'] = '';
  const question = el('textarea'); question.maxLength = 500; question.rows = 3;
  question.placeholder = `向${shellDestinationLabel('global-agent')}提问…`; question.dataset['globalAgentQuestion'] = '';
  const ask = el('button', '发送问题'); ask.type = 'submit'; ask.className = 'btn ' + ('primary'); ask.disabled = true; question.disabled = true;
  const previewButton = el('button', '查看将发送的内容'); previewButton.type = 'button'; previewButton.className = 'btn ' + ('secondary'); previewButton.disabled = true;
  const scopeList = el('fieldset'); scopeList.className = 'global-agent-scope';
  scopeList.append(el('legend', '参考图书与工序'), el('p', '勾选后可检索与读取这些图书和工序；未选时只讨论问题与所选审阅偏好。'));
  const scopeBooks = el('div'); scopeBooks.className = 'global-agent-choice-list';
  const scopeProcedures = el('div'); scopeProcedures.className = 'global-agent-choice-list'; scopeList.append(scopeBooks, scopeProcedures);
  const scopedBooks = new Set<string>();
  const scopedProcedures = new Map<string, GlobalAgentProcedure>();
  const selectedSources = new Map<string, GlobalAgentSourceCandidate>();
  const habits = el('button', '生成审阅习惯总结'); habits.type = 'button'; habits.className = 'btn ' + ('quiet'); habits.disabled = true; habits.dataset['globalAgentHabits'] = 'summary';
  const disclosure = el('section'); disclosure.className = 'global-agent-preview'; disclosure.hidden = true; disclosure.setAttribute('aria-label', '将发送的内容');
  let previewGeneration = 0;
  let sending = false;
  // The closed fold says what it holds: how many Books and preferences the question carries (#1553 review).
  let referencesSummary: HTMLElement | null = null;
  const updateReferencesSummary = (): void => {
    if (referencesSummary !== null) referencesSummary.textContent = `参考哪些书和偏好 · 已选 ${scopedBooks.size} 本书、${selectedSources.size} 条偏好${scopedProcedures.size > 0 ? `、${scopedProcedures.size} 个工序` : ''}`;
  };
  const invalidatePreview = (): void => { previewGeneration += 1; disclosure.replaceChildren(); disclosure.hidden = true; updateReferencesSummary(); };
  question.addEventListener('input', invalidatePreview);
  const scopeInput = (): GlobalAgentScopeInput => ({ bookIds: [...scopedBooks],
    procedures: [...scopedProcedures.values()].map(({ procedureId, version, digest }) => ({ procedureId, version, digest })) });
  const askInput = (): PrepareGlobalAgentTurnInput => ({ kind: 'ask', question: question.value,
    sources: [...selectedSources.values()].map(({ itemId, revisionId }) => ({ itemId, revisionId })),
    ...(scopedBooks.size > 0 || scopedProcedures.size > 0 ? { scope: scopeInput() } : {}) });
  const updateSendControls = (): void => {
    const available = current?.dialogueState === 'available';
    ask.disabled = !available || sending || latestDialogue?.attempts.at(-1)?.state === 'answering';
    previewButton.disabled = !available || sending;
    habits.disabled = ask.disabled;
    question.disabled = !available;
  };
  const sendTurn = async (input: PrepareGlobalAgentTurnInput): Promise<void> => {
    if (sending || !root.isConnected) return;
    sending = true; updateSendControls(); invalidatePreview();
    options.setStatus('正在发送问题…', 'busy');
    try {
      // Preparation and the existing final payload check happen in this one user action.
      const prepared = await options.api.prepareGlobalAgentTurn(input);
      if (!root.isConnected) return;
      const pins = prepared.sources.map(({ itemId, revisionId }) => ({ itemId, revisionId }));
      const dialogue = input.kind === 'ask'
        ? await options.api.askGlobalAgent({ question: input.question, sources: input.sources,
          ...(input.scope === undefined ? {} : { scope: input.scope }), disclosureSha256: prepared.sha256 })
        : input.kind === 'continue'
          ? await options.api.continueGlobalAgentAnswer({ dialogueId: input.dialogueId, attemptId: input.attemptId, sources: pins, disclosureSha256: prepared.sha256 })
          : await options.api.regenerateGlobalAgentAnswer({ dialogueId: input.dialogueId, attemptId: input.attemptId, sources: pins, disclosureSha256: prepared.sha256 });
      if (!root.isConnected) return;
      if (input.kind === 'ask') {
        if (latestDialogue !== null) {
          const turn = el('article'); turn.className = 'global-agent-turn';
          const prompt = el('p', latestDialogue.question ?? '问题记录暂不可读'); prompt.className = 'global-agent-question-bubble';
          const response = el('div'); response.className = 'global-agent-answer-bubble';
          response.append(...(latestDialogue.attempts.at(-1)?.fragments ?? []).map((fragment) => el('p', fragment.text)));
          turn.append(prompt, response); previousTurns.append(turn);
        }
        if (question.value === input.question) question.value = '';
      }
      foreground = dialogue.dialogueId; latestDialogue = dialogue;
      const projection = await options.api.inspectGlobalAgent();
      if (!root.isConnected) return;
      render(projection);
      await showDialogue();
      if (!root.isConnected) return;
      options.setStatus('问题已发送。', 'success'); question.focus();
    } catch (error) {
      if (root.isConnected) options.setStatus(options.errorMessage(error, '对话未能开始。'), 'error');
    } finally { sending = false; updateSendControls(); }
  };
  const preview = async (): Promise<void> => {
    const generation = ++previewGeneration;
    disclosure.hidden = false; disclosure.replaceChildren(el('p', '正在核对发送内容…'));
    try {
      const prepared = await options.api.prepareGlobalAgentTurn(askInput());
      if (!root.isConnected || generation !== previewGeneration) return;
      disclosure.replaceChildren(el('h3', '将发送的内容'), el('p', providerLabel(prepared.provider)), el('p', prepared.question),
        el('p', prepared.textProcessing === 'qualified-original-fields' ? '发送问题和已选审阅偏好的正文；不读取备注或审阅偏好的原文例证。' : '已过滤本社人员姓名；不发送备注、内部记录或审阅偏好的原文例证。'));
      if (prepared.scope !== undefined) disclosure.append(
        el('p', `可用工具：${prepared.scope.tools.map((tool) => TOOL_LABELS[tool] ?? '本机工具').join('、')}`),
        el('p', `图书：${prepared.scope.books.map((entry) => entry.title).join('、') || '未选'}`),
        el('p', `工序：${prepared.scope.procedures.map((entry) => `${entry.title}${technicalWords(` 第 ${entry.version} 版`)}`).join('、') || '未选'}`));
      if (prepared.sources.length === 0) disclosure.append(el('p', '本次没有选用审阅偏好。'));
      for (const entry of prepared.sources) {
        const row = el('article'); row.className = 'global-agent-source-card';
        const remove = el('button', '本次移除'); remove.type = 'button'; remove.className = 'btn ' + ('quiet');
        remove.addEventListener('click', () => {
          selectedSources.delete(entry.itemId); selected.delete(entry.itemId);
          for (const checkbox of list.querySelectorAll<HTMLInputElement>('input')) if (checkbox.dataset['sourceItem'] === entry.itemId) checkbox.checked = false;
          void preview();
        });
        row.append(el('h4', entry.title), el('p', entry.text), remove, technical(`条目：${entry.itemId}`, `版本：${entry.revisionId}`)); disclosure.append(row);
      }
      disclosure.append(technical(`渠道：${prepared.provider.route}`, `模型：${prepared.provider.model}`));
    } catch (error) {
      if (generation === previewGeneration) disclosure.replaceChildren(el('p', options.errorMessage(error, '无法核对发送内容。')));
    }
  };
  previewButton.addEventListener('click', () => void preview());
  habits.addEventListener('click', () => {
    if (current?.dialogueState !== 'available') return;
    question.value = HABITS_QUESTION;
    for (const checkbox of list.querySelectorAll<HTMLInputElement>('input')) {
      const entry = current.sourceCandidates?.find((candidate) => candidate.itemId === checkbox.dataset['sourceItem']);
      if (entry !== undefined && entry.kind !== 'supervision' && selectedSources.size < 12) {
        checkbox.checked = true; selectedSources.set(entry.itemId, entry);
        const item = current.items.find((item) => item.itemId === entry.itemId); if (item !== undefined) selected.set(item.itemId, item);
      }
    }
    void sendTurn(askInput());
  });
  const questionActions = el('div'); questionActions.className = 'global-agent-actions';
  // Issue #1553: "what will be sent" and the habits summary are developer-layer disclosures; sending stays one action.
  questionActions.append(ask, ...(technicalLayerVisible ? [previewButton, habits] : []));
  questionForm.append(field(technicalWords('关于审阅偏好与学习方向的问题', '就审阅偏好提的问题'), question), questionActions, disclosure);
  /** Set where the page offers 安装技能: takes a sentence that asks to install a Skill from GitHub before any question is prepared. */
  let installWish: ((text: string) => boolean) | null = null;
  questionForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (ask.disabled) return;
    if (installWish?.(question.value) === true) return;
    void sendTurn(askInput());
  });
  const audit = el('button', '学习回溯 · 停止今后使用');
  audit.type = 'button';
  audit.dataset['globalAgentAction'] = 'audit';
  audit.addEventListener('click', options.openAudit);
  audit.className = 'btn ' + ('quiet');
  // Issue #1413 cluster 7, refined by #1553: the dialogue, its history and one fold of what a question may consult are the
  // page. 引用范围 / 审阅偏好与治理 / 全局指令, the governance form, the directives, the sending preview and the habits summary are
  // developer-only.
  const main = el('div'); main.className = 'global-agent-main';
  main.append(state, setup, conversation);
  if (technicalLayerVisible) {
    const pills = el('div'); pills.className = 'global-agent-pills';
    pills.setAttribute('role', 'group'); pills.setAttribute('aria-label', '提问设置');
    const pill = (label: string, key: string, ...content: HTMLElement[]): HTMLDetailsElement => {
      const details = el('details'); details.className = 'global-agent-pill'; details.dataset['globalAgentPill'] = key;
      const summary = el('summary', label);
      const pop = el('div'); pop.className = 'global-agent-pop'; pop.append(...content);
      details.append(summary, pop);
      details.addEventListener('toggle', () => {
        if (!details.open) return;
        for (const other of pills.querySelectorAll<HTMLDetailsElement>('details.global-agent-pill')) if (other !== details) other.open = false;
      });
      details.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !details.open) return;
        event.preventDefault(); event.stopPropagation(); details.open = false; summary.focus();
      });
      return details;
    };
    pills.append(pill('引用范围', 'scope', items, scopeList), pill('审阅偏好与治理', 'governance', form), pill('全局指令', 'directives', directives));
    root.addEventListener('pointerdown', (event) => {
      if (!(event.target instanceof Node) || pills.contains(event.target)) return;
      for (const details of pills.querySelectorAll<HTMLDetailsElement>('details.global-agent-pill[open]')) details.open = false;
    });
    main.append(pills);
  } else {
    const references = el('details'); references.className = 'global-agent-fold'; references.dataset['globalAgentFold'] = 'references';
    referencesSummary = el('summary');
    const body = el('div'); body.className = 'global-agent-fold-body'; body.append(items, scopeList);
    references.append(referencesSummary, body);
    main.append(references);
    updateReferencesSummary();
  }
  // 安装技能 (Issue #1772): the address and the wish are read by the service's fixed rules, never by the model of this dialogue, and
  // nothing is kept or enabled before the editor confirms the exact preview. The card is mounted when the fold is first opened.
  if (options.skills !== undefined) {
    const { api: skillApi, open } = options.skills;
    const fold = el('details'); fold.className = 'global-agent-fold'; fold.dataset['globalAgentFold'] = 'skill-install';
    const body = el('div'); body.className = 'global-agent-fold-body';
    fold.append(el('summary', '安装技能'), body);
    const installRoot = el('div'); const writingRoot = el('div');
    body.append(installRoot, writingRoot);
    let card: SkillInstallCard | null = null;
    // #1772 (K5f): writing a Skill in the editor's own words shares the fold, with the same conversation and draft panel as 技能库.
    // It is given only what is typed into it: never this dialogue, its Books, preferences or earlier turns.
    let writing: SkillConversation | null = null;
    const installCard = (): SkillInstallCard => {
      if (card !== null) return card;
      const mounted = card = mountSkillInstall({ root: installRoot, api: skillApi, setStatus: options.setStatus, errorMessage: options.errorMessage, open });
      void skillApi.skillLibrary({ action: 'list' }).then((page) => { if (root.isConnected) mounted.available(page.github); }).catch(() => undefined);
      writing = mountSkillWorkbench({ root: writingRoot, api: skillApi, setStatus: options.setStatus, errorMessage: options.errorMessage, install: (text) => mounted.request(text), openSkill: open });
      return mounted;
    };
    fold.addEventListener('toggle', () => { if (fold.open) installCard(); });
    // A sentence in the composer that plainly asks to install a Skill from a GitHub address goes to the same card, already written
    // there: only that sentence, never the Books, preferences or earlier turns of this dialogue, and before any question is
    // prepared for a model. One that may be a question instead is asked about first; nothing is read or sent until the editor says.
    const wishQuestion = el('div'); wishQuestion.className = 'global-agent-install-question attention-note'; wishQuestion.hidden = true;
    wishQuestion.dataset['globalAgentInstallQuestion'] = ''; wishQuestion.setAttribute('role', 'alert');
    const closeWishQuestion = (): void => { wishQuestion.hidden = true; wishQuestion.replaceChildren(); };
    const toCard = (text: string): void => {
      closeWishQuestion();
      if (!installCard().request(text)) { fold.open = true; options.setStatus('上一次安装还没有处理完。请先在「安装技能」里完成或取消。', 'error'); return; }
      fold.open = true; question.value = ''; invalidatePreview();
      options.setStatus('已转到「安装技能」。先预览，确认后才会保存。');
    };
    const toWriting = (text: string): void => {
      closeWishQuestion(); installCard(); fold.open = true;
      if (writing?.request(text) !== true) { options.setStatus('上一次写技能的请求还没有处理完。请先在「安装技能」里完成或取消。', 'error'); return; }
      question.value = ''; invalidatePreview();
      options.setStatus('已转到「安装技能」里的「用自己的话写技能、改技能」。发送前会先让你核对。');
    };
    /** The editor says which they meant; until then nothing is read or sent. */
    const askWish = (sentence: string, label: string, key: string, run: () => void): true => {
      const choice = (text: string, name: string, act: () => void): HTMLButtonElement => {
        const node = el('button', text); node.type = 'button'; node.className = 'btn secondary'; node.dataset['globalAgentInstallChoice'] = name;
        node.addEventListener('click', act); return node;
      };
      const actions = el('div'); actions.className = 'global-agent-actions';
      actions.append(choice(label, key, run), choice('作为问题发送', 'ask', () => { closeWishQuestion(); if (!ask.disabled) void sendTurn(askInput()); }));
      wishQuestion.replaceChildren(el('p', sentence), actions);
      wishQuestion.hidden = false;
      actions.querySelector<HTMLElement>('button')?.focus();
      return true;
    };
    installWish = (text): boolean => {
      const wish = readSkillInstallWish(text);
      if (wish === 'install') { toCard(text); return true; }
      if (wish === 'ask') return askWish('这句话里有 GitHub 地址。你是想安装那里的技能，还是只想问问题？选择之前不会读取 GitHub，也不会发送问题。', '安装技能', 'install', () => toCard(text));
      // A sentence that names a Skill and reads, by the shared fixed rules, as a wish to write a new one may still be a question for the
      // model of this dialogue: the editor is asked, and every other sentence goes on as an ordinary question.
      if (!/技能|skill/iu.test(text) || routeSkillRequest(text, null).kind !== 'write') return false;
      return askWish('这句话像是要新写一个技能。要转到「用自己的话写技能、改技能」，还是只想问问题？选择之前不会发送任何内容。', '写技能', 'write', () => toWriting(text));
    };
    question.addEventListener('input', closeWishQuestion);
    main.append(fold, wishQuestion);
  }
  main.append(questionForm);
  const side = el('aside'); side.className = 'global-agent-side';
  side.append(history);
  // #1549 opens 学习回溯 to ordinary mode in its own owner; this button follows whether that page can be opened now.
  if (visibleQualityLearningTabs(technicalLayerVisible).some((entry) => entry.tab === 'audit')) side.append(audit);
  root.append(main, side);
  let current: GlobalAgentProjection | null = null;
  let busy = false;
  const selected = new Map<string, GlobalMemoryItem>();
  const controls = [operation, scope, category, book, effect, text, save];
  const update = (): void => {
    save.textContent = operation.selectedOptions[0]?.textContent ?? '记录';
    effectField.hidden = operation.value !== 'supervise';
    bookField.hidden = scope.value !== 'book';
  };
  operation.addEventListener('change', update);
  scope.addEventListener('change', update);
  const render = (projection: GlobalAgentProjection): void => {
    current = projection;
    updateSendControls();
    scopeList.hidden = projection.scopedDialogueState !== 'available' && (projection.procedures ?? []).length === 0;
    for (const id of scopedBooks) if (!projection.books.some((entry) => entry.bookId === id)) scopedBooks.delete(id);
    for (const [id, pin] of scopedProcedures) if (!(projection.procedures ?? []).some((entry) => entry.procedureId === id && entry.version === pin.version && entry.digest === pin.digest)) scopedProcedures.delete(id);
    scopeBooks.replaceChildren(...(projection.scopedDialogueState === 'available' ? projection.books : []).map((entry) => {
      const checkbox = el('input'); checkbox.type = 'checkbox'; checkbox.dataset['globalAgentScopeBook'] = entry.bookId;
      checkbox.checked = scopedBooks.has(entry.bookId);
      checkbox.addEventListener('change', () => { if (checkbox.checked) scopedBooks.add(entry.bookId); else scopedBooks.delete(entry.bookId); invalidatePreview(); });
      return field(`图书 · ${entry.title}`, checkbox);
    }));
    // 工序与规则 inspected here; a version enters the turn only when explicitly checked.
    scopeProcedures.replaceChildren(...(projection.procedures ?? []).map((entry) => {
      const row = el('details'); row.className = 'global-agent-procedure'; row.dataset['globalAgentProcedure'] = entry.procedureId;
      // A preinstalled procedure's name reads in the table's words (an editor's own title has no rule and stays); its stage
      // chain is the procedure's internals, read in developer mode as 工序与规则 is (#1616).
      row.append(el('summary', `工序 · ${serviceGoalWords(entry.title)}${technicalWords(` · 第 ${entry.version} 版`)}`), el('p', entry.editorInstruction || '没有编辑说明。'));
      if (technicalLayerVisible) row.append(el('p', `阶段：${entry.stages.map((stage) => stage.label).join(' → ')}`));
      if (projection.scopedDialogueState === 'available') {
        const checkbox = el('input'); checkbox.type = 'checkbox'; checkbox.dataset['globalAgentScopeProcedure'] = entry.procedureId;
        checkbox.checked = scopedProcedures.has(entry.procedureId);
        checkbox.addEventListener('change', () => { if (checkbox.checked) scopedProcedures.set(entry.procedureId, entry); else scopedProcedures.delete(entry.procedureId); invalidatePreview(); });
        row.append(field('在本次对话中讨论这个版本', checkbox));
      }
      return row;
    }));
    // A choice follows its stable item through correction or freezing. Only still-available
    // source candidates are sent; governance can continue to target a frozen item.
    for (const id of selected.keys()) {
      const next = projection.items.find((item) => item.itemId === id);
      if (next === undefined) selected.delete(id); else selected.set(id, next);
    }
    for (const id of selectedSources.keys()) {
      const next = projection.sourceCandidates?.find((item) => item.itemId === id);
      if (next === undefined) selectedSources.delete(id); else selectedSources.set(id, next);
    }
    invalidatePreview();
    // Without a usable model the service says which case this is: none chosen yet, or a chosen one that cannot send now (#1887).
    // Every other block gets the page's own sentence: that explanation names operations the page no longer offers.
    const ordinaryBlocked = projection.dialogueState === MODEL_SERVICE_SETUP_REQUIRED_REASON
      ? `暂时无法提问 · ${projection.explanation}`
      : '暂时无法提问 · 此处暂不能调用模型。';
    state.textContent = projection.dialogueState === 'available'
      ? technicalWords('可以提问 · 只参考你选入的来源；审阅偏好的管理在本机单独记录。', '可以提问 · 只参考你选入的内容。')
      : technicalLayerVisible ? `暂时无法提问 · ${projection.explanation}` : ordinaryBlocked;
    setup.hidden = projection.dialogueState !== MODEL_SERVICE_SETUP_REQUIRED_REASON;
    list.replaceChildren();
    // Ordinary mode lists only what a question can carry; the not-yet-active items and the governance records stay in 质量与学习.
    const candidates = projection.sourceCandidates ?? [];
    const ids = technicalLayerVisible
      ? new Set([...projection.items.filter((item) => item.person === undefined).map((item) => item.itemId), ...candidates.map((item) => item.itemId)])
      : new Set(candidates.map((item) => item.itemId));
    if (ids.size === 0) list.append(el('p', technicalWords('还没有审阅偏好。可以新建一条。', '还没有可加入提问的审阅偏好。')));
    for (const id of ids) {
      const item = projection.items.find((item) => item.itemId === id);
      const source = candidates.find((entry) => entry.itemId === id);
      const checkbox = el('input'); checkbox.type = 'checkbox';
      if (item !== undefined) checkbox.dataset['globalAgentItem'] = id;
      if (source !== undefined) checkbox.dataset['sourceItem'] = id;
      checkbox.checked = selected.has(id) || selectedSources.has(id);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          if (item !== undefined) selected.set(id, item);
          if (source !== undefined) selectedSources.set(id, source);
        } else { selected.delete(id); selectedSources.delete(id); }
        invalidatePreview();
      });
      // A preference's own title repeats its category, which the row states anyway; an adopted 学习监督 direction is a
      // preference in use, so ordinary mode names it with the plan's preference words and its own state.
      const title = source !== undefined && (source.kind === 'preference' || source.kind === 'supervision')
        ? technicalWords(source.title, '审阅偏好')
        : source?.title ?? (item?.kind === 'memory' ? '审阅偏好' : '审阅偏好');
      const categoryLabel = projection.categories.find((entry) => entry.categoryId === item?.categoryId)?.label;
      const stateLabel = item === undefined ? technicalWords('学习监督', '已启用')
        : { proposed: '待接受', active: '已启用', frozen: '已冻结', inactive: '已停用' }[item.state];
      const row = el('article'); row.className = 'global-agent-source-card';
      row.append(field([title, categoryLabel, stateLabel].filter(Boolean).join(' · '), checkbox), el('p', source?.text ?? item?.text ?? ''),
        technical(`条目：${id}`, `版本：${source?.revisionId ?? item?.revisionId ?? ''}`));
      list.append(row);
    }
    const previousCategory = category.value; const previousBook = book.value;
    category.replaceChildren(...projection.categories.map((entry) => { const option = el('option', entry.label); option.value = entry.categoryId; return option; }));
    book.replaceChildren(...projection.books.map((entry) => { const option = el('option', entry.title); option.value = entry.bookId; return option; }));
    if (projection.categories.some((entry) => entry.categoryId === previousCategory)) category.value = previousCategory;
    if (projection.books.some((entry) => entry.bookId === previousBook)) book.value = previousBook;
    directives.replaceChildren(el('h3', '学习监督与治理记录'));
    // Times are local (plan #1516 §5), in the app's one instant format; the stored instant stays ISO in the directive record.
    for (const directive of projection.directives) {
      directives.append(el('p', `${directive.ordinal} · ${directive.text || (directive.operation === 'reactivate' ? '重新启用所选审阅偏好' : directive.operation === 'retire' ? '删除所选审阅偏好' : '停用所选审阅偏好')} · ${localInstantLabel(directive.recordedAt)}`));
    }
    historyList.replaceChildren();
    for (const dialogue of projection.history) {
      const open = el('button', dialogue.question ?? '查看对话'); open.type = 'button'; open.className = 'btn ' + ('quiet global-agent-history-entry');
      open.addEventListener('click', () => {
        if (poll !== undefined) clearTimeout(poll);
        previousTurns.replaceChildren(); foreground = dialogue.dialogueId; void showDialogue();
      });
      historyList.append(open);
    }
    if (foreground !== null) void showDialogue();
    update();
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy || current === null || !root.isConnected) return;
    const input: RecordLearningSupervisionInput = {
      ...([...selected.values()].some((item) => item.kind === 'memory') ? { actionId: crypto.randomUUID() } : {}),
      operation: operation.value as RecordLearningSupervisionInput['operation'],
      targets: [...selected.values()].map(({ itemId, revisionId }) => ({ itemId, revisionId })),
      scope: scope.value === 'book' ? { kind: 'book', bookId: book.value } : scope.value === 'category'
        ? { kind: 'category', categoryId: category.value } : { kind: 'house' },
      categoryId: category.value, text: text.value,
      effect: effect.value as RecordLearningSupervisionInput['effect'],
    };
    busy = true;
    for (const control of controls) control.disabled = true;
    void options.api.recordLearningSupervision(input).then((projection) => {
      if (!root.isConnected) return;
      render(projection); text.value = '';
      options.setStatus('已在本机记录，后续使用遵守新的监督与审阅偏好状态。', 'success');
    }).catch((error: unknown) => {
      if (root.isConnected) options.setStatus(options.errorMessage(error, '审阅偏好的治理未能记录。'), 'error');
    }).finally(() => { busy = false; for (const control of controls) control.disabled = false; });
  });
  update();
  void options.api.inspectGlobalAgent().then((projection) => { if (root.isConnected) render(projection); }).catch((error: unknown) => {
    if (root.isConnected) options.setStatus(options.errorMessage(error, `无法读取${shellDestinationLabel('global-agent')}。`), 'error');
  });
  const foregroundChanged = (): void => { if (document.visibilityState === 'visible') void showDialogue(); };
  document.addEventListener('visibilitychange', foregroundChanged);
  const detached = new MutationObserver(() => {
    if (root.isConnected) return;
    if (poll !== undefined) clearTimeout(poll);
    document.removeEventListener('visibilitychange', foregroundChanged);
    detached.disconnect();
  });
  detached.observe(document.body, { childList: true, subtree: true });
  return root;
}
