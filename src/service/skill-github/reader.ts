import { randomUUID } from 'node:crypto';
import { isRecord } from '../analysis/canonical.js';
import { deadlineSignal, PlatformToolHttpError, readBoundedBody, type PlatformToolHttpResponse } from '../provider/platform-tool-http.js';
import type { TicketHostAdmission } from '../provider/public-source-fetch.js';
import { GitHubSkillRefusal, type GitHubSkillReader } from './index.js';

/**
 * Issue #1772 (K4b): the anonymous reader of public GitHub repositories behind an installation the editor asked for.
 *
 * It sends GET requests to one fixed origin and to nothing else: a repository's public metadata, its refs, its tree at an exact
 * commit and single files at that commit. No credential, cookie, manuscript, memory or editor text has a way in. A redirect is
 * refused, so a renamed or moved repository has to be named as it is now. Each request opens the host for itself and closes it with
 * its sockets, and each body stops at its cap while it streams.
 */
export const GITHUB_API_HOST = 'api.github.com';
const USER_AGENT = 'AI7-Harness/1.0 (skill-install)';
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_METADATA_BYTES = 256 * 1024;
const MAX_TREE_BYTES = 4 * 1024 * 1024;
/** An annotated tag may name another tag; nobody nests them this deep for a release. */
const MAX_TAG_DEPTH = 4;
const SHA = /^[a-f0-9]{40}$/u;

export type GitHubSkillFetch = (url: string, init: {
  readonly method: 'GET'; readonly headers: Record<string, string>; readonly signal: AbortSignal;
  readonly redirect: 'error'; readonly credentials: 'omit'; readonly cache: 'no-store'; readonly referrerPolicy: 'no-referrer';
}) => Promise<PlatformToolHttpResponse>;

type Scope = Parameters<GitHubSkillReader['resolve']>[0] extends infer Request extends { repository: string; signal: AbortSignal }
  ? Pick<Request, 'repository' | 'signal'> : never;

/** `fetch` is the native one the service captured before its network denial, or a stub in every test; `admitHost` is that denial's per-request admission. */
export function createGitHubSkillReader(transport: { readonly fetch: GitHubSkillFetch; readonly admitHost: TicketHostAdmission }): GitHubSkillReader {
  /** One read of one fixed-origin path; null is an absent object. */
  async function read(scope: Scope, segments: readonly string[], options: { readonly query?: string; readonly raw?: true; readonly maxBytes: number }): Promise<Uint8Array | null> {
    const [owner, name, ...rest] = scope.repository.split('/');
    const url = `https://${GITHUB_API_HOST}/repos/${[owner!, name ?? '', ...segments.flatMap(segment => segment.split('/'))].map(encodeURIComponent).join('/')}${options.query ?? ''}`;
    // A segment the URL parser would drop or resolve never becomes a request for something else.
    if (rest.length > 0 || new URL(url).href !== url || /\/(?:\/|$)/u.test(url.slice('https://'.length))) throw new GitHubSkillRefusal('unsupported');
    scope.signal.throwIfAborted();
    const deadline = deadlineSignal(REQUEST_TIMEOUT_MS, scope.signal);
    let release: (() => void) | undefined;
    try {
      release = transport.admitHost({ host: GITHUB_API_HOST, port: 443, ticketId: randomUUID() });
      const response = await transport.fetch(url, {
        method: 'GET', signal: deadline.signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { accept: options.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'user-agent': USER_AGENT, 'x-github-api-version': '2022-11-28' },
      });
      if (response.status === 200) return await readBoundedBody(response, options.maxBytes);
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 404) return null;
      if (response.status === 429 || (response.status === 403 && (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.get('retry-after') !== null))) {
        throw new GitHubSkillRefusal('rate-limited');
      }
      throw new GitHubSkillRefusal('error');
    } catch (error) {
      if (error instanceof PlatformToolHttpError && error.code === 'PLATFORM_TOOL_BODY_TOO_LARGE') throw new GitHubSkillRefusal('limit');
      throw error;
    } finally {
      deadline.dispose();
      release?.();
    }
  }

  async function json(scope: Scope, segments: readonly string[], maxBytes = MAX_METADATA_BYTES, query?: string): Promise<Record<string, unknown> | null> {
    const bytes = await read(scope, segments, { maxBytes, ...(query === undefined ? {} : { query }) });
    if (bytes === null) return null;
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!isRecord(value)) throw new GitHubSkillRefusal('error');
    return value;
  }

  /** The commit an object names, peeling annotated tags. A ref to a file or a tree has none. */
  async function commitOf(scope: Scope, target: unknown, depth = 0): Promise<string> {
    if (!isRecord(target) || typeof target.sha !== 'string' || !SHA.test(target.sha)) throw new GitHubSkillRefusal('error');
    if (target.type === 'commit') return target.sha;
    if (target.type !== 'tag' || depth >= MAX_TAG_DEPTH) throw new GitHubSkillRefusal('unsupported');
    return commitOf(scope, (await json(scope, ['git/tags', target.sha]))?.object, depth + 1);
  }

  async function refCommit(scope: Scope, space: 'heads' | 'tags', name: string): Promise<string | null> {
    const ref = await json(scope, ['git/ref', space, name]);
    if (ref === null) return null;
    if (ref.ref !== `refs/${space}/${name}`) throw new GitHubSkillRefusal('error');
    return commitOf(scope, ref.object);
  }

  async function exactCommit(scope: Scope, sha: string): Promise<string | null> {
    const commit = await json(scope, ['git/commits', sha]);
    if (commit !== null && commit.sha !== sha) throw new GitHubSkillRefusal('error');
    return commit === null ? null : sha;
  }

  async function listTree(scope: Scope, sha: string, recursive: boolean) {
    const tree = await json(scope, ['git/trees', sha], MAX_TREE_BYTES, recursive ? '?recursive=1' : undefined);
    if (tree === null) throw new GitHubSkillRefusal('not-found');
    if (!Array.isArray(tree.tree) || typeof tree.truncated !== 'boolean') throw new GitHubSkillRefusal('error');
    const entries = tree.tree.map((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.path !== 'string' || typeof entry.mode !== 'string' || typeof entry.sha !== 'string' || !SHA.test(entry.sha)) throw new GitHubSkillRefusal('error');
      return { path: entry.path, mode: entry.mode, sha: entry.sha, ...(typeof entry.size === 'number' ? { size: entry.size } : {}) };
    });
    return { truncated: tree.truncated, entries };
  }

  return {
    async resolve({ refs, ...scope }) {
      const repository = await json(scope, []);
      // A private repository looks exactly like an absent one to an anonymous reader.
      if (repository === null) throw new GitHubSkillRefusal('not-found');
      if (typeof repository.full_name !== 'string' || repository.full_name.toLowerCase() !== scope.repository) throw new GitHubSkillRefusal('error');
      if (repository.private !== false || (repository.visibility !== undefined && repository.visibility !== 'public')) return { visibility: 'private', matches: [] };
      const matches: { name: string; commit: string }[] = [];
      const found = { heads: false, tags: false };
      for (const { kind, name } of refs) {
        if (kind === 'default') {
          if (typeof repository.default_branch !== 'string') throw new GitHubSkillRefusal('error');
          const commit = await refCommit(scope, 'heads', repository.default_branch);
          if (commit !== null) matches.push({ name, commit });
        } else if (kind === 'commit' || SHA.test(name)) {
          // GitHub accepts no branch or tag that reads as a full commit.
          const commit = await exactCommit(scope, name);
          if (commit !== null) matches.push({ name, commit });
        } else {
          for (const space of kind === 'tag' ? ['tags'] as const : ['heads', 'tags'] as const) {
            // `a` and `a/b` cannot both be branches, nor both be tags, so a longer name is not asked for once a shorter one exists.
            if (found[space]) continue;
            const commit = await refCommit(scope, space, name);
            if (commit === null) continue;
            found[space] = true;
            matches.push({ name, commit });
          }
        }
      }
      return { visibility: 'public', matches };
    },

    async tree({ commit, directory, maxEntries, ...scope }) {
      let sha = commit;
      // Walked one directory at a time, so a large repository costs only the part the address names.
      for (const part of directory === '' ? [] : directory.split('/')) {
        const { truncated, entries } = await listTree(scope, sha, false);
        const entry = entries.find(({ path }) => path === part);
        if (entry === undefined) throw new GitHubSkillRefusal(truncated ? 'limit' : 'not-found', directory);
        if (entry.mode !== '040000') throw new GitHubSkillRefusal('unsupported', directory);
        sha = entry.sha;
      }
      const { truncated, entries } = await listTree(scope, sha, true);
      const prefix = directory === '' ? '' : `${directory}/`;
      return {
        truncated: truncated || entries.length > maxEntries,
        entries: entries.slice(0, maxEntries).map(({ path, mode, size }) => ({ path: prefix + path, mode, ...(size === undefined ? {} : { size }) })),
      };
    },

    async file({ commit, path, maxBytes, ...scope }) {
      const bytes = await read(scope, ['contents', path], { query: `?ref=${commit}`, raw: true, maxBytes });
      if (bytes === null) throw new GitHubSkillRefusal('not-found', path);
      return bytes;
    },
  };
}
