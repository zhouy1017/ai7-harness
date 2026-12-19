import type { SQLOutputValue } from 'node:sqlite';
import { isRecord, parseCanonicalJson, sha256Hex } from '../analysis/canonical.js';

export class ReviewRunError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'ReviewRunError';
  }
}

export function requireReview(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new ReviewRunError(code, message);
}

export function text(value: SQLOutputValue | undefined): string {
  requireReview(typeof value === 'string', 'REVIEW_RECORD_INVALID', '审阅记录无效。');
  return value;
}

export function recordOf(json: string, sha256: string): Readonly<Record<string, unknown>> {
  requireReview(sha256Hex(json) === sha256, 'REVIEW_RECORD_INVALID', '审阅记录与其摘要不一致。');
  const record = parseCanonicalJson(json);
  requireReview(isRecord(record), 'REVIEW_RECORD_INVALID', '审阅记录无效。');
  return record;
}
