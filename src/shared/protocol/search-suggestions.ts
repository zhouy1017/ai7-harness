/**
 * Google's Search Suggestions of one sealed step, as a window shows them (ADR 0110, Issue #1771). The markup is third-party
 * HTML: it goes from the service to the main process and never to a window. A window asks for a picture of it and for the
 * places of its links, and opens a link by its position. Nothing here is kept beside the sealed report.
 */

/** Where the suggestions stand. `step` is absolute in the sealed report: `firstStep` of the page read, plus the place in it. */
export interface SearchSuggestionsIdentity {
  readonly bookId: string;
  readonly runRecordId: string;
  /** The digest of the report the editor read. Any other report is refused. */
  readonly reportDigest: string;
  readonly step: number;
}

/** One link of them, for `openSourceInBrowser`: the place as the picture's `links` named it, and never an address. */
export interface SearchSuggestionLinkIdentity extends SearchSuggestionsIdentity {
  readonly link: number;
}

/** Said for markup that is not safe to draw, too large, or not drawable as it is. There is no partial picture. */
export const SEARCH_SUGGESTIONS_NOT_SHOWN = '这组搜索建议无法原样显示。';

export const SEARCH_SUGGESTIONS_MIN_WIDTH = 160;
export const SEARCH_SUGGESTIONS_MAX_WIDTH = 4096;
export const SEARCH_SUGGESTIONS_MIN_SCALE = 0.5;
export const SEARCH_SUGGESTIONS_MAX_SCALE = 4;

export interface RenderSearchSuggestionsInput extends SearchSuggestionsIdentity {
  /** The width the picture has in the page: a whole number of CSS pixels within the two bounds above. */
  readonly width: number;
  /** The window's `devicePixelRatio`, zoom included, within the two bounds above. It changes sharpness and never the layout. */
  readonly scale: number;
}

/** A box in CSS pixels of the picture, from its top left corner. */
export interface SearchSuggestionsBox { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

export interface SearchSuggestionsLink {
  /** The link's place among the links of the sealed markup, whatever the size or the colours: what `openSourceInBrowser` takes. A link with no box is left out, and the others keep their places. */
  readonly link: number;
  /** The link's own words as plain text, at most 200 characters; never empty. */
  readonly label: string;
  /** The host the link leads to first, as recorded. */
  readonly host: string;
  /** One box for each line the link takes, at least one, each wholly inside the picture. Boxes of two links never overlap. */
  readonly boxes: ReadonlyArray<SearchSuggestionsBox>;
}

export interface SearchSuggestionsPicture {
  /** A PNG with transparent ground, about `scale` times `width` by `height` pixels. */
  readonly png: Uint8Array;
  /** The size to show it at, in CSS pixels. `width` is the asked width, or more where the suggestions scroll sideways. */
  readonly width: number;
  readonly height: number;
  /** The colours it was drawn in, which are the application's at that moment. A window that has changed asks again. */
  readonly theme: 'light' | 'dark';
  /** In the order of the markup. */
  readonly links: ReadonlyArray<SearchSuggestionsLink>;
}

export interface SearchSuggestionsApi {
  /** Draws the suggestions of one step of one sealed report of the Book this window holds. A read: it starts and keeps nothing. */
  renderSearchSuggestions(input: RenderSearchSuggestionsInput): Promise<SearchSuggestionsPicture>;
}

export interface SearchSuggestionsOperations {
  /** For the main process alone: the sealed markup itself. No window has a call that answers it. */
  inspectSearchSuggestions: { input: SearchSuggestionsIdentity; output: { readonly html: string } };
}
