import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { IPC_CHANNELS, type ServiceWireJobProjection as ServiceJobProjection, type WireServiceOperationMap as ServiceOperationMap } from '../shared/protocol.js';
import { ServiceCallError, type ServiceClient } from './service-client.js';
import { envelope } from './handler-guards.js';
import type { EditorResourceCapability, ManuscriptCapability, OwnedRendererWindow } from './application-types.js';

/** 查找与替换 of the manuscript this window holds: the search, its results, the replacement preview and its commit, and the jobs that carry them. */
export function registerSearchAndReplacementHandlers(context: {
  requireSender: (event: IpcMainInvokeEvent | IpcMainEvent) => OwnedRendererWindow;
  requireAuthority: () => void;
  requireManuscriptCapability: (owned: OwnedRendererWindow, input: { manuscriptId: string; branchId: string }) => ManuscriptCapability;
  requireEditorResource: (owned: OwnedRendererWindow, kind: EditorResourceCapability['kind'], id: string) => EditorResourceCapability;
  requireResourceIdentity: (capability: { bookId: string; manuscriptId: string | null; branchId: string | null }, result: { manuscriptId: string; branchId: string }) => void;
  rememberEditorResource: (owned: OwnedRendererWindow, kind: EditorResourceCapability['kind'], id: string, seed: Omit<EditorResourceCapability, 'kind' | 'id' | 'routeGeneration'>) => void;
  rememberJobResources: (owned: OwnedRendererWindow, job: ServiceJobProjection, seed: Omit<EditorResourceCapability, 'kind' | 'id' | 'routeGeneration'>) => void;
  resourceSeed: (capability: ManuscriptCapability | EditorResourceCapability, operation?: EditorResourceCapability['operation']) => Omit<EditorResourceCapability, 'kind' | 'id' | 'routeGeneration'>;
  resourceCapabilityKey: (kind: EditorResourceCapability['kind'], id: string) => string;
  captureReimportJob: (owned: OwnedRendererWindow, job: ServiceJobProjection) => void;
  requireCurrentRouteReadEpoch: (owned: OwnedRendererWindow, routeGeneration: number, routeRequestSequence: number) => void;
  service: ServiceClient;
  serializeEffect: <Result>(operation: () => Promise<Result>) => Promise<Result>;
}): void {
  const { requireSender, requireAuthority, requireManuscriptCapability, requireEditorResource, requireResourceIdentity, rememberEditorResource, rememberJobResources,
    resourceSeed, resourceCapabilityKey, captureReimportJob, requireCurrentRouteReadEpoch, service, serializeEffect } = context;
  ipcMain.handle(IPC_CHANNELS.startSearch, (event, input: ServiceOperationMap['startSearch']['input']) =>
    envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        const manuscript = requireManuscriptCapability(owned, input);
        const result = await service.call('startSearch', input);
        rememberJobResources(owned, result, resourceSeed(manuscript, 'search'));
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.pollServiceJob, (event, input: ServiceOperationMap['pollServiceJob']['input']) =>
    envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        const capability = requireEditorResource(owned, 'job', input.jobId);
        const result = await service.call('pollServiceJob', input);
        if (result.jobId !== input.jobId) {
          throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', '后台编辑操作结果标识不一致。');
        }
        rememberJobResources(owned, result, resourceSeed(capability));
        captureReimportJob(owned, result);
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.cancelServiceJob, (event, input: ServiceOperationMap['cancelServiceJob']['input']) =>
    envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        const capability = requireEditorResource(owned, 'job', input.jobId);
        const result = await service.call('cancelServiceJob', input);
        if (result.jobId !== input.jobId) {
          throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', '后台编辑操作结果标识不一致。');
        }
        rememberJobResources(owned, result, resourceSeed(capability));
        captureReimportJob(owned, result);
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.getSearchResults, (event, input: ServiceOperationMap['getSearchResults']['input']) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireAuthority();
      const capability = requireEditorResource(owned, 'search', input.searchId);
      const routeGeneration = owned.routeGeneration;
      const routeRequestSequence = owned.routeRequestSequence;
      const result = await service.call('getSearchResults', input);
      requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
      if (result.searchId !== input.searchId) {
        throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', '搜索结果标识不一致。');
      }
      requireResourceIdentity(capability, result);
      return result;
    }),
  );
  ipcMain.handle(IPC_CHANNELS.prepareReplacement, (event, input: ServiceOperationMap['prepareReplacement']['input']) =>
    envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        const capability = requireEditorResource(owned, 'search', input.searchId);
        const result = await service.call('prepareReplacement', input);
        if (result.searchId !== input.searchId) {
          throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', '替换预览的搜索标识不一致。');
        }
        requireResourceIdentity(capability, result);
        rememberEditorResource(owned, 'preview', result.previewId, {
          ...resourceSeed(capability, 'replacement'),
          manuscriptId: result.manuscriptId,
          branchId: result.branchId,
        });
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.freezeReplacement, (event, input: ServiceOperationMap['freezeReplacement']['input']) =>
    envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        const capability = requireEditorResource(owned, 'preview', input.previewId);
        const result = await service.call('freezeReplacement', input);
        if (result.previewId !== input.previewId) {
          throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', '冻结替换预览标识不一致。');
        }
        requireResourceIdentity(capability, result);
        rememberEditorResource(owned, 'preview', result.previewId, {
          ...resourceSeed(capability, 'replacement'),
          manuscriptId: result.manuscriptId,
          branchId: result.branchId,
        });
        return result;
      });
    }),
  );
  ipcMain.handle(
    IPC_CHANNELS.dismissReplacementPreview,
    (event, input: ServiceOperationMap['dismissReplacementPreview']['input']) =>
      envelope(async () => {
        const owned = requireSender(event);
        return serializeEffect(async () => {
          requireAuthority();
          requireEditorResource(owned, 'preview', input.previewId);
          const result = await service.call('dismissReplacementPreview', input);
          if (result.previewId !== input.previewId) {
            throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', '取消替换预览标识不一致。');
          }
          owned.editorResourceCapabilities.delete(resourceCapabilityKey('preview', input.previewId));
          return result;
        });
      }),
  );
  ipcMain.handle(
    IPC_CHANNELS.startReplacementCommit,
    (event, input: ServiceOperationMap['startReplacementCommit']['input']) =>
      envelope(async () => {
        const owned = requireSender(event);
        return serializeEffect(async () => {
          requireAuthority();
          const capability = requireEditorResource(owned, 'preview', input.previewId);
          const result = await service.call('startReplacementCommit', input);
          rememberJobResources(owned, result, resourceSeed(capability, 'replacement'));
          return result;
        });
      }),
  );
  ipcMain.handle(IPC_CHANNELS.commitReplacement, (event, input: ServiceOperationMap['commitReplacement']['input']) =>
    envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        const capability = requireEditorResource(owned, 'preview', input.previewId);
        const result = await service.call('commitReplacement', input);
        if (result.previewId !== input.previewId || capability.branchId !== result.branchId) {
          throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', '替换提交结果不属于当前稿件分支。');
        }
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.commitReplacementRevisions, (event, input: ServiceOperationMap['commitReplacementRevisions']['input']) =>
    envelope(async () => {
      const owned = requireSender(event);
      return serializeEffect(async () => {
        requireAuthority();
        requireEditorResource(owned, 'preview', input.previewId);
        const result = await service.call('commitReplacementRevisions', input);
        if (result.previewId !== input.previewId) throw new ServiceCallError('AI7_EDITOR_CAPABILITY_INVALID', '替换提交结果不属于当前稿件分支。');
        return result;
      });
    }),
  );
}
