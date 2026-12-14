import { describe, expect, it } from 'vitest';
import type { RemoteExecutionRoute } from '../../src/service/provider/egress-gate.js';
import { SEARCH_BACKENDS } from '../../src/service/provider/search-backends.js';
import {
  afterNativeFailure,
  chooseWebAccess,
  nativeRequests,
  nativeToolVerified,
  nativeWebOf,
  type SearchSettings,
} from '../../src/service/provider/web-access.js';
import { CONFIGURED_ROUTE_IDS } from '../../src/shared/provider-configuration.generated.js';

// ADR 0110 (#1771 W1): which source a task's search and page reading use. The decision is pure, so the whole matrix runs
// here without a store, a credential or a request.

type Row = SearchSettings['connections'][number];
const shipped = SEARCH_BACKENDS.filter((backend) => backend.shipped).map((backend) => backend.id as string);
const [first, second, third] = shipped as [string, string, string];
/** Every shipped service has a row; `keyed` names the ones with a saved key. */
const settings = (keyed: string[], selected = first, alwaysUseSelected = false): SearchSettings => ({
  alwaysUseSelected,
  connections: [...shipped].reverse().map((backendId): Row => ({ backendId, selected: backendId === selected, selectedAt: '2026-12-12T00:00:00.000Z',
    credentialReference: keyed.includes(backendId) ? `reference-${backendId}` : null, credentialOperationState: keyed.includes(backendId) ? 'ready' : 'missing' })),
});
const allowed = { search: true, read: true };
const choose = (route: RemoteExecutionRoute, model: string, use: SearchSettings, permission = allowed) => chooseWebAccess({ permission, native: nativeWebOf(route, model), settings: use });

const BOTH = [['anthropic-claude', 'claude-opus-5-5'], ['google-gemini', 'gemini-4-argon'], ['google-gemini', 'gemini-4-hydrogen'], ['deepseek-open-platform', 'deepseek-flash']] as const;
const SEARCH_ONLY = ['openai-platform', 'gpt-6.2-sol'] as const;
const NEITHER = [
  // The same models behind a gateway have only what the gateway documents, which is nothing.
  ['opencode-go-gemini', 'gemini-4-argon'], ['opencode-go', 'deepseek-v4.1-flash'], ['opencode-go', 'deepseek-flash'], ['opencode-zen-messages', 'claude-opus-5-5'],
  // On a provider with native tools, a model its page does not name has none.
  ['google-gemini', 'gemini-2.5-pro'], ['deepseek-open-platform', 'deepseek-v4-pro'], ['anthropic-claude', 'claude-opus-9'], ['openai-platform', 'gpt-4.1-nano'],
] as const;

describe('choosing web access for a permitted task', () => {
  it.each(BOTH)('uses both of the model\'s own tools on %s/%s and no saved service', (route, model) => {
    const choice = choose(route, model, settings(shipped));
    expect(choice).toMatchObject({ search: { source: 'model-native' }, read: { source: 'model-native' }, originalPages: 'this-computer' });
    for (const backendId of shipped) expect(JSON.stringify(choice)).not.toContain(backendId);
  });

  it('reads pages on this computer for a model that only searches', () => {
    expect(choose(...SEARCH_ONLY, settings(shipped))).toMatchObject({
      search: { source: 'model-native', tool: { definition: { type: 'web_search' } } }, read: { source: 'this-computer' }, originalPages: 'this-computer' });
  });

  it('searches with the saved service for a model that only reads pages', () => {
    // No declared channel is like this today, so the declaration is the Claude one without its search.
    const native = { ...nativeWebOf('anthropic-claude', 'claude-opus-5-5'), search: null, searchWithRead: null };
    const choice = chooseWebAccess({ permission: allowed, native, settings: settings([second]) });
    expect(choice).toMatchObject({ search: { source: 'configured-backend', backendId: second }, read: { source: 'model-native' }, originalPages: 'this-computer' });
    expect(chooseWebAccess({ permission: allowed, native, settings: settings([]) })).toMatchObject({ search: { source: 'setup-required' }, read: { source: 'model-native' } });
    expect(nativeRequests(choice, { functionTools: true, structuredOutput: false })).toEqual({ withTask: ['read'], onTheirOwn: [] });
  });

  it('keeps the model\'s own reading when only its search is replaced', () => {
    expect(choose('anthropic-claude', 'claude-opus-5-5', settings([second], second, true))).toMatchObject({
      search: { source: 'configured-backend', backendId: second }, read: { source: 'model-native' }, searchWithRead: null });
  });

  it.each(NEITHER)('goes straight to the saved service on %s/%s', (route, model) => {
    expect(nativeWebOf(route, model)).toEqual({ search: null, read: null, searchWithRead: null });
    expect(choose(route, model, settings([first]))).toEqual({
      search: { source: 'configured-backend', backendId: first }, read: { source: 'this-computer' }, originalPages: 'this-computer', searchWithRead: null });
  });

  it('takes the next saved service in the default order, and asks for setup only when none is saved', () => {
    expect(choose('opencode-go', 'glm-5.3', settings([third, second])).search).toEqual({ source: 'configured-backend', backendId: second });
    expect(choose('opencode-go', 'glm-5.3', settings([])).search).toEqual({ source: 'setup-required', backendId: null });
    // A missing key is never a reason to ask a model that searches by itself.
    expect(choose('anthropic-claude', 'claude-opus-5-5', settings([])).search.source).toBe('model-native');
  });

  it('follows the editor\'s own choice of service and substitutes nothing for it', () => {
    expect(choose(...SEARCH_ONLY, settings(shipped, third, true)).search).toEqual({ source: 'configured-backend', backendId: third });
    expect(choose(...SEARCH_ONLY, settings([first], third, true)).search).toEqual({ source: 'setup-required', backendId: third });
  });
});

describe('the task\'s own permission', () => {
  const every = [...BOTH, SEARCH_ONLY, ...NEITHER];

  it('gives no model any web source without it, whatever is saved or switched on', () => {
    for (const [route, model] of every) for (const use of [settings(shipped), settings(shipped, second, true), settings([])]) {
      expect(choose(route, model, use, { search: false, read: false }), `${route}/${model}`).toEqual({
        search: { source: 'not-permitted' }, read: { source: 'not-permitted' }, originalPages: 'none', searchWithRead: null });
    }
  });

  it('is applied to search and reading apart', () => {
    for (const [route, model] of every) {
      expect(choose(route, model, settings(shipped), { search: true, read: false }), `${route}/${model}`).toMatchObject({ read: { source: 'not-permitted' }, originalPages: 'none' });
      expect(choose(route, model, settings(shipped), { search: false, read: true }).search, `${route}/${model}`).toEqual({ source: 'not-permitted' });
    }
  });
});

describe('after the model\'s own ability fails', () => {
  const after = (ability: 'search' | 'read', failures: number, editorSwitched: boolean, keyed: string[] = shipped, route: RemoteExecutionRoute = 'anthropic-claude', model = 'claude-opus-5-5') =>
    afterNativeFailure({ choice: choose(route, model, settings(keyed)), ability, failures, editorSwitched, settings: settings(keyed) });

  it('retries once with the same ability, then stops and offers the switch', () => {
    for (const ability of ['search', 'read'] as const) expect(after(ability, 1, false)).toEqual({ next: 'retry-native' });
    expect(after('search', 2, false)).toEqual({ next: 'continue-unverified', offer: { source: 'configured-backend', backendId: first } });
    expect(after('read', 2, false)).toEqual({ next: 'continue-unverified', offer: { source: 'this-computer' } });
  });

  it('never reaches a saved service without the editor\'s press, however often it fails', () => {
    for (let failures = 1; failures <= 5; failures += 1) expect(after('search', failures, false).next).not.toBe('switch');
    expect(after('search', 1, true)).toEqual({ next: 'retry-native' });
    expect(after('search', 2, true)).toEqual({ next: 'switch', to: { source: 'configured-backend', backendId: first } });
  });

  it('offers setup when there is nothing to switch to, and a press does not change that', () => {
    const nothing = { next: 'continue-unverified', offer: { source: 'setup-required', backendId: null } };
    expect(after('search', 2, false, [])).toEqual(nothing);
    expect(after('search', 2, true, [])).toEqual(nothing);
  });

  it('is not the path for a model without the ability', () => {
    expect(() => after('search', 1, false, shipped, 'opencode-go', 'glm-5.3')).toThrow('WEB_ACCESS_NOT_A_NATIVE_FAILURE');
    expect(() => after('read', 1, false, shipped, ...SEARCH_ONLY)).toThrow('WEB_ACCESS_NOT_A_NATIVE_FAILURE');
  });
});

describe('carrying native tools beside the task\'s own request', () => {
  const requests = (route: RemoteExecutionRoute, model: string, functionTools: boolean, structuredOutput = false) => nativeRequests(choose(route, model, settings([])), { functionTools, structuredOutput });

  it('joins the task where the vendor states the combination and steps aside where it does not', () => {
    expect(requests('anthropic-claude', 'claude-opus-5-5', true)).toEqual({ withTask: ['search', 'read'], onTheirOwn: [] });
    expect(requests('anthropic-claude', 'claude-opus-5-5', true, true)).toEqual({ withTask: [], onTheirOwn: [['search', 'read']] });
    expect(requests('google-gemini', 'gemini-4-argon', true, true)).toEqual({ withTask: ['search', 'read'], onTheirOwn: [] });
    expect(requests('deepseek-open-platform', 'deepseek-flash', true)).toEqual({ withTask: [], onTheirOwn: [['search'], ['read']] });
    expect(requests('deepseek-open-platform', 'deepseek-flash', false)).toEqual({ withTask: ['search'], onTheirOwn: [['read']] });
    // OpenAI's pages do not state structured output beside web search, and an unstated combination is not tried.
    expect(requests(...SEARCH_ONLY, true, true)).toEqual({ withTask: [], onTheirOwn: [['search']] });
  });

  it('carries none for a model without native tools', () => {
    expect(requests('opencode-go', 'glm-5.3', true)).toEqual({ withTask: [], onTheirOwn: [] });
  });
});

describe('the declarations', () => {
  it('exist only on the four official routes, each from a page and none claimed as verified', () => {
    const declared = new Set<string>();
    for (const route of CONFIGURED_ROUTE_IDS) for (const [, model] of [...BOTH, SEARCH_ONLY]) {
      const { search, read } = nativeWebOf(route, model);
      for (const tool of [search, read]) {
        if (tool === null) continue;
        declared.add(route);
        expect(tool.evidence).toMatchObject({ kind: 'vendor-documentation', readOn: '2026-12-12' });
        expect(nativeToolVerified(tool)).toBe(false);
      }
    }
    expect([...declared].sort()).toEqual(['anthropic-claude', 'deepseek-open-platform', 'google-gemini', 'openai-platform']);
  });
});
