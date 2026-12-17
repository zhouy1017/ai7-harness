import { mkdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  open: vi.fn<(window: unknown, options: unknown) => Promise<{ canceled: boolean; filePaths: string[] }>>(),
  save: vi.fn<(window: unknown, options: { defaultPath: string }) => Promise<{ canceled: boolean; filePath?: string }>>(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => process.cwd() }, BrowserWindow: {}, Menu: {}, Notification: {}, session: {}, shell: {}, nativeTheme: { on() {}, removeListener() {} },
  dialog: { showOpenDialog: native.open, showSaveDialog: native.save },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => native.handlers.set(channel, handler), on() {}, removeListener() {}, removeHandler: (channel: string) => native.handlers.delete(channel) },
}));

import { registerRendererHandlers } from '../../src/main/application.js';
import { ServiceResponseParts } from '../../src/main/service-response-parts.js';
import { ProtocolError, decodeRequest } from '../../src/service/request-frames.js';
import { oversizedResponsePayloads } from '../../src/service/response-parts.js';
import { IPC_CHANNELS, type ServiceResponse } from '../../src/shared/protocol.js';
import type { ReturnedReviewOperation, ReturnedReviewOperationMap, ReturnedReviewRendererApi } from '../../src/shared/protocol/returned-review.js';
import { LOCAL_CHECK } from '../support/review-ledger.js';

const id = (n: number): string => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BOOK = id(1), OTHER = id(2), HEX = 'a'.repeat(64), MARK = 'b'.repeat(32), PATH = resolve('作者回复.docx');
const scope = { bookId: BOOK, revisionId: id(3), runId: id(4) }, link = { bookId: BOOK, exportId: id(5), reimportRecordId: id(6), revisionId: id(3) };
const ref = { key: { ...scope, view: 'outline' as const, audience: 'author' as const }, version: 2, ledgerRevision: 3 };
const exchange = { scope, exportId: id(5), threadId: MARK }, entry = { ref: exchange, expectedRevision: 1, clientCommandId: id(7) }, terms = { appliesTo: '第一章', exceptions: '' };
const outline = { exportId: id(5), reimportRecordId: id(6), scope, claims: [{ lastId: 'judgment:1', toId: 'judgment:2' }] };
const recheck = { ...link, localCheck: LOCAL_CHECK };
const agree = { ...entry, ...terms, action: 'agree' as const, source: { kind: 'reply' as const, replyId: HEX, revision: 1 } };

/** One right request of each, as main hands it on. */
const VALID: { readonly [Name in ReturnedReviewOperation]: ReturnedReviewOperationMap[Name]['input'] } = {
  inspectReturnedReview: { bookId: BOOK }, previewReturnedLink: link, confirmReturnedLink: { ...link, clientCommandId: id(7), doubts: ['later-delivery'] },
  withdrawReturnedLink: { bookId: BOOK, confirmationId: id(8), clientCommandId: id(7), reason: '选错了' },
  compareReturned: { ...link, reviewRunId: id(4), subjects: [{ kind: 'member', id: 'mem_1' }] }, readReturnedPremises: { bookId: BOOK, ledgerId: id(9), targetRevisionId: id(3) },
  previewReplyOutline: ref, exportReplyOutline: { ref, digest: HEX, destination: PATH }, listSentOutlines: { bookId: BOOK }, receiveReturnedOutline: { bookId: BOOK, path: PATH },
  listReturnedReplies: { bookId: BOOK, exportId: id(5) }, confirmReturnedReply: { bookId: BOOK, replyId: HEX, revision: 0, source: { kind: 'other', label: '同事' }, distinct: true },
  readAgreement: exchange, listLockedAgreements: scope, listAgreedPlaces: { bookId: BOOK, branchId: id(6) }, recordAgreement: agree, acknowledgeAgreement: { ref: exchange, expectedRevision: 1, changeId: HEX },
  openReturnedOutline: outline, confirmReturnedOutline: { request: outline, digest: HEX, choices: [{ id: 'judgment:1', field: 'question', use: 'last' }], leave: ['judgment:2'] },
  inspectContinuation: { ...link, reviewRunId: id(4) }, previewContinuation: recheck, launchContinuation: { ...recheck, clientCommandId: id(7), previewed: HEX, startWhen: 'when-online', rememberedChoice: true },
  carryContinuation: { ...link, reviewRunId: id(4), subject: { kind: 'judgment', id: 'jdg_1' }, expectedOldRevision: 1, expectedRevision: 2, clientCommandId: id(7) },
};
const OPERATIONS = Object.keys(VALID) as ReturnedReviewOperation[];
const PRIVATE = ['exportReplyOutline', 'receiveReturnedOutline'] as const;
const decode = (op: string, input: unknown) => decodeRequest(Buffer.from(JSON.stringify({ id: BOOK, op, input })));

describe('the closed request shapes', () => {
  it('pass each right request unchanged and refuse an added, missing or foreign field', () => {
    for (const op of OPERATIONS) {
      expect(decode(op, VALID[op])).toEqual({ id: BOOK, op, input: VALID[op] });
      expect(() => decode(op, { ...VALID[op], delivered: true }), op).toThrow(ProtocolError);
      const [first, ...rest] = Object.entries(VALID[op]);
      expect(() => decode(op, Object.fromEntries(rest)), `${op} without ${first![0]}`).toThrow(ProtocolError);
      expect(() => decode(op, null), op).toThrow(ProtocolError);
    }
  });

  it('take no confirmation, agreement or place on a window’s word', () => {
    const wrong: Array<[ReturnedReviewOperation, unknown]> = [
      ['confirmReturnedLink', { ...VALID.confirmReturnedLink, doubts: ['lineage-elsewhere'] }], ['confirmReturnedLink', { ...VALID.confirmReturnedLink, confirmedAt: '2026-12-16' }],
      ['previewReturnedLink', { ...link, exportId: PATH }], ['withdrawReturnedLink', { ...VALID.withdrawReturnedLink, reason: '' }],
      ['compareReturned', { ...link, reimportRecordId: undefined }], ['compareReturned', { ...link, reviewRunId: null }],
      ['previewReplyOutline', { ...ref, key: { ...ref.key, audience: 'editorial' } }], ['exportReplyOutline', { ref, digest: HEX, destination: '作者回复.docx' }], ['receiveReturnedOutline', { bookId: BOOK, path: '..\\作者回复.docx' }],
      ['confirmReturnedReply', { ...VALID.confirmReturnedReply, source: { kind: 'author', label: '林晚' } }], ['readAgreement', { ...exchange, threadId: HEX }],
      ['recordAgreement', { ...agree, state: 'consensus' }], ['recordAgreement', { ...agree, source: { kind: 'editor', reason: '同意' } }], ['recordAgreement', { ...agree, action: 'propose' }], ['recordAgreement', { ...entry, action: 'reopen' }],
      ['previewContinuation', { ...recheck, scope: { kind: 'whole' } }], ['previewContinuation', { ...recheck, categoryIds: ['local-text-check'] }], ['previewContinuation', { ...recheck, startWhen: 'tonight' }], ['previewContinuation', { ...recheck, brief: {} }],
      ['launchContinuation', { ...VALID.launchContinuation, previewed: '' }], ['launchContinuation', { ...VALID.launchContinuation, executionConfig: { model: 'other' } }], ['launchContinuation', { ...VALID.launchContinuation, planEdits: { scope: [] } }],
      ['carryContinuation', { ...VALID.carryContinuation, choice: 'accept' }],
      ['openReturnedOutline', { ...outline, confirmationId: id(8) }], ['confirmReturnedOutline', { ...VALID.confirmReturnedOutline, choices: [{ id: 'judgment:1', field: 'question', use: 'hand' }] }],
    ];
    for (const [op, input] of wrong) expect(() => decode(op, input), JSON.stringify(input)).toThrow(ProtocolError);
    for (const input of [{ ...entry, ...terms, action: 'propose' }, { ...entry, action: 'reopen', reason: '再谈' }]) expect(decode('recordAgreement', input).input).toEqual(input);
    expect(decode('compareReturned', { ...link, reimportRecordId: null }).input).toEqual({ ...link, reimportRecordId: null });
  });

  it('carry a long answer across frames whole', () => {
    const response = { id: BOOK, ok: true, op: 'listReturnedReplies', result: Array.from({ length: 3_000 }, () => '作者的回复。'.repeat(200)) } as unknown as Extract<ServiceResponse, { ok: true }>;
    const parts = [...oversizedResponsePayloads(response, Buffer.from(JSON.stringify(response)))].map((part) => JSON.parse(part.toString('utf8')) as ConstructorParameters<typeof ServiceResponseParts>[2] & { part: never });
    expect(parts.length).toBeGreaterThan(1);
    const joined = new ServiceResponseParts(BOOK, 'listReturnedReplies', (parts[0] as unknown as { part: ConstructorParameters<typeof ServiceResponseParts>[2] }).part);
    expect(parts.map((part) => joined.accept(part as never)).at(-1)).toEqual(response);
  });
});

describe('the window’s calls, through the application’s own registration', () => {
  const unused = () => { throw new Error('Unexpected application effect'); };
  const call = vi.fn<(op: string, input: unknown) => Promise<unknown>>();
  const frame = {}, event = { sender: { id: 1 }, senderFrame: frame };
  let dispose: () => void, available: boolean;
  let owned: { window: unknown; bookId: string | null; route: unknown; routeGeneration: number; routeRequestSequence: number; injectedPickerPath?: string };
  const show = (bookId: string) => { owned.bookId = bookId; owned.route = { kind: 'book', bookId, manuscriptId: id(10), branchId: id(11), destination: 'manuscript' }; owned.routeGeneration += 1; };
  beforeEach(() => {
    available = true;
    for (const mock of [call, native.open, native.save]) mock.mockReset();
    call.mockImplementation(async (op) => ({ op }));
    owned = { window: { isDestroyed: () => false, webContents: { id: 1, mainFrame: frame } }, bookId: null, route: null, routeGeneration: 0, routeRequestSequence: 1 };
    show(BOOK);
    dispose = registerRendererHandlers(...[{ call }, () => owned, () => available, unused, unused, (effect: () => Promise<unknown>) => effect(), {}, unused, unused, unused, unused, unused, unused, unused, unused, {}, {}, () => false,
      () => undefined, unused, () => undefined, unused, () => false, { read: () => ({ values: { 'appearance.theme': 'system', 'onboarding.state': 'skipped' } }) }, () => [], () => [], false] as unknown as Parameters<typeof registerRendererHandlers>);
  });
  afterEach(() => { dispose(); native.handlers.clear(); });

  const CHOICES = { chooseReplyOutlineExport: { ref, digest: HEX }, chooseReturnedOutline: { bookId: BOOK } };
  const WINDOW = { ...VALID, ...CHOICES } as Record<keyof ReturnedReviewRendererApi, unknown>;
  for (const op of PRIVATE) delete (WINDOW as Record<string, unknown>)[op];
  const NAMES = Object.keys(WINDOW) as Array<keyof ReturnedReviewRendererApi>;
  const ask = (name: keyof ReturnedReviewRendererApi, input: unknown = WINDOW[name], from: unknown = event) => native.handlers.get(IPC_CHANNELS[name])!(from, input);
  const refused = (code: string) => ({ ok: false, error: { code } });
  /** The same request with every Book it names changed. */
  const elsewhere = (input: unknown): unknown => JSON.parse(JSON.stringify(input).replaceAll(BOOK, OTHER));

  it('offer every call and none that takes a place', async () => {
    expect(NAMES).toHaveLength(OPERATIONS.length);
    for (const op of PRIVATE) expect(Object.keys(IPC_CHANNELS)).not.toContain(op);
    for (const name of NAMES.filter((name) => !(name in CHOICES))) {
      expect(await ask(name), name).toEqual({ ok: true, result: { op: name } });
      expect(call).toHaveBeenLastCalledWith(name, WINDOW[name]);
    }
  });

  it('hold each call to the Book, the window and the running service, before anything is asked', async () => {
    for (const name of NAMES) {
      expect(await ask(name, elsewhere(WINDOW[name])), name).toMatchObject(refused('AI7_SERVICE_ROUTE_INVALID'));
      expect(await ask(name, {}), name).toMatchObject({ ok: false });
      expect(await ask(name, WINDOW[name], { ...event, senderFrame: {} }), name).toMatchObject(refused('DESKTOP_REQUEST_FAILED'));
    }
    available = false;
    for (const name of NAMES) expect(await ask(name), name).toMatchObject(refused('SERVICE_INTERRUPTED'));
    expect([call, native.open, native.save].map((mock) => mock.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it('give no answer to a window that has moved to another Book meanwhile', async () => {
    for (const name of NAMES) {
      show(BOOK);
      native.open.mockResolvedValue({ canceled: false, filePaths: [PATH] });
      native.save.mockResolvedValue({ canceled: false, filePath: PATH });
      call.mockImplementationOnce(async () => { show(OTHER); return { secret: true }; });
      const answer = await ask(name);
      expect(answer, name).toMatchObject(refused('AI7_SERVICE_ROUTE_STALE'));
      expect(JSON.stringify(answer)).not.toContain('secret');
    }
  });

  it('take the file and its place from the system’s own dialogs alone', async () => {
    // Whatever a window adds is not read: neither a path nor the mark of an answer.
    native.open.mockResolvedValue({ canceled: false, filePaths: [PATH] });
    expect(await ask('chooseReturnedOutline', { bookId: BOOK, exportId: id(5), path: resolve('别处.docx') })).toEqual({ ok: true, result: { op: 'receiveReturnedOutline' } });
    expect(call).toHaveBeenLastCalledWith('receiveReturnedOutline', { bookId: BOOK, exportId: id(5), path: PATH });
    expect(native.open.mock.calls[0]![1]).toMatchObject({ properties: ['openFile'], filters: [{ extensions: ['docx'] }] });
    native.save.mockResolvedValue({ canceled: false, filePath: PATH });
    expect(await ask('chooseReplyOutlineExport', { ref, digest: HEX, destination: resolve('别处.docx') })).toEqual({ ok: true, result: { op: 'exportReplyOutline' } });
    expect(call).toHaveBeenLastCalledWith('exportReplyOutline', { ref, digest: HEX, destination: PATH });
    expect(native.save.mock.calls[0]![1].defaultPath.endsWith('作者讨论提纲（可回复）.docx')).toBe(true);
  });

  it('leave everything as it was when the dialog is cancelled or the Book changed under it', async () => {
    native.open.mockResolvedValue({ canceled: true, filePaths: [] });
    native.save.mockResolvedValue({ canceled: true });
    for (const name of ['chooseReturnedOutline', 'chooseReplyOutlineExport'] as const) expect(await ask(name)).toEqual({ ok: true, result: { outcome: 'cancelled' } });
    native.open.mockImplementation(async () => { show(OTHER); return { canceled: false, filePaths: [PATH] }; });
    expect(await ask('chooseReturnedOutline')).toMatchObject(refused('AI7_SERVICE_ROUTE_STALE'));
    show(BOOK);
    native.save.mockImplementation(async () => { show(OTHER); return { canceled: false, filePath: PATH }; });
    expect(await ask('chooseReplyOutlineExport')).toMatchObject(refused('AI7_SERVICE_ROUTE_STALE'));
    expect(call).not.toHaveBeenCalled();
  });
});

// The production dispatcher itself, cut off before it starts a process: the same seam as task-launch-service-entry.test.ts.
describe('the service’s own request loop', () => {
  const adapter = resolve('.cache/service', `returned-entry-${process.pid}.mjs`);
  let respond: (context: Record<string, unknown>) => Promise<unknown>;
  beforeAll(async () => {
    await mkdir(resolve('.cache/service'), { recursive: true });
    const source = await readFile('src/service/index.ts', 'utf8'), boundary = source.lastIndexOf('\nawait run().catch(');
    await build({ stdin: { resolveDir: resolve('src/service'), sourcefile: 'index.ts', loader: 'ts', contents: `${source.slice(0, boundary)}
export const respond = (c) => dispatch(c.store, undefined, undefined, undefined, c.reviewRuns, undefined, undefined, undefined, c.request, undefined, c.policy, c.connectivity, undefined);` },
    outfile: adapter, bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24.18', logLevel: 'silent' });
    ({ respond } = await import(pathToFileURL(adapter).href) as { respond: typeof respond });
  });
  afterAll(async () => { await rm(adapter, { force: true }); });

  it('hands a started check to the review driver, lets it wait while offline, and starts nothing for a plan that is only read', async () => {
    const policy = { operationalScope: 'development-ci' }, input = VALID.launchContinuation, projection = { run: { reviewRunId: 'run', state: 'running' } };
    const drive = vi.fn(async () => undefined), preflight = vi.fn(async () => undefined), returnedReview = vi.fn(async () => ({ read: true }));
    const start = async (reading: 'online' | 'offline', state: string) => {
      const launchContinuation = vi.fn(async () => ({ projection: { run: { ...projection.run, state } }, repeated: false }));
      const answer = await respond({ policy, reviewRuns: { driveLaunch: drive }, connectivity: { planConnectivity: { reading: () => reading }, preflight }, request: { id: BOOK, op: 'launchContinuation', input },
        store: { replacementWaiting: () => false, launchContinuation, inspectReviewWorkspace: () => projection } });
      expect(launchContinuation).toHaveBeenCalledExactlyOnceWith(input, policy, reading === 'offline' ? 'when-online' : 'now');
      return answer;
    };
    expect(await start('online', 'running')).toMatchObject({ ok: true, op: 'launchContinuation', result: projection });
    expect(drive).toHaveBeenCalledExactlyOnceWith('run');
    await start('offline', 'waiting');
    await vi.waitFor(() => expect(preflight).toHaveBeenCalledOnce());
    expect(await respond({ policy, store: { replacementWaiting: () => false, returnedReview }, request: { id: BOOK, op: 'previewContinuation', input: recheck } })).toMatchObject({ ok: true, result: { read: true } });
    expect(returnedReview).toHaveBeenCalledExactlyOnceWith('previewContinuation', recheck, policy);
    expect(drive).toHaveBeenCalledOnce();
  });
});
