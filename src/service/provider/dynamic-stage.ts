import { graphemeCount, isRecord, sha256Hex } from '../analysis/canonical.js';

/**
 * A bounded dynamic stage (ADR 0113 §2): one model turn of the existing DSH loop that chooses its next read inside limits its
 * contract declares. This object holds the limits and what was actually read; the tools, their sources and their egress stay with
 * the one `PlatformToolSession`. It grants nothing: the readable blocks are the ones the Run's frozen plan names.
 *
 * A search hit is a lead and carries no manuscript paragraph. Only a block `read_blocks` fetched from the pinned revision is
 * evidence, and only those blocks are listed here.
 */
export interface DynamicStageLimits {
  readonly goal: string;
  readonly tools: readonly ('search_manuscript' | 'read_blocks')[];
  readonly maxCalls: number;
  readonly maxReadBackGraphemes: number;
  readonly maxCallsWithoutNewEvidence: number;
  /** How many further calls a model may make after the stage stopped before its turn is ended for it. */
  readonly maxCallsAfterStop: number;
  readonly leadGraphemes: number;
}

export type DynamicStageStopReason = 'no-new-evidence' | 'repeated-call' | 'call-limit' | 'read-back-limit' | 'authority-missing';

export const DYNAMIC_STAGE_STOP_LABELS = {
  'no-new-evidence': '连续几次检索或回读都没有新的原文，已停止继续读取。',
  'repeated-call': '同一次检索或回读被重复请求，已停止继续读取。',
  'call-limit': '检索和回读次数已用完，已停止继续读取。',
  'read-back-limit': '回读原文的字数已达上限，已停止继续读取。',
  'authority-missing': '需要回读的段落不在本次授权的范围内，已停止继续读取；请确认是否扩大范围后重新开始。',
} as const satisfies Record<DynamicStageStopReason, string>;

export interface DynamicStageReadBack {
  readonly calls: number;
  readonly refusedCalls: number;
  readonly graphemes: number;
  /** Every manuscript block fetched as text, once, with the digest of the words that were returned. */
  readonly blocks: readonly { readonly blockId: string; readonly digest: string }[];
  readonly stop: { readonly reason: DynamicStageStopReason; readonly detail: string } | null;
  /** Blocks of this manuscript the stage asked for outside its authorized scope; never their text. */
  readonly outsideBlockIds: readonly string[];
}

export interface DynamicStageScope {
  /** Every block of the pinned revision; another manuscript's block is not among them. */
  readonly manuscript: ReadonlySet<string>;
  /** The blocks the frozen plan authorized this Run to read. */
  readonly authorized: ReadonlySet<string>;
}

export class DynamicStage {
  readonly #limits: DynamicStageLimits;
  readonly #scope: DynamicStageScope;
  readonly #asked = new Set<string>();
  readonly #blocks = new Map<string, string>();
  readonly #leads = new Set<string>();
  readonly #outside = new Set<string>();
  #calls = 0;
  #refused = 0;
  #graphemes = 0;
  #idle = 0;
  #afterStop = 0;
  #stop: DynamicStageStopReason | null = null;

  constructor(limits: DynamicStageLimits, scope: DynamicStageScope) {
    this.#limits = limits;
    this.#scope = scope;
  }

  /** The model kept asking after the stage stopped: its next request is refused at the gate and the turn ends. */
  get overrun(): boolean {
    return this.#afterStop > this.#limits.maxCallsAfterStop;
  }

  /** Whether one canonical call may run; the refusal is the text the model reads. */
  admit(call: { readonly tool: string; readonly [key: string]: unknown }, argumentsDigest: string): string | null {
    if (this.#stop !== null) { this.#afterStop += 1; return this.#refuse(this.#stop); }
    if (!(this.#limits.tools as readonly string[]).includes(call.tool)) { this.#refused += 1; return '本阶段只允许检索稿件和回读原文段落；没有执行这次调用。'; }
    if (this.#asked.has(argumentsDigest)) return this.#end('repeated-call');
    this.#asked.add(argumentsDigest);
    if (this.#calls >= this.#limits.maxCalls) return this.#end('call-limit');
    if (call.tool === 'read_blocks' && typeof call.blockId === 'string' && !this.#scope.authorized.has(call.blockId)) {
      if (this.#scope.manuscript.has(call.blockId)) { this.#outside.add(call.blockId); return this.#end('authority-missing'); }
      // Not a paragraph of this manuscript at all: an invented identity, or another manuscript's. Nothing was read.
      this.#calls += 1;
      return this.#idled() ?? (this.#refused += 1, '这份稿件里没有这个段落；没有读取任何内容。');
    }
    this.#calls += 1;
    return null;
  }

  /** What the model is shown for one answered call, after the limits counted it. */
  observe(call: { readonly tool: string }, value: unknown): { readonly value: unknown } | { readonly refused: string } {
    const segments = (Array.isArray(value) ? value : []).filter((entry): entry is { blockId: string; text: string } =>
      isRecord(entry) && typeof entry.blockId === 'string' && typeof entry.text === 'string');
    if (call.tool === 'search_manuscript') {
      const fresh = segments.filter((segment) => !this.#leads.has(segment.blockId) && !this.#blocks.has(segment.blockId));
      for (const segment of segments) this.#leads.add(segment.blockId);
      if (fresh.length === 0) { const stopped = this.#idled(); if (stopped !== null) return { refused: stopped }; } else this.#idle = 0;
      return { value: segments.map((segment) => ({ blockId: segment.blockId, lead: this.#lead(segment.text), readBack: this.#blocks.has(segment.blockId) })) };
    }
    const graphemes = segments.reduce((sum, segment) => sum + graphemeCount(segment.text), 0);
    if (this.#graphemes + graphemes > this.#limits.maxReadBackGraphemes) return { refused: this.#end('read-back-limit') };
    this.#graphemes += graphemes;
    const fresh = segments.filter((segment) => !this.#blocks.has(segment.blockId));
    for (const segment of segments) this.#blocks.set(segment.blockId, sha256Hex(segment.text));
    if (fresh.length === 0) { const stopped = this.#idled(); if (stopped !== null) return { refused: stopped }; } else this.#idle = 0;
    return { value: segments };
  }

  readBack(): DynamicStageReadBack {
    return { calls: this.#calls, refusedCalls: this.#refused, graphemes: this.#graphemes,
      blocks: [...this.#blocks].map(([blockId, digest]) => ({ blockId, digest })),
      stop: this.#stop === null ? null : { reason: this.#stop, detail: DYNAMIC_STAGE_STOP_LABELS[this.#stop] },
      outsideBlockIds: [...this.#outside] };
  }

  #idled(): string | null {
    this.#idle += 1;
    return this.#idle >= this.#limits.maxCallsWithoutNewEvidence ? this.#end('no-new-evidence') : null;
  }

  #end(reason: DynamicStageStopReason): string {
    this.#stop = reason;
    return this.#refuse(reason);
  }

  #refuse(reason: DynamicStageStopReason): string {
    this.#refused += 1;
    return `${DYNAMIC_STAGE_STOP_LABELS[reason]}请只用已经读到的原文给出结论；没有核对的判断标为 unsettled。`;
  }

  #lead(text: string): string {
    const segments = [...new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(text)];
    return segments.length <= this.#limits.leadGraphemes ? text : `${segments.slice(0, this.#limits.leadGraphemes).map((entry) => entry.segment).join('')}…`;
  }
}
