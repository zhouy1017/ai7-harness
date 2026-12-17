import { reportResult } from './notifications.js';
import { navigation, focusAfterLoad, type NavigationCheckpoint } from './navigation-generation.js';
import { technicalWords, technicalLayerVisible } from './technical-layer.js';
import { localInstantLabel } from './plan-preview-labels.js';
import { recoveryIdentityRows } from './technical-layer-labels.js';
import { DOCUMENT_STATUS_LINES, showRestoreStands } from './production-document-labels.js';
import { WORD_IMPORT_MODE_NAMES } from './import-fidelity-labels.js';
import type { createImportReview, RecoveryReturnContext } from './import-review.js';
import type {
  BookWorkbenchRoute, ContinueImportProjection, HistoricalRevisionProjection, ImportDraftRecoveryProjection, ImportStartupProjection,
  ManuscriptReimportCommitProjection, ManuscriptWindowProjection, PriorWorkItemProjection, RecoveryComparisonProjection,
  RecoveryRestorationProjection, RecoverySelection, RecoveryWindowProjection, RendererApi, ResolvedBookWorkbenchRoute, StagedImportProjection,
  ImportCommitProjection,
} from '../shared/protocol.js';

type ImportReviewScreens = ReturnType<typeof createImportReview>;

interface Options {
  element: <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => HTMLElementTagNameMap[K];
  button: (label: string, className: 'primary' | 'secondary' | 'quiet', action: () => void | Promise<void>) => HTMLButtonElement;
  setStatus: (message: string, tone?: 'busy' | 'success' | 'error') => void;
  api: RendererApi;
  rendererErrorMessage: (error: unknown, fallback: string) => string;
  panel: () => HTMLElement;
  technicalDetails: (gridClass: string | undefined, ...rows: ReadonlyArray<HTMLElement>) => HTMLElement;
  instantValue: (iso: string) => HTMLElement;
  replaceScreen: (state: string, content: HTMLElement, place?: import('./shell.js').ShellPlace | null) => void;
  agentWorkspaceReturns: WeakMap<HTMLElement, () => void | Promise<void>>;
  appendRecoveryReturnAction: (content: HTMLElement, context: RecoveryReturnContext | undefined) => void;
  sourceCard: (staged: StagedImportProjection) => HTMLElement;
  renderError: (error: unknown, retry: () => void) => void;
  initializeStartup: () => Promise<void>;
  openEditorWindow: (initialWindow: ManuscriptWindowProjection, bookTitle: string, recoveryAttentionId?: string, entryNotice?: string, openMarkId?: string,
    reimport?: ManuscriptReimportCommitProjection, navigationRoute?: NavigationCheckpoint) => Promise<void>;
  renderBookManuscript: (bookId: string, bookTitle: string) => Promise<NavigationCheckpoint | undefined>;
  renderResolvedBookWorkbenchRoute: (route: ResolvedBookWorkbenchRoute) => Promise<void>;
  requestBookWorkbenchRoute: (route: BookWorkbenchRoute, onRequestingWindow?: (resolved: ResolvedBookWorkbenchRoute) => Promise<void>) => Promise<void>;
  renderStartupProjection: (startup: ImportStartupProjection, recoveryReturn?: RecoveryReturnContext, navigationRoute?: NavigationCheckpoint) => Promise<void>;
  renderLandingFromAuthority: (priorWork: ReadonlyArray<PriorWorkItemProjection>, recoveryReturn?: RecoveryReturnContext, navigationRoute?: NavigationCheckpoint) => Promise<void>;
  renderTargetChoice: ImportReviewScreens['renderTargetChoice'];
  renderManuscriptReimportReview: ImportReviewScreens['renderManuscriptReimportReview'];
  renderSourceImportReview: ImportReviewScreens['renderSourceImportReview'];
  renderReview: ImportReviewScreens['renderReview'];
  renderImported: (result: ImportCommitProjection, recoveryReturn?: RecoveryReturnContext) => void;
}

/**
 * The screens that stand between an interruption and the editor's work: choosing what to restore a manuscript from,
 * reading it first, reading an old revision, and continuing or abandoning an import that was cut off.
 */
export function createRecoveryScreens(state: Options) {
  const {
    element, button, setStatus, api, rendererErrorMessage, panel, technicalDetails, instantValue, replaceScreen, agentWorkspaceReturns,
    appendRecoveryReturnAction, sourceCard, renderError, initializeStartup, openEditorWindow, renderBookManuscript, renderResolvedBookWorkbenchRoute,
    requestBookWorkbenchRoute, renderStartupProjection, renderLandingFromAuthority, renderTargetChoice, renderManuscriptReimportReview,
    renderSourceImportReview, renderReview, renderImported,
  } = state;

function recoveryTone(access: ImportDraftRecoveryProjection['originalFileAccess']['state']): string {
  return access === 'available-exact' ? 'success-note' : 'attention-note';
}

function recoveryCandidateCard(
  candidate: RecoveryComparisonProjection['journal'] | RecoveryComparisonProjection['checkpoint'] |
    Extract<RecoveryComparisonProjection['snapshot'], { state: 'eligible' }>['candidate'],
  onSelect: (selection: RecoverySelection, candidate: RecoveryComparisonProjection['journal'] |
    RecoveryComparisonProjection['checkpoint'] |
    Extract<RecoveryComparisonProjection['snapshot'], { state: 'eligible' }>['candidate']) => void,
): HTMLElement {
  const label = element('label', 'recovery-candidate choice');
  label.dataset['recoveryCandidate'] = candidate.kind;
  const radio = element('input');
  radio.type = 'radio';
  radio.name = 'recovery-source';
  radio.value = candidate.candidateId;
  radio.checked = false;
  radio.setAttribute('aria-label', candidate.title);
  const copy = element('span');
  copy.append(element('strong', undefined, candidate.title));
  const details = element('dl', 'recovery-candidate-details');
  const revisionIdentity = element('dd', 'technical-identity', candidate.revisionId);
  revisionIdentity.dataset['candidateRevisionId'] = candidate.revisionId;
  const revisionDigest = element('dd', 'technical-identity', candidate.revisionDigest);
  revisionDigest.dataset['candidateRevisionDigest'] = candidate.revisionDigest;
  // Ordinary mode keeps the candidate's time, what it restores and its real risk (Issue #1431 item 26); the chain,
  // boundary and verification facts stay in the developer layer.
  details.append(...(technicalLayerVisible ? [
    element('dt', undefined, '修订版'), element('dd', undefined, candidate.revisionLabel),
    element('dt', undefined, '持久边界'), element('dd', undefined, `修订日志序号 ${candidate.journalSequence} · ${localInstantLabel(candidate.durableAt)}`),
    element('dt', undefined, '覆盖范围'), element('dd', undefined, candidate.coveredChangeExtent),
    element('dt', undefined, '校验'), element('dd', undefined, candidate.verification),
    element('dt', undefined, '限制'), element('dd', undefined, candidate.limitation),
  ] : [
    element('dt', undefined, '保存时间'), element('dd', undefined, localInstantLabel(candidate.durableAt)),
    element('dt', undefined, '恢复内容'), element('dd', undefined, candidate.kind === 'journal'
      ? '包含最近保存的全部修改。'
      : candidate.kind === 'checkpoint' ? '只包含上一个保存点的文字；之后的修改不会恢复，但也不会被删除。' : '只包含该里程碑时的文字；之后的修改不会恢复。'),
  ]));
  const exact = [
    element('dt', undefined, '修订版身份'), revisionIdentity,
    element('dt', undefined, '修订摘要'), revisionDigest,
    element('dt', undefined, '持久边界（精确时间）'), element('dd', 'technical-identity', candidate.durableAt),
  ];
  if (candidate.snapshotId !== null) {
    const snapshotIdentity = element('dd', 'technical-identity', candidate.snapshotId);
    snapshotIdentity.dataset['snapshotId'] = candidate.snapshotId;
    exact.push(element('dt', undefined, '快照身份'), snapshotIdentity);
  }
  // This disclosure sits inside the candidate's `<label>`, and after its radio. Both matter: `<details>`
  // is interactive content, so a click on the summary never runs the label's activation behavior and can
  // never select this recovery source on the reader's behalf (V2-UX-LAYER-007); and coming after the
  // radio, it adds no tab stop before the choice itself.
  copy.append(details, technicalDetails('recovery-candidate-details', ...exact));
  radio.addEventListener('change', () => {
    if (!radio.checked) return;
    onSelect(candidate.kind === 'snapshot'
      ? { kind: 'snapshot', snapshotId: candidate.snapshotId }
      : { kind: candidate.kind }, candidate);
  });
  label.append(radio, copy);
  return label;
}

function focusRecoveryHeading(content: HTMLElement): void {
  const heading = content.querySelector<HTMLElement>('h2');
  if (!heading) return;
  heading.tabIndex = -1;
  const page = navigation.read(content);
  requestAnimationFrame(() => { if (page.isCurrent()) focusAfterLoad(heading); });
}

function renderManuscriptRecovery(recovery: RecoveryComparisonProjection): void {
  let selection: RecoverySelection | undefined;
  const content = panel();
  content.classList.add('manuscript-recovery-panel');
  const sectionLabel = element('p', 'section-label', `${technicalWords('稿件恢复优先', '稿件恢复')} · ${recovery.unresolvedCount} 项待确认`);
  const heading = element('h2', undefined, '先确认中断后的稿件状态');
  const lede = element('p', 'lede', technicalWords(recovery.snapshot.state === 'eligible'
    ? '系统不会替你选择恢复来源。三个已校验证据保持并列，恢复只会形成新的后代修订版。'
    : '系统不会替你选择恢复来源。当前两个可选证据保持并列；快照状态另行披露，恢复只会形成新的后代修订版。',
  '请选择要恢复的稿件。恢复会保存为新版本，原有内容不会被删除。'));
  content.append(sectionLabel, heading, lede);
  const identity = element('section', 'source-card recovery-identity');
  const identityDetails = element('dl');
  // This card takes the demoting rank but no disclosure of its own. A `<summary>` is focusable and this
  // card sits between the heading and the recovery radiogroup, so a disclosure here puts a tab stop in
  // front of the screen's primary decision — the choice a recovery screen exists to present. The
  // candidates' own disclosures sit after their radio and cost the reader nothing.
  const durableBoundary = instantValue(recovery.lastDurableEditBoundary.durableAt);
  if (technicalLayerVisible) durableBoundary.prepend(`修订日志序号 ${recovery.lastDurableEditBoundary.journalSequence} · `);
  identityDetails.append(
    ...recoveryIdentityRows(recovery).flatMap(([term, value]) => [element('dt', undefined, term), element('dd', technicalLayerVisible && term === '稿件' ? 'technical-identity' : undefined, value)]),
    element('dt', undefined, technicalWords('最后持久写入边界', '最近保存时间')), durableBoundary,
    ...(technicalLayerVisible ? [element('dt', undefined, '覆盖范围'), element('dd', undefined, recovery.lastDurableEditBoundary.coveredChangeExtent)] : []),
  );
  identity.append(element('h3', undefined, technicalWords('精确受影响稿件', '受影响的稿件')), identityDetails,
    element('p', 'uncertain-support', technicalWords(recovery.lastDurableEditBoundary.uncertainty, '最近保存之后输入的文字可能没有保存下来。')));
  content.append(identity);

  const choices = element('fieldset', 'recovery-comparison');
  choices.setAttribute('role', 'radiogroup');
  choices.setAttribute('aria-label', technicalWords('恢复来源比较', '可恢复的稿件'));
  const legend = element('legend', undefined, technicalWords('选择一个证据来源', '选择要恢复的稿件'));
  choices.append(legend);
  const cards = element('div', 'recovery-candidate-grid');
  cards.dataset['eligibleCandidateCount'] = recovery.snapshot.state === 'eligible' ? '3' : '2';
  const consequence = element('p', 'recovery-selection-consequence');
  consequence.hidden = true;
  consequence.setAttribute('aria-live', 'polite');
  const view = button('仅查看', 'secondary', () => {
    if (selection) void openRecoveryViewer(recovery, selection, { kind: 'start' });
  });
  const restore = button('恢复为新版本', 'primary', async () => {
    if (!selection) return;
    view.disabled = true;
    restore.disabled = true;
    defer.disabled = true;
    setStatus(technicalWords('正在原子创建恢复后代修订版…', '正在恢复…'), 'busy');
    let restored: RecoveryRestorationProjection;
    try {
      restored = await api.restoreRecovery({
        attentionId: recovery.attentionId,
        expectedAttentionVersion: recovery.attentionVersion,
        selection,
      });
    } catch (error) {
      // Only a restore that did not happen can be tried again.
      setStatus(rendererErrorMessage(error, '恢复未完成。'), 'error');
      view.disabled = false;
      restore.disabled = false;
      defer.disabled = false;
      return;
    }
    // The restore is committed and its claim released: it is said as done however its window draws, and a document's
    // text, which no version holds yet, in the document's words (Issue #543 follow-up).
    const onDocument = restored.window.deliverable === 'production-document';
    let unopened: unknown;
    try {
      await openEditorWindow(restored.window, recovery.bookTitle);
      setStatus(onDocument ? DOCUMENT_STATUS_LINES.recovered : `已恢复为新版本${technicalWords(` ${restored.descendantRevisionLabel}`)}`, 'success');
      return;
    } catch (error) {
      unopened = error;
    }
    // The Book's own place for what was restored stands in for its window: 交付物 for a document, the workbench for the
    // manuscript.
    const openBook = async (): Promise<void> => {
      if (onDocument) {
        // A derivative document lives on 稿件 (Issue #1403): its switcher opens it again.
        await renderBookManuscript(recovery.bookId, recovery.bookTitle);
        setStatus(DOCUMENT_STATUS_LINES.recoveredNotOpened, 'error');
        return;
      }
      await renderResolvedBookWorkbenchRoute({ kind: 'book', bookId: recovery.bookId, bookTitle: recovery.bookTitle });
      setStatus(`已恢复为新版本${technicalWords(` ${restored.descendantRevisionLabel}`)}，但稿件没能打开：${rendererErrorMessage(unopened, '请从图书再打开它。')}`, 'error');
    };
    try {
      await openBook();
    } catch (error) {
      // Neither drew (Issue #551). The restore stands, so the recovery's own choices are no longer the editor's: they close,
      // the screen stays, no longer busy, and offers again where the restore lives — 交付物 for a document, the Book for the
      // manuscript — as 打开稿件 does when it fails, with focus on it (Issue #582).
      choices.disabled = true;
      consequence.hidden = true;
      // Nothing waits on the editor's confirmation any more (Issues #593, #603), so the screen's words stop asking for a
      // decision.
      showRestoreStands({ sectionLabel, heading, lede, legend });
      const reopen = button(onDocument ? '打开稿件' : '打开图书', 'primary', async () => {
        reopen.disabled = true;
        setStatus(onDocument ? '正在打开稿件…' : '正在打开图书…', 'busy');
        try {
          await openBook();
        } catch (again) {
          reopen.disabled = false;
          setStatus(onDocument
            ? `${DOCUMENT_STATUS_LINES.recoveredRetryFailed}${rendererErrorMessage(again, '无法打开稿件。')}`
            : `已恢复为新版本${technicalWords(` ${restored.descendantRevisionLabel}`)}，但图书还是没能打开：${rendererErrorMessage(again, '无法打开图书。')}`, 'error');
        }
      });
      actions.replaceChildren(reopen);
      reopen.focus();
      setStatus(onDocument
        ? DOCUMENT_STATUS_LINES.recoveredNothingOpened
        : `已恢复为新版本${technicalWords(` ${restored.descendantRevisionLabel}`)}，但稿件和图书都没能打开：${rendererErrorMessage(error, '可以再打开图书。')}`, 'error');
    }
  });
  const selected = (
    next: RecoverySelection,
    candidate: RecoveryComparisonProjection['journal'] | RecoveryComparisonProjection['checkpoint'] |
      Extract<RecoveryComparisonProjection['snapshot'], { state: 'eligible' }>['candidate'],
  ): void => {
    selection = next;
    consequence.textContent = technicalWords(`将以“${candidate.title}”形成当前分支的新后代修订版；来源修订身份 ${candidate.revisionId}，摘要 ${candidate.revisionDigest}。既有历史与稿件固定点保持原位，且不会自动创建里程碑。`,
      `将按“${candidate.title}”恢复为新版本；原有内容保持不变。`);
    consequence.dataset['selectedCandidate'] = candidate.kind;
    consequence.hidden = false;
    view.disabled = false;
    restore.disabled = false;
  };
  cards.append(recoveryCandidateCard(recovery.journal, selected), recoveryCandidateCard(recovery.checkpoint, selected));
  if (recovery.snapshot.state === 'eligible') {
    cards.append(recoveryCandidateCard(recovery.snapshot.candidate, selected));
  }
  choices.append(cards);
  content.append(choices);
  if (recovery.snapshot.state !== 'eligible') {
    const unavailable = element('section', 'recovery-snapshot-disclosure');
    unavailable.dataset['snapshotState'] = recovery.snapshot.state;
    const snapshotWords = recovery.snapshot.state === 'none' || recovery.snapshot.verification === recovery.snapshot.limitation
      ? recovery.snapshot.limitation
      : `${recovery.snapshot.verification.replace(/。$/u, '')}；${recovery.snapshot.limitation}`;
    unavailable.append(element('strong', undefined, '独立恢复快照不可作为本次选择'), element('p', undefined, snapshotWords));
    content.append(unavailable);
  }
  content.append(consequence);
  view.disabled = true;
  restore.disabled = true;
  const defer = button('稍后处理', 'quiet', async () => {
    const origin = navigation.route();
    view.disabled = true;
    restore.disabled = true;
    defer.disabled = true;
    setStatus('正在保留恢复待确认状态…', 'busy');
    try {
      const deferred = await api.deferRecovery({
        attentionId: recovery.attentionId,
        expectedAttentionVersion: recovery.attentionVersion,
      });
      setStatus(deferred.completionLabel, 'success');
      if (!origin.isCurrent()) return;
      await api.leaveBookWorkbench();
      if (!origin.isCurrent()) return;
      const recoveryReturn = {
        attentionId: deferred.attentionId,
        attentionVersion: deferred.attentionVersion,
        bookTitle: recovery.bookTitle,
      } satisfies RecoveryReturnContext;
      if (deferred.next.state === 'import') await renderStartupProjection(deferred.next.startup, recoveryReturn, origin);
      else await renderLandingFromAuthority(deferred.next.priorWork, recoveryReturn, origin);
    } catch (error) {
      setStatus(rendererErrorMessage(error, '恢复待确认状态未能保留。'), 'error');
      view.disabled = selection === undefined;
      restore.disabled = selection === undefined;
      defer.disabled = false;
    }
  });
  const actions = element('div', 'button-row recovery-decision-actions');
  actions.append(view, defer, restore);
  content.append(actions,
    element('p', 'field-note', technicalWords('恢复不会改写、删除或移动既有修订版、修订日志、里程碑、恢复快照或稿件固定点。', '恢复不会删除原有内容或里程碑版本。')));
  replaceScreen('manuscript-recovery', content);
  focusRecoveryHeading(content);
  setStatus(recovery.status === 'deferred' ? '恢复待确认状态仍然有效' : technicalWords('等待你比较并明确选择恢复来源', '请选择要恢复的稿件'));
}

async function openRecoveryViewer(
  recovery: RecoveryComparisonProjection,
  selection: RecoverySelection,
  target: { kind: 'start' } | { kind: 'after'; position: number },
): Promise<void> {
  const current = navigation.begin();
  setStatus(technicalWords('正在读取有界只读恢复窗口…', '正在打开…'), 'busy');
  try {
    const projection = await api.viewRecoveryCandidate({
      attentionId: recovery.attentionId, expectedAttentionVersion: recovery.attentionVersion,
      selection, target,
    });
    if (current.isCurrent()) renderRecoveryViewer(recovery, projection);
  } catch (error) {
    if (!navigation.errorIsCurrent(error, current)) return;
    setStatus(rendererErrorMessage(error, technicalWords('无法读取恢复证据。', '无法打开这份稿件。')), 'error');
  }
}

function renderRecoveryViewer(recovery: RecoveryComparisonProjection, projection: RecoveryWindowProjection): void {
  const content = panel();
  content.classList.add('recovery-viewer');
  content.append(
    element('p', 'section-label', technicalWords('仅查看 · 永久只读', '仅查看')),
    element('h2', undefined, projection.title),
    element('p', 'lede', technicalWords(`${projection.revisionLabel} · 只读`, '查看时不能编辑')),
  );
  const blocks = element('article', 'recovery-readonly-blocks');
  blocks.setAttribute('aria-label', technicalWords('恢复证据只读内容窗口', '稿件内容'));
  for (const block of projection.blocks) {
    const node = element(block.kind === 'paragraph' || block.kind === 'note' ? 'p' : block.kind === 'title' ? 'h1' : 'h2', undefined, block.text);
    node.dataset['blockId'] = block.blockId;
    blocks.append(node);
  }
  content.append(blocks);
  const actions = element('div', 'button-row');
  actions.append(button('返回比较', 'secondary', () => renderManuscriptRecovery(recovery)));
  if (projection.nextTarget !== null) {
    actions.append(button(technicalWords('查看下一窗口', '继续往下看'), 'quiet', () =>
      openRecoveryViewer(recovery, projection.selection, projection.nextTarget!)));
  }
  content.append(actions);
  replaceScreen('recovery-viewer', content);
  focusRecoveryHeading(content);
  setStatus(technicalWords('正在仅查看已选择的恢复证据；普通编辑保持关闭', '正在查看，查看时不能编辑'));
}

function renderHistoricalRevision(projection: HistoricalRevisionProjection): void {
  if (!projection.readOnly || projection.blocks.length === 0 || projection.blocks.length > 32) {
    throw new Error('AI7_HISTORICAL_REVISION_INVALID');
  }
  const content = panel();
  content.classList.add('recovery-viewer', 'historical-revision-viewer');
  content.dataset['bookId'] = projection.bookId;
  content.dataset['revisionId'] = projection.revisionId;
  content.dataset['readOnly'] = 'true';
  content.dataset['blockCount'] = String(projection.blocks.length);
  content.append(
    element('h2', undefined, technicalWords(`稿件修订版 ${projection.revisionLabel}`, '历史稿件')),
    element('p', 'lede', `${projection.position.label} · ${technicalWords('只读', '仅查看')}`),
  );
  const identity = element('section', 'source-card');
  const values = element('dl');
  // A durable record, so the absolute local time stays in the Decision Layer (V2-UX-COPY-011) and only
  // the exact instant joins the identities one step away.
  values.append(
    element('dt', undefined, '创建时间'), element('dd', undefined, localInstantLabel(projection.createdAt)),
  );
  identity.append(element('h3', undefined, technicalWords('不可变修订身份', '这份稿件')), values, technicalDetails(
    undefined,
    element('dt', undefined, '图书 ID'), element('dd', 'technical-identity', projection.bookId),
    element('dt', undefined, '稿件 ID'), element('dd', 'technical-identity', projection.manuscriptId),
    element('dt', undefined, '分支 ID'), element('dd', 'technical-identity', projection.branchId),
    element('dt', undefined, '修订版 ID'), element('dd', 'technical-identity', projection.revisionId),
    element('dt', undefined, '修订摘要'), element('dd', 'technical-identity', projection.revisionDigest),
    element('dt', undefined, '来源版本 ID'), element('dd', 'technical-identity', projection.sourceVersionId),
    element('dt', undefined, '创建时间（精确）'), element('dd', 'technical-identity', projection.createdAt),
  ));
  const blocks = element('article', 'recovery-readonly-blocks historical-revision-blocks');
  blocks.setAttribute('aria-label', technicalWords('历史修订版只读内容窗口', '历史稿件内容'));
  for (const block of projection.blocks) {
    const tag = block.kind === 'paragraph' || block.kind === 'note' ? 'p' : block.kind === 'title' ? 'h1' : 'h2';
    const node = element(tag, undefined, block.text);
    node.dataset['blockId'] = block.blockId;
    node.dataset['blockPosition'] = String(block.position);
    blocks.append(node);
  }
  content.append(identity, blocks);
  const actions = element('div', 'button-row');
  const returnToCurrent = button('返回当前工作状态', 'primary', async () => {
    returnToCurrent.disabled = true;
    setStatus('正在返回当前可编辑工作状态…', 'busy');
    try {
      await requestBookWorkbenchRoute(
        { kind: 'book', bookId: projection.bookId },
        async (route) => {
          const currentRoute = navigation.route();
          if (route.kind !== 'book' || route.bookId !== projection.bookId) {
            throw new Error('AI7_WORKBENCH_ROUTE_INVALID');
          }
          const current = await api.getManuscriptWindow({
            manuscriptId: projection.manuscriptId,
            branchId: projection.branchId,
            cursor: null,
          });
          if (!currentRoute.isCurrent()) return;
          if (current.bookId !== projection.bookId) throw new Error('AI7_WORKBENCH_ROUTE_INVALID');
          await openEditorWindow(current, projection.bookTitle, undefined, undefined, undefined, undefined, currentRoute);
        },
      );
    } catch (error) {
      returnToCurrent.disabled = false;
      setStatus(rendererErrorMessage(error, '无法返回当前工作状态。'), 'error');
    }
  });
  returnToCurrent.dataset['returnToCurrentRevision'] = projection.revisionId;
  actions.append(returnToCurrent);
  const showPage = async (cursor: string): Promise<void> => {
    const current = navigation.begin();
    setStatus('正在读取下一段只读修订内容…', 'busy');
    try {
      const next = await api.getHistoricalRevision({ revisionId: projection.revisionId, cursor });
      if (!current.isCurrent()) return;
      renderHistoricalRevision(next);
    } catch (error) {
      if (navigation.errorIsCurrent(error, current)) setStatus(rendererErrorMessage(error, '无法读取只读修订内容。'), 'error');
    }
  };
  if (projection.previousCursor) actions.append(button('上一窗口', 'quiet', () => showPage(projection.previousCursor!)));
  if (projection.nextCursor) actions.append(button('下一窗口', 'quiet', () => showPage(projection.nextCursor!)));
  content.append(actions);
  replaceScreen('historical-revision', content, { bookId: projection.bookId, title: projection.bookTitle, section: 'overview' });
  agentWorkspaceReturns.set(content, () => renderHistoricalRevision(projection));
  focusRecoveryHeading(content);
  setStatus(technicalWords(`只读历史修订版已打开；${projection.position.label}。`, `已打开历史稿件；${projection.position.label}。`));
}

function renderContinuation(
  continuation: ContinueImportProjection,
  recoveryReturn?: RecoveryReturnContext,
): void {
  if (continuation.state === 'target-review-required') {
    setStatus(continuation.reviewInvalidated ? '旧复核已失效，需要重新确认' : '暂存快照已重新校验', 'success');
    renderTargetChoice(continuation.staged, null, continuation.notice, recoveryReturn);
    return;
  }
  if (continuation.state === 'review-ready') {
    setStatus('暂存快照与导入前复核已重新校验', 'success');
    if ('comparison' in continuation.review) {
      renderManuscriptReimportReview(continuation.review, continuation.notice, recoveryReturn);
    } else if ('retainedBoundary' in continuation.review) {
      renderSourceImportReview(continuation.review, continuation.notice, recoveryReturn);
    } else {
      renderReview(continuation.review, continuation.notice, recoveryReturn);
    }
    return;
  }
  if (continuation.state === 'committed-recovered') {
    setStatus('已确认：中断前的导入已经完成', 'success');
    renderImported(continuation.result, recoveryReturn);
    return;
  }
  renderImportRecovery(continuation.recovery, recoveryReturn);
}

async function abandonAndContinue(
  recovery: Pick<ImportDraftRecoveryProjection, 'draftId' | 'draftVersion'>,
  recoveryReturn?: RecoveryReturnContext,
): Promise<void> {
  const origin = navigation.route();
  setStatus(technicalWords('正在核对提交证据并放弃非权威草稿…', '正在放弃本次导入…'), 'busy');
  try {
    const startup = await api.abandonImportDraft({
      draftId: recovery.draftId,
      expectedDraftVersion: recovery.draftVersion,
    });
    setStatus(startup.state === 'none' ? technicalWords('已放弃导入草稿并安全清理暂存引用', '已放弃本次导入') : technicalWords('已核对导入状态', '已更新导入状态'), 'success');
    if (origin.isCurrent()) await renderStartupProjection(startup, recoveryReturn, origin);
  } catch (error) {
    renderError(error, () => void initializeStartup());
  }
}

function renderImportRecovery(
  recovery: ImportDraftRecoveryProjection,
  recoveryReturn?: RecoveryReturnContext,
): void {
  const uncertain = recovery.kind === 'outcome-uncertain';
  const cleanup = recovery.kind === 'abandonment-cleanup';
  const content = panel();
  content.classList.add('recovery-panel');
  content.append(
    element(
      'p',
      'section-label',
      technicalWords(cleanup ? '启动恢复 · 持久放弃清理' : uncertain ? '启动恢复 · 原子结果待确认' : '启动恢复 · 非权威导入草稿', '上次导入未完成'),
    ),
    element('h2', undefined, cleanup ? '放弃清理尚未完成' : uncertain ? '导入提交结果待确认' : '发现未完成的导入'),
    element(
      'p',
      'lede',
      cleanup
        ? technicalWords('放弃意图已经持久化。系统已阻止继续导入和任何新的权威引用；只有在暂存字节与权威记录都完成安全清理后才会报告成功。', '已放弃这次导入，但临时文件尚未清理完；请重试清理。')
        : uncertain
        ? technicalWords('本地证据目前无法证明这次原子提交已经完成或确定未提交。为避免重复图书或误删来源，系统已阻止重试、放弃和暂存清理。', '暂时无法确认这次导入是否已完成。为避免重复导入，请先不要重试或删除文件。')
        : technicalWords('启动不会替你继续、选择目标或提交。请明确选择继续导入或放弃。', '可以继续导入，或放弃本次导入。'),
    ),
  );
  const summary = element('section', 'source-card recovery-summary');
  summary.append(element('h3', undefined, recovery.sourceDisplayName));
  const details = element('dl');
  details.append(
    element('dt', undefined, '状态'),
    element(
      'dd',
      undefined,
      cleanup
        ? technicalWords('持久放弃清理 · 阻止继续与新权威引用', '正在清理')
        : uncertain
        ? technicalWords('非权威草稿 · 提交结果待确认', '导入结果待确认')
        : recovery.snapshotState === 'complete'
          ? technicalWords('完整暂存快照 · 尚未形成导入权威', '可以继续导入')
          : technicalWords('暂存不完整或损坏 · 需要精确重选', '临时文件不完整，请重新选择原文件'),
    ),
    element('dt', undefined, '上次完成位置'),
    element(
      'dd',
      undefined,
      recovery.lastCompletedStep === 'abandonment-cleanup'
        ? technicalWords('已持久化放弃与安全清理意图', '已放弃')
        : recovery.lastCompletedStep === 'review'
        ? '导入前复核'
        : recovery.lastCompletedStep === 'commit-attempt'
          ? technicalWords('已持久化提交尝试，尚未证明提交', '正在导入')
          : recovery.lastCompletedStep === 'commit-outcome-uncertain'
            ? technicalWords('原子提交边界', '正在导入')
            : technicalWords('本地暂存与预检', '已读取文件'),
    ),
    ...(recovery.reviewedTitle
      ? [element('dt', undefined, technicalWords('已复核书名', '书名')), element('dd', undefined, recovery.reviewedTitle)]
      : []),
    ...(recovery.targetLabel
      ? [element('dt', undefined, technicalWords('已复核目标', '导入到')), element('dd', undefined, recovery.targetLabel)]
      : []),
    ...(recovery.targetBookId && technicalLayerVisible
      ? [element('dt', undefined, '已复核图书 ID'), element('dd', 'technical-identity', recovery.targetBookId)]
      : []),
    ...(recovery.relationshipLabel
      ? [element('dt', undefined, technicalWords('已复核关系', '导入方式')), element('dd', undefined, recovery.relationshipLabel)]
      : []),
  );
  summary.append(details);
  if (!cleanup) summary.append(element('p', recoveryTone(recovery.originalFileAccess.state), recovery.originalFileAccess.label));
  content.append(summary);
  if (cleanup) {
    const support = element('section', 'uncertain-support');
    support.append(
      element('h3', undefined, technicalWords('安全清理状态', '清理状态')),
      ...(technicalLayerVisible ? [element('p', undefined, `状态代码：${recovery.supportCode ?? 'ABANDON_CLEANUP_PENDING'}`)] : []),
      element('p', 'field-note', technicalWords('此状态不包含暂存正文或原始文件路径，请保留 Agent Data Root；重试会继续同一个持久清理意图，不会创建第二次放弃或导入。', '清理尚未完成，请保留 AI7 数据并重试；重试会继续原操作，不会重复导入或放弃。')),
    );
    const actions = element('div', 'button-row recovery-actions');
    actions.append(button('重试放弃清理', 'primary', () => abandonAndContinue(recovery, recoveryReturn)));
    content.append(support, actions);
    appendRecoveryReturnAction(content, recoveryReturn);
    replaceScreen('import-cleanup', content);
    setStatus(technicalWords('放弃清理尚未完成；已阻止继续导入和新权威引用', '清理尚未完成，请重试'), 'error');
    return;
  }
  if (recovery.staged) content.append(sourceCard(recovery.staged));
  const recoveredWord = recovery.staged?.wordTrackedChanges;
  if (recoveredWord?.compatibility === 'ready' && recoveredWord.savedChoice !== null) {
    const choice = recoveredWord.savedChoice;
    const saved = element('section', 'review-section');
    saved.dataset['wordRecoveredMode'] = choice.mode; saved.dataset['wordRecoveredLearning'] = String(choice.learnFromEdits);
    saved.append(element('h3', undefined, '已保存的 Word 导入选择'), element('p', undefined, `导入方式：${WORD_IMPORT_MODE_NAMES[choice.mode]}`),
    element('p', undefined, choice.mode === 'suggestions'
      ? technicalWords('撤销原修订后的阅读作为基线，原修订保留为建议。', '原修订将作为待处理的修改建议。') : technicalWords('已单独确认：接受原修订后的阅读作为基线。', '导入修订后的正文。')),
    element('p', undefined, choice.learnFromEdits ? technicalWords('已选择学习这些编辑改动；提交时仍会校验当前排除设置。', '允许学习这些修改。') : technicalWords('已关闭本次编辑改动学习。', '不学习这些修改。')));
    content.append(saved);
  }

  if (uncertain) {
    const support = element('section', 'uncertain-support');
    support.append(
      element('h3', undefined, technicalWords('本地恢复与支持信息', '需要核对')),
      ...(technicalLayerVisible ? [
        element('p', undefined, `草稿标识：${recovery.draftId}`),
        element('p', undefined, `提交尝试：${recovery.commitAttemptId ?? '未读取'}`),
        element('p', undefined, `状态代码：${recovery.supportCode ?? 'COMMIT_PROOF_INCONCLUSIVE'}`),
      ] : []),
      element('p', 'field-note', technicalWords('这些信息不包含暂存正文、数据库内容、截图、跟踪或网络请求，请保留 Agent Data Root 等待本地核对；不要重复导入或手动删除暂存文件。', '无法确认清理状态，请保留 AI7 数据等待核对，不要重复导入或删除暂存文件。')),
    );
    content.append(support);
    appendRecoveryReturnAction(content, recoveryReturn);
    replaceScreen('import-uncertain', content);
    setStatus(technicalWords('导入提交结果待确认；已阻止重试、放弃和清理', '导入结果待确认'), 'error');
    return;
  }

  const actions = element('div', 'button-row recovery-actions');
  if (recovery.snapshotState === 'complete') {
    const abandonButton = button('放弃', 'secondary', () => abandonAndContinue(recovery, recoveryReturn));
    const continueButton = button('继续导入', 'primary', async () => {
      continueButton.disabled = true;
      abandonButton.disabled = true;
      setStatus(technicalWords('正在重新校验暂存字节、解析器、目标与复核…', '正在继续导入…'), 'busy');
      try {
        renderContinuation(
          await api.continueImportDraft({
            draftId: recovery.draftId,
            expectedDraftVersion: recovery.draftVersion,
          }),
          recoveryReturn,
        );
      } catch (error) {
        renderError(error, () => void initializeStartup());
      }
    });
    actions.append(continueButton, abandonButton);
  } else {
    const abandonButton = button('放弃', 'secondary', () => abandonAndContinue(recovery, recoveryReturn));
    const reselect = button('重新选择原文件', 'primary', async () => {
      reselect.disabled = true;
      abandonButton.disabled = true;
      setStatus(technicalWords('请选择与原暂存来源摘要精确一致的原文件…', '请重新选择同一个原文件…'), 'busy');
      try {
        const result = await api.reselectImportDraft({
          draftId: recovery.draftId,
          expectedDraftVersion: recovery.draftVersion,
        });
        if (result.status === 'cancelled') {
          renderImportRecovery(recovery, recoveryReturn);
          reportResult(setStatus, '已取消文件重选');
          return;
        }
        renderContinuation(result.continuation, recoveryReturn);
      } catch (error) {
        renderError(error, () => void initializeStartup());
      }
    });
    actions.append(reselect, abandonButton);
  }
  content.append(actions);
  appendRecoveryReturnAction(content, recoveryReturn);
  replaceScreen('import-recovery', content);
  setStatus('等待你选择继续导入或放弃');
}

  return { renderManuscriptRecovery, renderHistoricalRevision, renderImportRecovery, abandonAndContinue };
}
