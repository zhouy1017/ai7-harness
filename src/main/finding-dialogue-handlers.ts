import {
  FINDING_DIALOGUE_CHANNELS,
  MODEL_COMPARISON_CHANNELS,
  type RendererCallResult,
  type ReviewFindingIdentity,
  type WireServiceOperationMap as ServiceOperationMap,
} from '../shared/protocol.js';
import { ServiceCallError } from './service-client.js';

type FindingOperation = keyof typeof FINDING_DIALOGUE_CHANNELS | keyof typeof MODEL_COMPARISON_CHANNELS;
const CHANNELS = { ...FINDING_DIALOGUE_CHANNELS, ...MODEL_COMPARISON_CHANNELS };
/** The two that wait for a model: asked in order, then awaited outside the window's effect queue. */
type WaitingOperation = 'followUpReviewFinding' | 'startModelComparison';
type Input<Operation extends FindingOperation> = ServiceOperationMap[Operation]['input'];
type Output<Operation extends FindingOperation> = ServiceOperationMap[Operation]['output'];
/** What these handlers read of an owned window: the two counters every route change or newer route request advances. */
interface RouteWindow { readonly routeGeneration: number; readonly routeRequestSequence: number }

export interface FindingDialogueHandlerOptions<Event, Owned extends RouteWindow> {
  readonly ipc: { handle(channel: string, handler: (event: Event, input: unknown) => Promise<RendererCallResult<unknown>>): void };
  readonly envelope: <Result>(operation: () => Promise<Result> | Result) => Promise<RendererCallResult<Result>>;
  readonly requireSender: (event: Event) => Owned;
  readonly requireAuthority: () => void;
  readonly serializeEffect: <Result>(operation: () => Promise<Result>) => Promise<Result>;
  /** The Book of the window's current route; throws when the window shows no Book. */
  readonly requireBook: (owned: Owned) => string;
  readonly requireCurrentRouteGeneration: (owned: Owned, routeGeneration: number) => void;
  readonly requireCurrentRouteReadEpoch: (owned: Owned, routeGeneration: number, routeRequestSequence: number) => void;
  readonly requireManuscriptCapability: (owned: Owned, input: { manuscriptId: string; branchId: string }) => unknown;
  /** The Review Run read within one Book: its manuscript, or `null` when the Run is not that Book's. */
  readonly readRun: (bookId: string, reviewRunId: string) => Promise<{ manuscriptId: string; branchId: string } | null>;
  readonly call: <Operation extends FindingOperation>(operation: Operation, input: Input<Operation>) => Promise<Output<Operation>>;
}

const sameFinding = (answer: ReviewFindingIdentity, input: ReviewFindingIdentity): boolean =>
  answer.reviewRunId === input.reviewRunId && answer.findingId === input.findingId;

/**
 * 审阅卡片的反馈 (#1770 C2). The four finding-dialogue operations name a Review Run and a finding but no Book, so each is
 * first held to the window's route: the Run is read within the route's Book, and a Run of any other Book is refused before
 * the finding is asked about. Every answer must name the finding that was asked, in the Book and route it was asked from.
 */
export function registerFindingDialogueHandlers<Event, Owned extends RouteWindow>(options: FindingDialogueHandlerOptions<Event, Owned>): void {
  const current = (event: Event): Owned => {
    const owned = options.requireSender(event);
    options.requireAuthority();
    return owned;
  };
  /** Refuses a malformed identity and a Run of another Book; answers the Book and the Run's own manuscript. */
  const admit = async (owned: Owned, input: ReviewFindingIdentity) => {
    if (input === null || typeof input !== 'object' || typeof input.reviewRunId !== 'string' || typeof input.findingId !== 'string') {
      throw new ServiceCallError('AI7_RENDERER_BOUNDARY_INVALID', '审阅发现的标识无效。');
    }
    const bookId = options.requireBook(owned);
    const manuscript = await options.readRun(bookId, input.reviewRunId);
    if (manuscript === null) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '审阅记录不属于当前图书工作台。');
    return { bookId, manuscript };
  };
  const bound = <Answer extends ReviewFindingIdentity>(answer: Answer, input: ReviewFindingIdentity): Answer => {
    if (!sameFinding(answer, input)) throw new ServiceCallError('AI7_SERVICE_ROUTE_INVALID', '反馈结果不属于这条审阅发现。');
    return answer;
  };
  const handle = <Operation extends FindingOperation>(operation: Operation, run: (event: Event, input: Input<Operation>) => Promise<Output<Operation>>): void =>
    options.ipc.handle(CHANNELS[operation], (event, input) => options.envelope(() => run(event, input as Input<Operation>)));

  handle('inspectReviewFindingDialogue', async (event, input) => {
    const owned = current(event);
    const { routeGeneration, routeRequestSequence } = owned;
    await admit(owned, input);
    const answer = await options.call('inspectReviewFindingDialogue', input);
    options.requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
    return { ...answer, finding: bound(answer.finding, input) };
  });

  // One follow-up waits for its answer, so that wait owns no place in the window's effect queue (as the connection test's
  // does not): it is admitted in order, started, and awaited outside the queue, where saves and other cards go on. A late
  // answer is shown only to the sender, authority, Book and route generation it was asked from; otherwise it stays in the
  // service's record, where the card reads it on return. Nothing here resends.
  const waiting = async <Operation extends WaitingOperation>(event: Event, operation: Operation, input: Input<Operation>): Promise<Output<Operation>> => {
    current(event);
    const holder = await options.serializeEffect(async () => {
      const owned = current(event);
      const routeGeneration = owned.routeGeneration;
      const { bookId } = await admit(owned, input);
      current(event);
      options.requireCurrentRouteGeneration(owned, routeGeneration);
      const result = options.call(operation, input);
      // Observe immediately without changing the promise the handler still awaits and reports.
      void result.catch(() => undefined);
      return { result, routeGeneration, bookId };
    });
    const answer = await holder.result;
    const owned = current(event);
    options.requireCurrentRouteGeneration(owned, holder.routeGeneration);
    if (options.requireBook(owned) !== holder.bookId) throw new ServiceCallError('AI7_SERVICE_ROUTE_STALE', '图书工作台路由已经更新；较早的本地结果未显示。');
    return { ...answer, finding: bound(answer.finding, input) };
  };
  handle('followUpReviewFinding', (event, input) => waiting(event, 'followUpReviewFinding', input));

  // 换模型试读 (#1937) waits as a follow-up does. Its preview and its record are reads of the window's own Book, and so is
  // the answer to a stop, which passes the waiting trial outside the effect queue.
  handle('startModelComparison', (event, input) => waiting(event, 'startModelComparison', input));
  const reading = async <Operation extends 'previewModelComparison' | 'stopModelComparison' | 'inspectModelComparison'>(event: Event, operation: Operation, input: Input<Operation>): Promise<Output<Operation>> => {
    const owned = current(event);
    const { routeGeneration, routeRequestSequence } = owned;
    await admit(owned, input);
    const answer = await options.call(operation, input);
    options.requireCurrentRouteReadEpoch(owned, routeGeneration, routeRequestSequence);
    bound(answer.finding, input);
    return answer;
  };
  handle('previewModelComparison', (event, input) => reading(event, 'previewModelComparison', input));
  handle('stopModelComparison', (event, input) => reading(event, 'stopModelComparison', input));
  handle('inspectModelComparison', (event, input) => reading(event, 'inspectModelComparison', input));

  handle('rememberReviewFindingFeedback', (event, input) => {
    current(event);
    return options.serializeEffect(async () => {
      const owned = current(event);
      const routeGeneration = owned.routeGeneration;
      await admit(owned, input);
      options.requireCurrentRouteGeneration(owned, routeGeneration);
      return options.call('rememberReviewFindingFeedback', input);
    });
  });

  // Adopting a version writes the manuscript through the governed Apply, so it is gated as 接受并应用 is: serialized with
  // every other effect and held to the window's capability for the manuscript the Run itself names.
  handle('adoptReviewFindingRevision', (event, input) => {
    current(event);
    return options.serializeEffect(async () => {
      const owned = current(event);
      const routeGeneration = owned.routeGeneration;
      const { manuscript } = await admit(owned, input);
      options.requireCurrentRouteGeneration(owned, routeGeneration);
      options.requireManuscriptCapability(owned, manuscript);
      return bound(await options.call('adoptReviewFindingRevision', input), input);
    });
  });
}
