import type { RuntimeExecutionConfig } from '../runtime-execution-config.js';
import type { ReviewFindingIdentity } from './finding-dialogue.js';

/**
 * 换模型试读 (#1937; docs/development/model-routing.md "Compare another model on the same passages"): the disputed passages of one
 * review finding read once more under the same frozen contract with only the model changed. It is kept apart from findings, marks,
 * the review ledger, coverage, decisions and learning, and it changes no default.
 */
export interface ModelComparisonPassage {
  readonly blockId: string;
  /** The paragraph number in the manuscript version both readings read. */
  readonly position: number;
  /** `related` is evidence the disputed passage cannot be judged without. */
  readonly role: 'disputed' | 'related';
  readonly text: string;
}

export const MODEL_COMPARISON_CONDITIONS = ['manuscript', 'range', 'request', 'rules', 'evidence', 'skills', 'tools', 'web', 'stages', 'effort', 'capacity', 'budget'] as const;
export type ModelComparisonConditionId = (typeof MODEL_COMPARISON_CONDITIONS)[number];

/**
 * One recorded condition of both readings. `stated` is said and is no difference between the models' work: the smaller range and the
 * usage limit. `to-check` is a capability with no settled record, which is never shown as supported.
 */
export interface ModelComparisonCondition {
  readonly id: ModelComparisonConditionId;
  readonly label: string;
  readonly first: string;
  readonly second: string;
  readonly state: 'same' | 'stated' | 'different' | 'to-check';
}

export interface ModelComparisonRecipient {
  readonly providerLabel: string;
  readonly modelLabel: string;
  /** `null` for the model's own default. */
  readonly effort: string | null;
}

/** `not-comparable` once anything but the model differs; `to-check` while only an unsettled record stands in the way. */
export type ModelComparisonVerdict = 'same-conditions' | 'to-check' | 'not-comparable';

interface ModelComparisonFacts {
  readonly finding: ReviewFindingIdentity;
  readonly categoryLabel: string;
  readonly passages: readonly ModelComparisonPassage[];
  /** Related passages beyond the bound of one trial, counted and never dropped in silence. */
  readonly omittedPassages: number;
  readonly conditions: readonly ModelComparisonCondition[];
  readonly verdict: ModelComparisonVerdict;
}

export interface ModelComparisonPreviewProjection extends ModelComparisonFacts {
  readonly first: ModelComparisonRecipient;
  /** `null` while no usable model is chosen. */
  readonly second: ModelComparisonRecipient | null;
  /** The most this reading can use, or `null` (未知) when the model's answer length has no bound. */
  readonly expectedUsage: number | null;
  /** Why it cannot start, in the editor's words; nothing is sent then. */
  readonly blocked: string | null;
  /** What the start is held to; `null` exactly when `blocked`. */
  readonly receipt: string | null;
}

export interface ModelComparisonItem {
  readonly itemId: string;
  readonly blockId: string;
  readonly fromGrapheme: number;
  readonly toGrapheme: number;
  readonly quote: string;
  readonly note: string;
  readonly severityLabel: string;
  /** The text proposed in place of the quotation; `null` when only the problem is stated. */
  readonly replacement: string | null;
  /** Why the proposal touches a place the editor kept or locked; `null` when it leaves every such place alone. */
  readonly touchesKept: string | null;
}

export interface ModelComparisonReading {
  readonly recipient: ModelComparisonRecipient;
  readonly items: readonly ModelComparisonItem[];
}

/** Two items on the same words, one of each reading. */
export interface ModelComparisonPair {
  readonly firstItemId: string;
  readonly secondItemId: string;
  readonly sameWording: boolean;
  readonly sameSeverity: boolean;
  readonly sameReason: boolean;
}

/** A trial's own kind in 用量 (#1937): never the review's, whose figures it leaves alone. */
export const MODEL_COMPARISON_USAGE_KIND = 'model-comparison';

export type ModelComparisonOutcome =
  | 'running'
  | 'completed'
  /** Sent, and its answer never came back whole. It is never sent again on its own. */
  | 'outcome-unknown'
  /** An answer came back that holds no readable result. */
  | 'unreadable'
  /** The model service answered with a refusal or failure. */
  | 'failed';

export interface ModelComparisonProjection extends ModelComparisonFacts {
  readonly comparisonId: string;
  readonly startedAt: string;
  readonly outcome: ModelComparisonOutcome;
  /** Why it failed, in the editor's words; `null` for every other outcome. */
  readonly failure: string | null;
  readonly first: ModelComparisonReading;
  readonly second: ModelComparisonReading;
  readonly pairs: readonly ModelComparisonPair[];
  readonly onlyFirst: readonly string[];
  readonly onlySecond: readonly string[];
  /** What is left to the editor's own hand, in the editor's words. */
  readonly manualSteps: readonly string[];
  readonly usage: { readonly inputTokens: number; readonly outputTokens: number } | null;
  /** The manuscript moved on from the version both readings read: the result stays readable and takes no further action. */
  readonly stale: boolean;
  /** Which of this reading's items the card can take into its own writing step, with the text it would start from. */
  readonly usable: readonly { readonly itemId: string; readonly text: string; readonly note: string }[];
}

export interface ModelComparisonOperations {
  previewModelComparison: {
    input: ReviewFindingIdentity & { executionConfig?: RuntimeExecutionConfig };
    output: ModelComparisonPreviewProjection;
  };
  startModelComparison: {
    input: ReviewFindingIdentity & { clientCommandId: string; executionConfig: RuntimeExecutionConfig; receipt: string };
    output: ModelComparisonProjection;
  };
  /**
   * 停止试读: ends the finding's waiting trial, if it has one, and answers as the read below does. What had already left stays a sent
   * attempt with an unknown outcome and is never sent again; a trial stopped before its first request leaves no record.
   */
  stopModelComparison: {
    input: ReviewFindingIdentity;
    output: ModelComparisonOperations['inspectModelComparison']['output'];
  };
  inspectModelComparison: {
    input: ReviewFindingIdentity;
    /** The finding's latest comparison, or `null` when none was made. */
    output: { readonly finding: ReviewFindingIdentity; readonly comparison: ModelComparisonProjection | null };
  };
}

export const MODEL_COMPARISON_OPERATIONS = ['previewModelComparison', 'startModelComparison', 'stopModelComparison', 'inspectModelComparison'] as const satisfies
  readonly (keyof ModelComparisonOperations)[];

export type ModelComparisonRendererApi = {
  [K in keyof ModelComparisonOperations]: (input: ModelComparisonOperations[K]['input']) => Promise<ModelComparisonOperations[K]['output']>;
};

export const MODEL_COMPARISON_CHANNELS = {
  previewModelComparison: 'ai7:model-comparison:preview', startModelComparison: 'ai7:model-comparison:start',
  stopModelComparison: 'ai7:model-comparison:stop',
  inspectModelComparison: 'ai7:model-comparison:inspect',
} as const satisfies Record<keyof ModelComparisonOperations, string>;
