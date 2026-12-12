import { beforeEach, describe, expect, it, vi } from 'vitest';
import { discoverGitHubSkills } from '../../src/service/skill-github/index.js';
import { createGitHubSkillReader } from '../../src/service/skill-github/reader.js';
import { FakeGitHub, FIRST, sha } from '../support/fake-github.js';

const BASE = 'https://github.com/Synthetic/Skills';
const SKILL = '---\nname: synthetic-check\ndescription: Synthetic checking.\n---\n\n先读 [体例](style.md)。\n';
let github: FakeGitHub;
const read = (url = `${BASE}/tree/main/One`, signal?: AbortSignal) => discoverGitHubSkills(url, createGitHubSkillReader(github), signal);
beforeEach(() => { github = new FakeGitHub({ 'One/SKILL.md': SKILL, 'One/style.md': '体例一' }); });

describe('the anonymous reader of public repositories (#1772 K4b)', () => {
  it('sends only anonymous, non-following reads to the one fixed origin, each under its own host admission', async () => {
    const catalog = await read();
    if (catalog.status !== 'ok') throw Error(catalog.status);
    expect(await catalog.acquire('One')).toMatchObject({ status: 'ok', source: { repository: 'synthetic/skills', directory: 'One', commit: FIRST } });
    expect(github.paths()).toEqual(['', '/git/ref/heads/main', '/git/ref/tags/main', '/git/ref/tags/main/One', `/git/trees/${FIRST}`, `/git/trees/${sha('0')}?recursive=1`,
      `/contents/One/SKILL.md?ref=${FIRST}`, `/contents/One/style.md?ref=${FIRST}`]);
    for (const [, init] of github.fetch.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
      expect(Object.keys(init.headers).sort()).toEqual(['accept', 'user-agent', 'x-github-api-version']);
      expect(init).not.toHaveProperty('body');
    }
    for (const [target] of github.admitHost.mock.calls) expect(target).toMatchObject({ host: 'api.github.com', port: 443 });
    expect(new Set(github.admitHost.mock.calls.map(([{ ticketId }]) => ticketId)).size).toBe(github.fetch.mock.calls.length);
    expect(github.open.size).toBe(0);
  });

  it('pins tags, peeled tags, commits and the default branch to one commit', async () => {
    github.refs['tags/v1'] = { type: 'tag', sha: sha('d') };
    github.tags[sha('d')] = { type: 'tag', sha: sha('e') };
    github.tags[sha('e')] = { type: 'commit', sha: FIRST };
    for (const path of ['', '/releases/tag/v1', '/tree/v1/One', `/commit/${FIRST}`, `/tree/${FIRST}/One`]) expect(await read(BASE + path), path).toMatchObject({ status: 'ok', commit: FIRST });
    expect(await read(`${BASE}/commit/${sha('9')}`)).toEqual({ status: 'not-found' });
  });

  it('refuses a name that is both a branch and a tag, and a tag that is not of a commit', async () => {
    github.refs['tags/main'] = { type: 'commit', sha: FIRST };
    expect(await read()).toEqual({ status: 'ambiguous-ref' });
    github.refs['tags/file'] = { type: 'blob', sha: sha('d') };
    expect(await read(`${BASE}/releases/tag/file`)).toEqual({ status: 'unsupported' });
    github.refs['tags/loop'] = { type: 'tag', sha: sha('d') };
    github.tags[sha('d')] = { type: 'tag', sha: sha('d') };
    expect(await read(`${BASE}/releases/tag/loop`)).toEqual({ status: 'unsupported' });
  });

  it('reads nothing past a private, renamed or absent repository', async () => {
    const { repository } = github;
    for (const [change, status] of [[{ private: true, visibility: 'private' }, 'unsupported'], [{ visibility: 'internal' }, 'unsupported'], [{ full_name: 'other/skills' }, 'error']] as const) {
      github.repository = { ...repository, ...change };
      expect(await read()).toEqual({ status });
    }
    expect(github.paths()).toEqual(['', '', '']);
    github.answer = () => new Response(null, { status: 404 });
    expect(await read()).toEqual({ status: 'not-found' });
  });

  it('refuses redirects, rate limits and failures, and closes the host each time', async () => {
    const limited = { 'x-ratelimit-remaining': '0' };
    const answers: [() => Response, string][] = [
      [() => new Response(null, { status: 301, headers: { location: 'https://example.invalid/' } }), 'error'], [() => new Response('x', { status: 500 }), 'error'],
      [() => new Response('not json'), 'error'], [() => new Response('{}', { status: 403 }), 'error'],
      [() => new Response('{}', { status: 403, headers: limited }), 'rate-limited'], [() => new Response('{}', { status: 429 }), 'rate-limited'],
    ];
    for (const [answer, status] of answers) {
      github.answer = answer;
      expect(await read()).toEqual({ status });
      expect(github.open.size).toBe(0);
    }
  });

  it('stops a body at its cap while it streams', async () => {
    const cancel = vi.fn();
    github.answer = () => new Response(new ReadableStream({ pull: (stream) => stream.enqueue(new Uint8Array(100_000)), cancel }));
    expect(await read()).toEqual({ status: 'limit' });
    expect(cancel).toHaveBeenCalledOnce();
    github.answer = (path) => path.includes('/contents/') ? new Response('longer than the tree says '.repeat(20)) : undefined;
    expect(await read()).toEqual({ status: 'limit' });
    expect(github.open.size).toBe(0);
  });

  it('refuses a directory that is a link, a submodule or not there', async () => {
    github.commits[FIRST] = { One: 'target' };
    for (const mode of ['120000', '160000']) {
      github.modes = { One: mode };
      expect(await read()).toEqual({ status: 'unsupported', path: 'One' });
    }
    expect(await read(`${BASE}/tree/main/one`)).toEqual({ status: 'not-found', path: 'one' });
    expect(github.paths().some((path) => path.startsWith('/contents/'))).toBe(false);
  });

  it('stops a request in flight when the editor cancels', async () => {
    const controller = new AbortController();
    github.fetch.mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason as Error));
      controller.abort();
    }));
    expect(await read(undefined, controller.signal)).toEqual({ status: 'cancelled' });
    expect(github.fetch).toHaveBeenCalledOnce();
    expect(github.open.size).toBe(0);
  });
});
