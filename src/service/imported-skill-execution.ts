import type { DatabaseSync } from 'node:sqlite';
import type { ImportedSkillRevisionProjection, SkillUseMode, SkillUseScope, SkillUseStatus } from '../shared/protocol.js';
import { canonicalJson, canonicalRecord, isRecord, sha256Hex, UUID_PATTERN } from './analysis/canonical.js';
import {
  assessSkillText, SKILL_TEXT_CONTRACT, skillInstructions, skillReferenceText, type SkillCompatibility, type SkillTextFile, type SkillToolNeed,
} from './imported-skill-compatibility.js';
import { ImportedSkillError, isSkillFile, recordOf, requireSkill, textsOf, type ImportedSkills, type SkillOrigin, type Row } from './imported-skills.js';

/**
 * Issue #1772 (K0, K1): the editor's opt-in to use one exact revision of a Skill, and the loader that hands its text to an
 * authorized task.
 *
 * - An opt-in is its own record. What the earlier lifecycle kept (待验证 → 已安装 → 已启用) was decided when no Skill could run, so it
 *   is shown as a suggestion and never read as permission.
 * - An opt-in holds for the revision, the selection and the assessment the editor saw. An adopted update, a return to an earlier
 *   revision or a changed contract leaves it behind; nothing carries it over or brings it back.
 * - The loader returns text and nothing else. What it returns is untrusted reference material: it changes no instruction of the
 *   editor, no rule and no permission, and a scope of all Books opens no Book, manuscript, tool or network to a task.
 */
const EVENT = 'ai7.imported-skill-execution/1';
const MAX_SCOPE_BOOKS = 500;

export type { SkillUseMode, SkillUseScope, SkillUseState, SkillUseStatus } from '../shared/protocol.js';

export interface SkillUsePreview {
  readonly skillId: string;
  readonly revisionId: string;
  readonly ordinal: number;
  readonly origin: SkillOrigin | null;
  readonly compatibility: SkillCompatibility;
  readonly status: SkillUseStatus;
  /** The Books the earlier lifecycle marked 已启用 for this revision: a suggestion for the scope, never a permission. */
  readonly earlierBooks: readonly string[];
  readonly reviewDigest: string;
}

/** What one live, authorized task may use, as the owner of that task answers it at the moment of each call. */
export interface SkillTaskAuthority {
  readonly taskId: string;
  /** null for a task of no Book, which only a Skill for all Books is available to. */
  readonly bookId: string | null;
  /** The AI7 tools this task already has (`websearch`, `webfetch`); a Skill adds none. */
  readonly tools: readonly string[];
  /** The Skills the editor named for this task, and the ones the editor turned off for it. */
  readonly requestedSkillIds: readonly string[];
  readonly excludedSkillIds: readonly string[];
}
/** Answers null for a task that does not exist, is not authorized, or is over. */
export type SkillTaskResolver = (taskId: string) => SkillTaskAuthority | null;

/** The exact opt-in and content a task started with. It is a reference, not a permission: every load checks it again. */
export interface SkillPin {
  readonly taskId: string;
  readonly skillId: string;
  readonly revisionId: string;
  readonly workingSha256: string;
  readonly grantSequence: number;
  readonly assessmentSha256: string;
}

export type SkillDenialCode =
  | 'SKILL_TASK_NOT_AUTHORIZED' | 'SKILL_NOT_FOUND' | 'SKILL_NOT_OPTED_IN' | 'SKILL_WITHDRAWN' | 'SKILL_REVISION_CHANGED' | 'SKILL_REVALIDATION_REQUIRED'
  | 'SKILL_BOOK_NOT_SELECTED' | 'SKILL_MANUAL_ONLY' | 'SKILL_EXCLUDED' | 'SKILL_TOOL_UNAVAILABLE' | 'SKILL_PIN_INVALID'
  | 'SKILL_REFERENCE_NOT_FOUND' | 'SKILL_REFERENCE_NOT_DECLARED' | 'SKILL_REFERENCE_WITHHELD' | 'SKILL_TEXT_TOO_LONG';
export interface SkillDenial { readonly ok: false; readonly code: SkillDenialCode; readonly message: string }

export interface LoadedSkillText {
  readonly ok: true;
  readonly pin: SkillPin;
  readonly name: string;
  readonly file: SkillTextFile;
  readonly text: string;
  readonly trust: 'untrusted-reference';
}
export interface LoadedSkillInstructions extends LoadedSkillText {
  readonly references: readonly SkillTextFile[];
  /** What the Skill goes without here: the omissions the editor confirmed, and the optional tools this task does not have. */
  readonly omissions: readonly string[];
}

interface Grant {
  readonly acceptedOmissions: readonly string[] | null;
  readonly sequence: number; readonly revisionId: string; readonly selectionSequence: number; readonly mode: SkillUseMode;
  readonly scope: SkillUseScope; readonly assessmentSha256: string; readonly recordedAt: string;
}
type Event = { readonly action: 'grant'; readonly grant: Grant } | { readonly action: 'revoke'; readonly recordedAt: string; readonly revisionId: string };

const deny = (code: SkillDenialCode, message: string): SkillDenial => ({ ok: false, code, message });
const covers = (scope: SkillUseScope, bookId: string | null): boolean => scope.kind === 'all-books' || (bookId !== null && scope.bookIds.includes(bookId));
function confirms(grant: Grant, assessment: SkillCompatibility): boolean {
  return (assessment.verdict === 'compatible' || assessment.verdict === 'partial') && grant.assessmentSha256 === assessment.digest &&
    grant.acceptedOmissions !== null && canonicalJson([...grant.acceptedOmissions].sort()) === canonicalJson(assessment.omissions.map((item) => item.message).sort());
}
const WITHDRAWN = '这个 Skill 已停用。';

export class ImportedSkillExecution {
  constructor(readonly db: DatabaseSync, readonly skills: ImportedSkills, readonly resolveTask: SkillTaskResolver) {}

  #event(row: Row): Event {
    const record = recordOf(row);
    requireSkill(record.schema === EVENT && record.skillId === row.skill_id && record.sequence === row.sequence && record.revisionId === row.revision_id &&
      record.selectionSequence === row.selection_sequence && record.action === row.action, 'IMPORTED_SKILL_RECORD_INVALID', 'Skill 使用记录不一致。');
    const recordedAt = String(row.recorded_at);
    if (row.action === 'revoke') return { action: 'revoke', recordedAt, revisionId: String(row.revision_id) };
    const scope = record.scope;
    requireSkill(record.mode === row.mode && isRecord(scope) && scope.kind === row.scope && record.assessmentSha256 === row.assessment_sha256, 'IMPORTED_SKILL_RECORD_INVALID', 'Skill 使用记录不一致。');
    return { action: 'grant', grant: {
      sequence: Number(row.sequence), revisionId: String(row.revision_id), selectionSequence: Number(row.selection_sequence), mode: row.mode as SkillUseMode,
      scope: scope.kind === 'all-books' ? { kind: 'all-books' } : { kind: 'books', bookIds: textsOf(scope.bookIds) },
      assessmentSha256: String(row.assessment_sha256), recordedAt,
      acceptedOmissions: record.contract === SKILL_TEXT_CONTRACT && Array.isArray(record.acceptedOmissions) ? textsOf(record.acceptedOmissions) : null,
    } };
  }

  #latest(skillId: string): { readonly sequence: number; readonly event: Event | null } {
    const row = this.db.prepare('SELECT * FROM imported_skill_execution_events WHERE skill_id = ? ORDER BY sequence DESC LIMIT 1').get(skillId) as Row | undefined;
    return row === undefined ? { sequence: 0, event: null } : { sequence: Number(row.sequence), event: this.#event(row) };
  }

  #current(skillId: string): ImportedSkillRevisionProjection {
    requireSkill(typeof skillId === 'string' && UUID_PATTERN.test(skillId), 'IMPORTED_SKILL_INVALID', 'Skill 标识无效。');
    this.skills.requireLive(skillId);
    return this.skills.revision(this.skills.currentRevisionId(skillId));
  }

  #assess(revision: ImportedSkillRevisionProjection): SkillCompatibility {
    return assessSkillText(revision.workingFiles, this.skills.snapshot(revision.snapshotId).origin);
  }

  #status(current: ImportedSkillRevisionProjection, compatibility: SkillCompatibility): SkillUseStatus {
    const { skillId } = current;
    const { event } = this.#latest(skillId);
    if (event === null) return { skillId, state: 'never', revisionId: null, mode: null, scope: null, recordedAt: null };
    if (event.action === 'revoke') return { skillId, state: 'withdrawn', revisionId: event.revisionId, mode: null, scope: null, recordedAt: event.recordedAt };
    const { grant } = event;
    // The selection is compared as well as the revision: a Skill that left a revision and came back to it does not find its opt-in there.
    const state = grant.revisionId !== current.revisionId || grant.selectionSequence !== this.skills.selectionSequence(skillId) ? 'revision-changed'
      : !confirms(grant, compatibility) ? 'revalidation-required' : 'active';
    return { skillId, state, revisionId: grant.revisionId, mode: grant.mode, scope: grant.scope, recordedAt: grant.recordedAt };
  }

  /** How the current revision reads today, and where its opt-in stands. A read: validation here writes nothing and permits nothing. */
  preview(skillId: string): SkillUsePreview {
    const revision = this.#current(skillId);
    const compatibility = this.#assess(revision);
    return {
      skillId, revisionId: revision.revisionId, ordinal: revision.ordinal, compatibility, status: this.#status(revision, compatibility),
      origin: this.skills.snapshot(revision.snapshotId).origin, earlierBooks: revision.enabledBooks,
      reviewDigest: sha256Hex(canonicalJson({
        revisionId: revision.revisionId, workingSha256: revision.workingSha256, selectionSequence: this.skills.selectionSequence(skillId),
        eventSequence: this.#latest(skillId).sequence, assessmentSha256: compatibility.digest,
      })),
    };
  }

  #scope(scope: SkillUseScope): SkillUseScope {
    if (scope.kind === 'all-books') return { kind: 'all-books' };
    // A missing or empty list is a question for the editor; it never widens to all Books.
    requireSkill(scope.kind === 'books' && Array.isArray(scope.bookIds) && scope.bookIds.length > 0 && scope.bookIds.length <= MAX_SCOPE_BOOKS, 'SKILL_SCOPE_INVALID', '请选择这个 Skill 用于哪些图书。');
    const bookIds = [...new Set(scope.bookIds)].sort();
    const known = this.db.prepare('SELECT 1 FROM books WHERE book_id = ?');
    for (const bookId of bookIds) requireSkill(typeof bookId === 'string' && UUID_PATTERN.test(bookId) && known.get(bookId) !== undefined, 'BOOK_INVALID', '所选图书不存在。');
    return { kind: 'books', bookIds };
  }

  /**
   * The editor's confirmation of exactly what `preview` showed. A Skill that can be used only in part is opted in to by naming every
   * omission back, so no loss passes unseen. Changing the mode or the scope is the same act again; repeating it unchanged adds nothing.
   */
  optIn(input: {
    readonly skillId: string; readonly revisionId: string; readonly reviewDigest: string; readonly mode: SkillUseMode; readonly scope: SkillUseScope;
    readonly acceptedOmissions: readonly string[];
  }): SkillUseStatus {
    return this.skills.transaction(() => {
      const shown = this.preview(input.skillId);
      const { compatibility, status } = shown;
      requireSkill(shown.revisionId === input.revisionId, 'IMPORTED_SKILL_NOT_CURRENT', '这一修订不是当前修订，请重新查看。');
      requireSkill(input.mode === 'automatic' || input.mode === 'manual', 'SKILL_MODE_INVALID', '请选择自动使用或仅手动使用。');
      const scope = this.#scope(input.scope);
      requireSkill(compatibility.verdict === 'compatible' || compatibility.verdict === 'partial', 'SKILL_NOT_USABLE',
        `这个 Skill 不能启用：${compatibility.blocking.map((finding) => finding.message).join('；')}`);
      requireSkill(Array.isArray(input.acceptedOmissions) &&
        canonicalJson([...input.acceptedOmissions].sort()) === canonicalJson(compatibility.omissions.map((finding) => finding.message).sort()),
      'SKILL_OMISSIONS_UNCONFIRMED', '这个 Skill 只能使用一部分，请先逐项确认缺少的内容。');
      if (status.state === 'active' && status.mode === input.mode && canonicalJson(status.scope) === canonicalJson(scope)) return status;
      requireSkill(shown.reviewDigest === input.reviewDigest, 'IMPORTED_SKILL_PREVIEW_STALE', 'Skill 状态在你查看后有了变化，请重新查看。');
      requireSkill(input.mode === 'manual' || !compatibility.manualOnly, 'SKILL_MANUAL_ONLY', '作者要求这个 Skill 只在编辑指定时使用。');
      this.#append(input.skillId, shown.revisionId, 'grant', {
        mode: input.mode, scope, contract: SKILL_TEXT_CONTRACT, assessmentSha256: compatibility.digest, reviewDigest: shown.reviewDigest, acceptedOmissions: input.acceptedOmissions,
      });
      return this.preview(input.skillId).status;
    });
  }

  /** 停用: at once for every task, also one already running on an earlier revision. Without a standing opt-in there is nothing to withdraw. */
  withdraw(skillId: string): SkillUseStatus {
    return this.skills.transaction(() => {
      const current = this.#current(skillId);
      const { event } = this.#latest(skillId);
      if (event?.action === 'grant') this.#append(skillId, event.grant.revisionId, 'revoke', {});
      return this.#status(current, this.#assess(current));
    });
  }

  #append(skillId: string, revisionId: string, action: 'grant' | 'revoke', detail: { readonly mode?: SkillUseMode; readonly scope?: SkillUseScope; readonly assessmentSha256?: string } & Readonly<Record<string, unknown>>): void {
    const sequence = this.#latest(skillId).sequence + 1;
    const selectionSequence = this.skills.selectionSequence(skillId);
    const recordedAt = new Date().toISOString();
    const record = canonicalRecord({ schema: EVENT, skillId, sequence, revisionId, selectionSequence, action, ...detail, actor: '本机编辑', recordedAt });
    this.db.prepare('INSERT INTO imported_skill_execution_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(skillId, sequence, revisionId, selectionSequence, action, detail.mode ?? null, detail.scope?.kind ?? null, detail.assessmentSha256 ?? null, recordedAt, record.json, record.digest);
  }

  #task(taskId: string): SkillTaskAuthority | null {
    const task = typeof taskId === 'string' && taskId !== '' ? this.resolveTask(taskId) : null;
    return task !== null && task.taskId === taskId ? task : null;
  }

  /** What holds for a task whichever revision it is on: the editor's choices for this task, the mode, the scope and the required tools. */
  #refusal(task: SkillTaskAuthority, skillId: string, scope: SkillUseScope, mode: SkillUseMode, tools: readonly SkillToolNeed[]): SkillDenial | null {
    if (task.excludedSkillIds.includes(skillId)) return deny('SKILL_EXCLUDED', '编辑在这次任务里不使用这个 Skill。');
    if (!covers(scope, task.bookId)) return deny('SKILL_BOOK_NOT_SELECTED', '这个 Skill 没有为本书启用。');
    if (mode === 'manual' && !task.requestedSkillIds.includes(skillId)) return deny('SKILL_MANUAL_ONLY', '这个 Skill 只在编辑指定时使用。');
    const missing = tools.filter((need) => need.required && !task.tools.includes(need.tool));
    if (missing.length > 0) return deny('SKILL_TOOL_UNAVAILABLE', `这次任务没有这个 Skill 需要的工具：${missing.map((need) => need.declared).join('、')}`);
    return null;
  }

  /** Fixes the current opted-in revision for one task. The caller freezes the pin with the task; later updates do not move it. */
  pin(taskId: string, skillId: string): { readonly ok: true; readonly pin: SkillPin } | SkillDenial {
    const task = this.#task(taskId);
    if (task === null) return deny('SKILL_TASK_NOT_AUTHORIZED', '任务未获授权或已结束。');
    if (typeof skillId !== 'string' || !UUID_PATTERN.test(skillId) || this.db.prepare('SELECT 1 FROM imported_skills WHERE skill_id = ?').get(skillId) === undefined) return deny('SKILL_NOT_FOUND', '这个 Skill 不存在。');
    if (!this.skills.isLive(skillId)) return deny('SKILL_WITHDRAWN', WITHDRAWN);
    const revision = this.#current(skillId);
    const compatibility = this.#assess(revision);
    const { state } = this.#status(revision, compatibility);
    if (state === 'never') return deny('SKILL_NOT_OPTED_IN', '这个 Skill 还没有启用；以前登记的启用不算，请重新查看并确认。');
    if (state === 'withdrawn') return deny('SKILL_WITHDRAWN', WITHDRAWN);
    if (state === 'revision-changed') return deny('SKILL_REVISION_CHANGED', '这个 Skill 已换了修订，需要重新查看并启用。');
    if (state === 'revalidation-required') return deny('SKILL_REVALIDATION_REQUIRED', '检查规则已更新，需要重新查看并启用这个 Skill。');
    const { event } = this.#latest(skillId);
    if (event?.action !== 'grant') return deny('SKILL_NOT_OPTED_IN', WITHDRAWN);
    const { grant } = event;
    const refusal = this.#refusal(task, skillId, grant.scope, grant.mode, compatibility.tools);
    if (refusal !== null) return refusal;
    return { ok: true, pin: { taskId, skillId, revisionId: revision.revisionId, workingSha256: revision.workingSha256, grantSequence: grant.sequence, assessmentSha256: grant.assessmentSha256 } };
  }

  /**
   * A pin checked afresh: the task still stands, the opt-in it names exists and was never withdrawn since, the latest one still covers
   * the Book, and the pinned files read exactly as they did. An update adopted meanwhile does not end it; a withdrawal always does.
   */
  #open(pin: SkillPin): { readonly ok: true; readonly task: SkillTaskAuthority; readonly revision: ImportedSkillRevisionProjection; readonly compatibility: SkillCompatibility } | SkillDenial {
    const task = this.#task(pin.taskId);
    if (task === null) return deny('SKILL_TASK_NOT_AUTHORIZED', '任务未获授权或已结束。');
    const invalid = deny('SKILL_PIN_INVALID', '任务固定的 Skill 版本对不上记录。');
    if (!UUID_PATTERN.test(pin.skillId) || !Number.isSafeInteger(pin.grantSequence)) return invalid;
    if (!this.skills.isLive(pin.skillId)) return deny('SKILL_WITHDRAWN', WITHDRAWN);
    const rows = this.db.prepare('SELECT * FROM imported_skill_execution_events WHERE skill_id = ? AND sequence >= ? ORDER BY sequence').all(pin.skillId, pin.grantSequence) as Row[];
    const events = rows.map((row) => this.#event(row));
    const granted = events[0];
    if (granted?.action !== 'grant' || granted.grant.sequence !== pin.grantSequence || granted.grant.revisionId !== pin.revisionId || granted.grant.assessmentSha256 !== pin.assessmentSha256) return invalid;
    if (events.some((event) => event.action === 'revoke')) return deny('SKILL_WITHDRAWN', WITHDRAWN);
    if (events.some((event) => event.action === 'grant' && !covers(event.grant.scope, task.bookId))) return deny('SKILL_BOOK_NOT_SELECTED', '这个 Skill 已不再用于本书。');
    const revision = this.skills.revision(pin.revisionId);
    if (revision.skillId !== pin.skillId || revision.workingSha256 !== pin.workingSha256) return invalid;
    const compatibility = this.#assess(revision);
    if (!confirms(granted.grant, compatibility)) return deny('SKILL_REVALIDATION_REQUIRED', '检查规则已更新，需要重新查看并启用这个 Skill。');
    return this.#refusal(task, pin.skillId, granted.grant.scope, granted.grant.mode, compatibility.tools) ?? { ok: true, task, revision, compatibility };
  }

  /** Only discovery metadata from the exact revision, under the same authority as a read. */
  summary(pin: SkillPin) {
    const opened = this.#open(pin);
    if (!opened.ok) return opened;
    const { name, description, references } = opened.compatibility;
    return { ok: true, pin, name, description, references } as const;
  }

  #tooLong(file: SkillTextFile, maxCharacters: number | undefined): SkillDenial | null {
    return maxCharacters !== undefined && file.characters > maxCharacters
      ? deny('SKILL_TEXT_TOO_LONG', `${file.path} 有 ${file.characters} 字，超过这次还能放入的 ${maxCharacters} 字；没有截断使用。`) : null;
  }

  /** The pinned instructions in full, or why not. Text over the caller's remaining room is refused, never cut. */
  loadInstructions(pin: SkillPin, options: { readonly maxCharacters?: number } = {}): LoadedSkillInstructions | SkillDenial {
    const opened = this.#open(pin);
    if (!opened.ok) return opened;
    const { task, revision, compatibility } = opened;
    const file = compatibility.instructions;
    const source = revision.workingFiles.find(isSkillFile);
    if (file === null || source === undefined) throw new ImportedSkillError('IMPORTED_SKILL_RECORD_INVALID', 'Skill 使用记录不一致。');
    return this.#tooLong(file, options.maxCharacters) ?? {
      ok: true, pin, name: compatibility.name, file, text: skillInstructions(source), trust: 'untrusted-reference', references: compatibility.references,
      omissions: [...compatibility.omissions.map((finding) => finding.message),
        ...compatibility.tools.filter((need) => !task.tools.includes(need.tool)).map((need) => `这次任务没有这个工具：${need.declared}`)],
    };
  }

  /** One reference file the pinned instructions lead to, by its exact path inside the package as `references` lists it. */
  loadReference(pin: SkillPin, path: string, options: { readonly maxCharacters?: number } = {}): LoadedSkillText | SkillDenial {
    const opened = this.#open(pin);
    if (!opened.ok) return opened;
    const { revision, compatibility } = opened;
    const file = compatibility.references.find((reference) => reference.path === path);
    const source = file === undefined ? undefined : revision.workingFiles.find((candidate) => candidate.sha256 === file.sha256 && (candidate.path === path || candidate.path.endsWith(`/${path}`)));
    if (file === undefined || source === undefined) {
      if (compatibility.undeclared.includes(path)) return deny('SKILL_REFERENCE_NOT_DECLARED', 'Skill 的正文没有引用这个文件，不能读取。');
      const withheld = compatibility.omissions.find((finding) => finding.code === 'file-withheld' && (finding.subject === path || finding.subject.endsWith(`/${path}`)));
      return withheld === undefined ? deny('SKILL_REFERENCE_NOT_FOUND', '这个 Skill 里没有这个参考文件。') : deny('SKILL_REFERENCE_WITHHELD', withheld.message);
    }
    return this.#tooLong(file, options.maxCharacters) ?? { ok: true, pin, name: compatibility.name, file, text: skillReferenceText(source), trust: 'untrusted-reference' };
  }
}
