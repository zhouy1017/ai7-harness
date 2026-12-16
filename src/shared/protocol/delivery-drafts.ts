import type { ContentGap, DeliveryItemCheck, DeliveryTemplate } from './editorial-content.js';

/** ADR 0113 §4. A view is chosen only after reviewing the gaps for this run. */
export interface DeliveryScope {
  bookId: string;
  revisionId: string;
  runId: string;
}

export type DeliveryView = 'outline' | 'chapter' | 'proof';
export type DeliveryAudience = 'author' | 'editorial';

export interface DeliveryKey extends DeliveryScope {
  view: DeliveryView;
  audience: DeliveryAudience;
}

export interface DeliveryStatus {
  revisionLabel: string;
  ledgerRevision: number;
  current: boolean;
  gaps: string[];
  contentGaps?: readonly ContentGap[];
  pending: string[];
}

export interface DeliveryRef {
  key: DeliveryKey;
  ledgerRevision: number;
  version: number;
}

export type DeliveryField = 'topic' | 'question' | 'request';
export const AUTHOR_OUTLINE_FILE_NAME = '作者讨论提纲.docx';
export const AUTHOR_FIELD_LABELS: Record<DeliveryField, string> = {
  topic: '讨论点与共同目标', question: '想请教的问题与可选做法', request: '请作者确认的事项',
};

export interface DeliveryParagraph {
  field: DeliveryField;
  generated: string;
  handEdit: string | null;
  /** Set while comparing with a newer ledger revision. */
  proposal?: string;
}

export interface DeliveryMember {
  id: string;
  kind: 'judgment' | 'finding' | 'mechanical' | 'exception';
  memberIds: readonly string[];
  location: string;
  decision: string;
  blocker: string | null;
  verifiedExcerpt: string | null;
  excerptReason: string | null;
  includeExcerpt: boolean;
  changed: boolean;
  /** Absent on historical drafts whose template could not be checked. */
  check?: DeliveryItemCheck;
}

export interface DeliveryPoint {
  id: string;
  selected: boolean;
  members: DeliveryMember[];
  paragraphs: DeliveryParagraph[];
}

export interface OutlineReceipt {
  exportId: string;
  version: number;
  fileName: string;
  outcome: 'created' | 'replaced' | 'failed' | 'ambiguous';
  recordedAt: string;
  deliveredAt: string | null;
}

export interface DeliveryDraft extends DeliveryRef {
  status: DeliveryStatus;
  template?: Pick<DeliveryTemplate, 'templateId' | 'title' | 'version'>;
  points: DeliveryPoint[];
  /** Includes protected paragraphs inside a group, even when the group has its own wording. */
  comparison: (DeliveryParagraph & { id: string; location: string; proposal: string })[];
  canUndo: boolean;
  exports: OutlineReceipt[];
}

export type DeliveryChange =
  | { kind: 'select'; id: string; selected: boolean }
  | { kind: 'excerpt'; memberId: string; include: boolean }
  | { kind: 'edit'; id: string; field: DeliveryField; text: string }
  | { kind: 'move'; id: string; direction: -1 | 1 }
  | { kind: 'merge'; ids: string[] }
  | { kind: 'split'; id: string }
  | { kind: 'undo' }
  | { kind: 'refresh'; ledgerRevision: number; choices: {
      id: string; field: DeliveryField; use: 'hand' | 'proposal';
    }[] };

export interface AuthorOutlinePreview {
  ref: DeliveryRef;
  digest: string;
  revisionLabel: string;
  pending: string[];
  changed: string[];
  /** Exactly the visible paragraphs of the file. The other fields are editor-only. */
  paragraphs: string[];
}

export interface ChooseAuthorOutlineInput {
  ref: DeliveryRef;
  digest: string;
}

/** The native picker belongs to main. Neither destination nor document bytes come from the renderer. */
export interface DeliveryDraftApi {
  inspectDelivery(scope: DeliveryScope): Promise<DeliveryStatus>;
  readDeliveryDraft(key: DeliveryKey): Promise<DeliveryDraft>;
  changeDeliveryDraft(input: { ref: DeliveryRef; change: DeliveryChange }): Promise<DeliveryDraft>;
  previewAuthorOutline(ref: DeliveryRef): Promise<AuthorOutlinePreview>;
  chooseAuthorOutlineExport(input: ChooseAuthorOutlineInput): Promise<OutlineReceipt | { outcome: 'cancelled' }>;
  recordAuthorDelivery(input: { key: DeliveryKey; exportId: string }): Promise<OutlineReceipt>;
}

export interface MountDeliveryDraftsOptions {
  root: HTMLElement;
  scope: DeliveryScope;
  api: DeliveryDraftApi;
  resume?: Pick<DeliveryKey, 'view' | 'audience'>;
  errorMessage(error: unknown, fallback: string): string;
}
