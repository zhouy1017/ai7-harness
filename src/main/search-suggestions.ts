import { createHash } from 'node:crypto';
import { ipcMain, nativeTheme, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS, type ResolvedBookWorkbenchRoute } from '../shared/protocol.js';
import { readRenderSearchSuggestions } from '../shared/native-source-link.js';
import { SEARCH_SUGGESTIONS_NOT_SHOWN, type RenderSearchSuggestionsInput, type SearchSuggestionLinkIdentity, type SearchSuggestionsIdentity, type SearchSuggestionsPicture } from '../shared/protocol/search-suggestions.js';
import type { OwnedRendererWindow } from './application-types.js';
import { envelope, requireDesktop } from './handler-guards.js';
import { drawSearchSuggestions, type DrawSearchSuggestions } from './search-suggestions-surface.js';
import { ServiceCallError, type ServiceClient } from './service-client.js';

/**
 * Google's Search Suggestions for a window (ADR 0110, Issue #1771). The window names a step of a sealed report of its own Book
 * and gets a picture with the places of its links; the markup stays here for as long as it is drawn. A link is opened by its
 * place in the markup, and only while this window, in this opening of the Book, was shown that very link.
 */
export const SEARCH_SUGGESTIONS_REFUSALS = {
  AI7_SUGGESTIONS_NOT_SHOWN: SEARCH_SUGGESTIONS_NOT_SHOWN,
  AI7_SUGGESTIONS_BUSY: '正在显示其他搜索建议，请稍后再试。',
  AI7_SUGGESTIONS_LINK_UNKNOWN: '这条搜索建议已不在当前显示的内容里，请重新显示后再打开。',
  AI7_SOURCE_NOT_IN_WINDOW: '这条来源不属于当前打开的书，没有打开浏览器。',
} as const;

/** Drawings taken in at once, the one being drawn included. They are drawn one after another. */
const MAX_DRAWINGS = 6;
/** Steps whose links one window remembers. The one drawn longest ago is forgotten first and is drawn again to be opened. */
const MAX_REMEMBERED = 32;

interface ShownLinks { readonly markup: string; readonly addresses: ReadonlyMap<number, string> }
/** What one window was shown since it opened its present Book. */
interface WindowSuggestions { readonly routeGeneration: number; readonly shown: Map<string, ShownLinks>; readonly drawing: Map<string, Promise<SearchSuggestionsPicture>> }

const refuse = (code: keyof typeof SEARCH_SUGGESTIONS_REFUSALS): never => {
  throw new ServiceCallError(code, SEARCH_SUGGESTIONS_REFUSALS[code]);
};
const placeOf = ({ runRecordId, reportDigest, step }: SearchSuggestionsIdentity): string => `${runRecordId}:${reportDigest}:${step}`;
const digestOf = (html: string): string => createHash('sha256').update(html, 'utf8').digest('hex');

export function registerSearchSuggestionsHandler(context: {
  requireSender: (event: IpcMainInvokeEvent | IpcMainEvent) => OwnedRendererWindow;
  requireAuthority: () => void;
  requireCurrentBookRoute: (owned: OwnedRendererWindow) => Extract<ResolvedBookWorkbenchRoute, { kind: 'book' }>;
  requireCurrentRouteGeneration: (owned: OwnedRendererWindow, routeGeneration: number) => void;
  service: Pick<ServiceClient, 'call'>;
  draw?: DrawSearchSuggestions;
}): { linkAddress(owned: OwnedRendererWindow, link: SearchSuggestionLinkIdentity, routeGeneration: number): Promise<string> } {
  const { requireSender, requireAuthority, requireCurrentBookRoute, requireCurrentRouteGeneration, service, draw = drawSearchSuggestions } = context;
  const windows = new WeakMap<OwnedRendererWindow, WindowSuggestions>();
  const closings = new WeakMap<OwnedRendererWindow, AbortSignal>();
  let drawings = 0;
  let last: Promise<void> = Promise.resolve();

  const requireStill = (owned: OwnedRendererWindow, bookId: string, routeGeneration: number): void => {
    requireAuthority();
    requireCurrentRouteGeneration(owned, routeGeneration);
    if (requireCurrentBookRoute(owned).bookId !== bookId) refuse('AI7_SOURCE_NOT_IN_WINDOW');
  };
  const read = async (owned: OwnedRendererWindow, { bookId, runRecordId, reportDigest, step }: SearchSuggestionsIdentity, routeGeneration: number): Promise<string> => {
    requireStill(owned, bookId, routeGeneration);
    const { html } = await service.call('inspectSearchSuggestions', { bookId, runRecordId, reportDigest, step });
    requireStill(owned, bookId, routeGeneration);
    return html;
  };
  const suggestionsOf = (owned: OwnedRendererWindow): WindowSuggestions => {
    const known = windows.get(owned);
    if (known?.routeGeneration === owned.routeGeneration) return known;
    const fresh: WindowSuggestions = { routeGeneration: owned.routeGeneration, shown: new Map(), drawing: new Map() };
    windows.set(owned, fresh);
    return fresh;
  };
  const closingOf = (owned: OwnedRendererWindow): AbortSignal => {
    const known = closings.get(owned);
    if (known !== undefined) return known;
    const closing = new AbortController();
    owned.window.on('closed', () => closing.abort());
    closings.set(owned, closing.signal);
    return closing.signal;
  };
  const inTurn = <Result>(work: () => Promise<Result>): Promise<Result> => {
    if (drawings >= MAX_DRAWINGS) return refuse('AI7_SUGGESTIONS_BUSY');
    drawings += 1;
    const turn = last.then(work).finally(() => { drawings -= 1; });
    // Only that it ended: a picture is not kept for the next one to wait on.
    last = turn.then(() => undefined, () => undefined);
    return turn;
  };

  const picture = (owned: OwnedRendererWindow, mine: WindowSuggestions, input: RenderSearchSuggestionsInput): Promise<SearchSuggestionsPicture> => inTurn(async () => {
    const { routeGeneration } = mine;
    const html = await read(owned, input, routeGeneration);
    const drawn = await draw(html, { width: input.width, scale: input.scale }, closingOf(owned));
    requireStill(owned, input.bookId, routeGeneration);
    // The latest drawing alone says which links can be pressed, and one that was refused says none.
    const place = placeOf(input);
    mine.shown.delete(place);
    if (drawn === null) return refuse('AI7_SUGGESTIONS_NOT_SHOWN');
    mine.shown.set(place, { markup: digestOf(html), addresses: new Map(drawn.links.map(({ link, address }) => [link, address])) });
    if (mine.shown.size > MAX_REMEMBERED) mine.shown.delete(mine.shown.keys().next().value!);
    const { png, width, height, theme } = drawn;
    return { png, width, height, theme, links: drawn.links.map(({ link, label, host, boxes }) => ({ link, label, host, boxes })) };
  });

  ipcMain.handle(IPC_CHANNELS.renderSearchSuggestions, (event, input: unknown) =>
    envelope(async (): Promise<SearchSuggestionsPicture> => {
      const owned = requireSender(event);
      const asked = readRenderSearchSuggestions(input);
      requireDesktop(asked !== null, 'AI7_RENDERER_BOUNDARY_INVALID');
      requireStill(owned, asked.bookId, owned.routeGeneration);
      const mine = suggestionsOf(owned);
      // A request after the colours changed is another drawing, not a share of the one under way.
      const key = JSON.stringify([placeOf(asked), asked.width, asked.scale, nativeTheme.shouldUseDarkColors]);
      const joined = mine.drawing.get(key);
      if (joined !== undefined) return joined;
      const drawing = picture(owned, mine, asked).finally(() => mine.drawing.delete(key));
      mine.drawing.set(key, drawing);
      return drawing;
    }));

  return {
    /**
     * The address behind one link, read from the sealed report again: the markup must be the one this window was shown. Only the
     * drawing the press was made on answers it; another one since, refused or not, leaves the press without an answer.
     */
    async linkAddress(owned, link, routeGeneration) {
      const shown = suggestionsOf(owned).shown.get(placeOf(link));
      const address = shown?.addresses.get(link.link);
      if (shown === undefined || address === undefined) return refuse('AI7_SUGGESTIONS_LINK_UNKNOWN');
      const html = await read(owned, link, routeGeneration);
      if (suggestionsOf(owned).shown.get(placeOf(link)) !== shown || digestOf(html) !== shown.markup) return refuse('AI7_SUGGESTIONS_LINK_UNKNOWN');
      return address;
    },
  };
}
