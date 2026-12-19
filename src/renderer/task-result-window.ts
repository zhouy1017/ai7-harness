import { hydrateAnalysisRevision } from './analysis-paging.js';
import { historyRecovery } from './history-recovery.js';
import { technicalLayerVisible, technicalWords } from './technical-layer.js';
import { stateTerm } from './components/controls.js';
import { analysisMoreRanges } from './analysis-paging-labels.js';
import type {
  HydratedAnalysisRevisionProjection as BaselineAnalysisResultSetRevisionProjection,
  BookTaskItemProjection,
  DialogueProjection,
  GlobalAttentionTarget,
  RendererApi,
  ReviewRunProjection,
} from '../shared/protocol.js';
import { globalAttentionStateLabel, GLOBAL_ATTENTION_STATE_PILLS, globalAttentionObjectLabel } from './global-attention-labels.js';
import {
  ANALYSIS_RESULT_NOT_DONE,
  REVIEW_RESULT_NONE,
  REVIEW_RESULT_NOT_DONE,
  TASK_RESULT_CLOSE,
  TASK_RESULT_COLUMNS,
  TASK_RESULT_JUMP,
  TASK_RESULT_KIND,
  TASK_RESULT_LOADING,
  TASK_RESULT_OPEN,
  TASK_RESULT_ROWS,
  TASK_RESULT_UNAVAILABLE,
  analysisResultReadLine,
  analysisResultUnitLine,
  reviewResultFindingLine,
  reviewResultMoreLine,
  reviewResultPlaceLine,
  reviewResultReadLine,
  taskResultRangeTitle,
  taskResultTaskLine,
} from './task-panel-labels.js';
import {
  DIALOGUE_AUTHORITY_NOTE,
  DIALOGUE_HISTORY_DAMAGED,
  DIALOGUE_HISTORY_MISSING,
  DIALOGUE_OPEN_LABEL,
  DIALOGUE_STATE_LABELS,
  dialogueIncompleteLine,
} from './dialogue-labels.js';

/**
 * 查看结果 (Issue #423, plan slice S77a; V2-UX-TASK-045): a finished Task's result in a floating window over the manuscript,
 * as wide as the text column and level with it, so the reading position stays where it is. Its rows jump to where the
 * result stands — an analysis's reading ranges, a 审阅's findings — and every jump leaves 回到<位置> in the manuscript's
 * header. It reads the result as its own screen reads it and changes nothing.
 */
export interface TaskResultWindowOptions {
  /** The finished Task, as the 任务 panel lists it. */
  readonly entry: BookTaskItemProjection;
  readonly api: Pick<RendererApi, 'inspectBaselineAnalysis' | 'getAnalysisRevisionUnits' | 'getAnalysisRevisionOverview' | 'inspectReviewWorkspace' | 'inspectDialogue'>;
  /**
   * While the manuscript is on screen, its text column and the pane it scrolls in: the window takes the column's width and
   * stands at the top of the pane. `null` elsewhere, where the window stands in the middle of the screen.
   */
  column(): { readonly text: HTMLElement; readonly pane: HTMLElement } | null;
  /** 跳到: that paragraph of the manuscript the result was read from — and that mark's card, for a finding — leaving 回到<位置>. */
  jump(target: { manuscriptId: string | null; blockId: string; markId: string | null }): void;
  /** 在分析中打开 / 在审阅中打开: the Task's own screen. */
  openSurface(target: GlobalAttentionTarget, analysisRevisionId?: string): void;
  /** The window closed; `backToPanel` when the editor closed it, so the panel it came from opens again. */
  onClose(backToPanel: boolean): void;
  errorMessage(error: unknown, fallback: string): string;
}

export interface TaskResultWindow {
  readonly element: HTMLElement;
  close(backToPanel: boolean): void;
}

/** How many of a 审阅's findings the window lists; the rest are in 审阅. */
export const TASK_RESULT_FINDING_LIMIT = 20;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  if (tag === 'button') node.className = `${node.className} btn`.trim();
  return node;
}

let identities = 0;
function uid(prefix: string): string {
  identities += 1;
  return `task-result-${prefix}-${identities}`;
}

/** Where a reading range's result stands: its first cited place, or where an unread range begins. */
function unitBlockOf(unit: BaselineAnalysisResultSetRevisionProjection['units'][number]): string | null {
  if (unit.state === 'gap') return unit.gap.firstBlockId;
  return unit.entities.flatMap((entity) => entity.sourceRanges)[0]?.blockId
    ?? unit.events.flatMap((event) => event.sourceRanges)[0]?.blockId
    ?? unit.settingClaims.flatMap((claim) => claim.sourceRanges)[0]?.blockId
    ?? null;
}

export function openTaskResultWindow(options: TaskResultWindowOptions): TaskResultWindow {
  const { entry } = options;
  const isReview = entry.item.object.kind === 'review';
  // A dialogue Task's 回答 (Issue #52, S17a; TASK-044): its question and latest answer, read from the Harness Session Ledger.
  const isDialogue = entry.item.object.kind === 'dialogue';
  const isTask = entry.item.object.kind === 'task';
  const section = el('section', 'task-result-window');
  section.setAttribute('role', 'dialog');
  section.dataset['taskResult'] = 'loading';
  section.dataset['taskResultKind'] = isTask ? 'task' : isDialogue ? 'dialogue' : isReview ? 'review' : 'analysis';
  const bar = el('header', 'task-result-bar');
  const kind = el('span', 'task-result-kind', TASK_RESULT_KIND);
  const title = el('h3', 'task-result-title', globalAttentionObjectLabel(entry.item.object));
  const loading = el('span', undefined, ` · ${TASK_RESULT_LOADING}`);
  loading.setAttribute('role', 'status');
  title.append(loading);
  title.id = uid('title');
  title.tabIndex = -1;
  section.setAttribute('aria-labelledby', title.id);
  const pillTone = GLOBAL_ATTENTION_STATE_PILLS[entry.item.state];
  const pill = el('span', `state-term status-pill review-pill review-pill-${pillTone.tone}`, globalAttentionStateLabel(entry.item));
  pill.dataset['pillTone'] = pillTone.tone;
  pill.dataset['pillShape'] = pillTone.shape;
  const close = el('button', 'quiet task-result-close', TASK_RESULT_CLOSE);
  close.type = 'button';
  close.dataset['taskResultAction'] = 'close';
  bar.append(kind, title, pill, close);
  const body = el('div', 'task-result-body');
  const foot = el('footer', 'task-result-foot');
  const open = el('button', 'secondary', isTask ? '查看任务' : isDialogue ? DIALOGUE_OPEN_LABEL : isReview ? TASK_RESULT_OPEN.review : TASK_RESULT_OPEN.analysis);
  open.type = 'button';
  open.dataset['taskResultAction'] = 'open';
  const noFindings = el('span', 'task-result-no-findings', REVIEW_RESULT_NONE);
  noFindings.hidden = true;
  foot.append(noFindings, open);
  section.append(bar, body, foot);

  let closed = false;
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => place());

  /** As wide as the text column and at the top of its pane; in the middle of the screen when no manuscript is on it. */
  function place(): void {
    if (closed) return;
    const anchor = options.column();
    if (anchor === null || !anchor.text.isConnected || !anchor.pane.isConnected) {
      section.dataset['taskResultAligned'] = 'window';
      for (const property of ['left', 'width', 'top', 'max-height']) section.style.removeProperty(property);
      return;
    }
    const text = anchor.text.getBoundingClientRect();
    const pane = anchor.pane.getBoundingClientRect();
    const width = Math.max(240, Math.min(text.width, window.innerWidth - 16));
    section.dataset['taskResultAligned'] = 'column';
    section.style.left = `${Math.min(Math.max(8, text.left), Math.max(8, window.innerWidth - width - 8))}px`;
    section.style.width = `${width}px`;
    section.style.top = `${Math.max(8, pane.top + 8)}px`;
    section.style.maxHeight = `${Math.max(240, Math.min(pane.bottom, window.innerHeight) - Math.max(8, pane.top + 8) - 8)}px`;
  }

  const surface: TaskResultWindow = {
    element: section,
    close(backToPanel) {
      if (closed) return;
      closed = true;
      observer?.disconnect();
      window.removeEventListener('resize', place);
      section.remove();
      options.onClose(backToPanel);
    },
  };

  close.addEventListener('click', () => surface.close(true));
  section.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    surface.close(true);
  });
  open.addEventListener('click', () => {
    const target: GlobalAttentionTarget = entry.item.target;
    surface.close(false);
    options.openSurface(target, entry.result?.kind === 'analysis-revision' ? entry.result.revisionId : undefined);
  });

  /** The manuscript the result was read from: its jumps land there. */
  let manuscriptId: string | null = null;

  function jumpButton(blockId: string | null, markId: string | null): HTMLElement {
    if (blockId === null) return el('span', 'task-result-unlocated', '无位置');
    const button = el('button', 'quiet task-result-jump', TASK_RESULT_JUMP);
    button.type = 'button';
    button.dataset['taskResultJump'] = blockId;
    button.addEventListener('click', () => {
      surface.close(false);
      options.jump({ manuscriptId, blockId, markId });
    });
    return button;
  }

  function meta(read: string, notDone: string): HTMLElement {
    const list = el('dl', 'task-result-meta');
    list.append(
      el('dt', undefined, TASK_RESULT_ROWS.task), el('dd', undefined, taskResultTaskLine(entry)),
      el('dt', undefined, TASK_RESULT_ROWS.read), el('dd', undefined, read),
      // What a Task did not do is an invariant, kept for the developer layer (Issue #1431 item 48).
      ...(technicalLayerVisible ? [el('dt', undefined, TASK_RESULT_ROWS.notDone), el('dd', undefined, notDone)] : []),
    );
    return list;
  }

  function table(columns: ReadonlyArray<string>, rows: ReadonlyArray<HTMLTableRowElement>): HTMLTableElement {
    const node = el('table', 'task-result-table');
    const head = el('thead');
    const headRow = el('tr');
    for (const column of columns) headRow.append(el('th', undefined, column));
    head.append(headRow);
    const bodyRows = el('tbody');
    bodyRows.append(...rows);
    node.append(head, bodyRows);
    return node;
  }

  function showAnalysis(revision: BaselineAnalysisResultSetRevisionProjection): void {
    const list = el('ul', 'task-result-units');
    const rows = revision.units.map((unit) => {
      const heading = revision.sections.find((candidate) => candidate.unitOrdinals.includes(unit.unitOrdinal))?.headingText ?? null;
      const row = el('li', 'task-result-unit');
      row.dataset['taskResultUnit'] = String(unit.unitOrdinal);
      const place = el('div', 'task-result-place');
      place.append(jumpButton(unitBlockOf(unit), null));
      row.append(
        el('h4', undefined, taskResultRangeTitle(unit.unitOrdinal, heading)),
        stateTerm(analysisResultUnitLine(unit.state === 'gap' ? unit.gap : null), unit.state === 'gap' ? 'attention' : 'good'),
        place,
      );
      return row;
    });
    list.append(...rows);
    body.replaceChildren(meta(analysisResultReadLine(revision), ANALYSIS_RESULT_NOT_DONE), list);
    if (revision.unitPage.nextOrdinal !== null) {
      const more = el('button', 'secondary', analysisMoreRanges());
      more.type = 'button';
      more.addEventListener('click', async () => {
        more.disabled = true;
        try {
          const page = await options.api.getAnalysisRevisionUnits({ revisionId: revision.revisionId, afterOrdinal: revision.unitPage.nextOrdinal! });
          if (closed || !more.isConnected) return;
          if (page.revisionId !== revision.revisionId || page.next !== null && page.next <= revision.unitPage.nextOrdinal!) throw new Error(TASK_RESULT_UNAVAILABLE);
          showAnalysis({ ...revision, units: [...revision.units, ...page.units], unitPage: {
            ...revision.unitPage, shown: revision.units.length + page.units.length, nextOrdinal: page.next } });
        } catch {
          if (!closed && more.isConnected) { more.textContent = '读取失败 · 重试'; more.disabled = false; }
        }
      });
      body.append(more);
    }
  }

  function showReview(run: ReviewRunProjection): void {
    const findings = run.findings.slice(0, TASK_RESULT_FINDING_LIMIT);
    const read = `${run.scope.label} · ${reviewResultReadLine(run.categories.map((category) => category.label))}`;
    const parts: HTMLElement[] = [meta(read, REVIEW_RESULT_NOT_DONE)];
    if (findings.length === 0) {
      noFindings.hidden = false;
    } else {
      const results = table(TASK_RESULT_COLUMNS.review, findings.map((finding) => {
        const row = el('tr');
        row.dataset['taskResultFinding'] = finding.findingId;
        const place = el('td', 'task-result-place');
        place.append(reviewResultPlaceLine(finding), ' ', jumpButton(finding.blockPosition === null ? null : finding.blockId, finding.markId));
        row.append(el('td', undefined, String(finding.ordinal)), el('td', undefined, finding.categoryLabel), el('td', undefined, reviewResultFindingLine(finding)), place);
        return row;
      }));
      const more = reviewResultMoreLine(findings.length, run.findingsTotal);
      if (more !== null) results.prepend(el('caption', undefined, more));
      parts.push(results);
    }
    body.replaceChildren(...parts);
  }

  /** The question, the words it was asked about, and the latest answer as it settled — generated content, never authority. */
  function showDialogue(dialogue: DialogueProjection): void {
    const latest = dialogue.attempts.at(-1);
    const quote = dialogue.selection === null ? DIALOGUE_HISTORY_MISSING : `「${dialogue.selection}」`;
    const parts: HTMLElement[] = [meta(quote, DIALOGUE_AUTHORITY_NOTE)];
    const place = el('p', 'task-result-dialogue-place');
    place.append(jumpButton(dialogue.range.blockId, null));
    parts.push(place);
    if (latest !== undefined) {
      const state = el('p', 'task-result-dialogue-state');
      const label = el('span', undefined, DIALOGUE_STATE_LABELS[latest.state]);
      label.dataset['dialogueState'] = latest.state;
      state.append(label);
      const incomplete = dialogueIncompleteLine(latest);
      if (incomplete !== null) state.append('；', incomplete);
      if (latest.source === 'missing' || latest.source === 'damaged') {
        state.append(' · ', latest.source === 'damaged' ? DIALOGUE_HISTORY_DAMAGED : DIALOGUE_HISTORY_MISSING);
      }
      parts.push(state);
      const answer = el('div', 'task-result-dialogue-answer');
      answer.dataset['dialogueAnswer'] = latest.attemptId;
      for (const fragment of latest.fragments) answer.append(el('span', `dialogue-fragment${fragment.breakAfter ? ' dialogue-fragment-break' : ''}`, fragment.text));
      parts.push(answer);
    }
    body.replaceChildren(...parts);
  }

  async function load(): Promise<void> {
    const result = entry.result;
    try {
      if (result === null && isTask) {
        const completion = entry.item.facts.completion;
        body.replaceChildren(el('p', undefined, completion
          ? technicalWords(`已完成 ${completion.total - completion.gaps} / ${completion.total} 个单元。`, completion.gaps === 0 ? '任务已完成。' : '任务已完成，部分内容尚未完成。')
          : '在这项任务中查看已有结果与后续操作。'));
        if (completion?.reason) body.append(el('p', undefined, completion.reason));
      } else if (result === null) throw new Error(TASK_RESULT_UNAVAILABLE);
      else if (result.kind === 'dialogue') {
        const dialogue = await options.api.inspectDialogue({ dialogueId: result.dialogueId, afterFragment: 0 });
        if (closed) return;
        if (dialogue.dialogueId !== result.dialogueId) throw new Error(TASK_RESULT_UNAVAILABLE);
        manuscriptId = dialogue.manuscriptId;
        showDialogue(dialogue);
      } else if (result.kind === 'analysis-revision') {
        const projection = await options.api.inspectBaselineAnalysis({ revisionId: result.revisionId });
        const revision = projection.inspectedRevision?.revision ?? projection.resultSetRevision;
        if (closed) return;
        if (revision === null || revision.revisionId !== result.revisionId) throw new Error(TASK_RESULT_UNAVAILABLE);
        manuscriptId = revision.manuscriptPin.manuscriptId;
        const hydrated = await hydrateAnalysisRevision(options.api, revision);
        if (closed) return;
        showAnalysis(hydrated);
      } else {
        const workspace = await options.api.inspectReviewWorkspace({ reviewRunId: result.reviewRunId });
        if (closed) return;
        if (workspace.bookId !== entry.item.book.bookId) throw new Error(TASK_RESULT_UNAVAILABLE);
        if (workspace.historical?.issue.reviewRunId === result.reviewRunId) {
          const { issue, report } = workspace.historical;
          const recovery = historyRecovery(issue);
          pill.textContent = recovery.pill;
          if (report) {
            surface.close(false);
            options.openSurface({ kind: 'review', bookId: workspace.bookId, reviewRunId: result.reviewRunId });
            return;
          }
          body.replaceChildren(el('p', 'attention-note', recovery.line));
          open.textContent = recovery.action;
        } else {
          if (workspace.run === null || workspace.run.reviewRunId !== result.reviewRunId) throw new Error(TASK_RESULT_UNAVAILABLE);
          manuscriptId = workspace.manuscript?.manuscriptId ?? null;
          showReview(workspace.run);
        }
      }
      loading.remove();
      section.dataset['taskResult'] = 'ready';
    } catch (error) {
      if (closed) return;
      loading.remove();
      section.dataset['taskResult'] = 'unavailable';
      body.replaceChildren(el('p', 'attention-note', options.errorMessage(error, TASK_RESULT_UNAVAILABLE)));
      if (isReview) {
        body.append(el('p', 'field-note', '可在审阅记录中查看其他轮次，或核对原来的备份。'));
        open.textContent = '查看审阅记录';
      }
    }
    place();
  }

  document.body.append(section);
  const anchor = options.column();
  if (anchor !== null) {
    observer?.observe(anchor.text);
    observer?.observe(anchor.pane);
  }
  window.addEventListener('resize', place);
  place();
  title.focus();
  void load();
  return surface;
}
