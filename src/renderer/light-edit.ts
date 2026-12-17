import type { RendererApi } from '../shared/protocol.js';
import type { LightEditChange, LightEditCommands, LightEditConfirmation, LightEditPreview, LightEditRange, LightEditRow,
  LightEditScope } from '../shared/protocol/light-edit.js';
import { applyOnce } from './manuscript-apply.js';
import { RULE_NOTE_WORDS, ruleNoteParts } from './rule-note.js';
import { technicalWords } from './technical-layer.js';

export interface LightEditHost extends LightEditCommands, Pick<RendererApi, 'getManuscriptApplyOutcome' | 'undoManuscript' | 'inspectApplyReceipt' | 'readAgreement' | 'recordAgreement'> {
  readonly scope: LightEditScope;
  /** The editor owns composition, pending input, continuity and refreshing the visible window. */
  ready(): boolean;
  locate(range: LightEditRange): void;
  rememberSelection(): () => void;
  changed(change: LightEditChange | null, action: 'applied' | 'undone'): Promise<void>;
  errorMessage(error: unknown, fallback: string): string;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

/** Mount beside the manuscript. No keyboard, composition, document or editor event listeners. */
export function renderLightEdit(host: LightEditHost) {
  const panel = element('section', '');
  panel.className = 'light-edit';
  panel.setAttribute('aria-label', '终校核红');
  const heading = element('h3', '终校核红');
  const status = element('p', '');
  status.setAttribute('role', 'status');
  const list = element('ol', '');
  const actions = element('div', '');
  panel.append(heading, status, list, actions);
  let generation = 0;
  // A row that is never in the batch has nothing to close. What the editor said about its exchange holds while this panel is open.
  const keptExchanges = new Set<string>();

  function button(label: string, work: () => void) {
    const button = element('button', label);
    button.type = 'button';
    const turn = generation;
    button.addEventListener('click', () => { if (turn === generation) work(); });
    return button;
  }

  function reset(message: string) {
    generation++;
    status.textContent = message;
    list.replaceChildren();
    actions.replaceChildren(button('重新预览', () => void preview()));
  }

  function item(row: LightEditRow, choice?: HTMLInputElement) {
    const entry = element('li', '');
    const place = row.paragraph === null ? '位置待核' : row.original === null ? `第 ${row.paragraph} 段，位置待核`
      : `第 ${row.paragraph} 段，第 ${row.fromGrapheme + 1} 字起`;
    const label = element('label', '');
    if (choice) label.append(choice);
    label.append(place);
    entry.append(label);
    if (row.original !== null) {
      entry.append(element('p', `原字「${row.original}」`), button('查看本处', () => { if (host.ready()) host.locate(row); }));
    }
    if (row.proposed !== null) entry.append(element('p', row.proposed === '' ? '拟删除' : `拟改为「${row.proposed}」`));
    entry.append(element('p', `依据　${row.basis}`));
    if (row.exclusion !== null) entry.append(element('p', `不纳入本批　${row.exclusion}`));
    if (row.ruleNote !== undefined) {
      const { agreement } = row.ruleNote, exchange = agreement === null ? null : `${agreement.exportId}/${agreement.threadId}`, kept = exchange !== null && keptExchanges.has(exchange);
      entry.append(...ruleNoteParts(kept ? { ...row.ruleNote, agreement: null } : row.ruleNote, { api: host, errorMessage: host.errorMessage,
        keep: async () => { keptExchanges.add(exchange!); }, reopened: () => void preview() }), ...(kept ? [element('p', RULE_NOTE_WORDS.kept)] : []));
    }
    return entry;
  }

  function choose(result: LightEditPreview, initial: readonly string[] = []) {
    const selected = new Set(initial);
    const gaps = [result.batchUnavailable, ...result.gaps.map(gap => gap.message)].join('');
    const prepare = button('重新核对所选项', () => void check());
    function count() {
      prepare.disabled = selected.size === 0;
      status.textContent = `稿次 ${result.revisionLabel}，共 ${result.rows.length} 处，已选 ${selected.size} 处。${gaps}`;
    }
    const rows = result.rows.map(row => {
      const input = element('input', '');
      input.type = 'checkbox';
      input.disabled = row.exclusion !== null;
      input.checked = selected.has(row.id);
      input.addEventListener('change', () => {
        if (input.checked && !input.disabled) selected.add(row.id);
        else selected.delete(row.id);
        count();
      });
      return item(row, input);
    });
    list.replaceChildren(...rows);
    actions.replaceChildren(prepare);
    count();

    async function check() {
      if (!host.ready()) { status.textContent = '请先完成正文输入，再重新核对。'; return; }
      const turn = ++generation;
      actions.replaceChildren();
      list.replaceChildren();
      status.textContent = '正在核对所选位置…';
      try {
        const checked = await host.prepare({ previewId: result.previewId, selectedIds: [...selected] });
        if (turn !== generation) return;
        list.replaceChildren(...checked.selected.map(row => item(row)));
        const undoChoice = button('返回取舍', () => { generation++; choose(result, [...selected]); });
        const amount = checked.selected.length;
        status.textContent = `已核对 ${amount} 处。确认后将写入一个新稿次，可整批撤销。`;
        actions.replaceChildren(undoChoice, button(`确认将 ${amount} 处修改写入稿件`, () => void confirm(checked)));
      } catch (error) {
        if (turn === generation) reset(host.errorMessage(error, '未能核对整批修改，请重新预览。'));
      }
    }
  }

  async function preview() {
    const turn = ++generation;
    actions.replaceChildren();
    list.replaceChildren();
    status.textContent = '正在核对本稿次…';
    try {
      const result = await host.preview();
      if (turn === generation) choose(result);
    } catch (error) {
      if (turn !== generation) return;
      const gaps = error && typeof error === 'object' && 'code' in error && error.code === 'EDITORIAL_CONTENT_UNAVAILABLE'
        && 'gaps' in error && Array.isArray(error.gaps) ? error.gaps.map(gap => gap.message).join('') : '';
      reset(gaps || host.errorMessage(error, '暂时无法预览，请重新核对稿次。'));
    }
  }

  async function confirm(checked: LightEditConfirmation) {
    if (!host.ready()) { reset('正文仍在输入，请完成后重新核对。'); return; }
    const restoreSelection = host.rememberSelection();
    const turn = ++generation;
    actions.replaceChildren();
    status.textContent = '正在写入稿件…';
    const { manuscriptId, branchId } = host.scope;
    const answer = await applyOnce(host.scope, id => host.confirm(id), input => host.getManuscriptApplyOutcome(input),
      () => checked.confirmationId, async (clientEffectId, recovery) => {
        await host.inspectApplyReceipt({ manuscriptId, branchId, clientEffectId, recovery });
      });
    if (answer.acknowledged || answer.outcome?.state === 'committed') {
      try {
        await host.changed(answer.acknowledged ? answer.result : null, 'applied');
      } catch {
        if (turn === generation) status.textContent = '已写入稿件，请重新打开正文查看。';
        return;
      }
    }
    if (turn !== generation) return;
    if (!answer.acknowledged) {
      if (answer.outcome?.state === 'not-committed') reset(host.errorMessage(answer.failure, '没有写入，请重新预览整批修改。'));
      else status.textContent = answer.outcome ? '已写入稿件。可用 Ctrl+Z 整批撤销。' : technicalWords('结果待确认，请查看应用凭据。', '修改是否生效待确认，请先重新核对原来的修改结果。');
      return;
    }
    const change = answer.result;
    status.textContent = `已将 ${change.changes.length} 处修改写入新稿次。`;
    const takeBack = button('整批撤销', () => void undo());
    actions.replaceChildren(takeBack);

    async function undo() {
      if (!host.ready()) { status.textContent = '请先完成正文输入。'; return; }
      if (takeBack.disabled) return;
      takeBack.disabled = true;
      actions.replaceChildren();
      try {
        const history = await host.undoManuscript({ manuscriptId: change.manuscriptId, branchId: change.branchId,
          expectedWorkingDigest: change.workingDigest, expectedStepId: change.stepId });
        if (!history.blocked) {
          try {
            await host.changed(change, 'undone');
            if (turn === generation) restoreSelection();
          } catch {
            if (turn === generation) reset('已整批撤销，请重新打开正文查看。');
            return;
          }
        }
        if (turn === generation) reset(history.completionLabel);
      } catch (error) {
        if (turn === generation) reset(host.errorMessage(error, '稿件已变，请查看修改历史。'));
      }
    }
  }

  return { panel, preview, invalidate: () => reset('稿件或审阅记录已变，请重新预览。'), dispose: () => { generation++; panel.remove(); } };
}
