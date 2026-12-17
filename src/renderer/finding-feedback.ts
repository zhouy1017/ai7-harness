import type { ReviewFindingProjection } from '../shared/protocol.js';
import type { FindingDialogueRendererApi, ReviewFindingDialogueProjection, ReviewFindingDialogueTurn, ReviewFindingFeedbackTarget,
  ReviewFindingRevision } from '../shared/protocol/finding-dialogue.js';
import { computeInlineRevisionDiff } from '../shared/inline-revision-diff.js';
import { graphemesOf } from '../shared/mark-anchor.js';
import type { StatusSetter } from './notifications.js';
import {
  FEEDBACK_ADOPTED_MARK, FEEDBACK_ANNOTATION_ONLY, FEEDBACK_PASSAGE_BLOCKED, FEEDBACK_ANSWER, FEEDBACK_ANSWERED, FEEDBACK_APPLY_FAILED, FEEDBACK_APPLY_STALE, FEEDBACK_BUSY_ELSEWHERE,
  FEEDBACK_CLOSE, FEEDBACK_COMPOSER_HINT, FEEDBACK_COMPOSER_LABEL, FEEDBACK_CURRENT, FEEDBACK_EMPTY, FEEDBACK_EMPTY_SETTLED, FEEDBACK_ENTRY,
  FEEDBACK_ENTRY_SETTLED, FEEDBACK_HEADING, FEEDBACK_HISTORY_KEYS, FEEDBACK_HISTORY_NAME, FEEDBACK_LOAD_FAILED, FEEDBACK_LOADING, FEEDBACK_NOT_APPLICABLE,
  FEEDBACK_OBSERVATION, FEEDBACK_ORIGINAL, FEEDBACK_ORIGINAL_IN_USE, FEEDBACK_ORIGINAL_UNDONE, FEEDBACK_QUESTION, FEEDBACK_REMEMBER, FEEDBACK_REMEMBER_FAILED,
  FEEDBACK_REMEMBER_INELIGIBLE, FEEDBACK_REMEMBERED, FEEDBACK_REPLACEMENT, FEEDBACK_REPLACEMENT_DELETE, FEEDBACK_REPLACEMENT_NONE,
  FEEDBACK_REREAD, FEEDBACK_RESEND, FEEDBACK_SEND, FEEDBACK_SEND_FAILED, FEEDBACK_SETTLED, FEEDBACK_STALE, FEEDBACK_UNCONFIRMED,
  FEEDBACK_UNKNOWN, FEEDBACK_VERSIONS_HEADING, FEEDBACK_VERSIONS_NAME, FEEDBACK_WAITING, feedbackAboutLine, feedbackAdoptedLine, feedbackAdoptedWordingLine,
  feedbackAppliedLine, feedbackApplyLabel, feedbackRevisedLine, feedbackRevisedNotice, feedbackRevisionName, feedbackRevisionUndone, originalApplyBlock,
} from './finding-feedback-labels.js';

/**
 * 审阅卡片的反馈 (#1770 C2; editor-surfaces §4): on a model-reviewed finding's card, 反馈 opens one region where the editor asks
 * why or says what is wrong, reads each reply, compares a 修正 with 原建议, returns to any version, and applies exactly one of them
 * with an explicit 接受并应用. Nothing here asks the editor anything: the region opens only at their press, a reply never takes
 * focus or moves the page, and 记为长期偏好 is theirs to press or leave.
 *
 * Every fact is the service's projection. A send is the editor's own press and is made once: a failed or unconfirmed send is read
 * back, never repeated, and a send whose outcome is unknown says so with a deliberate 重新发送这条. Sending is not one of the
 * workspace's serialized actions, so a pending reply holds no other card and no save; applying is, so the manuscript is written by
 * one action at a time.
 */
export type FeedbackFinding = Pick<ReviewFindingProjection, 'findingId' | 'output' | 'status' | 'note' | 'replacement' | 'markId' | 'markStatus' | 'originalApplyBlockedByRevision'>;

export interface FindingFeedbackOptions {
  readonly api: FindingDialogueRendererApi;
  readonly setStatus: StatusSetter;
  errorMessage(error: unknown, fallback: string): string;
  /** Whether a workspace action is in flight: an Apply pressed meanwhile is said to wait, never queued. */
  working(): boolean;
  /**
   * Applies as the workspace's one action at a time. `perform` answers whether the adoption stands in the record, or throws what
   * the workspace itself reports (a manuscript not open in this window); the workspace settles the card and re-reads on `false`.
   */
  adopt(finding: FeedbackFinding, perform: () => Promise<boolean>, replacement: string | null): Promise<void>;
  /** Whether the refusal is the workspace's to report, with its own way forward on the card. */
  workspaceReports(error: unknown): boolean;
}

export interface FindingFeedback {
  /** Joins the finding's card as it is drawn: the entry in its actions, and the open region under them. */
  attach(article: HTMLElement, actions: HTMLElement, reviewRunId: string, finding: FeedbackFinding): void;
  destroy(): void;
}

interface Sending { readonly clientCommandId: string; readonly question: string; readonly basedOnRevisionId: string | null; readonly fromField: boolean }

/**
 * What outlives a redraw of the destination: the open region, the unsent words, the version in view, a reply still awaited, and
 * the last send not yet compared with the record (its words leave the field only once the record shows them received).
 */
interface Kept { open: boolean; draft: string; selected: string | null | undefined; sending: Sending | null; sent: Sending | null; settled: Promise<void> | null }

interface Entry {
  readonly key: string;
  readonly reviewRunId: string;
  readonly kept: Kept;
  finding: FeedbackFinding;
  toggle: HTMLButtonElement | null;
  readonly root: HTMLElement;
  readonly body: HTMLElement;
  readonly field: HTMLTextAreaElement;
  phase: 'idle' | 'loading' | 'ready' | 'failed';
  read: number;
  turns: ReviewFindingDialogueTurn[];
  revisions: ReviewFindingRevision[];
  facts: Pick<ReviewFindingDialogueProjection, 'adoption' | 'adoptedWording' | 'stale' | 'pending' | 'rememberUnavailable' | 'rememberedTarget'> | null;
  notice: { readonly text: string; readonly tone: 'plain' | 'error' } | null;
  remembering: boolean;
  applying: boolean;
  /** The editor just opened the region from its entry: focus follows once it can be used, if they are still there. */
  arriving: boolean;
  /** The record's one Tab stop: the control last used in it, by its key; the newest entry's until one is. */
  rove: string | null;
}

const KEPT_LIMIT = 32;
const MAX_PAGES = 400;
const keptByDocument = new WeakMap<Document, Map<string, Kept>>();
let serial = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className: string, label: string, key: string, press: () => void): HTMLButtonElement {
  const control = el('button', className, label);
  control.type = 'button';
  control.dataset['feedbackKey'] = key;
  // The workspace's own identity for a control across a whole redraw, so its focus restore finds this one and no other.
  control.dataset['reviewField'] = `feedback-${key}`;
  control.addEventListener('click', press);
  return control;
}

export { feedbackBatchLockedLine, feedbackBatchNothingLocked, originalApplyBlock } from './finding-feedback-labels.js';

/** Both sides of a comparison, each as its words in order with what the other side lacks marked. */
export function comparedWords(before: string, after: string): { before: Array<[string, boolean]>; after: Array<[string, boolean]> } {
  const a = graphemesOf(before), b = graphemesOf(after);
  const left: Array<[string, boolean]> = [], right: Array<[string, boolean]> = [];
  let i = 0, j = 0;
  for (const diff of computeInlineRevisionDiff(before, after)) {
    left.push([a.slice(i, diff.fromGrapheme).join(''), false], [diff.beforeText, true]);
    right.push([b.slice(j, diff.currentFromGrapheme).join(''), false], [diff.afterText, true]);
    i = diff.toGrapheme;
    j = diff.currentFromGrapheme + graphemesOf(diff.afterText).length;
  }
  left.push([a.slice(i).join(''), false]);
  right.push([b.slice(j).join(''), false]);
  const kept = (part: [string, boolean]): boolean => part[0] !== '';
  return { before: left.filter(kept), after: right.filter(kept) };
}

function wordsNode(parts: ReadonlyArray<[string, boolean]>, mark: 'del' | 'ins'): HTMLElement {
  const node = el('span', 'finding-feedback-words');
  for (const [text, differs] of parts) node.append(differs ? el(mark, mark === 'del' ? 'finding-feedback-removed' : 'finding-feedback-added', text) : document.createTextNode(text));
  return node;
}

const replacementWords = (replacement: string | null): string =>
  replacement === null ? FEEDBACK_REPLACEMENT_NONE : replacement === '' ? FEEDBACK_REPLACEMENT_DELETE : replacement;

export function createFindingFeedback(options: FindingFeedbackOptions): FindingFeedback {
  const { api } = options;
  const keptMap = keptByDocument.get(document) ?? new Map<string, Kept>();
  keptByDocument.set(document, keptMap);
  const entries = new Map<string, Entry>();
  let destroyed = false;

  const keptOf = (key: string): Kept => {
    const known = keptMap.get(key);
    if (known !== undefined) return known;
    const created: Kept = { open: false, draft: '', selected: undefined, sending: null, sent: null, settled: null };
    keptMap.set(key, created);
    // The oldest finding nothing is held for goes first; one with words, an open region or a reply awaited is kept.
    for (const [other, value] of keptMap) {
      if (keptMap.size <= KEPT_LIMIT) break;
      if (other !== key && !value.open && value.draft === '' && value.sending === null && value.sent === null) keptMap.delete(other);
    }
    return created;
  };

  const versionName = (entry: Entry, revisionId: string | null): string => {
    if (revisionId === null) return FEEDBACK_ORIGINAL;
    const revision = entry.revisions.find((candidate) => candidate.revisionId === revisionId);
    return revision === undefined ? FEEDBACK_ORIGINAL : feedbackRevisionName(revision.ordinal);
  };

  /** The version in view: the editor's choice while it still exists, else the adopted one, else the latest. */
  const selectedOf = (entry: Entry): string | null => {
    const chosen = entry.kept.selected;
    if (chosen === null || (chosen !== undefined && entry.revisions.some((revision) => revision.revisionId === chosen))) return chosen;
    const adoption = entry.facts?.adoption;
    return adoption ? adoption.revisionId : entry.revisions.at(-1)?.revisionId ?? null;
  };

  const open = (entry: Entry): boolean => entry.facts !== null && !entry.facts.stale && entry.facts.pending && entry.finding.status === 'pending'
    && originalApplyBlock(entry.finding) === null;

  const identity = (entry: Entry): { reviewRunId: string; findingId: string } => ({ reviewRunId: entry.reviewRunId, findingId: entry.finding.findingId });

  function take(entry: Entry, page: ReviewFindingDialogueProjection, replace: boolean): void {
    const turns = new Map((replace ? [] : entry.turns).map((turn) => [turn.ordinal, turn]));
    for (const turn of page.turns) turns.set(turn.ordinal, turn);
    const revisions = new Map((replace ? [] : entry.revisions).map((revision) => [revision.revisionId, revision]));
    for (const revision of page.revisions) revisions.set(revision.revisionId, revision);
    entry.turns = Array.from(turns.values()).sort((left, right) => left.ordinal - right.ordinal);
    entry.revisions = Array.from(revisions.values()).sort((left, right) => left.ordinal - right.ordinal);
    entry.facts = { adoption: page.adoption, ...(page.adoptedWording === undefined ? {} : { adoptedWording: page.adoptedWording }), stale: page.stale, pending: page.pending, rememberUnavailable: page.rememberUnavailable,
      rememberedTarget: page.rememberedTarget };
  }

  /** Reads the record a page at a time from `after` on; `false` when it could not be read, with what was shown left as it was. */
  async function read(entry: Entry, after: number): Promise<boolean> {
    const ticket = ++entry.read;
    try {
      const pages: ReviewFindingDialogueProjection[] = [];
      let next: number | null = after;
      for (let count = 0; next !== null && count < MAX_PAGES; count += 1) {
        const page: ReviewFindingDialogueProjection = await api.inspectReviewFindingDialogue({ ...identity(entry), ...(next > 0 ? { afterTurnOrdinal: next } : {}) });
        if (destroyed || ticket !== entry.read) return false;
        pages.push(page);
        next = page.nextTurnOrdinal;
      }
      pages.forEach((page, index) => take(entry, page, after === 0 && index === 0));
      entry.phase = 'ready';
      return true;
    } catch {
      if (destroyed || ticket !== entry.read) return false;
      if (entry.phase !== 'ready') entry.phase = 'failed';
      return false;
    }
  }

  /** Compares the last send with the record just read: words the record holds leave the field; `undefined` when it holds none. */
  function reconcile(entry: Entry): ReviewFindingDialogueTurn | undefined {
    const { kept } = entry;
    const sent = kept.sent;
    if (sent === null || kept.sending !== null) return undefined;
    kept.sent = null;
    const recorded = entry.turns.find((turn) => turn.clientCommandId === sent.clientCommandId);
    if (recorded !== undefined && sent.fromField && entry.field.value === sent.question) { entry.field.value = ''; kept.draft = ''; }
    return recorded;
  }

  async function load(entry: Entry): Promise<void> {
    entry.phase = entry.phase === 'ready' ? 'ready' : 'loading';
    render(entry);
    if (await read(entry, 0)) reconcile(entry);
    if (!destroyed) render(entry);
  }

  // ---- sending ---------------------------------------------------------------------------------------

  function send(entry: Entry, question: string, basedOnRevisionId: string | null, fromField: boolean): void {
    const { kept } = entry;
    if (destroyed || kept.sending !== null || !open(entry) || question.trim() === '') return;
    const sending: Sending = { clientCommandId: crypto.randomUUID(), question, basedOnRevisionId, fromField };
    kept.sending = sending;
    kept.sent = sending;
    entry.notice = null;
    render(entry);
    const answered = api.followUpReviewFinding({ ...identity(entry), clientCommandId: sending.clientCommandId, question, basedOnRevisionId });
    // What became of the send is settled once, by whichever drawing of this finding's region is there when it ends.
    kept.settled = answered.then(
      (page) => settle(entry.key, sending, page, null),
      (error: unknown) => settle(entry.key, sending, null, error),
    );
  }

  async function settle(key: string, sending: Sending, page: ReviewFindingDialogueProjection | null, error: unknown): Promise<void> {
    const kept = keptMap.get(key);
    if (kept === undefined || kept.sending !== sending) return;
    kept.sending = null;
    kept.settled = null;
    const entry = entries.get(key);
    // No region stands for it now: the record is read when one next joins the card, and the words stay unless it shows them sent.
    if (destroyed || entry === undefined) return;
    let recorded: ReviewFindingDialogueTurn | undefined;
    if (page !== null) {
      take(entry, page, false);
      entry.phase = 'ready';
      if (page.nextTurnOrdinal !== null) await read(entry, page.nextTurnOrdinal);
      recorded = reconcile(entry);
    } else {
      // The send is never made again from here: the record alone says whether it was received.
      const reread = await read(entry, 0);
      recorded = reread ? reconcile(entry) : undefined;
      if (!reread) entry.notice = { text: FEEDBACK_UNCONFIRMED, tone: 'error' };
      else if (recorded === undefined) entry.notice = { text: options.errorMessage(error, FEEDBACK_SEND_FAILED), tone: 'error' };
    }
    if (destroyed) return;
    if (recorded !== undefined) {
      const turn = recorded;
      const revision = entry.revisions.find((candidate) => candidate.turnId === turn.turnId);
      // A new 修正 becomes the version in view; a plain reply leaves the editor's choice where it was.
      if (revision !== undefined) kept.selected = revision.revisionId;
      entry.notice = turn.outcome === 'outcome-unknown' ? { text: FEEDBACK_UNKNOWN, tone: 'error' }
        : { text: revision === undefined ? FEEDBACK_ANSWERED : feedbackRevisedNotice(feedbackRevisionName(revision.ordinal)), tone: 'plain' };
    }
    // A reply to a region the editor closed is said on the status line; it opens nothing and moves nothing.
    if (!kept.open && entry.notice !== null) options.setStatus(entry.notice.text, entry.notice.tone === 'error' ? 'error' : undefined);
    render(entry);
  }

  // ---- remembering -----------------------------------------------------------------------------------

  async function remember(entry: Entry, target: ReviewFindingFeedbackTarget): Promise<void> {
    if (destroyed || entry.remembering || entry.facts === null || entry.facts.rememberUnavailable !== null) return;
    entry.remembering = true;
    try {
      const answer = await api.rememberReviewFindingFeedback({ ...identity(entry), target });
      if (destroyed) return;
      if (answer.state === 'ineligible') {
        options.setStatus(FEEDBACK_REMEMBER_INELIGIBLE, 'error');
        await read(entry, 0);
      } else {
        // Recorded now or already: the same words either way, and the record names one feedback only.
        entry.facts = { ...entry.facts, rememberedTarget: answer.target };
        options.setStatus(FEEDBACK_REMEMBERED, 'success');
      }
    } catch (error) {
      if (destroyed) return;
      options.setStatus(options.errorMessage(error, FEEDBACK_REMEMBER_FAILED), 'error');
      await read(entry, 0);
    } finally {
      entry.remembering = false;
      if (!destroyed) render(entry);
    }
  }

  // ---- applying --------------------------------------------------------------------------------------

  function apply(entry: Entry): void {
    if (destroyed || entry.applying || !open(entry)) return;
    if (options.working()) { options.setStatus(FEEDBACK_BUSY_ELSEWHERE); return; }
    const revisionId = selectedOf(entry);
    const name = versionName(entry, revisionId);
    const input = { ...identity(entry), clientCommandId: crypto.randomUUID(), revisionId };
    entry.applying = true;
    entry.notice = null;
    render(entry);
    void options.adopt(entry.finding, async () => {
      try {
        const adoption = await api.adoptReviewFindingRevision(input);
        if (entry.facts !== null) entry.facts = { ...entry.facts, adoption, pending: false };
        entry.kept.selected = adoption.revisionId;
        options.setStatus(feedbackAppliedLine(name), 'success');
        return true;
      } catch (error) {
        if (options.workspaceReports(error)) throw error;
        // One Apply was asked for: the record says whether it stands, and nothing is applied a second time.
        const reread = !destroyed && await read(entry, 0);
        const stands = reread && entry.facts?.adoption != null && entry.facts.adoption.revisionId === revisionId;
        if (stands) { entry.kept.selected = revisionId; options.setStatus(feedbackAppliedLine(name), 'success'); }
        else {
          const text = !reread ? FEEDBACK_UNCONFIRMED : entry.facts?.stale ? FEEDBACK_APPLY_STALE : options.errorMessage(error, FEEDBACK_APPLY_FAILED);
          entry.notice = { text, tone: 'error' };
          options.setStatus(text, 'error');
        }
        return stands;
      }
    }, entry.revisions.find((revision) => revision.revisionId === revisionId)?.replacement ?? null).catch(() => undefined).finally(() => {
      entry.applying = false;
      if (!destroyed) render(entry);
    });
  }

  // ---- drawing ---------------------------------------------------------------------------------------

  function versions(entry: Entry): HTMLElement | null {
    if (entry.revisions.length === 0) return null;
    const selected = selectedOf(entry);
    const adoption = entry.facts?.adoption ?? null;
    const section = el('div', 'finding-feedback-versions');
    const title = el('p', 'finding-feedback-subtitle', FEEDBACK_VERSIONS_HEADING);
    const chips = el('div', 'finding-feedback-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', FEEDBACK_VERSIONS_NAME);
    for (const revisionId of [null, ...entry.revisions.map((revision) => revision.revisionId)]) {
      const current = revisionId === selected;
      const chip = button('finding-feedback-chip', versionName(entry, revisionId), `version:${revisionId ?? 'original'}`, () => {
        if (selectedOf(entry) === revisionId) return;
        entry.kept.selected = revisionId;
        render(entry);
      });
      chip.dataset['feedbackVersion'] = revisionId ?? 'original';
      chip.setAttribute('aria-pressed', current ? 'true' : 'false');
      // Once one version is adopted the others stay readable beside it; only the adopted one is named so, and none can be applied.
      const mark = adoption !== null ? (adoption.revisionId === revisionId && (revisionId !== null || entry.facts?.adoptedWording === undefined) ? FEEDBACK_ADOPTED_MARK : null) : current ? FEEDBACK_CURRENT : null;
      if (mark !== null) chip.append(el('span', 'finding-feedback-current', ` · ${mark}`));
      chips.append(chip);
    }
    section.append(title, chips);

    const revision = entry.revisions.find((candidate) => candidate.revisionId === selected) ?? null;
    const compare = el('div', 'finding-feedback-compare');
    const side = (name: string, kind: 'original' | 'selected', observation: HTMLElement | string, replacement: HTMLElement | string | null): HTMLElement => {
      const column = el('div', 'finding-feedback-side');
      column.dataset['feedbackSide'] = kind;
      const list = el('dl');
      const row = (label: string, value: HTMLElement | string): void => {
        const term = el('dt', undefined, label), detail = el('dd');
        detail.append(value);
        list.append(term, detail);
      };
      row(FEEDBACK_OBSERVATION, observation);
      if (replacement !== null) row(FEEDBACK_REPLACEMENT, replacement);
      column.append(el('p', 'finding-feedback-side-name', name), list);
      return column;
    };
    const original = entry.finding;
    if (revision === null) {
      compare.dataset['feedbackCompare'] = 'original';
      compare.append(side(FEEDBACK_ORIGINAL, 'original', original.note, original.replacement === null ? null : replacementWords(original.replacement)));
      section.append(compare);
      if (entry.facts?.adoptedWording === undefined) section.append(el('p', 'finding-feedback-quiet', FEEDBACK_ORIGINAL_IN_USE));
    } else {
      compare.dataset['feedbackCompare'] = 'revision';
      const note = comparedWords(original.note, revision.observation);
      // A replacement that one side lacks, or that deletes, is said in words: only two texts are compared mark by mark.
      const bothTexts = original.replacement !== null && original.replacement !== '' && revision.replacement !== null && revision.replacement !== '';
      const text = bothTexts ? comparedWords(original.replacement ?? '', revision.replacement ?? '') : null;
      const hasReplacement = original.replacement !== null || revision.replacement !== null;
      compare.append(
        side(FEEDBACK_ORIGINAL, 'original', wordsNode(note.before, 'del'),
          !hasReplacement ? null : text !== null ? wordsNode(text.before, 'del') : replacementWords(original.replacement)),
        side(feedbackRevisionName(revision.ordinal), 'selected', wordsNode(note.after, 'ins'),
          !hasReplacement ? null : text !== null ? wordsNode(text.after, 'ins') : replacementWords(revision.replacement)),
      );
      section.append(compare);
    }

    if (adoption === null && open(entry)) {
      const applicable = original.output === 'change-suggestion' && original.replacement !== null && original.markId !== null &&
        original.markStatus === 'open' && (revision === null || revision.replacement !== null);
      if (applicable) {
        const control = button('primary finding-feedback-apply', feedbackApplyLabel(versionName(entry, selected)), 'apply', () => apply(entry));
        control.dataset['findingFeedback'] = 'apply';
        if (entry.applying) control.setAttribute('aria-disabled', 'true');
        const row = el('div', 'button-row finding-feedback-apply-row');
        row.append(control);
        section.append(row);
      } else {
        const reason = el('p', 'finding-feedback-quiet', original.output === 'annotation' ? FEEDBACK_ANNOTATION_ONLY : FEEDBACK_NOT_APPLICABLE);
        reason.dataset['findingFeedback'] = 'not-applicable';
        section.append(reason);
      }
    }
    return section;
  }

  function history(entry: Entry): HTMLElement {
    const list = el('ol', 'finding-feedback-history');
    list.dataset['findingFeedback'] = 'history';
    list.setAttribute('aria-label', FEEDBACK_HISTORY_NAME);
    list.dataset['feedbackKey'] = 'history';
    list.dataset['reviewField'] = 'feedback-history';
    const facts = entry.facts;
    const byTurn = new Map(entry.revisions.map((revision) => [revision.turnId, revision]));
    const remembered = facts?.rememberedTarget ?? null;
    entry.turns.forEach((turn, index) => {
      const item = el('li', 'finding-feedback-turn');
      item.dataset['feedbackTurn'] = String(turn.ordinal);
      item.dataset['outcome'] = turn.outcome;
      if (entry.revisions.length > 0) item.append(el('p', 'finding-feedback-about', feedbackAboutLine(versionName(entry, turn.basedOnRevisionId))));
      const asked = el('p', 'finding-feedback-question');
      asked.append(el('span', 'finding-feedback-who', FEEDBACK_QUESTION), document.createTextNode(turn.question));
      item.append(asked);
      if (turn.answer === null) {
        const unknown = el('p', 'finding-feedback-unknown', FEEDBACK_UNKNOWN);
        item.append(unknown);
        const awaited = entry.kept.sending !== null;
        const repeated = entry.turns.slice(index + 1).some((later) => later.question === turn.question && later.basedOnRevisionId === turn.basedOnRevisionId);
        if (open(entry) && !repeated) {
          const again = button('quiet finding-feedback-resend', FEEDBACK_RESEND, `resend:${turn.turnId}`, () => send(entry, turn.question, turn.basedOnRevisionId, false));
          again.dataset['findingFeedback'] = 'resend';
          if (awaited) again.setAttribute('aria-disabled', 'true');
          item.append(again);
        }
      } else {
        const answer = el('p', 'finding-feedback-answer');
        answer.append(el('span', 'finding-feedback-who', FEEDBACK_ANSWER), document.createTextNode(turn.answer));
        item.append(answer);
        const revision = byTurn.get(turn.turnId);
        if (revision !== undefined) item.append(el('p', 'finding-feedback-revised', feedbackRevisedLine(feedbackRevisionName(revision.ordinal))));
        if (facts !== null && facts.rememberUnavailable === null) {
          const target: ReviewFindingFeedbackTarget = revision !== undefined ? { kind: 'revision', revisionId: revision.revisionId } : { kind: 'turn', turnId: turn.turnId };
          const is = remembered !== null && (remembered.kind === 'revision' ? revision !== undefined && remembered.revisionId === revision.revisionId
            : remembered.turnId === turn.turnId);
          // Pressed again it says the same and records nothing more.
          const keep = button('quiet finding-feedback-remember', is ? FEEDBACK_REMEMBERED : FEEDBACK_REMEMBER, `remember:${turn.turnId}`, () => void remember(entry, target));
          keep.dataset['findingFeedback'] = 'remember';
          keep.setAttribute('aria-pressed', is ? 'true' : 'false');
          item.append(keep);
        }
      }
      list.append(item);
    });
    // However long the record, it is one Tab stop: ↑ and ↓ (Home, End) move among its entries' controls, and the record scrolls
    // with them. A record with no control is itself the stop, so a keyboard can still scroll it.
    const controls = (): HTMLButtonElement[] => Array.from(list.querySelectorAll<HTMLButtonElement>('button'));
    const stop = (control: HTMLButtonElement | undefined): void => {
      for (const other of controls()) other.tabIndex = other === control ? 0 : -1;
      if (control !== undefined) entry.rove = control.dataset['feedbackKey'] ?? null;
    };
    const drawn = controls();
    list.tabIndex = drawn.length === 0 ? 0 : -1;
    if (drawn.length > 0) list.setAttribute('aria-description', FEEDBACK_HISTORY_KEYS);
    stop(drawn.find((control) => control.dataset['feedbackKey'] === entry.rove) ?? drawn.at(-1));
    list.addEventListener('focusin', (event) => { if (event.target instanceof HTMLButtonElement) stop(event.target); });
    list.addEventListener('keydown', (event) => {
      const all = controls();
      const at = event.target instanceof HTMLButtonElement ? all.indexOf(event.target) : -1;
      const to = at < 0 ? -1 : event.key === 'ArrowUp' ? at - 1 : event.key === 'ArrowDown' ? at + 1 : event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1 : -1;
      const next = all[to];
      if (next === undefined || next === event.target) return;
      event.preventDefault();
      stop(next);
      next.focus();
    });
    return list;
  }

  function render(entry: Entry): void {
    const { root, body, field } = entry;
    root.hidden = !entry.kept.open;
    entry.toggle?.setAttribute('aria-expanded', entry.kept.open ? 'true' : 'false');
    if (!entry.kept.open) return;
    const active = document.activeElement;
    const focusKey = active instanceof HTMLElement && body.contains(active) ? active.dataset['feedbackKey'] ?? null : null;
    const old = body.querySelector<HTMLElement>('.finding-feedback-history');
    const atEnd = old === null || !(old.scrollHeight - old.clientHeight - old.scrollTop > 4);
    const scrolled = old?.scrollTop ?? 0;
    const facts = entry.facts;
    const nodes: HTMLElement[] = [];
    const note = (text: string, kind: string, alert = false): HTMLElement => {
      const line = el('p', `finding-feedback-note${alert ? ' is-attention' : ''}`, text);
      line.dataset['findingFeedback'] = kind;
      return line;
    };
    if (entry.phase === 'loading') nodes.push(note(FEEDBACK_LOADING, 'loading'));
    else if (entry.phase === 'failed' || facts === null) {
      const failed = note(FEEDBACK_LOAD_FAILED, 'load-failed', true);
      nodes.push(failed, button('secondary', FEEDBACK_REREAD, 'reread', () => void load(entry)));
    } else {
      if (facts.stale) nodes.push(note(FEEDBACK_STALE, 'stale', true));
      if (facts.adoption !== null) {
        nodes.push(note(facts.adoptedWording === undefined ? feedbackAdoptedLine(versionName(entry, facts.adoption.revisionId)) : feedbackAdoptedWordingLine(facts.adoptedWording), 'adopted'));
        // Pending again with its adoption standing: that Apply was undone. Which version it was decides what the card can still do.
        if (entry.finding.status === 'pending' && !entry.applying) nodes.push(note(facts.adoption.revisionId !== null
          ? feedbackRevisionUndone(versionName(entry, facts.adoption.revisionId))
          : originalApplyBlock(entry.finding) === null ? FEEDBACK_ORIGINAL_UNDONE : FEEDBACK_PASSAGE_BLOCKED, 'adoption-undone', true));
      }
      // A later finding on a passage that adopted a 修正 has no adoption of its own, and still nothing more to send or apply.
      else if (entry.finding.status === 'pending' && originalApplyBlock(entry.finding) !== null) nodes.push(note(FEEDBACK_PASSAGE_BLOCKED, 'passage-blocked', true));
      else if (!facts.stale && !open(entry)) nodes.push(note(FEEDBACK_SETTLED, 'settled'));
      const compared = versions(entry);
      if (compared !== null) nodes.push(compared);
      if (entry.turns.length > 0) nodes.push(history(entry));
      else nodes.push(note(open(entry) ? FEEDBACK_EMPTY : FEEDBACK_EMPTY_SETTLED, 'empty'));
      if (facts.rememberUnavailable !== null && entry.turns.some((turn) => turn.answer !== null)) {
        // One sentence says why, beside the one control it explains.
        const row = el('div', 'finding-feedback-remember-off');
        const control = button('quiet finding-feedback-remember', FEEDBACK_REMEMBER, 'remember-off', () => undefined);
        control.dataset['findingFeedback'] = 'remember';
        control.disabled = true;
        const reasonId = `finding-feedback-reason-${++serial}`;
        const reason = el('span', 'finding-feedback-quiet', facts.rememberUnavailable);
        reason.id = reasonId;
        reason.dataset['findingFeedback'] = 'remember-reason';
        control.setAttribute('aria-describedby', reasonId);
        row.append(control, reason);
        nodes.push(row);
      }
    }
    const sending = entry.kept.sending;
    const composer = body.querySelector<HTMLElement>('.finding-feedback-composer');
    const canSend = entry.phase === 'ready' && open(entry);
    for (const child of Array.from(body.children)) if (child !== composer) child.remove();
    for (const node of nodes) body.insertBefore(node, composer);
    if (composer !== null) {
      composer.hidden = !canSend;
      field.readOnly = sending !== null;
      const about = composer.querySelector<HTMLElement>('[data-finding-feedback="about"]');
      if (about !== null) {
        about.textContent = feedbackAboutLine(versionName(entry, selectedOf(entry)));
        about.hidden = entry.revisions.length === 0;
      }
      const sendButton = composer.querySelector<HTMLButtonElement>('[data-finding-feedback="send"]');
      if (sendButton !== null) {
        if (sending !== null) sendButton.setAttribute('aria-disabled', 'true');
        else sendButton.removeAttribute('aria-disabled');
      }
      const status = composer.querySelector<HTMLElement>('[data-finding-feedback="status"]');
      if (status !== null) {
        const text = sending !== null ? FEEDBACK_WAITING : entry.notice?.text ?? '';
        // Said once when it changes: a live region rewritten with the same words is not heard again.
        if (status.textContent !== text) status.textContent = text;
        status.dataset['tone'] = sending !== null ? 'busy' : entry.notice?.tone ?? 'plain';
        status.hidden = text === '';
      }
    }
    if (!canSend && entry.notice !== null && entry.phase === 'ready') body.append(note(entry.notice.text, 'notice', entry.notice.tone === 'error'));
    const list = body.querySelector<HTMLElement>('.finding-feedback-history');
    // The record follows its newest entry only for a reader already at its end; one reading earlier entries stays there.
    if (list !== null) list.scrollTop = atEnd ? list.scrollHeight : scrolled;
    const usable = (node: HTMLElement | undefined): node is HTMLElement => node !== undefined &&
      !(node instanceof HTMLButtonElement && node.disabled) && !(composer !== null && composer.hidden && composer.contains(node));
    if (focusKey !== null) {
      const target = Array.from(body.querySelectorAll<HTMLElement>('[data-feedback-key]')).find((node) => node.dataset['feedbackKey'] === focusKey);
      // Focus stays on what the editor was using; when that is gone it rests on the region, never thrown to the page's top.
      (usable(target) ? target : root).focus({ preventScroll: true });
    }
    if (entry.arriving && entry.phase !== 'loading') {
      entry.arriving = false;
      // Their own press opened it, so focus goes to what they opened it for — unless they have since gone elsewhere.
      if (document.activeElement === entry.toggle) (canSend ? field : root).focus({ preventScroll: true });
    }
  }

  function build(key: string, reviewRunId: string, finding: FeedbackFinding): Entry {
    const kept = keptOf(key);
    const id = `finding-feedback-${++serial}`;
    const root = el('div', 'finding-feedback');
    root.id = id;
    root.dataset['findingFeedback'] = 'region';
    root.setAttribute('role', 'group');
    root.dataset['reviewField'] = 'feedback-region';
    root.tabIndex = -1;
    const title = el('p', 'finding-feedback-title', FEEDBACK_HEADING);
    title.id = `${id}-title`;
    root.setAttribute('aria-labelledby', title.id);
    const head = el('div', 'finding-feedback-head');
    const body = el('div', 'finding-feedback-body');
    const field = el('textarea', 'finding-feedback-field');
    field.rows = 2;
    field.maxLength = 2048;
    field.value = kept.draft;
    field.dataset['feedbackKey'] = 'field';
    field.dataset['reviewField'] = 'feedback-field';
    field.dataset['findingFeedback'] = 'field';
    const entry: Entry = { key, reviewRunId, kept, finding, toggle: null, root, body, field, phase: 'idle', read: 0, turns: [], revisions: [],
      facts: null, notice: null, remembering: false, applying: false, arriving: false, rove: null };
    // A reply still awaited from before this drawing of the destination: once it ends, the record says what became of it.
    if (kept.settled !== null) void kept.settled.then(() => { if (!destroyed) void load(entry); });
    const closeButton = button('quiet finding-feedback-close', FEEDBACK_CLOSE, 'close', () => close(entry));
    closeButton.dataset['findingFeedback'] = 'close';
    head.append(title, closeButton);
    const composer = el('div', 'finding-feedback-composer');
    const label = el('label', 'finding-feedback-label', FEEDBACK_COMPOSER_LABEL);
    field.id = `${id}-field`;
    label.htmlFor = field.id;
    const about = el('span', 'finding-feedback-quiet');
    about.dataset['findingFeedback'] = 'about';
    const hint = el('span', 'finding-feedback-quiet finding-feedback-hint', FEEDBACK_COMPOSER_HINT);
    hint.id = `${id}-hint`;
    field.setAttribute('aria-describedby', hint.id);
    const submit = (): void => send(entry, field.value, selectedOf(entry), true);
    const sendButton = button('secondary finding-feedback-send', FEEDBACK_SEND, 'send', () => {
      if (kept.sending !== null) return;
      // The words sent are the words kept: the field holds them, trimmed, until the record shows them received.
      field.value = field.value.trim();
      kept.draft = field.value;
      if (field.value === '') field.focus({ preventScroll: true });
      else submit();
    });
    sendButton.dataset['findingFeedback'] = 'send';
    field.addEventListener('input', () => {
      kept.draft = field.value;
      if (entry.notice !== null && kept.sending === null) { entry.notice = null; render(entry); }
    });
    field.addEventListener('keydown', (event) => {
      // Enter is a line of the editor's words, and an input method's own while it composes; only Ctrl+Enter sends.
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      sendButton.click();
    });
    const status = el('p', 'finding-feedback-status');
    status.dataset['findingFeedback'] = 'status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = true;
    const row = el('div', 'finding-feedback-send-row');
    row.append(about, hint, sendButton);
    composer.append(label, field, row, status);
    body.append(composer);
    root.append(head, body);
    root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      close(entry);
    });
    return entry;
  }

  function close(entry: Entry): void {
    const held = entry.root.contains(document.activeElement);
    entry.kept.open = false;
    render(entry);
    // Back to where the region was opened from, and only when focus was in it.
    if (held) entry.toggle?.focus({ preventScroll: true });
  }

  function toggle(entry: Entry): void {
    if (entry.kept.open) { close(entry); return; }
    entry.kept.open = true;
    entry.arriving = true;
    // What an earlier press was told belongs to that press: the region opens on the record as it now reads.
    if (entry.kept.sending === null) entry.notice = null;
    void load(entry);
  }

  return {
    attach(article, actions, reviewRunId, finding) {
      if (destroyed) return;
      const key = `${reviewRunId}/${finding.findingId}`;
      let entry = entries.get(key);
      if (entry === undefined) {
        entry = build(key, reviewRunId, finding);
        entries.set(key, entry);
      }
      const current = entry;
      const statusChanged = current.finding.status !== finding.status;
      current.finding = finding;
      const entryButton = el('button', 'quiet finding-feedback-toggle', finding.status === 'pending' && originalApplyBlock(finding) === null ? FEEDBACK_ENTRY : FEEDBACK_ENTRY_SETTLED);
      entryButton.type = 'button';
      entryButton.dataset['findingFeedback'] = 'toggle';
      entryButton.dataset['reviewField'] = 'feedback-toggle';
      entryButton.setAttribute('aria-controls', current.root.id);
      entryButton.setAttribute('aria-expanded', current.kept.open ? 'true' : 'false');
      entryButton.addEventListener('click', () => toggle(current));
      const hadToggleFocus = current.toggle !== null && document.activeElement === current.toggle;
      current.toggle = entryButton;
      actions.insertBefore(entryButton, actions.querySelector('.review-card-more'));
      // The card is drawn anew around a region that stays the same node: its words, caret and place in the record survive the move.
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && current.root.contains(active) ? active : null;
      const caret = inside === current.field ? [current.field.selectionStart, current.field.selectionEnd] as const : null;
      const list = current.root.querySelector<HTMLElement>('.finding-feedback-history');
      const scrolled = list?.scrollTop ?? 0;
      article.append(current.root);
      if (inside !== null || hadToggleFocus || scrolled > 0) queueMicrotask(() => {
        if (destroyed) return;
        if (list !== null && list.isConnected) list.scrollTop = scrolled;
        // Only when nothing else took focus meanwhile: a decided card hands it to the next pending one, which keeps it.
        const now = document.activeElement;
        if (now !== null && now !== document.body) return;
        const target = inside ?? entryButton;
        if (!target.isConnected) return;
        target.focus({ preventScroll: true });
        if (caret !== null && caret[0] !== null && caret[1] !== null) current.field.setSelectionRange(caret[0], caret[1]);
      });
      // An open region reads the record when it first joins a card, and again when the card's own state changed under it.
      if (current.kept.open && (current.phase === 'idle' || (statusChanged && current.phase === 'ready' && !current.applying))) void load(current);
      else render(current);
    },
    destroy() {
      destroyed = true;
      for (const entry of entries.values()) entry.root.remove();
      entries.clear();
    },
  };
}
