import { MAX_FRAME_BYTES, type ServiceOperation } from '../protocol.js';
import { RETURNED_REVIEW_PARTED_OPERATIONS } from './returned-review.js';
import { WHOLE_REVIEW_PARTED_OPERATIONS } from './whole-review.js';

/**
 * Private to the service and main: how one answer that carries the preference library, which has no text limit (ADR 0109 §3),
 * crosses frames whose bound is unchanged. The service serializes the answer once and sends that snapshot as ordered parts;
 * main joins them and settles the original call with the original shape. Nothing here reaches the preload or the renderer.
 */

/**
 * Only the operations whose answer itself holds the library, a page of it or an entry of it. Every other answer over the
 * frame bound is still refused with RESPONSE_TOO_LARGE.
 */
export const MEMORY_LIBRARY_OPERATIONS = [
  'inspectGlobalAgent', 'recordLearningSupervision',
  'inspectHouseReviewPreference', 'rebuildHouseReviewPreference',
  'inspectEditorialLearning', 'changeEditorialLearning', 'createEditorialMemory', 'acceptEditorialMemory', 'deactivateEditorialMemory',
  'reenableReviewPreference', 'deleteReviewPreference',
  'inspectBackgroundLearningMemory', 'inspectBackgroundLearningMemoryHistory', 'changeBackgroundLearningMemory',
] as const satisfies readonly ServiceOperation[];

export function isMemoryLibraryOperation(operation: ServiceOperation): boolean {
  return MEMORY_LIBRARY_OPERATIONS.some((known) => known === operation);
}

/** Every operation whose answer may cross as parts: the library's, and those that name each paragraph or member of one Book. */
export function isPartedOperation(operation: ServiceOperation): boolean {
  return isMemoryLibraryOperation(operation) || [...WHOLE_REVIEW_PARTED_OPERATIONS, ...RETURNED_REVIEW_PARTED_OPERATIONS].some((known) => known === operation);
}

/** Bytes of the answer one part carries: whole base64 groups, with the rest of the frame left for the part's own envelope. */
export const RESPONSE_PART_BYTES = Math.floor((MAX_FRAME_BYTES - 1024) / 4) * 3;

/** What one answer may make main hold while it joins it: a bound on the transport, not on how many rules a library may have. */
export const MAX_PARTED_RESPONSE_BYTES = 64 * 1024 * 1024;

/** Names no operation, so a client that does not know parts refuses one as an answer to another request, never as a success. */
export const RESPONSE_PART_OP = 'service-response-part';

/** One slice of the bytes of the single serialized response to request `id`, in order from `index` 0. */
export interface ServiceResponsePart {
  readonly id: string;
  readonly ok: true;
  readonly op: typeof RESPONSE_PART_OP;
  readonly part: { readonly op: ServiceOperation; readonly index: number; readonly count: number; readonly totalBytes: number;
    readonly sha256: string; readonly base64: string };
}
