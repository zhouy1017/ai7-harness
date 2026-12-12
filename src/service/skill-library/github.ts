import { randomUUID } from 'node:crypto';
import type {
  GitHubSkillClarification, GitHubSkillInstallation, GitHubSkillInstalledItem, GitHubSkillPreviews, GitHubSkillPreviewView, GitHubSkillProblem, GitHubSkillsFound, SkillLibraryActions,
} from '../../shared/protocol/skill-library.js';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { ImportedSkillExecution } from '../imported-skill-execution.js';
import { ImportedSkillUpdates } from '../imported-skill-updates.js';
import { ImportedSkillError, requireSkill, type ImportedSkills } from '../imported-skills.js';
import type { GitHubSkillCatalog, GitHubSkillReader } from '../skill-github/index.js';
import { GitHubSkillInstaller, type GitHubSkillPreview, type ReadGitHubSkill } from '../skill-github/install.js';
import { readSkillIntent, readSkillRequest } from './github-request.js';
import { gitHubProblem, previewView, problemOf } from './views.js';

type Input<A extends keyof SkillLibraryActions> = Omit<SkillLibraryActions[A]['input'], 'workId'>;
interface Shown { readonly sourcePath: string; readonly contentSha256: string; readonly preview: GitHubSkillPreview; readonly view: GitHubSkillPreviewView }
/** Network first, records after: the function a step resolves to reads and writes the library, and its caller runs it where that is safe. */
export type GitHubStep<T> = Promise<() => T>;

const MAX_FOUND = 4;
const MAX_SHOWN = 48;
function remember<T>(entries: Map<string, T>, id: string, value: T, limit: number): void {
  entries.set(id, value);
  while (entries.size > limit) entries.delete(entries.keys().next().value!);
}

/**
 * Issue #1772 (K4c): installing from GitHub, for the library page and for the global agent alike.
 *
 * `find` and `preview` are all a conversation may reach: they read public files and write nothing. `install` takes the editor's own
 * confirmation of exact previews, reads every one of them again, and then keeps and opts in to all of them in one transaction or none.
 * What was found and shown lives in memory only, so nothing can be confirmed after a restart that was not shown again.
 */
export class GitHubSkillInstallations {
  readonly #found = new Map<string, GitHubSkillCatalog>();
  readonly #shown = new Map<string, Shown>();
  readonly #installer: GitHubSkillInstaller;
  readonly #use: ImportedSkillExecution;

  constructor(reader: GitHubSkillReader, skills: ImportedSkills) {
    this.#installer = new GitHubSkillInstaller(reader, skills, new ImportedSkillUpdates(skills.db, skills));
    this.#use = new ImportedSkillExecution(skills.db, skills, () => null);
  }

  async find(input: Input<'github-find'>, signal: AbortSignal): GitHubStep<GitHubSkillsFound | GitHubSkillClarification | GitHubSkillProblem> {
    const request = readSkillRequest(input);
    if (request.kind === 'clarify') return () => ({ status: 'clarify', question: request.question });
    // Only the address leaves this machine; the editor's words are matched here against what came back.
    const catalog = await this.#installer.discover(request.url, signal);
    if (catalog.status !== 'ok') return () => problemOf(catalog);
    const { repository, commit, skills } = catalog;
    const { directories, question, suggestedUse, notes } = readSkillIntent(request.intent, skills);
    return () => {
      const findId = randomUUID();
      remember(this.#found, findId, catalog, MAX_FOUND);
      return {
        status: 'found', findId, repository, commit, url: request.url, question, suggestedUse, notes,
        skills: skills.map(({ directory, name, description }) => ({ directory, name, description, suggested: directories.has(directory), matched: directories.get(directory) ?? [] })),
      };
    };
  }

  async preview(input: Input<'github-preview'>, signal: AbortSignal): GitHubStep<GitHubSkillPreviews | GitHubSkillProblem> {
    const catalog = this.#found.get(input.findId);
    requireSkill(catalog !== undefined, 'SKILL_GITHUB_READING_GONE', '请重新读取这个 GitHub 地址。');
    return this.#previews(catalog, [...new Set(input.directories)], signal);
  }

  /** A Skill's own directory on the default branch as it is now. Which branch it was first installed from is not recorded. */
  async checkUpdate(skillId: string, signal: AbortSignal): GitHubStep<GitHubSkillPreviews | GitHubSkillProblem> {
    const { skills } = this.#installer;
    skills.requireLive(skillId);
    const { origin } = skills.snapshot(skills.revision(skills.currentRevisionId(skillId)).snapshotId);
    requireSkill(origin !== null, 'SKILL_NOT_FROM_GITHUB', '这个 Skill 不是从 GitHub 安装的。请用文件检查更新。');
    const { repository, directory } = origin;
    const below = directory === '' ? '' : `/tree/HEAD/${directory.split('/').map(encodeURIComponent).join('/')}`;
    const catalog = await this.#installer.discover(`https://github.com/${repository}${below}`, signal);
    return catalog.status === 'ok' ? this.#previews(catalog, [directory], signal) : () => problemOf(catalog);
  }

  async #previews(catalog: GitHubSkillCatalog, directories: readonly string[], signal: AbortSignal): GitHubStep<GitHubSkillPreviews | GitHubSkillProblem> {
    const read: ReadGitHubSkill[] = [];
    const failures: GitHubSkillPreviews['failures'][number][] = [];
    for (const directory of directories) {
      try {
        const result = await this.#installer.read(catalog, directory, signal);
        if (result.status === 'ok') read.push(result);
        else if (result.status === 'cancelled' || result.status === 'rate-limited') return () => problemOf(result);
        else failures.push({ directory, ...problemOf(result) });
      } catch (error) {
        // A package the library does not admit, such as one that is too large: its own reason, beside the others.
        if (!(error instanceof ImportedSkillError)) throw error;
        failures.push({ directory, status: 'unsupported', message: error.message });
      }
    }
    return () => ({ status: 'previewed', previews: this.#show(read), failures });
  }

  #show(read: readonly ReadGitHubSkill[]): GitHubSkillPreviewView[] {
    const names = new Map<string, string>();
    return read.map((item) => {
      const preview = this.#installer.describe(item);
      const { digest } = preview.source;
      const twin = names.get(digest) ?? null;
      if (twin === null) names.set(digest, preview.name);
      const previewId = randomUUID();
      const view = previewView(preview, { previewId, twin, ...this.#standing(preview) });
      remember(this.#shown, previewId, { preview, view, sourcePath: item.acquired.sourcePath, contentSha256: item.acquired.contentSha256 }, MAX_SHOWN);
      return view;
    });
  }

  /** The installer's digest, with where the opt-in of the Skill it belongs to stands: a withdrawal meanwhile is a change too. */
  #standing({ reviewDigest, source, standing: { skillId, relation } }: GitHubSkillPreview): { readonly reviewDigest: string; readonly current: boolean } {
    const use = skillId === null ? null : this.#use.preview(skillId);
    const current = use !== null && relation === 'unchanged' && this.#installer.skills.revision(use.revisionId).workingSha256 === source.digest;
    return { current, reviewDigest: sha256Hex(canonicalJson({ installation: reviewDigest, use: use?.reviewDigest ?? null })) };
  }

  /** Recheck local placement and opt-in without reading GitHub again or retaining package bytes. */
  currentLabel(id: string, checkRevision: (revisionId: string) => void): GitHubSkillPreviewView | undefined {
    const shown = this.#shown.get(id);
    if (!shown) return undefined;
    const { preview, view } = shown;
    try {
      const standing = this.#installer.skills.standing(shown);
      if (canonicalJson(standing) !== canonicalJson(preview.standing) || this.#standing(preview).reviewDigest !== view.reviewDigest) return undefined;
      if (standing.revisionId) checkRevision(standing.revisionId);
      if (standing.skillId) checkRevision(this.#installer.skills.currentRevisionId(standing.skillId));
      return view;
    } catch (error) {
      if (error instanceof ImportedSkillError) return undefined;
      throw error;
    }
  }

  async install(input: Input<'github-install'>, signal: AbortSignal): GitHubStep<GitHubSkillInstallation | GitHubSkillProblem> {
    const chosen = input.items.map((item) => {
      const shown = this.#shown.get(item.previewId);
      requireSkill(shown !== undefined && shown.view.reviewDigest === item.reviewDigest, 'SKILL_GITHUB_PREVIEW_GONE', '请重新查看要安装的内容，再确认。');
      if (shown.view.skillId !== null) this.#installer.skills.requireLive(shown.view.skillId);
      const { name, installable, canOptIn, relation, message } = shown.view;
      requireSkill(installable, 'SKILL_NOT_INSTALLABLE', `「${name}」${message}`);
      requireSkill(item.use === null || canOptIn, 'SKILL_USE_NOT_OFFERED', relation === 'update'
        ? `「${name}」是已有 Skill 的另一个版本。请先采纳这个更新，再重新确认启用。` : `「${name}」现在不能启用；可以只安装。`);
      return { ...shown, use: item.use };
    });
    requireSkill(new Set(chosen.map(({ view }) => view.source.digest)).size === chosen.length, 'SKILL_INSTALL_REPEATED', '同样的内容选了两次，装一个就够了。');
    const read: ReadGitHubSkill[] = [];
    const catalogs = new Map<string, GitHubSkillCatalog>();
    for (const { preview: { url, source } } of chosen) {
      let catalog = catalogs.get(url);
      if (catalog === undefined) {
        const again = await this.#installer.discover(url, signal);
        if (again.status !== 'ok') return () => problemOf(again);
        catalog = again;
        catalogs.set(url, catalog);
      }
      const result = await this.#installer.read(catalog, source.directory, signal);
      if (result.status !== 'ok') return () => problemOf(result);
      read.push(result);
    }
    return () => signal.aborted ? gitHubProblem('cancelled') : this.#installer.skills.transaction((): GitHubSkillInstallation => {
      // All of them are compared before any is written, so a change in one leaves every other unwritten.
      const moved = chosen.some(({ view }, index) => this.#standing(this.#installer.describe(read[index]!)).reviewDigest !== view.reviewDigest);
      if (moved) return { status: 'changed', message: '内容或它在 AI7 里的状态在你查看后有了变化，没有安装。请重新查看后确认。', previews: this.#show(read) };
      const items = chosen.map(({ preview, view, use }, index) => this.#keep(preview, view, use, read[index]!));
      return { status: 'installed', items };
    });
  }

  #keep(preview: GitHubSkillPreview, { previewId, name }: GitHubSkillPreviewView, use: Input<'github-install'>['items'][number]['use'], read: ReadGitHubSkill): GitHubSkillInstalledItem {
    const settled = this.#installer.settle(preview, read);
    requireSkill(settled.status === 'kept', 'SKILL_GITHUB_PREVIEW_GONE', '请重新查看要安装的内容，再确认。');
    const { skillId, revisionId, candidate, standing } = settled.kept;
    if (use !== null) {
      const { reviewDigest, revisionId: current } = this.#use.preview(skillId);
      requireSkill(current === revisionId, 'SKILL_USE_NOT_OFFERED', `「${name}」现在不能启用；可以只安装。`);
      this.#use.optIn({ skillId, revisionId: current, reviewDigest, ...use });
    }
    const { status } = this.#use.preview(skillId);
    const outcome = candidate !== null ? candidate.status === 'adopted' ? 'updated-by-rule' : 'update-waiting' : standing.relation === 'new' ? 'added' : 'already-kept';
    return {
      previewId, name, skillId, revisionId, outcome, candidateId: candidate?.candidateId ?? null, use: status,
      message: outcome === 'update-waiting' ? '更新已取得，等你采纳。' : outcome === 'updated-by-rule' ? '已按你设的更新规则换到新版本，需要重新确认启用。'
        : status.state === 'active' ? '已安装并启用。' : outcome === 'added' ? '已安装，还没有启用。' : '已经是这个版本。',
    };
  }
}

/** What a conversation may be given of it. Confirming stays with the editor's own operation. */
export type GitHubSkillDiscovery = Pick<GitHubSkillInstallations, 'find' | 'preview'>;
