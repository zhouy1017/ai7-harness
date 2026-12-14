import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { assessSkillText, type SkillCompatibility, type SkillCompatibilityVerdict } from '../imported-skill-compatibility.js';
import type { ImportedSkillUpdates } from '../imported-skill-updates.js';
import { acquireSkillFiles, gitHubSkillLocator, type AcquiredSkillPackage, type ImportedSkills, type SkillSourceGap, type SkillStanding } from '../imported-skills.js';
import type { ImportedSkillUpdateCandidateProjection } from '../../shared/protocol.js';
import {
  discoverGitHubSkills, sameGitHubSkillSource, type GitHubSkillCatalog, type GitHubSkillFailure, type GitHubSkillPackage, type GitHubSkillReader, type GitHubSkillResult,
  type GitHubSkillSource,
} from './index.js';

/**
 * Issue #1772 (K4b): from a public GitHub address to an inert, kept Skill, in two acts of the editor.
 *
 * - `discover` and `preview` read and write nothing. A preview states the exact commit and bytes, what the package lacks, whether
 *   AI7 can use it as text, and how it stands to what is already kept.
 * - `confirm` resolves the address again and acquires the Skill again. Only the same commit, bytes, gaps and standing are kept;
 *   anything else comes back as a fresh preview with nothing written.
 * - Keeping permits nothing. It writes the source snapshot and a working revision, or an update candidate for a Skill this source
 *   already has. Enabling is the caller's own act, which `within` runs in the same transaction.
 */
export interface GitHubSkillPreview {
  readonly url: string;
  readonly source: GitHubSkillSource;
  readonly name: string;
  readonly license: string | null;
  readonly notices: readonly string[];
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: number; readonly sha256: string }>;
  readonly compatibility: SkillCompatibility;
  /** What the text leads to and the package lacks. Included in the compatibility assessment. */
  readonly gaps: readonly SkillSourceGap[];
  /** The compatibility verdict with the gaps counted in: what the editor is told, never better than `compatibility.verdict`. */
  readonly verdict: SkillCompatibilityVerdict;
  /** False for an unsafe package, and for one whose own SKILL.md relies on something that was not acquired. */
  readonly installable: boolean;
  readonly standing: SkillStanding;
  readonly reviewDigest: string;
}

export interface KeptGitHubSkill {
  /** The standing the editor confirmed. Only `new` and `update` wrote anything. */
  readonly standing: SkillStanding;
  readonly skillId: string;
  /** The revision holding these bytes; null while they are only an update candidate. For `earlier` it is not the current one. */
  readonly revisionId: string | null;
  readonly candidate: ImportedSkillUpdateCandidateProjection | null;
}
export type GitHubSkillConfirmation<T> =
  | { readonly status: 'kept'; readonly kept: KeptGitHubSkill; readonly within: T | undefined }
  | { readonly status: 'changed' | 'not-installable'; readonly preview: GitHubSkillPreview }
  | GitHubSkillFailure;

/** One directory as it was just read: the address it came from, the package and what it lacks. */
export interface ReadGitHubSkill { readonly url: string; readonly acquired: AcquiredSkillPackage; readonly fetched: GitHubSkillPackage }

export class GitHubSkillInstaller {
  constructor(readonly reader: GitHubSkillReader, readonly skills: ImportedSkills, readonly updates: ImportedSkillUpdates) {}

  /** The Skills one address offers, at one exact commit. Nothing is chosen: an address with several is the editor's to pick from. */
  discover(url: string, signal?: AbortSignal): Promise<GitHubSkillResult<GitHubSkillCatalog>> {
    return discoverGitHubSkills(url, this.reader, signal);
  }

  async preview(catalog: GitHubSkillCatalog, directory: string, signal?: AbortSignal): Promise<GitHubSkillResult<{ preview: GitHubSkillPreview }>> {
    const read = await this.read(catalog, directory, signal);
    return read.status === 'ok' ? { status: 'ok', preview: this.describe(read) } : read;
  }

  /** The network half of a preview and of a confirmation: one directory's exact bytes, admitted as every package is. It reads no record and keeps nothing. */
  async read(catalog: GitHubSkillCatalog, directory: string, signal?: AbortSignal): Promise<GitHubSkillResult<ReadGitHubSkill>> {
    const fetched = await catalog.acquire(directory, signal);
    return fetched.status === 'ok' ? { status: 'ok', url: catalog.url, acquired: this.#admit(fetched), fetched } : fetched;
  }

  /** The fetched members under the admission every package has; their digest must come out as the one they were acquired with. */
  #admit({ source, members, gaps }: GitHubSkillPackage): AcquiredSkillPackage {
    return acquireSkillFiles({ source: gitHubSkillLocator(source), origin: { kind: 'github', ...source, gaps }, files: members });
  }

  /** What those bytes are to the library now. A read. */
  describe({ url, acquired, fetched: { source, gaps } }: ReadGitHubSkill): GitHubSkillPreview {
    const { name, license, notices } = acquired.conversion;
    const compatibility = assessSkillText(acquired.files, acquired.origin);
    const standing = this.skills.standing(acquired);
    return {
      url, source, name, license, notices, files: acquired.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })), compatibility, gaps,
      verdict: compatibility.verdict, installable: compatibility.verdict !== 'rejected' && !gaps.some((gap) => gap.core), standing,
      reviewDigest: sha256Hex(canonicalJson({ source, gaps, assessment: compatibility.digest, standing })),
    };
  }

  /**
   * The editor's confirmation of exactly what `shown` states. `within` runs after keeping and before anything is committed, for the
   * opt-in of the caller; it must be synchronous, and an error from it takes back everything.
   */
  async confirm<T = undefined>(shown: Pick<GitHubSkillPreview, 'url' | 'source' | 'reviewDigest'>, options: {
    readonly signal?: AbortSignal; readonly within?: (kept: KeptGitHubSkill) => T;
  } = {}): Promise<GitHubSkillConfirmation<T>> {
    const catalog = await this.discover(shown.url, options.signal);
    if (catalog.status !== 'ok') return catalog;
    const read = await this.read(catalog, shown.source.directory, options.signal);
    return read.status === 'ok' ? this.settle(shown, read, options.within) : read;
  }

  /** The local half of a confirmation, over bytes just read again: synchronous, and one transaction that joins the caller's. */
  settle<T = undefined>(shown: Pick<GitHubSkillPreview, 'source' | 'reviewDigest'>, read: ReadGitHubSkill, within?: (kept: KeptGitHubSkill) => T): Exclude<GitHubSkillConfirmation<T>, GitHubSkillFailure> {
    return this.skills.transaction(() => {
      const preview = this.describe(read);
      if (!sameGitHubSkillSource(preview.source, shown.source) || preview.reviewDigest !== shown.reviewDigest) return { status: 'changed', preview };
      if (!preview.installable) return { status: 'not-installable', preview };
      const kept = this.#keep(read.acquired, preview.standing);
      return { status: 'kept', kept, within: within?.(kept) };
    });
  }

  #keep(acquired: AcquiredSkillPackage, standing: SkillStanding): KeptGitHubSkill {
    const { relation, skillId, revisionId } = standing;
    if (skillId === null) {
      const revision = this.skills.keep(acquired);
      return { standing, skillId: revision.skillId, revisionId: revision.revisionId, candidate: null };
    }
    // Bytes already kept are not kept twice, from whichever source: no new revision, selection, provenance or permission.
    if (relation !== 'update') return { standing, skillId, revisionId, candidate: null };
    const { candidate } = this.updates.keep(skillId, acquired, '');
    return { standing, skillId, revisionId: candidate?.adoptedRevisionId ?? null, candidate };
  }
}
