import type { ReviewRunProjection, ReviewWorkspaceProjection } from '../../shared/protocol.js';
import type { ReturnedReviewView } from '../../shared/protocol/returned-review.js';
import type { ReviewLedgerDecisionChoice, ReviewLedgerJudgmentProjection, ReviewLedgerProjection } from '../../shared/protocol/review-ledger.js';
import type { ReviewModelTiers, RuntimeExecutionConfig, TaskLaunchPreviewProjection } from '../../shared/runtime-execution-config.js';
import type { BookBriefFields } from '../../shared/protocol/book-brief.js';
import type { BriefView, ReworkOffer, StartPlan, StartReady, StartRequest, WorkbenchCommands, WorkbenchHost, WorkbenchPartPlace, WorkbenchPartScope, WorkbenchScope } from './contract.js';
import { briefOverride, explainFeedback, fullReviewCandidates, isFullReview, isUnderWay, judgmentOrder, leadOf, readsCurrentText, sendBlock, rebasedBrief, recordedBrief, type FeedbackAnswer, type Lead } from './facts.js';

/**
 * The workbench's one state, with no framework and no DOM (Issue #1886): the Preact view and the native view draw the same value and
 * call the same methods, so withdrawing the component trial changes the view alone. Text being typed is never state a view redraws:
 * it lives in `drafts`, which survives a remount and a restart.
 */
export type WorkbenchPanel = 'judgments' | 'tasks';
export type TasksSurface = 'commission' | 'progress';

export interface CommissionState {
  readonly maxTotalTokens: number | null;
  /** The text the editor confirmed has no chapter titles, as the service named it. */
  readonly confirmedWithoutChapters: string | null;
  readonly executionConfig: RuntimeExecutionConfig;
  readonly rememberedChoice: boolean;
  /** The model settings were read, so a start binds what the chooser shows. */
  readonly modelRead: boolean;
  /** Why they could not be read, so no recipient is known; `null` while they are being read or once they are. */
  readonly modelProblem: string | null;
  readonly preview: { readonly state: 'reading' | 'ready' | 'failed'; readonly value: TaskLaunchPreviewProjection | null; readonly problem: string | null };
  readonly launching: boolean;
  readonly problem: string | null;
}

export interface BriefState {
  readonly view: BriefView;
  /** The editor's own fields once one was changed here; `null` while they are the saved ones. */
  readonly edited: BookBriefFields | null;
  readonly saving: boolean;
  readonly problem: string | null;
}

export interface FeedbackState { readonly answer: FeedbackAnswer | null; readonly offer: ReworkOffer | null; readonly sending: boolean; readonly problem: string | null }

export interface WorkbenchState {
  readonly workspace: ReviewWorkspaceProjection | null;
  readonly full: ReviewRunProjection | null;
  readonly ledger: (ReviewLedgerProjection & { readonly syncPending?: boolean }) | null;
  readonly plan: StartPlan | null;
  readonly readProblem: string | null;
  readonly panel: WorkbenchPanel;
  readonly surface: TasksSurface;
  readonly delivering: boolean;
  readonly comparing: boolean;
  readonly returns: ReturnedReviewView | null;
  readonly brief: BriefState | null;
  readonly commission: CommissionState;
  readonly continuing: boolean;
  /** The reading order on screen: fixed when first shown, so a background update never moves what the editor is reading. */
  readonly order: ReadonlyArray<string>;
  readonly arrived: number;
  readonly showAll: boolean;
  readonly expandedId: string | null;
  readonly side: 'primary' | 'counterexample';
  /** A choice under way or refused. A refused one is named beside the three choices and is never recorded by itself. */
  readonly deciding: null | { readonly id: string; readonly choice: ReviewLedgerDecisionChoice; readonly problem: string | null };
  readonly feedback: Readonly<Record<string, FeedbackState>>;
}

/** What outlives one mount of the workbench, by Book. */
export interface WorkbenchMemory {
  readonly panel: WorkbenchPanel;
  readonly surface: TasksSurface;
  readonly expandedId: string | null;
  readonly showAll: boolean;
  readonly maxTotalTokens: number | null;
  readonly drafts: Readonly<Record<string, string>>;
  readonly reworks: Readonly<Record<string, number>>;
  /** The changed brief beside the saved one it was changed from. */
  readonly briefEdit: { readonly version: number; readonly from: BookBriefFields; readonly fields: BookBriefFields } | null;
  /** Each part's own place, for the revision and review it was left on. */
  readonly parts: Readonly<Record<string, { readonly scope: WorkbenchPartScope; readonly place: WorkbenchPartPlace }>>;
}
export interface WorkbenchMemoryStore { read(bookId: string): WorkbenchMemory | null; write(bookId: string, memory: WorkbenchMemory): void | 'session-only' }

export const FIRST_JUDGMENTS = 12;
const POLL_FIRST_MS = 1_000, POLL_LAST_MS = 5_000;
const NO_FEEDBACK: FeedbackState = { answer: null, offer: null, sending: false, problem: null };
/** Refusals of a start that only a new plan can answer: its recipients, or the manuscript it was made for, are not the ones shown. */
const START_AGAIN_FROM_PLAN: ReadonlySet<string> = new Set(['REVIEW_PREVIEW_CHANGED', 'REVIEW_PREVIEW_REQUIRED', 'COMPREHENSIVE_REVIEW_UNCONFIRMED', 'COMPREHENSIVE_REVIEW_BLOCKED']);
const NOTHING_READ = { state: 'reading', value: null, problem: null } as const;

export interface WorkbenchStoreOptions {
  readonly scope: WorkbenchScope;
  readonly commands: WorkbenchCommands;
  readonly host: WorkbenchHost;
  readonly memory: WorkbenchMemoryStore;
  readonly visible?: () => boolean;
}

export class WorkbenchStore {
  #state: WorkbenchState;
  #listeners = new Set<() => void>();
  #destroyed = false;
  #held = false;
  #waiting: Array<(state: WorkbenchState) => WorkbenchState> = [];
  #reading = 0;
  #previewing = 0;
  #readTiers: (() => Promise<ReviewModelTiers>) | null = null;
  #poll: ReturnType<typeof setTimeout> | undefined;
  #pollMs = POLL_FIRST_MS;
  #drafts: Map<string, string>;
  #reworks: Map<string, number>;
  /** One command identity per unchanged request: a second press, or a retry after an unknown answer, names the same start. */
  #start: { key: string; id: string } | null = null;
  #localStart: string | null = null;

  constructor(readonly options: WorkbenchStoreOptions) {
    const kept = options.memory.read(options.scope.bookId);
    this.#drafts = new Map(Object.entries(kept?.drafts ?? {}));
    this.#reworks = new Map(Object.entries(kept?.reworks ?? {}));
    this.#briefEdit = kept?.briefEdit ?? null;
    this.#parts = { ...kept?.parts };
    this.#state = {
      workspace: null, full: null, ledger: null, plan: null, readProblem: null,
      panel: kept?.panel ?? 'tasks', surface: kept?.surface ?? 'commission', delivering: false, comparing: false, returns: null, brief: null,
      commission: { maxTotalTokens: kept?.maxTotalTokens ?? null, confirmedWithoutChapters: null, executionConfig: {}, rememberedChoice: false, modelRead: false, modelProblem: null, preview: NOTHING_READ, launching: false, problem: null },
      continuing: false, order: [], arrived: 0, showAll: kept?.showAll ?? false, expandedId: kept?.expandedId ?? null, side: 'primary', deciding: null, feedback: {},
    };
  }
  #briefEdit: WorkbenchMemory['briefEdit'];
  #parts: Record<string, WorkbenchMemory['parts'][string]>;

  /** What a part of another owner is bound to: one ledger's Book, revision and review. */
  partScope(): WorkbenchPartScope | null {
    if (this.#state.ledger?.syncPending || this.#state.readProblem) return null;
    const key = this.#state.ledger?.key;
    return key === undefined ? null : { bookId: key.bookId, revisionId: key.manuscriptRevisionId, runId: key.primaryReviewRunId };
  }
  partPlace(name: string, scope: WorkbenchPartScope): WorkbenchPartPlace | null {
    const kept = this.#parts[name];
    return kept?.scope.bookId === scope.bookId && kept.scope.revisionId === scope.revisionId && kept.scope.runId === scope.runId ? kept.place : null;
  }
  keepPartPlace(name: string, scope: WorkbenchPartScope, place: WorkbenchPartPlace): void { this.#parts[name] = { scope, place }; this.#remember(); }

  get(): WorkbenchState { return this.#state; }
  get host(): WorkbenchHost { return this.options.host; }
  get canRework(): boolean { return this.options.commands.ledger?.rework !== undefined; }
  get hasBrief(): boolean { return this.options.commands.brief !== undefined; }
  subscribe(listener: () => void): () => void { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }
  get subscribers(): number { return this.#listeners.size; }

  lead(): Lead | null {
    const { workspace, full, ledger, plan, returns } = this.#state;
    const revision = workspace?.manuscript?.revisionId;
    const hasReturn = !!returns?.deliveries.length && returns.returns.some(record => {
      const link = returns.confirmations.find(c => c.reimportRecordId === record.reimportRecordId);
      if (!link) return record.revisionId === revision;
      return link.state === 'standing' && !link.problem && link.latestRevisionId === revision &&
        !link.reviews.some(review => review.revisionId === revision);
    });
    return leadOf({ workspace, full, ledger, plan, canDeliver: this.host.mountDelivery !== undefined,
      hasReturn });
  }

  #returnRead = 0;
  async readReturns(): Promise<void> {
    const { returned } = this.host;
    if (!returned?.inspectReturnedReview || this.#destroyed) return;
    const read = ++this.#returnRead;
    const { bookId } = this.options.scope;
    try {
      const records = await returned.inspectReturnedReview({ bookId });
      if (read === this.#returnRead) this.useReturns(records);
    } catch {
      if (!this.#destroyed && read === this.#returnRead) this.host.setStatus('返稿记录暂时没有读到。请打开返稿对照重新核对。', 'error');
    }
  }
  useReturns(returns: ReturnedReviewView): void {
    if (returns.bookId !== this.options.scope.bookId || returns.confirmations.some(c => c.bookId !== returns.bookId)) {
      throw new Error('返稿记录与本书不符。请回到书库打开对应图书，再核对送达和返稿。');
    }
    this.#returnRead++;
    this.#set(state => ({ ...state, returns }), true);
  }
  compareReturn(): void {
    this.#set(state => ({ ...state, panel: 'tasks', surface: 'progress', comparing: true, delivering: false }));
  }

  destroy(): void {
    this.#destroyed = true;
    if (this.#poll !== undefined) clearTimeout(this.#poll);
    this.#listeners.clear();
    this.#waiting = [];
  }

  // ---- What the editor is typing ----------------------------------------------------------------------------------

  /** A composition is under way: results that arrive wait, so no node under the input method is redrawn (§14.3). */
  hold(): void { this.#held = true; }
  release(): void {
    if (!this.#held) return;
    this.#held = false;
    const waiting = this.#waiting;
    this.#waiting = [];
    if (waiting.length > 0 && !this.#destroyed) this.#write(waiting.reduce((state, change) => change(state), this.#state));
  }
  draft(key: string, initial = ''): string { return this.#drafts.get(key) ?? initial; }
  setDraft(key: string, text: string, keepEmpty = false): void {
    if (text === '' && !keepEmpty) this.#drafts.delete(key); else this.#drafts.set(key, text);
    this.#remember();
  }

  #set(change: (state: WorkbenchState) => WorkbenchState, arrived = false): void {
    if (this.#destroyed) return;
    if (arrived && this.#held) { this.#waiting.push(change); return; }
    this.#write(change(this.#state));
  }
  #write(next: WorkbenchState): void {
    if (next === this.#state) return;
    this.#state = next;
    this.#remember();
    for (const listener of [...this.#listeners]) listener();
  }
  #warnedLocal = false;
  #remember(): void {
    const { panel, surface, expandedId, showAll, commission, brief } = this.#state;
    const briefEdit = brief === null ? this.#briefEdit : brief.edited === null ? null : { version: brief.view.version, from: brief.view.fields, fields: brief.edited };
    this.#briefEdit = briefEdit;
    const retention = this.options.memory.write(this.options.scope.bookId, { panel, surface, expandedId, showAll, maxTotalTokens: commission.maxTotalTokens,
      drafts: Object.fromEntries(this.#drafts), reworks: Object.fromEntries(this.#reworks), briefEdit, parts: { ...this.#parts } });
    const unsaved = retention === 'session-only' && (this.#drafts.size > 0 || briefEdit !== null);
    if (unsaved && !this.#warnedLocal) this.host.setStatus('草稿过大或本机暂时无法保存，仅在当前窗口保留。关闭前请复制未保存的文字。', 'error');
    this.#warnedLocal = unsaved;
  }
  #commission(change: Partial<CommissionState>): void { this.#set((state) => ({ ...state, commission: { ...state.commission, ...change } })); }

  // ---- Reading ----------------------------------------------------------------------------------------------------

  /** A result belongs here only while this workbench stands and names this Book's manuscript. */
  #mine(workspace: ReviewWorkspaceProjection): boolean {
    return !this.#destroyed && workspace.bookId === this.options.scope.bookId && (workspace.manuscript === null || workspace.manuscript.manuscriptId === this.options.scope.manuscriptId);
  }

  async refresh(): Promise<void> {
    const reading = ++this.#reading;
    const current = (): boolean => !this.#destroyed && reading === this.#reading;
    const { commands } = this.options;
    try {
      const workspace = await commands.readReview(null);
      if (!current() || !this.#mine(workspace)) return;
      const full = await this.#readFull(workspace);
      if (!current()) return;
      const ledger = full === null || isUnderWay(full) || commands.ledger === undefined ? null : await commands.ledger.read({ revisionId: full.manuscript.revisionId, reviewRunId: full.reviewRunId });
      if (!current()) return;
      const plan = workspace.manuscript === null || full !== null && isUnderWay(full) ? null : await commands.readPlan(workspace, this.#state.commission.confirmedWithoutChapters);
      if (!current()) return;
      // A Book that has had its whole review opens on how it stands, not on a form to start another.
      this.#set((state) => ({ ...this.#withLedger(state, ledger), workspace, full, plan: plan ?? state.plan, readProblem: null, surface: state.workspace === null && full !== null ? 'progress' : state.surface }), true);
      this.#follow(full);
    } catch (error) {
      // What was read stays on screen; only the line says the newest reading is missing.
      if (current()) this.#set((state) => ({ ...state, readProblem: this.host.errorMessage(error, '审阅记录暂时没有读到') }), true);
    }
  }

  async #readFull(workspace: ReviewWorkspaceProjection): Promise<ReviewRunProjection | null> {
    if (workspace.run !== null && isFullReview(workspace.run)) return workspace.run;
    for (const reviewRunId of fullReviewCandidates(workspace).filter((id) => id !== workspace.run?.reviewRunId)) {
      const opened = await this.options.commands.readReview(reviewRunId);
      if (!this.#mine(opened)) return null;
      if (opened.run !== null && isFullReview(opened.run)) return opened.run;
    }
    return null;
  }

  #withLedger(state: WorkbenchState, ledger: ReviewLedgerProjection | null): WorkbenchState {
    if (ledger === null) return { ...state, ledger, order: [], arrived: 0 };
    if (state.ledger?.key.ledgerId === ledger.key.ledgerId && state.ledger.revision > ledger.revision) return state;
    const ids = judgmentOrder(ledger.judgments);
    const known = new Set(state.order);
    const same = state.ledger?.key.ledgerId === ledger.key.ledgerId;
    const reading = same && state.order.length > 0;
    const order = reading ? state.order.filter((id) => ids.includes(id)) : ids;
    return { ...state, ledger, order, arrived: reading ? ids.filter((id) => !known.has(id)).length : 0, expandedId: state.expandedId !== null && ids.includes(state.expandedId) ? state.expandedId : null };
  }

  #follow(full: ReviewRunProjection | null): void {
    if (this.#poll !== undefined) clearTimeout(this.#poll);
    this.#poll = undefined;
    if (full === null || full.state !== 'running' || this.#destroyed) { this.#pollMs = POLL_FIRST_MS; return; }
    this.#poll = setTimeout(() => {
      if (this.options.visible?.() === false) { this.#follow(full); return; }
      void this.refresh();
    }, this.#pollMs);
    this.#pollMs = Math.min(POLL_LAST_MS, this.#pollMs + 1_000);
  }

  // ---- Moving about -----------------------------------------------------------------------------------------------

  show(panel: WorkbenchPanel, surface: TasksSurface = this.#state.surface): void {
    this.#set((state) => ({ ...state, panel, surface, delivering: false, comparing: false }));
    if (panel === 'tasks' && surface === 'commission') void this.openCommission();
  }
  deliver(): void { if (this.host.mountDelivery !== undefined) this.#set((state) => ({ ...state, panel: 'tasks', surface: 'progress', delivering: true, comparing: false })); }
  toggle(id: string): void { this.#set((state) => ({ ...state, expandedId: state.expandedId === id ? null : id, side: 'primary' })); }
  /** 正文里的通读标记 opens its judgement: expanded, and past the first twelve when it stands there. */
  openJudgment(id: string): void {
    this.#set((state) => ({ ...state, panel: 'judgments', delivering: false, comparing: false, expandedId: id, side: 'primary', showAll: state.showAll || state.order.indexOf(id) >= FIRST_JUDGMENTS }));
  }
  showSide(side: WorkbenchState['side']): void { this.#set((state) => ({ ...state, side })); }
  showEvery(): void { this.#set((state) => ({ ...state, showAll: true })); }
  /** 显示新判断: the editor takes the new reading order. */
  takeArrived(): void { this.#set((state) => ({ ...state, order: state.ledger === null ? [] : judgmentOrder(state.ledger.judgments), arrived: 0 })); }

  // ---- 委托 ---------------------------------------------------------------------------------------------------------

  async openCommission(): Promise<void> {
    const { commands } = this.options;
    const { workspace } = this.#state;
    if (workspace === null || workspace.manuscript === null) return;
    if (commands.brief !== undefined && this.#state.brief === null) await this.#readBrief();
    try {
      const plan = await commands.readPlan(workspace, this.#state.commission.confirmedWithoutChapters);
      this.#set((state) => ({ ...state, plan }));
    } catch (error) { this.#commission({ problem: this.host.errorMessage(error, '暂时不能核对这份稿件能否审阅') }); return; }
    await this.preview();
  }

  /** 重新看计划: the manuscript and its plan are read once more, and only what is then on screen can be started. */
  async planAgain(): Promise<void> { this.#commission({ problem: null }); await this.openCommission(); }

  /** The same brief, model, offline choice and limits as the commission. Only the continuation reads its own plan. */
  async continuationRequest(confirm?: string): Promise<StartRequest | null> {
    const { commands } = this.options;
    const { workspace, full, commission } = this.#state;
    const refusal = sendBlock(this.#state);
    if (refusal) throw new Error(refusal);
    if (!workspace?.manuscript || full && isUnderWay(full) || commission.launching) throw new Error('请先核对正在进行的审阅。');
    if (!workspace.newReview.available) throw new Error(workspace.newReview.unavailableReason ?? '暂时不能新建审阅。');
    if (!commission.modelRead) throw new Error(commission.modelProblem ?? '还没有读到模型设置，请稍后重试。');
    if (this.#readTiers) throw new Error('续审请先统一指定本次模型，再查看续审计划。');
    if (commands.brief && !this.#state.brief) await this.#readBrief();
    if (this.#destroyed) return null;
    if (commands.brief && !this.#state.brief) throw new Error('没有读到本书编辑简报，请重新读取。');
    if (confirm) this.#commission({ confirmedWithoutChapters: confirm });
    const plan = await commands.readPlan(workspace, this.#state.commission.confirmedWithoutChapters);
    this.#set(state => ({ ...state, plan }));
    if (this.#destroyed || plan.state !== 'ready') return null;
    const blocked = plan.checks.find(check => check.unavailable);
    if (blocked) throw new Error(blocked.label + '：' + blocked.unavailable);
    return this.#request(plan);
  }

  acceptContinuation(launched: ReviewWorkspaceProjection): void {
    if (!this.#mine(launched) || !launched.run) throw new Error('尚未核实开始结果，请查看本书的审阅任务。');
    this.#started(launched);
    this.show('tasks', 'progress');
  }

  async #readBrief(): Promise<void> {
    try {
      const view = await this.options.commands.brief!.read();
      const kept = this.#briefEdit;
      this.#set((state) => ({ ...state, brief: { view, edited: state.brief?.edited ?? (kept === null ? null : rebasedBrief(kept.from, view.fields, kept.fields)), saving: false,
        problem: kept !== null && kept.version !== view.version ? '书本档案里的简报有了新版本。下面仍是你刚才改的，请核对后再开始。' : null } }));
    } catch (error) { this.#commission({ problem: this.host.errorMessage(error, '没有读到本书编辑简报') }); }
  }

  editBrief(change: Partial<BookBriefFields>): void {
    this.#set((state) => state.brief === null ? state : { ...state, brief: { ...state.brief, edited: { ...(state.brief.edited ?? state.brief.view.fields), ...change }, problem: null } });
  }
  async saveBrief(): Promise<void> {
    const { brief } = this.#state;
    if (brief === null || brief.edited === null || brief.saving) return;
    this.#set((state) => ({ ...state, brief: { ...brief, saving: true, problem: null } }));
    try {
      const view = await this.options.commands.brief!.save(recordedBrief(brief.edited), brief.view.version);
      this.#set((state) => ({ ...state, brief: { view, edited: null, saving: false, problem: null } }));
      this.host.setStatus('本书编辑简报已保存', 'success');
    } catch (error) {
      await this.#briefChanged(this.host.errorMessage(error, '简报没有保存'));
    }
  }
  /** Reads the newest saved brief under the editor's own changes, which stay exactly as typed. */
  async #briefChanged(problem: string): Promise<void> {
    try {
      const view = await this.options.commands.brief!.read();
      this.#set((state) => ({ ...state, brief: { view, edited: state.brief?.edited == null ? null : rebasedBrief(state.brief.view.fields, view.fields, state.brief.edited), saving: false, problem } }));
    } catch { this.#set((state) => state.brief === null ? state : { ...state, brief: { ...state.brief, saving: false, problem } }); }
  }

  setExecution(executionConfig: RuntimeExecutionConfig, rememberedChoice: boolean, readTiers: (() => Promise<ReviewModelTiers>) | null = null): void {
    this.#previewing += 1;
    this.#readTiers = readTiers;
    this.#commission({ executionConfig, rememberedChoice, modelRead: true, modelProblem: null, preview: NOTHING_READ });
    if (this.#state.plan?.state === 'ready' && this.#state.panel === 'tasks' && this.#state.surface === 'commission') void this.preview();
  }
  /** Without the settings or the editor's last choice there is no recipient to plan for: the plan and the start wait, the local check does not. */
  setModelProblem(modelProblem: string): void {
    this.#previewing += 1;
    this.#commission({ modelProblem, modelRead: false, preview: NOTHING_READ });
  }
  setBudget(maxTotalTokens: number | null): void { this.#commission({ maxTotalTokens }); void this.preview(); }
  async confirmWithoutChapters(): Promise<void> {
    const { plan } = this.#state;
    if (plan?.state !== 'needs-confirmation') return;
    this.#commission({ confirmedWithoutChapters: plan.manuscript });
    await this.openCommission();
  }

  #request(plan: StartReady): StartRequest {
    const { brief, commission, workspace } = this.#state;
    const override = brief === null || brief.edited === null ? null : briefOverride(brief.view.fields, brief.edited);
    return { plan, brief: brief === null ? null : { expectedVersion: brief.view.version, ...(override === null ? {} : { onlyThisRun: override }) }, maxTotalTokens: commission.maxTotalTokens,
      executionConfig: commission.executionConfig, rememberedChoice: commission.rememberedChoice, waitForNetwork: workspace?.connectivity === 'offline' };
  }

  async preview(): Promise<void> {
    const { plan } = this.#state;
    // Never planned on a guess: `setExecution` asks for the plan once it is known who would receive it.
    if (plan?.state !== 'ready' || this.#state.commission.launching || !this.#state.commission.modelRead) return;
    const asked = ++this.#previewing;
    this.#commission({ preview: { ...this.#state.commission.preview, state: 'reading', problem: null } });
    try {
      if (!(await this.host.settle())) { if (asked === this.#previewing) this.#commission({ preview: { state: 'failed', value: null, problem: '稿件里还有没写完的字，写完后再读取计划。' } }); return; }
      const request = this.#request(plan);
      const reviewModelTiers = await this.#readTiers?.();
      if (asked !== this.#previewing) return;
      const value = await this.options.commands.previewStart(reviewModelTiers === undefined ? request : { ...request, reviewModelTiers });
      if (asked !== this.#previewing) return;
      // A plan that names no recipients cannot be held to them, so it is none: the editor is told, and asks for it again.
      this.#commission({ preview: value.startReceipt === undefined ? { state: 'failed', value: null, problem: '这次没有取得有效的计划，还不能开始。你填的内容都在，请重新看计划。' } : { state: 'ready', value, problem: null } });
    } catch (error) {
      if (asked === this.#previewing) this.#commission({ preview: { state: 'failed', value: null, problem: this.host.errorMessage(error, '计划暂时没有读到') } });
    }
  }

  async start(): Promise<boolean> {
    const { plan, commission } = this.#state;
    const previewed = commission.preview.state === 'ready' ? commission.preview.value?.startReceipt : undefined;
    if (sendBlock(this.#state) || plan?.state !== 'ready' || commission.launching || !commission.modelRead || previewed === undefined || plan.checks.some((check) => check.unavailable !== null)) return false;
    const generation = this.#previewing;
    this.#commission({ launching: true, problem: null });
    try {
      if (!(await this.host.settle())) { this.#commission({ launching: false, problem: '稿件里还有没保存的改动，请先处理再开始。' }); return false; }
      const reviewModelTiers = await this.#readTiers?.();
      if (generation !== this.#previewing || this.#destroyed) {
        this.#commission({ launching: false, problem: '模型选择已变化，请重新查看计划。' }); return false;
      }
      const refusal = sendBlock(this.#state);
      if (refusal || this.#state.plan !== plan) { this.#commission({ launching: false, problem: refusal ?? '请重新核对计划。' }); return false; }
      const request = { ...this.#request(plan), previewed, ...(reviewModelTiers === undefined ? {} : { reviewModelTiers }) };
      const key = JSON.stringify(request);
      if (this.#start?.key !== key) this.#start = { key, id: crypto.randomUUID() };
      const launched = await this.options.commands.start(request, this.#start.id);
      if (!this.#mine(launched) || launched.run === null) throw new Error('没有读到已经开始的审阅');
      this.#start = null;
      this.#started(launched);
      return true;
    } catch (error) {
      const code = this.host.errorCode(error);
      if (code !== null && START_AGAIN_FROM_PLAN.has(code)) {
        // Nothing started and nothing was sent. The plan on screen no longer says who would receive it, so it goes; the editor asks for the next.
        const said = this.host.errorMessage(error, '计划已经变化，没有开始。');
        this.#commission({ launching: false, problem: said, preview: { state: 'failed', value: null, problem: '请重新看计划。' } });
        if (code.startsWith('COMPREHENSIVE_REVIEW_')) await this.#readPlanAgain();
        return false;
      }
      const stale = code === 'BOOK_BRIEF_CHANGED';
      const problem = stale ? '简报刚有了新版本，这次没有开始。请核对后再开始。' : `${this.host.errorMessage(error, '没有开始')}。再按一次会先核对同一次启动，不会重复开始。`.replace('。。', '。');
      this.#commission({ launching: false, problem });
      if (stale) await this.#briefChanged('书本档案里的简报有了新版本，请核对。');
      return false;
    }
  }

  /** The manuscript moved under its plan: what may start now is asked again, and a confirmation of other text is gone. */
  async #readPlanAgain(): Promise<void> {
    const { workspace } = this.#state;
    if (workspace === null) return;
    this.#commission({ confirmedWithoutChapters: null });
    try { const plan = await this.options.commands.readPlan(workspace, null); this.#set((state) => ({ ...state, plan })); } catch { /* The refusal stays on screen. */ }
  }

  #started(launched: ReviewWorkspaceProjection): void {
    const run = launched.run!;
    // A reading asked before the start knows nothing of it.
    this.#reading += 1;
    this.#set((state) => ({ ...state, workspace: launched, full: isFullReview(run) ? run : state.full, ledger: null, order: [], arrived: 0, surface: 'progress',
      brief: state.brief === null ? null : { ...state.brief, edited: null }, commission: { ...state.commission, launching: false, problem: null, preview: NOTHING_READ } }));
    this.host.started(run.reviewRunId);
    this.host.setStatus(launched.launchNotice ?? '已经开始', 'success');
    this.#pollMs = POLL_FIRST_MS;
    this.#follow(run);
  }

  async startLocalCheck(): Promise<void> {
    const { workspace, commission } = this.#state;
    if (workspace === null || commission.launching) return;
    this.#commission({ launching: true, problem: null });
    try {
      if (!(await this.host.settle())) { this.#commission({ launching: false, problem: '稿件里还有没保存的改动，请先处理再开始。' }); return; }
      this.#localStart ??= crypto.randomUUID();
      const launched = await this.options.commands.startLocalCheck(workspace, this.#localStart);
      if (!this.#mine(launched) || launched.run === null) throw new Error('没有读到已经开始的检查');
      this.#localStart = null;
      this.#commission({ launching: false });
      this.host.started(launched.run.reviewRunId);
      this.host.setStatus('本地文字检查已经开始，只在这台电脑上读取', 'success');
      await this.refresh();
    } catch (error) { this.#commission({ launching: false, problem: this.host.errorMessage(error, '本地检查没有开始') }); }
  }

  canContinue(): boolean {
    const { full, workspace, continuing, ledger } = this.#state;
    return !this.#destroyed && !continuing && !!full?.canContinue && !!workspace && readsCurrentText(full, workspace) &&
      !sendBlock(this.#state) && (!ledger || ledger.freshness.state === 'current');
  }

  async continueRun(): Promise<void> {
    const { full } = this.#state;
    if (!full || !this.canContinue()) return;
    this.#set((state) => ({ ...state, continuing: true, readProblem: null }));
    try {
      const continued = await this.options.commands.continueRun(full.reviewRunId);
      if (!this.#mine(continued) || continued.run?.reviewRunId !== full.reviewRunId || this.#state.full?.reviewRunId !== full.reviewRunId || !isFullReview(continued.run)) {
        this.#set(state => ({ ...state, continuing: false, readProblem: '还不能核实本轮是否已经继续。请重新读取审阅记录，避免重复发送。' }));
        return;
      }
      this.#reading += 1;
      this.#set((state) => ({ ...state, continuing: false, workspace: continued, full: continued.run, ledger: null }));
      this.host.started(full.reviewRunId);
      this.#follow(continued.run);
    } catch (error) { this.#set((state) => ({ ...state, continuing: false, readProblem: this.host.errorMessage(error, '没有继续') })); }
  }

  // ---- 判断 ---------------------------------------------------------------------------------------------------------

  judgment(id: string): ReviewLedgerJudgmentProjection | null { return this.#state.ledger?.judgments.find((entry) => entry.judgmentId === id) ?? null; }
  /** Revision 0 is a reading of a review with no ledger yet, and a changed manuscript's ledger speaks for its own text only. */
  canDecide(): boolean {
    const { ledger } = this.#state;
    return !this.#state.readProblem && ledger !== null && !ledger.syncPending && ledger.revision > 0 && ledger.revision === ledger.latestRevision && ledger.freshness.state === 'current';
  }

  async decide(id: string, choice: ReviewLedgerDecisionChoice): Promise<void> {
    const { ledger, deciding } = this.#state;
    const commands = this.options.commands.ledger;
    if (ledger === null || commands === undefined || !this.canDecide() || deciding !== null && deciding.problem === null) return;
    this.#reading++;
    this.#set((state) => ({ ...state, deciding: { id, choice, problem: null } }));
    let problem: string | null = null;
    const key = { revisionId: ledger.key.manuscriptRevisionId, reviewRunId: ledger.key.primaryReviewRunId };
    try {
      await commands.decide({ ledgerId: ledger.key.ledgerId, expectedRevision: ledger.revision, clientCommandId: crypto.randomUUID(), subject: { kind: 'judgment', id }, choice, note: null });
    } catch (error) { problem = this.host.errorMessage(error, '这次选择没有记录'); }
    try {
      const next = await commands.read(key);
      if (this.#destroyed || this.#state.ledger?.key.ledgerId !== ledger.key.ledgerId) return;
      const recorded = next?.judgments.find((entry) => entry.judgmentId === id)?.decision ?? null;
      // The answer was lost but the choice stands in the ledger: the record decides, not the lost answer.
      if (problem !== null && recorded?.choice === choice && recorded.revision > ledger.revision) problem = null;
      this.#set((state) => ({ ...(state.ledger?.key.ledgerId === ledger.key.ledgerId && next !== null ? this.#withLedger(state, next) : state), deciding: problem === null ? null : { id, choice, problem } }));
    } catch (error) {
      this.#set((state) => ({ ...state, deciding: { id, choice, problem: problem ?? this.host.errorMessage(error, '已经提交，但没有读回记录，请重新读取后核对') } }));
    }
  }

  #feedback(id: string, change: Partial<FeedbackState>): void {
    this.#set((state) => ({ ...state, feedback: { ...state.feedback, [id]: { ...(state.feedback[id] ?? NO_FEEDBACK), ...change } } }));
  }
  reworks(id: string): number { return this.#reworks.get(id) ?? 0; }

  /** Local facts first. Only then, and only where this build can, what another version would read and cost. */
  async giveFeedback(id: string): Promise<void> {
    const text = this.draft(`feedback:${id}`).trim();
    const judgment = this.judgment(id);
    const { ledger, brief } = this.#state;
    if (text === '' || judgment === null || ledger === null) return;
    this.#feedback(id, { answer: explainFeedback(judgment, ledger, brief?.view.fields ?? null), offer: null, problem: null });
    const rework = this.options.commands.ledger?.rework;
    if (rework === undefined) return;
    try { const offer = await rework.offer(id, text); this.#feedback(id, { offer }); } catch (error) { this.#feedback(id, { problem: this.host.errorMessage(error, '暂时不能重新生成') }); }
  }

  async rework(id: string): Promise<void> {
    const rework = this.options.commands.ledger?.rework;
    const feedback = this.#state.feedback[id];
    const text = this.draft(`feedback:${id}`).trim();
    if (!this.canDecide() || rework === undefined || feedback?.offer?.permitted !== true || feedback.sending || text === '') return;
    this.#feedback(id, { sending: true, problem: null });
    try {
      await rework.send(id, text, crypto.randomUUID());
      this.#reworks.set(id, this.reworks(id) + 1);
      this.setDraft(`feedback:${id}`, '');
      this.#feedback(id, NO_FEEDBACK);
      await this.refresh();
    } catch (error) { this.#feedback(id, { sending: false, problem: this.host.errorMessage(error, '没有重新生成') }); }
  }
}

/** A, R and Enter on a judgement, for both views: they press what the card shows, and only while the card itself has the focus (§14.3). */
export function judgmentKeys(store: WorkbenchStore, id: string, event: KeyboardEvent): void {
  // A letter in a field, a button's own Enter and a composition are not the card's keys.
  if (event.target !== event.currentTarget || event.isComposing || event.keyCode === 229 || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'Enter') { event.preventDefault(); store.toggle(id); return; }
  const choice = store.get().expandedId !== id ? null : event.key.toLowerCase() === 'a' ? 'accept' : event.key.toLowerCase() === 'r' ? 'reject' : null;
  if (choice !== null) { event.preventDefault(); void store.decide(id, choice); }
}
