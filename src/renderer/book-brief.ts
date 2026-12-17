import type { RendererApi } from '../shared/protocol.js';
import {
  BOOK_BRIEF_CARRIED_FIELDS, BOOK_BRIEF_FIELD_LABELS, BOOK_BRIEF_SCALES, BOOK_BRIEF_STAGES, BOOK_BRIEF_UNDECIDED, BRIEF_LOCAL_CHECK_REASON,
  MAX_BOOK_BRIEF_GENRE_CHARACTERS, MAX_BOOK_BRIEF_PERIOD_CHARACTERS, MAX_BOOK_BRIEF_STYLE_CHARACTERS, bookBriefFieldText, bookBriefNotices, bookBriefPersonText, readBookBriefFields,
  type BookBriefFields, type BookBriefLaunchChoice, type BookBriefNotice, type BookBriefOfferedPerson, type BookBriefOverride, type BookBriefPerson, type BookBriefProjection,
  type BookBriefUseProjection,
} from '../shared/protocol/book-brief.js';

/**
 * 本书编辑简报 on screen (Issue #1872; editor surfaces §13.2): the five fields on a Book's 工作概览 and on the review launch form,
 * and the read-only account of what one Run was started under. Every field may be left 未定, and nothing here asks for a
 * delivery purpose.
 */
export const BOOK_BRIEF_HEADING = '本书编辑简报';
const WORDS = {
  edit: '编辑简报…', save: '保存到本书', onlyThisRun: '只用于这次审阅', cancel: '取消', dropOnlyThisRun: '改回本书简报', retry: '重新读取',
  hint: '五项都可以不填，不填按未定处理。修改从下次启动起生效，不改变已开始的任务。',
  unsaved: '简报有未保存的修改，请先保存到本书、只用于这次审阅，或取消修改。',
  readFailed: '暂时读不到本书简报。', saveFailed: '未能保存简报。', saving: '正在保存简报…',
  invalid: `作品体裁最多 ${MAX_BOOK_BRIEF_GENRE_CHARACTERS} 字，时代背景最多 ${MAX_BOOK_BRIEF_PERIOD_CHARACTERS} 字，风格禁区最多 ${MAX_BOOK_BRIEF_STYLE_CHARACTERS} 字，都不能换行。`,
  noPeople: '本书还没有登记作者或责编。', gonePerson: '已不在本书人员中',
} as const;

type BriefApi = Partial<Pick<RendererApi, 'inspectBookBrief' | 'updateBookBrief'>>;
interface Draft { genre: string; background: string; scale: string; protectedStyle: string; stage: string; people: BookBriefPerson[]; problem: string | null }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const FIELDS = ['genre', 'period', 'protectedStyle', 'stage', 'people'] as const;
const same = (left: BookBriefPerson, right: BookBriefPerson): boolean => left.field === right.field && left.name === right.name;

function fieldList(fields: BookBriefFields, onlyThisRun: ReadonlyArray<string>): HTMLElement {
  const list = el('dl', 'book-brief-fields');
  for (const field of FIELDS) {
    const value = el('dd', undefined, bookBriefFieldText(fields, field) + (onlyThisRun.includes(field) ? '（只用于这一次）' : ''));
    value.dataset['briefField'] = field;
    list.append(el('dt', undefined, BOOK_BRIEF_FIELD_LABELS[field]), value);
  }
  return list;
}

function noticeList(notices: ReadonlyArray<BookBriefNotice>): HTMLElement | null {
  if (notices.length === 0) return null;
  const list = el('ul', 'book-brief-notices');
  for (const notice of notices) {
    const item = el('li', notice.kind === 'conflict' || notice.kind === 'not-carried' ? 'attention-note' : 'field-note', notice.text);
    item.dataset['briefNotice'] = notice.kind;
    list.append(item);
  }
  return list;
}

/** `历史小说 · 民国初年江南 · 原貌保留`, or 未定 when nothing that a check reads is filled. */
function summaryLine(fields: BookBriefFields): string {
  const filled = BOOK_BRIEF_CARRIED_FIELDS.filter((field) => field === 'period' ? fields.period.background !== null || fields.period.scale !== null : fields[field] !== null);
  return filled.length === 0 ? `${BOOK_BRIEF_UNDECIDED}，可以跳过` : filled.map((field) => bookBriefFieldText(fields, field)).join(' · ');
}

export interface BookBriefOptions {
  readonly bookId: string;
  readonly api: BriefApi;
  /** `book` edits the Book's brief; `launch` may also set the three carried fields for one review alone. */
  readonly mode: 'book' | 'launch';
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  /** The choice a launch would send changed. */
  changed?(): void;
}

export interface BookBriefView {
  readonly element: HTMLElement;
  /** What the launch sends: nothing while the brief could not be read, so the service takes the Book's current version. */
  launchChoice(): BookBriefLaunchChoice | undefined;
  /** Why a start must wait: an edit neither saved nor set for this run. */
  blocker(): string | null;
  /** The checks now chosen, for what is said before any plan is read. */
  showCategories(categories: ReadonlyArray<{ readonly categoryId: string; readonly label: string }>): void;
  /** The service's own reading for the plan on screen; `undefined` once a choice made it stale. */
  showUse(use: BookBriefUseProjection | undefined): void;
  refresh(): Promise<void>;
  destroy(): void;
}

let identities = 0;

export function createBookBrief(options: BookBriefOptions): BookBriefView {
  const element = el('section', options.mode === 'book' ? 'source-card book-brief' : 'book-brief');
  element.setAttribute('aria-label', BOOK_BRIEF_HEADING);
  let brief: BookBriefProjection | null = null;
  let failed: string | null = null;
  let override: BookBriefOverride | null = null;
  let draft: Draft | null = null;
  let working = false;
  let destroyed = false;
  let expanded = false;
  let reading = 0;
  let categories: ReadonlyArray<{ categoryId: string; label: string }> = [];
  let use: BookBriefUseProjection | undefined;

  const button = (action: string, label: string, className: string, run: () => void): HTMLButtonElement => {
    const control = el('button', `${className} btn`, label);
    control.type = 'button';
    control.dataset['briefAction'] = action;
    control.disabled = working;
    control.addEventListener('click', run);
    return control;
  };
  const effective = (): BookBriefFields => ({ ...brief!.fields, ...override });

  function fieldsOf(current: Draft): BookBriefFields | null {
    const text = (value: string): string | null => value.trim() === '' ? null : value;
    return readBookBriefFields({ genre: text(current.genre), period: { background: text(current.background), scale: text(current.scale) },
      protectedStyle: text(current.protectedStyle), stage: text(current.stage), people: current.people });
  }

  function currentNotices(): ReadonlyArray<BookBriefNotice> {
    return use?.notices ?? bookBriefNotices(effective(), categories.map(({ categoryId, label }) => categoryId === 'local-text-check'
      ? { categoryId, label, carried: false, reason: BRIEF_LOCAL_CHECK_REASON } : { categoryId, label, carried: true, reason: null }));
  }

  function draw(focus?: string): void {
    if (destroyed) return;
    const nodes: HTMLElement[] = options.mode === 'book' ? [el('h3', undefined, BOOK_BRIEF_HEADING)] : [];
    if (brief === null) {
      nodes.push(el('p', failed === null ? 'field-note' : 'attention-note', failed ?? '正在读取本书简报…'));
      if (failed !== null) nodes.push(button('retry', WORDS.retry, 'secondary', () => void refresh()));
    } else {
      element.dataset['briefVersion'] = String(brief.version);
      const body: HTMLElement[] = draft === null ? [fieldList(effective(), Object.keys(override ?? {})), actions()] : [form(draft)];
      if (options.mode === 'launch') {
        const notices = currentNotices();
        const fold = el('details', 'book-brief-fold');
        fold.open = expanded || draft !== null;
        fold.addEventListener('toggle', () => { expanded = fold.open; });
        const background = noticeList(notices.filter((notice) => notice.kind === 'background'));
        fold.append(el('summary', undefined, `${BOOK_BRIEF_HEADING}：${summaryLine(effective())}${override === null ? '' : '（有只用于这一次的尺度）'}`),
          ...body, ...(background === null ? [] : [background]));
        nodes.push(fold);
        // What limits the results stands outside the fold, where it is read before 开始审阅.
        const front = noticeList(notices.filter((notice) => notice.kind !== 'background'));
        if (front !== null) nodes.push(front);
      } else nodes.push(...body);
    }
    element.replaceChildren(...nodes);
    if (focus !== undefined) element.querySelector<HTMLElement>(focus)?.focus();
  }

  function actions(): HTMLElement {
    const row = el('div', 'button-row compact-actions');
    row.append(button('edit', WORDS.edit, 'secondary', open));
    if (override !== null) row.append(button('drop-only-this-run', WORDS.dropOnlyThisRun, 'quiet', () => settle(() => { override = null; })));
    return row;
  }

  /** One change of what a launch would send, then the form closed over it. */
  function settle(change: () => void): void {
    change();
    draft = null;
    use = undefined;
    options.changed?.();
    draw('[data-brief-action="edit"]');
  }

  function form(current: Draft): HTMLElement {
    const box = el('div', 'book-brief-form');
    const why = el('span', 'book-brief-reason');
    identities += 1;
    why.id = `book-brief-reason-${identities}`;
    const field = (label: string, control: HTMLInputElement | HTMLSelectElement, name: string, event: 'input' | 'change', store: (value: string) => void): HTMLElement => {
      const wrap = el('label', 'book-brief-field');
      control.dataset['briefInput'] = name;
      control.disabled = working;
      control.addEventListener(event, () => { store(control.value); current.problem = null; sync(); });
      wrap.append(el('span', undefined, label), control);
      return wrap;
    };
    const input = (value: string, placeholder: string): HTMLInputElement => {
      const node = el('input');
      node.type = 'text';
      node.value = value;
      node.placeholder = placeholder;
      return node;
    };
    const select = (value: string, choices: Readonly<Record<string, string>>): HTMLSelectElement => {
      const node = el('select');
      for (const [id, label] of [['', BOOK_BRIEF_UNDECIDED], ...Object.entries(choices)]) {
        const option = el('option', undefined, label);
        option.value = id!;
        node.append(option);
      }
      node.value = value;
      return node;
    };
    const offered = brief!.offeredPeople;
    const gone = current.people.filter((person) => !offered.some((entry) => same(entry, person)));
    const save = button('save', WORDS.save, 'primary', () => void saveDraft());
    const once = options.mode === 'launch' ? button('only-this-run', WORDS.onlyThisRun, 'secondary', useOnce) : null;
    const row = el('div', 'button-row');
    row.append(save, ...(once === null ? [] : [once]), button('cancel', WORDS.cancel, 'quiet', close), why);
    const problem = el('p', 'attention-note');
    problem.setAttribute('role', 'alert');
    box.append(
      field(BOOK_BRIEF_FIELD_LABELS.genre, input(current.genre, '可以混合，如：历史小说、书信体'), 'genre', 'input', (value) => { current.genre = value; }),
      field('时代背景', input(current.background, '如：民国初年江南'), 'background', 'input', (value) => { current.background = value; }),
      field('语体尺度', select(current.scale, BOOK_BRIEF_SCALES), 'scale', 'change', (value) => { current.scale = value; }),
      field(BOOK_BRIEF_FIELD_LABELS.protectedStyle, input(current.protectedStyle, '一句话，如：保留方言对白与有意断句'), 'protectedStyle', 'input', (value) => { current.protectedStyle = value; }),
      field(BOOK_BRIEF_FIELD_LABELS.stage, select(current.stage, BOOK_BRIEF_STAGES), 'stage', 'change', (value) => { current.stage = value; }),
      peopleField(current, offered, gone, () => sync()), el('p', 'field-note', WORDS.hint), problem, row,
    );
    function sync(): void {
      const fields = fieldsOf(current);
      const stale = fields !== null && fields.people.some((person) => !offered.some((entry) => same(entry, person)));
      why.textContent = fields === null ? WORDS.invalid : stale ? `请先取消勾选${WORDS.gonePerson}的人。` : '';
      why.hidden = why.textContent === '';
      save.disabled = working || fields === null || stale;
      save.setAttribute('aria-describedby', why.id);
      if (once !== null) once.disabled = working || fields === null;
      problem.textContent = current.problem ?? '';
      problem.hidden = current.problem === null;
    }
    box.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      // Enter in a field never starts the review the form sits in, and Escape leaves this edit alone.
      if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') event.preventDefault();
      if (event.key === 'Escape' && !working) { event.preventDefault(); event.stopPropagation(); close(); }
    });
    sync();
    return box;
  }

  function peopleField(current: Draft, offered: ReadonlyArray<BookBriefOfferedPerson>, gone: ReadonlyArray<BookBriefPerson>, changed: () => void): HTMLElement {
    const people = el('fieldset', 'book-brief-people');
    people.append(el('legend', undefined, BOOK_BRIEF_FIELD_LABELS.people));
    for (const person of [...offered, ...gone]) {
      const label = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = current.people.some((entry) => same(entry, person));
      box.disabled = working;
      box.dataset['briefPerson'] = `${person.field}:${person.name}`;
      box.addEventListener('change', () => {
        current.people = box.checked ? [...current.people, { field: person.field, name: person.name }] : current.people.filter((entry) => !same(entry, person));
        current.problem = null;
        changed();
      });
      label.append(box, ` ${bookBriefPersonText(person)}${gone.includes(person) ? `（${WORDS.gonePerson}）` : ''}`);
      people.append(label);
    }
    if (offered.length + gone.length === 0) people.append(el('p', 'field-note', WORDS.noPeople));
    return people;
  }

  function open(): void {
    if (brief === null || working) return;
    const fields = effective();
    draft = { genre: fields.genre ?? '', background: fields.period.background ?? '', scale: fields.period.scale ?? '', protectedStyle: fields.protectedStyle ?? '',
      stage: fields.stage ?? '', people: [...fields.people], problem: null };
    draw('[data-brief-input="genre"]');
    void renewPeople(draft);
  }

  /** 人员 may have been saved beside this card since it was read: only the offer is renewed, never what is being typed. */
  async function renewPeople(current: Draft): Promise<void> {
    if (options.api.inspectBookBrief === undefined) return;
    try {
      const { offeredPeople } = (await options.api.inspectBookBrief({ bookId: options.bookId, reviewRunId: null })).brief;
      if (destroyed || working || draft !== current || brief === null || JSON.stringify(offeredPeople) === JSON.stringify(brief.offeredPeople)) return;
      brief = { ...brief, offeredPeople };
      const at = element.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset['briefInput'] : undefined;
      draw(at === undefined ? undefined : `[data-brief-input="${at}"]`);
    } catch { /* The people read with the brief stay offered; a save checks them again. */ }
  }

  function close(): void {
    if (working || draft === null) return;
    draft = null;
    draw('[data-brief-action="edit"]');
  }

  /** 只用于这次审阅: the three carried fields where they differ from the Book's. The Book's own brief is not touched. */
  function useOnce(): void {
    const fields = draft === null ? null : fieldsOf(draft);
    if (brief === null || fields === null || working) return;
    if (fields.stage !== brief.fields.stage || JSON.stringify(fields.people) !== JSON.stringify(brief.fields.people)) {
      draft!.problem = `${BOOK_BRIEF_FIELD_LABELS.stage}和${BOOK_BRIEF_FIELD_LABELS.people}不影响这次检查，只能保存到本书。`;
      draw('[data-brief-action="only-this-run"]');
      return;
    }
    const own = brief.fields;
    const differing = BOOK_BRIEF_CARRIED_FIELDS.filter((field) => JSON.stringify(fields[field]) !== JSON.stringify(own[field]));
    settle(() => { override = differing.length === 0 ? null : Object.fromEntries(differing.map((field) => [field, fields[field]])) as BookBriefOverride; });
  }

  async function saveDraft(): Promise<void> {
    const current = draft;
    const fields = current === null ? null : fieldsOf(current);
    if (current === null || fields === null || brief === null || working || options.api.updateBookBrief === undefined) return;
    working = true;
    draw();
    options.setStatus(WORDS.saving, 'busy');
    try {
      const result = await options.api.updateBookBrief({ bookId: options.bookId, expectedVersion: brief.version, fields });
      working = false;
      if (destroyed) return;
      settle(() => { brief = result.brief; override = null; });
      options.setStatus(result.completionLabel, 'success');
    } catch (error) {
      working = false;
      if (destroyed) return;
      current.problem = options.errorMessage(error, WORDS.saveFailed);
      draw('[data-brief-action="save"]');
      options.setStatus(current.problem, 'error');
    }
  }

  async function refresh(): Promise<void> {
    reading += 1;
    const ticket = reading;
    try {
      if (options.api.inspectBookBrief === undefined) throw new Error('BOOK_BRIEF_UNAVAILABLE');
      const next = await options.api.inspectBookBrief({ bookId: options.bookId, reviewRunId: null });
      if (destroyed || ticket !== reading) return;
      brief = next.brief;
      failed = null;
      use = undefined;
    } catch (error) {
      if (destroyed || ticket !== reading) return;
      if (brief === null) failed = options.errorMessage(error, WORDS.readFailed);
    }
    draw();
  }

  draw();
  void refresh();
  return {
    element,
    launchChoice: () => brief === null ? undefined : { expectedVersion: brief.version, ...(override === null ? {} : { onlyThisRun: override }) },
    blocker: () => draft === null ? null : WORDS.unsaved,
    showCategories: (next) => {
      if (next.map((entry) => entry.categoryId).join() === categories.map((entry) => entry.categoryId).join()) return;
      categories = next;
      use = undefined;
      if (draft === null) draw();
    },
    showUse: (next) => {
      if (use === next) return;
      use = next;
      if (draft === null) draw();
    },
    refresh,
    destroy: () => { destroyed = true; },
  };
}

/** 本次采用的简报 of one Review Run, read when the editor opens it: its version, what each check carried, what stayed out and why. */
export function createRunBrief(options: { readonly bookId: string; readonly reviewRunId: string; readonly api: BriefApi; errorMessage(error: unknown, fallback: string): string }): HTMLDetailsElement {
  const fold = el('details', 'book-brief-run');
  fold.dataset['briefRun'] = options.reviewRunId;
  const body = el('div');
  fold.append(el('summary', undefined, '本次采用的简报'), body);
  let asked = false;
  fold.addEventListener('toggle', () => {
    if (!fold.open || asked || options.api.inspectBookBrief === undefined) return;
    asked = true;
    body.replaceChildren(el('p', 'field-note', '正在读取本次采用的简报…'));
    void options.api.inspectBookBrief({ bookId: options.bookId, reviewRunId: options.reviewRunId }).then(({ brief, run }) => {
      const use = run?.use ?? null;
      if (use === null) {
        body.replaceChildren(el('p', 'field-note', '这次审阅开始时还没有编辑简报，没有可回查的尺度。'));
        return;
      }
      fold.dataset['briefVersion'] = String(use.version);
      const carried = use.categories.filter((entry) => entry.carried).map((entry) => entry.label);
      const notices = noticeList(use.notices);
      const version = use.version === 0 ? '启动时本书还没有保存过简报' : `第 ${use.version} 版`;
      const once = use.onlyThisRun.length === 0 ? '' : '，另有只用于这一次的尺度';
      const later = brief.version === use.version ? '' : `；本书简报现在是第 ${brief.version} 版，不影响这次结果`;
      body.replaceChildren(el('p', undefined, `${version}${once}${later}。`), fieldList(use.fields, use.onlyThisRun),
        el('p', 'field-note', carried.length === 0 ? '这次没有检查携带简报。' : `携带了简报的检查：${carried.join('、')}。`), ...(notices === null ? [] : [notices]));
    }, (error: unknown) => {
      // Closed and opened again, it is read again.
      asked = false;
      body.replaceChildren(el('p', 'attention-note', options.errorMessage(error, '暂时读不到这次采用的简报。')));
    });
  });
  return fold;
}
