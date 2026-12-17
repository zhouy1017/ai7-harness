import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS, type ResolvedBookWorkbenchRoute } from '../shared/protocol.js';
import type { ChooseAuthorOutlineInput } from '../shared/protocol/delivery-drafts.js';
import type { LaunchContinuationInput } from '../shared/protocol/returned-continuation.js';
import type { ReturnedReviewOperationMap } from '../shared/protocol/returned-review.js';
import { REPLY_OUTLINE_FILE_NAME, type ReceiveReturnedInput } from '../shared/protocol/returned-threads.js';
import { chooseAuthorOutlineExport } from './author-outline-export.js';
import type { OwnedRendererWindow } from './application-types.js';
import type { NativeFilePickers } from './file-pickers.js';
import type { DispatchTaskKind, RuntimeExecutionConfig } from '../shared/runtime-execution-config.js';
import { envelope } from './handler-guards.js';
import { ServiceCallError, type ServiceClient } from './service-client.js';

/** Where each call names its Book. */
const READS = {
  inspectReturnedReview: ['bookId'], previewReturnedLink: ['bookId'], compareReturned: ['bookId'], readReturnedPremises: ['bookId'], previewReplyOutline: ['key', 'bookId'],
  listSentOutlines: ['bookId'], listReturnedReplies: ['bookId'], readAgreement: ['scope', 'bookId'], listLockedAgreements: ['bookId'], listAgreedPlaces: ['bookId'],
  openReturnedOutline: ['scope', 'bookId'], inspectContinuation: ['bookId'], previewContinuation: ['bookId'],
} as const;
const WRITES = {
  confirmReturnedLink: ['bookId'], withdrawReturnedLink: ['bookId'], confirmReturnedReply: ['bookId'], recordAgreement: ['ref', 'scope', 'bookId'], acknowledgeAgreement: ['ref', 'scope', 'bookId'],
  confirmReturnedOutline: ['request', 'scope', 'bookId'], carryContinuation: ['bookId'],
} as const;

/**
 * 返稿续审 (protocol 210). Every call is held to the Book this window's route shows, before and after the service answers, and every
 * write is serialized with the authority's other effects. The two files it touches are chosen in the system's own dialogs: a window
 * cannot name a place, and is never told one.
 */
export function registerReturnedReviewHandlers(context: {
  requireSender: (event: IpcMainInvokeEvent | IpcMainEvent) => OwnedRendererWindow;
  serializeEffect: <Result>(operation: () => Promise<Result>) => Promise<Result>;
  requireAuthority: () => void;
  requireCurrentBookRoute: (owned: OwnedRendererWindow) => Extract<ResolvedBookWorkbenchRoute, { kind: 'book' }>;
  requireCurrentRouteReadEpoch: (owned: OwnedRendererWindow, routeGeneration: number, routeRequestSequence: number) => void;
  requireCurrentRouteGeneration: (owned: OwnedRendererWindow, routeGeneration: number) => void;
  chooseExportDestination: NativeFilePickers['chooseExportDestination'];
  chooseReturnedOutlineFile: NativeFilePickers['chooseReturnedOutlineFile'];
  rememberDispatchChoice(kind: DispatchTaskKind, choice: RuntimeExecutionConfig | undefined, notice?: string): void;
  service: Pick<ServiceClient, 'call'>;
}): void {
  const { requireSender, serializeEffect, requireAuthority, requireCurrentBookRoute, requireCurrentRouteReadEpoch, requireCurrentRouteGeneration, service } = context;
  const requireRouteBook = (owned: OwnedRendererWindow, bookId: unknown): void => {
    if (requireCurrentBookRoute(owned).bookId !== bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '这项操作不属于当前图书工作台。');
  };
  const field = (input: unknown, path: readonly string[]): unknown => path.reduce<unknown>((value, key) =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined, input);

  for (const operation of Object.keys(READS) as Array<keyof typeof READS>) {
    ipcMain.handle(IPC_CHANNELS[operation], (event, input: ReturnedReviewOperationMap[typeof operation]['input']) => envelope(async () => {
      const owned = requireSender(event);
      requireAuthority();
      requireRouteBook(owned, field(input, READS[operation]));
      const generation = owned.routeGeneration, sequence = owned.routeRequestSequence;
      const result = await service.call(operation, input);
      requireCurrentRouteReadEpoch(owned, generation, sequence);
      return result;
    }));
  }

  for (const operation of Object.keys(WRITES) as Array<keyof typeof WRITES>) {
    ipcMain.handle(IPC_CHANNELS[operation], (event, input: ReturnedReviewOperationMap[typeof operation]['input']) => envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        requireRouteBook(owned, field(input, WRITES[operation]));
        const generation = owned.routeGeneration;
        const result = await service.call(operation, input);
        requireCurrentRouteGeneration(owned, generation);
        return result;
      });
    }));
  }

  // The start of a check is a review's start: it keeps the choice of model for the next one as `launchReviewRun` does.
  ipcMain.handle(IPC_CHANNELS.launchContinuation, (event, input: LaunchContinuationInput) => envelope(async () => {
    const owned = requireSender(event);
    return serializeEffect(async () => {
      requireAuthority();
      requireRouteBook(owned, field(input, ['bookId']));
      const generation = owned.routeGeneration;
      const result = await service.call('launchContinuation', input);
      if (input.executionConfig !== undefined) context.rememberDispatchChoice('review-run', input.executionConfig, result.launchNotice);
      requireCurrentRouteGeneration(owned, generation);
      return result;
    });
  }));

  ipcMain.handle(IPC_CHANNELS.chooseReplyOutlineExport, (event, input: ChooseAuthorOutlineInput) => envelope(async () => {
    const owned = requireSender(event);
    return serializeEffect(async () => {
      requireAuthority();
      requireRouteBook(owned, field(input, ['ref', 'key', 'bookId']));
      const generation = owned.routeGeneration;
      return chooseAuthorOutlineExport(input, {
        requireCurrentBook: (bookId) => { requireCurrentRouteGeneration(owned, generation); requireRouteBook(owned, bookId); },
        chooseExportDestination: (_name, format) => context.chooseExportDestination(owned, REPLY_OUTLINE_FILE_NAME, format),
        // Built here from the two fields the review named: a place the renderer added to its input goes nowhere.
        exportAuthorOutline: ({ ref, digest }, destination) => service.call('exportReplyOutline', { ref, digest, destination }),
      });
    });
  }));

  ipcMain.handle(IPC_CHANNELS.chooseReturnedOutline, (event, input: ReceiveReturnedInput) => envelope(async () => {
    const owned = requireSender(event);
    return serializeEffect(async () => {
      requireAuthority();
      const { bookId, exportId } = input;
      requireRouteBook(owned, bookId);
      const generation = owned.routeGeneration;
      const path = await context.chooseReturnedOutlineFile(owned);
      if (path === undefined) return { outcome: 'cancelled' as const };
      // The dialog may have stood open while the window moved to another Book.
      requireAuthority();
      requireCurrentRouteGeneration(owned, generation);
      requireRouteBook(owned, bookId);
      const result = await service.call('receiveReturnedOutline', { bookId, ...(exportId !== undefined && { exportId }), path });
      requireCurrentRouteGeneration(owned, generation);
      return result;
    });
  }));
}
