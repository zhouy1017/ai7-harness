import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS, type ResolvedBookWorkbenchRoute } from '../shared/protocol.js';
import type { ChooseAuthorOutlineInput } from '../shared/protocol/delivery-drafts.js';
import type { WholeReviewOperationMap } from '../shared/protocol/whole-review.js';
import { chooseAuthorOutlineExport } from './author-outline-export.js';
import type { ManuscriptCapability, OwnedRendererWindow } from './application-types.js';
import type { NativeFilePickers } from './file-pickers.js';
import { envelope, requireDesktop } from './handler-guards.js';
import { ServiceCallError, type ServiceClient } from './service-client.js';

/**
 * The whole review, its ledger, its three delivery views, the built-in content and the exact proofreading batch (protocol 209).
 * Every call that names a Book is held to the one this window's route shows, before and after the service answers; every write is
 * serialized with the authority's other effects. The export's place comes from the native dialog of the asking window and nowhere else.
 */
export function registerWholeReviewHandlers(context: {
  requireSender: (event: IpcMainInvokeEvent | IpcMainEvent) => OwnedRendererWindow;
  serializeEffect: <Result>(operation: () => Promise<Result>) => Promise<Result>;
  requireAuthority: () => void;
  requireCurrentBookRoute: (owned: OwnedRendererWindow) => Extract<ResolvedBookWorkbenchRoute, { kind: 'book' }>;
  requireCurrentRouteReadEpoch: (owned: OwnedRendererWindow, routeGeneration: number, routeRequestSequence: number) => void;
  requireCurrentRouteGeneration: (owned: OwnedRendererWindow, routeGeneration: number) => void;
  requireManuscriptCapability: (owned: OwnedRendererWindow, input: { manuscriptId: string; branchId: string }) => ManuscriptCapability;
  chooseExportDestination: NativeFilePickers['chooseExportDestination'];
  service: ServiceClient;
}): void {
  const { requireSender, serializeEffect, requireAuthority, requireCurrentBookRoute, requireCurrentRouteReadEpoch, requireCurrentRouteGeneration,
    requireManuscriptCapability, chooseExportDestination, service } = context;
  const requireRouteBook = (owned: OwnedRendererWindow, bookId: unknown): void => {
    if (requireCurrentBookRoute(owned).bookId !== bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '这项操作不属于当前图书工作台。');
  };
  const field = (input: unknown, ...path: string[]): unknown => path.reduce<unknown>((value, key) =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined, input);

  // Reads: answered for the route that asked, or not at all.
  for (const operation of ['offerComprehensiveReview', 'inspectReviewLedger', 'inspectDelivery', 'readDeliveryDraft', 'previewAuthorOutline'] as const) {
    ipcMain.handle(IPC_CHANNELS[operation], (event, input: WholeReviewOperationMap[typeof operation]['input']) => envelope(async () => {
      const owned = requireSender(event);
      requireAuthority();
      requireRouteBook(owned, operation === 'previewAuthorOutline' ? field(input, 'key', 'bookId') : field(input, 'bookId'));
      const generation = owned.routeGeneration, sequence = owned.routeRequestSequence;
      const result = await service.call(operation, input);
      requireCurrentRouteReadEpoch(owned, generation, sequence);
      return result;
    }));
  }

  for (const operation of ['syncReviewLedger', 'attachReviewLedgerRun', 'decideReviewLedger', 'changeDeliveryDraft', 'recordAuthorDelivery'] as const) {
    ipcMain.handle(IPC_CHANNELS[operation], (event, input: WholeReviewOperationMap[typeof operation]['input']) => envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        requireRouteBook(owned, operation === 'changeDeliveryDraft' ? field(input, 'ref', 'key', 'bookId') : operation === 'recordAuthorDelivery' ? field(input, 'key', 'bookId') : field(input, 'bookId'));
        const generation = owned.routeGeneration;
        const result = await service.call(operation, input);
        requireCurrentRouteGeneration(owned, generation);
        return result;
      });
    }));
  }

  // 轻改 changes the manuscript, so it also needs this window's own capability for that manuscript, as every other edit does.
  for (const operation of ['previewLightEdit', 'prepareLightEdit', 'confirmLightEdit'] as const) {
    ipcMain.handle(IPC_CHANNELS[operation], (event, input: WholeReviewOperationMap[typeof operation]['input']) => envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        requireRouteBook(owned, field(input, 'bookId'));
        requireManuscriptCapability(owned, input);
        const generation = owned.routeGeneration;
        const result = await service.call(operation, input);
        requireCurrentRouteGeneration(owned, generation);
        return result;
      });
    }));
  }

  // 内置内容 is read and set for the house from any window, and for a Book from its own window or one that shows no Book.
  ipcMain.handle(IPC_CHANNELS.inspectEditorialContent, (event, input: WholeReviewOperationMap['inspectEditorialContent']['input']) => envelope(async () => {
    const owned = requireSender(event);
    requireAuthority();
    const route = owned.route;
    requireDesktop(route === null || input.bookId === null || (route.kind === 'book' && route.bookId === input.bookId), 'AI7_RENDERER_BOUNDARY_INVALID');
    return service.call('inspectEditorialContent', input);
  }));
  ipcMain.handle(IPC_CHANNELS.chooseEditorialContent, (event, input: WholeReviewOperationMap['chooseEditorialContent']['input']) => envelope(async () => {
    const owned = requireSender(event);
    return serializeEffect(async () => {
      requireAuthority();
      const route = owned.route;
      requireDesktop(route === null || input.bookId === null || (route.kind === 'book' && route.bookId === input.bookId), 'AI7_RENDERER_BOUNDARY_INVALID');
      return service.call('chooseEditorialContent', input);
    });
  }));

  ipcMain.handle(IPC_CHANNELS.chooseAuthorOutlineExport, (event, input: ChooseAuthorOutlineInput) => envelope(async () => {
    const owned = requireSender(event);
    return serializeEffect(async () => {
      requireAuthority();
      requireRouteBook(owned, field(input, 'ref', 'key', 'bookId'));
      const generation = owned.routeGeneration;
      return chooseAuthorOutlineExport(input, {
        requireCurrentBook: (bookId) => { requireCurrentRouteGeneration(owned, generation); requireRouteBook(owned, bookId); },
        chooseExportDestination: (name, format) => chooseExportDestination(owned, name, format),
        // Built here from the two fields the review named: a place the renderer added to its input goes nowhere.
        exportAuthorOutline: ({ ref, digest }, destination) => service.call('exportAuthorOutline', { ref, digest, destination }),
      });
    });
  }));
}
