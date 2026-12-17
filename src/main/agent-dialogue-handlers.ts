import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import {
  IPC_CHANNELS,
  type AgentWorkspaceProjection,
  type AgentWorkspaceProposalSetInput,
  type AskAboutSelectionInput,
  type ConvertDialogueToChangeSuggestionInput,
  type DialogueAttemptInput,
  type DialogueProjection,
  type InspectAiEditLocksInput,
  type InspectDialogueInput,
  type InspectFastInteractionRequestInput,
  type InspectScopedAiEditInput,
  type PolishSelectionInput,
  type PromoteAnswerToTaskIntentDraftInput,
  type PromoteTaskIntentDraftInput,
  type ProposeAgentWorkspaceChangeSetInput,
  type ResolvedBookWorkbenchRoute,
  type SaveTaskIntentDraftInput,
  type SetAiEditLocksInput,
  type StartScopedAiEditInput,
  type TaskIntentDraftProjection,
  type InspectTaskIntentDraftsInput,
} from '../shared/protocol.js';
import type { RuntimeExecutionConfig, DispatchTaskKind } from '../shared/runtime-execution-config.js';
import { ServiceCallError, type ServiceClient } from './service-client.js';
import { envelope, requireDesktop } from './handler-guards.js';
import type { EditorResourceCapability, ManuscriptCapability, OwnedRendererWindow } from './application-types.js';

/**
 * The route-bound conversations and Agent work of a Book window: asking about a selection, Task Intent Drafts, the Agent
 * 工作区, 润色, and the 🔒 locks and scoped AI edits. Every call is the route's Book's, never the renderer's.
 */
export function registerDialogueAndAgentHandlers(context: {
  requireSender: (event: IpcMainInvokeEvent | IpcMainEvent) => OwnedRendererWindow;
  requireAuthority: () => void;
  requireCurrentBookRoute: (owned: OwnedRendererWindow) => Extract<ResolvedBookWorkbenchRoute, { kind: 'book' }>;
  requireCurrentRouteReadEpoch: (owned: OwnedRendererWindow, routeGeneration: number, routeRequestSequence: number) => void;
  requireCurrentRouteGeneration: (owned: OwnedRendererWindow, routeGeneration: number) => void;
  requireManuscriptCapability: (owned: OwnedRendererWindow, input: { manuscriptId: string; branchId: string }) => ManuscriptCapability;
  rememberEditorResource: (owned: OwnedRendererWindow, kind: EditorResourceCapability['kind'], id: string, seed: Omit<EditorResourceCapability, 'kind' | 'id' | 'routeGeneration'>) => void;
  rememberDispatchChoice: (kind: DispatchTaskKind, choice: RuntimeExecutionConfig | undefined, notice?: string) => void;
  service: ServiceClient;
  serializeEffect: <Result>(operation: () => Promise<Result>) => Promise<Result>;
}): void {
  const { requireSender, requireAuthority, requireCurrentBookRoute, requireCurrentRouteReadEpoch, requireCurrentRouteGeneration, requireManuscriptCapability,
    rememberEditorResource, rememberDispatchChoice, service, serializeEffect } = context;
  // 就这段提问… (Issue #52, S17a; UI ADR 0014): a dialogue of the route's Book. Asking takes the exact selection of the
  // manuscript this window holds and the question; the renderer names neither the Book nor anything sent.
  const requireDialogueOfRoute = (route: { bookId: string }, result: DialogueProjection): DialogueProjection => {
    if (result.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '对话不属于当前图书工作台。');
    return result;
  };
  ipcMain.handle(IPC_CHANNELS.askAboutSelection, (event, input: AskAboutSelectionInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object' && input.selection !== null && typeof input.selection === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        requireManuscriptCapability(owned, input.selection);
        const result = await service.call('askAboutSelection', { bookId: route.bookId, selection: input.selection, question: input.question });
        requireCurrentRouteGeneration(owned, routeGeneration);
        return requireDialogueOfRoute(route, result);
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.inspectDialogue, (event, input: InspectDialogueInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      requireAuthority();
      const route = requireCurrentBookRoute(owned);
      const routeGeneration = owned.routeGeneration;
      const routeRequestSequence = owned.routeRequestSequence;
      const result = await service.call('inspectDialogue', { bookId: route.bookId, dialogueId: input.dialogueId, afterFragment: input.afterFragment });
      requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
      return requireDialogueOfRoute(route, result);
    }),
  );
  for (const operation of ['stopDialogueAnswer', 'continueDialogueAnswer', 'regenerateDialogueAnswer'] as const) {
    ipcMain.handle(IPC_CHANNELS[operation], (event, input: DialogueAttemptInput) =>
      envelope(async () => {
        const owned = requireSender(event);
        requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
        return serializeEffect(async () => {
          requireAuthority();
          const route = requireCurrentBookRoute(owned);
          const routeGeneration = owned.routeGeneration;
          const result = await service.call(operation, { bookId: route.bookId, dialogueId: input.dialogueId, attemptId: input.attemptId,
            ...(operation === 'continueDialogueAnswer' && input.question !== undefined ? { question: input.question } : {}) });
          requireCurrentRouteGeneration(owned, routeGeneration);
          return requireDialogueOfRoute(route, result);
        });
      }),
    );
  }
  ipcMain.handle(IPC_CHANNELS.convertDialogueToChangeSuggestion, (event, input: ConvertDialogueToChangeSuggestionInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        const result = await service.call('convertDialogueToChangeSuggestion', {
          bookId: route.bookId, dialogueId: input.dialogueId, attemptId: input.attemptId, proposedText: input.proposedText, rationale: input.rationale,
        });
        requireCurrentRouteGeneration(owned, routeGeneration);
        requireDialogueOfRoute(route, result.dialogue);
        return result;
      });
    }),
  );
  // Task Intent Drafts (Issue #423, wave 10 slice 7a; #52 S17b): the route's Book always, never the renderer's; a draft read or
  // saved is the route's Book's, and 准备计划 starts the existing preparation job of the kind the draft resolves to.
  const requireDraftOfRoute = (route: { bookId: string }, draft: TaskIntentDraftProjection): TaskIntentDraftProjection => {
    if (draft.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '任务意图草稿不属于当前图书工作台。');
    return draft;
  };
  ipcMain.handle(IPC_CHANNELS.inspectTaskIntentDrafts, (event, input: Omit<InspectTaskIntentDraftsInput, 'bookId'>) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      requireAuthority();
      const route = requireCurrentBookRoute(owned);
      const routeGeneration = owned.routeGeneration;
      const routeRequestSequence = owned.routeRequestSequence;
      const result = await service.call('inspectTaskIntentDrafts', { bookId: route.bookId, draftId: input.draftId });
      requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
      if (result.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '任务意图草稿不属于当前图书工作台。');
      for (const draft of result.drafts) requireDraftOfRoute(route, draft);
      return result;
    }),
  );
  ipcMain.handle(IPC_CHANNELS.saveTaskIntentDraft, (event, input: Omit<SaveTaskIntentDraftInput, 'bookId'>) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object' && input.target !== null && typeof input.target === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        // A newly pinned range is the exact selection of the manuscript this window holds (TASK-003).
        if (input.target.kind === 'ranges') {
          for (const range of input.target.ranges) if (range !== null && typeof range === 'object' && range.kind === 'new') requireManuscriptCapability(owned, range.span);
        }
        const result = await service.call('saveTaskIntentDraft', {
          bookId: route.bookId, draftId: input.draftId, expectedOrdinal: input.expectedOrdinal, origin: input.origin, goal: input.goal,
          target: input.target, outcomeClass: input.outcomeClass, ...(input.procedurePin === undefined ? {} : { procedurePin: input.procedurePin }),
        });
        requireCurrentRouteGeneration(owned, routeGeneration);
        return requireDraftOfRoute(route, result);
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.promoteTaskIntentDraft, (event, input: Omit<PromoteTaskIntentDraftInput, 'bookId'>) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const result = await service.call('promoteTaskIntentDraft', {
          bookId: route.bookId, draftId: input.draftId, versionId: input.versionId, choice: input.choice,
          ...(input.writing === undefined ? {} : { writing: input.writing }),
        });
        const operation = result.kind === 'baseline-analysis-preparation' ? 'baseline-analysis'
          : result.kind === 'review-run-preparation' ? 'review-run' : result.kind === 'writing-preparation' ? 'writing' : null;
        if (operation === null) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '准备计划的结果类型无效。');
        rememberEditorResource(owned, 'job', result.jobId, { operation, bookId: route.bookId, manuscriptId: null, branchId: null });
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.promoteAnswerToTaskIntentDraft, (event, input: Omit<PromoteAnswerToTaskIntentDraftInput, 'bookId'>) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        const result = await service.call('promoteAnswerToTaskIntentDraft', { bookId: route.bookId, dialogueId: input.dialogueId, attemptId: input.attemptId });
        requireCurrentRouteGeneration(owned, routeGeneration);
        return requireDraftOfRoute(route, result);
      });
    }),
  );
  // Agent 工作区 (Issue #90, wave 13 slice 13a; UI ADR 0015): always the route's Book, never the renderer's. A round takes the
  // exact selection of the manuscript this window holds and the instruction; promotion and 放弃 name only the held round.
  const requireWorkspaceOfRoute = (route: { bookId: string }, result: AgentWorkspaceProjection): AgentWorkspaceProjection => {
    if (result.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', 'Agent 工作区不属于当前图书工作台。');
    return result;
  };
  ipcMain.handle(IPC_CHANNELS.inspectAgentWorkspace, (event) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireAuthority();
      const route = requireCurrentBookRoute(owned);
      const routeGeneration = owned.routeGeneration;
      const routeRequestSequence = owned.routeRequestSequence;
      const result = await service.call('inspectAgentWorkspace', { bookId: route.bookId });
      requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
      return requireWorkspaceOfRoute(route, result);
    }),
  );
  ipcMain.handle(IPC_CHANNELS.proposeAgentWorkspaceChangeSet, (event, input: ProposeAgentWorkspaceChangeSetInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object' && input.selection !== null && typeof input.selection === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        requireManuscriptCapability(owned, input.selection);
        const result = await service.call('proposeAgentWorkspaceChangeSet', { bookId: route.bookId, selection: input.selection, instruction: input.instruction });
        requireCurrentRouteGeneration(owned, routeGeneration);
        return requireWorkspaceOfRoute(route, result);
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.promoteAgentWorkspaceProposals, (event, input: AgentWorkspaceProposalSetInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        const result = await service.call('promoteAgentWorkspaceProposals', { bookId: route.bookId, proposalSetId: input.proposalSetId });
        requireCurrentRouteGeneration(owned, routeGeneration);
        if (result.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', 'Agent 工作区不属于当前图书工作台。');
        requireWorkspaceOfRoute(route, result.workspace);
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.discardAgentWorkspaceProposals, (event, input: AgentWorkspaceProposalSetInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        const result = await service.call('discardAgentWorkspaceProposals', { bookId: route.bookId, proposalSetId: input.proposalSetId });
        requireCurrentRouteGeneration(owned, routeGeneration);
        return requireWorkspaceOfRoute(route, result);
      });
    }),
  );
  // 润色这段 (Issue #842): the exact selection of the manuscript this window holds, of the route's Book; the renderer names
  // neither the Book nor anything sent. Its request, and a regeneration's, are read again bound to the route's Book.
  ipcMain.handle(IPC_CHANNELS.inspectFastInteractionRoutes, (event) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireAuthority();
      const route = requireCurrentBookRoute(owned);
      const routeGeneration = owned.routeGeneration;
      const routeRequestSequence = owned.routeRequestSequence;
      const result = await service.call('inspectFastInteractionRoutes', { bookId: route.bookId });
      requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
      if (result.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '润色和重新生成的可用情况不属于当前图书工作台。');
      return result;
    }),
  );
  ipcMain.handle(IPC_CHANNELS.polishSelection, (event, input: PolishSelectionInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object' && input.selection !== null && typeof input.selection === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        requireManuscriptCapability(owned, input.selection);
        const result = await service.call('polishSelection', { bookId: route.bookId, selection: input.selection });
        requireCurrentRouteGeneration(owned, routeGeneration);
        if (result.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '润色不属于当前图书工作台。');
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.inspectFastInteractionRequest, (event, input: InspectFastInteractionRequestInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      requireAuthority();
      const route = requireCurrentBookRoute(owned);
      const routeGeneration = owned.routeGeneration;
      const routeRequestSequence = owned.routeRequestSequence;
      const result = await service.call('inspectFastInteractionRequest', { bookId: route.bookId, requestId: input.requestId });
      requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
      const bookId = result.kind === 'editorial-polish' ? result.polish.bookId : result.regeneration.bookId;
      if (bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '这次请求不属于当前图书工作台。');
      return result;
    }),
  );
  // 🔒 锁定 and 就选中部分让 AI 修改 (Issue #1412): a manuscript this window holds, of the route's Book; a scoped edit is read
  // again bound to the route's Book.
  ipcMain.handle(IPC_CHANNELS.inspectAiEditLocks, (event, input: InspectAiEditLocksInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      requireAuthority();
      requireManuscriptCapability(owned, input);
      return service.call('inspectAiEditLocks', { manuscriptId: input.manuscriptId, branchId: input.branchId });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.setAiEditLocks, (event, input: SetAiEditLocksInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        requireManuscriptCapability(owned, input);
        return service.call('setAiEditLocks', { manuscriptId: input.manuscriptId, branchId: input.branchId, targets: input.targets,
          locked: input.locked, expectedLocksDigest: input.expectedLocksDigest });
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.startScopedAiEdit, (event, input: StartScopedAiEditInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      return serializeEffect(async () => {
        requireAuthority();
        const route = requireCurrentBookRoute(owned);
        const routeGeneration = owned.routeGeneration;
        requireManuscriptCapability(owned, input);
        const result = await service.call('startScopedAiEdit', { bookId: route.bookId, manuscriptId: input.manuscriptId, branchId: input.branchId,
          baseRevisionId: input.baseRevisionId, expectedJournalSequence: input.expectedJournalSequence, expectedLocksDigest: input.expectedLocksDigest,
          instruction: input.instruction, scope: input.scope, ...(input.clientCommandId === undefined ? {} : { clientCommandId: input.clientCommandId }),
          ...(input.executionConfig === undefined ? {} : { executionConfig: input.executionConfig }),
          ...(input.rememberedChoice === undefined ? {} : { rememberedChoice: input.rememberedChoice }),
          ...(input.shownDefault === undefined ? {} : { shownDefault: input.shownDefault }) });
        try {
          requireCurrentRouteGeneration(owned, routeGeneration);
          if (result.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', 'AI 局部修改不属于当前图书工作台。');
          if (input.executionConfig !== undefined) rememberDispatchChoice('scoped-ai-edit', input.executionConfig, result.launchNotice);
        } catch (error) {
          // The command already committed. A retry must replay it, even if route validation or preference storage failed.
          throw new ServiceCallError('SERVICE_RESPONSE_COMMITTED', error instanceof Error ? error.message : '任务已经启动，请重试读取这次任务。');
        }
        return result;
      });
    }),
  );
  ipcMain.handle(IPC_CHANNELS.inspectScopedAiEdit, (event, input: InspectScopedAiEditInput) =>
    envelope(async () => {
      const owned = requireSender(event);
      requireDesktop(input !== null && typeof input === 'object', 'AI7_RENDERER_BOUNDARY_INVALID');
      requireAuthority();
      const route = requireCurrentBookRoute(owned);
      const routeGeneration = owned.routeGeneration;
      const routeRequestSequence = owned.routeRequestSequence;
      const result = await service.call('inspectScopedAiEdit', { bookId: route.bookId, requestId: input.requestId });
      requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
      if (result.bookId !== route.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '这次请求不属于当前图书工作台。');
      return result;
    }),
  );
}
