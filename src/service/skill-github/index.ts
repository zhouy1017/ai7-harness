import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { MAX_SKILL_FILES, MAX_SKILL_PACKAGE_BYTES } from '../imported-skills.js';

type Ref = { kind: 'default' | 'tag' | 'commit' | 'tree'; name: string };
type Entry = { path: string; mode: string; size?: number };
type Pin = { repository: string; commit: string };
type Read = { repository: string; signal: AbortSignal; credentials: 'omit'; redirect: 'error' };

/**
 * K4b implements anonymous, fixed GitHub API reads only. Reject redirects before following,
 * enforce limits while streaming and never dereference links. Resolve every exact matching
 * ref (including branch/tag collisions), peeling tags to commits. Tree paths are repo-relative.
 */
export interface GitHubSkillReader {
  resolve(request: Read & { refs: readonly Ref[] }): Promise<{
    visibility: 'public' | 'private'; matches: { name: string; commit: string }[];
  }>;
  tree(request: Read & Pin & { directory: string; maxEntries: number }): Promise<{
    truncated: boolean; entries: Entry[];
  }>;
  file(request: Read & Pin & { path: string; maxBytes: number }): Promise<Uint8Array>;
}

export type GitHubSkillSource = Pin & { directory: string; digest: string };
export type GitHubSkillPackage = {
  source: GitHubSkillSource;
  members: { path: string; bytes: Uint8Array }[];
};
type Failure = { status: 'unsupported' | 'ambiguous-ref' | 'not-found' | 'limit' | 'cancelled' | 'error' };
type Result<T> = Failure | ({ status: 'ok' } & T);
type Descriptor = { directory: string; name: string; description: string };
export type GitHubSkillCatalog = Pin & {
  skills: Descriptor[];
  acquire(directory: string, signal?: AbortSignal): Promise<Result<GitHubSkillPackage>>;
};

// Re-discover the original URL and re-acquire the selection before confirming a preview.
export function sameGitHubSkillSource(a: GitHubSkillSource, b: GitHubSkillSource): boolean {
  return a.repository === b.repository && a.directory === b.directory && a.commit === b.commit && a.digest === b.digest;
}

const MAX_ENTRIES = 4096;
const MAX_DESCRIPTORS = 24;
const SHA = /^[a-f0-9]{40}$/u;
const MANIFEST = 'SKILL.md';

function safePath(path: string): boolean {
  return path.length <= 240 && path.isWellFormed() && path === path.normalize() &&
    path.split('/').every(part => part === '.github' || /^[\p{L}\p{M}\p{N}_+@-][\p{L}\p{M}\p{N} ._+@-]*$/u.test(part) &&
      !/[. ]$/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part) &&
      !/\.key\.txt$/iu.test(part));
}

// Inspect the raw path before any URL dot-segment normalization.
function parseSource(url: string) {
  if (url.length > 2048) return;
  const match = /^https:\/\/github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_-][a-z0-9_.-]{0,99})(?:\/(tree|blob|commit|releases\/tag)\/([^?#\\]+?))?\/?$/iu.exec(url);
  if (!match) return;
  const repository = match[1]!.toLowerCase() + '/' + match[2]!.replace(/\.git$/iu, '').toLowerCase();
  if (repository.endsWith('.')) return;
  const kind = match[3]?.toLowerCase();
  const refs: Ref[] = [];
  if (!kind) return { repository, refs: [{ kind: 'default', name: '' } as Ref], tail: '', single: false };
  let parts: string[];
  try { parts = match[4]!.split('/').map(decodeURIComponent); } catch { return; }
  if (parts.some(part => part.includes('/') || !safePath(part)) || parts.length > 16) return;
  const single = kind === 'blob';
  if (single && (parts.length < 2 || parts.pop() !== MANIFEST)) return;
  const tail = parts.join('/');
  if (kind === 'commit') {
    if (!SHA.test(tail)) return;
    refs.push({ kind: 'commit', name: tail });
  } else if (kind === 'releases/tag') {
    refs.push({ kind: 'tag', name: tail });
  } else {
    // A slash can belong to a branch name or separate the ref from a directory.
    for (let i = 1; i <= parts.length; i++) {
      const name = parts.slice(0, i).join('/');
      if (!name.includes(' ') && !name.includes('..')) refs.push({ kind: 'tree', name });
    }
  }
  if (refs.length) return { repository, refs, tail, single };
}

class Refusal {
  constructor(readonly status: Failure['status']) {}
}

async function attempt<T>(signal: AbortSignal, run: () => Promise<T>): Promise<Result<T>> {
  try {
    signal.throwIfAborted();
    const result = await run();
    signal.throwIfAborted();
    return { status: 'ok', ...result };
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) return { status: 'cancelled' };
    return { status: error instanceof Refusal ? error.status : 'error' };
  }
}

function descriptor(directory: string, text: string): Descriptor {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)?.[1] ?? '';
  // Display hints only. Full conversion and capability checks belong to the importer.
  const name = /^name:[ \t]*(.+)$/mu.exec(header)?.[1]?.trim() || directory.split('/').pop() || MANIFEST;
  const description = /^description:[ \t]*(.+)$/mu.exec(header)?.[1]?.trim() ?? '';
  return { directory, name: name.slice(0, 120), description: description.slice(0, 512) };
}

function indexTree(entries: Entry[]) {
  const files = new Map<string, Entry>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!safePath(entry.path)) continue;
    const key = entry.path.toLowerCase();
    if (seen.has(key)) throw new Refusal('unsupported');
    seen.add(key);
    files.set(entry.path, entry);
  }
  return files;
}

function regularFile(files: Map<string, Entry>, path: string): number {
  const entry = files.get(path);
  if (!entry || entry.mode !== '100644') throw new Refusal('unsupported');
  for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
    const parent = files.get(path.slice(0, i));
    if (parent && parent.mode !== '040000') throw new Refusal('unsupported');
  }
  if (entry.size === undefined || !Number.isSafeInteger(entry.size) || entry.size < 0) throw new Refusal('error');
  return entry.size;
}

export function discoverGitHubSkills(url: string, reader: GitHubSkillReader, signal = new AbortController().signal): Promise<Result<GitHubSkillCatalog>> {
  return attempt(signal, async () => {
    const parsed = parseSource(url);
    if (!parsed) throw new Refusal('unsupported');
    const { repository, refs, tail, single } = parsed;
    const read: Read = { repository, signal, credentials: 'omit', redirect: 'error' };
    const resolved = await reader.resolve({ ...read, refs });
    signal.throwIfAborted();
    if (resolved.visibility !== 'public') throw new Refusal('unsupported');
    if (!resolved.matches.length) throw new Refusal('not-found');
    if (resolved.matches.length !== 1) throw new Refusal('ambiguous-ref');
    const { name, commit } = resolved.matches[0]!;
    if (!refs.some(ref => ref.name === name) || !SHA.test(commit) || (SHA.test(name) && name !== commit)) throw new Refusal('error');
    const scope = tail.slice(name.length + 1);
    const tree = await reader.tree({ ...read, commit, directory: scope, maxEntries: MAX_ENTRIES });
    signal.throwIfAborted();
    if (tree.truncated || tree.entries.length > MAX_ENTRIES) throw new Refusal('limit');
    const files = indexTree(tree.entries);
    const prefix = scope ? scope + '/' : '';
    const manifests = [...files.keys()].filter(path => path.startsWith(prefix) &&
      (path === MANIFEST || path.endsWith('/' + MANIFEST))).sort();
    const targets = single || (scope !== '' && files.has(prefix + MANIFEST)) ? [prefix + MANIFEST] : manifests;
    if (!targets.length || !files.has(targets[0]!)) throw new Refusal('not-found');
    if (targets.length > MAX_DESCRIPTORS) throw new Refusal('limit');

    async function load(path: string, remaining: number, cancel: AbortSignal) {
      cancel.throwIfAborted();
      const size = regularFile(files, path);
      if (size > remaining) throw new Refusal('limit');
      const data = await reader.file({ ...read, signal: cancel, commit, path, maxBytes: size });
      cancel.throwIfAborted();
      if (data.byteLength !== size) throw new Refusal('error');
      const bytes = Uint8Array.from(data);
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Refusal('unsupported'); }
      if (/^(?:#!|MZ|version https:\/\/git-lfs\.github\.com\/spec\/v1)|\0/u.test(text)) throw new Refusal('unsupported');
      return { bytes, text };
    }

    const skills: Descriptor[] = [];
    const documents = new Map<string, Awaited<ReturnType<typeof load>>>();
    let budget = MAX_SKILL_PACKAGE_BYTES * 4;
    for (const path of targets) {
      const doc = await load(path, Math.min(budget, MAX_SKILL_PACKAGE_BYTES), signal);
      budget -= doc.bytes.length;
      const directory = path.slice(0, -MANIFEST.length).replace(/\/$/u, '');
      documents.set(directory, doc);
      skills.push(descriptor(directory, doc.text));
    }

    function acquire(directory: string, cancel = signal): Promise<Result<GitHubSkillPackage>> {
      return attempt(cancel, async () => {
        const manifest = documents.get(directory);
        if (!manifest) throw new Refusal('not-found');
        const root = directory ? directory + '/' : '';
        const members = [{ path: MANIFEST, bytes: manifest.bytes.slice() }];
        let total = manifest.bytes.length;
        // Only direct, package-local Markdown links grant a resource read. Never crawl links.
        const resources = new Set<string>();
        for (const link of manifest.text.matchAll(/\[[^\[\]\r\n]*\]\(([^)\r\n]*)\)/gu)) {
          const path = link[1]!.replace(/^\.\//u, '').split('#')[0]!;
          if (!path || path === MANIFEST || /^https?:\/\//iu.test(path)) continue;
          if (resources.has(path)) continue;
          if (!safePath(path) || !/\.(?:md|txt|json|ya?ml)$/iu.test(path) ||
            /(?:^|\/)(?:\.github|credentials?|secrets?|passwords?|tokens?|scripts?)(?:[./]|$)/iu.test(path) ||
            /(?:^|\/)(?:skill\.md|package\.json|requirements\.txt|cordis\.patch\.ya?ml)$/iu.test(path) ||
            manifests.some(other => other !== root + MANIFEST && other.startsWith(root) &&
              (root + path).startsWith(other.slice(0, -MANIFEST.length)))) throw new Refusal('unsupported');
          resources.add(path);
          total += regularFile(files, root + path);
          if (resources.size >= MAX_SKILL_FILES || total > MAX_SKILL_PACKAGE_BYTES) throw new Refusal('limit');
        }
        for (const path of [...resources].sort()) {
          const { bytes } = await load(root + path, MAX_SKILL_PACKAGE_BYTES, cancel);
          members.push({ path, bytes });
        }
        members.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
        const digest = sha256Hex(canonicalJson(members.map(({ path, bytes }) => ({
          path, bytes: bytes.length, sha256: sha256Hex(bytes), base64: Buffer.from(bytes).toString('base64'),
        }))));
        return { source: { repository, directory, commit, digest }, members };
      });
    }
    return { repository, commit, skills, acquire };
  });
}
