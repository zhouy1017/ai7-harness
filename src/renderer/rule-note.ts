import type { RendererApi } from '../shared/protocol.js';
import type { AgreementRef } from '../shared/protocol/returned-agreement.js';
import type { RuleNote, RuleNoteEntry } from '../shared/protocol/rule-note.js';
import { createSheet, sheetContent } from './components/sheet.js';

/** 规则说明 (Issue #1935; editor surfaces §13.9): one sentence says why, `查看来源` opens the rules, and a settled place asks the editor. */
export const RULE_NOTE_WORDS = {
  sources: '查看来源', reopen: '重新打开', keep: '保持原定', reason: '重新打开的原因', confirm: '确认重新打开', cancel: '取消',
  kept: '已保持原定，这里不改。', keepFailed: '没有记下，请再试一次。', reopened: '已重新打开这处协商，现在可以改这里了。', already: '这处协商已经重新打开了。',
  needReason: '请写明重新打开的原因。', failed: '没有重新打开，请核对协商记录后再试。',
} as const;
const STANDING: Readonly<Record<RuleNoteEntry['standing'], string>> = { governing: '以此为准', overridden: '这次没有采用', open: '待你裁定', advice: '只作提示' };

export interface AgreementAskOptions {
  readonly api: Pick<RendererApi, 'readAgreement' | 'recordAgreement'>;
  errorMessage(error: unknown, fallback: string): string;
  /** `保持原定`: the surface closes what waited here, so that nobody is asked again. */
  keep(): Promise<void>;
  /** The exchange was reopened: whatever was held by it is read again. */
  reopened(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className; node.textContent = text;
  return node;
}
function button(action: string, label: string, press: () => void): HTMLButtonElement {
  const node = el('button', 'btn small secondary', label);
  node.type = 'button'; node.dataset['ruleAction'] = action;
  node.addEventListener('click', press);
  return node;
}

/** The local disposition and a book-scoped written preference are two independent choices. */
export function openKeepUsage(host: HTMLElement, options: {
  bookId: string; bookTitle: string; categoryId: string; categoryLabel: string;
  api: Pick<RendererApi, 'getBookWorkbenchRoute' | 'recordLearningSupervision'>;
  current(): boolean;
  keep(): Promise<void>;
  errorMessage(error: unknown, fallback: string): string;
}): HTMLDialogElement {
  const sheet = createSheet('keep-usage-sheet');
  const title = el('h3', '', '保留用法');
  sheet.setAttribute('aria-label', title.textContent!);
  const here = button('keep-here', '本处保留', () => void submit(false));
  const label = el('label', 'review-field', `本书提醒 · 《${options.bookTitle}》 · ${options.categoryLabel}`);
  const text = el('textarea');
  text.rows = 2;
  text.placeholder = '写下要保留的用法和适用情形';
  label.append(text);
  const status = el('p', 'field-note');
  status.setAttribute('role', 'status');
  const save = button('save-book-note', '保存本书提醒', () => void submit(true));
  const close = button('close-usage', '关闭', () => sheet.close());
  const foot = el('div', 'button-row');
  foot.append(save, close);
  sheetContent(sheet, title, [
    el('p', 'field-note', '本处保留只处理这条意见，原文不变。'), here, label,
    el('p', 'field-note', '文字提醒仅供本书后续审阅参考。保存提醒不会处理这条意见，也不会锁定原文或强制禁改。'), status,
  ], foot);
  let busy = false, saved = false;
  async function submit(bookNote: boolean): Promise<void> {
    if (busy || !sheet.open || (bookNote && saved)) return;
    const value = text.value.trim();
    if (bookNote && !value) { status.textContent = '请写下本书提醒。'; text.focus(); return; }
    busy = here.disabled = save.disabled = text.disabled = true;
    try {
      const route = await options.api.getBookWorkbenchRoute();
      if (!sheet.open || !sheet.isConnected || !options.current() || route?.bookId !== options.bookId) {
        status.textContent = '图书或意见已变化，未保存。请回到当前图书重新打开意见。';
        return;
      }
      if (bookNote) {
        await options.api.recordLearningSupervision({ operation: 'create', actionId: crypto.randomUUID(), targets: [],
          categoryId: options.categoryId, scope: { kind: 'book', bookId: options.bookId }, effect: 'guide', text: value });
        saved = true;
        status.textContent = '已保存本书提醒。可在知识库的审阅偏好中管理。';
      } else {
        await options.keep();
        sheet.close();
      }
    } catch (error) {
      status.textContent = options.errorMessage(error, bookNote ? '无法确认本书提醒是否已保存，请查看审阅偏好。' : RULE_NOTE_WORDS.keepFailed);
    } finally {
      busy = here.disabled = false;
      save.disabled = text.disabled = saved;
    }
  }
  sheet.addEventListener('close', () => sheet.remove());
  host.append(sheet);
  sheet.show();
  text.focus();
  return sheet;
}

/** The rules behind one reason, closed until asked for. */
export function ruleSources(note: RuleNote): HTMLElement {
  const details = el('details', 'rule-sources'), list = el('ul');
  details.append(el('summary', '', RULE_NOTE_WORDS.sources), list);
  for (const { standing, source, text, why } of note.entries) {
    const item = el('li');
    item.dataset['ruleStanding'] = standing;
    item.append(el('strong', '', `${STANDING[standing]}　${source}`), el('p', '', why === null || standing !== 'overridden' ? text : `${text}（${why}）`));
    list.append(item);
  }
  return details;
}

/** `重新打开` or `保持原定`. Neither is chosen beforehand, and reopening asks why, as it does in the exchange itself. */
export function agreementAsk(ref: AgreementRef, options: AgreementAskOptions): HTMLElement {
  const ask = el('div', 'rule-ask'), status = el('p', 'rule-ask-status');
  ask.dataset['ruleAsk'] = 'agreement';
  status.setAttribute('role', 'status');
  /** The answer stands where the buttons were, and takes the focus they held unless the surface has already moved it on. */
  const answered = (message: string): void => {
    const held = ask.contains(document.activeElement);
    status.textContent = message;
    ask.replaceChildren(status);
    if (held) { status.tabIndex = -1; status.focus(); }
  };
  const offer = (): void => {
    status.textContent = '';
    const row = el('div', 'button-row');
    row.append(button('reopen', RULE_NOTE_WORDS.reopen, explain), button('keep', RULE_NOTE_WORDS.keep, () => void keep()));
    ask.replaceChildren(row, status);
  };
  let working = false;
  const keep = async (): Promise<void> => {
    if (working) return;
    working = true;
    try {
      await options.keep();
      answered(RULE_NOTE_WORDS.kept);
    } catch (error) {
      status.textContent = options.errorMessage(error, RULE_NOTE_WORDS.keepFailed);
    } finally { working = false; }
  };
  const explain = (): void => {
    const label = el('label', 'rule-ask-reason', RULE_NOTE_WORDS.reason), reason = el('textarea');
    reason.rows = 1; label.append(reason);
    const confirm = button('reopen-confirm', RULE_NOTE_WORDS.confirm, () => void reopen(reason));
    const row = el('div', 'button-row');
    row.append(confirm, button('reopen-cancel', RULE_NOTE_WORDS.cancel, () => { offer(); ask.querySelector('button')?.focus(); }));
    status.textContent = '';
    ask.replaceChildren(label, row, status);
    reason.focus();
  };
  const reopen = async (reason: HTMLTextAreaElement): Promise<void> => {
    if (reason.value.trim() === '') { status.textContent = RULE_NOTE_WORDS.needReason; reason.focus(); return; }
    if (working) return;
    working = true;
    try {
      const view = await options.api.readAgreement(ref), open = view.actions.includes('reopen');
      if (open) await options.api.recordAgreement({ ref, action: 'reopen', expectedRevision: view.revision, clientCommandId: crypto.randomUUID(), reason: reason.value });
      answered(open ? RULE_NOTE_WORDS.reopened : RULE_NOTE_WORDS.already);
      options.reopened();
    } catch (error) {
      status.textContent = options.errorMessage(error, RULE_NOTE_WORDS.failed);
    } finally { working = false; }
  };
  offer();
  return ask;
}

/** Beside the sentence a surface already shows. */
export function ruleNoteParts(note: RuleNote, options: AgreementAskOptions): HTMLElement[] {
  return [...(note.entries.length === 0 ? [] : [ruleSources(note)]), ...(note.agreement === null ? [] : [agreementAsk(note.agreement, options)])];
}
