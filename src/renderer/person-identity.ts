import type { RendererApi } from '../shared/protocol.js';
import type {
  BookPersonChange, BookPersonsProjection, BookSignature, BookSignatureProjection, ManuscriptVersionMark, PersonCandidate, PersonProfileProjection, SplitChoice,
} from '../shared/protocol/person-identity.js';
import { localDayTimeLabel } from '../shared/report-wording.js';

/**
 * 跨书的作者与责编 on a Book's 工作概览 (Issue #1934; ADR 0116): under 人员, what the editor has confirmed about each signature, the
 * same name in other Books to confirm or tell apart, and one person's Books. Nothing is linked without a press here, and withdrawing
 * is always beside what it withdraws.
 */
const ROLE = { author: '作者', editor: '责编' } as const;
const WORDS = {
  heading: '跨书的作者与责编', hint: '同名不代表同一人。确认以后，才能按人找到相关的书。',
  loading: '正在读取…', failed: '暂时读不到这些关联。', retry: '重新读取', none: '填写作者或责编后，可以在这里确认是不是同一个人。',
  who: '确认是谁…', again: '重新确认…', profile: '打开个人档案', close: '收起', back: '返回',
  same: '是同一个人', different: '不是同一个人', reopen: '重新考虑', alone: '只确认本书，暂不关联其他书',
  only: '只确认是同一个人。各书的授权、学习许可和已有偏好都不变。', coauthors: '合著不明：有多位作者署名，确认各自负责的章节后，才能按作者沿用。',
  find: '查找', findLabel: '用了别的署名？按姓名或书名查找', noSame: '其他书里没有相同的署名。', noFound: '没有找到符合的署名。',
  merge: '合并档案', mergeNote: '两边各有档案，这会把两份档案合并。以后按人查找会看到双方的书，可以随时撤销合并。', cancel: '取消',
  link: '关联其他书…', chapters: '负责的章节…', saveChapters: '保存章节', split: '拆分档案…', saveSplit: '确认拆分', withdraw: '撤销本书的关联',
  splitNote: '请逐本重新认定。拆分后，以前按这个人定的规则会先停用。', undo: '撤销这次合并', history: '来源与经过', saving: '正在保存…', saveFailed: '没有保存成功。', open: '打开',
} as const;
const SPLIT: Readonly<Record<SplitChoice, string>> = { stay: '仍是这个人', apart: '是另一个人', undecided: '还不能确定' };

type PersonApi = Pick<RendererApi, 'inspectBookPersons' | 'inspectPersonProfile' | 'findPersonSignatures' | 'changeBookPerson'>;
export interface PersonIdentityOptions {
  readonly root: HTMLElement;
  readonly bookId: string;
  readonly api: PersonApi;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  openBook(book: { readonly bookId: string; readonly title: string }): void;
}

type Panel = { readonly kind: 'choose' | 'chapters' | 'split'; readonly key: string; found: ReadonlyArray<PersonCandidate> | null; text: string; merging: PersonCandidate | null; readonly reopened: Set<string> }
  | { readonly kind: 'profile'; readonly key: string };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
const keyOf = (signature: { readonly role: string; readonly name: string }): string => `${signature.role}:${signature.name}`;
const placeOf = (signature: BookSignature): string => `${signature.bookId}:${signature.name}`;
const named = ({ bookId, name }: BookSignature): BookSignature => ({ bookId, name });
const day = (mark: ManuscriptVersionMark): string => localDayTimeLabel(mark.createdAt);

/** What stands confirmed for one signature, as a sentence. */
export function signatureStateWords(signature: BookSignatureProjection): string {
  const open = signature.candidates.filter((entry) => entry.relation === 'open').length;
  switch (signature.state) {
    case 'confirmed': return signature.otherBooks === 0 ? '已确认' : `已确认 · 另有 ${signature.otherBooks} 本书`;
    case 'unsettled': return '有歧义 · 档案拆分后还没有认定是谁';
    case 'withdrawn': return '已撤销 · 只按本书署名使用';
    default: return open === 0 ? '未关联' : `未关联 · 别的书也有这个署名（${open}）`;
  }
}

export function mountPersonIdentity(options: PersonIdentityOptions): { refresh(): Promise<void>; destroy(): void } {
  const { api, bookId, root } = options;
  let persons: BookPersonsProjection | null = null, profile: PersonProfileProjection | null = null, panel: Panel | null = null;
  let failed: string | null = null, problem: string | null = null, working = false, destroyed = false, reading = 0;
  root.classList.add('source-card', 'person-identity');
  root.setAttribute('aria-label', WORDS.heading);

  const button = (action: string, label: string, tone: 'primary' | 'secondary' | 'quiet', run: () => void, about?: string): HTMLButtonElement => {
    const control = el('button', `${tone} btn`, label);
    control.type = 'button';
    control.dataset['personAction'] = action;
    if (about !== undefined) control.setAttribute('aria-label', `${label}：${about}`);
    control.disabled = working;
    control.addEventListener('click', run);
    return control;
  };
  const row = (...controls: HTMLElement[]): HTMLElement => { const node = el('div', 'button-row compact-actions'); node.append(...controls); return node; };
  const note = (text: string): HTMLElement => el('p', 'field-note', text);
  const current = (): BookSignatureProjection | null => persons?.signatures.find((entry) => keyOf(entry) === panel?.key) ?? null;

  function draw(focus?: string): void {
    if (destroyed) return;
    const nodes: HTMLElement[] = [el('h3', undefined, WORDS.heading)];
    if (persons === null) {
      nodes.push(el('p', failed === null ? 'field-note' : 'attention-note', failed ?? WORDS.loading));
      if (failed !== null) nodes.push(button('retry', WORDS.retry, 'secondary', () => void refresh()));
    } else if (persons.signatures.length === 0) nodes.push(note(WORDS.none));
    else {
      nodes.push(note(WORDS.hint));
      const list = el('ul', 'person-signatures');
      for (const signature of persons.signatures) {
        const item = el('li'), words = `${ROLE[signature.role]} ${signature.name}`, open = panel?.key === keyOf(signature);
        item.dataset['personSignature'] = keyOf(signature);
        item.dataset['personState'] = signature.state;
        const line = el('div', 'person-signature-line');
        line.append(el('strong', undefined, words), el('span', 'field-note', signatureStateWords(signature)));
        if (!open) line.append(signature.state === 'confirmed' ? button('profile', WORDS.profile, 'secondary', () => void showProfile(signature), words)
          : button('choose', signature.state === 'withdrawn' ? WORDS.again : WORDS.who, 'secondary', () => show('choose', signature), words));
        item.append(line);
        if (open) item.append(drawPanel(signature));
        list.append(item);
      }
      nodes.push(list);
    }
    if (persons?.answers.author === 'coauthors-unclear') nodes.push(note(WORDS.coauthors));
    for (const left of persons?.former ?? []) {
      nodes.push(note(`以前的${ROLE[left.role]}：${left.name}${left.until === null ? '' : `（到 ${day(left.until)} 的稿子为止）`}`));
    }
    root.replaceChildren(...nodes);
    if (focus !== undefined) root.querySelector<HTMLElement>(focus)?.focus();
  }

  function drawPanel(signature: BookSignatureProjection): HTMLElement {
    const box = el('div', 'person-panel');
    const body = panel?.kind === 'profile' ? profilePanel(signature) : panel?.kind === 'chapters' ? chaptersPanel(signature) : panel?.kind === 'split' ? splitPanel() : choosePanel(signature);
    if (problem !== null) { const alert = el('p', 'attention-note', problem); alert.setAttribute('role', 'alert'); body.push(alert); }
    box.append(...body);
    box.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !event.isComposing && !working) { event.preventDefault(); event.stopPropagation(); close(); } });
    return box;
  }

  function choosePanel(signature: BookSignatureProjection): HTMLElement[] {
    const state = panel as Extract<Panel, { kind: 'choose' | 'chapters' | 'split' }>;
    if (state.merging !== null) {
      const other = state.merging;
      return [el('p', undefined, `${signature.name}，与《${other.bookTitle}》的 ${other.name}`), note(WORDS.mergeNote), note(WORDS.only),
        row(button('merge', WORDS.merge, 'primary', () => void change(signature, { kind: 'merge', same: named(other) })), button('cancel-merge', WORDS.cancel, 'quiet', () => { state.merging = null; draw('[data-person-action="find"]'); }))];
    }
    const shown = state.found ?? signature.candidates.filter((entry) => entry.relation !== 'same'), list = el('ul', 'person-candidates');
    for (const candidate of shown) {
      const item = el('li'), about = `《${candidate.bookTitle}》${ROLE[signature.role]} ${candidate.name}`;
      item.dataset['personCandidate'] = placeOf(candidate);
      item.append(el('span', undefined, candidate.name === signature.name ? `《${candidate.bookTitle}》也有这个署名` : about));
      if (candidate.relation === 'same') item.append(note('已确认是同一个人'));
      else if (candidate.relation === 'different' && !state.reopened.has(placeOf(candidate))) {
        item.append(note('已记为同名的两个人'), button('reopen', WORDS.reopen, 'quiet', () => { state.reopened.add(placeOf(candidate)); draw('[data-person-action="same"]'); }, about));
      } else {
        item.append(row(button('same', WORDS.same, 'secondary', () => {
          if (signature.state === 'confirmed' && candidate.confirmed) { state.merging = candidate; draw('[data-person-action="merge"]'); }
          else void change(signature, { kind: 'confirm', same: named(candidate) });
        }, about), ...(candidate.relation === 'different' ? [] : [button('different', WORDS.different, 'quiet', () => void change(signature, { kind: 'distinguish', other: named(candidate) }), about)])));
      }
      list.append(item);
    }
    const label = el('label', 'person-find'), input = el('input');
    input.type = 'text'; input.value = state.text; input.disabled = working; input.dataset['personInput'] = 'find';
    input.addEventListener('input', () => { state.text = input.value; });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void find(signature); } });
    label.append(el('span', undefined, WORDS.findLabel), input);
    return [...(shown.length === 0 ? [note(state.found === null ? WORDS.noSame : WORDS.noFound)] : [list]), note(WORDS.only), label,
      row(button('find', WORDS.find, 'secondary', () => void find(signature)), ...(signature.state === 'confirmed' ? [] : [button('alone', WORDS.alone, 'secondary', () => void change(signature, { kind: 'confirm', same: null }))]),
        button('close', WORDS.close, 'quiet', close))];
  }

  function profilePanel(signature: BookSignatureProjection): HTMLElement[] {
    if (profile === null) return [note(WORDS.loading), row(button('close', WORDS.close, 'quiet', close))];
    const shown = profile, books = el('ul', 'person-books');
    for (const book of shown.books) {
      const item = el('li'), facts = [`${ROLE[shown.role]}署名“${book.name}”`,
        ...(book.chapters.length === 0 ? [] : [`负责 ${book.chapters.map((chapter) => chapter.title).join('、')}`]),
        ...(book.from === null ? [] : [`从 ${day(book.from)} 的稿子起`]), ...(book.current ? [] : [book.until === null ? '已不再署名' : `到 ${day(book.until)} 的稿子为止`])];
      item.dataset['personBook'] = book.bookId;
      item.append(el('strong', undefined, `《${book.bookTitle}》`), el('span', 'field-note', `${book.bookId === bookId ? '本书 · ' : ''}${facts.join(' · ')}`));
      if (book.bookId !== bookId) item.append(button('open-book', WORDS.open, 'quiet', () => options.openBook({ bookId: book.bookId, title: book.bookTitle }), `《${book.bookTitle}》`));
      books.append(item);
    }
    const merges = shown.merges.filter((merge) => merge.undoneAt === null).map((merge) => {
      const item = el('div', 'person-merge');
      item.append(el('span', undefined, `${localDayTimeLabel(merge.mergedAt)}，“${merge.kept.join('、')}”与“${merge.joined.join('、')}”的档案合并过`),
        button('undo-merge', WORDS.undo, 'quiet', () => void change(signature, { kind: 'undo-merge', mergeId: merge.mergeId })));
      return item;
    });
    const history = el('details', 'person-history'), acts = el('ol');
    for (const act of shown.acts) acts.append(el('li', undefined, `${localDayTimeLabel(act.at)} · ${act.text}`));
    history.append(el('summary', undefined, WORDS.history), acts);
    const several = persons!.signatures.filter((entry) => entry.role === signature.role).length > 1 && persons!.chapters.length > 0;
    const rules = el('ul', 'person-rules');
    for (const rule of shown.rules ?? []) rules.append(el('li', undefined, `${rule.text}${rule.active ? '' : '（本书现在没有采用）'}`));
    return [...(shown.signatures.length > 1 ? [note(`用过的署名：${shown.signatures.join('、')}`)] : []), books,
      ...((shown.rules ?? []).length === 0 ? [] : [note(`写给这位${ROLE[shown.role]}的规则，可在「知识库 › 审阅偏好」修改`), rules]), ...merges, history,
      row(button('link', WORDS.link, 'secondary', () => show('choose', signature)), ...(several ? [button('chapters', WORDS.chapters, 'secondary', () => show('chapters', signature))] : []),
        ...(shown.books.filter((book) => book.current).length > 1 ? [button('split', WORDS.split, 'secondary', () => show('split', signature))] : []),
        button('withdraw', WORDS.withdraw, 'quiet', () => void change(signature, { kind: 'withdraw' })), button('close', WORDS.close, 'quiet', close))];
  }

  function chaptersPanel(signature: BookSignatureProjection): HTMLElement[] {
    const chosen = new Set(signature.chapters.map((chapter) => chapter.blockId)), list = el('fieldset', 'person-chapters');
    list.append(el('legend', undefined, `${signature.name} 负责哪些章节`));
    for (const chapter of persons!.chapters) {
      const label = el('label'), box = el('input');
      box.type = 'checkbox'; box.checked = chosen.has(chapter.blockId); box.disabled = working; box.dataset['personChapter'] = chapter.blockId;
      box.addEventListener('change', () => { if (box.checked) chosen.add(chapter.blockId); else chosen.delete(chapter.blockId); });
      label.append(box, ` ${chapter.title}`);
      list.append(label);
    }
    return [list, row(button('save-chapters', WORDS.saveChapters, 'primary', () => void change(signature, { kind: 'chapters', blockIds: [...chosen] })), button('back', WORDS.back, 'quiet', () => void showProfile(signature)))];
  }

  function splitPanel(): HTMLElement[] {
    const signature = current()!, books = (profile?.books ?? []).filter((book) => book.current), choices = new Map<string, SplitChoice>(books.map((book) => [placeOf(book), 'stay']));
    const list = el('ul', 'person-books');
    for (const book of books) {
      const item = el('li'), label = el('label'), select = el('select');
      for (const [value, text] of Object.entries(SPLIT)) { const option = el('option', undefined, text); option.value = value; select.append(option); }
      select.value = 'stay'; select.disabled = working; select.dataset['personSplit'] = placeOf(book);
      select.addEventListener('change', () => choices.set(placeOf(book), select.value as SplitChoice));
      label.append(el('span', undefined, `《${book.bookTitle}》“${book.name}”`), select);
      item.append(label); list.append(item);
    }
    return [note(WORDS.splitNote), list, row(button('save-split', WORDS.saveSplit, 'primary', () => void change(signature, { kind: 'split', assignments: books.map((book) => ({ ...named(book), to: choices.get(placeOf(book))! })) })),
      button('back', WORDS.back, 'quiet', () => void showProfile(signature)))];
  }

  function show(kind: 'choose' | 'chapters' | 'split', signature: BookSignatureProjection): void {
    panel = { kind, key: keyOf(signature), found: null, text: '', merging: null, reopened: new Set() };
    problem = null;
    draw(kind === 'choose' ? '[data-person-input="find"]' : kind === 'split' ? 'select' : '[data-person-chapter]');
  }
  function close(): void {
    const key = panel?.key;
    panel = null; profile = null; problem = null;
    draw(key === undefined ? undefined : `[data-person-signature="${key}"] button`);
  }

  async function showProfile(signature: BookSignatureProjection, focus = '[data-person-action="link"]'): Promise<void> {
    const opened: Panel = panel = { kind: 'profile', key: keyOf(signature) };
    profile = null;
    draw();
    try {
      const next = await api.inspectPersonProfile({ bookId, role: signature.role, name: signature.name });
      if (destroyed || panel !== opened) return;
      profile = next;
    } catch (error) {
      if (destroyed || panel !== opened) return;
      panel = null;
      options.setStatus(options.errorMessage(error, WORDS.failed), 'error');
    }
    draw(focus);
  }

  async function find(signature: BookSignatureProjection): Promise<void> {
    const state = panel;
    if (state?.kind !== 'choose' || working) return;
    const text = state.text.trim();
    if (text === '') { state.found = null; draw('[data-person-input="find"]'); return; }
    try {
      const { found } = await api.findPersonSignatures({ bookId, role: signature.role, name: signature.name, text });
      if (destroyed || panel !== state) return;
      state.found = found; problem = null;
    } catch (error) {
      if (destroyed || panel !== state) return;
      problem = options.errorMessage(error, WORDS.failed);
    }
    draw('[data-person-input="find"]');
  }

  async function change(signature: BookSignatureProjection, act: BookPersonChange): Promise<void> {
    if (working || persons === null) return;
    working = true; problem = null;
    draw();
    options.setStatus(WORDS.saving, 'busy');
    try {
      const result = await api.changeBookPerson({ bookId, role: signature.role, name: signature.name, basis: persons.basis, change: act });
      working = false;
      if (destroyed) return;
      persons = result.persons;
      options.setStatus(result.completionLabel, 'success');
      const next = persons.signatures.find((entry) => keyOf(entry) === keyOf(signature));
      if (next?.state === 'confirmed') await showProfile(next); else close();
    } catch (error) {
      working = false;
      if (destroyed) return;
      const said = options.errorMessage(error, WORDS.saveFailed);
      options.setStatus(said, 'error');
      // What moved is read again, so the next press is made on what stands now.
      try { persons = await api.inspectBookPersons({ bookId }); } catch { /* The message below says the act did not go through. */ }
      if (current() === null) panel = null;
      problem = said;
      draw('[role="alert"]');
    }
  }

  async function refresh(): Promise<void> {
    const ticket = reading += 1;
    try {
      const next = await api.inspectBookPersons({ bookId });
      if (destroyed || ticket !== reading) return;
      persons = next; failed = null; panel = null; profile = null; problem = null;
    } catch (error) {
      if (destroyed || ticket !== reading) return;
      persons = null; failed = options.errorMessage(error, WORDS.failed);
    }
    draw();
  }

  draw();
  void refresh();
  return { refresh, destroy() { destroyed = true; } };
}
