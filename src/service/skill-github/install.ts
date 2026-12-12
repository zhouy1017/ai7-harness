import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { assessSkillText, type SkillCompatibility, type SkillCompatibilityVerdict } from '../imported-skill-compatibility.js';
import type { ImportedSkillUpdates } from '../imported-skill-updates.js';
import { acquireSkillFiles, gitHubSkillLocator, isCodePath, type AcquiredSkillPackage, type ImportedSkills, type SkillSourceGap, type SkillStanding } from '../imported-skills.js';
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
  /** What the text leads to and the package lacks. The compatibility check cannot see these. */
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

const GRAVITY: readonly SkillCompatibilityVerdict[] = ['compatible', 'partial', 'needs-adaptation', 'missing-core', 'rejected'];
function verdictOf(compatibility: SkillCompatibility, gaps: readonly SkillSourceGap[]): SkillCompatibilityVerdict {
  const gap = gaps.some((entry) => entry.core && isCodePath(entry.path)) ? 'missing-core' : gaps.some((entry) => entry.core) ? 'needs-adaptation' : gaps.length > 0 ? 'partial' : 'compatible';
  return GRAVITY[Math.max(GRAVITY.indexOf(gap), GRAVITY.indexOf(compatibility.verdict))]!;
}

export class GitHubSkillInstaller {
  constructor(readonly reader: GitHubSkillReader, readonly skills: ImportedSkills, readonly updates: ImportedSkillUpdates) {}

  /** The Skills one address offers, at one exact commit. Nothing is chosen: an address with several is the editor's to pick from. */
  discover(url: string, signal?: AbortSignal): Promise<GitHubSkillResult<GitHubSkillCatalog>> {
    return discoverGitHubSkills(url, this.reader, signal);
  }

  async preview(catalog: GitHubSkillCatalog, directory: string, signal?: AbortSignal): Promise<GitHubSkillResult<{ preview: GitHubSkillPreview }>> {
    const fetched = await catalog.acquire(directory, signal);
    return fetched.status === 'ok' ? { status: 'ok', preview: this.#preview(catalog.url, this.#admit(fetched), fetched) } : fetched;
  }

  /** The fetched members under the admission every package has; their digest must come out as the one they were acquired with. */
  #admit({ source, members, gaps }: GitHubSkillPackage): AcquiredSkillPackage {
    return acquireSkillFiles({ source: gitHubSkillLocator(source), origin: { kind: 'github', ...source, gaps }, files: members });
  }

  #preview(url: string, acquired: AcquiredSkillPackage, { source, gaps }: GitHubSkillPackage): GitHubSkillPreview {
    const { name, license, notices } = acquired.conversion;
    const compatibility = assessSkillText(acquired.files);
    const standing = this.skills.standing(acquired);
    return {
      url, source, name, license, notices, files: acquired.files.map(({ path, bytes, sha256 }) => ({ path, bytes, sha256 })), compatibility, gaps,
      verdict: verdictOf(compatibility, gaps), installable: compatibility.verdict !== 'rejected' && !gaps.some((gap) => gap.core), standing,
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
    const fetched = await catalog.acquire(shown.source.directory, options.signal);
    if (fetched.status !== 'ok') return fetched;
    const acquired = this.#admit(fetched);
    return this.skills.transaction((): GitHubSkillConfirmation<T> => {
      const preview = this.#preview(catalog.url, acquired, fetched);
      if (!sameGitHubSkillSource(preview.source, shown.source) || preview.reviewDigest !== shown.reviewDigest) return { status: 'changed', preview };
      if (!preview.installable) return { status: 'not-installable', preview };
      const kept = this.#keep(acquired, preview.standing);
      return { status: 'kept', kept, within: options.within?.(kept) };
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
