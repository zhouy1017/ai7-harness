/**
 * Issue #1772 (K4c): the Skill library and the installation from GitHub, as one typed operation (`skillLibrary`) with an `action`.
 *
 * - The library page, the new-task card and the global agent's confirmation card all use it. History, checking a local file for an
 *   update, adopting or ignoring an update, the update rule and returning to an earlier version keep their existing operations.
 * - Everything a Skill says is upstream text: show it as text, never as markup, a link or an instruction. Every `message`, `question`,
 *   `label` and `limits` line is AI7's own Chinese sentence and can be shown as it is.
 * - Nothing here is chosen for the editor. A mode, a scope, the missing parts accepted and the Skills to install are always named by
 *   the command, and a confirmation names the exact thing that was shown (`reviewDigest`).
 */

import type { SkillWritingRequest, SkillWritingDisclosure, SkillWritingResult, SkillLabelResult } from './skill-writing.js';
import type { ImportedSkillUpdateFileReport } from './knowledge-base.js';

// ---- Use: the editor's opt-in to one exact version -----------------------------------------------------------------------------

export type SkillUseMode = 'automatic' | 'manual';
export type SkillUseScope = { readonly kind: 'all-books' } | { readonly kind: 'books'; readonly bookIds: readonly string[] };
/** `revision-changed` and `revalidation-required` are opt-ins the Skill has moved past: new tasks do not use them. */
export type SkillUseState = 'never' | 'active' | 'withdrawn' | 'revision-changed' | 'revalidation-required';
export interface SkillUseStatus {
  readonly skillId: string;
  readonly state: SkillUseState;
  readonly revisionId: string | null;
  readonly mode: SkillUseMode | null;
  readonly scope: SkillUseScope | null;
  readonly recordedAt: string | null;
}

/** Only `compatible` and `partial` may be opted in to; the other three name why not. */
export type SkillCompatibilityVerdict = 'compatible' | 'partial' | 'needs-adaptation' | 'missing-core' | 'rejected';
export interface SkillFindingView { readonly code: string; readonly subject: string; readonly message: string }
export interface SkillTextFileView { readonly path: string; readonly characters: number }
export interface SkillToolNeedView { readonly declared: string; readonly tool: 'webfetch' | 'websearch'; readonly required: boolean }
export interface SkillCompatibilityView {
  readonly verdict: SkillCompatibilityVerdict;
  /** 可以使用 / 可以使用一部分 / 需要改写后才能用 / 缺少必要内容 / 不能使用 */
  readonly label: string;
  /** The author asks that the Skill is used only when the editor names it: 自动使用 cannot be chosen. */
  readonly manualOnly: boolean;
  readonly instructionCharacters: number | null;
  readonly references: readonly SkillTextFileView[];
  readonly tools: readonly SkillToolNeedView[];
  /** Why it cannot be used; empty for `compatible` and `partial`. */
  readonly blocking: readonly SkillFindingView[];
  /** What a usable Skill goes without. Opting in to a `partial` one sends every `message` here back as `acceptedOmissions`. */
  readonly omissions: readonly SkillFindingView[];
  /** Plain sentences on what the Skill cannot do in AI7, always in this order; the verdict does not change them. */
  readonly limits: readonly string[];
}

export type SkillOriginView =
  | { readonly kind: 'local'; readonly label: string }
  | { readonly kind: 'github'; readonly label: string; readonly repository: string; readonly directory: string; readonly commit: string; readonly url: string };

// ---- The library ---------------------------------------------------------------------------------------------------------------

/** `needs-review`: an opt-in the Skill has moved past, or an update waiting. `unusable`: the current version cannot be opted in to. */
export type SkillLibraryFilter = 'all' | 'in-use' | 'not-in-use' | 'needs-review' | 'unusable';
export type SkillCollection = 'all' | 'built-in' | 'local' | 'external';
export interface SkillLibraryEntry {
  readonly collection: 'local' | 'external';
  readonly createdAt: string;
  readonly revisionCreatedAt: string;
  readonly skillId: string;
  readonly revisionId: string;
  readonly name: string;
  readonly description: string;
  readonly origin: SkillOriginView;
  readonly verdict: SkillCompatibilityVerdict;
  readonly verdictLabel: string;
  readonly use: SkillUseStatus;
  readonly useLabel: string;
  readonly manualOnly: boolean;
  /** Update candidates that still fit the current version and wait for the editor. */
  readonly openUpdates: number;
}
export interface SkillLibraryPage {
  /** Library totals before search. All counts kept Skills only. Pending drafts have their own draft-list. */
  readonly counts: Readonly<Record<SkillCollection | 'pending', number>>;
  readonly skills: readonly SkillLibraryEntry[];
  /** Pass it back as `before` for the next page. */
  readonly nextBefore: string | null;
  /** Whether this AI7 can read GitHub now, and the sentence to show when it cannot. */
  readonly github: { readonly available: boolean; readonly message: string | null };
}

export interface SkillDetail extends SkillLibraryEntry {
  readonly ordinal: number;
  readonly compatibility: SkillCompatibilityView;
  readonly license: string | null;
  readonly notices: readonly string[];
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: number; readonly sha256: string; readonly readable: boolean }>;
  /** The titles behind `use.scope`, for the Books that still exist. */
  readonly scopeBooks: ReadonlyArray<{ readonly bookId: string; readonly title: string }>;
  /** The Books an earlier AI7 marked 已启用 for this version: a suggestion for the scope, never a permission. */
  readonly earlierBooks: ReadonlyArray<{ readonly bookId: string; readonly title: string }>;
  /** What `opt-in` sends back: it changes with the version, the check, the opt-in and every return to another version. */
  readonly reviewDigest: string;
}

// ---- Skills in one task --------------------------------------------------------------------------------------------------------

/**
 * The editor's own choice for one task, as `skills` of `launchBaselineAnalysis` and `launchReviewRun` (and of `previewTaskLaunch` for
 * them). `requestedSkillIds` are used whatever their mode, `excludedSkillIds` are not used although they are on automatic, and
 * everything named by neither follows its opt-in or the task's procedure. A requested Skill that cannot be used refuses the launch, and so
 * does one the procedure names; nothing is dropped unsaid.
 */
export interface TaskSkillChoices {
  readonly requestedSkillIds: readonly string[];
  readonly excludedSkillIds: readonly string[];
  /** Reference files of requested Skills to hand over as well, by the path `references` lists. */
  readonly references?: readonly { readonly skillId: string; readonly path: string }[] | undefined;
}
/**
 * One Skill the task's procedure names, as it stands for this launch. `unusable` refuses the launch with `code` and `message` until the
 * editor turns the Skill off for this task (`excludedSkillIds`) or, for `SKILL_MANUAL_ONLY`, names it (`requestedSkillIds`); both take the
 * `skillId` given here, whether or not `task-options` lists it. `updated`: the task uses another revision than the one the procedure saved.
 */
export interface TaskProcedureSkill {
  readonly skillId: string;
  readonly name: string;
  readonly state: 'usable' | 'excluded' | 'unusable';
  readonly updated: boolean;
  readonly code: string | null;
  readonly message: string | null;
}
/** `skills` of a launch preview: what this choice comes to under the exact plan shown. Present when `skills` was sent or a procedure names Skills. */
export interface TaskSkillsPreview {
  /** The launch would be refused with this code and sentence; null when it can start. */
  readonly problem: { readonly code: string; readonly message: string } | null;
  readonly tasks: ReadonlyArray<{
    /** The review category, or null for a task that is not a review. */
    readonly categoryId: string | null;
    readonly usable: boolean;
    readonly selected: ReadonlyArray<{ readonly skillId: string; readonly name: string; readonly requested: boolean; readonly references: readonly string[] }>;
    readonly characters: number;
    /** Every Skill the procedure of this part names, usable or not; absent when it names none. */
    readonly procedureSkills?: readonly TaskProcedureSkill[];
  }>;
  /** The most characters all selected Skills may take together, and the most Skills one task uses. */
  readonly limit: { readonly characters: number; readonly skills: number };
}
export interface TaskSkillOption {
  readonly skillId: string;
  readonly name: string;
  readonly description: string;
  readonly mode: SkillUseMode;
  readonly characters: number;
  readonly references: readonly SkillTextFileView[];
  readonly omissions: readonly string[];
  readonly tools: readonly SkillToolNeedView[];
}
export interface TaskSkillOptions {
  /**
   * False with the sentence to show when tasks of this kind cannot use Skills now; `skills` is then empty. A `message` beside true is a
   * limit to show with the choice, such as a category that takes none; whether this very launch takes them is the launch preview's answer.
   */
  readonly available: boolean;
  readonly message: string | null;
  /** The Skills opted in to for this Book, newest opt-in first, at most 64. */
  readonly skills: readonly TaskSkillOption[];
  readonly limit: TaskSkillsPreview['limit'];
}

// ---- Installing from GitHub ----------------------------------------------------------------------------------------------------

/** An address the editor spelled out. `ref` and `directory` narrow a repository; a commit is the full 40 characters. */
export interface GitHubSkillAddress {
  readonly repository: string;
  readonly ref?: { readonly kind: 'tag' | 'branch' | 'commit'; readonly name: string };
  readonly directory?: string;
}
export interface GitHubSkillChoice {
  readonly directory: string;
  /** Upstream text, read from the SKILL.md at this commit. */
  readonly name: string;
  readonly description: string;
  /** What the editor wrote that this one matches. A hint for the ticks of the list; it installs nothing. */
  readonly suggested: boolean;
  readonly matched: readonly string[];
}
/** Why nothing came back, with the sentence to show. `unavailable`: this AI7 does not read GitHub (the automated checks). */
export interface GitHubSkillProblem {
  readonly status: 'unavailable' | 'busy' | 'unsupported' | 'ambiguous-ref' | 'not-found' | 'limit' | 'rate-limited' | 'cancelled' | 'error';
  readonly message: string;
  readonly path?: string;
}
export interface GitHubSkillsFound {
  readonly status: 'found';
  /** Names this exact reading in `github-preview`. Held in memory only: after a restart the address is read again. */
  readonly findId: string;
  readonly repository: string;
  readonly commit: string;
  readonly url: string;
  readonly skills: readonly GitHubSkillChoice[];
  /** To ask the editor when the words do not settle which ones; null when they do. The editor may tick others either way. */
  readonly question: string | null;
  /** What the words say of the use. A suggestion for the form; `bookTitles` are words to look up, not chosen Books. */
  readonly suggestedUse: { readonly mode: SkillUseMode | null; readonly scope: 'all-books' | 'books' | null; readonly bookTitles: readonly string[] };
  /** What was asked for and is not part of an installation, such as a translation or a rewrite. */
  readonly notes: readonly string[];
}
/** The words name no single address. Nothing was read from GitHub. */
export interface GitHubSkillClarification { readonly status: 'clarify'; readonly question: string }

/**
 * How the package stands to what AI7 keeps. `new`; `unchanged`: exactly the current version; `update`: a version AI7 has not kept of a
 * Skill it has, which only waits beside it; `earlier`: an older version it has; `other-source`: the same bytes kept from elsewhere.
 */
export type GitHubSkillRelation = 'new' | 'unchanged' | 'earlier' | 'update' | 'other-source';
export interface GitHubSkillPreviewView {
  /** Names this preview in `github-install`, together with `reviewDigest`. Held in memory only. */
  readonly previewId: string;
  readonly reviewDigest: string;
  readonly name: string;
  readonly description: string;
  /** The exact bytes: `url` opens the directory at this commit. A commit named directly may come from a fork, which `originNote` says. */
  readonly source: { readonly repository: string; readonly directory: string; readonly commit: string; readonly digest: string; readonly url: string };
  readonly originNote: string | null;
  readonly license: string | null;
  readonly notices: readonly string[];
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: number; readonly sha256: string }>;
  readonly compatibility: SkillCompatibilityView;
  /** What the text leads to and was not in the package or not taken. Already counted in `compatibility`. */
  readonly gaps: ReadonlyArray<{ readonly path: string; readonly reason: 'missing' | 'not-acquired'; readonly neededBy: string; readonly core: boolean }>;
  readonly relation: GitHubSkillRelation;
  readonly relationLabel: string;
  readonly skillId: string | null;
  /** False with the reason in `message`. */
  readonly installable: boolean;
  /** Whether `use` may be sent with it: a new one, or the current version again, with a usable verdict. */
  readonly canOptIn: boolean;
  readonly message: string;
}
export interface GitHubSkillPreviews {
  readonly status: 'previewed';
  readonly previews: readonly GitHubSkillPreviewView[];
  /** Directories that could not be read, each with its reason; the others are still shown. */
  readonly failures: ReadonlyArray<GitHubSkillProblem & { readonly directory: string }>;
}
export interface GitHubSkillInstallItem {
  readonly previewId: string;
  readonly reviewDigest: string;
  /** null installs without using it. Otherwise the same confirmation as `opt-in`, applied together with the installation. */
  readonly use: { readonly mode: SkillUseMode; readonly scope: SkillUseScope; readonly acceptedOmissions: readonly string[] } | null;
}
export interface GitHubSkillInstalledItem {
  readonly previewId: string;
  readonly name: string;
  readonly skillId: string;
  readonly revisionId: string | null;
  /** `update-waiting`: kept beside the current version until adopted. `updated-by-rule`: the editor's own update rule adopted it. */
  readonly outcome: 'added' | 'already-kept' | 'update-waiting' | 'updated-by-rule';
  readonly candidateId: string | null;
  readonly use: SkillUseStatus;
  readonly message: string;
}
/** All of the items, or none: any change or failure leaves the library exactly as it was. */
export type GitHubSkillInstallation =
  | { readonly status: 'installed'; readonly items: readonly GitHubSkillInstalledItem[] }
  /** What was shown no longer holds. `previews` are fresh and can be confirmed; nothing was written. */
  | { readonly status: 'changed'; readonly message: string; readonly previews: readonly GitHubSkillPreviewView[] };

// ---- The operation -------------------------------------------------------------------------------------------------------------

/**
 * Each action with what it takes and answers. A refusal of the library itself (a stale `reviewDigest`, an unknown Book, a missing
 * confirmation) is a thrown service error with a code and a Chinese sentence, as everywhere. GitHub's own answers are results.
 *
 * The `github-*` actions take a fresh `workId` made by the caller; `cancel` with it stops that one at any time, before anything is
 * written. Only one of them runs at a time (`busy`).
 */
type SkillAttempt = { readonly usage?: import('./model-roles.js').ModelTextAttemptProvenance['usage'] };
export interface SkillLibraryActions extends SkillManagementActions {
  'writing-preview': { input: { readonly request: SkillWritingRequest }; output: SkillWritingDisclosure & { readonly reviewDigest: string } };
  writing: { input: { readonly workId: string; readonly reviewDigest: string; readonly request: SkillWritingRequest }; output: SkillWritingResult & SkillAttempt };
  'translate-labels': { input: { readonly workId: string; readonly items: ReadonlyArray<Pick<GitHubSkillInstallItem, 'previewId' | 'reviewDigest'>> }; output: SkillLabelResult & SkillAttempt };
  export: {
    input: { readonly skillId: string; readonly revisionId: string; readonly reviewDigest: string };
    output: { readonly status: 'saved' | 'cancelled' };
  };
  list: { input: { readonly collection?: SkillCollection; readonly filter?: SkillLibraryFilter; readonly query?: string; readonly bookId?: string; readonly before?: string }; output: SkillLibraryPage };
  inspect: { input: { readonly skillId: string }; output: SkillDetail };
  /** One text file of the current version, for reading only. */
  read: { input: { readonly skillId: string; readonly path: string }; output: { readonly path: string; readonly text: string } };
  'opt-in': {
    input: { readonly skillId: string; readonly revisionId: string; readonly reviewDigest: string; readonly mode: SkillUseMode; readonly scope: SkillUseScope; readonly acceptedOmissions: readonly string[] };
    output: SkillDetail;
  };
  /** 停用: at once, also for a task that is running. */
  withdraw: { input: { readonly skillId: string }; output: SkillDetail };
  'task-options': {
    input: { readonly bookId: string; readonly task: { readonly kind: 'baseline-analysis' } | { readonly kind: 'review'; readonly categoryIds: readonly string[] } };
    output: TaskSkillOptions;
  };
  /** `text` is what the editor wrote, address included; `address` is one they spelled out, with `text` then only the intent. */
  'github-find': { input: { readonly workId: string; readonly text?: string; readonly address?: GitHubSkillAddress }; output: GitHubSkillsFound | GitHubSkillClarification | GitHubSkillProblem };
  'github-preview': { input: { readonly workId: string; readonly findId: string; readonly directories: readonly string[] }; output: GitHubSkillPreviews | GitHubSkillProblem };
  /** 检查更新 for a Skill from GitHub: its directory on the default branch now, as a preview to confirm with `github-install`. */
  'github-check-update': { input: { readonly workId: string; readonly skillId: string }; output: GitHubSkillPreviews | GitHubSkillProblem };
  'github-install': { input: { readonly workId: string; readonly items: readonly GitHubSkillInstallItem[] }; output: GitHubSkillInstallation | GitHubSkillProblem };
  cancel: { input: { readonly workId: string }; output: { readonly cancelled: boolean } };
}
export type SkillLibraryAction = keyof SkillLibraryActions;
export type SkillLibraryCommand<A extends SkillLibraryAction = SkillLibraryAction> = { [K in A]: { readonly action: K } & SkillLibraryActions[K]['input'] }[A];
export interface SkillLibraryRendererApi {
  skillLibrary<A extends SkillLibraryAction>(command: SkillLibraryCommand<A>): Promise<SkillLibraryActions[A]['output']>;
}

/**
 * Between main and the service only: reading GitHub does not hold the service's request lane, so a `github-*` action answers
 * `working` and main asks again with `github-wait` until it has the output the renderer was promised.
 */
export interface SkillLibraryWorking { readonly status: 'working'; readonly workId: string }
export interface SkillLibraryServiceOperations {
  skillLibrary: {
    input: SkillLibraryCommand | { readonly action: 'github-wait'; readonly workId: string };
    output: SkillLibraryActions[Exclude<SkillLibraryAction, 'export'>]['output'] | SkillLibraryWorking | { readonly archiveBase64: string };
  };
}

export interface SkillDraftKey { readonly draftId: string; readonly version: number }
export interface SkillDraftSource { readonly kind: 'copy' | 'edit'; readonly revisionId: string }
/**
 * A draft background learning proposed from stable House experience: how many experiences and which version of each, never which ones,
 * their Books or their evidence. `source` says whether it would change a kept Skill (`edit`) or add one (null).
 */
export interface SkillDraftLearning {
  readonly origin: string;
  readonly count: number;
  readonly versions: readonly number[];
  /** False with the reason in `message`: it can still be read, changed and discarded, and is never saved. */
  readonly eligible: boolean;
  readonly message: string | null;
}
export interface SkillDraftSummary extends SkillDraftKey {
  readonly source: SkillDraftSource | null;
  /** null for a draft the editor began. Every later version of a learned draft keeps it. */
  readonly learned: SkillDraftLearning | null;
  readonly name: string;
  readonly description: string;
  readonly recordedAt: string;
  readonly change: 'create' | 'copy' | 'edit' | 'translate' | 'revise' | 'restore';
  readonly restoredFrom: number | null;
}
export type SkillTextEntries = readonly { readonly path: string; readonly text: string }[];
export interface SkillDraftView extends SkillDraftSummary { readonly entries: SkillTextEntries }
export type SkillDraftGrant = GitHubSkillInstallItem['use'];
export interface SkillDraftReview {
  readonly draft: SkillDraftView;
  readonly base: SkillTextEntries | null;
  readonly origin: SkillOriginView | null;
  readonly current: SkillUseStatus | null;
  readonly compatibility: SkillCompatibilityView;
  readonly changes: readonly ImportedSkillUpdateFileReport[];
  readonly grant: SkillDraftGrant;
  readonly reviewDigest: string;
}
export interface SkillUpdateReview {
  readonly skillId: string;
  readonly revisionId: string;
  readonly original: SkillTextEntries;
  readonly local: SkillTextEntries;
  readonly upstream: SkillTextEntries;
  readonly changes: readonly ImportedSkillUpdateFileReport[];
  readonly conflicts: readonly string[];
  readonly acceptItems: readonly string[];
  readonly reviewDigest: string;
}
export interface SkillRetirementReview {
  readonly revisionId: string;
  readonly use: SkillUseStatus;
  readonly activeRule: boolean;
  readonly drafts: readonly SkillDraftKey[];
  readonly reviewDigest: string;
}
export interface SkillReviewRequired { readonly status: 'review-required'; readonly message: string }
type Reviewed<T> = T | SkillReviewRequired;
type DraftReviewInput = SkillDraftKey & { readonly grant: SkillDraftGrant };
export interface SkillManagementActions {
  'draft-list': { input: { readonly query?: string }; output: { readonly drafts: readonly SkillDraftSummary[] } };
  'draft-start': { input: { readonly entries: SkillTextEntries } | { readonly source: SkillDraftSource }; output: SkillDraftView };
  'draft-view': { input: SkillDraftKey; output: SkillDraftView };
  'draft-compare': { input: SkillDraftKey & { readonly earlierVersion: number }; output: { readonly changes: readonly ImportedSkillUpdateFileReport[] } };
  'draft-revise': { input: SkillDraftKey & { readonly change: 'revise' | 'translate'; readonly entries: SkillTextEntries }; output: SkillDraftView };
  'draft-restore': { input: SkillDraftKey & { readonly earlierVersion: number }; output: SkillDraftView };
  'draft-discard': { input: SkillDraftKey; output: { readonly discarded: true } };
  'draft-preview': { input: DraftReviewInput; output: Reviewed<SkillDraftReview> };
  'draft-confirm': { input: DraftReviewInput & { readonly reviewDigest: string }; output: Reviewed<{ readonly status: 'confirmed'; readonly skillId: string; readonly revisionId: string; readonly ordinal: number; readonly use: SkillUseStatus }> };
  'update-preview': { input: { readonly candidateId: string }; output: Reviewed<SkillUpdateReview> };
  'update-resolve': { input: { readonly candidateId: string; readonly reviewDigest: string; readonly acceptItems: readonly string[];
    readonly resolutions: readonly { readonly path: string; readonly choice: 'local' | 'upstream' }[] }; output: Reviewed<{ readonly status: 'adopted'; readonly revisionId: string }> };
  'retire-preview': { input: { readonly skillId: string }; output: SkillRetirementReview };
  'retire-confirm': { input: { readonly skillId: string; readonly reviewDigest: string }; output: Reviewed<{ readonly status: 'retired' }> };
}
