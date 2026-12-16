import { canonicalJson } from './canonical.js';

/**
 * Reserve-before-send for a Run whose kind asks for it (ADR 0113 §3): the upper bound of a request is held before it leaves, its
 * real usage replaces it once, and a request whose result is unknown keeps it. A token stands for at least one byte of the
 * UTF-8 text it covers, so the assembled payload's bytes plus the output cap the request itself carries bound what it can cost.
 */
export function requestTokenBound(payload: unknown, maxOutputTokens: number): number {
  return Buffer.byteLength(canonicalJson(JSON.parse(JSON.stringify(payload))), 'utf8') + maxOutputTokens;
}

export class RequestReservations {
  #unknown = 0;
  #open = 0;
  #exhausted = false;

  /** The bounds of requests that may have been sent and whose result is unknown. They are never assumed free. */
  get unknown(): number { return this.#unknown; }
  /** A request was refused because its bound does not fit: the Run stops as a spent ceiling does. */
  get exhausted(): boolean { return this.#exhausted; }

  /** Hold `bound` when it fits every limit beside what is settled and already held; nothing is held otherwise. */
  reserve(bound: number, limits: readonly { readonly limit: number; readonly settled: number }[]): boolean {
    if (limits.some(({ limit, settled }) => settled + this.#unknown + bound > limit)) { this.#exhausted = true; return false; }
    this.#open = bound;
    return true;
  }

  /** The open request's usage is known and counted by its owner. */
  settle(): void { this.#open = 0; }

  /** The open request may have been sent and its result is unknown: its bound stays. */
  keepUnknown(): void { this.#unknown += this.#open; this.#open = 0; }

  /** A bound a stopped service left behind for a request that was never confirmed. */
  restoreUnknown(bound: number): void { this.#unknown += bound; }
}
