import type { RendererApi } from '../shared/protocol.js';
import type {
  BookPersonChange, BookPersonsProjection, BookSignature, BookSignatureProjection, ManuscriptVersionMark, PersonBook, PersonCandidate, PersonProfileProjection, SplitChoice,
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
  same: '是同一个人', different: '不是同一个人', reopen: '重新考虑', keepApart: '仍不是同一个人', alone: '只确认本书，暂不关联其他书',
  only: '只确认是同一个人。各书的授权、学习许可和已有偏好都不变。', coauthors: '合著不明：有多位作者署名，确认各自负责的章节后，才能按作者沿用。',
  find: '查找', finding: '正在查找…', findLabel: '用了别的署名？按姓名或书名查找', noSame: '其他书里没有相同的署名。', noFound: '没有找到符合的署名。',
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

interface ChoosePanel {
  readonly kind: 'choose'; readonly key: string;
  /** What the list shows: a search's answer, or the equal names of the projection while `null`. */
  found: { readonly text: string; readonly list: ReadonlyArray<PersonCandidate>; readonly total: number } | null;
  text: string; finding: number; merging: string | null; readonly reopened: Set<string>;
  /** The places listed, in the order first shown: deciding one never moves the others. */
  order: string[]; readonly known: Map<string, PersonCandidate>; limit: number;
}
/** A form keeps what the editor chose here, not in its controls, so nothing that draws it again can lose it. */
type Panel = ChoosePanel
  | { readonly kind: 'chapters'; readonly key: string; readonly chosen: Set<string> }
  | { readonly kind: 'split'; readonly key: string; books: ReadonlyArray<PersonBook>; readonly choices: Map<string, SplitChoice> }
  | { readonly kind: 'profile'; readonly key: string; profile: PersonProfileProjection | null };
type Focus = string | (() => HTMLElement | null | undefined);
const LISTED = 20;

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
  const { open } = signature.sameName;
  switch (signature.state) {
    case 'confirmed': return signature.otherBooks === 0 ? '已确认' : `已确认 · 另有 ${signature.otherBooks} 本书`;
    case 'unsettled': return '有歧义 · 档案拆分后还没有认定是谁';
    case 'withdrawn': return '已撤销 · 只按本书署名使用';
    default: return open === 0 ? '未关联' : `未关联 · 别的书也有这个署名（${open}）`;
  }
}

/** The chapters as a sentence holds them: the first few by name. */
const chapterWords = (chapters: BookSignatureProjection['chapters']): string => chapters.length === 0 ? '没有章节'
  : `${chapters.slice(0, 3).map((chapter) => `「${chapter.title}」`).join('')}${chapters.length > 3 ? `等 ${chapters.length} 章` : ''}`;

/** What another window changed between two readings, said about the signature the editor is working on. */
export function movedWords(before: BookPersonsProjection, after: BookPersonsProjection, key: string): string {
  const find = (persons: BookPersonsProjection, wanted: string): BookSignatureProjection | undefined => persons.signatures.find((entry) => keyOf(entry) === wanted);
  const ids = (signature: BookSignatureProjection): string => signature.chapters.map((chapter) => chapter.blockId).join();
  const was = find(before, key), now = find(after, key);
  if (now === undefined) return '这个署名已不在本书人员中';
  if (was !== undefined) {
    if (was.state !== now.state) return `这个署名在别处改成了「${signatureStateWords(now)}」`;
    if (ids(was) !== ids(now)) return `这个署名负责的章节在别处改成了${chapterWords(now.chapters)}`;
    if (was.otherBooks !== now.otherBooks) return `这个人名下的其他书在别处从 ${was.otherBooks} 本变成了 ${now.otherBooks} 本`;
  }
  const others = after.signatures.filter((entry) => {
    const earlier = find(before, keyOf(entry));
    return keyOf(entry) !== key && (earlier?.state !== entry.state || earlier.otherBooks !== entry.otherBooks || ids(earlier) !== ids(entry));
  });
  return others.length === 0 ? '别的书的关联刚刚改过，这个署名没有变' : `${others.map((entry) => `${ROLE[entry.role]} ${entry.name}`).join('、')}的关联在别处改过，这个署名没有变`;
}

export function mountPersonIdentity(options: PersonIdentityOptions): { refresh(): Promise<void>; destroy(): void } {
  const { api, bookId, root } = options;
  let persons: BookPersonsProjection | null = null, panel: Panel | null = null;
  let failed: string | null = null, problem: { readonly key: string; readonly place: string | null; readonly text: string } | null = null;
  let working = false, destroyed = false, reading = 0;
  root.classList.add('source-card', 'person-identity');
  root.setAttribute('aria-label', WORDS.heading);

  const button = (action: string, label: string, tone: 'primary' | 'secondary' | 'quiet', run: () => void, about?: string): HTMLButtonElement => {
    const control = el('button', `${tone} btn`, label);
    control.type = 'button';
    control.dataset['personAction'] = action;
    if (about !== undefined) control.setAttribute('aria-label', `${label}：${about}`);
    // A save in progress leaves every control, its value and the focus where they are; it only answers no press.
    control.addEventListener('click', () => { if (!working) run(); });
    return control;
  };
  const row = (...controls: HTMLElement[]): HTMLElement => { const node = el('div', 'button-row compact-actions'); node.append(...controls); return node; };
  const note = (text: string): HTMLElement => el('p', 'field-note', text);
  /** Where a panel starts. It takes the focus when the panel opens, so a held or repeated Enter presses nothing. */
  const head = (text: string): HTMLElement => { const node = el('p', 'person-panel-head', text); node.tabIndex = -1; node.dataset['personHead'] = ''; return node; };
  const alertOf = (text: string): HTMLElement => { const node = el('p', 'attention-note', text); node.setAttribute('role', 'alert'); node.tabIndex = -1; node.dataset['personAlert'] = ''; return node; };
  const signatureOf = (key: string): BookSignatureProjection | null => persons?.signatures.find((entry) => keyOf(entry) === key) ?? null;
  const valued = (attribute: string, value: string): HTMLElement | undefined =>
    Array.from(root.querySelectorAll<HTMLElement>(`[${attribute}]`)).find((node) => node.getAttribute(attribute) === value);
  const candidateRow = (place: string): Focus => () => valued('data-person-candidate', place);
  const inCandidate = (place: string, action: string): Focus => () => valued('data-person-candidate', place)?.querySelector<HTMLElement>(`[data-person-action="${action}"]`);

  function draw(focus?: Focus, preventScroll = false): void {
    if (destroyed) return;
    root.removeAttribute('aria-busy');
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
        else if (problem?.key === keyOf(signature)) item.append(alertOf(problem.text));
        list.append(item);
      }
      nodes.push(list);
    }
    if (problem !== null && persons !== null && signatureOf(problem.key) === null) nodes.push(alertOf(problem.text));
    if (persons?.answers.author === 'coauthors-unclear') nodes.push(note(WORDS.coauthors));
    for (const left of persons?.former ?? []) {
      nodes.push(note(`以前的${ROLE[left.role]}：${left.name}${left.until === null ? '' : `（到 ${day(left.until)} 的稿子为止）`}`));
    }
    // The long list of chapters scrolls by itself: drawn again, it stays at the ones just chosen.
    const scrolled = root.querySelector<HTMLElement>('.person-chapters')?.scrollTop ?? 0;
    root.replaceChildren(...nodes);
    const chapters = root.querySelector<HTMLElement>('.person-chapters');
    if (chapters !== null) chapters.scrollTop = scrolled;
    const target = typeof focus === 'function' ? focus() : focus === undefined ? null : root.querySelector<HTMLElement>(focus);
    target?.focus({ preventScroll });
    // A heading near the lower edge can already be visible while every candidate is below it.
    if (!preventScroll && panel?.kind === 'choose' && target?.hasAttribute('data-person-head') && root.querySelector('[data-person-candidate]')) {
      target.scrollIntoView({ block: 'start', inline: 'nearest' });
    }
  }

  function drawPanel(signature: BookSignatureProjection): HTMLElement {
    const box = el('div', 'person-panel'), open = panel!;
    const body = open.kind === 'profile' ? profilePanel(signature, open.profile) : open.kind === 'chapters' ? chaptersPanel(signature, open.chosen)
      : open.kind === 'split' ? splitPanel(signature, open.books, open.choices) : choosePanel(signature, open);
    // Beside the press it answers: in a list at that Book, in a form just above its buttons.
    if (problem !== null && problem.place === null) body.splice(open.kind === 'choose' ? 1 : -1, 0, alertOf(problem.text));
    box.append(...body);
    box.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !event.isComposing && !working) { event.preventDefault(); event.stopPropagation(); close(); } });
    return box;
  }

  /** The list as it stands now: what was shown keeps its place, and only what is new comes after it. */
  function listed(signature: BookSignatureProjection, state: ChoosePanel): PersonCandidate[] {
    for (const candidate of state.found?.list ?? signature.candidates) {
      const place = placeOf(candidate);
      state.known.set(place, candidate);
      // Who is already the same person is in the profile; one that became so here stays where the editor pressed.
      if (!state.order.includes(place) && (state.found !== null || candidate.relation !== 'same')) state.order.push(place);
    }
    return state.order.map((place) => state.known.get(place)!);
  }

  function choosePanel(signature: BookSignatureProjection, state: ChoosePanel): HTMLElement[] {
    const all = listed(signature, state), shown = all.slice(0, state.limit), rest = all.length - shown.length;
    const { total, open } = signature.sameName, list = el('ul', 'person-candidates');
    for (const candidate of shown) list.append(candidateItem(signature, state, candidate));
    const words = state.found === null ? total === 0 ? WORDS.noSame : `别的书里有 ${total} 处相同的署名，${open === 0 ? '都已经决定过了。' : `其中 ${open} 处还没有决定。`}`
      : state.found.total === 0 ? WORDS.noFound : `按“${state.found.text}”找到 ${state.found.total} 处署名。`;
    const beyond = state.found === null ? total - signature.candidates.length : state.found.total - state.found.list.length;
    const label = el('label', 'person-find'), input = el('input');
    input.type = 'text'; input.value = state.text; input.dataset['personInput'] = 'find';
    input.addEventListener('input', () => { state.text = input.value; });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void find(signature); } });
    label.append(el('span', undefined, WORDS.findLabel), input);
    const finding = note(''); finding.setAttribute('role', 'status'); finding.dataset['personFinding'] = '';
    const more = rest === 0 ? [] : [row(button('more', `再列出 ${Math.min(rest, LISTED)} 处（还有 ${rest} 处）`, 'secondary', () => {
      const next = all[state.limit]!;
      state.limit += LISTED;
      draw(candidateRow(placeOf(next)));
    }))];
    return [head(`${words}${rest === 0 ? '' : `先列出 ${shown.length} 处，列表末尾可以接着列出。`}${beyond > 0 ? `另有 ${beyond} 处没有列出，请用更完整的书名查找。` : ''}`),
      note(WORDS.only), label,
      row(button('find', WORDS.find, 'secondary', () => void find(signature)), signature.state === 'confirmed' ? button('profile', WORDS.profile, 'secondary', () => void showProfile(signature))
        : button('alone', WORDS.alone, 'secondary', () => void change(signature, { kind: 'confirm', same: null })), button('close', WORDS.close, 'quiet', close), finding),
      ...(shown.length === 0 ? [] : [list]), ...more];
  }

  function candidateItem(signature: BookSignatureProjection, state: ChoosePanel, candidate: PersonCandidate): HTMLElement {
    const item = el('li'), place = placeOf(candidate), about = `《${candidate.bookTitle}》${ROLE[signature.role]} ${candidate.name}`;
    item.dataset['personCandidate'] = place;
    item.tabIndex = -1;
    item.append(el('span', undefined, candidate.name === signature.name ? `《${candidate.bookTitle}》也有这个署名` : about));
    const decide = (act: BookPersonChange): void => void change(signature, act, place);
    if (state.merging === place) {
      item.classList.add('person-merging');
      item.append(note(WORDS.mergeNote), row(button('merge', WORDS.merge, 'primary', () => decide({ kind: 'merge', same: named(candidate) }), about),
        button('cancel-merge', WORDS.cancel, 'quiet', () => { state.merging = null; draw(candidateRow(place), true); }, about)));
    } else if (candidate.relation === 'same') item.append(note('已确认是同一个人'));
    else if (candidate.relation === 'different' && !state.reopened.has(place)) {
      // The focus lands on this Book's own harmless button, so Enter pressed again only takes the press back.
      item.append(note('已记为不是同一个人'), button('reopen', WORDS.reopen, 'quiet', () => { state.reopened.add(place); draw(inCandidate(place, 'keep-apart'), true); }, about));
    } else {
      item.append(row(button('same', WORDS.same, 'secondary', () => {
        if (signature.state === 'confirmed' && candidate.confirmed) { state.merging = place; draw(inCandidate(place, 'cancel-merge'), true); }
        else decide({ kind: 'confirm', same: named(candidate) });
      }, about), candidate.relation === 'different' ? button('keep-apart', WORDS.keepApart, 'quiet', () => { state.reopened.delete(place); draw(inCandidate(place, 'reopen'), true); }, about)
        : button('different', WORDS.different, 'quiet', () => decide({ kind: 'distinguish', other: named(candidate) }), about)));
    }
    if (problem?.place === place) item.append(alertOf(problem.text));
    return item;
  }

  function profilePanel(signature: BookSignatureProjection, shown: PersonProfileProjection | null): HTMLElement[] {
    const title = head(`${ROLE[signature.role]} ${signature.name} 的个人档案`);
    if (shown === null) return [title, note(WORDS.loading), row(button('close', WORDS.close, 'quiet', close))];
    const books = el('ul', 'person-books');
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
    return [title, ...(shown.signatures.length > 1 ? [note(`用过的署名：${shown.signatures.join('、')}`)] : []), books,
      ...((shown.rules ?? []).length === 0 ? [] : [note(`写给这位${ROLE[shown.role]}的规则，可在「知识库 › 审阅偏好」修改`), rules]), ...merges, history,
      row(button('link', WORDS.link, 'secondary', () => show('choose', signature)), ...(several ? [button('chapters', WORDS.chapters, 'secondary', () => show('chapters', signature))] : []),
        ...(shown.books.filter((book) => book.current).length > 1 ? [button('split', WORDS.split, 'secondary', () => show('split', signature))] : []),
        button('withdraw', WORDS.withdraw, 'quiet', () => void change(signature, { kind: 'withdraw' })), button('close', WORDS.close, 'quiet', close))];
  }

  function chaptersPanel(signature: BookSignatureProjection, chosen: Set<string>): HTMLElement[] {
    const list = el('fieldset', 'person-chapters');
    list.append(el('legend', undefined, `${signature.name} 负责哪些章节`));
    for (const chapter of persons!.chapters) {
      const label = el('label'), box = el('input');
      box.type = 'checkbox'; box.checked = chosen.has(chapter.blockId); box.dataset['personChapter'] = chapter.blockId;
      box.addEventListener('change', () => { if (box.checked) chosen.add(chapter.blockId); else chosen.delete(chapter.blockId); });
      label.append(box, ` ${chapter.title}`);
      list.append(label);
    }
    return [list, row(button('save-chapters', WORDS.saveChapters, 'primary', () => void change(signature, { kind: 'chapters', blockIds: [...chosen] })), button('back', WORDS.back, 'quiet', () => void showProfile(signature)))];
  }

  function splitPanel(signature: BookSignatureProjection, books: ReadonlyArray<PersonBook>, choices: Map<string, SplitChoice>): HTMLElement[] {
    const list = el('ul', 'person-books'), choiceOf = (book: PersonBook): SplitChoice => choices.get(placeOf(book)) ?? 'stay';
    for (const book of books) {
      const item = el('li'), label = el('label'), select = el('select');
      for (const [value, text] of Object.entries(SPLIT)) { const option = el('option', undefined, text); option.value = value; select.append(option); }
      select.value = choiceOf(book); select.dataset['personSplit'] = placeOf(book);
      select.addEventListener('change', () => { choices.set(placeOf(book), select.value as SplitChoice); });
      label.append(el('span', undefined, `《${book.bookTitle}》“${book.name}”`), select);
      item.append(label); list.append(item);
    }
    return [note(WORDS.splitNote), list, row(button('save-split', WORDS.saveSplit, 'primary', () => void change(signature, { kind: 'split', assignments: books.map((book) => ({ ...named(book), to: choiceOf(book) })) })),
      button('back', WORDS.back, 'quiet', () => void showProfile(signature)))];
  }

  function show(kind: 'choose' | 'chapters' | 'split', signature: BookSignatureProjection): void {
    const key = keyOf(signature), books = panel?.kind === 'profile' ? (panel.profile?.books ?? []).filter((book) => book.current) : [];
    panel = kind === 'choose' ? { kind, key, found: null, text: '', finding: 0, merging: null, reopened: new Set(), order: [], known: new Map(), limit: LISTED }
      : kind === 'chapters' ? { kind, key, chosen: new Set(signature.chapters.map((chapter) => chapter.blockId)) } : { kind, key, books, choices: new Map() };
    problem = null;
    draw(kind === 'choose' ? '[data-person-head]' : kind === 'split' ? 'select' : '[data-person-chapter]');
  }
  function close(): void {
    const key = panel?.key;
    panel = null; problem = null;
    draw(() => key === undefined ? null : valued('data-person-signature', key)?.querySelector<HTMLElement>('button'));
  }

  const readProfile = (signature: BookSignatureProjection): Promise<PersonProfileProjection> => api.inspectPersonProfile({ bookId, role: signature.role, name: signature.name });

  async function showProfile(signature: BookSignatureProjection): Promise<void> {
    const opened: Panel = { kind: 'profile', key: keyOf(signature), profile: null };
    panel = opened; problem = null;
    draw('[data-person-head]');
    try {
      opened.profile = await readProfile(signature);
      if (destroyed || panel !== opened) return;
      draw('[data-person-head]');
    } catch (error) {
      if (destroyed || panel !== opened) return;
      const text = options.errorMessage(error, WORDS.failed);
      panel = null; problem = { key: opened.key, place: null, text };
      options.setStatus(text, 'error');
      draw('[data-person-alert]');
    }
  }

  const search = async (signature: BookSignatureProjection, text: string): Promise<NonNullable<ChoosePanel['found']>> => {
    const { found, total } = await api.findPersonSignatures({ bookId, role: signature.role, name: signature.name, text });
    return { text, list: found, total };
  };

  async function find(signature: BookSignatureProjection): Promise<void> {
    const state = panel;
    if (state?.kind !== 'choose' || working) return;
    const text = state.text.trim(), ticket = state.finding += 1;
    const listAnew = (found: ChoosePanel['found']): void => {
      state.found = found; state.order = []; state.known.clear(); state.limit = LISTED; state.merging = null; state.reopened.clear(); problem = null;
    };
    if (text === '') { listAnew(null); draw('[data-person-input="find"]'); return; }
    const said = root.querySelector<HTMLElement>('[data-person-finding]');
    if (said !== null) said.textContent = WORDS.finding;
    try {
      const found = await search(signature, text);
      if (destroyed || panel !== state || state.finding !== ticket || working) return;
      listAnew(found);
      draw(found.list.length === 0 ? '[data-person-input="find"]' : '[data-person-head]');
    } catch (error) {
      if (destroyed || panel !== state || state.finding !== ticket || working) return;
      problem = { key: state.key, place: null, text: options.errorMessage(error, WORDS.failed) };
      draw('[data-person-input="find"]');
    }
  }

  /** `place`: the Book of the list this act is about. The list then stays open where it is, with that Book decided. */
  async function change(signature: BookSignatureProjection, act: BookPersonChange, place: string | null = null): Promise<void> {
    if (working || persons === null) return;
    const before = persons, key = keyOf(signature), state = panel;
    working = true; problem = null;
    root.setAttribute('aria-busy', 'true');
    for (const control of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')) control.disabled = true;
    options.setStatus(WORDS.saving, 'busy');
    let completed: string;
    try {
      const result = await api.changeBookPerson({ bookId, role: signature.role, name: signature.name, basis: before.basis, change: act });
      persons = result.persons;
      completed = result.completionLabel;
    } catch (error) {
      const said = options.errorMessage(error, WORDS.saveFailed);
      // What moved is read again, so the next press is made on what stands now, with everything the editor chose still chosen.
      try { persons = await api.inspectBookPersons({ bookId }); } catch { /* The act did not go through; its own words say so. */ }
      const text = destroyed ? said : await refused(before, signature, said);
      working = false;
      if (destroyed) return;
      problem = { key, place: panel?.kind === 'choose' ? place : null, text };
      options.setStatus(text, 'error');
      draw('[data-person-alert]');
      return;
    }
    const next = signatureOf(key);
    let opened: PersonProfileProjection | null = null;
    if (place !== null && state?.kind === 'choose') {
      state.merging = null; state.reopened.delete(place);
      if (state.found !== null) state.found = await search(signature, state.found.text).catch(() => state.found);
      // Decided here, whether or not the new reading reaches it.
      const known = state.known.get(place);
      if (known !== undefined) state.known.set(place, { ...known, relation: act.kind === 'distinguish' ? 'different' : 'same' });
    } else if (next?.state === 'confirmed') opened = await readProfile(next).catch(() => null);
    working = false;
    if (destroyed) return;
    options.setStatus(completed, 'success');
    if (panel !== state) draw();
    else if (place !== null) draw(candidateRow(place), true);
    else if (opened !== null) { panel = { kind: 'profile', key, profile: opened }; draw('[data-person-head]'); }
    else close();
  }

  /** Why an act was refused and what to do now, over the newest reading. A form whose person is gone closes; any other keeps its choices. */
  async function refused(before: BookPersonsProjection, signature: BookSignatureProjection, said: string): Promise<string> {
    const after = persons!, key = keyOf(signature), now = signatureOf(key), state = panel, moved = after.basis !== before.basis || after.peopleVersion !== before.peopleVersion;
    const why = moved ? `还没有保存：${movedWords(before, after, key)}。` : said;
    if (state === null || state.key !== key) return why;
    if (now === null) { panel = null; return why; }
    if (state.kind === 'choose') {
      if (state.found !== null) state.found = await search(now, state.found.text).catch(() => state.found);
      return moved ? `${why}请看过再按一次。` : said;
    }
    if (now.state !== 'confirmed') { panel = null; return `${why}请先重新确认这个署名。`; }
    if (state.kind === 'chapters') {
      const gone = before.chapters.filter((chapter) => state.chosen.has(chapter.blockId) && !after.chapters.some((entry) => entry.blockId === chapter.blockId));
      for (const chapter of gone) state.chosen.delete(chapter.blockId);
      if (!moved && gone.length === 0) return said;
      return `${moved ? why : '还没有保存。'}${gone.length === 0 ? '你勾选的章节都还在' : `${chapterWords(gone)}已不在稿件里，其余勾选都还在`}，核对后再按一次「${WORDS.saveChapters}」。`;
    }
    const profile = await readProfile(now).catch(() => null);
    if (profile === null) return why;
    if (state.kind === 'profile') { state.profile = profile; return moved ? `${why}请看过再按一次。` : said; }
    const books = profile.books.filter((book) => book.current);
    if (books.length < 2) { panel = { kind: 'profile', key, profile }; return `${why}这份档案现在只有一本书，不用再拆分。`; }
    const missing = (from: ReadonlyArray<PersonBook>, list: ReadonlyArray<PersonBook>): string =>
      from.filter((book) => !list.some((entry) => placeOf(entry) === placeOf(book))).map((book) => `《${book.bookTitle}》`).join('');
    const joined = missing(books, state.books), left = missing(state.books, books);
    state.books = books;
    return !moved ? said : `${why}${left === '' ? '' : `${left}已不在这份档案里。`}${joined === '' ? '' : `${joined}是刚加入的，请为它选一项。`}你选好的都还在，核对后再按一次「${WORDS.saveSplit}」。`;
  }

  async function refresh(): Promise<void> {
    const ticket = reading += 1;
    try {
      const next = await api.inspectBookPersons({ bookId });
      if (destroyed || ticket !== reading) return;
      persons = next; failed = null; panel = null; problem = null;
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
