/**
 * Issue #1772 (K5d): writing, changing and translating a Skill in words, and the Chinese name shown for one that is not in Chinese.
 *
 * - One request is one act of the editor. It sends the editor's own words and the text of one Skill, named exactly, and nothing else:
 *   `SkillWritingDisclosure` states what, before anything is sent.
 * - An answer only ever becomes a further version of a draft. Nothing here saves a Skill, enables one, changes its Books or reads an
 *   address: `drafted` is followed by the existing `draft-preview` and `draft-confirm`, with the use the editor chooses there.
 * - Skill text and everything a model wrote (`question`, `reason`, `unfinished`, `nameZh`, `descriptionZh`) is shown as text, never as
 *   markup or a link. `message` and `notes` are AI7's own sentences, which may name a file or a field of the Skill.
 *
 * Types only: no operation of the renderer or the service carries them yet.
 */
import type { ImportedSkillUpdateFileReport } from './knowledge-base.js';
import type { GitHubSkillPreviewView, SkillCompatibilityView, SkillDraftKey, SkillDraftView, SkillReviewRequired } from './skill-library.js';

/** `edit` starts a draft of that Skill's next version, `copy` one of a new Skill of the editor's own. `revisionId` is the one shown. */
export type SkillWritingSource = { readonly kind: 'edit' | 'copy'; readonly revisionId: string };
export type SkillWritingDraft = { readonly kind: 'draft' } & SkillDraftKey;

export interface SkillWriteRequest {
  readonly task: 'write';
  readonly target: { readonly kind: 'new' } | SkillWritingSource | SkillWritingDraft;
  /** What the editor asks for, in their own words. */
  readonly intent: string;
  /** What a task using the Skill should hand back, and what it must keep to, when the editor says so apart from the request. */
  readonly output?: string;
  readonly constraints?: readonly string[];
  /** The question the previous answer asked and the request it was asked about, when `intent` answers it. */
  readonly answers?: { readonly intent: string; readonly question: string };
}
/**
 * The whole text, only when the editor asks for it: the description, the instructions and every Markdown or plain-text reference that
 * is not in Chinese yet, or just the files `paths` names. The name is the Skill's identifier and stays as it is.
 */
export interface SkillTranslateRequest {
  readonly task: 'translate';
  readonly target: SkillWritingSource | SkillWritingDraft;
  readonly paths?: readonly string[];
  /** How to translate, such as terms to keep. */
  readonly intent?: string;
}
export type SkillWritingRequest = SkillWriteRequest | SkillTranslateRequest;

export interface SkillWritingDisclosure {
  readonly task: SkillWritingRequest['task'];
  /** The Skill's own files whose text goes out, whole. Empty for a new Skill. */
  readonly files: ReadonlyArray<{ readonly path: string; readonly characters: number }>;
  /** All that goes out: the editor's words, the files and AI7's own findings about them. */
  readonly characters: number;
  /** Licences and notices: not sent, and kept as they are. */
  readonly kept: readonly string[];
  /** Files of the source that are not text AI7 uses: not sent, and not part of the draft. */
  readonly leftOut: readonly string[];
}

/**
 * A refusal before anything is sent is a thrown service error, as everywhere: `SKILL_DRAFT_STALE`, `SKILL_RETIRED`, `SKILL_PATH_INVALID`,
 * `SKILL_REQUEST_INVALID`, `SKILL_REQUEST_TOO_LARGE`, `SKILL_ALREADY_CHINESE`, and `SKILL_LEARNED_TEXT_WITHHELD` for text that came from
 * the editor's memories, which no request here sends.
 *
 * No draft was written for any status but `drafted`. No status is ever followed by another request of AI7's own. */
export type SkillWritingResult =
  | {
    readonly status: 'drafted';
    /** Pass its key on as the `draft` target of the next request, and to `draft-preview`. */
    readonly draft: SkillDraftView;
    readonly compatibility: SkillCompatibilityView;
    /** Against the text the request was about. `draft-preview` compares with the saved version, `draft-compare` with any earlier one. */
    readonly changes: readonly ImportedSkillUpdateFileReport[];
    /** What was asked for and is not done, in the model's or AI7's words. Not empty means the answer is partial. */
    readonly unfinished: readonly string[];
    /** What AI7 did not take from the answer, or put back, and why. */
    readonly notes: readonly string[];
  }
  /** Nothing in the text would change. */
  | { readonly status: 'unchanged'; readonly message: string; readonly unfinished: readonly string[]; readonly notes: readonly string[] }
  | { readonly status: 'question'; readonly question: string }
  | { readonly status: 'blocked'; readonly reason: string }
  /** The draft, the Skill or its current version moved on while the answer was on its way. */
  | SkillReviewRequired
  | { readonly status: 'cancelled'; readonly message: string }
  /** `outcomeUnknown`: the request may have been sent and counted. Only the editor can ask again. */
  | { readonly status: 'not-answered'; readonly outcomeUnknown: boolean; readonly message: string }
  | { readonly status: 'unusable-answer'; readonly message: string };

// ---- The Chinese name and description shown beside a package that is not in Chinese ------------------------------------------------

/** What a preview shows. Of its name and description only the one that is not in Chinese goes out, and nothing else of it. */
export type SkillLabelSubject = Pick<GitHubSkillPreviewView, 'previewId' | 'reviewDigest' | 'name' | 'description'>;
/**
 * Shown beside `name` and `description` and kept nowhere: the package is installed exactly as it was read, under its own name.
 * One that is in Chinese already is repeated here as it is. Null is one the answer did not give: show the original alone.
 */
export interface SkillLabelTranslation extends SkillLabelSubject { readonly nameZh: string | null; readonly descriptionZh: string | null }
export type SkillLabelResult =
  | { readonly status: 'translated'; readonly labels: readonly SkillLabelTranslation[] }
  | Extract<SkillWritingResult, { readonly status: 'cancelled' | 'not-answered' | 'unusable-answer' }>;

// ---- What the editor's words ask for -------------------------------------------------------------------------------------------

/** The existing operation that shows first what it would do. */
export type SkillHandoff = 'install' | 'check-update' | 'compare' | 'rollback' | 'use' | 'export' | 'retire';
export type SkillRequestRoute =
  | { readonly kind: 'write' | 'translate' }
  /** The same words go on to a preview the editor confirms; nothing is done yet. */
  | { readonly kind: 'handoff'; readonly to: SkillHandoff; readonly message: string }
  | { readonly kind: 'clarify'; readonly question: string };
