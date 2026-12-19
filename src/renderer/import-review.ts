import { rendererApi, navigation as shellNavigation, type NavigationCheckpoint } from './navigation-generation.js';
import { focusImportStep, importSteps } from './components/import-steps.js';
import { IMPORT_RELATIONSHIP_LABELS, importFileLabel } from './import-review-labels.js';
import { windowStep } from './components/controls.js';
import { readActionDefaults, rememberActionDefaults } from './action-defaults.js';
import { technicalWords, identityWords, technicalLayerVisible } from './technical-layer.js';
import {
  type WordTrackedChangesChoice,
  type StagedImportProjection,
  type ServiceWireJobProjection as ServiceJobProjection,
  type ReviewBeforeImportProjection,
  type ReviewBeforeSourceImportProjection,
  type ReimportGroupProjection,
  type ReviewBeforeManuscriptReimportProjection,
  REIMPORT_GROUP_VERB_LABELS,
  type ImportDraftRecoveryProjection,
  type ImportCommitProjection,
  type ImportEditingChoices,
} from '../shared/protocol.js';
import { renderFidelityReview } from './import-fidelity.js';
import { STRUCTURE_CHOICE_REQUIRED, renderStructureReview } from './import-structure.js';
import { bookChoiceWords } from './technical-layer-labels.js';
import {
  wordIntakeRefusalLabel, WORD_IMPORT_CONSEQUENCES, unsupportedWordImportText, WORD_IMPORT_REASONS,
  wordImportModeOption,
  reimportFidelityHeading,
  WORD_IMPORT_MODE_NAMES,
  fidelityDetailText,
  fidelityReviewHeading,
  commitNote,
} from './import-fidelity-labels.js';
import type { ShellPlace } from './shell.js';

export interface RecoveryReturnContext {
  attentionId: string;
  attentionVersion: number;
  bookTitle: string;
}

type ImportRelationshipChoice = 'first-manuscript' | 'source-only' | 'reimport';

type ReimportLineageChoice = 'unconfirmed' | string;

/** The same draft/version's visible form choice survives target/paging/error rerenders; restart reads the saved service choice. */
const wordIntakeFormChoices = new Map<string, WordTrackedChangesChoice>();

/** The action includes its consequence for existing marks. */
const REIMPORT_VERB_ACTIONS: Readonly<Record<ReimportGroupProjection['verbs'][number], string>> = {
  split: '拆分 · 标记跟随文字',
  rewrite: '改写与新增 · 标记跟随保留的文字',
  delete: '删除 · 标记不跟随',
  merge: '并入 · 标记跟随文字',
};
const REIMPORT_VERB_EXPLANATIONS: Readonly<Record<ReimportGroupProjection['verbs'][number], string>> = {
  split: '把旧稿这一处拆成新稿的多段，原有标记跟随对应文字。',
  rewrite: '用新稿改写这一处或加入新段落，原有标记只跟随保留的文字。',
  delete: '删去旧稿这一处，原有标记不带入新稿。',
  merge: '把旧稿的多段并成新稿这一处，原有标记跟随对应文字。',
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = identityWords(text, className);
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

function button(label: string, className: 'primary' | 'secondary' | 'quiet', action: () => void | Promise<void>): HTMLButtonElement {
  const node = element('button', className, label);
  node.type = 'button';
  node.addEventListener('click', () => void action());
  return node;
}

function panel(): HTMLElement {
  return element('section', 'page-content');
}

/** What the shell lends the import review: its screen changes, status line, recovery return and the routes an import leaves by. */
export interface ImportReviewOptions {
  abandonAndContinue(recovery: Pick<ImportDraftRecoveryProjection, 'draftId' | 'draftVersion'>, recoveryReturn?: RecoveryReturnContext): Promise<void>;
  appendRecoveryReturnAction(content: HTMLElement, context: RecoveryReturnContext | undefined): void;
  awaitServiceJob(initial: ServiceJobProjection, onProgress: (job: ServiceJobProjection) => void): Promise<ServiceJobProjection>;
  hasErrorCode(error: unknown, code: string): boolean;
  identityFindingDisclosure(findings: StagedImportProjection['identityFindings'], reviewTarget?: ReviewBeforeImportProjection['target']['label'] | ReviewBeforeSourceImportProjection['target']['label']): HTMLElement;
  initializeStartup(): Promise<void>;
  instantValue(iso: string): HTMLElement;
  rendererErrorMessage(error: unknown, fallback: string): string;
  renderError(error: unknown, retry: () => void): void;
  renderImported(result: ImportCommitProjection, recoveryReturn?: RecoveryReturnContext): void;
  replaceScreen(state: string, content: HTMLElement, place?: ShellPlace | null): void;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  sourceCard(staged: StagedImportProjection): HTMLElement;
  technicalDetails(gridClass: string | undefined, ...rows: ReadonlyArray<HTMLElement>): HTMLElement;
}

/** The review before an import (Issue #1172): the target choice, Word intake controls, source-only and manuscript-reimport reviews and the first-import review, moved verbatim from the shell. */
export function createImportReview(options: ImportReviewOptions) {
  const {
      abandonAndContinue, appendRecoveryReturnAction, awaitServiceJob, hasErrorCode, identityFindingDisclosure, initializeStartup,
      instantValue, rendererErrorMessage, renderError, renderImported, replaceScreen, setStatus, sourceCard, technicalDetails
  } = options;
  /** An exact identity of a reimport choice, one disclosure away (ADR 0096 §3, ADR 0071 §1). */
  const identityDisclosure = (term: string, value: string): HTMLElement =>
    technicalDetails(undefined, element('dt', undefined, term), element('dd', 'technical-identity', value));

  function renderWordIntakeControls(staged: StagedImportProjection): {
    elements: HTMLElement[]; choice(): WordTrackedChangesChoice | undefined; allowed(): boolean;
    bind(button: HTMLButtonElement): void; setBusy(value: boolean): void;
  } {
    const projection = staged.wordTrackedChanges;
    if (projection === undefined) return { elements: [], choice: () => undefined, allowed: () => true, bind: () => undefined, setBusy: () => undefined };
    const group = element('fieldset'); group.dataset['wordImportControls'] = projection.compatibility;
    const groupHeading = element('legend', undefined, 'Word 修订导入方式');
    group.append(groupHeading);
    if (projection.compatibility === 'unsupported') {
      group.append(element('p', undefined, unsupportedWordImportText(projection.locationCount)));
      const reasons = element('ul'); for (const code of projection.reasonCodes) reasons.append(element('li', undefined, wordIntakeRefusalLabel(code)));
      const details = element('details'); details.append(element('summary', undefined, WORD_IMPORT_REASONS), reasons); group.append(details);
      return { elements: [group], choice: () => undefined, allowed: () => false,
        bind: (control) => { control.disabled = true; }, setBusy: () => undefined };
    }
    const key = `${staged.draftId}:${staged.draftVersion}:${staged.source.sourceSha256}`;
    // Choosing 直接并入正文 · 定稿基线 is its confirmation (Issue #1410 item 32A): no separate box to tick.
    const chosen = wordIntakeFormChoices.get(key) ?? projection.savedChoice ??
      { mode: 'suggestions', learnFromEdits: true, acceptedBaselineConfirmed: false };
    let selected: WordTrackedChangesChoice = { ...chosen, acceptedBaselineConfirmed: chosen.mode === 'accepted-baseline' };
    wordIntakeFormChoices.set(key, { ...selected });
    while (wordIntakeFormChoices.size > 16) { const oldest = wordIntakeFormChoices.keys().next().value; if (oldest === undefined) break; wordIntakeFormChoices.delete(oldest); }
    groupHeading.append(` · 当前预览：${projection.previewReading === 'rejected' ? '撤销修订后的阅读' : '接受修订后的阅读'}${technicalWords('；尚未建立稿件基线。', '')}`);
    const modes: Array<{ input: HTMLInputElement; mode: WordTrackedChangesChoice['mode'] }> = [];
    for (const mode of ['suggestions', 'accepted-baseline'] as const) {
      const line = element('label', 'choice'); const input = element('input'); input.type = 'radio';
      input.name = `word-import-mode-${staged.draftId}`; input.value = mode; input.dataset['wordImportMode'] = mode;
      line.append(input, element('span', undefined, wordImportModeOption(mode)));
      line.append(element('span', 'field-note', WORD_IMPORT_CONSEQUENCES[mode])); group.append(line); modes.push({ input, mode });
      input.addEventListener('change', () => { if (!input.checked || busy) return;
        selected = { ...selected, mode, acceptedBaselineConfirmed: mode === 'accepted-baseline' }; changed(); });
    }
    const confirmationLabel = element('p', 'field-note', technicalWords('以接受修订后的文字建立稿件基线，原始修订留在原文件中。', '导入修订后的正文，原始修订留在原文件中。'));
    confirmationLabel.dataset['wordAcceptedBaselineNote'] = '';
    const learningLabel = element('label', 'choice'); const learning = element('input'); learning.type = 'checkbox'; learning.dataset['wordLearnFromEdits'] = '';
    learningLabel.append(learning, element('span', undefined, technicalWords('允许按当前学习设置在本机保留原始修改对 · 关闭与排除优先，本次不创建编辑记忆、更新审阅偏好或调用模型。', '允许学习这些修改')));
    const notice = element('p', 'field-note'); notice.dataset['wordReadingAvailability'] = '';
    group.append(confirmationLabel, learningLabel, notice);
    let busy = false;
    const buttons: HTMLButtonElement[] = [];
    const allowed = (): boolean => projection.readings[selected.mode === 'suggestions' ? 'rejected' : 'accepted'].usable &&
      (selected.mode === 'suggestions' ? !selected.acceptedBaselineConfirmed : selected.acceptedBaselineConfirmed);
    const paint = (): void => {
      for (const { input, mode } of modes) { input.checked = selected.mode === mode; input.disabled = busy; }
      confirmationLabel.hidden = selected.mode !== 'accepted-baseline';
      learning.checked = selected.learnFromEdits; learning.disabled = busy;
      const reading = projection.readings[selected.mode === 'suggestions' ? 'rejected' : 'accepted'];
      notice.textContent = !reading.usable ? reading.blockCount === 0
        ? selected.mode === 'suggestions' ? technicalWords('撤销修订后没有可编辑的非空稿件，不能按「转为 AI7 修改建议」准备；仍可明确选择并确认「直接并入正文 · 定稿基线」。', '撤销修订后没有可编辑的正文；可以改为「导入修订后的正文」。')
          : technicalWords('接受修订后没有可编辑的非空稿件，不能建立该基线。', '接受修订后没有可编辑的正文。')
        : technicalWords('所选阅读超出当前支持边界，不能准备；可选择另一项可用阅读。', '暂不支持按这种方式导入，请选择另一种方式。')
        : technicalWords('最终保真、导入方式及本机保留范围随导入记录保存，可按需查看导入详情。', '');
      for (const control of buttons) control.disabled = busy || !allowed();
    };
    const changed = (): void => { wordIntakeFormChoices.set(key, { ...selected }); paint(); };
    learning.addEventListener('change', () => { if (busy) return; selected = { ...selected, learnFromEdits: learning.checked }; changed(); });
    paint();
    return { elements: [group], choice: () => ({ ...selected }), allowed,
      bind: (control) => { buttons.push(control); paint(); }, setBusy: (value) => { busy = value; paint(); } };
  }

  // The currently drawn form owns unsent choices; paging and valid target changes keep them.
  let chosenRelationship: ImportRelationshipChoice | null = null;
  let currentForm: { key: string; content: HTMLElement } | undefined;
  const formControls = '[data-structure-candidate], [data-structure-level], [data-long-paragraph-choice], [data-text-box-disposition]';
  let savedForm: { title?: string; controls: Array<{ key: string; value: string; checked: boolean }>; fidelityOpen?: boolean } = { controls: [] };

  function renderTargetChoice(
    staged: StagedImportProjection,
    selectedChoiceId: StagedImportProjection['targetChoices'][number]['id'] | null,
    recoveryNotice?: string,
    recoveryReturn?: RecoveryReturnContext,
    relationshipSelection: ImportRelationshipChoice | null = null,
    reuseSourceVersionId: string | null | undefined = undefined,
    reimportLineageChoice: ReimportLineageChoice | undefined = undefined,
    editingChoices?: ImportEditingChoices,
  ): void {
    const formKey = `${staged.draftId}:${staged.draftVersion}`;
    const freshForm = currentForm?.key !== formKey;
    if (currentForm?.key === formKey) {
      const title = currentForm.content.querySelector<HTMLInputElement>('[id="book-title"]');
      if (title) savedForm.title = title.value;
      const controls = Array.from(currentForm.content.querySelectorAll<HTMLInputElement | HTMLSelectElement>(formControls));
      if (controls.length > 0) savedForm.controls = controls.map((control) => ({
        key: JSON.stringify(control.dataset), value: control.value, checked: 'checked' in control && control.checked,
      }));
      const fold = currentForm.content.querySelector<HTMLDetailsElement>('.fidelity-details');
      if (fold) savedForm.fidelityOpen = fold.open;
    } else { savedForm = { controls: [], ...(editingChoices?.title == null ? {} : { title: editingChoices.title }) }; chosenRelationship = relationshipSelection; }
    if (selectedChoiceId === null) {
      const currentBookId = document.querySelector<HTMLElement>('#screen > [data-book-id]')?.dataset['bookId'];
      const origin = document.querySelector('#screen')?.firstElementChild;
      void readActionDefaults().then(async (defaults) => {
        const preferred = currentBookId ?? defaults.importBookId;
        let offered = staged;
        while (preferred && !offered.targetChoices.some((choice) => choice.kind === 'existing-book' && choice.bookId === preferred) && offered.nextBookCursor) {
          const page = await rendererApi.listBooks({ after: offered.nextBookCursor });
          offered = { ...offered, nextBookCursor: page.nextCursor, targetChoices: [...offered.targetChoices, ...page.items.map((book) => ({
            kind: 'existing-book' as const, id: `existing-book:${book.bookId}`, bookId: book.bookId, label: book.title, internalNumber: book.internalNumber,
            manuscriptState: book.manuscriptState, reimportLineageSourceVersionIds: book.reimportLineageSourceVersionIds,
            reimportLineagePageAfter: null, reimportLineagePreviousCursor: null, reimportLineageNextCursor: book.reimportLineageNextCursor, selected: false as const,
          }))] };
        }
        if (origin !== document.querySelector('#screen')?.firstElementChild) return;
        const target = offered.targetChoices.find((choice) => choice.kind === 'existing-book' && choice.bookId === preferred)
          ?? offered.targetChoices.find((choice) => choice.kind === 'new-book') ?? offered.targetChoices[0];
        if (target) renderTargetChoice(offered, target.id, recoveryNotice, recoveryReturn,
          !staged.editableImport.available || target.kind === 'existing-book' && target.manuscriptState === 'populated' ? 'source-only' : defaults.importRelationship);
        // Remembered defaults are not the editor's explicit choice from an import entry or this form.
        chosenRelationship = null;
      }).catch((error: unknown) => renderError(error, () => void initializeStartup()));
      return;
    }
    const defaultTarget = staged.targetChoices.find((choice) => choice.id === selectedChoiceId);
    let previewOnly = false;
    const previewAction = (confirm: HTMLButtonElement, controls?: { bind(button: HTMLButtonElement): void }): HTMLButtonElement => {
      const preview = button('查看导入详情', 'quiet', () => { previewOnly = true; confirm.click(); });
      controls?.bind(preview); return preview;
    };
    if (relationshipSelection === 'reimport' && (defaultTarget?.kind !== 'existing-book' || defaultTarget.manuscriptState !== 'populated') ||
      relationshipSelection === 'first-manuscript' && defaultTarget?.kind === 'existing-book' && defaultTarget.manuscriptState === 'populated') relationshipSelection = null;
    if (!staged.editableImport.available) relationshipSelection = 'source-only';
    relationshipSelection ??= !staged.editableImport.available || defaultTarget?.kind === 'existing-book' && defaultTarget.manuscriptState === 'populated' ? 'source-only' : 'first-manuscript';
    const content = panel();
    content.append(
      element('h2', undefined, '导入稿件'),
      importSteps('choices'),
      element('p', 'lede', '请选择图书和导入方式。'),
      sourceCard(staged),
    );
    if (recoveryNotice) content.append(element('p', 'recovery-notice', recoveryNotice));
    if (staged.identityFindings.length > 0) content.append(identityFindingDisclosure(staged.identityFindings));
    const choices = element('div', 'import-book-choice');
    choices.dataset['importTargetChoices'] = 'remembered-default';
    const bookLabel = element('label', undefined, '图书');
    bookLabel.htmlFor = 'import-book';
    const bookSelect = element('select');
    bookSelect.id = 'import-book';
    bookSelect.name = 'import-target';
    bookSelect.setAttribute('aria-label', '图书');
    for (const target of [...staged.targetChoices].sort((a, b) => Number(b.kind === 'new-book') - Number(a.kind === 'new-book'))) {
      const option = element('option', undefined, target.kind === 'new-book' ? target.label :
        `${bookChoiceWords(target.label, target.bookId)}${target.internalNumber && !target.label.includes(`内部编号 ${target.internalNumber}`) ? ` · 内部编号 ${target.internalNumber}` : ''}`);
      option.value = target.id;
      option.selected = target.id === selectedChoiceId;
      option.dataset['importTargetChoice'] = target.kind;
      if (target.kind === 'existing-book') option.dataset['bookId'] = target.bookId;
      bookSelect.append(option);
    }
    bookSelect.addEventListener('change', () => renderTargetChoice(staged, bookSelect.value, recoveryNotice, recoveryReturn,
      chosenRelationship ?? (relationshipSelection === 'reimport' ? 'reimport' : null)));
    choices.append(bookLabel, bookSelect);
    if (defaultTarget?.kind === 'existing-book') choices.append(identityDisclosure('图书 ID', defaultTarget.bookId));
    content.append(choices);
    if (defaultTarget?.kind === 'existing-book') content.append(element('p', 'field-note',
      defaultTarget.manuscriptState === 'empty' ? '尚无稿件' : '已有主稿件；仍可导入来源材料'));
    if (staged.nextBookCursor) {
      const moreTargets = button('加载更多图书', 'secondary', async () => {
        moreTargets.disabled = true;
        setStatus('正在读取下一页图书…', 'busy');
        try {
          const page = await rendererApi.listBooks({ after: staged.nextBookCursor });
          const knownBookIds = new Set(staged.targetChoices.flatMap((choice) =>
            choice.kind === 'existing-book' ? [choice.bookId] : []));
          const additional = page.items.filter((book) => !knownBookIds.has(book.bookId)).map((book) => ({
            kind: 'existing-book' as const,
            id: `existing-book:${book.bookId}`,
            bookId: book.bookId,
            label: book.title,
            internalNumber: book.internalNumber,
            manuscriptState: book.manuscriptState,
            reimportLineageSourceVersionIds: book.reimportLineageSourceVersionIds,
            reimportLineagePageAfter: null,
            reimportLineagePreviousCursor: null,
            reimportLineageNextCursor: book.reimportLineageNextCursor,
            selected: false as const,
          }));
          renderTargetChoice(
            { ...staged, targetChoices: [...staged.targetChoices, ...additional], nextBookCursor: page.nextCursor },
            selectedChoiceId,
            recoveryNotice,
            recoveryReturn, relationshipSelection, reuseSourceVersionId, reimportLineageChoice,
          );
          setStatus('已加载更多图书', 'success');
        } catch (error) {
          moreTargets.disabled = false;
          setStatus(rendererErrorMessage(error, '无法读取下一页图书。'), 'error');
        }
      });
      const moreTargetActions = element('div', 'button-row');
      moreTargetActions.append(moreTargets);
      choices.append(moreTargetActions);
    }
    const selectedChoice = selectedChoiceId === null
      ? undefined
      : staged.targetChoices.find((choice) => choice.id === selectedChoiceId);
    if (selectedChoiceId !== null && !selectedChoice) throw new Error('AI7_IMPORT_TARGET_INVALID');

    const cancelImport = button('取消导入', 'quiet', () =>
      abandonAndContinue({ draftId: staged.draftId, draftVersion: staged.draftVersion }, recoveryReturn),
    );
    let revealedControl: HTMLElement | undefined;
    if (selectedChoice) {
      // A format the product cannot read as an editable Manuscript states why, right above the one
      // relationship it can still offer (ADR 0072 §2, V2-UX-IMP-006).
      if (!staged.editableImport.available) {
        content.append(element('p', 'attention-note', staged.editableImport.reason));
      }
      const relationship = element('fieldset');
      relationship.setAttribute('role', 'radiogroup');
      relationship.setAttribute('aria-label', '本地文件与所选图书的关系');
      relationship.dataset['importRelationshipChoices'] = 'remembered-default';
      relationship.append(element('legend', undefined, '导入关系'));
      const allowedRelationships: ReadonlyArray<ImportRelationshipChoice> = !staged.editableImport.available
        ? ['source-only']
        : selectedChoice.kind === 'existing-book' && selectedChoice.manuscriptState === 'populated'
          ? ['source-only', 'reimport']
          : ['first-manuscript', 'source-only'];
      if (allowedRelationships.length === 1) {
        const sentence = element('p', undefined, '这个文件只能存为来源材料。');
        sentence.dataset['importRelationship'] = 'source-only';
        relationship.removeAttribute('role');
        relationship.append(sentence);
      }
      for (const relationshipKind of allowedRelationships.length === 1 ? [] : allowedRelationships) {
        const relationshipChoice = element('label', 'choice');
        const radio = element('input');
        radio.type = 'radio';
        radio.name = 'import-relationship';
        radio.value = relationshipKind;
        radio.dataset['importRelationship'] = relationshipKind;
        radio.checked = relationshipSelection === relationshipKind;
        const copy = element('span');
        if (relationshipKind === 'first-manuscript') {
          radio.setAttribute('aria-label', IMPORT_RELATIONSHIP_LABELS['first-manuscript']);
          copy.append(
            element('strong', undefined, '作为首份稿件导入'),
            element('small', undefined, '创建主稿件。'),
          );
        } else if (relationshipKind === 'source-only') {
          radio.setAttribute('aria-label', IMPORT_RELATIONSHIP_LABELS['source-only']);
          copy.append(
            element('strong', undefined, IMPORT_RELATIONSHIP_LABELS['source-only']),
            element('small', undefined, '保留为来源材料，不改变稿件。'),
          );
        } else {
          radio.setAttribute('aria-label', IMPORT_RELATIONSHIP_LABELS.reimport);
          copy.append(
            element('strong', undefined, IMPORT_RELATIONSHIP_LABELS.reimport),
            element('small', undefined, '比较新旧稿件，由你决定保留哪些改动。'),
          );
        }
        relationshipChoice.append(radio, copy);
        relationship.append(relationshipChoice);
        radio.addEventListener('change', () => {
          chosenRelationship = relationshipKind;
          renderTargetChoice(staged, selectedChoice.id, recoveryNotice, recoveryReturn, relationshipKind);
        });
        if (!revealedControl) revealedControl = radio;
      }
      content.append(relationship);
    }

    if (selectedChoice?.kind === 'new-book' && relationshipSelection !== null) {
      const form = element('section', 'form-row');
      form.dataset['importTitleForRelationship'] = relationshipSelection;
      const label = element('label', undefined, '书名');
      label.htmlFor = 'book-title';
      const title = element('input');
      title.id = 'book-title';
      title.name = 'book-title';
      title.maxLength = 180;
      title.required = true;
      title.value = staged.source.displayName.replace(/\.[^.]+$/u, '').slice(0, 180) || staged.titleSuggestion.value;
      const fidelityView = renderFidelityReview(staged.fidelity, staged.source.conversion, { kind: 'offer' });
      const structureView = renderStructureReview(staged.structure);
      const wordControls = relationshipSelection === 'first-manuscript' ? renderWordIntakeControls(staged) : null;
      const confirm = button('导入', 'primary', async () => {
        const follow = shellNavigation.route();
        if (wordControls !== null && !wordControls.allowed()) { setStatus(technicalWords('请选择可用的 Word 阅读；选择「直接并入正文 · 定稿基线」时须单独确认。', '请选择一种可用的 Word 修订导入方式。'), 'error'); return; }
        if (relationshipSelection === 'first-manuscript' && !structureView.allowed()) { setStatus(STRUCTURE_CHOICE_REQUIRED, 'error'); return; }
        const structure = relationshipSelection === 'first-manuscript' ? structureView.choice() : undefined;
        const trackedChanges = wordControls?.choice();
        const confirmedTitle = title.value.normalize('NFC').replace(/\s+/g, ' ').trim();
        if (!confirmedTitle || confirmedTitle.length > 180) {
          setStatus('请输入 1–180 个字符的书名。', 'error');
          title.focus();
          return;
        }
        confirm.disabled = true;
        wordControls?.setBusy(true);
        title.disabled = true;
        setStatus('正在准备导入前复核…', 'busy');
        try {
          if (relationshipSelection === 'source-only') {
            const review = await rendererApi.prepareSourceImportReview({
              draftId: staged.draftId,
              expectedDraftVersion: staged.draftVersion,
              target: {
                kind: 'new-book',
                choiceId: selectedChoice.id,
                confirmedTitle,
                relationship: 'source-only',
              },
            });
            if (previewOnly) { if (follow.isCurrent()) renderSourceImportReview(review, recoveryNotice, recoveryReturn); } else await finishSourceImport(review, recoveryReturn, follow);
          } else {
            const review = await rendererApi.prepareNewBookReview({
              draftId: staged.draftId,
              expectedDraftVersion: staged.draftVersion,
              target: { kind: 'new-book', choiceId: selectedChoice.id, confirmedTitle },
              acceptDegradation: true,
              textBoxDisposition: fidelityView.textBoxDisposition(),
              ...(trackedChanges === undefined ? {} : { trackedChanges }),
              ...(structure === undefined ? {} : { structure }),
            });
            if (previewOnly) { if (follow.isCurrent()) renderReview(review, recoveryNotice, recoveryReturn); } else await finishImport(review, recoveryReturn, follow);
          }
        } catch (error) {
          wordControls?.setBusy(false);
          renderError(error, () => void initializeStartup());
        }
      });
      const actions = element('div', 'button-row');
      actions.append(confirm, previewAction(confirm, wordControls ?? undefined), cancelImport);
      form.append(label, title, element('p', 'field-note', '用文件名作为书名。'));
      if (relationshipSelection === 'first-manuscript') {
        if (wordControls !== null) { form.append(...wordControls.elements); wordControls.bind(confirm); }
        form.append(...fidelityView.elements, ...structureView.elements);
      }
      form.append(actions);
      content.append(form);
      revealedControl = title;
    } else if (selectedChoice?.kind === 'existing-book' && relationshipSelection === 'first-manuscript') {
      if (selectedChoice.manuscriptState !== 'empty') throw new Error('AI7_IMPORT_RELATIONSHIP_INVALID');
      const fidelityView = renderFidelityReview(staged.fidelity, staged.source.conversion, { kind: 'offer' });
      const structureView = renderStructureReview(staged.structure);
      const wordControls = renderWordIntakeControls(staged);
      content.append(...wordControls.elements, ...fidelityView.elements, ...structureView.elements);
      const actions = element('div', 'button-row');
      const confirm = button('导入', 'primary', async () => {
        const follow = shellNavigation.route();
        if (!wordControls.allowed()) { setStatus(technicalWords('请选择可用的 Word 阅读；选择「直接并入正文 · 定稿基线」时须单独确认。', '请选择一种可用的 Word 修订导入方式。'), 'error'); return; }
        if (!structureView.allowed()) { setStatus(STRUCTURE_CHOICE_REQUIRED, 'error'); return; }
        const structure = structureView.choice();
        const trackedChanges = wordControls.choice();
        confirm.disabled = true;
        wordControls.setBusy(true);
        setStatus('正在重新校验所选图书并准备导入前复核…', 'busy');
        try {
          const review = await rendererApi.prepareNewBookReview({
            draftId: staged.draftId,
            expectedDraftVersion: staged.draftVersion,
            target: { kind: 'existing-book', bookId: selectedChoice.bookId, relationship: 'first-manuscript' },
            acceptDegradation: true,
            textBoxDisposition: fidelityView.textBoxDisposition(),
            ...(trackedChanges === undefined ? {} : { trackedChanges }),
            ...(structure === undefined ? {} : { structure }),
          });
          if (previewOnly) { if (follow.isCurrent()) renderReview(review, recoveryNotice, recoveryReturn); } else await finishImport(review, recoveryReturn, follow);
        } catch (error) {
          confirm.disabled = false;
          wordControls.setBusy(false);
          setStatus(rendererErrorMessage(error, '无法复核所选图书。'), 'error');
        }
      });
      wordControls.bind(confirm);
      actions.append(confirm, previewAction(confirm, wordControls), cancelImport);
      content.append(actions);
      revealedControl = confirm;
    } else if (selectedChoice?.kind === 'existing-book' && relationshipSelection === 'source-only') {
      const sameBookMatches = [...new Set(staged.identityFindings
        .filter((finding) => finding.bookId === selectedChoice.bookId && finding.identityClass.kind === 'immutable-original')
        .map((finding) => finding.sourceVersionId))];
      // The same Book's exact source is reused to begin with (Issue #1410 item 32B); the editor may choose another.
      if (sameBookMatches.length > 0 && reuseSourceVersionId === undefined) reuseSourceVersionId = sameBookMatches[0]!;
      if (sameBookMatches.length === 1) {
        const sentence = element('p', undefined, '这本书已导入过同一个文件，将沿用那一份。');
        sentence.dataset['sourceVersionReuseChoices'] = 'single-answer';
        sentence.dataset['reuseSourceVersionId'] = sameBookMatches[0]!;
        content.append(sentence, identityDisclosure('来源版本', sameBookMatches[0]!));
      }
      if (sameBookMatches.length > 1) {
        const reuseChoices = element('fieldset');
        reuseChoices.setAttribute('role', 'radiogroup');
        reuseChoices.setAttribute('aria-label', technicalWords('同图书精确来源版本复用', '使用已导入的文件'));
        reuseChoices.dataset['sourceVersionReuseChoices'] = 'unselected-by-default';
        reuseChoices.append(element('legend', undefined, technicalWords('同图书精确来源版本（必须明确选择复用）', '使用已导入的文件')));
        for (const sourceVersionId of sameBookMatches) {
          const reuseChoice = element('label', 'choice');
          const radio = element('input');
          radio.type = 'radio';
          radio.name = 'source-version-reuse';
          radio.value = sourceVersionId;
          radio.dataset['reuseSourceVersionId'] = sourceVersionId;
          radio.checked = reuseSourceVersionId === sourceVersionId;
          radio.setAttribute('aria-label', importFileLabel(staged.identityFindings.find((finding) => finding.sourceVersionId === sourceVersionId)!));
          const copy = element('span');
          copy.append(element('strong', undefined, importFileLabel(staged.identityFindings.find((finding) => finding.sourceVersionId === sourceVersionId)!)));
          reuseChoice.append(radio, copy);
          reuseChoices.append(reuseChoice, identityDisclosure('来源版本', sourceVersionId));
          radio.addEventListener('change', () =>
            renderTargetChoice(staged, selectedChoice.id, recoveryNotice, recoveryReturn, 'source-only', sourceVersionId));
          if (reuseSourceVersionId === undefined) revealedControl = radio;
        }
        content.append(reuseChoices);
      }
      const actions = element('div', 'button-row');
      if (sameBookMatches.length === 0 || reuseSourceVersionId !== undefined) {
        const confirm = button('导入来源材料', 'primary', async () => {
        const follow = shellNavigation.route();
          confirm.disabled = true;
          setStatus('正在重新校验图书与来源身份并准备复核…', 'busy');
          try {
            const review = await rendererApi.prepareSourceImportReview({
              draftId: staged.draftId,
              expectedDraftVersion: staged.draftVersion,
              target: {
                kind: 'existing-book',
                bookId: selectedChoice.bookId,
                relationship: 'source-only',
                reuseSourceVersionId: reuseSourceVersionId ?? null,
              },
            });
            if (previewOnly) { if (follow.isCurrent()) renderSourceImportReview(review, recoveryNotice, recoveryReturn); } else await finishSourceImport(review, recoveryReturn, follow);
          } catch (error) {
            previewOnly = false;
            confirm.disabled = false;
            setStatus(rendererErrorMessage(error, '无法复核来源材料导入。'), 'error');
          }
        });
        confirm.dataset['prepareSourceImportReview'] = selectedChoice.bookId;
        actions.append(confirm, previewAction(confirm));
        revealedControl = confirm;
      }
      actions.append(cancelImport);
      content.append(actions);
    } else if (selectedChoice?.kind === 'existing-book' && relationshipSelection === 'reimport') {
      if (selectedChoice.manuscriptState !== 'populated') throw new Error('AI7_IMPORT_RELATIONSHIP_INVALID');
      const exactSameBookSources = [...new Set(staged.identityFindings
        .filter((finding) => finding.bookId === selectedChoice.bookId &&
          finding.identityClass.kind === 'immutable-original')
        .map((finding) => finding.sourceVersionId))];
      const verifiedLineageSources = selectedChoice.reimportLineageSourceVersionIds;
      // The first verified source, else 来源关系未确认, and the exact same-Book source, else a new one, are chosen to begin with
      // (Issue #1410 item 32B); each stays changeable.
      if (reimportLineageChoice === undefined) reimportLineageChoice = verifiedLineageSources[0]?.sourceVersionId ?? 'unconfirmed';
      if (reuseSourceVersionId === undefined) reuseSourceVersionId = exactSameBookSources.length === 1 ? exactSameBookSources[0]! : null;

      const lineageChoices = element('fieldset');
      lineageChoices.setAttribute('role', 'radiogroup');
      lineageChoices.setAttribute('aria-label', '稿件重新导入来源关系');
      lineageChoices.dataset['reimportLineageChoices'] = 'unselected-by-default';
      lineageChoices.append(element('legend', undefined, '来源关系（必须明确选择）'));
      const addLineageChoice = (value: ReimportLineageChoice, title: string, note: string, identity?: string): void => {
        const choice = element('label', 'choice');
        const radio = element('input');
        radio.type = 'radio';
        radio.name = 'reimport-lineage';
        radio.value = value;
        radio.dataset['reimportLineage'] = value === 'unconfirmed' ? 'unconfirmed' : 'verified-source-version';
        if (value !== 'unconfirmed') radio.dataset['sourceVersionId'] = value;
        radio.checked = reimportLineageChoice === value;
        radio.setAttribute('aria-label', title);
        const copy = element('span');
        copy.append(element('strong', undefined, title), element('small', undefined, note));
        choice.append(radio, copy);
        lineageChoices.append(choice, ...(identity === undefined ? [] : [identityDisclosure('来源版本', identity)]));
        radio.addEventListener('change', () =>
          renderTargetChoice(staged, selectedChoice.id, recoveryNotice, recoveryReturn, 'reimport',
            reuseSourceVersionId, value));
        if (reimportLineageChoice === undefined) revealedControl = radio;
      };
      if (verifiedLineageSources.length === 0) {
        lineageChoices.removeAttribute('role');
        lineageChoices.querySelector('legend')!.textContent = '来源关系';
        lineageChoices.append(element('p', undefined, '没有找到这本书的原文件，将对比这次导入与当前稿件。'));
        lineageChoices.dataset['reimportLineage'] = 'unconfirmed';
      } else {
        addLineageChoice('unconfirmed', technicalWords('来源关系未确认', '不确定是哪个原文件'), technicalWords('继续保守的两方比较；这不会被解释为来源确认或阻断导入。', '只对比这次导入与当前稿件。'));
        verifiedLineageSources.forEach((item) => addLineageChoice(item.sourceVersionId, importFileLabel(item),
          technicalWords('使用该图书拥有且已关联主稿件结果修订版的精确来源，执行三方比较。', '按这份原文件对比变化，结果更准确。'), item.sourceVersionId));
      }
      const loadLineagePage = async (after: string | null, control: HTMLButtonElement): Promise<void> => {
        control.disabled = true;
        setStatus(technicalWords('正在读取来源关系版本页…', '正在读取更多文件…'), 'busy');
        try {
          const page = await rendererApi.getReimportLineageSourceVersionPage({
            bookId: selectedChoice.bookId,
            after,
          });
          const pageItems = [...page.items];
          if (reimportLineageChoice !== undefined && reimportLineageChoice !== 'unconfirmed' &&
            !pageItems.some((item) => item.sourceVersionId === reimportLineageChoice)) {
            const selected = verifiedLineageSources.find((item) => item.sourceVersionId === reimportLineageChoice);
            if (selected !== undefined) pageItems.push(selected);
          }
          const targetChoices = staged.targetChoices.map((choice) =>
            choice.kind !== 'existing-book' || choice.id !== selectedChoice.id
            ? choice
            : {
                ...choice,
                reimportLineageSourceVersionIds: pageItems,
                reimportLineagePageAfter: page.after,
                reimportLineagePreviousCursor: page.previousCursor,
                reimportLineageNextCursor: page.nextCursor,
              });
          renderTargetChoice(
            { ...staged, targetChoices }, selectedChoice.id, recoveryNotice, recoveryReturn,
            'reimport', reuseSourceVersionId, reimportLineageChoice,
          );
          setStatus('来源关系版本页已替换', 'success');
        } catch (error) {
          control.disabled = false;
          setStatus(rendererErrorMessage(error, '无法读取来源关系版本页。'), 'error');
        }
      };
      if (selectedChoice.reimportLineagePageAfter !== null) {
        const previousLineage = windowStep(button('上一页来源关系版本', 'quiet', () =>
          void loadLineagePage(selectedChoice.reimportLineagePreviousCursor, previousLineage)), 'before', "向前浏览来源关系版本");
        previousLineage.dataset['previousReimportLineage'] = selectedChoice.reimportLineagePreviousCursor ?? 'first';
        lineageChoices.append(previousLineage);
      }
      if (selectedChoice.reimportLineageNextCursor !== null) {
        const moreLineage = windowStep(button('下一页来源关系版本', 'quiet', () =>
          void loadLineagePage(selectedChoice.reimportLineageNextCursor, moreLineage)), 'after', "向后浏览来源关系版本");
        moreLineage.dataset['loadMoreReimportLineage'] = selectedChoice.reimportLineageNextCursor;
        lineageChoices.append(moreLineage);
      }
      content.append(lineageChoices);

      const sourceChoices = element('fieldset');
      sourceChoices.setAttribute('role', 'radiogroup');
      sourceChoices.setAttribute('aria-label', technicalWords('稿件重新导入来源版本结果', '选择来源文件'));
      sourceChoices.dataset['reimportSourceVersionChoices'] = 'unselected-by-default';
      sourceChoices.append(element('legend', undefined, technicalWords('来源版本结果', '来源文件')));
      const exactSourceVersionId = exactSameBookSources.length === 1 ? exactSameBookSources[0]! : null;
      sourceChoices.removeAttribute('role');
      sourceChoices.append(element('p', undefined, exactSourceVersionId
        ? '这个文件之前导入过，将沿用那一份。' : '这个文件将作为新的原文件保存。'));
      if (exactSourceVersionId) sourceChoices.dataset['reuseSourceVersionId'] = exactSourceVersionId;
      else sourceChoices.dataset['createSourceVersion'] = 'true';
      sourceChoices.append(exactSourceVersionId ? identityDisclosure('来源版本', exactSourceVersionId) : identityDisclosure('来源 SHA-256', staged.source.sourceSha256));
      content.append(sourceChoices);

      const actions = element('div', 'button-row');
      if (reimportLineageChoice !== undefined && reuseSourceVersionId !== undefined) {
        const lineageChosen: ReimportLineageChoice = reimportLineageChoice;
        let activePreparationJob: ServiceJobProjection | null = null;
        const cancelPreparation = button('取消当前操作', 'secondary', async () => {
          if (activePreparationJob === null) return;
          cancelPreparation.disabled = true;
          try {
            activePreparationJob = await rendererApi.cancelServiceJob({ jobId: activePreparationJob.jobId });
            setStatus(activePreparationJob.progress.label, 'success');
          } catch (error) {
            setStatus(rendererErrorMessage(error, '无法取消重新导入比较准备。'), 'error');
          }
        });
        cancelPreparation.dataset['cancelReimportPreparation'] = 'true';
        cancelPreparation.hidden = true;
        const prepare = button('准备稿件重新导入比较', 'primary', async () => {
          prepare.disabled = true;
          setStatus(technicalWords('正在保存当前修订版并准备逐段比较…', '正在准备比较…'), 'busy');
          try {
            activePreparationJob = await rendererApi.prepareManuscriptReimport({
              draftId: staged.draftId,
              expectedDraftVersion: staged.draftVersion,
              target: {
                kind: 'existing-book',
                bookId: selectedChoice.bookId,
                relationship: 'reimport',
                lineage: lineageChosen === 'unconfirmed'
                  ? { kind: 'unconfirmed' }
                  : { kind: 'verified-source-version', sourceVersionId: lineageChosen },
                reuseSourceVersionId: reuseSourceVersionId ?? null,
              },
            });
            cancelPreparation.dataset['jobProgressCompleted'] = String(activePreparationJob.progress.completed);
            cancelPreparation.dataset['jobProgressTotal'] = String(activePreparationJob.progress.total);
            cancelPreparation.hidden = false;
            cancelPreparation.disabled = false;
            const completed = await awaitServiceJob(activePreparationJob, (job) => {
              activePreparationJob = job;
              cancelPreparation.dataset['jobProgressCompleted'] = String(job.progress.completed);
              cancelPreparation.dataset['jobProgressTotal'] = String(job.progress.total);
              const progress = `${job.progress.completed.toLocaleString('zh-CN')} / ${job.progress.total.toLocaleString('zh-CN')}`;
              setStatus(`${job.progress.label} ${progress}`, job.state === 'failed' ? 'error' : 'busy');
            });
            if (completed.state === 'cancelled') {
              activePreparationJob = null;
              cancelPreparation.hidden = true;
              prepare.disabled = false;
              setStatus('重新导入比较准备已取消；暂存草稿未变化。', 'success');
              return;
            }
            if (completed.kind !== 'reimport-preparation') {
              throw new Error('重新导入比较任务未返回复核结果。');
            }
            const review = completed.result;
            if (review === null || !('draftId' in review)) throw new Error('重新导入比较任务未返回复核结果。');
            renderManuscriptReimportReview(review, recoveryNotice, recoveryReturn);
            setStatus('稿件重新导入比较已准备', 'success');
          } catch (error) {
            activePreparationJob = null;
            cancelPreparation.hidden = true;
            prepare.disabled = false;
            setStatus(rendererErrorMessage(error, '无法准备稿件重新导入比较。'), 'error');
          }
        });
        prepare.dataset['prepareManuscriptReimport'] = selectedChoice.bookId;
        actions.append(prepare, cancelPreparation);
        revealedControl = prepare;
      }
      actions.append(cancelImport);
      content.append(actions);
    } else {
      const actions = element('div', 'button-row');
      actions.append(cancelImport);
      content.append(actions);
    }

    const steps = content.querySelector('.import-steps');
    steps?.replaceWith(importSteps('choices', {
      fidelity: content.querySelector('.fidelity-list, .import-structure') !== null,
      go: (step) => {
        const target = content.querySelector<HTMLElement>(step === 'target' ? '[data-import-target-choices]' : '.fidelity-list, .import-structure');
        if (target) focusImportStep(target);
      },
    }));
    const actionBar = element('section', 'commit-bar import-page-actions');
    for (const row of content.querySelectorAll<HTMLElement>('.button-row')) {
      if (row.contains(cancelImport)) { row.classList.add('compact-actions'); actionBar.append(row); }
    }
    content.append(actionBar);
    // Returned choices seed the editable controls once; subsequent paging keeps the editor's changes.
    if (freshForm) {
      const structure = editingChoices?.structure ?? staged.savedStructureChoice;
      for (const control of content.querySelectorAll<HTMLInputElement | HTMLSelectElement>(formControls)) {
        const candidate = control.dataset['structureCandidate'];
        const level = control.dataset['structureLevel'];
        if (candidate !== undefined && structure) (control as HTMLInputElement).checked = structure.headings.some((heading) => heading.position === Number(candidate));
        if (level !== undefined && structure) {
          const heading = structure.headings.find((item) => item.position === Number(level));
          if (heading) control.value = String(heading.level);
        }
        if (control.dataset['longParagraphChoice'] !== undefined && structure) (control as HTMLInputElement).checked = control.dataset['longParagraphChoice'] === structure.longParagraphs;
        if (control.dataset['textBoxDisposition'] !== undefined && editingChoices?.textBoxDisposition) (control as HTMLInputElement).checked = control.dataset['textBoxDisposition'] === editingChoices.textBoxDisposition;
        control.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    const titleControl = content.querySelector<HTMLInputElement>('[id="book-title"]');
    if (titleControl && savedForm.title !== undefined) titleControl.value = savedForm.title;
    for (const control of content.querySelectorAll<HTMLInputElement | HTMLSelectElement>(formControls)) {
      const saved = savedForm.controls.find((item) => item.key === JSON.stringify(control.dataset));
      if (!saved) continue;
      control.value = saved.value;
      if ('checked' in control) control.checked = saved.checked;
      control.dispatchEvent(new Event('change', { bubbles: true }));
    }
    const fold = content.querySelector<HTMLDetailsElement>('.fidelity-details');
    if (fold && savedForm.fidelityOpen !== undefined) fold.open = savedForm.fidelityOpen;
    currentForm = { key: formKey, content };
    content.addEventListener('focusin', (event) => {
      const target = event.target as HTMLElement;
      const current = target.closest('.fidelity-list, .import-structure') ? '3' : target.closest('[data-import-target-choices], [data-import-title-for-relationship]') ? '2' : null;
      if (current === null) return;
      for (const step of content.querySelectorAll<HTMLElement>('[data-import-step]')) {
        if (step.dataset['importStep'] === current) step.setAttribute('aria-current', 'step');
        else step.removeAttribute('aria-current');
      }
    });
    appendRecoveryReturnAction(content, recoveryReturn);
    replaceScreen(selectedChoiceId === null ? 'target' : relationshipSelection === null ? 'relationship' : 'title', content);
    queueMicrotask(() => {
      revealedControl?.focus();
      if (!selectedChoice) setStatus(technicalWords('请选择精确图书。', '请选择要导入到哪本书。'));
      else if (relationshipSelection === null) setStatus('图书已选择；请另行选择导入关系。');
      else if (relationshipSelection === 'source-only' && reuseSourceVersionId === undefined &&
        selectedChoice.kind === 'existing-book' && staged.identityFindings.some((finding) =>
          finding.bookId === selectedChoice.bookId && finding.identityClass.kind === 'immutable-original')) {
        setStatus(technicalWords('发现同图书精确来源版本；必须明确选择复用。', '这本书已有相同文件，请选择是否使用。'));
      } else if (selectedChoice.kind === 'existing-book') {
        setStatus(
          relationshipSelection === 'first-manuscript'
            ? `已选择“作为首份稿件导入”；可以复核目标图书「${bookChoiceWords(selectedChoice.label, selectedChoice.bookId)}」。`
            : relationshipSelection === 'source-only'
              ? `已选择“存为来源材料”；可以复核目标图书「${bookChoiceWords(selectedChoice.label, selectedChoice.bookId)}」。`
              : reimportLineageChoice === undefined
                ? '已选择“更新稿件”；请明确来源关系。'
                : reuseSourceVersionId === undefined
                  ? technicalWords('来源关系已选择；请另行明确来源版本结果。', '请选择来源文件。')
                  : `更新稿件的选择已确认；可以准备图书「${bookChoiceWords(selectedChoice.label, selectedChoice.bookId)}」的新旧稿比较。`,
        );
      }
    });
  }

  async function presentImportCompletion(result: ImportCommitProjection, recoveryReturn: RecoveryReturnContext | undefined, follow: NavigationCheckpoint): Promise<void> {
    if (follow.isCurrent()) {
      renderImported(result, recoveryReturn);
      setStatus(result.completionLabel, 'success');
      return; // Acknowledge a visible completion only after paint.
    }
    // A skipped receipt still needs acknowledgement, but must not replace the next Book's status.
    if (shellNavigation.bookId === null) setStatus(result.completionLabel, 'success');
    try { await rendererApi.acknowledgeImportCompletion({ commitId: result.commitId }); }
    catch { if (shellNavigation.bookId === null) setStatus('导入已完成，下次打开时会再次显示完成提示。', 'error'); }
  }

  async function finishImport(review: ReviewBeforeImportProjection, recoveryReturn?: RecoveryReturnContext, follow: NavigationCheckpoint = shellNavigation.route()): Promise<void> {
    if (review.reviewDigest === null) { if (follow.isCurrent()) renderReview(review, undefined, recoveryReturn); return; }
    try {
      const result = await rendererApi.commitNewBookImport({ draftId: review.draftId, expectedDraftVersion: review.draftVersion,
        reviewDigest: review.reviewDigest, commitAttemptId: review.commitAttemptId });
      void rememberActionDefaults({ importBookId: result.bookId, importRelationship: 'first-manuscript' }).catch(() => setStatus('未能记住导入设置。', 'error'));
      await presentImportCompletion(result, recoveryReturn, follow);
    } catch (error) {
      if (['IMPORT_COMMIT_OUTCOME_UNCERTAIN', 'REVIEW_CHANGED', 'SNAPSHOT_RESELECTION_REQUIRED', 'DRAFT_VERSION_CHANGED'].some((code) => hasErrorCode(error, code))) { if (follow.isCurrent()) await initializeStartup(); else setStatus(rendererErrorMessage(error, '导入未完成。'), 'error'); return; }
      throw error;
    }
  }
  async function finishSourceImport(review: ReviewBeforeSourceImportProjection, recoveryReturn?: RecoveryReturnContext, follow: NavigationCheckpoint = shellNavigation.route()): Promise<void> {
    const result = await rendererApi.commitSourceImport({ draftId: review.draftId, expectedDraftVersion: review.draftVersion,
      reviewDigest: review.reviewDigest, commitAttemptId: review.commitAttemptId });
    void rememberActionDefaults({ importBookId: result.bookId, importRelationship: 'source-only' }).catch(() => setStatus('未能记住导入设置。', 'error'));
    await presentImportCompletion(result, recoveryReturn, follow);
  }

  function listSection(title: string, items: ReadonlyArray<string>): HTMLElement {
    const section = element('section', 'review-section');
    section.append(element('h3', undefined, title));
    const list = element('ul');
    for (const item of items) list.append(element('li', undefined, item));
    section.append(list);
    return section;
  }

  function degradationItems(review: ReviewBeforeImportProjection): HTMLElement {
    const list = element('ul', 'degradation-list');
    for (const item of review.degradationDecision.items) {
      const row = element('li', undefined, `${item.label} · ${item.count} 项`);
      row.dataset['degradationCategory'] = item.categoryKey;
      row.dataset['degradationCount'] = String(item.count);
      list.append(row);
    }
    return list;
  }

  function returnToEditingAction(review: Pick<ReviewBeforeImportProjection, 'draftId' | 'draftVersion'>, recoveryReturn?: RecoveryReturnContext): HTMLButtonElement {
    const back = button('返回修改', 'secondary', async () => {
      const follow = shellNavigation.route();
      const controls = Array.from(back.closest('.page-content')!.querySelectorAll<HTMLButtonElement>('button'), control => ({ control, disabled: control.disabled }));
      for (const { control } of controls) control.disabled = true;
      setStatus('正在返回导入设置…', 'busy');
      try {
        const input = { draftId: review.draftId, expectedDraftVersion: review.draftVersion };
        let returned;
        try { returned = await rendererApi.returnImportToEditing(input); }
        catch (error) {
          if (!hasErrorCode(error, 'REVIEW_CHANGED')) throw error;
          const continued = await rendererApi.continueImportDraft(input);
          if (!follow.isCurrent()) return;
          if (continued.state === 'target-review-required') {
            currentForm = undefined;
            renderTargetChoice(continued.staged, null, continued.notice, recoveryReturn);
          } else await initializeStartup();
          return;
        }
        if (!follow.isCurrent()) return;
        currentForm = undefined;
        if (returned.state === 'reimport') {
          renderManuscriptReimportReview({ ...returned.review, draftVersion: returned.draftVersion }, undefined, recoveryReturn);
        } else {
          const { editingChoices: choices } = returned;
          const staged = { ...returned.staged, draftVersion: returned.draftVersion };
          if (staged.wordTrackedChanges?.compatibility === 'ready' && choices.trackedChanges) staged.wordTrackedChanges = { ...staged.wordTrackedChanges, savedChoice: choices.trackedChanges };
          const targetId = choices.target.kind === 'new-book' ? staged.targetChoices.find((target) => target.kind === 'new-book')!.id : `existing-book:${choices.target.bookId}`;
          while (!staged.targetChoices.some((target) => target.id === targetId) && staged.nextBookCursor) {
            const page = await rendererApi.listBooks({ after: staged.nextBookCursor });
            staged.nextBookCursor = page.nextCursor;
            staged.targetChoices = [...staged.targetChoices, ...page.items.map((book) => ({ kind: 'existing-book' as const,
              id: `existing-book:${book.bookId}`, bookId: book.bookId, label: book.title, internalNumber: book.internalNumber,
              manuscriptState: book.manuscriptState, reimportLineageSourceVersionIds: book.reimportLineageSourceVersionIds,
              reimportLineagePageAfter: null, reimportLineagePreviousCursor: null, reimportLineageNextCursor: book.reimportLineageNextCursor, selected: false as const }))];
          }
          if (!follow.isCurrent()) return;
          renderTargetChoice(staged, targetId, undefined, recoveryReturn, choices.relationship, undefined, undefined, choices);
        }
      } catch (error) {
        for (const { control, disabled } of controls) control.disabled = disabled;
        setStatus(rendererErrorMessage(error, '暂时无法返回修改，请重试。'), 'error');
      }
    });
    back.dataset['returnImportToEditing'] = review.draftId;
    return back;
  }

  function renderSourceImportReview(
    review: ReviewBeforeSourceImportProjection,
    recoveryNotice?: string,
    recoveryReturn?: RecoveryReturnContext,
  ): void {
    const content = panel();
    content.dataset['importReviewKind'] = 'source-only';
    content.append(
      importSteps('review'),
      element('h2', undefined, '复核来源材料导入'),
      element('p', 'lede', technicalWords('本次提交只形成图书拥有的来源材料记录；不会创建或改变稿件及其工作状态。', '将这份资料添加到所选图书。')),
    );
    if (recoveryNotice) content.append(element('p', 'recovery-notice', recoveryNotice));

    const target = element('section', 'source-card');
    target.dataset['sourceReviewTarget'] = review.target.kind;
    target.dataset['bookId'] = review.target.bookId;
    target.dataset['stableIdentity'] = review.target.stableIdentity;
    const targetValues = element('dl');
    targetValues.append(
      element('dt', undefined, technicalWords('精确目标', '添加到')), element('dd', undefined, review.target.label),
      ...(review.target.kind === 'new-book'
        ? [element('dt', undefined, '确认书名'), element('dd', undefined, review.target.confirmedTitle)]
        : [element('dt', undefined, '内部编号'), element('dd', undefined, review.target.internalNumber ?? '未设置')]),
      element('dt', undefined, '导入关系'), element('dd', undefined, review.target.relationshipLabel),
    );
    target.append(element('h3', undefined, '目标与关系'), targetValues, technicalDetails(
      undefined,
      element('dt', undefined, '目标图书 ID'), element('dd', 'technical-identity', review.target.bookId),
      element('dt', undefined, '目标稳定标识'), element('dd', 'technical-identity', review.target.stableIdentity),
    ));
    content.append(target);
    if (review.identityFindings.length > 0) {
      content.append(identityFindingDisclosure(review.identityFindings, review.target.label));
    }

    const boundary = element('section', 'review-section');
    boundary.dataset['sourceRetainedBoundary'] = review.retainedBoundary.kind;
    const boundaryValues = element('dl');
    // Each pinned value now carries its own attribute rather than being found by position in the `<dl>`,
    // because the three digests move into the disclosure and a positional lookup would silently follow
    // the wrong row.
    const retainedBytes = element('dd', undefined, technicalLayerVisible ? String(review.retainedBoundary.sourceBytes) : '');
    retainedBytes.setAttribute('data-source-bytes', '');
    const retainedDigest = element('dd', 'technical-identity', review.retainedBoundary.sourceSha256);
    retainedDigest.setAttribute('data-source-sha256', '');
    boundaryValues.append(
      ...(technicalLayerVisible ? [element('dt', undefined, '保留边界'), element('dd', undefined, review.retainedBoundary.label)] : []),
      element('dt', undefined, '文件名'), element('dd', undefined, review.retainedBoundary.displayName),
      element('dt', undefined, '格式'), element('dd', undefined, review.retainedBoundary.format),
      element('dt', undefined, technicalLayerVisible ? '文件大小' : ''), retainedBytes,
    );
    // A retained original the product never parsed has no content or structure identity, so those two
    // rows are absent rather than empty: the surface claims only what was actually derived.
    const parsedDigestRows: HTMLElement[] = [];
    if (review.retainedBoundary.contentDigest !== null && review.retainedBoundary.structureDigest !== null) {
      const contentDigest = element('dd', 'technical-identity', review.retainedBoundary.contentDigest);
      contentDigest.setAttribute('data-content-digest', '');
      const structureDigest = element('dd', 'technical-identity', review.retainedBoundary.structureDigest);
      structureDigest.setAttribute('data-structure-digest', '');
      parsedDigestRows.push(
        element('dt', undefined, '内容摘要'), contentDigest,
        element('dt', undefined, '结构摘要'), structureDigest,
      );
    }
    boundary.append(element('h3', undefined, technicalWords('完整本地文件与内容边界', '文件')), boundaryValues, technicalDetails(
      undefined,
      element('dt', undefined, '来源 SHA-256'), retainedDigest,
      ...parsedDigestRows,
    ));

    const provenance = element('section', 'review-section');
    provenance.dataset['sourceReviewProvenance'] = review.provenance.acquisitionPath;
    const provenanceValues = element('dl');
    // This sub-surface holds no other technical row, so the exact instant rides inside the decision row
    // rather than justifying a disclosure of its own; `data-acquired-at` keeps the unmodified ISO instant.
    const acquiredAt = instantValue(review.provenance.acquiredAt);
    acquiredAt.setAttribute('data-acquired-at', review.provenance.acquiredAt);
    provenanceValues.append(
      element('dt', undefined, '取得方式'), element('dd', undefined, technicalWords(review.provenance.label, '已选择文件')),
      ...(technicalLayerVisible ? [element('dt', undefined, '处理范围'), element('dd', undefined, review.provenance.locality === 'local-provider-free' ? '本地 · 未调用 Provider' : review.provenance.locality)] : []),
      element('dt', undefined, '取得时间'), acquiredAt,
    );
    provenance.append(element('h3', undefined, '来源记录'), provenanceValues);

    const sourceResult = element('section', 'review-section');
    sourceResult.dataset['sourceVersionDisposition'] = review.sourceVersionResult.disposition;
    const sourceResultValues = element('dl');
    sourceResultValues.append(
      element('dt', undefined, '结果'), element('dd', undefined, review.sourceVersionResult.disposition === 'created' ? '导入新文件' : '使用已导入的文件'),
    );
    sourceResult.append(element('h3', undefined, '来源文件'), sourceResultValues, technicalDetails(
      undefined,
      element('dt', undefined, '来源版本 ID'),
      element('dd', 'technical-identity', review.sourceVersionResult.sourceVersionId ?? '提交时在所选图书内创建'),
    ));
    content.append(boundary, provenance, sourceResult);

    const commitBar = element('section', 'commit-bar');
    const commitButton = button(
      review.target.kind === 'new-book' ? '新建图书并导入来源材料' : '导入来源材料到所选图书',
      'primary',
      async () => {
        const follow = shellNavigation.route();
        for (const control of commitBar.querySelectorAll<HTMLButtonElement>('button')) control.disabled = true;
        setStatus(technicalWords('正在原子提交来源材料记录…', '正在添加资料…'), 'busy');
        try {
          const result = await rendererApi.commitSourceImport({
            draftId: review.draftId,
            expectedDraftVersion: review.draftVersion,
            reviewDigest: review.reviewDigest,
            commitAttemptId: review.commitAttemptId,
          });
          await presentImportCompletion(result, recoveryReturn, follow);
        } catch (error) {
          if (
            hasErrorCode(error, 'IMPORT_COMMIT_OUTCOME_UNCERTAIN') ||
            hasErrorCode(error, 'REVIEW_CHANGED') ||
            hasErrorCode(error, 'SNAPSHOT_RESELECTION_REQUIRED') ||
            hasErrorCode(error, 'DRAFT_VERSION_CHANGED')
          ) {
            if (follow.isCurrent()) await initializeStartup(); else setStatus(rendererErrorMessage(error, '导入未完成。'), 'error');
            return;
          }
          for (const control of commitBar.querySelectorAll<HTMLButtonElement>('button')) control.disabled = false;
          setStatus(rendererErrorMessage(error, '来源材料导入未完成，请重试。'), 'error');
        }
      },
    );
    commitButton.dataset['commitSourceImport'] = review.target.bookId;
    const actions = element('div', 'button-row compact-actions');
    actions.append(
      commitButton,
      returnToEditingAction(review, recoveryReturn),
      button('取消导入', 'quiet', () =>
        abandonAndContinue({ draftId: review.draftId, draftVersion: review.draftVersion }, recoveryReturn)),
    );
    commitBar.append(actions);
    content.append(commitBar);
    appendRecoveryReturnAction(content, recoveryReturn);
    replaceScreen('review', content);
  }

  /** Where a row stands: the current revision's paragraphs, and the new file's. */
  function reimportRangeLine(currentFrom: number | null, currentTo: number | null, stagedFrom: number | null, stagedTo: number | null): string {
    const range = (from: number | null, to: number | null): string =>
      from === null ? '无' : from === to ? `第 ${from} 段` : `第 ${from}–${to} 段`;
    return `当前${range(currentFrom, currentTo)} → 新文件${range(stagedFrom, stagedTo)}`;
  }

  /** The comparison in one line: what the result will be, how many rows, how many are left, how many paragraphs matched exactly. */
  function reimportSummaryLine(review: ReviewBeforeManuscriptReimportProjection): string {
    const comparison = review.comparison;
    return `${comparison.resultPreviewLabel} · ${comparison.groups} 处变化 · ${comparison.unresolvedGroups} 处待你确定 · ${comparison.exactBlocks} 段完全一致，已自动对应`;
  }

  function renderManuscriptReimportReview(
    review: ReviewBeforeManuscriptReimportProjection,
    recoveryNotice?: string,
    recoveryReturn?: RecoveryReturnContext,
    mappingAfter: number | null = null,
  ): void {
    const content = panel();
    content.dataset['importReviewKind'] = 'reimport';
    content.dataset['reimportLineageStatus'] = review.lineage.status;
    content.dataset['reimportDraftId'] = review.draftId;
    content.dataset['reimportComparisonKind'] = review.lineage.comparisonKind;
    content.dataset['reimportCommitReady'] = String(review.commitReady);
    content.dataset['reimportDraftVersion'] = String(review.draftVersion);
    content.dataset['reimportReviewDigest'] = review.reviewDigest;
    content.dataset['reimportCommitAttemptId'] = review.commitAttemptId ?? '';
    content.append(
      importSteps('review'),
      element('h2', undefined, '按章节复核稿件重新导入'),
      element('p', 'lede', review.lineage.status === 'verified'
        ? technicalWords('已由所选图书拥有的精确来源版本建立三方比较。', '已与原文件和当前稿件比较。')
        : technicalWords('来源关系未确认；本次使用保守的两方比较，但不会阻断重新导入。', '对比这次导入与当前稿件；没有找到对应的原文件，请逐处核对变化。')),
    );
    if (recoveryNotice) content.append(element('p', 'recovery-notice', recoveryNotice));

    const target = element('section', 'source-card');
    const values = element('dl');
    values.append(
      element('dt', undefined, '目标图书'), element('dd', undefined, review.target.label),
      element('dt', undefined, '导入关系'), element('dd', undefined, review.target.relationshipLabel),
      ...(technicalLayerVisible ? [element('dt', undefined, '已保存的修订版'), element('dd', undefined, `${review.checkpoint.revisionLabel} · 修订日志 ${review.checkpoint.journalSequence}`)] : []),
      element('dt', undefined, '保存状态'), element('dd', undefined,
        review.checkpoint.createdForDirtyJournal ? technicalWords('已将当前编辑保存为修订版', '已保存当前编辑') : '当前稿件已保存'),
      ...(technicalLayerVisible ? [element('dt', undefined, '来源关系'), element('dd', undefined, review.lineage.label),
        element('dt', undefined, '比较方式'), element('dd', undefined, review.lineage.comparisonKind === 'three-way' ? '三方比较' : '两方比较')] : []),
      element('dt', undefined, '文件'), element('dd', undefined, review.sourceVersionResult.disposition === 'created' ? '导入新文件' : '使用已导入的文件'),
      element('dt', undefined, technicalWords('暂存文件名', '文件名')), element('dd', undefined, review.source.displayName),
      element('dt', undefined, technicalWords('暂存格式', '格式')), element('dd', undefined, review.source.format),
      ...(technicalLayerVisible ? [element('dt', undefined, '文件大小'), element('dd', undefined, String(review.source.sourceBytes))] : []),
      ...(technicalLayerVisible ? [element('dt', undefined, '暂存来源范围'), element('dd', undefined, review.source.provenanceLabel)] : []),
    );
    target.dataset['reimportSourceSha256'] = review.source.sourceSha256;
    target.dataset['reimportSourceBytes'] = technicalLayerVisible ? String(review.source.sourceBytes) : '';
    target.append(element('h3', undefined, technicalWords('目标、固定点与来源关系', '对比对象')), values, technicalDetails(
      undefined,
      element('dt', undefined, '主稿件 ID'), element('dd', 'technical-identity', review.target.manuscriptId),
      element('dt', undefined, '稿件分支 ID'), element('dd', 'technical-identity', review.target.branchId),
      element('dt', undefined, '当前固定点修订版 ID'), element('dd', 'technical-identity', review.checkpoint.revisionId),
      element('dt', undefined, '当前固定点修订版摘要'), element('dd', 'technical-identity', review.checkpoint.revisionDigest),
      ...(review.lineage.status === 'verified'
        ? [
            element('dt', undefined, '来源关系版本 ID'),
            element('dd', 'technical-identity', review.lineage.sourceVersionId),
            element('dt', undefined, '来源关系修订版 ID'),
            element('dd', 'technical-identity', review.lineage.revisionId),
          ]
        : []),
      element('dt', undefined, '暂存来源 SHA-256'), element('dd', 'technical-identity', review.source.sourceSha256),
    ));
    content.append(target);

    const summary = element('section', 'review-section');
    summary.dataset['comparisonDigest'] = review.comparison.comparisonDigest;
    const summaryLine = element('p');
    const updateSummary = (): void => {
      summaryLine.textContent = `${reimportSummaryLine(review).replace(/。$/u, '')}；${review.comparison.changed
        ? technicalWords('每处变化由你选择拆分、改写与新增、删除或并入，系统不会预选或模糊匹配。', '请逐处选择拆分、改写与新增、删除或并入。')
        : technicalWords('稿件逐块一致，提交只记录未发现变化，不创建空修订版。', '与当前稿件相同，没有需要更新的内容。')}`;
      summary.dataset['comparisonDigest'] = review.comparison.comparisonDigest;
      summary.dataset['reimportGroups'] = String(review.comparison.groups);
      summary.dataset['reimportUnresolvedGroups'] = String(review.comparison.unresolvedGroups);
      content.dataset['reimportCommitReady'] = String(review.commitReady);
      content.dataset['reimportDraftVersion'] = String(review.draftVersion);
      content.dataset['reimportReviewDigest'] = review.reviewDigest;
      content.dataset['reimportCommitAttemptId'] = review.commitAttemptId ?? '';
    };
    summary.append(
      element('h3', undefined, '比较摘要'),
      summaryLine,
    );
    updateSummary();
    content.append(summary);

    const fidelity = element('section', 'review-section');
    fidelity.append(element('h3', undefined, reimportFidelityHeading(review.fidelity)));
    fidelity.append(...renderFidelityReview(review.fidelity, review.source.conversion, { kind: 'none' }).elements);
    if (review.degradationDecision.state === 'required-unselected') {
      fidelity.append(element('p', 'attention-note', '提交本次重新导入即接受上面列出的全部降级。'));
    } else if (review.degradationDecision.state === 'accepted-complete-set') {
      fidelity.append(element('p', 'success-note', '已同意按上面列出的方式导入'));
    } else {
      fidelity.append(element('p', 'success-note', '未发现需要接受的降级'));
    }
    content.append(fidelity);

    const mappingsHost = element('section', 'review-section');
    mappingsHost.dataset['reimportMappings'] = 'loading';
    mappingsHost.append(element('h3', undefined, '章节对应 · 正在读取…'));
    content.append(mappingsHost);
    let busy = false;
    const setBusy = (value: boolean): void => {
      busy = value;
      for (const control of content.querySelectorAll<HTMLButtonElement>('[data-reimport-verb-choice], [data-reimport-previous-page], [data-reimport-next-page]')) control.disabled = value;
      abandon.disabled = value;
      back.disabled = value;
      updateCommit();
    };
    const loadMappings = async (after: number | null, jump = false): Promise<void> => {
      setBusy(true);
      mappingsHost.dataset['reimportMappings'] = 'loading';
      try {
        const page = await rendererApi.getReimportMappingPage({
          draftId: review.draftId,
          expectedDraftVersion: review.draftVersion,
          after,
        });
        if (!mappingsHost.isConnected) return;
        const list = element('div', 'comparison-list');
        mappingAfter = after;
        const focusUnresolved = (afterOrdinal = 0): boolean => {
          const rows = Array.from(list.querySelectorAll<HTMLElement>('article[data-reimport-group-verb=""]'));
          const row = rows.find(candidate => Number(candidate.dataset['reimportGroupOrdinal']) > afterOrdinal) ?? rows[0];
          const next = row?.querySelector<HTMLButtonElement>('[data-reimport-verb-choice]');
          if (!next) return false;
          next.scrollIntoView({ block: 'nearest' }); next.focus(); return true;
        };
        const resolve = async (group: ReimportGroupProjection, row: HTMLElement, verb: ReimportGroupProjection['verbs'][number], control: HTMLButtonElement) => {
          if (busy) return;
          setBusy(true);
          let cancelResolution: HTMLButtonElement | undefined;
          try {
            const initial = await rendererApi.resolveReimportMapping({
              draftId: review.draftId,
              expectedDraftVersion: review.draftVersion,
              groupId: group.groupId,
              verb,
            });
            cancelResolution = button('取消当前操作', 'quiet', async () => {
              cancelResolution!.disabled = true;
              await rendererApi.cancelServiceJob({ jobId: initial.jobId });
            });
            cancelResolution.dataset['cancelReimportResolution'] = initial.jobId;
            cancelResolution.dataset['jobProgressCompleted'] = String(initial.progress.completed);
            cancelResolution.dataset['jobProgressTotal'] = String(initial.progress.total);
            control.after(cancelResolution);
            const completed = await awaitServiceJob(initial, (job) => {
              cancelResolution!.dataset['jobProgressCompleted'] = String(job.progress.completed);
              cancelResolution!.dataset['jobProgressTotal'] = String(job.progress.total);
              const progress = `${job.progress.completed.toLocaleString('zh-CN')} / ${job.progress.total.toLocaleString('zh-CN')}`;
              setStatus(`正在保存这一处的选择… ${progress}`, job.state === 'failed' ? 'error' : 'busy');
            });
            if (completed.state === 'cancelled') {
              cancelResolution.remove();
              setStatus('这一处的选择已取消，保留原来的选择。', 'success');
              return;
            }
            if (completed.kind !== 'reimport-resolution') throw new Error('对应行解决任务未返回复核结果。');
            const refreshed = completed.result;
            if (refreshed === null || !('row' in refreshed)) throw new Error('未能取得这一处的新选择。');
            cancelResolution.remove();
            review = { ...refreshed, comparison: { ...refreshed.comparison, unresolvedGroups: refreshed.unresolvedGroups } };
            if (!content.isConnected) return;
            drawRow(refreshed.row, row);
            updateSummary();
            setBusy(false);
            setStatus(`第 ${group.ordinal} 处已选择「${REIMPORT_GROUP_VERB_LABELS[verb]}」，还剩 ${refreshed.unresolvedGroups} 处待选择。`, 'success');
            if (!focusUnresolved(group.ordinal) && refreshed.unresolvedGroups > 0) await loadMappings(page.nextCursor, true);
          } catch (error) {
            if (hasErrorCode(error, 'DRAFT_VERSION_CHANGED') || hasErrorCode(error, 'REVIEW_CHANGED')) {
              await initializeStartup();
              return;
            }
            setStatus(rendererErrorMessage(error, '无法记录这一处的选择。'), 'error');
          } finally {
            cancelResolution?.remove();
            setBusy(false);
          }
        };
        const drawRow = (group: ReimportGroupProjection, row = element('article', 'comparison-item reimport-group')): HTMLElement => {
          row.replaceChildren();
          row.dataset['reimportGroupId'] = group.groupId;
          row.dataset['reimportGroupOrdinal'] = String(group.ordinal);
          row.dataset['reimportGroupVerb'] = group.verb ?? '';
          row.dataset['reimportGroupShape'] = `${group.current.count}:${group.staged.count}`;
          row.append(element('strong', undefined,
            `第 ${group.ordinal} 处${group.chapterLabel === null ? '' : ` · 「${group.chapterLabel}」`} · ${reimportRangeLine(group.current.from, group.current.to, group.staged.from, group.staged.to)}`));
          const side = (label: string, part: ReimportGroupProjection['current']): HTMLElement => {
            const host = element('div', 'reimport-group-side');
            host.dataset['reimportSide'] = label;
            if (part.count === 0) {
              host.append(element('h5', undefined, `${label}：这里没有段落`));
              return host;
            }
            const remaining = part.count - part.excerpts.length;
            host.append(element('h5', undefined, remaining > 0 ? `${label} · 另有 ${remaining} 段` : label));
            for (const excerpt of part.excerpts) {
              const line = element('blockquote', 'reimport-excerpt', `第 ${excerpt.position} 段：${excerpt.text}${excerpt.truncated ? '…' : ''}`);
              line.dataset['reimportExcerptPosition'] = String(excerpt.position);
              host.append(line);
            }
            return host;
          };
          row.append(side('当前', group.current), side('新文件', group.staged));
          const choices = element('div', 'button-row compact-actions reimport-verbs');
          for (const verb of group.verbs) {
            const choice = button(REIMPORT_VERB_ACTIONS[verb], 'secondary', async () => {
              setStatus(`正在按「${REIMPORT_GROUP_VERB_LABELS[verb]}」确定第 ${group.ordinal} 处…`, 'busy');
              await resolve(group, row, verb, choice);
            });
            choice.dataset['reimportVerbChoice'] = verb;
            choice.dataset['reimportGroupId'] = group.groupId;
            choice.setAttribute('aria-pressed', String(group.verb === verb));
            const option = element('div', 'reimport-verb-option');
            const explanation = element('p', 'field-note', REIMPORT_VERB_EXPLANATIONS[verb]);
            explanation.id = `reimport-${group.ordinal}-${verb}-explanation`;
            choice.setAttribute('aria-describedby', explanation.id);
            option.append(choice, explanation); choices.append(option);
          }
          row.append(choices);
          if (group.verb !== null) {
            row.append(element('p', 'success-note', `已选择：${REIMPORT_GROUP_VERB_LABELS[group.verb]}`));
          }
          return row;
        };
        for (const group of page.items) list.append(drawRow(group));
        const navigation = element('div', 'button-row compact-actions');
        if (page.previousCursor !== null || mappingAfter !== null) {
          const previous = windowStep(button('上一页', 'quiet', () =>
            loadMappings(page.previousCursor)), 'before', "向前浏览");
          previous.dataset['reimportPreviousPage'] = String(page.previousCursor ?? 0);
          navigation.append(previous);
        }
        if (page.nextCursor !== null) {
          const next = windowStep(button('下一页', 'quiet', () =>
            loadMappings(page.nextCursor)), 'after', "向后浏览");
          next.dataset['reimportNextPage'] = String(page.nextCursor);
          navigation.append(next);
        }
        mappingsHost.dataset['reimportMappings'] = 'ready';
        mappingsHost.dataset['reimportPageItemCount'] = String(page.items.length);
        mappingsHost.replaceChildren(element('h3', undefined, `章节对应${page.items.length === 0 ? ' · 没有需要你确定的变化。' : ''}`),
          ...(page.items.length === 0 ? [] : [list]), navigation);
        setBusy(false);
        if (jump && !focusUnresolved() && review.comparison.unresolvedGroups > 0) await loadMappings(page.nextCursor, true);
      } catch (error) {
        mappingsHost.dataset['reimportMappings'] = 'failed';
        mappingsHost.replaceChildren(
          element('h3', undefined, '章节对应'),
          element('p', 'attention-note', rendererErrorMessage(error, '无法读取章节对应。')),
        );
      } finally {
        setBusy(false);
      }
    };
    void Promise.resolve().then(() => loadMappings(mappingAfter));

    if (technicalLayerVisible) {
      const grid = element('div', 'review-grid');
      grid.append(listSection('将创建的记录', review.recordsToCreate));
      content.append(grid);
    }
    const actions = element('div', 'button-row compact-actions');
    const abandon = button('取消导入', 'quiet', () =>
      abandonAndContinue({ draftId: review.draftId, draftVersion: review.draftVersion }, recoveryReturn));
    const back = returnToEditingAction({ get draftId() { return review.draftId; }, get draftVersion() { return review.draftVersion; } }, recoveryReturn);
    let activeCommitJob: ServiceJobProjection | null = null;
    const cancelCommit = button('取消当前提交', 'secondary', async () => {
      if (activeCommitJob === null) return;
      cancelCommit.disabled = true;
      try {
        activeCommitJob = await rendererApi.cancelServiceJob({ jobId: activeCommitJob.jobId });
        setStatus('正在取消提交…', 'busy');
      } catch (error) {
        setStatus(rendererErrorMessage(error, '无法取消重新导入提交。'), 'error');
      }
    });
    cancelCommit.dataset['cancelReimportCommit'] = 'true';
    cancelCommit.hidden = true;
    const commit = button(review.comparison.changed ? '提交稿件重新导入' : '记录未发现稿件变化', 'primary', async () => {
      if (busy || review.comparison.unresolvedGroups > 0) return;
      const follow = shellNavigation.route();
      setBusy(true);
      setStatus('正在保存新稿…', 'busy');
      try {
        activeCommitJob = await rendererApi.commitManuscriptReimport({
          draftId: review.draftId,
          expectedDraftVersion: review.draftVersion,
          reviewDigest: review.reviewDigest,
          commitAttemptId: review.commitAttemptId,
          ...(review.degradationDecision.state === 'required-unselected' ? { acceptDegradation: true } : {}),
        });
        cancelCommit.dataset['jobProgressCompleted'] = String(activeCommitJob.progress.completed);
        cancelCommit.dataset['jobProgressTotal'] = String(activeCommitJob.progress.total);
        cancelCommit.hidden = false;
        cancelCommit.disabled = false;
        const completed = await awaitServiceJob(activeCommitJob, (job) => {
          activeCommitJob = job;
          cancelCommit.dataset['jobProgressCompleted'] = String(job.progress.completed);
          cancelCommit.dataset['jobProgressTotal'] = String(job.progress.total);
          const progress = `${job.progress.completed.toLocaleString('zh-CN')} / ${job.progress.total.toLocaleString('zh-CN')}`;
          setStatus(`正在保存新稿… ${progress}`, job.state === 'failed' ? 'error' : 'busy');
        });
        if (completed.state === 'cancelled') {
          activeCommitJob = null;
          cancelCommit.hidden = true;
          setStatus('重新导入提交已取消，稿件没有改变。', 'success');
          return;
        }
        const result = completed.result;
        if (completed.kind !== 'reimport-commit' || result === null || !('reimportRecordId' in result)) {
          throw new Error('重新导入提交任务未返回完成记录。');
        }
        await presentImportCompletion(result, recoveryReturn, follow);
      } catch (error) {
        if (hasErrorCode(error, 'IMPORT_COMMIT_OUTCOME_UNCERTAIN') || hasErrorCode(error, 'REVIEW_CHANGED') ||
          hasErrorCode(error, 'SNAPSHOT_RESELECTION_REQUIRED') || hasErrorCode(error, 'DRAFT_VERSION_CHANGED')) {
          if (follow.isCurrent()) await initializeStartup(); else setStatus(rendererErrorMessage(error, '稿件重新导入未完成。'), 'error');
          return;
        }
        setStatus(rendererErrorMessage(error, '稿件重新导入未完成。'), 'error');
      } finally {
        activeCommitJob = null;
        cancelCommit.hidden = true;
        setBusy(false);
      }
    });
    commit.dataset['commitManuscriptReimport'] = review.target.bookId;
    const updateCommit = (): void => {
      const accept = review.degradationDecision.state === 'required-unselected';
      commit.textContent = accept ? review.comparison.changed ? '接受降级并提交稿件重新导入' : '接受降级并记录'
        : review.comparison.changed ? '提交稿件重新导入' : '记录未发现稿件变化';
      if (accept) commit.dataset['acceptReimportDegradation'] = review.draftId;
      else delete commit.dataset['acceptReimportDegradation'];
      commit.disabled = busy || !(review.commitReady || accept && review.comparison.unresolvedGroups === 0);
    };
    updateCommit();
    actions.append(commit, cancelCommit);
    actions.append(back, abandon);
    // Keep the final action reachable below the comparison rows (V2-UX-LAYER-005).
    const commitBar = element('section', 'commit-bar');
    commitBar.append(actions);
    content.append(commitBar);
    appendRecoveryReturnAction(content, recoveryReturn);
    replaceScreen('review', content);
  }

  function renderReview(
    review: ReviewBeforeImportProjection,
    recoveryNotice?: string,
    recoveryReturn?: RecoveryReturnContext,
  ): void {
    const content = panel();
    content.append(
      importSteps('review'),
      element('h2', undefined, '导入前复核'),
      element('p', 'lede', '确认书名与目标后即可导入。'),
    );
    if (review.structure) content.append(...renderStructureReview(review.structure.projection, review.structure.choice).elements);
    if (recoveryNotice) content.append(element('p', 'recovery-notice', recoveryNotice));
    if (review.trackedChanges !== undefined) {
      const choice = review.trackedChanges;
      const word = element('section', 'review-section'); word.dataset['wordReviewedMode'] = choice.mode;
      word.dataset['wordReviewedLearning'] = String(choice.learnFromEdits);
      word.append(element('h3', undefined, '本次 Word 修订导入'), element('p', undefined, `导入方式：${WORD_IMPORT_MODE_NAMES[choice.mode]}`),
        element('p', undefined, choice.mode === 'suggestions' ? technicalWords('撤销原修订后的文字作为稿件基线，原修订成为未应用的修改建议。', '原修订将作为待处理的修改建议。')
          : technicalWords('已单独确认：接受原修订后的文字作为稿件基线。原文件和原始修订证据仍会保留。', '导入修订后的正文，原文件仍保留。')),
        element('p', undefined, choice.learnFromEdits ? technicalWords('已允许按当前本机学习设置保留符合准入的原始修改对。', '允许学习这些修改。') : technicalWords('本次不保留学习修改对；来源、稿件对应和导入标记仍会保留。', '不学习这些修改。')));
      if (review.wordLearning !== undefined && technicalLayerVisible) word.append(element('p', undefined,
        `当前全局学习${review.wordLearning.globalEnabled ? '开启' : '关闭'}；本书${review.wordLearning.bookExcluded ? '已被排除' : '未被排除'}。` +
        `此次按当前设置可保留 ${review.wordLearning.eligibleSampleCount} / ${review.wordLearning.sourceTemplateCount} 条原始修改对，尚未用于审阅偏好或模型任务。`));
      content.append(word);
    }
    const identity = element('section', 'source-card');
    identity.append(element('h3', undefined, review.target.kind === 'new-book'
      ? `${review.target.label} · ${review.target.confirmedTitle}`
      : `${review.target.label} · ${review.target.relationshipLabel}`));
    const identityDetails = element('dl');
    const sourceBytes = element('dd', undefined, technicalLayerVisible ? String(review.source.sourceBytes) : '');
    sourceBytes.setAttribute('data-source-bytes', '');
    const sourceDigest = element('dd', 'technical-identity', review.source.sourceSha256);
    sourceDigest.setAttribute('data-source-sha256', '');
    const degraded = review.degradationDecision.state !== 'not-required-clean-import';
    const finalActionLabel = review.target.kind === 'existing-book'
      ? degraded ? '按上述降级方式导入为首份稿件' : '导入为首份稿件'
      : degraded ? '按上述降级方式新建图书并导入稿件' : '新建图书并导入稿件';
    const identityExact: HTMLElement[] = [];
    if (review.target.kind === 'existing-book') {
      const reviewedBookId = element('dd', 'technical-identity', review.target.bookId);
      reviewedBookId.dataset['reviewedBookId'] = review.target.bookId;
      identityDetails.append(
        element('dt', undefined, '目标图书'),
        element('dd', undefined, review.target.label),
        element('dt', undefined, '目标内部编号'),
        element('dd', undefined, review.target.internalNumber ?? '未设置'),
        element('dt', undefined, '稿件关系'),
        element('dd', undefined, review.target.relationshipLabel),
      );
      identityExact.push(
        element('dt', undefined, '目标图书 ID'),
        reviewedBookId,
        element('dt', undefined, '目标稳定标识'),
        element('dd', 'technical-identity', review.target.stableIdentity),
      );
    }
    identityDetails.append(
      element('dt', undefined, '本地来源'),
      element('dd', undefined, review.source.displayName),
      ...(technicalLayerVisible ? [element('dt', undefined, '来源边界'), element('dd', undefined, review.source.provenanceLabel)] : []),
      element('dt', undefined, technicalLayerVisible ? '文件大小' : ''),
      sourceBytes,
      element('dt', undefined, '最终动作'),
      element('dd', undefined, finalActionLabel),
    );
    identityExact.push(element('dt', undefined, '来源 SHA-256'), sourceDigest);
    identity.append(identityDetails, technicalDetails(undefined, ...identityExact));
    content.append(identity);
    if (review.identityFindings.length > 0) {
      content.append(identityFindingDisclosure(review.identityFindings, review.target.label));
    }

    if (review.reviewDigest !== null) {
      const commitBar = element('section', 'commit-bar');
      const acceptedDegradation = review.degradationDecision.state === 'accepted-complete-set';
      const explanation = element('p', undefined, commitNote(acceptedDegradation));
      const commitButton = button(finalActionLabel, 'primary', async () => {
        const follow = shellNavigation.route();
        for (const control of commitBar.querySelectorAll<HTMLButtonElement>('button')) control.disabled = true;
        setStatus(technicalWords(review.target.kind === 'existing-book' ? '正在原子导入首份稿件…' : '正在原子提交图书与稿件记录…', '正在导入…'), 'busy');
        try {
          const result = await rendererApi.commitNewBookImport({
            draftId: review.draftId,
            expectedDraftVersion: review.draftVersion,
            reviewDigest: review.reviewDigest!,
            commitAttemptId: review.commitAttemptId,
          });
          await presentImportCompletion(result, recoveryReturn, follow);
        } catch (error) {
          if (
            hasErrorCode(error, 'IMPORT_COMMIT_OUTCOME_UNCERTAIN') ||
            hasErrorCode(error, 'REVIEW_CHANGED') ||
            hasErrorCode(error, 'SNAPSHOT_RESELECTION_REQUIRED') ||
            hasErrorCode(error, 'DRAFT_VERSION_CHANGED')
          ) {
            if (follow.isCurrent()) await initializeStartup(); else setStatus(rendererErrorMessage(error, '导入未完成。'), 'error');
            return;
          }
          for (const control of commitBar.querySelectorAll<HTMLButtonElement>('button')) control.disabled = false;
          setStatus(rendererErrorMessage(error, '导入未完成，请重试。'), 'error');
        }
      });
      const actions = element('div', 'button-row compact-actions');
      actions.append(
        commitButton,
        returnToEditingAction(review, recoveryReturn),
        button('取消导入', 'quiet', () =>
          abandonAndContinue({ draftId: review.draftId, draftVersion: review.draftVersion }, recoveryReturn),
        ),
      );
      commitBar.append(explanation, actions);
      content.append(commitBar);
    } else {
      const actions = element('div', 'button-row');
      actions.append(
        returnToEditingAction(review, recoveryReturn),
        button('取消导入', 'quiet', () =>
          abandonAndContinue({ draftId: review.draftId, draftVersion: review.draftVersion }, recoveryReturn),
        ),
      );
      content.append(actions);
    }
    appendRecoveryReturnAction(content, recoveryReturn);
    replaceScreen('review', content);
  }

  return { listSection, reimportRangeLine, renderManuscriptReimportReview, renderReview, renderSourceImportReview, renderTargetChoice };
}
