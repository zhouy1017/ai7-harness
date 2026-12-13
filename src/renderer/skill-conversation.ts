import type { BookSummaryCursor, BookSummaryProjection, RendererApi, SkillDraftKey, SkillDraftView, SkillLibraryActions } from '../shared/protocol.js';
import type { SkillHandoff, SkillWriteRequest, SkillWritingDisclosure, SkillWritingRequest } from '../shared/protocol/skill-writing.js';
import { routeSkillRequest } from '../shared/skill-writing-request.js';
import { stateTerm } from './components/controls.js';
import { rendererErrorCode } from './error-words.js';
import {
  SKILL_TALK_ACTIONS, SKILL_TALK_ANSWER_FIELD, SKILL_TALK_DISCLOSURE, SKILL_TALK_EXAMPLE, SKILL_TALK_EXTRAS, SKILL_TALK_FIELD, SKILL_TALK_HANDOFF_CLOSED, SKILL_TALK_HANDOFF_DRAFT,
  SKILL_TALK_HANDOFF_DRAFT_SINGLE, SKILL_TALK_HANDOFF_ELSEWHERE, SKILL_TALK_HEADING, SKILL_TALK_LEARNED, SKILL_TALK_RESULT, SKILL_TALK_SAVED, SKILL_TALK_STATUS, SKILL_TALK_USAGE_UNKNOWN, SKILL_TALK_TARGET_LEGEND, SKILL_TALK_WITHHELD_NEXT, skillTalkAboutLine, skillTalkDraftedLine, skillTalkFileLine, skillTalkFreshQuestion, skillTalkKeptLine,
  skillTalkLeftOutLine, skillTalkTargetChoices, skillTalkTargetLine, skillTalkTotalLine, skillTalkUsageLine, type SkillTalkTarget,
} from './skill-conversation-labels.js';
import { mountSkillDrafts } from './skill-drafts.js';
import { skillVerdictTone } from './skill-library-labels.js';
import { SKILL_DRAFTS_HEADING, skillDraftName, skillFileChangeLabel } from './skill-management-labels.js';

/** What the editor has open where the conversation is mounted. A learned draft is one whose text no request here sends. */
export type SkillConversationSubject =
  | { readonly kind: 'new' }
  | { readonly kind: 'skill'; readonly skillId: string; readonly revisionId: string; readonly name: string }
  | { readonly kind: 'draft'; readonly draftId: string; readonly version: number; readonly name: string; readonly learned: boolean };

export interface SkillConversationOptions {
  readonly root: HTMLElement;
  readonly api: Pick<RendererApi, 'skillLibrary'>;
  setStatus(text: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  /** A kept Skill, a draft, the form for a new one, or null for nothing in particular. Asked afresh whenever it matters. */
  subject(): SkillConversationSubject | null;
  /** An answer became a version of a draft: it is put on show where drafts are read, previewed and saved. The focus stays here. */
  drafted(draft: SkillDraftView): void | Promise<void>;
  /** 查看草稿并保存: the existing draft panel takes over, with its own preview and confirmation. */
  openDraft(key: SkillDraftKey): void;
  /** What is open moved on: it is read again, and shown as it now is. */
  stale(): Promise<void>;
  /** The words ask for something that has its own preview. True once that operation has them; otherwise the sentence that says why not. */
  handoff(to: SkillHandoff, text: string): true | string;
}
export interface SkillConversation {
  /** Words the editor wrote elsewhere (AI 助手's composer) are put in the field and read as 继续 would. False while something is under way. */
  request(text: string): boolean;
  /** What is open may have changed: it is said again, and anything checked for something else is put away. */
  refresh(): void;
}

type Answer = SkillLibraryActions['writing']['output'];
type Drafted = Extract<Answer, { readonly status: 'drafted' }>;
type Usage = { readonly known: boolean; readonly text: string } | null;
interface Said {
  readonly status: string;
  readonly tone: 'problem' | 'question' | 'info';
  readonly lines: readonly string[];
  /** A model's own words, shown as text under the line that says whose they are. */
  readonly quoted?: { readonly label: string; readonly text: string };
  readonly after?: readonly string[];
  readonly unfinished?: readonly string[];
  readonly notes?: readonly string[];
  readonly usage?: Usage;
  /** The request may have been sent and counted although nothing usable came back. */
  readonly unknown?: boolean;
}
interface Pending { readonly request: SkillWritingRequest; readonly disclosure: SkillWritingDisclosure & { readonly reviewDigest: string }; readonly name: string | null }

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function lines(className: string, values: readonly string[]): HTMLUListElement {
  const node = el('ul', className);
  for (const value of values) node.append(el('li', undefined, value));
  return node;
}
/** Text that is not AI7's own (the editor's words, a model's, a file name), set as text and marked as such. */
function quote(text: string, mark: string): HTMLElement {
  const node = el('blockquote', 'skill-upstream-text skill-conversation-quote', text); node.dataset['skillConversationQuote'] = mark;
  return node;
}
/** What a request that may have been sent used: the figures given, or that none were given. Null when nothing was sent. */
function usageOf(answer: Pick<Answer, 'usage'>): Usage {
  if (answer.usage === undefined) return null;
  return answer.usage === null ? { known: false, text: SKILL_TALK_USAGE_UNKNOWN } : { known: true, text: skillTalkUsageLine(answer.usage) };
}
function usageNode(usage: Usage | undefined): HTMLElement[] {
  if (usage === null || usage === undefined) return [];
  const line = el('p', 'field-note', usage.text); line.dataset['skillConversationUsage'] = usage.known ? 'known' : 'unknown';
  return [line];
}
const MAX_CONSTRAINTS = 12;
const identity = (subject: SkillConversationSubject | null): string =>
  subject === null ? '' : subject.kind === 'new' ? 'new' : subject.kind === 'draft' ? `draft:${subject.draftId}` : `skill:${subject.skillId}`;
let mounts = 0;

/**
 * Issue #1772 (K5f): writing, changing and translating a Skill in the editor's own words, as 知识库 › 技能库 and AI 助手 both offer it.
 *
 * - The words are read by the shared fixed rules (`routeSkillRequest`), with no model. What already has a preview goes on to it
 *   (`handoff`), what could mean two things is asked about, and only writing and translating go further.
 * - Nothing is sent while the editor types, when the page is drawn again, or because of anything a model answered. One press of 继续
 *   asks the service what would leave (`writing-preview`); the page shows exactly that; only 发送并生成草稿 sends it (`writing`), once,
 *   under a `workId` that 取消 stops. A second press while one is under way does nothing.
 * - An answer only ever becomes a further version of a draft. Saving and enabling stay with the draft panel's own preview and
 *   confirmation. Whatever did not become a draft is said apart (cancelled, no answer, unknown outcome, unusable, moved on, refused),
 *   leaves the editor's words in the field, and is never followed by another request of the page's own.
 * - A model's question, reason and unfinished list, and every file name, are text and nothing else.
 */
export function mountSkillConversation(options: SkillConversationOptions): SkillConversation {
  const { root, api, setStatus, errorMessage } = options;
  const id = `skill-conversation-${mounts += 1}`;
  let busy = false;
  /** The request that was sent and is not answered yet. */
  let work: string | null = null;
  let cancelling = false;
  let said: Said | null = null;
  let pending: Pending | null = null;
  /** What a model asked about a request to write; the next words answer it. */
  let question: { readonly question: string; readonly base: SkillWriteRequest; readonly usage: Usage } | null = null;
  let drafted: { readonly words: string; readonly result: Drafted } | null = null;
  let choice: SkillTalkTarget = 'this';
  let shown = identity(options.subject());
  /** The words the editor was asked about once, because they read as a new Skill while another target is chosen. */
  let freshAsked: string | null = null;
  const unticked = new Set<string>();

  root.classList.add('skill-conversation');
  const head = el('div', 'skill-conversation-head');
  const field = el('textarea', 'ui-input skill-conversation-text');
  field.rows = 3; field.maxLength = 4000; field.dataset['skillConversationField'] = 'text';
  const fieldLabel = el('span', undefined, SKILL_TALK_FIELD);
  const entry = el('label', 'skill-conversation-entry'); entry.append(fieldLabel, field);
  const output = el('textarea', 'ui-input'); output.rows = 2; output.maxLength = 1000; output.dataset['skillConversationField'] = 'output';
  const constraints = el('textarea', 'ui-input'); constraints.rows = 3; constraints.maxLength = 6000; constraints.dataset['skillConversationField'] = 'constraints';
  const extras = el('details', 'skill-conversation-extras');
  const extra = (text: string, control: HTMLTextAreaElement): HTMLLabelElement => { const label = el('label', 'skill-conversation-entry'); label.append(el('span', undefined, text), control); return label; };
  extras.append(el('summary', undefined, SKILL_TALK_EXTRAS.summary), extra(SKILL_TALK_EXTRAS.output, output), extra(SKILL_TALK_EXTRAS.constraints, constraints));
  const stage = el('div', 'skill-conversation-stage');
  root.replaceChildren(el('h4', undefined, SKILL_TALK_HEADING), head, entry, extras, el('p', 'field-note', SKILL_TALK_EXAMPLE), stage);

  field.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); void proceed(); }
  });
  // What was checked names exactly the words it was checked for: changing them puts it away, and nothing is asked or sent by typing.
  for (const control of [field, output, constraints]) control.addEventListener('input', () => {
    if (pending === null) return;
    pending = null; said = { status: 'retyped', tone: 'info', lines: [SKILL_TALK_STATUS.retyped] };
    render();
  });
  // Leaving the page stops a request still under way; its answer, if one comes, is written nowhere.
  const left = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
    if (root.isConnected) return;
    if (work !== null) void api.skillLibrary({ action: 'cancel', workId: work }).catch(() => undefined);
    left?.disconnect();
  });

  const button = (label: string, action: string, className: string, run: () => void | Promise<void>): HTMLButtonElement => {
    const node = el('button', `btn ${className}`, label); node.type = 'button'; node.dataset['skillConversationAction'] = action;
    node.disabled = busy; node.addEventListener('click', () => void run());
    return node;
  };
  const say = (next: Said): void => { said = next; if (next.tone === 'problem') setStatus(next.lines[0] ?? next.after?.[0] ?? '', 'error'); };
  function targetOf(subject: SkillConversationSubject | null): SkillWriteRequest['target'] {
    if (subject === null || subject.kind === 'new' || choice === 'new') return { kind: 'new' };
    if (subject.kind === 'draft') return { kind: 'draft', draftId: subject.draftId, version: subject.version };
    return { kind: choice === 'copy' ? 'copy' : 'edit', revisionId: subject.revisionId };
  }
  /** Whether a request still names what is open and chosen now, version included. */
  const sameTarget = (request: SkillWritingRequest): boolean => JSON.stringify(request.target) === JSON.stringify(targetOf(options.subject()));

  /** A refusal of the service. Before sending it says nothing left; after, only the library's own refusals are known to have sent nothing. */
  async function refused(error: unknown, sent: boolean): Promise<void> {
    const code = rendererErrorCode(error);
    const text = errorMessage(error, '没能完成这一步。');
    if (sent && code?.startsWith('SKILL_') !== true) { say({ status: 'lost', tone: 'problem', lines: [text, SKILL_TALK_RESULT.lost, SKILL_TALK_RESULT.kept], unknown: true }); return; }
    const after: string[] = [SKILL_TALK_RESULT.refused];
    if (code === 'SKILL_LEARNED_TEXT_WITHHELD') after.push(SKILL_TALK_WITHHELD_NEXT);
    if (code === 'SKILL_DRAFT_STALE') { await options.stale().catch(() => undefined); after.push(SKILL_TALK_RESULT.stale); }
    say({ status: 'refused', tone: 'problem', lines: [text, ...after, SKILL_TALK_RESULT.kept] });
  }
  /** 继续: the words are read here, and at most the service is asked what would leave. Nothing reaches a model. */
  async function proceed(): Promise<void> {
    if (busy) return;
    const text = field.value.trim();
    if (text === '') { say({ status: 'empty', tone: 'problem', lines: [SKILL_TALK_STATUS.empty] }); render(); field.focus(); return; }
    const subject = options.subject();
    let request: SkillWritingRequest;
    if (question !== null) {
      if (!sameTarget(question.base)) { question = null; say({ status: 'moved', tone: 'problem', lines: [SKILL_TALK_STATUS.questionMoved] }); render(); field.focus(); return; }
      request = { ...question.base, intent: text, answers: { intent: question.base.intent, question: question.question } };
    } else {
      const open = subject !== null && subject.kind !== 'new' && choice !== 'new' ? subject : null;
      const route = routeSkillRequest(text, open !== null ? 'skill' : subject !== null ? 'new' : null);
      if (route.kind === 'clarify') { say({ status: 'clarify', tone: 'question', lines: [route.question] }); render(); field.focus(); return; }
      if (route.kind === 'handoff') {
        const taken = options.handoff(route.to, text);
        if (taken !== true) { say({ status: 'handoff-closed', tone: 'problem', lines: [taken] }); render(); field.focus(); return; }
        // The words went on with the installation; any other operation has no use for them and they stay.
        if (route.to === 'install') field.value = '';
        say({ status: 'handoff', tone: 'info', lines: [route.message] }); setStatus(SKILL_TALK_STATUS.handedOff);
        render();
        return;
      }
      if (open !== null && route.kind === 'write' && freshAsked !== text && routeSkillRequest(text, null).kind === 'write') {
        // The same words would start a new Skill had nothing been open. The target is the editor's to settle, once.
        freshAsked = text;
        say({ status: 'clarify', tone: 'question', lines: [skillTalkFreshQuestion(skillTalkTargetChoices(open).find(([value]) => value === choice)?.[1] ?? '')] });
        render(); head.querySelector<HTMLElement>(`[data-skill-conversation-target="${choice}"]`)?.focus(); return;
      }
      if (open?.kind === 'draft' && open.learned) { say({ status: 'withheld', tone: 'problem', lines: [SKILL_TALK_LEARNED] }); render(); field.focus(); return; }
      const target = targetOf(subject);
      if (route.kind === 'translate') {
        if (target.kind === 'new') return;
        request = { task: 'translate', target, intent: text };
      } else {
        const rules = constraints.value.split('\n').map((line) => line.trim()).filter((line) => line !== '');
        if (rules.length > MAX_CONSTRAINTS || rules.some((line) => line.length > 500)) {
          say({ status: 'empty', tone: 'problem', lines: [SKILL_TALK_STATUS.constraints] }); extras.open = true; render(); constraints.focus(); return;
        }
        request = { task: 'write', target, intent: text, ...(output.value.trim() === '' ? {} : { output: output.value.trim() }), ...(rules.length === 0 ? {} : { constraints: rules }) };
      }
    }
    await preview(request, subject === null || subject.kind === 'new' ? null : subject.name);
  }
  async function preview(request: SkillWritingRequest, name: string | null): Promise<void> {
    busy = true; said = null; pending = null; render(); setStatus(SKILL_TALK_STATUS.checking, 'busy');
    try {
      const disclosure = await api.skillLibrary({ action: 'writing-preview', request });
      pending = { request, disclosure, name }; drafted = null; unticked.clear();
      setStatus(SKILL_TALK_STATUS.disclosed);
    } catch (error) { if (root.isConnected) await refused(error, false); }
    busy = false;
    if (!root.isConnected) return;
    render();
    (pending === null ? field : stage.querySelector<HTMLElement>('[data-skill-conversation-disclosure] h5'))?.focus();
  }
  /** 发送并生成草稿: the one press that sends, and exactly what was shown. */
  async function send(): Promise<void> {
    if (busy || pending === null) return;
    const { request, disclosure, name } = pending;
    if (!sameTarget(request)) { pending = null; say({ status: 'moved', tone: 'problem', lines: [SKILL_TALK_STATUS.moved] }); render(); field.focus(); return; }
    if (request.task === 'translate' && unticked.size > 0) {
      // Fewer files is another request: it is checked again, and sent only after that is shown.
      const paths = disclosure.files.map((file) => file.path).filter((path) => !unticked.has(path));
      if (paths.length === 0) { say({ status: 'empty', tone: 'problem', lines: [SKILL_TALK_STATUS.noFiles] }); render(); return; }
      await preview({ ...request, paths }, name);
      return;
    }
    const workId = crypto.randomUUID();
    busy = true; work = workId; cancelling = false; said = null;
    render(); setStatus(SKILL_TALK_STATUS.waiting, 'busy');
    left?.observe(document.body, { childList: true, subtree: true });
    let result: Answer | null = null;
    try { result = await api.skillLibrary({ action: 'writing', workId, reviewDigest: disclosure.reviewDigest, request }); }
    catch (error) { if (root.isConnected) await refused(error, true); }
    left?.disconnect();
    work = null; pending = null;
    if (!root.isConnected) return;
    if (result !== null) await settle(result, request);
    busy = false;
    if (!root.isConnected) return;
    render();
    (drafted !== null ? stage.querySelector<HTMLElement>('[data-skill-conversation-result="drafted"] h5') : field)?.focus();
  }
  function cancel(): void {
    // The request answers `cancelled` itself; the page only asks once.
    if (work === null || cancelling) return;
    cancelling = true; render(); setStatus(SKILL_TALK_STATUS.cancelling, 'busy');
    void api.skillLibrary({ action: 'cancel', workId: work }).catch(() => undefined);
  }
  async function settle(result: Answer, request: SkillWritingRequest): Promise<void> {
    const kept = SKILL_TALK_RESULT.kept;
    const usage = usageOf(result);
    if (result.status === 'drafted') {
      drafted = { words: request.intent ?? '', result }; question = null; said = null; freshAsked = null;
      field.value = ''; output.value = ''; constraints.value = '';
      setStatus(SKILL_TALK_STATUS.drafted, 'success');
      await Promise.resolve(options.drafted(result.draft)).catch(() => undefined);
    } else if (result.status === 'unchanged') {
      say({ status: result.status, tone: 'info', lines: [result.message, kept], unfinished: result.unfinished, notes: result.notes, usage }); setStatus(result.message);
    } else if (result.status === 'question') {
      if (request.task === 'write') {
        // The first words stay the request the question is about; the field is now for the answer.
        const { answers: _answered, ...base } = request;
        question = { question: result.question, base: question?.base ?? base, usage }; said = null; field.value = '';
        setStatus(SKILL_TALK_RESULT.answerHint);
      } else say({ status: result.status, tone: 'question', lines: [], quoted: { label: SKILL_TALK_RESULT.modelQuestion, text: result.question }, after: [kept], usage });
    } else if (result.status === 'blocked') {
      say({ status: result.status, tone: 'problem', lines: [], quoted: { label: SKILL_TALK_RESULT.modelReason, text: result.reason }, after: [SKILL_TALK_RESULT.notSent, kept], usage });
    } else if (result.status === 'review-required') {
      await options.stale().catch(() => undefined);
      say({ status: result.status, tone: 'problem', lines: [result.message, SKILL_TALK_RESULT.stale, kept], usage });
    } else if (result.status === 'cancelled') {
      const unknown = result.outcomeUnknown === true;
      say({ status: result.status, tone: 'info', lines: [result.message, ...(unknown ? [SKILL_TALK_RESULT.cancelledUnknown] : []), kept], usage, unknown }); setStatus(result.message);
    } else if (result.status === 'not-answered') {
      say({ status: result.status, tone: 'problem', lines: [result.message, result.outcomeUnknown ? SKILL_TALK_RESULT.unknown : SKILL_TALK_RESULT.notSent, kept], usage, unknown: result.outcomeUnknown });
    } else say({ status: result.status, tone: 'problem', lines: [result.message, SKILL_TALK_RESULT.notSent, kept], usage });
  }

  function saidNode(shownSaid: Said): HTMLElement {
    const node = el('div', shownSaid.tone === 'problem' ? 'attention-note skill-conversation-said' : 'field-note skill-conversation-said');
    node.dataset['skillConversationSaid'] = shownSaid.status; node.dataset['skillConversationUnknown'] = String(shownSaid.unknown === true); node.setAttribute('role', shownSaid.tone === 'problem' ? 'alert' : 'status');
    for (const line of shownSaid.lines) node.append(el('p', undefined, line));
    if (shownSaid.quoted !== undefined) node.append(el('p', undefined, shownSaid.quoted.label), quote(shownSaid.quoted.text, 'model'));
    if ((shownSaid.unfinished ?? []).length > 0) node.append(el('p', undefined, SKILL_TALK_RESULT.unfinished), lines('skill-findings skill-upstream-text', shownSaid.unfinished!));
    if ((shownSaid.notes ?? []).length > 0) node.append(el('p', undefined, SKILL_TALK_RESULT.notes), lines('skill-findings', shownSaid.notes!));
    for (const line of shownSaid.after ?? []) node.append(el('p', undefined, line));
    node.append(...usageNode(shownSaid.usage));
    return node;
  }
  function disclosureNode({ request, disclosure, name }: Pending): HTMLElement {
    const section = el('section', 'skill-conversation-disclosure'); section.dataset['skillConversationDisclosure'] = disclosure.task;
    const title = el('h5', undefined, SKILL_TALK_DISCLOSURE.heading); title.tabIndex = -1;
    const target = el('p', 'skill-conversation-target-line', skillTalkTargetLine(request, name)); target.dataset['skillConversationWrites'] = request.target.kind;
    section.append(title, target, el('h6', undefined, SKILL_TALK_DISCLOSURE.leaving));
    const part = (label: string, text: string, mark: string): void => { section.append(el('p', 'field-note', label), quote(text, mark)); };
    if (request.task === 'write' && request.answers !== undefined) {
      part(SKILL_TALK_DISCLOSURE.earlier, request.answers.intent, 'earlier'); part(SKILL_TALK_DISCLOSURE.question, request.answers.question, 'model');
      part(SKILL_TALK_ANSWER_FIELD, request.intent, 'words');
    } else if (request.intent !== undefined) part(SKILL_TALK_DISCLOSURE.words, request.intent, 'words');
    if (request.task === 'write' && request.output !== undefined) part(SKILL_TALK_DISCLOSURE.output, request.output, 'output');
    if (request.task === 'write' && request.constraints !== undefined) section.append(el('p', 'field-note', SKILL_TALK_DISCLOSURE.constraints), lines('skill-findings skill-upstream-text', request.constraints));
    if (disclosure.files.length === 0) section.append(el('p', undefined, SKILL_TALK_DISCLOSURE.noFiles));
    else {
      const translate = request.task === 'translate';
      const files = el('ul', 'skill-files skill-conversation-files');
      for (const [index, file] of disclosure.files.entries()) {
        const item = el('li'); item.dataset['skillConversationFile'] = file.path; item.dataset['skillConversationFileIndex'] = String(index);
        if (translate && disclosure.files.length > 1) {
          const label = el('label');
          const box = el('input', 'ui-checkbox'); box.type = 'checkbox'; box.dataset['skillConversationPick'] = file.path;
          box.checked = !unticked.has(file.path); box.disabled = busy;
          box.addEventListener('change', () => {
            if (box.checked) unticked.delete(file.path); else unticked.add(file.path);
            render(); stage.querySelector<HTMLElement>(`[data-skill-conversation-file-index="${index}"] input`)?.focus();
          });
          label.append(box, el('span', undefined, skillTalkFileLine(file)));
          item.append(label);
        } else item.append(el('span', undefined, skillTalkFileLine(file)));
        files.append(item);
      }
      section.append(el('p', 'field-note', translate ? SKILL_TALK_DISCLOSURE.translateFiles : SKILL_TALK_DISCLOSURE.files), files);
    }
    const total = el('p', undefined, skillTalkTotalLine(disclosure.characters)); total.dataset['skillConversationCharacters'] = String(disclosure.characters);
    section.append(total);
    if (disclosure.kept.length > 0) { const kept = el('p', 'field-note', skillTalkKeptLine(disclosure.kept)); kept.dataset['skillConversationKept'] = 'true'; section.append(kept); }
    if (disclosure.leftOut.length > 0) { const out = el('p', 'attention-note', skillTalkLeftOutLine(disclosure.leftOut)); out.dataset['skillConversationLeftOut'] = 'true'; section.append(out); }
    section.append(el('p', 'field-note', SKILL_TALK_DISCLOSURE.never), el('p', 'field-note', SKILL_TALK_DISCLOSURE.result));
    const row = el('div', 'button-row');
    const reselect = request.task === 'translate' && unticked.size > 0;
    row.append(button(reselect ? SKILL_TALK_ACTIONS.reselect : SKILL_TALK_ACTIONS.send, reselect ? 'reselect' : 'send', 'primary', send),
      button(SKILL_TALK_ACTIONS.discard, 'discard', 'quiet', () => { pending = null; said = null; render(); field.focus(); }));
    section.append(row);
    return section;
  }
  function draftedNode({ words, result }: NonNullable<typeof drafted>): HTMLElement {
    const { draft, compatibility } = result;
    const section = el('section', 'skill-conversation-outcome');
    section.dataset['skillConversationResult'] = 'drafted'; section.dataset['skillDraftId'] = draft.draftId; section.dataset['skillDraftVersion'] = String(draft.version);
    section.dataset['skillConversationPartial'] = String(result.unfinished.length > 0);
    const title = el('h5', undefined, skillTalkDraftedLine(draft)); title.tabIndex = -1;
    const heading = el('div', 'skill-detail-heading');
    heading.append(title, stateTerm(SKILL_DRAFTS_HEADING, 'attention'), stateTerm(compatibility.label, skillVerdictTone(compatibility.verdict)));
    section.append(heading);
    if (words !== '') section.append(el('p', 'field-note', SKILL_TALK_RESULT.yourWords), quote(words, 'words'));
    if (result.unfinished.length > 0) {
      const partial = el('div', 'attention-note'); partial.dataset['skillConversationUnfinished'] = String(result.unfinished.length); partial.setAttribute('role', 'alert');
      partial.append(el('p', undefined, SKILL_TALK_RESULT.unfinished), lines('skill-findings skill-upstream-text', result.unfinished));
      section.append(partial);
    }
    const changes = el('ul', 'skill-draft-changes');
    for (const file of result.changes) {
      const item = el('li', undefined, `${file.path} · ${skillFileChangeLabel(file)}`);
      item.dataset['skillConversationChange'] = file.path; item.dataset['skillDraftChanged'] = String(file.change !== 'unchanged');
      changes.append(item);
    }
    section.append(el('h6', undefined, SKILL_TALK_RESULT.changes), result.changes.length === 0 ? el('p', 'field-note', SKILL_TALK_RESULT.noChanges) : changes);
    if (result.notes.length > 0) { const notes = lines('skill-findings', result.notes); notes.dataset['skillConversationNotes'] = String(result.notes.length); section.append(el('h6', undefined, SKILL_TALK_RESULT.notes), notes); }
    if (compatibility.blocking.length > 0) section.append(el('h6', undefined, SKILL_TALK_RESULT.blocking), lines('skill-findings', compatibility.blocking.map((finding) => finding.message)));
    if (compatibility.omissions.length > 0) section.append(el('h6', undefined, SKILL_TALK_RESULT.omissions), lines('skill-findings', compatibility.omissions.map((finding) => finding.message)));
    const row = el('div', 'button-row');
    row.append(button(SKILL_TALK_ACTIONS.openDraft, 'open-draft', 'secondary', () => options.openDraft({ draftId: draft.draftId, version: draft.version })));
    section.append(...usageNode(usageOf(result)), el('p', 'field-note', SKILL_TALK_RESULT.next), row);
    return section;
  }
  function render(): void {
    const subject = options.subject();
    root.dataset['skillConversation'] = work !== null ? 'waiting' : pending !== null ? 'disclosed' : question !== null ? 'question' : 'idle';
    root.dataset['skillConversationWorking'] = String(busy);
    const about = el('p', 'field-note', skillTalkAboutLine(subject)); about.dataset['skillConversationAbout'] = subject?.kind ?? 'none';
    const headNodes: HTMLElement[] = [about];
    if (subject !== null && subject.kind !== 'new') {
      if (subject.kind === 'draft' && subject.learned) { const withheld = el('p', 'field-note', SKILL_TALK_LEARNED); withheld.dataset['skillConversationWithheld'] = 'true'; headNodes.push(withheld); }
      const targets = el('fieldset', 'skill-use-choices skill-conversation-targets'); targets.append(el('legend', undefined, SKILL_TALK_TARGET_LEGEND));
      for (const [value, text] of skillTalkTargetChoices(subject)) {
        const label = el('label');
        const radio = el('input'); radio.type = 'radio'; radio.name = `${id}-target`; radio.value = value; radio.dataset['skillConversationTarget'] = value;
        radio.checked = choice === value; radio.disabled = busy || question !== null;
        radio.addEventListener('change', () => {
          if (!radio.checked) return;
          choice = value;
          if (pending !== null) { pending = null; said = { status: 'moved', tone: 'info', lines: [SKILL_TALK_STATUS.moved] }; }
          render(); head.querySelector<HTMLElement>(`[data-skill-conversation-target="${value}"]`)?.focus();
        });
        label.append(radio, el('span', undefined, text));
        targets.append(label);
      }
      headNodes.push(targets);
    }
    head.replaceChildren(...headNodes);
    field.disabled = busy; output.disabled = busy || question !== null; constraints.disabled = busy || question !== null;
    fieldLabel.textContent = question === null ? SKILL_TALK_FIELD : SKILL_TALK_ANSWER_FIELD;
    const nodes: HTMLElement[] = [];
    if (question !== null) {
      const asked = el('section', 'skill-conversation-question'); asked.dataset['skillConversationQuestion'] = 'true'; asked.setAttribute('role', 'status');
      asked.append(el('p', undefined, SKILL_TALK_RESULT.modelQuestion), quote(question.question, 'model'), el('p', 'field-note', SKILL_TALK_DISCLOSURE.earlier), quote(question.base.intent, 'earlier'),
        el('p', 'field-note', SKILL_TALK_RESULT.answerHint), ...usageNode(question.usage));
      nodes.push(asked);
    }
    const row = el('div', 'button-row');
    row.append(button(SKILL_TALK_ACTIONS.proceed, 'proceed', pending === null ? 'primary' : 'secondary', proceed));
    if (question !== null) row.append(button(SKILL_TALK_ACTIONS.dropQuestion, 'drop-question', 'quiet', () => {
      // The request the question was about goes back into the field, to be said another way.
      field.value = question?.base.intent ?? ''; question = null; pending = null; said = null; render(); field.focus();
    }));
    nodes.push(row);
    if (work !== null) {
      const working = el('div', 'skill-install-working'); working.setAttribute('role', 'status'); working.dataset['skillConversationWaiting'] = 'true';
      const stop = button(SKILL_TALK_ACTIONS.cancel, 'cancel', 'quiet', cancel); stop.disabled = cancelling;
      working.append(el('span', undefined, cancelling ? SKILL_TALK_STATUS.cancelling : SKILL_TALK_STATUS.waiting), stop);
      nodes.push(working);
    }
    if (said !== null) nodes.push(saidNode(said));
    if (pending !== null) nodes.push(disclosureNode(pending));
    if (drafted !== null) nodes.push(draftedNode(drafted));
    stage.replaceChildren(...nodes);
  }
  render();
  return {
    request(text): boolean {
      if (busy) return false;
      field.value = text.trim().slice(0, field.maxLength); question = null;
      void proceed();
      return true;
    },
    refresh(): void {
      const next = identity(options.subject());
      if (next !== shown) {
        // Something else is open: what was said, asked or checked about the earlier one does not carry over. A draft just written stays.
        shown = next; choice = 'this'; freshAsked = null;
        if (question !== null) { field.value = question.base.intent; question = null; }
        if (drafted !== null && next !== `draft:${drafted.result.draft.draftId}`) drafted = null;
        if (!busy) said = null;
      }
      if (pending !== null && !sameTarget(pending.request)) { pending = null; if (!busy) said = { status: 'moved', tone: 'info', lines: [SKILL_TALK_STATUS.moved] }; }
      render();
    },
  };
}

/** 比较 and 回退 of a draft are its own list of versions; every other existing operation is for a kept Skill. */
export function skillDraftHandoff(panel: HTMLElement, to: SkillHandoff): true | string {
  if (to !== 'compare' && to !== 'rollback') return SKILL_TALK_HANDOFF_DRAFT;
  const control = panel.querySelector<HTMLElement>('[data-skill-draft-earlier] button');
  if (control === null) return SKILL_TALK_HANDOFF_DRAFT_SINGLE;
  control.focus();
  return true;
}

/**
 * The same conversation where no library page is around it (AI 助手): what it writes is read, previewed and saved in the same draft
 * panel, mounted beneath it, and a new Skill can still be typed without a model. A kept Skill is changed where it is open, in 技能库.
 */
export function mountSkillWorkbench(options: Pick<SkillConversationOptions, 'root' | 'setStatus' | 'errorMessage'> & {
  readonly api: Pick<RendererApi, 'skillLibrary' | 'listBooks'>;
  /** The installation card beside it takes the words; false while it is in the middle of something. */
  install(text: string): boolean;
  /** A saved Skill is shown in 技能库. */
  openSkill(skillId: string): void;
}): SkillConversation {
  const { root, api, setStatus, errorMessage } = options;
  const talkRoot = el('section', 'skill-workbench-talk');
  const draftRoot = el('div', 'skill-library-draft');
  const savedRoot = el('div', 'skill-workbench-saved');
  let books: BookSummaryProjection[] = [];
  let booksAfter: BookSummaryCursor | null = null;
  const readBooks = async (more = false): Promise<void> => {
    const page = await api.listBooks({ after: more ? booksAfter : null });
    books = more ? [...books, ...page.items] : [...page.items]; booksAfter = page.nextCursor;
  };
  const drafts = mountSkillDrafts({
    root: draftRoot, api, setStatus, errorMessage,
    books: () => ({ items: books, more: booksAfter !== null }), moreBooks: () => readBooks(true), baseName: () => null,
    changed: async (saved) => {
      talk.refresh();
      if (saved === undefined) { savedRoot.replaceChildren(); return; }
      const open = el('button', 'btn quiet', SKILL_TALK_ACTIONS.openSkill); open.type = 'button'; open.dataset['skillWorkbenchAction'] = 'open-skill';
      open.addEventListener('click', () => options.openSkill(saved.skillId));
      const line = el('p', 'field-note', SKILL_TALK_SAVED); line.dataset['skillWorkbenchSaved'] = saved.skillId; line.setAttribute('role', 'status');
      savedRoot.replaceChildren(line, open);
    },
    closed: () => { talk.refresh(); talkRoot.querySelector<HTMLElement>('[data-skill-conversation-field="text"]')?.focus(); },
  });
  const talk = mountSkillConversation({
    root: talkRoot, api, setStatus, errorMessage,
    subject: () => {
      const { draft } = drafts;
      if (draft !== null) return { kind: 'draft', draftId: draft.draftId, version: draft.version, name: skillDraftName(draft), learned: draft.learned !== null };
      return drafts.shown ? { kind: 'new' } : null;
    },
    drafted: (draft) => { savedRoot.replaceChildren(); drafts.present(draft); talk.refresh(); },
    openDraft: (key) => { void drafts.show(key); },
    stale: async () => { await drafts.reload(); talk.refresh(); },
    handoff: (to, text) => to === 'install' ? options.install(text) || SKILL_TALK_HANDOFF_CLOSED.install : drafts.draft !== null ? skillDraftHandoff(draftRoot, to) : SKILL_TALK_HANDOFF_ELSEWHERE,
  });
  const manual = el('button', 'btn quiet', SKILL_TALK_ACTIONS.manual); manual.type = 'button'; manual.dataset['skillWorkbenchAction'] = 'manual';
  manual.addEventListener('click', () => { savedRoot.replaceChildren(); drafts.create(); talk.refresh(); });
  const row = el('div', 'button-row'); row.append(manual);
  root.classList.add('skill-workbench');
  root.replaceChildren(talkRoot, row, draftRoot, savedRoot);
  void readBooks().catch(() => undefined);
  return talk;
}
