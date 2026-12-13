import { checkBrowserAddress } from './browser-address.js';
import type { RunReportNativeWebProjection } from './protocol/native-web.js';
import { SEARCH_SUGGESTIONS_MAX_SCALE, SEARCH_SUGGESTIONS_MAX_WIDTH, SEARCH_SUGGESTIONS_MIN_SCALE, SEARCH_SUGGESTIONS_MIN_WIDTH,
  type RenderSearchSuggestionsInput, type SearchSuggestionLinkIdentity, type SearchSuggestionsIdentity } from './protocol/search-suggestions.js';

/**
 * One page the model's own web tools listed (ADR 0110, Issue #1771), as the interface names it to open it. It names a place in
 * one sealed Run Report and never an address: the report's digest pins the bytes, so a step and a position in it are exact.
 * The service finds the report again and answers what it holds there.
 */
export interface NativeWebPageIdentity {
  readonly bookId: string;
  readonly runRecordId: string;
  /** The digest of the report the editor read. Any other report is refused. */
  readonly reportDigest: string;
  /** The position in the report's `nativeWeb.steps`, from 0. */
  readonly step: number;
  /** The position in that step's `sources`, from 0. */
  readonly source: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DIGEST = /^[0-9a-f]{64}$/u;
const isPosition = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 99_999;

/** The step an untrusted request names, and whatever else the request holds; `null` unless every part of the step is in form. */
function readStep(input: unknown): { readonly place: SearchSuggestionsIdentity; readonly rest: Record<string, unknown> } | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const { bookId, runRecordId, reportDigest, step, ...rest } = input as Record<string, unknown>;
  return typeof bookId === 'string' && UUID.test(bookId) && typeof runRecordId === 'string' && UUID.test(runRecordId) &&
    typeof reportDigest === 'string' && DIGEST.test(reportDigest) && isPosition(step) ? { place: { bookId, runRecordId, reportDigest, step }, rest } : null;
}

/** Read the identity from an untrusted request: exactly its five fields, or `null`. The main process and the service each check with it. */
export function readNativePageIdentity(input: unknown): NativeWebPageIdentity | null {
  const read = readStep(input);
  if (read === null) return null;
  const { source, ...rest } = read.rest;
  return isPosition(source) && Object.keys(rest).length === 0 ? { ...read.place, source } : null;
}

/** Google's Search Suggestions of one step (Issue #1771): exactly the four fields, or `null`. The service checks with it. */
export function readSearchSuggestionsIdentity(input: unknown): SearchSuggestionsIdentity | null {
  const read = readStep(input);
  return read !== null && Object.keys(read.rest).length === 0 ? read.place : null;
}

/** One link of them, named by its place alone. */
export function readSearchSuggestionLink(input: unknown): SearchSuggestionLinkIdentity | null {
  const read = readStep(input);
  if (read === null) return null;
  const { link, ...rest } = read.rest;
  return isPosition(link) && Object.keys(rest).length === 0 ? { ...read.place, link } : null;
}

/** A request to draw them, at a size and a sharpness the surface admits. */
export function readRenderSearchSuggestions(input: unknown): RenderSearchSuggestionsInput | null {
  const read = readStep(input);
  if (read === null) return null;
  const { width, scale, ...rest } = read.rest;
  return Number.isSafeInteger(width) && (width as number) >= SEARCH_SUGGESTIONS_MIN_WIDTH && (width as number) <= SEARCH_SUGGESTIONS_MAX_WIDTH &&
    typeof scale === 'number' && scale >= SEARCH_SUGGESTIONS_MIN_SCALE && scale <= SEARCH_SUGGESTIONS_MAX_SCALE && Object.keys(rest).length === 0
    ? { ...read.place, width: width as number, scale } : null;
}

/** The parts of a Run Report an identity is made from; any projection that keeps them, and the original positions, will do. */
export interface NativeWebReportReference {
  readonly runRecordId: string;
  readonly reportDigest: string;
  readonly nativeWeb?: { readonly steps: ReadonlyArray<Pick<RunReportNativeWebProjection['steps'][number], 'sources'>> } | undefined;
}

/**
 * The identity that opens one listed source, or `null` when it must not be offered as a link: the provider's own redirect, a
 * data feed, a source without an address, or an address the browser rule refuses.
 */
export function nativePageIdentity(bookId: string, report: NativeWebReportReference, step: number, source: number): NativeWebPageIdentity | null {
  const recorded = report.nativeWeb?.steps[step]?.sources[source];
  if (recorded === undefined || recorded.kind !== 'page' || recorded.url === null || !recorded.url.startsWith('https://') || !checkBrowserAddress(recorded.url).ok) return null;
  return { bookId, runRecordId: report.runRecordId, reportDigest: report.reportDigest, step, source };
}
