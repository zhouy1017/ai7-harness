import { expect, vi } from 'vitest';
import type { GitHubSkillFetch } from '../../src/service/skill-github/reader.js';

/** A synthetic public repository, `Synthetic/Skills`, answering as the one fixed API origin does. Nothing here opens a socket. */
export type RepositoryFiles = Record<string, string>;
type GitObject = { type: string; sha: string };
export const sha = (digit: string): string => digit.repeat(40);
export const FIRST = sha('a');

export class FakeGitHub {
  readonly commits: Record<string, RepositoryFiles>;
  readonly refs: Record<string, GitObject> = { 'heads/main': { type: 'commit', sha: FIRST } };
  readonly tags: Record<string, GitObject> = {};
  /** File modes other than an ordinary file's, by path. */
  modes: Record<string, string> = {};
  repository: Record<string, unknown> = { full_name: 'Synthetic/Skills', private: false, visibility: 'public', default_branch: 'main' };
  /** Answers ahead of the repository, for a failure or a surprise. */
  answer: (path: string) => Response | undefined = () => undefined;
  /** The hosts held open now, by ticket. */
  readonly open = new Set<string>();
  /** A directory's object id is its place in this list, which keeps the stub free of hashing. */
  readonly #directories: { commit: string; directory: string }[] = [];

  constructor(files: RepositoryFiles) { this.commits = { [FIRST]: files }; }

  readonly admitHost = vi.fn(({ ticketId }: { host: string; port: number; ticketId: string }) => {
    this.open.add(ticketId);
    return () => { this.open.delete(ticketId); };
  });

  readonly fetch = vi.fn<GitHubSkillFetch>(async (url, init) => {
    init.signal.throwIfAborted();
    expect(this.open.size).toBe(1);
    const { origin, pathname, searchParams } = new URL(url);
    expect(origin).toBe('https://api.github.com');
    const path = decodeURIComponent(pathname).slice('/repos/'.length);
    return this.answer(path) ?? this.#route(path.split('/').slice(2).join('/'), searchParams) ?? new Response('{"message":"Not Found"}', { status: 404 });
  });

  /** A new commit on the default branch. */
  push(files: RepositoryFiles, commit: string): void {
    this.commits[commit] = files;
    this.refs['heads/main'] = { type: 'commit', sha: commit };
  }

  paths(): string[] { return this.fetch.mock.calls.map(([url]) => url.slice('https://api.github.com/repos/synthetic/skills'.length)); }

  #route(path: string, query: URLSearchParams): Response | undefined {
    if (path === '') return Response.json(this.repository);
    const [kind, ...rest] = path.replace(/^git\//u, '').split('/');
    const name = rest.join('/');
    switch (kind) {
      case 'ref': return this.refs[name] && Response.json({ ref: `refs/${name}`, object: this.refs[name] });
      case 'tags': return this.tags[name] && Response.json({ object: this.tags[name] });
      case 'commits': return this.commits[name] && Response.json({ sha: name });
      case 'trees': return this.#tree(name, query.has('recursive'));
      case 'contents': {
        const text = this.commits[query.get('ref') ?? '']?.[name];
        return text === undefined ? undefined : new Response(text);
      }
      default: return undefined;
    }
  }

  #tree(id: string, recursive: boolean): Response | undefined {
    const at = this.commits[id] ? { commit: id, directory: '' } : this.#directories[parseInt(id, 10)];
    if (at === undefined) return undefined;
    const entries = new Map<string, object>();
    for (const [path, text] of Object.entries(this.commits[at.commit]!)) {
      if (!path.startsWith(at.directory)) continue;
      const parts = path.slice(at.directory.length).split('/');
      for (let depth = 1; depth <= (recursive ? parts.length : 1); depth++) {
        const inner = parts.slice(0, depth).join('/');
        if (entries.has(inner)) continue;
        entries.set(inner, depth === parts.length
          ? { path: inner, mode: this.modes[path] ?? '100644', type: 'blob', sha: sha('c'), size: Buffer.byteLength(text) }
          : { path: inner, mode: '040000', type: 'tree', sha: String(this.#directories.push({ commit: at.commit, directory: `${at.directory}${inner}/` }) - 1).padStart(40, '0') });
      }
    }
    return Response.json({ sha: id, truncated: false, tree: [...entries.values()] });
  }
}
