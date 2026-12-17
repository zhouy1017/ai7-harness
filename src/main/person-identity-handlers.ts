import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS } from '../shared/protocol.js';
import type { PersonIdentityOperationMap } from '../shared/protocol/person-identity.js';
import type { OwnedRendererWindow } from './application-types.js';
import { envelope, requireDesktop } from './handler-guards.js';
import type { ServiceClient } from './service-client.js';

/**
 * 跨书身份 (Issue #1934, protocol 211): asked and changed for the Book this window shows, or the one its 工作概览 is about to, as 人员
 * itself is. Another Book is only ever named inside such a request, as the other signature the editor chose.
 */
export function registerPersonIdentityHandlers(context: {
  requireSender: (event: IpcMainInvokeEvent | IpcMainEvent) => OwnedRendererWindow;
  serializeEffect: <Result>(operation: () => Promise<Result>) => Promise<Result>;
  requireAuthority: () => void;
  service: Pick<ServiceClient, 'call'>;
}): void {
  const { requireSender, serializeEffect, requireAuthority, service } = context;
  for (const operation of ['inspectBookPersons', 'inspectPersonProfile', 'findPersonSignatures'] as const) {
    ipcMain.handle(IPC_CHANNELS[operation], (event, input: PersonIdentityOperationMap[typeof operation]['input']) => envelope(async () => {
      const owned = requireSender(event);
      requireAuthority();
      const route = owned.route;
      requireDesktop(route === null || (route.kind === 'book' && route.bookId === input.bookId), 'AI7_RENDERER_BOUNDARY_INVALID');
      const result = await service.call(operation, input);
      requireDesktop(result.bookId === input.bookId, 'AI7_SERVICE_ROUTE_INVALID');
      return result;
    }));
  }
  ipcMain.handle(IPC_CHANNELS.changeBookPerson, (event, input: PersonIdentityOperationMap['changeBookPerson']['input']) => envelope(async () => {
    const owned = requireSender(event);
    return serializeEffect(async () => {
      requireAuthority();
      const route = owned.route;
      requireDesktop(route === null || (route.kind === 'book' && route.bookId === input.bookId), 'AI7_RENDERER_BOUNDARY_INVALID');
      const result = await service.call('changeBookPerson', input);
      requireDesktop(result.persons.bookId === input.bookId, 'AI7_SERVICE_ROUTE_INVALID');
      return result;
    });
  }));
}
