import type {
  BookSummaryCursor, BookSummaryProjection, GitHubSkillInstalledItem, GitHubSkillPreviewView, GitHubSkillPreviews, GitHubSkillProblem, GitHubSkillsFound, RendererApi,
  SkillLibraryActions, SkillLibraryCommand, SkillLibraryPage, SkillUseMode, SkillUseScope,
} from '../shared/protocol.js';
import type { SkillLabelTranslation } from '../shared/protocol/skill-writing.js';
import { stateTerm } from './components/controls.js';
import { holdWhilePressed } from './press-hold.js';
import {
  SKILL_LABEL_ACTIONS, SKILL_LABEL_BESIDE, SKILL_LABEL_DISCLOSURE, SKILL_LABEL_STATUS, SKILL_TALK_RESULT, SKILL_TALK_USAGE_UNKNOWN, skillLabelLeavingLine, skillTalkUsageLine,
} from './skill-conversation-labels.js';
import { technicalDisclosure } from './technical-layer.js';
import {
  SKILL_INSTALL_ACTIONS, SKILL_INSTALL_BOOKS_CHOOSE, SKILL_INSTALL_BOOKS_INCOMPLETE, SKILL_INSTALL_BOOKS_UNCONFIRMED, SKILL_INSTALL_EXAMPLE, SKILL_INSTALL_FIELD, SKILL_INSTALL_HEADING, SKILL_INSTALL_MANUAL_ONLY_SKIPPED, SKILL_INSTALL_NOTHING_FOUND,
  SKILL_INSTALL_OMISSIONS_ACCEPT, SKILL_INSTALL_PICK_NONE, SKILL_INSTALL_STATUS, SKILL_INSTALL_USE_HEADING, SKILL_INSTALL_USE_INCOMPLETE, SKILL_MODE_LABELS, SKILL_MODE_NOTES,
  SKILL_SCOPE_LABELS, skillFoundLine, skillGapLine, skillInstalledLine, skillMissingTitlesLine, skillPreviewSourceLine, skillRepeatedTitlesLine, skillSuggestedLine, skillToolLine, skillVerdictTone,
} from './skill-library-labels.js';

type GitHubAction = 'github-find' | 'github-preview' | 'github-check-update' | 'github-install' | 'translate-labels';
type Notice = { readonly tone: 'problem' | 'question' | 'info'; readonly text: string };

export interface SkillInstallOptions {
  readonly root: HTMLElement;
  readonly api: Pick<RendererApi, 'skillLibrary' | 'listBooks'>;
  /** `update` asks for no address: the card only shows what 检查更新 found for one Skill that came from GitHub. */
  readonly purpose?: 'install' | 'update';
  setStatus(text: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  /** An installation was written: whoever lists Skills reads them again. */
  readonly installed?: (items: readonly GitHubSkillInstalledItem[]) => void;
  /** Show one installed Skill; without it the answer of an installation offers no 查看. */
  readonly open?: (skillId: string) => void;
}
export interface SkillInstallCard {
  /** Whether this AI7 reads GitHub now, as the library's own listing says. */
  available(github: SkillLibraryPage['github']): void;
  /** 检查更新 for one Skill from GitHub: its preview is confirmed here like an installation. */
  checkUpdate(skillId: string): Promise<void>;
  /**
   * What the editor just asked for in their own words elsewhere (AI 助手's composer): the card is filled with exactly that text and
   * looks for the Skills, as 查找技能 would. False when the card is in the middle of something and took nothing.
   */
  request(text: string): boolean;
}

const GITHUB_ADDRESS = /(?:https?:\/\/)?(?:www\.)?github\.com\/[A-Za-z0-9][\w.-]*\/[\w.-]+/iu;
const INSTALL_WORDS = /安装|装上|装一下|装进|装到|帮我装|请装|\binstall\b/iu;
const SKILL_WORDS = /技能|skill/iu;
const QUESTION_WORDS = /[?？]|吗|呢|怎么|如何|怎样|什么|为何|为什么|能不能|能否|可不可以|是否|哪|\b(?:what|how|why|which|can|could|should|is|does)\b/iu;
/**
 * What a sentence the editor sent elsewhere (AI 助手's composer) asks about installing a Skill, by fixed rules and without reading
 * anything: `install` only for a GitHub address with a plain wish to install a Skill; `ask` when it names an address and a Skill
 * or an installation but reads as a question or lacks one of the two, so the editor is asked which they meant; null for anything
 * else, a question about GitHub included, which stays an ordinary question.
 */
export function readSkillInstallWish(text: string): 'install' | 'ask' | null {
  if (!GITHUB_ADDRESS.test(text)) return null;
  // The words are the editor's own: what an address happens to spell (…/install-skills) says nothing of their wish.
  const words = text.replace(/(?:https?:\/\/)?(?:www\.)?github\.com\/[\w.~:/?#@!$&'()*+,;=%-]*/giu, ' ');
  const install = INSTALL_WORDS.test(words); const skill = SKILL_WORDS.test(words);
  if (!install && !skill) return null;
  return install && skill && !QUESTION_WORDS.test(words) ? 'install' : 'ask';
}

/** A name or description with letters and none of them Chinese: the only lines a translation is offered for. */
const foreign = (text: string): boolean => /\p{L}/u.test(text) && !/\p{Script=Han}/u.test(text);
const MAX_LABELS = 24;
const PROBLEMS: ReadonlySet<string> = new Set(['unavailable', 'busy', 'unsupported', 'ambiguous-ref', 'not-found', 'limit', 'rate-limited', 'cancelled', 'error']);
const MAX_BOOK_PAGES = 10;
let cards = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function list(className: string, lines: readonly string[]): HTMLUListElement {
  const node = el('ul', className);
  for (const line of lines) node.append(el('li', undefined, line));
  return node;
}

/**
 * Issue #1772 (K3, K4c): installing a Skill from a public GitHub address, as 知识库 › 技能库 and AI 助手 both offer it. The service reads
 * the editor's words with fixed rules and reads GitHub itself; this card only asks, shows and confirms. Nothing is ticked, chosen or
 * written for the editor: a suggestion is a mark beside a choice, a use is a form the editor fills, and an installation names the
 * exact preview on screen. Each reading has its own `workId`, which 取消 stops; an answer that says the source changed shows the
 * fresh preview and waits again.
 *
 * K5f: a package whose name or description is not in Chinese can be shown with a Chinese one beside it, only when the editor asks
 * and after the page said which lines leave (`translate-labels`). The original stays as it is, the Chinese belongs to that exact
 * preview and is dropped with it, and an installation neither waits for it nor carries it.
 */
export function mountSkillInstall(options: SkillInstallOptions): SkillInstallCard {
  const { root, api, setStatus, errorMessage } = options;
  const purpose = options.purpose ?? 'install';
  const card = `skill-install-${cards += 1}`;
  let phase: 'idle' | 'found' | 'previewed' | 'installed' = 'idle';
  let github: SkillLibraryPage['github'] | null = null;
  let work: { readonly workId: string; readonly label: string } | null = null;
  let run = 0;
  let notice: Notice | null = null;
  let found: GitHubSkillsFound | null = null;
  const ticked = new Set<string>();
  let previews: readonly GitHubSkillPreviewView[] = [];
  let failures: GitHubSkillPreviews['failures'] = [];
  const picked = new Set<string>();
  let mode: SkillUseMode | null = null;
  let scope: SkillUseScope['kind'] | null = null;
  const scopeBooks = new Set<string>();
  let books: BookSummaryProjection[] = [];
  let booksAfter: BookSummaryCursor | null = null;
  let booksRead = false;
  /** Titles the editor wrote that no Book has, and titles more than one Book has: neither is chosen for them. */
  let missing: readonly string[] = [];
  let repeated: readonly string[] = [];
  /** The Books could not all be read, so no title was matched. */
  let booksIncomplete = false;
  /** False while a title the editor wrote is unresolved and they have not yet chosen the Books themselves. */
  let booksReviewed = true;
  let prefilled = false;
  /** A step on this machine still under way (matching the Books), cancellable like a reading. */
  let pending: string | null = null;
  /** Whatever is awaited belongs to one request; a newer request, 取消 or 不安装 leaves its answer unused. */
  let step = 0;
  const busy = (): boolean => work !== null || pending !== null;
  let installedItems: readonly GitHubSkillInstalledItem[] = [];
  /** The Chinese lines asked for, by the preview they were made for. A preview read again has another id and shows none of them. */
  const labels = new Map<string, SkillLabelTranslation>();
  /** The editor asked what a translation would send and has not answered yet. */
  let labelOffer = false;

  const field = el('textarea', 'ui-input skill-install-text');
  field.rows = 3; field.maxLength = 2000; field.dataset['skillInstallField'] = 'text';
  field.setAttribute('aria-label', SKILL_INSTALL_FIELD);
  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); void find(); }
  });
  const stage = el('div', 'skill-install-stage');
  // The card is drawn again whenever an answer arrives; what the editor is pressing is not replaced until it is released (#1867).
  const hold = holdWhilePressed(stage);
  const focusStage = (selector: string): void => hold.afterDraw(() => stage.querySelector<HTMLElement>(selector)?.focus());
  root.classList.add('skill-install');
  if (purpose === 'install') {
    const label = el('label', 'skill-install-entry'); label.append(el('span', undefined, SKILL_INSTALL_FIELD), field);
    root.replaceChildren(el('h4', undefined, SKILL_INSTALL_HEADING), label, el('p', 'field-note', SKILL_INSTALL_EXAMPLE), stage);
  } else root.replaceChildren(stage);

  const button = (label: string, action: string, className: string, run: () => void | Promise<void>): HTMLButtonElement => {
    const node = el('button', `btn ${className}`, label); node.type = 'button'; node.dataset['skillInstallAction'] = action;
    node.disabled = busy() && action !== 'cancel';
    node.addEventListener('click', () => void run());
    return node;
  };
  // Leaving the page stops a reading still under way, so the next one is not told another is busy. It watches only while one runs.
  const left = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { if (!root.isConnected) { cancel(); left?.disconnect(); } });
  const problemOf = (answer: { readonly status?: string }): GitHubSkillProblem | null => typeof answer.status === 'string' && PROBLEMS.has(answer.status) ? answer as GitHubSkillProblem : null;
  function fail(problem: GitHubSkillProblem): void {
    if (problem.status === 'unavailable') github = { available: false, message: problem.message };
    notice = { tone: problem.status === 'cancelled' ? 'info' : 'problem', text: problem.path === undefined ? problem.message : `${problem.message}（${problem.path}）` };
    if (problem.status === 'cancelled') setStatus(problem.message); else setStatus(problem.message, 'error');
    render();
  }
  /** One reading of GitHub or one installation, under its own `workId`. null: it failed and says so, or the card has moved on. */
  async function ask<A extends GitHubAction>(label: string, command: (workId: string) => SkillLibraryCommand<A>): Promise<SkillLibraryActions[A]['output'] | null> {
    if (busy()) return null;
    const mine = run += 1;
    const workId = crypto.randomUUID();
    work = { workId, label }; notice = null;
    render(); setStatus(label, 'busy');
    left?.observe(document.body, { childList: true, subtree: true });
    try {
      const answer = await api.skillLibrary(command(workId));
      if (mine === run) { work = null; left?.disconnect(); }
      return mine === run && root.isConnected ? answer : null;
    } catch (error) {
      if (mine === run) left?.disconnect();
      if (mine !== run || !root.isConnected) return null;
      work = null;
      const text = errorMessage(error, '没能完成这一步，没有保存任何内容。');
      notice = { tone: 'problem', text }; setStatus(text, 'error'); render();
      return null;
    }
  }
  function cancel(): void {
    // The reading answers `cancelled` itself; nothing it found is kept.
    if (work !== null) { void api.skillLibrary({ action: 'cancel', workId: work.workId }).catch(() => undefined); return; }
    if (pending === null) return;
    // Nothing was read from GitHub for this step, and nothing it matched is used.
    step += 1; pending = null; phase = 'idle'; found = null; previews = []; failures = []; ticked.clear();
    notice = { tone: 'info', text: SKILL_INSTALL_STATUS.cancelled }; setStatus(SKILL_INSTALL_STATUS.cancelled);
    if (root.isConnected) render();
  }
  async function readBooks(more = false): Promise<void> {
    if (booksRead && !more) return;
    const page = await api.listBooks({ after: more ? booksAfter : null });
    books = more ? [...books, ...page.items] : [...page.items]; booksAfter = page.nextCursor; booksRead = true;
  }
  /**
   * What the editor wrote about the use fills the form; they still read it and confirm it with the installation. A Book is ticked
   * for them only when exactly one Book has exactly the title they wrote. A title no Book has, or more than one has, ticks nothing
   * and is said; so is a list too long to read whole. False: the request was cancelled or replaced meanwhile, and nothing changed.
   */
  async function prefill(suggested: GitHubSkillsFound['suggestedUse'], mine: number): Promise<boolean> {
    const titles = suggested.scope === 'books' ? [...new Set(suggested.bookTitles)] : [];
    let whole = true;
    if (titles.length > 0) {
      pending = SKILL_INSTALL_STATUS.matchingBooks; render();
      try {
        await readBooks();
        for (let pages = 1; booksAfter !== null && pages < MAX_BOOK_PAGES && mine === step; pages += 1) await readBooks(true);
        whole = booksAfter === null;
      } catch { whole = false; }
      if (mine !== step || !root.isConnected) return false;
      pending = null;
    }
    mode = suggested.mode; scope = suggested.scope; scopeBooks.clear();
    prefilled = suggested.mode !== null || suggested.scope !== null;
    const none: string[] = []; const several: string[] = [];
    if (whole) for (const title of titles) {
      const same = books.filter((book) => book.title === title);
      if (same.length === 1) scopeBooks.add(same[0]!.bookId); else (same.length === 0 ? none : several).push(title);
    }
    missing = none; repeated = several; booksIncomplete = titles.length > 0 && !whole;
    booksReviewed = none.length === 0 && several.length === 0 && !booksIncomplete;
    return true;
  }
  const pickable = (shown: GitHubSkillPreviewView): boolean => shown.installable && (purpose === 'install' || shown.relation !== 'unchanged');
  async function show(answer: GitHubSkillPreviews): Promise<void> {
    previews = answer.previews; failures = answer.failures;
    picked.clear(); labels.clear(); labelOffer = false;
    for (const shown of previews) if (pickable(shown)) picked.add(shown.previewId);
    if (previews.some((shown) => shown.canOptIn)) await readBooks().catch(() => undefined);
    phase = 'previewed';
    setStatus(previews.length === 0 ? '没有可预览的内容' : '已预览，确认前不会保存任何内容');
    render();
    focusStage('[data-skill-preview] h5');
  }
  async function find(): Promise<void> {
    // A press held across the answer that says GitHub is not read still reaches the old button; it reads nothing.
    if (github?.available === false) return;
    const text = field.value.trim();
    if (text === '') { notice = { tone: 'problem', text: '请先粘贴 GitHub 地址。' }; render(); field.focus(); return; }
    if (busy()) return;
    const mine = step += 1;
    phase = 'idle'; found = null; previews = []; failures = [];
    const answer = await ask(SKILL_INSTALL_STATUS.finding, (workId) => ({ action: 'github-find', workId, text }));
    if (answer === null || mine !== step) return;
    if (answer.status === 'clarify') { notice = { tone: 'question', text: answer.question }; setStatus(answer.question); render(); field.focus(); return; }
    const problem = problemOf(answer);
    if (problem !== null || answer.status !== 'found') { if (problem !== null) fail(problem); return; }
    found = answer; ticked.clear();
    if (!await prefill(answer.suggestedUse, mine)) return;
    // One Skill at the address the editor gave is the one they named; a preview of it still writes nothing.
    if (answer.skills.length === 1) { await preview([answer.skills[0]!.directory]); return; }
    phase = 'found';
    setStatus(answer.skills.length === 0 ? SKILL_INSTALL_NOTHING_FOUND : answer.question ?? '已读取，请选择要预览的技能');
    render();
    focusStage('[data-skill-install-choice]');
  }
  async function preview(directories: readonly string[]): Promise<void> {
    if (found === null) return;
    if (directories.length === 0) { notice = { tone: 'problem', text: SKILL_INSTALL_PICK_NONE }; render(); return; }
    const { findId } = found;
    const answer = await ask(SKILL_INSTALL_STATUS.previewing, (workId) => ({ action: 'github-preview', workId, findId, directories }));
    if (answer === null) return;
    const problem = problemOf(answer);
    if (problem !== null || answer.status !== 'previewed') { if (problem !== null) fail(problem); return; }
    await show(answer);
  }
  async function checkUpdate(skillId: string): Promise<void> {
    if (busy()) return;
    step += 1;
    phase = 'idle'; found = null; previews = []; failures = []; mode = null; scope = null; scopeBooks.clear(); prefilled = false;
    missing = []; repeated = []; booksIncomplete = false; booksReviewed = true;
    const answer = await ask(SKILL_INSTALL_STATUS.checking, (workId) => ({ action: 'github-check-update', workId, skillId }));
    if (answer === null) return;
    const problem = problemOf(answer);
    if (problem !== null || answer.status !== 'previewed') { if (problem !== null) fail(problem); return; }
    await show(answer);
  }
  const takesUse = (shown: GitHubSkillPreviewView): boolean => shown.canOptIn && !(mode === 'automatic' && shown.compatibility.manualOnly);
  async function install(withUse: boolean): Promise<void> {
    const chosen = previews.filter((shown) => picked.has(shown.previewId) && pickable(shown));
    if (chosen.length === 0) { notice = { tone: 'problem', text: '请先勾选要安装的技能。' }; render(); return; }
    if (withUse && (mode === null || scope === null || (scope === 'books' && scopeBooks.size === 0))) { notice = { tone: 'problem', text: SKILL_INSTALL_USE_INCOMPLETE }; render(); return; }
    // A Book the editor named that was not found, or not told apart, is never passed over in silence: they settle the Books first.
    if (withUse && scope === 'books' && !booksReviewed) { notice = { tone: 'problem', text: SKILL_INSTALL_BOOKS_UNCONFIRMED }; render(); return; }
    const use = (shown: GitHubSkillPreviewView) => !withUse || mode === null || scope === null || !takesUse(shown) ? null : {
      mode, scope: scope === 'books' ? { kind: 'books' as const, bookIds: [...scopeBooks] } : { kind: 'all-books' as const },
      acceptedOmissions: shown.compatibility.omissions.map((finding) => finding.message),
    };
    const items = chosen.map((shown) => ({ previewId: shown.previewId, reviewDigest: shown.reviewDigest, use: use(shown) }));
    const answer = await ask(SKILL_INSTALL_STATUS.installing, (workId) => ({ action: 'github-install', workId, items }));
    if (answer === null) return;
    if (answer.status === 'installed') {
      installedItems = answer.items; phase = 'installed'; found = null; previews = []; failures = []; field.value = '';
      setStatus(SKILL_INSTALL_STATUS.installed, 'success');
      options.installed?.(answer.items);
      render();
      focusStage('[data-skill-installed]');
      return;
    }
    if (answer.status === 'changed') {
      // What was confirmed is no longer what is there: nothing was written, and the fresh preview waits for its own confirmation.
      const { message } = answer;
      await show({ status: 'previewed', previews: answer.previews, failures: [] });
      notice = { tone: 'problem', text: `${message} 下面是最新内容，确认后才会安装。` };
      setStatus(SKILL_INSTALL_STATUS.changed, 'error');
      render();
      return;
    }
    const problem = problemOf(answer);
    if (problem !== null) fail(problem);
  }
  const labelOf = (shown: GitHubSkillPreviewView): SkillLabelTranslation | null => {
    const label = labels.get(shown.previewId);
    return label !== undefined && label.reviewDigest === shown.reviewDigest ? label : null;
  };
  /** The installable packages on show with a line that is not in Chinese and no Chinese beside it yet. */
  const labelCandidates = (): GitHubSkillPreviewView[] =>
    previews.filter((shown) => shown.installable && labelOf(shown) === null && (foreign(shown.name) || foreign(shown.description))).slice(0, MAX_LABELS);
  /** 发送并显示中文: one request for the lines the page just named. Whatever comes of it, the previews and their installation stand. */
  async function translate(): Promise<void> {
    const items = labelCandidates().map(({ previewId, reviewDigest }) => ({ previewId, reviewDigest }));
    if (items.length === 0) return;
    labelOffer = false;
    const answer = await ask(SKILL_LABEL_STATUS.waiting, (workId) => ({ action: 'translate-labels', workId, items }));
    if (answer === null) return;
    const usage = answer.usage === undefined ? '' : ` ${answer.usage === null ? SKILL_TALK_USAGE_UNKNOWN : skillTalkUsageLine(answer.usage)}`;
    if (answer.status === 'translated') {
      for (const label of answer.labels) if (label.nameZh !== null || label.descriptionZh !== null) labels.set(label.previewId, label);
      const given = previews.some((shown) => labelOf(shown) !== null);
      notice = { tone: 'info', text: `${given ? SKILL_LABEL_STATUS.shown : answer.usage === undefined ? SKILL_LABEL_STATUS.nothing : SKILL_LABEL_STATUS.none}${usage}` };
      setStatus(given ? SKILL_LABEL_STATUS.shown : SKILL_LABEL_STATUS.none);
    } else {
      const unknown = answer.status === 'unusable-answer' || answer.outcomeUnknown !== true ? '' : ` ${answer.status === 'cancelled' ? SKILL_TALK_RESULT.cancelledUnknown : SKILL_TALK_RESULT.unknown}`;
      notice = { tone: answer.status === 'cancelled' ? 'info' : 'problem', text: `${answer.message}${unknown} ${SKILL_LABEL_STATUS.installStands}${usage}` };
      if (answer.status === 'cancelled') setStatus(answer.message); else setStatus(answer.message, 'error');
    }
    render();
    focusStage('[data-skill-preview] h5');
  }
  function reset(status?: string): void {
    step += 1; pending = null; labels.clear(); labelOffer = false;
    phase = 'idle'; found = null; previews = []; failures = []; installedItems = []; notice = null; ticked.clear(); picked.clear();
    if (status !== undefined) setStatus(status);
    render();
    if (purpose === 'install') field.focus();
  }

  function previewCard(shown: GitHubSkillPreviewView): HTMLElement {
    const article = el('article', 'skill-preview');
    article.dataset['skillPreview'] = shown.previewId; article.dataset['skillRelation'] = shown.relation;
    article.dataset['skillInstallable'] = String(shown.installable); article.dataset['skillVerdict'] = shown.compatibility.verdict;
    const title = el('h5', undefined, shown.name); title.tabIndex = -1;
    const heading = el('div', 'skill-preview-heading');
    heading.append(title, stateTerm(shown.relationLabel), stateTerm(shown.compatibility.label, skillVerdictTone(shown.compatibility.verdict)));
    // The Chinese a model gave for this exact preview, beside the unchanged original and never in its place.
    const zh = labelOf(shown);
    const beside = (kind: 'name' | 'description', text: string | null, original: string): HTMLElement[] => {
      if (text === null || text === original) return [];
      const line = el('p', 'field-note skill-preview-label', `${SKILL_LABEL_BESIDE[kind]}${text}`); line.dataset['skillPreviewLabel'] = kind;
      return [line];
    };
    article.append(heading, ...beside('name', zh?.nameZh ?? null, shown.name), el('p', 'skill-upstream-text', shown.description),
      ...beside('description', zh?.descriptionZh ?? null, shown.description), el('p', 'field-note', skillPreviewSourceLine(shown.source)));
    if (shown.originNote !== null) article.append(el('p', 'attention-note', shown.originNote));
    article.append(el('p', 'skill-preview-message', shown.message));
    const { compatibility } = shown;
    if (compatibility.blocking.length > 0) article.append(el('h6', undefined, '不能使用的原因'), list('skill-findings', compatibility.blocking.map((finding) => finding.message)));
    if (compatibility.omissions.length > 0) article.append(el('h6', undefined, '会缺少的内容'), list('skill-findings', compatibility.omissions.map((finding) => finding.message)));
    if (shown.gaps.length > 0) article.append(el('h6', undefined, '没有取得的内容'), list('skill-findings', shown.gaps.map(skillGapLine)));
    if (compatibility.tools.length > 0) article.append(el('p', 'field-note', `需要的工具：${compatibility.tools.map(skillToolLine).join('；')}`));
    article.append(el('h6', undefined, '使用限制'), list('skill-limits', compatibility.limits), el('p', 'field-note', `许可：${shown.license ?? '未提供'}`));
    if (takesUse(shown) === false && shown.canOptIn) article.append(el('p', 'field-note', SKILL_INSTALL_MANUAL_ONLY_SKIPPED));
    const technical = el('details'); technical.append(el('summary', undefined, '查看技术详情'),
      el('p', undefined, `提交：${shown.source.commit}`), el('p', undefined, `地址：${shown.source.url}`), el('p', undefined, `内容 SHA-256：${shown.source.digest}`),
      list('skill-files', shown.files.map((file) => `${file.path} · ${file.bytes} 字节 · SHA-256 ${file.sha256}`)));
    article.append(technicalDisclosure(technical));
    if (pickable(shown)) {
      const label = el('label', 'skill-install-pick');
      const box = el('input', 'ui-checkbox'); box.type = 'checkbox'; box.dataset['skillInstallPick'] = shown.previewId;
      box.checked = picked.has(shown.previewId); box.disabled = busy();
      box.addEventListener('change', () => { if (box.checked) picked.add(shown.previewId); else picked.delete(shown.previewId); render(); });
      label.append(box, el('span', undefined, shown.relation === 'update' ? '保存这个更新' : '安装这一项'));
      article.append(label);
    }
    return article;
  }
  function useForm(): HTMLElement {
    const form = el('fieldset', 'skill-use-form'); form.dataset['skillInstallUse'] = 'form';
    form.append(el('legend', undefined, SKILL_INSTALL_USE_HEADING));
    if (prefilled) form.append(el('p', 'field-note', '已按你写的要求预选，请核对。'));
    const modes = el('div', 'skill-use-choices'); modes.setAttribute('role', 'radiogroup'); modes.setAttribute('aria-label', '使用方式');
    for (const value of ['automatic', 'manual'] as const) {
      const label = el('label');
      const radio = el('input'); radio.type = 'radio'; radio.name = `${card}-mode`; radio.value = value; radio.dataset['skillInstallMode'] = value;
      radio.checked = mode === value; radio.disabled = busy();
      radio.addEventListener('change', () => { if (radio.checked) { mode = value; render(); } });
      label.append(radio, el('span', undefined, SKILL_MODE_LABELS[value]), el('small', undefined, SKILL_MODE_NOTES[value]));
      modes.append(label);
    }
    const scopes = el('div', 'skill-use-choices'); scopes.setAttribute('role', 'radiogroup'); scopes.setAttribute('aria-label', '适用图书');
    for (const value of ['all-books', 'books'] as const) {
      const label = el('label');
      const radio = el('input'); radio.type = 'radio'; radio.name = `${card}-scope`; radio.value = value; radio.dataset['skillInstallScope'] = value;
      radio.checked = scope === value; radio.disabled = busy();
      radio.addEventListener('change', () => { if (radio.checked) { scope = value; render(); } });
      label.append(radio, el('span', undefined, SKILL_SCOPE_LABELS[value]));
      scopes.append(label);
    }
    form.append(modes, scopes);
    const unresolved = [...(missing.length === 0 ? [] : [skillMissingTitlesLine(missing)]), ...(repeated.length === 0 ? [] : [skillRepeatedTitlesLine(repeated)]),
      ...(booksIncomplete ? [SKILL_INSTALL_BOOKS_INCOMPLETE] : [])];
    if (unresolved.length > 0) {
      const note = el('div', 'attention-note skill-install-books-note'); note.dataset['skillInstallBooks'] = booksReviewed ? 'reviewed' : 'unresolved';
      note.setAttribute('role', 'status');
      for (const line of unresolved) note.append(el('p', undefined, line));
      if (!booksReviewed && scope === 'books') {
        note.append(el('p', undefined, SKILL_INSTALL_BOOKS_CHOOSE), button(SKILL_INSTALL_ACTIONS.confirmBooks, 'confirm-books', 'secondary', () => {
          booksReviewed = true; notice = null; render();
          focusStage('[data-skill-install-action="install-use"]');
        }));
      }
      form.append(note);
    }
    if (scope === 'books') {
      const choices = el('div', 'skill-use-books');
      for (const book of books) {
        const label = el('label');
        const box = el('input', 'ui-checkbox'); box.type = 'checkbox'; box.dataset['skillInstallBook'] = book.bookId;
        box.checked = scopeBooks.has(book.bookId); box.disabled = busy();
        box.addEventListener('change', () => {
          if (box.checked) scopeBooks.add(book.bookId); else scopeBooks.delete(book.bookId);
          if (booksReviewed) return;
          // Ticking the Books themselves is the editor's own answer to a title that was not resolved.
          booksReviewed = true; notice = null; render();
          focusStage(`[data-skill-install-book="${book.bookId}"]`);
        });
        label.append(box, el('span', undefined, `《${book.title}》`));
        choices.append(label);
      }
      if (books.length === 0) choices.append(el('p', 'field-note', '还没有图书。'));
      form.append(choices);
      if (booksAfter !== null) form.append(button(SKILL_INSTALL_ACTIONS.moreBooks, 'more-books', 'quiet', async () => { await readBooks(true).catch(() => undefined); render(); }));
    }
    if (previews.some((shown) => picked.has(shown.previewId) && takesUse(shown) && shown.compatibility.omissions.length > 0)) form.append(el('p', 'field-note', SKILL_INSTALL_OMISSIONS_ACCEPT));
    return form;
  }
  function render(): void { hold.draw(paint); }
  function paint(): void {
    root.dataset['skillInstall'] = phase;
    root.dataset['skillInstallWorking'] = String(busy());
    const unavailable = github?.available === false;
    field.disabled = busy() || unavailable;
    const nodes: HTMLElement[] = [];
    if (purpose === 'install') {
      if (unavailable) { const line = el('p', 'field-note', github!.message ?? ''); line.dataset['skillInstallUnavailable'] = 'true'; nodes.push(line); }
      const row = el('div', 'button-row');
      const start = button(SKILL_INSTALL_ACTIONS.find, 'find', phase === 'idle' ? 'primary' : 'secondary', find);
      start.disabled ||= unavailable;
      row.append(start);
      nodes.push(row);
    }
    if (busy()) {
      const working = el('div', 'skill-install-working'); working.setAttribute('role', 'status');
      working.append(el('span', undefined, work?.label ?? pending ?? ''), button(SKILL_INSTALL_ACTIONS.cancel, 'cancel', 'quiet', cancel));
      nodes.push(working);
    }
    if (notice !== null) {
      const line = el('p', notice.tone === 'problem' ? 'attention-note' : 'field-note skill-install-notice', notice.text);
      line.dataset['skillInstallNotice'] = notice.tone; line.setAttribute('role', notice.tone === 'problem' ? 'alert' : 'status');
      nodes.push(line);
    }
    if (phase === 'found' && found !== null) {
      const { skills } = found;
      const section = el('section', 'skill-install-found');
      section.append(el('p', undefined, skills.length === 0 ? SKILL_INSTALL_NOTHING_FOUND : skillFoundLine(found.repository, skills.length)));
      for (const note of found.notes) section.append(el('p', 'field-note', note));
      if (found.question !== null && skills.length > 0) { const question = el('p', 'skill-install-question', found.question); question.dataset['skillInstallQuestion'] = 'true'; section.append(question); }
      const choices = el('ul', 'skill-install-choices');
      for (const skill of skills) {
        const item = el('li'); const label = el('label');
        const box = el('input', 'ui-checkbox'); box.type = 'checkbox'; box.dataset['skillInstallChoice'] = skill.directory;
        box.checked = ticked.has(skill.directory); box.disabled = busy();
        box.addEventListener('change', () => { if (box.checked) ticked.add(skill.directory); else ticked.delete(skill.directory); });
        const words = el('span', 'skill-install-choice-words');
        words.append(el('strong', undefined, skill.name), el('span', 'skill-upstream-text', skill.description), el('small', undefined, `目录：${skill.directory === '' ? '仓库根目录' : skill.directory}`));
        label.append(box, words);
        item.append(label);
        if (skill.suggested) { const mark = stateTerm(skillSuggestedLine(skill.matched)); mark.dataset['skillInstallSuggested'] = skill.directory; item.append(mark); }
        choices.append(item);
      }
      const row = el('div', 'button-row');
      if (skills.length > 0) row.append(button(SKILL_INSTALL_ACTIONS.preview, 'preview', 'primary', () => preview([...ticked])));
      row.append(button(SKILL_INSTALL_ACTIONS.discard, 'discard', 'quiet', () => reset(SKILL_INSTALL_STATUS.discarded)));
      section.append(choices, row);
      nodes.push(section);
    }
    if (phase === 'previewed') {
      const section = el('section', 'skill-install-previews');
      for (const note of found?.notes ?? []) section.append(el('p', 'field-note', note));
      const candidates = labelCandidates();
      if (candidates.length > 0) {
        // Asked for by the editor, said before it is sent, and apart from the installation below, which never waits for it.
        const offer = el('div', 'skill-install-labels'); offer.dataset['skillInstallLabels'] = labelOffer ? 'disclosed' : 'offered';
        if (!labelOffer) offer.append(button(SKILL_LABEL_ACTIONS.offer, 'labels', 'quiet', () => { labelOffer = true; notice = null; render(); focusStage('[data-skill-install-action="labels-send"]'); }));
        else {
          offer.setAttribute('role', 'group'); offer.setAttribute('aria-label', SKILL_LABEL_ACTIONS.offer);
          const row = el('div', 'button-row');
          row.append(button(SKILL_LABEL_ACTIONS.send, 'labels-send', 'secondary', translate),
            button(SKILL_LABEL_ACTIONS.discard, 'labels-discard', 'quiet', () => { labelOffer = false; render(); focusStage('[data-skill-install-action="labels"]'); }));
          offer.append(el('p', undefined, skillLabelLeavingLine(candidates.map((shown) => shown.name))), el('p', 'field-note', SKILL_LABEL_DISCLOSURE.never), el('p', 'field-note', SKILL_LABEL_DISCLOSURE.result), row);
        }
        section.append(offer);
      }
      for (const shown of previews) section.append(previewCard(shown));
      if (failures.length > 0) section.append(el('h6', undefined, '没能读取'), list('skill-findings', failures.map((failure) => `${failure.directory}：${failure.message}`)));
      const chosen = previews.filter((shown) => picked.has(shown.previewId) && pickable(shown));
      const anyUse = chosen.some((shown) => shown.canOptIn);
      if (anyUse) section.append(useForm());
      const row = el('div', 'button-row');
      if (purpose === 'update' && previews.length > 0 && !previews.some(pickable)) section.append(el('p', 'field-note', '没有可以保存的新版本。'));
      if (anyUse) row.append(button(SKILL_INSTALL_ACTIONS.installUse, 'install-use', 'primary', () => install(true)));
      if (chosen.length > 0) row.append(button(anyUse ? SKILL_INSTALL_ACTIONS.install : chosen.every((shown) => shown.relation === 'update') ? '保存更新' : '安装', 'install', anyUse ? 'secondary' : 'primary', () => install(false)));
      if (found !== null && found.skills.length > 1) row.append(button(SKILL_INSTALL_ACTIONS.back, 'back', 'quiet', () => { phase = 'found'; notice = null; render(); }));
      row.append(button(SKILL_INSTALL_ACTIONS.discard, 'discard', 'quiet', () => reset(SKILL_INSTALL_STATUS.discarded)));
      section.append(row);
      nodes.push(section);
    }
    if (phase === 'installed') {
      const section = el('section', 'skill-install-result');
      const items = el('ul', 'skill-install-installed');
      for (const item of installedItems) {
        const line = el('li'); line.tabIndex = -1; line.dataset['skillInstalled'] = item.skillId; line.dataset['skillOutcome'] = item.outcome;
        line.append(el('strong', undefined, skillInstalledLine(item)), el('p', 'field-note', item.message));
        if (options.open !== undefined) line.append(button(SKILL_INSTALL_ACTIONS.open, 'open', 'quiet', () => options.open!(item.skillId)));
        items.append(line);
      }
      section.append(items);
      const row = el('div', 'button-row');
      row.append(button(purpose === 'install' ? SKILL_INSTALL_ACTIONS.again : '关闭', 'again', 'quiet', () => reset()));
      section.append(row);
      nodes.push(section);
    }
    stage.replaceChildren(...nodes);
  }
  render();
  return {
    available(state): void { github = state; render(); },
    checkUpdate,
    request(text): boolean {
      if (busy() || purpose !== 'install') return false;
      field.value = text.trim().slice(0, field.maxLength);
      // Where this AI7 reads no GitHub the request stays written in the card, beside the sentence that says why nothing is looked up.
      if (github?.available === false) { render(); return true; }
      void find();
      return true;
    },
  };
}
