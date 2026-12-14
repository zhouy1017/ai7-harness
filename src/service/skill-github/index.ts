import { posix } from 'node:path';
import { canonicalJson, sha256Hex } from '../analysis/canonical.js';
import { isCodePath, MAX_SKILL_FILES, MAX_SKILL_PACKAGE_BYTES, type SkillSourceGap } from '../imported-skills.js';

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
  /** What the text of this package leads to and the package does not hold. Empty is the only complete package. */
  gaps: SkillSourceGap[];
};
/** `path` names the file or link a refusal is about, where there is one. It is upstream text: show it, never act on it. */
export type GitHubSkillFailure = {
  status: 'unsupported' | 'ambiguous-ref' | 'not-found' | 'limit' | 'rate-limited' | 'cancelled' | 'error'; path?: string;
};
export type GitHubSkillResult<T> = GitHubSkillFailure | ({ status: 'ok' } & T);
type Descriptor = { directory: string; name: string; description: string };
export type GitHubSkillCatalog = Pin & {
  /** The address as the editor gave it, which a confirmation resolves again. */
  url: string;
  skills: Descriptor[];
  acquire(directory: string, signal?: AbortSignal): Promise<GitHubSkillResult<GitHubSkillPackage>>;
};

// Re-discover the original URL and re-acquire the selection before confirming a preview.
export function sameGitHubSkillSource(a: GitHubSkillSource, b: GitHubSkillSource): boolean {
  return a.repository === b.repository && a.directory === b.directory && a.commit === b.commit && a.digest === b.digest;
}

const MAX_ENTRIES = 4096;
const MAX_DESCRIPTORS = 24;
const SHA = /^[a-f0-9]{40}$/u;
const MANIFEST = 'SKILL.md';
const MAX_GAPS = 64;
const TEXT_RESOURCE = /\.(?:md|markdown|txt|json|ya?ml|csv|tsv)$/iu;
const NOTICE = /^(?:LICENSE|NOTICE|COPYING)(?:\.(?:md|txt))?$/iu;
/** Group 1 marks an embedded picture, group 2 is the target as written. */
const INLINE_LINK = /(!?)\[[^\[\]\r\n]*\]\(([^)\r\n]*)\)/gu;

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
      // HEAD is the default branch, whatever it is called: the address an update check reads again.
      if (!name.includes(' ') && !name.includes('..')) refs.push({ kind: i === 1 && name === 'HEAD' ? 'default' : 'tree', name });
    }
  }
  if (refs.length) return { repository, refs, tail, single };
}

/** Whether an address names its commit directly. GitHub then also answers with a commit that only a fork of the repository has. */
export function namesGitHubCommit(url: string): boolean {
  return /^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:commit|tree|blob)\/[a-f0-9]{40}(?:\/|$)/u.test(url);
}

/** The one typed refusal: a reader throws it to say why, and anything else it throws reads as `error`. */
export class GitHubSkillRefusal extends Error {
  constructor(readonly status: GitHubSkillFailure['status'], readonly path?: string) { super(status); this.name = 'GitHubSkillRefusal'; }
}
const bounded = (path: string): string => path.slice(0, 240).toWellFormed();

async function attempt<T>(signal: AbortSignal, run: () => Promise<T>): Promise<GitHubSkillResult<T>> {
  try {
    signal.throwIfAborted();
    const result = await run();
    signal.throwIfAborted();
    return { status: 'ok', ...result };
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) return { status: 'cancelled' };
    if (!(error instanceof GitHubSkillRefusal)) return { status: 'error' };
    return error.path === undefined ? { status: error.status } : { status: error.status, path: bounded(error.path) };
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
    if (seen.has(key)) throw new GitHubSkillRefusal('unsupported');
    seen.add(key);
    files.set(entry.path, entry);
  }
  return files;
}

/** The size of an ordinary file, or null when the commit has none there. A link, submodule or executable is refused. */
function regularFile(files: Map<string, Entry>, path: string): number | null {
  for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
    const parent = files.get(path.slice(0, i));
    if (parent && parent.mode !== '040000') throw new GitHubSkillRefusal('unsupported', path);
  }
  const entry = files.get(path);
  if (!entry) return null;
  if (entry.mode !== '100644') throw new GitHubSkillRefusal('unsupported', path);
  if (entry.size === undefined || !Number.isSafeInteger(entry.size) || entry.size < 0) throw new GitHubSkillRefusal('error');
  return entry.size;
}

const decoder = new TextDecoder('utf-8');
/** Whether a text names a path. Paths are ASCII words here, so a Chinese sentence written right up against one still names it. */
function names(text: string, path: string): boolean {
  const value = path.toLowerCase();
  return text.includes(value) &&
    new RegExp(`(?<![a-z0-9_-])${value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}${value.endsWith('/') ? '' : '(?![a-z0-9_-])'}`, 'u').test(text);
}

/**
 * What the acquired texts lead to and the package lacks, read from the same tree, downloading nothing. `upstream` is every path the
 * commit has below the Skill's directory. The compatibility check reads only the files it is given, so a script or an onward
 * reference left behind is invisible to it; this is where that is said.
 */
function findGaps(members: GitHubSkillPackage['members'], upstream: ReadonlySet<string>, gaps: SkillSourceGap[]): SkillSourceGap[] {
  const held = new Set(members.map(member => member.path));
  const heldDirectories = new Set([...held].flatMap(path => path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/') + '/')));
  const left = [...upstream].filter(path => !held.has(path) && !NOTICE.test(path));
  // A path without a dot or slash is an ordinary word; a program is also named by its file name alone.
  const named = new Map<string, string>(left.filter(path => /[./]/u.test(path)).map(path => [path, path]));
  for (const path of left) {
    if (isCodePath(path) && posix.basename(path).includes('.')) named.set(posix.basename(path), path);
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      const directory = path.slice(0, i + 1);
      if (!heldDirectories.has(directory)) named.set(directory, directory);
    }
  }
  const add = (target: string, reason: SkillSourceGap['reason'], neededBy: string, core: boolean): void => {
    const path = bounded(target);
    const known = gaps.findIndex(gap => gap.path === path);
    if (known >= 0 && (gaps[known]!.core || !core)) return;
    if (known >= 0) gaps.splice(known, 1);
    if (gaps.length >= MAX_GAPS) throw new GitHubSkillRefusal('limit', path);
    gaps.push({ path, reason, neededBy, core });
  };
  for (const { path: from, bytes } of members) {
    if (NOTICE.test(from)) continue;
    const core = from === MANIFEST;
    const text = decoder.decode(bytes);
    // The front matter is declarations, not steps, and a picture is an illustration.
    const prose = (core ? text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u, '') : text).replace(INLINE_LINK, (link, picture) => picture ? '' : link);
    if (!core) {
      for (const [, picture, written] of prose.matchAll(INLINE_LINK)) {
        const target = written!.split('#')[0]!.trim();
        if (picture || !target || /^(?:https?|mailto):/iu.test(target)) continue;
        const path = posix.normalize(posix.join(posix.dirname(from), target));
        if (held.has(path) || heldDirectories.has(path.replace(/\/?$/u, '/')) || NOTICE.test(path)) continue;
        add(path, upstream.has(path) || left.some(other => other.startsWith(path.replace(/\/?$/u, '/'))) ? 'not-acquired' : 'missing', from, false);
      }
    }
    const lower = prose.toLowerCase();
    for (const [name, path] of named) {
      // A reference names its neighbours from its own directory as well as from the package's.
      const beside = core ? name : posix.relative(posix.dirname(from), name) + (name.endsWith('/') ? '/' : '');
      if (names(lower, name) || (beside !== name && /[./]/u.test(beside) && names(lower, beside))) add(path, 'not-acquired', from, core);
    }
  }
  return gaps.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export function discoverGitHubSkills(url: string, reader: GitHubSkillReader, signal = new AbortController().signal): Promise<GitHubSkillResult<GitHubSkillCatalog>> {
  return attempt(signal, async () => {
    const parsed = parseSource(url);
    if (!parsed) throw new GitHubSkillRefusal('unsupported');
    const { repository, refs, tail, single } = parsed;
    const read: Read = { repository, signal, credentials: 'omit', redirect: 'error' };
    const resolved = await reader.resolve({ ...read, refs });
    signal.throwIfAborted();
    if (resolved.visibility !== 'public') throw new GitHubSkillRefusal('unsupported');
    if (!resolved.matches.length) throw new GitHubSkillRefusal('not-found');
    if (resolved.matches.length !== 1) throw new GitHubSkillRefusal('ambiguous-ref');
    const { name, commit } = resolved.matches[0]!;
    if (!refs.some(ref => ref.name === name) || !SHA.test(commit) || (SHA.test(name) && name !== commit)) throw new GitHubSkillRefusal('error');
    const scope = tail.slice(name.length + 1);
    const tree = await reader.tree({ ...read, commit, directory: scope, maxEntries: MAX_ENTRIES });
    signal.throwIfAborted();
    if (tree.truncated || tree.entries.length > MAX_ENTRIES) throw new GitHubSkillRefusal('limit');
    const files = indexTree(tree.entries);
    const prefix = scope ? scope + '/' : '';
    const manifests = [...files.keys()].filter(path => path.startsWith(prefix) &&
      (path === MANIFEST || path.endsWith('/' + MANIFEST))).sort();
    const targets = single || (scope !== '' && files.has(prefix + MANIFEST)) ? [prefix + MANIFEST] : manifests;
    if (!targets.length || !files.has(targets[0]!)) throw new GitHubSkillRefusal('not-found');
    if (targets.length > MAX_DESCRIPTORS) throw new GitHubSkillRefusal('limit');

    async function load(path: string, remaining: number, cancel: AbortSignal) {
      cancel.throwIfAborted();
      const size = regularFile(files, path);
      if (size === null) throw new GitHubSkillRefusal('not-found', path);
      if (size > remaining) throw new GitHubSkillRefusal('limit', path);
      const data = await reader.file({ ...read, signal: cancel, commit, path, maxBytes: size });
      cancel.throwIfAborted();
      if (data.byteLength !== size) throw new GitHubSkillRefusal('error', path);
      const bytes = Uint8Array.from(data);
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new GitHubSkillRefusal('unsupported', path); }
      if (/^(?:#!|MZ|version https:\/\/git-lfs\.github\.com\/spec\/v1)|\0/u.test(text)) throw new GitHubSkillRefusal('unsupported', path);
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

    function acquire(directory: string, cancel = signal): Promise<GitHubSkillResult<GitHubSkillPackage>> {
      return attempt(cancel, async () => {
        const manifest = documents.get(directory);
        if (!manifest) throw new GitHubSkillRefusal('not-found');
        const root = directory ? directory + '/' : '';
        const members = [{ path: MANIFEST, bytes: manifest.bytes.slice() }];
        let total = manifest.bytes.length;
        // Only direct, package-local Markdown links grant a resource read. Never crawl links.
        const resources = new Set<string>();
        const absent: SkillSourceGap[] = [];
        for (const [, picture, written] of manifest.text.matchAll(INLINE_LINK)) {
          const path = written!.replace(/^\.\//u, '').split('#')[0]!;
          if (!path || path === MANIFEST || /^(?:https?:\/\/|mailto:)/iu.test(path)) continue;
          if (resources.has(path) || absent.some(gap => gap.path === path) || NOTICE.test(path)) continue;
          if (absent.length >= MAX_GAPS) throw new GitHubSkillRefusal('limit', path);
          if (picture && safePath(path)) {
            absent.push({ path, reason: files.has(root + path) ? 'not-acquired' : 'missing', neededBy: MANIFEST, core: false });
            continue;
          }
          if (!safePath(path) || !TEXT_RESOURCE.test(path) ||
            /(?:^|\/)(?:\.github|credentials?|secrets?|passwords?|tokens?|scripts?)(?:[./]|$)/iu.test(path) ||
            /(?:^|\/)(?:skill\.md|package\.json|requirements\.txt|cordis\.patch\.ya?ml)$/iu.test(path) ||
            manifests.some(other => other !== root + MANIFEST && other.startsWith(root) &&
              (root + path).startsWith(other.slice(0, -MANIFEST.length)))) throw new GitHubSkillRefusal('unsupported', path);
          const size = regularFile(files, root + path);
          if (size === null) {
            absent.push({ path, reason: 'missing', neededBy: MANIFEST, core: true });
            continue;
          }
          resources.add(path);
          total += size;
          if (resources.size >= MAX_SKILL_FILES || total > MAX_SKILL_PACKAGE_BYTES) throw new GitHubSkillRefusal('limit', path);
        }
        const upstream = new Set(tree.entries.filter(entry => entry.path.startsWith(root) && entry.mode !== '040000').map(entry => entry.path.slice(root.length)));
        // The licence beside the manifest is part of what acquisition discloses (REUSE-021), linked or not.
        for (const path of upstream) if (NOTICE.test(path) && files.get(root + path)?.mode === '100644') {
          total += regularFile(files, root + path)!;
          resources.add(path);
          if (resources.size >= MAX_SKILL_FILES || total > MAX_SKILL_PACKAGE_BYTES) throw new GitHubSkillRefusal('limit', path);
        }
        for (const path of [...resources].sort()) {
          const { bytes } = await load(root + path, MAX_SKILL_PACKAGE_BYTES, cancel);
          members.push({ path, bytes });
        }
        members.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
        const digest = sha256Hex(canonicalJson(members.map(({ path, bytes }) => ({
          path, bytes: bytes.length, sha256: sha256Hex(bytes), base64: Buffer.from(bytes).toString('base64'),
        }))));
        return { source: { repository, directory, commit, digest }, members, gaps: findGaps(members, upstream, absent) };
      });
    }
    return { url, repository, commit, skills, acquire };
  });
}
