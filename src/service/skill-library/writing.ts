import type { SkillCompatibilityView } from '../../shared/protocol/skill-library.js';
import type { SkillWritingDisclosure, SkillWritingRequest, SkillWritingResult } from '../../shared/protocol/skill-writing.js';
import { sha256Hex } from '../analysis/canonical.js';
import { assessSkillText, HIDDEN } from '../imported-skill-compatibility.js';
import { ImportedSkillError, requireSkill } from '../imported-skills.js';
import { reconcileFiles } from '../imported-skill-updates.js';
import { entriesOf, isSkillText, textPackage, type SkillAuthoring, type SkillDraft, type SkillTextEntry } from '../skill-authoring.js';
import { view } from './management.js';
import { compatibilityView } from './views.js';
import { readSkillWritingAnswer, SKILL_WRITING_CONTRACTS, skillWritingMessage, type SkillRequestContract } from './writing-contract.js';
import { namedPaths, newSkillEntries, SkillTextBase, type SkillTextProposal } from './writing-proposal.js';

/** One request ready to send, and the only message it may send. The caller owns the recipient, the policy, the permit and the usage. */
export interface PreparedSkillWriting extends SkillRequestContract {
  readonly message: string;
  readonly messageDigest: string;
  readonly disclosure: SkillWritingDisclosure;
}
/** What the sender brings back; a Fast Interaction Role answer is one as it is. */
export type SkillModelAnswer =
  | { readonly kind: 'answered'; readonly text: string }
  | { readonly kind: 'failed'; readonly message: string; readonly outcomeUnknown: boolean };

/** What an answer may be laid over: the text as it was sent, and where it came from. */
interface Pin {
  readonly request: SkillWritingRequest;
  readonly base: SkillTextBase | null;
  readonly asked: ReadonlySet<string> | null;
  /** How many versions the Skill had been put on, for an `edit` started from the library. */
  readonly selection: number | null;
}

const LIMIT = { intent: 4000, output: 1000, constraint: 500, constraints: 12, question: 500 } as const;
const MOVED = new Set(['SKILL_DRAFT_STALE', 'SKILL_DRAFT_NOT_FOUND', 'SKILL_RETIRED', 'SKILL_LEARNED_TEXT_WITHHELD']);

function words(value: unknown, maximum: number): string {
  requireSkill(typeof value === 'string' && value.isWellFormed() && value.trim() !== '' && value.length <= maximum && !HIDDEN.test(value),
    'SKILL_REQUEST_INVALID', `请写明要求，每项最多 ${maximum} 字。`);
  return value.trim();
}
/** Chinese enough to be read as it is: more Chinese characters than words of another script, and no other East Asian one. */
export function readsAsChinese(text: string): boolean {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return false;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return han > 0 && han >= (text.match(/[\p{L}--\p{Script=Han}]+/gv)?.length ?? 0);
}

/** The outcome of an answer that brought no text to read, or null when there is some. Nothing here asks again. */
export function withoutAnswer(answer: SkillModelAnswer, signal: AbortSignal): Extract<SkillWritingResult, { readonly status: 'cancelled' | 'not-answered' }> | null {
  const unknown = answer.kind === 'failed' && answer.outcomeUnknown;
  if (signal.aborted) return { status: 'cancelled', message: unknown ? '已取消，没有改动任何内容。请求可能已经发出并计入用量。' : '已取消，没有改动任何内容。' };
  return answer.kind === 'answered' ? null : { status: 'not-answered', outcomeUnknown: unknown, message: answer.message };
}

/**
 * Issue #1772 (K5d): the editor's request to write, change or translate one Skill, before it is sent and once it is answered.
 *
 * `prepare` reads the exact text the request is about and builds its one message. It writes nothing and sends nothing. `settle` takes
 * what came back for that same request once, checks that the draft or the Skill still stands where it was read, and appends one version
 * to the pending draft through its owner. It has no way to save a Skill, to enable one or to send anything again.
 *
 * One instance belongs to one open library. A request is settled by the instance that prepared it, so nothing outlives a restart.
 */
export class SkillWriting {
  readonly #pending = new WeakMap<PreparedSkillWriting, Pin>();
  /** The library's own author, with whatever guards it has. This owner never opens one beside it. */
  constructor(readonly author: SkillAuthoring) {}

  prepare(request: SkillWritingRequest): PreparedSkillWriting {
    const { target } = request;
    const { entries, leftOut, selection } = this.#read(target);
    const base = entries === null ? null : new SkillTextBase(entries);
    const asked = request.task === 'translate' ? this.#asked(base!, request.paths) : null;
    const sent = asked ?? new Set(base === null ? [] : [base.skillPath, ...base.references.map(({ path }) => path)]);
    const said = request.intent === undefined && request.task === 'translate' ? {} : { intent: words(request.intent, LIMIT.intent) };
    const more = request.task === 'translate' ? {} : this.#more(request);
    const compatibility = base === null ? null : assessSkillText(textPackage(base.entries).files);
    const findings = compatibility === null ? [] : [...compatibility.blocking, ...compatibility.omissions].map(({ message }) => message);

    const contract = SKILL_WRITING_CONTRACTS[request.task];
    const message = skillWritingMessage(request.task, { ...said, ...more }, base?.material(request.task, sent) ?? null, findings);
    requireSkill(Buffer.byteLength(message) <= contract.budget.maxInputBytes, 'SKILL_REQUEST_TOO_LARGE', request.task === 'translate'
      ? '要翻译的文字太多。请先选其中几个文件。' : '这个技能的文字太多，一次改不完。请先删减参考文件。');
    const disclosure: SkillWritingDisclosure = {
      task: request.task, characters: [...message].length, kept: base?.kept ?? [], leftOut,
      files: (base?.entries ?? []).filter(({ path }) => sent.has(path)).map(({ path, text }) => ({ path, characters: [...text].length })),
    };
    const prepared: PreparedSkillWriting = Object.freeze({ ...contract, message, messageDigest: sha256Hex(message), disclosure });
    this.#pending.set(prepared, { request: structuredClone(request), base, asked, selection });
    return prepared;
  }

  #more({ output, constraints, answers }: Extract<SkillWritingRequest, { readonly task: 'write' }>): object {
    requireSkill((constraints?.length ?? 0) <= LIMIT.constraints, 'SKILL_REQUEST_INVALID', `限制最多 ${LIMIT.constraints} 条。`);
    return {
      ...(output === undefined ? {} : { output: words(output, LIMIT.output) }),
      ...(constraints === undefined ? {} : { constraints: constraints.map((item) => words(item, LIMIT.constraint)) }),
      ...(answers === undefined ? {} : { answers: { intent: words(answers.intent, LIMIT.intent), question: words(answers.question, LIMIT.question) } }),
    };
  }

  /** The text a request is about, as a draft can hold it. A script or picture of the source is named and left where it is. */
  #read(target: SkillWritingRequest['target']): { readonly entries: readonly SkillTextEntry[] | null; readonly leftOut: readonly string[]; readonly selection: number | null } {
    const { skills } = this.author;
    if (target.kind === 'new') return { entries: null, leftOut: [], selection: null };
    this.#requireOwnWords(target);
    if (target.kind === 'draft') return { entries: entriesOf(this.author.open(target).draft.files), leftOut: [], selection: null };
    const { skillId, revisionId, workingFiles } = skills.revision(target.revisionId);
    skills.requireLive(skillId);
    requireSkill(target.kind === 'copy' || skills.currentRevisionId(skillId) === revisionId, 'SKILL_DRAFT_STALE', '这个技能已换到另一个版本，请重新查看。');
    const entries = entriesOf(workingFiles.filter(isSkillText));
    textPackage(entries);
    return { entries, leftOut: workingFiles.filter((file) => !isSkillText(file)).map(({ path }) => path), selection: target.kind === 'edit' ? skills.selectionSequence(skillId) : null };
  }

  /**
   * Text that came from the editor's memories is not sent, wherever it stands now: a draft that names them, and every version or copy
   * made from one. A learning grant is no authority for it, and this owner has none to take; only an explicit one for exactly this
   * request could lift the refusal.
   */
  #requireOwnWords(target: Exclude<SkillWritingRequest['target'], { readonly kind: 'new' }>): void {
    const { author } = this;
    const seen = new Set<string>();
    const drafts = target.kind === 'draft' ? [author.open(target).draft] : [];
    const revisions = target.kind === 'draft' ? [] : [target.revisionId];
    while (drafts.length + revisions.length > 0) {
      const draft = drafts.pop();
      if (draft !== undefined) {
        requireSkill(draft.memories.length === 0, 'SKILL_LEARNED_TEXT_WITHHELD', '这份内容来自学习记录，现在不能交给模型改写或翻译。可以自己编辑。');
        if (draft.source !== null) revisions.push(draft.source.revisionId);
        continue;
      }
      const revisionId = revisions.pop()!;
      if (seen.has(revisionId)) continue;
      seen.add(revisionId);
      const { revision, draft: from } = author.provenance(revisionId);
      if (from !== null) drafts.push(from);
      if (revision.previousRevisionId !== null) revisions.push(revision.previousRevisionId);
    }
  }

  #asked(base: SkillTextBase, paths: readonly string[] | undefined): ReadonlySet<string> {
    if (paths !== undefined) {
      requireSkill(paths.length > 0, 'SKILL_PATH_INVALID', '请选择要翻译的文件。');
      return namedPaths(base, paths);
    }
    const { description } = assessSkillText(textPackage(base.entries).files);
    const foreign = base.references.filter(({ path, text }) => SkillTextBase.translatable(path) && !readsAsChinese(text)).map(({ path }) => path);
    if (!readsAsChinese(base.body) || !readsAsChinese(description)) foreign.unshift(base.skillPath);
    requireSkill(foreign.length > 0, 'SKILL_ALREADY_CHINESE', '这个技能的文字已经是中文。');
    return new Set(foreign);
  }

  /** Forget a request that will not be sent. */
  release(prepared: PreparedSkillWriting): void { this.#pending.delete(prepared); }

  settle(prepared: PreparedSkillWriting, answer: SkillModelAnswer, signal: AbortSignal): SkillWritingResult {
    const pin = this.#pending.get(prepared);
    requireSkill(pin !== undefined, 'SKILL_REQUEST_SETTLED', '这次回答已经处理过。');
    this.#pending.delete(prepared);
    const missing = withoutAnswer(answer, signal);
    if (missing !== null || answer.kind !== 'answered') return missing!;
    const read = readSkillWritingAnswer(answer.text);
    if (read === null) return { status: 'unusable-answer', message: '没有读到可用的内容，草稿没有改动。可以换个说法再试。' };
    if (read.status === 'question') return { status: 'question', question: read.question };
    if (read.status === 'blocked') return { status: 'blocked', reason: read.reason };
    try {
      const proposal = pin.base === null ? newSkillEntries(read) : pin.base.apply(read, pin.asked);
      const { unfinished } = proposal;
      const { leftOut } = prepared.disclosure;
      const notes = leftOut.length === 0 ? proposal.notes : [...proposal.notes, `原包里的这些文件不是文字资料，不在草稿里：${leftOut.join('、')}。`];
      const before = pin.base === null ? [] : textPackage(pin.base.entries).files;
      const changes = reconcileFiles(before, before, textPackage(proposal.entries).files);
      if (changes.every(({ change }) => change === 'unchanged')) return { status: 'unchanged', message: '没有需要改动的文字。', unfinished, notes };
      const draft = this.#append(pin, proposal);
      // The same reading `draft-preview` will show: what the source never had is counted in as well.
      return { status: 'drafted', draft: view(draft), compatibility: this.#assessed(draft), changes, unfinished, notes };
    } catch (error) {
      if (!(error instanceof ImportedSkillError)) throw error;
      if (MOVED.has(error.code)) return { status: 'review-required', message: '草稿或技能在等回答时有了变化，这次的回答没有写入。请查看最新内容后再提。' };
      if (['SKILL_TEXT_INVALID', 'SKILL_SIZE_INVALID', 'SKILL_PATH_INVALID', 'SKILL_NOT_A_PACKAGE'].includes(error.code)) return { status: 'unusable-answer', message: `草稿没有改动。${error.message}` };
      throw error;
    }
  }

  #assessed({ source, files }: SkillDraft): SkillCompatibilityView {
    const { skills } = this.author;
    return compatibilityView(assessSkillText(files, source?.kind === 'edit' ? skills.snapshot(skills.revision(source.revisionId).snapshotId).origin : null));
  }

  /** One version onto the pending draft, or a new draft whose first version is the source exactly as it was sent. */
  #append({ request, base, selection }: Pin, { entries }: SkillTextProposal): SkillDraft {
    const { author } = this;
    const { target } = request;
    const change = request.task === 'translate' ? 'translate' : 'revise';
    return author.skills.transaction(() => {
      if (target.kind === 'new') return author.start({ entries });
      this.#requireOwnWords(target);
      if (target.kind === 'draft') {
        author.open(target);
        return author.revise(target, change, entries);
      }
      const { kind, revisionId } = target;
      const { skillId } = author.skills.revision(revisionId);
      requireSkill(selection === null || author.skills.selectionSequence(skillId) === selection, 'SKILL_DRAFT_STALE', '这个技能已换到另一个版本，请重新查看。');
      return author.revise(author.start({ source: { kind, revisionId }, entries: base!.entries }), change, entries);
    });
  }
}
