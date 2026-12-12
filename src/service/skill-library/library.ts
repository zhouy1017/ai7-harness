import type { DatabaseSync } from 'node:sqlite';
import type {
  SkillDetail, SkillLibraryActions, SkillLibraryEntry, SkillLibraryPage, SkillLibraryServiceOperations, TaskSkillChoices, TaskSkillOptions, TaskSkillsPreview,
} from '../../shared/protocol/skill-library.js';
import { BASELINE_ANALYSIS_KIND, reviewCategoryKindId, type ImportedSkillRevisionProjection } from '../../shared/protocol.js';
import type { LaunchBinding } from '../analysis/baseline-analysis-types.js';
import { previewLaunchSkills, TASK_SKILL_LIMIT, taskSkillsPermitted, type PlannedSkillTask } from '../analysis/task-skills.js';
import { ImportedSkillExecution, type SkillUsePreview } from '../imported-skill-execution.js';
import { zipSync } from 'fflate';
import { fixedArchiveTime } from '../../shared/archive-time.js';
import { SkillAuthoring, type SkillDraft } from '../skill-authoring.js';
import { SkillWriting } from './writing.js';
import { SkillModelWork } from './model-work.js';
import type { FastRoleExecutionOwner } from '../fast-role/fast-role-execution.js';
import { manageSkill } from './management.js';
import { CURRENT_SKILL_SQL, ImportedSkills, MAX_ARCHIVE_BYTES, requireSkill } from '../imported-skills.js';
import type { GitHubSkillReader } from '../skill-github/index.js';
import { GitHubSkillInstallations, type GitHubSkillDiscovery, type GitHubStep } from './github.js';
import { compatibilityView, gitHubProblem, needsReview, originView, usable, useLabel, verdictLabel } from './views.js';

type Operation = SkillLibraryServiceOperations['skillLibrary'];
type Output = Operation['output'];
export interface SkillLibraryHost {
  readonly authority: DatabaseSync;
  /** The store's boundary: open, and every refusal in the store's own error. */
  call<T>(operation: () => T): T;
  launch(): LaunchBinding;
  /** Throws unless the experiences and the learning permission behind this learned draft still hold. */
  requireMemories(draft: SkillDraft): void;
}
interface Work { readonly workId: string; readonly cancellation: AbortController; settle: (() => Output) | null }

// A local identity starts with a confirmed draft. Editing an external identity preserves its first revision.
const LOCAL_IDENTITY = `EXISTS (SELECT 1 FROM imported_skill_revisions v WHERE v.skill_id = imported_skills.skill_id
  AND v.ordinal = 1 AND json_type(v.canonical_json, '$.draftId') = 'text')`;

function libraryCounts(db: DatabaseSync): SkillLibraryPage['counts'] {
  const totals = db.prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE ${LOCAL_IDENTITY}) AS local
    FROM imported_skills WHERE ${CURRENT_SKILL_SQL}`).get()!;
  const pending = db.prepare(`SELECT count(*) AS n FROM imported_skill_drafts d WHERE state = 'pending'
    AND version = (SELECT max(version) FROM imported_skill_drafts WHERE draft_id = d.draft_id)`).get()!;
  const all = Number(totals.total);
  const local = Number(totals.local);
  return { all, local, external: all - local, 'built-in': 0, pending: Number(pending.n) };
}

const PAGE = 20;
/** One page looks at no more Skills than this before it answers with what it has and a place to go on from. */
const MAX_SCANNED = 200;
/** However many files a choice has: a reading that takes longer is cancelled, with nothing written. */
const WORK_DEADLINE_MS = 5 * 60_000;

/** Issue #1772 (K4c): the one owner behind `skillLibrary`. It composes the existing Skill owners and holds no permission of its own. */
export class SkillLibrary {
  readonly #host: SkillLibraryHost;
  #github: GitHubSkillInstallations | null = null;
  #work: Work | null = null;

  #writing: SkillWriting | undefined;
  readonly #models = new SkillModelWork();

  private get writing(): SkillWriting {
    return this.#writing ??= new SkillWriting(new SkillAuthoring(this.#host.authority, draft => this.#host.requireMemories(draft)));
  }

  connectModel(owner: FastRoleExecutionOwner): void { this.#models.owner = owner; }

  constructor(host: SkillLibraryHost) { this.#host = host; }

  /** Only a launch that can admit one host for one request hands a reader over; without one every GitHub action says so. */
  connect(reader: GitHubSkillReader): void { this.#github = new GitHubSkillInstallations(reader, new ImportedSkills(this.#host.authority)); }
  /** For a conversation: reading and showing only. null when this launch reads no GitHub. */
  get discovery(): GitHubSkillDiscovery | null { return this.#github; }
  stop(): void { this.#models.stop(); this.#work?.cancellation.abort(); this.#work = null; }

  run(command: Operation['input']): Output {
    return this.#host.call((): Output => {
      switch (command.action) {
        case 'writing-preview': return this.#models.preview(this.writing, command.request);
        case 'writing':
        case 'translate-labels':
          requireSkill(this.#work?.workId !== command.workId, 'SKILL_WORK_BUSY', '这次请求已经开始。');
          return this.#models.start(this.writing, this.#github, command);
        case 'list': return this.#list(command);
        case 'export': return this.#export(command);
        case 'inspect': return this.#detail(command.skillId);
        case 'read': return this.#read(command.skillId, command.path);
        case 'opt-in': this.#use().optIn(command); return this.#detail(command.skillId);
        case 'withdraw': this.#use().withdraw(command.skillId); return this.#detail(command.skillId);
        case 'task-options': return this.#taskOptions(command);
        case 'github-find': return this.#start(command.workId, (github, signal) => github.find(command, signal));
        case 'github-preview': return this.#start(command.workId, (github, signal) => github.preview(command, signal));
        case 'github-check-update': return this.#start(command.workId, (github, signal) => github.checkUpdate(command.skillId, signal));
        case 'github-install': return this.#start(command.workId, (github, signal) => github.install(command, signal));
        case 'github-wait': return this.#models.wait(command.workId) ?? this.#wait(command.workId);
        case 'cancel': return this.#models.cancel(command.workId) ?? this.#cancel(command.workId);
        default: return manageSkill(this.writing.author, command);
      }
    });
  }

  #use(): ImportedSkillExecution { return new ImportedSkillExecution(this.#host.authority, new ImportedSkills(this.#host.authority), () => null); }

  /**
   * Reading GitHub runs beside the request lane, or a cancellation could never be read. While it reads it touches no record: what it
   * found is turned into an answer, and an installation written, by the `github-wait` that collects it, in its own turn.
   */
  #start(workId: string, step: (github: GitHubSkillInstallations, signal: AbortSignal) => GitHubStep<Output>): Output {
    if (this.#models.has(workId)) return gitHubProblem('busy');
    if (this.#github === null) return gitHubProblem('unavailable');
    if (this.#work !== null && this.#work.settle === null) return gitHubProblem('busy');
    const work: Work = { workId, cancellation: new AbortController(), settle: null };
    this.#work = work;
    const deadline = setTimeout(() => work.cancellation.abort(), WORK_DEADLINE_MS);
    deadline.unref();
    void step(this.#github, work.cancellation.signal)
      .then((settle) => { work.settle = settle; }, (error: unknown) => { work.settle = () => { throw error; }; })
      .finally(() => clearTimeout(deadline));
    return { status: 'working', workId };
  }

  #wait(workId: string): Output {
    const work = this.#work;
    if (work?.workId !== workId) return gitHubProblem('cancelled');
    if (work.settle === null) return { status: 'working', workId };
    this.#work = null;
    return work.settle();
  }

  #cancel(workId: string): Output {
    if (this.#work?.workId !== workId) return { cancelled: false };
    this.#work.cancellation.abort(); this.#work = null;
    return { cancelled: true };
  }

  #openUpdates(skillId: string, revisionId: string): number {
    return Number(this.#host.authority.prepare(`SELECT count(*) AS n FROM imported_skill_update_candidates c WHERE c.sequence = 1 AND c.skill_id = ? AND c.base_revision_id = ?
      AND NOT EXISTS (SELECT 1 FROM imported_skill_update_candidates r WHERE r.candidate_id = c.candidate_id AND r.sequence = 2)`).get(skillId, revisionId)!.n);
  }

  #entry({ skillId, revisionId, compatibility, origin, status }: SkillUsePreview, revision: ImportedSkillRevisionProjection): SkillLibraryEntry {
    const identity = this.#host.authority.prepare(`SELECT created_at, ${LOCAL_IDENTITY} AS authored FROM imported_skills WHERE skill_id = ?`).get(skillId)!;
    const authored = identity.authored === 1;
    return {
      collection: authored ? 'local' : 'external', createdAt: String(identity.created_at), revisionCreatedAt: revision.createdAt,
      skillId, revisionId, name: revision.name, description: compatibility.description, origin: originView(origin, authored), verdict: compatibility.verdict,
      verdictLabel: verdictLabel(compatibility.verdict), use: status, useLabel: useLabel(status), manualOnly: compatibility.manualOnly, openUpdates: this.#openUpdates(skillId, revisionId),
    };
  }

  #list({ collection = 'all', filter = 'all', query = '', bookId, before }: SkillLibraryActions['list']['input']): SkillLibraryPage {
    const use = this.#use();
    const words = query.trim().toLowerCase();
    const matches = (entry: SkillLibraryEntry): boolean => {
      const { state, scope } = entry.use;
      return (collection === 'all' || collection === entry.collection) && (filter === 'all' || (filter === 'in-use' && state === 'active') || (filter === 'not-in-use' && state !== 'active') ||
          (filter === 'needs-review' && needsReview(entry)) || (filter === 'unusable' && !usable(entry.verdict))) &&
        `${entry.name} ${entry.description} ${entry.origin.label}`.toLowerCase().includes(words) &&
        (bookId === undefined || (state === 'active' && (scope?.kind === 'all-books' || scope?.bookIds.includes(bookId) === true)));
    };
    const skills: SkillLibraryEntry[] = [];
    let last = before ?? null;
    let more = false;
    const rows = this.#host.authority.prepare(`SELECT skill_id FROM imported_skills WHERE ${CURRENT_SKILL_SQL} AND (? IS NULL OR skill_id < ?) ORDER BY skill_id DESC LIMIT ?`).all(last, last, MAX_SCANNED + 1);
    for (const [index, row] of rows.entries()) {
      more = skills.length === PAGE || index === MAX_SCANNED;
      if (more) break;
      last = String(row.skill_id);
      const shown = use.preview(last);
      const entry = this.#entry(shown, use.skills.revision(shown.revisionId));
      if (matches(entry)) skills.push(entry);
    }
    const available = this.#github !== null;
    const counts = libraryCounts(this.#host.authority);
    return { counts, skills, nextBefore: more ? last : null, github: { available, message: available ? null : gitHubProblem('unavailable').message } };
  }

  #export({ skillId, revisionId, reviewDigest }: SkillLibraryActions['export']['input']) {
    const shown = this.#use().preview(skillId);
    requireSkill(shown.revisionId === revisionId && shown.reviewDigest === reviewDigest,
      'SKILL_EXPORT_STALE', '技能版本或权限已变更，请重新查看。');
    const entries = this.writing.author.exportEntries(revisionId);
    // Strip only the enclosing package directory. Never move a sibling into the Skill or silently lose a notice.
    const instruction = entries.find(({ path }) => path === 'SKILL.md' || path.endsWith('/SKILL.md'))!;
    const prefix = instruction.path.slice(0, -'SKILL.md'.length);
    const withheld = new Set(shown.compatibility.omissions.filter(item => item.code === 'file-withheld').map(item => item.subject));
    const members = entries.map(({ path, text }) => {
      requireSkill(path.startsWith(prefix) && !withheld.has(path), 'SKILL_EXPORT_INVALID', '包中有无法安全导出的文件，请先整理技能资料。');
      return [path.slice(prefix.length), Buffer.from(text)] as const;
    });
    const archive = zipSync(Object.fromEntries(members), { mtime: fixedArchiveTime() });
    requireSkill(archive.length <= MAX_ARCHIVE_BYTES, 'SKILL_SIZE_INVALID', '技能压缩包过大。');
    return { archiveBase64: Buffer.from(archive).toString('base64') };
  }

  #detail(skillId: string): SkillDetail {
    const use = this.#use();
    const shown = use.preview(skillId);
    const { compatibility, status } = shown;
    const revision = use.skills.revision(shown.revisionId);
    const texts = [...(compatibility.instructions === null ? [] : [compatibility.instructions.path]), ...compatibility.references.map(({ path }) => path), ...compatibility.undeclared];
    const readable = (path: string): boolean => revision.notices.includes(path) || texts.some((known) => path === known || path.endsWith(`/${known}`));
    const titled = (bookIds: readonly string[]) => bookIds.flatMap((bookId) => {
      const row = this.#host.authority.prepare('SELECT title FROM books WHERE book_id = ?').get(bookId);
      return row === undefined ? [] : [{ bookId, title: String(row.title) }];
    });
    return {
      ...this.#entry(shown, revision), ordinal: revision.ordinal, compatibility: compatibilityView(compatibility), license: revision.license, notices: revision.notices,
      files: revision.workingFiles.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256, readable: readable(path) })),
      scopeBooks: status.scope?.kind === 'books' ? titled(status.scope.bookIds) : [], earlierBooks: titled(shown.earlierBooks), reviewDigest: shown.reviewDigest,
    };
  }

  #read(skillId: string, path: string): { path: string; text: string } {
    const { revisionId, files } = this.#detail(skillId);
    const file = new ImportedSkills(this.#host.authority).revision(revisionId).workingFiles.find((candidate) => candidate.path === path);
    requireSkill(file !== undefined && files.some((candidate) => candidate.path === path && candidate.readable), 'SKILL_FILE_NOT_READABLE', '这个文件不能作为文字查看。');
    return { path, text: new TextDecoder('utf-8').decode(Buffer.from(file.base64, 'base64')) };
  }

  #taskOptions({ bookId, task }: SkillLibraryActions['task-options']['input']): TaskSkillOptions {
    const { authority } = this.#host;
    requireSkill(authority.prepare('SELECT 1 FROM books WHERE book_id = ?').get(bookId) !== undefined, 'BOOK_INVALID', '所选图书不存在。');
    const launch = this.#host.launch();
    const kinds = task.kind === 'baseline-analysis' ? [BASELINE_ANALYSIS_KIND] : task.categoryIds.map(reviewCategoryKindId);
    if (!kinds.some((kind) => taskSkillsPermitted(kind, launch.operationalScope, launch.policy))) {
      // An editor who has not set up a model service yet is told that, not that the task never could.
      const unconfigured = launch.operationalScope === 'ordinary-production' && launch.policy?.providerProcessing.bindingState === 'setup-required';
      return { available: false, message: unconfigured ? '还没有配置模型服务。在设置里配置后，读稿和审阅任务就可以使用 Skill。' : '这项任务不能使用 Skill。', skills: [], limit: TASK_SKILL_LIMIT };
    }
    const use = this.#use();
    const rows = authority.prepare(`SELECT skill_id FROM imported_skill_execution_events e WHERE action = 'grant' AND NOT EXISTS (SELECT 1 FROM imported_skill_retirements r WHERE r.skill_id = e.skill_id)
      AND sequence = (SELECT max(sequence) FROM imported_skill_execution_events WHERE skill_id = e.skill_id) ORDER BY recorded_at DESC, skill_id LIMIT 512`).all();
    const skills = rows.flatMap((row): TaskSkillOptions['skills'][number][] => {
      const { skillId, revisionId, status, compatibility } = use.preview(String(row.skill_id));
      const { state, mode, scope } = status;
      if (state !== 'active' || mode === null || scope === null || (scope.kind === 'books' && !scope.bookIds.includes(bookId))) return [];
      const { instructionCharacters, references, omissions, tools } = compatibilityView(compatibility);
      return [{ skillId, name: use.skills.revision(revisionId).name, description: compatibility.description, mode, characters: instructionCharacters ?? 0, references,
        omissions: omissions.map(({ message }) => message), tools }];
    });
    const fixtureChildren = launch.operationalScope === 'development-ci' && launch.policy?.providerProcessing.subAgents !== undefined &&
      kinds.some(kind => kind === reviewCategoryKindId('typos-and-usage'));
    const message = fixtureChildren ? '整书检查“错别字与规范用语”时不使用技能。其他已选类别可按预览使用。' : null;
    return { available: true, message, skills: skills.slice(0, 64), limit: TASK_SKILL_LIMIT };
  }

  /** The `skills` of a launch preview (`previewTaskLaunch`), over the plan it shows; nothing when no one names any. */
  previewTask(bookId: string, planned: readonly PlannedSkillTask[], launch: LaunchBinding, choices: TaskSkillChoices | undefined): TaskSkillsPreview | undefined {
    return previewLaunchSkills(this.#host.authority, bookId, planned, launch, choices);
  }
}
