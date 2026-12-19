/**
 * 首批内置内容 K01–K05 (Issue #1882): the records its consumers exchange. The service entry is
 * `src/service/editorial-content/service.ts`; nothing here writes a manuscript, sends a request or grants a permission.
 *
 * - 全面审阅 / 工作台: `EditorialContentView`, `EditorialContentPin`, `EditorialContentPinCheck`.
 * - 轻改: `MechanicalScan`, `MechanicalItem`, `MechanicalRecheck`.
 * - 通读: `ReadingMethod`, `KnowledgeTimeline`, `RevealJudgement`, `PremiseRecheck`, `WordingAndFact`.
 * - 整理交付: `DeliveryTemplate`, `DeliveryItemCheck`.
 */
export const EDITORIAL_CONTENT_GROUP_IDS = ['K01', 'K02', 'K03', 'K04', 'K05'] as const;
export type EditorialContentGroupId = typeof EDITORIAL_CONTENT_GROUP_IDS[number];

/** The brief's 语体尺度; `null` is 未定. `preserve` 原貌保留, `light` 轻度规范, `contemporary` 当代标准. */
export type EditorialRegister = 'preserve' | 'light' | 'contemporary';

export interface ContentRange { readonly blockId: string; readonly fromGrapheme: number; readonly toGrapheme: number }
export interface ContentAnchor extends ContentRange { readonly quote: string }

// ---- What is in force, and what is missing ----------------------------------------------------------------------------

export type ContentGapCode =
  | 'DESIGN_ONLY' | 'FILE_KIND_REFUSED' | 'FILE_MISSING' | 'FILE_UNDECLARED' | 'DIGEST_MISMATCH'
  | 'RIGHTS_MISSING' | 'SIGNATURE_MISSING' | 'ENGINE_INCOMPATIBLE' | 'CONTENT_INVALID' | 'REFERENCE_BROKEN'
  | 'DEPENDENCY_MISSING' | 'DEPENDENCY_VERSION' | 'DEPENDENCY_CYCLE'
  | 'DISABLED' | 'WITHDRAWN' | 'TABLE_MISSING' | 'TABLE_RIGHTS_MISSING' | 'TABLE_SOURCE_UNSTATED' | 'TERMS_MISSING';

/** One thing that keeps content from running. A check with a gap did not run; it is never a check without findings. */
export interface ContentGap {
  readonly code: ContentGapCode;
  readonly groupId: EditorialContentGroupId | null;
  readonly ruleId: string | null;
  readonly message: string;
}

/** `batch`: may enter a batch preview. `single`: one by one. `advisory`: shown, never a ready edit. `guard`: protects text. */
export type ContentRuleLimit = 'batch' | 'single' | 'advisory' | 'guard';

export interface ContentRuleView {
  /** House inspection only. Books without a choice for this rule, independent of the group switch. */
  readonly inheritingBookCount?: number;
  readonly ruleId: string; readonly version: number; readonly title: string; readonly limit: ContentRuleLimit;
  readonly enabled: boolean; readonly decidedBy: 'base' | 'house' | 'book';
  readonly applies: string; readonly exclusions: readonly string[];
}

export interface EditorialContentGroupView {
  /** House inspection only. Books without a choice for the whole group. */
  readonly inheritingBookCount?: number;
  readonly groupId: EditorialContentGroupId; readonly version: number; readonly title: string;
  readonly state: 'ready' | 'disabled' | 'withdrawn' | 'isolated';
  readonly digest: string;
  readonly files: readonly { readonly path: string; readonly digest: string }[];
  readonly requires: readonly { readonly groupId: EditorialContentGroupId; readonly version: number }[];
  readonly applicability: string; readonly exceptions: readonly string[];
  readonly rules: readonly ContentRuleView[];
  readonly gaps: readonly ContentGap[];
  /** A later version that was not taken, with the local choices it would disturb. */
  readonly update: { readonly version: number; readonly conflicts: readonly string[] } | null;
}

/** What is recorded, and what is not, about one existing table source. No record here clears a distribution. */
export interface ContentSourceRecord {
  readonly key: string; readonly title: string; readonly edition: string;
  readonly facts: readonly string[]; readonly gaps: readonly string[];
  readonly cleared: boolean;
}

export interface EditorialContentView {
  readonly language: 'zh-CN';
  readonly groups: readonly EditorialContentGroupView[];
  readonly sources: readonly ContentSourceRecord[];
  readonly distribution: { readonly cleared: false; readonly gaps: readonly string[] };
  /** The state a change must be based on. */
  readonly sequence: number;
}

/** The exact set one task uses, kept with the task. `digest` covers every other field. */
export interface EditorialContentPin {
  readonly schema: 'ai7.editorial-content.pin/1';
  readonly language: 'zh-CN';
  readonly groups: readonly { readonly groupId: EditorialContentGroupId; readonly version: number; readonly digest: string }[];
  readonly rulesOff: readonly string[];
  readonly gaps: readonly ContentGap[];
  readonly digest: string;
}

export interface EditorialContentPinCheck {
  readonly state: 'current' | 'changed';
  readonly changes: readonly {
    readonly groupId: EditorialContentGroupId;
    readonly code: 'WITHDRAWN' | 'VERSION_UNAVAILABLE' | 'VERSION_CHANGED' | 'CHOICES_CHANGED';
    /** Whether the kept results can still be checked again with the content that made them. */
    readonly recheckable: boolean;
    readonly message: string;
  }[];
}

// ---- K01 and K02 ------------------------------------------------------------------------------------------------------

/** A person confirmed for this Book. Equal names prove nothing, so an alias two people share identifies neither. */
export interface ConfirmedSpeaker { readonly name: string; readonly aliases: readonly string[] }

/**
 * An explicit 本书例外 or 作者风格禁区 the program can apply: at least one of `ruleId`, `literal` and `range`. One without any is
 * advice and is reported back as such. `speaker` limits it to that person's speech, `'narration'` to the text outside speech.
 */
export interface ContentException {
  readonly exceptionId: string;
  readonly ruleId: string | null; readonly literal: string | null; readonly range: ContentRange | null;
  readonly speaker: string | null | { readonly narration: true };
}

/** 本处保留 on one exact passage. It stands whether or not any content is enabled. */
export interface KeptPassage extends ContentAnchor { readonly decisionId: string }

/** A finding another check already shows at a place, so K02 does not show the same problem twice. */
export interface ExistingFinding extends ContentRange { readonly findingId: string; readonly ruleId: string }

export type SpeechAttribution =
  | { readonly state: 'narration' }
  | { readonly state: 'confirmed'; readonly speaker: string }
  | { readonly state: 'uncertain'; readonly reason: 'no-tag' | 'pronoun' | 'unknown-name' | 'several-names' };

/** What K01 says about changing one place. Only `preview` lets an unambiguous mechanical item into a batch. */
export interface ProtectionDecision {
  readonly action: 'preview' | 'suggest' | 'review' | 'keep' | 'clarify' | 'escalate';
  readonly because: 'kept-passage' | 'locked' | 'book-exception' | 'same-speaker' | 'speaker-mixed' | 'speaker-unknown'
    | 'register-unset' | 'register-preserve' | 'register-light' | 'register-contemporary';
  readonly message: string;
  readonly attribution: SpeechAttribution;
  /** Other places the same speaker writes it the same way. */
  readonly evidence: readonly ContentAnchor[];
}

export type MechanicalRuleId = 'PUNC-01' | 'SPACE-01' | 'FORM-01' | 'NUM-01';

export interface MechanicalItem {
  /** Covers the rule, its version, the place and the paragraph's exact text: any change of those makes another item. */
  readonly itemId: string;
  readonly ruleId: MechanicalRuleId; readonly ruleVersion: number;
  readonly anchor: ContentAnchor;
  /** The exact text that would stand there; null where the program proposes none. */
  readonly proposed: string | null;
  readonly handling: 'batch' | 'single' | 'advisory' | 'keep' | 'clarify' | 'escalate';
  readonly basis: string; readonly reason: string;
  readonly protection: ProtectionDecision;
  readonly alternatives: readonly { readonly form: string; readonly table: string; readonly edition: string; readonly condition: string | null }[];
  readonly peers: readonly ContentAnchor[];
  /** The finding an existing check already shows here. A list shows that one and adds this item's evidence to it. */
  readonly existingFindingId: string | null;
}

export type MechanicalExclusionReason =
  | 'longer-run' | 'quoted' | 'not-list-items' | 'repeated-words' | 'columns' | 'verse' | 'code-or-address' | 'not-body-text'
  | 'competing-finding' | 'ambiguous-term' | 'several-forms' | 'conditional-form' | 'confirmed-name' | 'not-one-series' | 'cited-work';

export interface MechanicalScan {
  readonly schema: 'ai7.editorial-content.mechanical/1';
  readonly pinDigest: string;
  readonly source: { readonly branchId: string; readonly digest: string; readonly paragraphs: number };
  readonly rules: readonly {
    readonly ruleId: MechanicalRuleId; readonly version: number;
    /** `not-run` always has a gap and never counts as a clean result. */
    readonly state: 'checked' | 'not-run'; readonly items: number; readonly gaps: readonly ContentGap[];
  }[];
  readonly items: readonly MechanicalItem[];
  /** Places a rule recognised and left alone. */
  readonly excluded: readonly (ContentRange & { readonly ruleId: MechanicalRuleId; readonly reason: MechanicalExclusionReason })[];
  /** Exceptions without a checkable condition, and kept passages whose text has since changed. */
  readonly unapplied: readonly { readonly id: string; readonly reason: 'advice-only' | 'text-changed' }[];
  readonly digest: string;
}

export interface MechanicalRecheck {
  /** `confirmed` only when every chosen item still stands exactly; one change returns the whole batch to preview. */
  readonly state: 'confirmed' | 'back-to-preview';
  readonly edits: readonly { readonly itemId: string; readonly anchor: ContentAnchor; readonly proposed: string; readonly ruleId: MechanicalRuleId; readonly ruleVersion: number }[];
  readonly changes: readonly {
    readonly itemId: string;
    readonly code: 'CONTENT_CHANGED' | 'ITEM_GONE' | 'NOT_FOR_BATCH' | 'RANGES_OVERLAP' | 'NOTHING_CHOSEN';
    readonly message: string;
  }[];
  readonly scanDigest: string;
}

// ---- K03 and K04 ------------------------------------------------------------------------------------------------------

/** A method text the read-through or a scan may carry. It grants no tool, scope, recipient or permission to edit. */
export interface ReadingMethod {
  readonly methodId: string; readonly groupId: EditorialContentGroupId; readonly version: number;
  readonly title: string; readonly steps: readonly string[]; readonly ruleIds: readonly string[];
}

export interface KnowledgeEntry {
  readonly entryId: string;
  /** What is known, as the reading ledger names it. */
  readonly matter: string;
  readonly holder: { readonly kind: 'reader' } | { readonly kind: 'character'; readonly name: string };
  readonly role: 'clue' | 'confirmation' | 'use';
  readonly mode: 'narration' | 'testimony' | 'inference';
  readonly anchor: ContentAnchor;
}

export interface EvidencePlace { readonly entryId: string; readonly position: number; readonly anchor: ContentAnchor }
export interface KnowledgeTimeline {
  readonly matters: readonly {
    readonly matter: string;
    readonly reader: { readonly firstClue: EvidencePlace | null; readonly confirmed: EvidencePlace | null };
    readonly characters: readonly {
      readonly name: string; readonly learned: EvidencePlace | null; readonly firstUse: EvidencePlace | null;
      /** `used-before-learned` is a question to test, not yet a judgement; what the reader knew never answers it. */
      readonly state: 'consistent' | 'used-before-learned' | 'pending';
    }[];
  }[];
  /** Entries whose passage could not be read back from the manuscript; they support nothing until they can. */
  readonly pending: readonly { readonly entryId: string; readonly reason: UnreadReason }[];
}
export type UnreadReason = 'paragraph-missing' | 'text-differs' | 'summary-only';

export const REVEAL_OBSTACLES = ['restricted-viewpoint', 'misdirection', 'delayed-revelation'] as const;
export type RevealObstacle = typeof REVEAL_OBSTACLES[number];
export interface RevealCandidate {
  readonly claim: string;
  readonly primary: ContentAnchor;
  readonly premises: readonly ContentAnchor[];
  readonly counterexamples: readonly {
    readonly kind: RevealObstacle; readonly result: 'stands' | 'answered'; readonly reason: string; readonly anchor: ContentAnchor | null;
  }[];
  readonly smallestChange: string; readonly costOfLeaving: string; readonly authorQuestion: string;
  /** `summary` when any of this was taken from a summary; it then waits for the passages themselves. */
  readonly readFrom: 'manuscript' | 'summary';
}
export interface RevealJudgement {
  readonly state: 'raise' | 'keep' | 'pending';
  readonly reasons: readonly string[];
  readonly candidate: RevealCandidate;
  /** The passages read back, each with the digest of its paragraph, for a later recheck. */
  readonly evidence: readonly (ContentAnchor & { readonly role: 'primary' | 'premise' | 'counterexample'; readonly paragraphDigest: string })[];
  readonly ruleVersion: number;
}
export interface PremiseRecheck {
  readonly state: 'unchanged' | 'review';
  readonly changed: readonly { readonly role: 'primary' | 'premise' | 'counterexample'; readonly anchor: ContentAnchor; readonly reason: 'paragraph-missing' | 'passage-removed' | 'paragraph-changed' }[];
  /** A changed premise asks for review and never cancels an agreement. */
  readonly unlocks: false;
}

export interface ClaimProposition {
  readonly propositionId: string; readonly statement: string; readonly time: string | null; readonly place: string | null;
  readonly evidence: readonly (
    | { readonly kind: 'lead'; readonly from: 'search-hit' | 'citation' | 'summary'; readonly note: string }
    /** The passage is looked up in the page this computer kept; the caller cannot state that it was read. */
    | { readonly kind: 'page'; readonly evidenceId: string; readonly passage: string; readonly stance: 'supports' | 'contradicts' })[];
}
export interface WordingAndFact {
  /** What the manuscript says; it never says whether that is true. */
  readonly wording: { readonly state: 'verbatim'; readonly anchor: ContentAnchor } | { readonly state: 'context-only' | 'missing'; readonly reason: string };
  readonly propositions: readonly {
    readonly propositionId: string;
    readonly state: 'supported' | 'contradicted' | 'conflicting' | 'unresolved' | 'not-applicable';
    readonly independentSources: number;
    readonly evidence: readonly { readonly evidenceId: string | null; readonly level: 'lead' | 'page-read' | 'passage-located'; readonly reason: string; readonly url: string | null; readonly capturedAt: string | null }[];
    readonly reason: string;
  }[];
  /** `complete` only when every proposition is settled; one settled part never stands for the claim. */
  readonly state: 'complete' | 'partly-open';
  readonly ruleVersion: number;
}

// ---- K05 --------------------------------------------------------------------------------------------------------------

export type DeliveryTemplateView = 'initial-review' | 'chapter-edit' | 'final-proof' | 'returned-work';
export type DeliveryAudience = 'internal' | 'author';
export interface DeliveryTemplateField {
  readonly key: string; readonly label: string; readonly required: boolean;
  /** `text`: the editor's wording. `excerpt`: an anchor whose text the program reads from the manuscript. `place`: where it is. */
  readonly kind: 'text' | 'excerpt' | 'place' | 'list';
}
export interface DeliveryTemplate {
  readonly templateId: string; readonly version: number; readonly view: DeliveryTemplateView; readonly audience: DeliveryAudience;
  readonly title: string; readonly fields: readonly DeliveryTemplateField[];
  /** What a template never fills: the editor decides it elsewhere. */
  readonly editorDecides: readonly string[]; readonly limits: readonly string[];
}
export interface DeliveryItemCheck {
  /** `omitted`: a chapter item that needs the original words, which could not be verified. `draft`: a required field is empty. */
  readonly state: 'ready' | 'draft' | 'omitted' | 'refused';
  readonly fields: readonly { readonly key: string; readonly label: string; readonly value: string | readonly string[] }[];
  readonly missing: readonly string[];
  readonly notices: readonly string[];
  readonly refusals: readonly { readonly code: 'FIELD_NOT_ALLOWED' | 'EDITOR_DECIDES' | 'INTERNAL_TEXT' | 'FIELD_INVALID'; readonly field: string; readonly message: string }[];
}
