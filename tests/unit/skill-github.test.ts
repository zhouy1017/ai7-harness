import { describe, expect, it, vi } from 'vitest';
import { discoverGitHubSkills, sameGitHubSkillSource, type GitHubSkillReader } from '../../src/service/skill-github/index.js';
import { MAX_SKILL_FILES, MAX_SKILL_PACKAGE_BYTES } from '../../src/service/imported-skills.js';

const repo = 'https://github.com/Example/Skills';
const commit = 'a'.repeat(40);
const manifest = '---\nname: Example\ndescription: Synthetic descriptor\n---\n';
const fixture = {
  'one/SKILL.md': manifest + '[link](./references/a.md) [again](references/a.md#tag)',
  'one/references/a.md': '[nested](skipped.txt)',
  'one/references/skipped.txt': 'unused',
  'one/script.sh': 'unused',
  'two/SKILL.md': manifest + '[link](file.json)',
  'two/file.json': '{}',
};

function transport(name = '', data: Record<string, string> = fixture) {
  const entries = Object.entries(data).map(([path, body]) => ({ path, size: Buffer.byteLength(body), mode: '100644' }));
  const resolve = vi.fn<GitHubSkillReader['resolve']>(async () => ({ visibility: 'public', matches: [{ name, commit }] }));
  const tree = vi.fn<GitHubSkillReader['tree']>(async () => ({ entries, truncated: false }));
  const file = vi.fn<GitHubSkillReader['file']>(async ({ path }) => Buffer.from(data[path]!));
  return { resolve, tree, file, entries };
}

async function catalog(reader: GitHubSkillReader, url = repo) {
  const result = await discoverGitHubSkills(url, reader);
  if (result.status !== 'ok') throw Error(result.status);
  return result;
}

describe('public GitHub skill acquisition', () => {
  it('pins the catalog, requires selection and reads only direct resources in that skill', async () => {
    const reader = transport();
    const list = await catalog(reader);
    expect(list.skills).toEqual(['one', 'two'].map(directory => ({ directory, name: 'Example', description: 'Synthetic descriptor' })));
    expect(await list.acquire('other')).toEqual({ status: 'not-found' });
    const reads = () => reader.file.mock.calls.map(([request]) => request.path);
    expect(reads()).toEqual(['one/SKILL.md', 'two/SKILL.md']);
    const result = await list.acquire('one');
    if (result.status !== 'ok') throw Error(result.status);
    expect(reads()).toEqual(['one/SKILL.md', 'two/SKILL.md', 'one/references/a.md']);
    expect(result.source).toEqual({ repository: 'example/skills', directory: 'one', commit, digest: expect.stringMatching(/^[a-f0-9]{64}$/u) });
    expect(result.members.map(m => [m.path, Buffer.from(m.bytes).toString()])).toEqual([
      ['SKILL.md', fixture['one/SKILL.md']], ['references/a.md', fixture['one/references/a.md']],
    ]);
    for (const [request] of [...reader.tree.mock.calls, ...reader.file.mock.calls]) {
      expect(request).toMatchObject({ repository: 'example/skills', commit, credentials: 'omit', redirect: 'error' });
    }
    const { source } = result;
    result.members[0]!.bytes.fill(0);
    expect(await list.acquire('one')).toMatchObject({ source });
    for (const key of ['repository', 'directory', 'commit', 'digest']) {
      expect(sameGitHubSkillSource(source, { ...source, [key]: 'changed' })).toBe(false);
    }
    expect(sameGitHubSkillSource(source, { ...source })).toBe(true);
  });

  it.each([
    ['/tree/feature/topic/one', 'feature/topic', 'tree', 'one'],
    ['/blob/main/one/SKILL.md', 'main', 'tree', 'one'],
    ['/releases/tag/v1.0', 'v1.0', 'tag', ''],
    ['/commit/' + commit, commit, 'commit', ''],
    ['/tree/' + commit + '/one', commit, 'tree', 'one'],
    ['.git/', '', 'default', ''],
  ])('resolves %s without expanding the directory', async (suffix, name, kind, directory) => {
    const reader = transport(name);
    const list = await catalog(reader, repo + suffix);
    expect(reader.resolve.mock.calls[0]![0].refs).toContainEqual({ name, kind });
    expect(reader.tree.mock.calls[0]![0].directory).toBe(directory);
    expect(list.skills.map(s => s.directory)).toEqual(directory ? ['one'] : ['one', 'two']);
    expect(reader.file).toHaveBeenCalledTimes(list.skills.length);
  });

  it('rejects foreign origins, credentials and normalized path tricks before resolving', async () => {
    const reader = transport();
    for (const url of ['https://user@github.com/a/b', 'https://github.com.evil/a/b', 'http://github.com/a/b',
      repo + '?q=x', repo + '/tree/a/%2e%2e', repo + '/tree/a/b%2fc', repo + '/tree/a/%5C', repo + '/blob/a/test.md']) {
      expect(await discoverGitHubSkills(url, reader)).toEqual({ status: 'unsupported' });
    }
    expect(reader.resolve).not.toHaveBeenCalled();
  });

  it('stops before listing private, ambiguous or unpinned sources and redacts transport errors', async () => {
    const reader = transport();
    const matches = [{ name: 'main', commit }];
    reader.resolve.mockResolvedValueOnce({ visibility: 'private', matches })
      .mockResolvedValueOnce({ visibility: 'public', matches: [...matches, { name: 'main/one', commit }] })
      .mockResolvedValueOnce({ visibility: 'public', matches: [{ name: 'main', commit: 'latest' }] })
      .mockRejectedValueOnce(Error('redirect'));
    for (const status of ['unsupported', 'ambiguous-ref', 'error', 'error']) {
      expect(await discoverGitHubSkills(repo + '/tree/main/one', reader)).toEqual({ status });
    }
    expect(reader.tree).not.toHaveBeenCalled();
  });

  it('refuses incomplete trees, descriptor floods and oversized reads', async () => {
    const reader = transport();
    const entries = Array.from({ length: 25 }, (_, n) => ({ path: n + '/SKILL.md', mode: '100644', size: 1 }));
    reader.tree.mockResolvedValueOnce({ truncated: true, entries: [] })
      .mockResolvedValueOnce({ truncated: false, entries })
      .mockResolvedValueOnce({ truncated: false, entries: [{ ...entries[0]!, size: MAX_SKILL_PACKAGE_BYTES + 1 }] });
    for (let i = 0; i < 3; i++) expect(await discoverGitHubSkills(repo, reader)).toMatchObject({ status: 'limit' });
    expect(reader.file).not.toHaveBeenCalled();
  });

  it('refuses traversal, nested skills, unsupported files and excess members before downloading', async () => {
    for (const path of ['../x.md', '%2e%2e/x.txt', '/x.txt', 'NUL.md', 'x.key.txt', 'test.js', 'two/file.json', 'file://x.txt']) {
      const reader = transport('main', { ...fixture, 'SKILL.md': manifest + '[x](' + path + ')' });
      const list = await catalog(reader, repo + '/blob/main/SKILL.md');
      expect(await list.acquire('')).toEqual({ status: 'unsupported', path });
      expect(reader.file).toHaveBeenCalledTimes(1);
    }
    const links = Array.from({ length: MAX_SKILL_FILES }, (_, n) => '[x](' + n + '.md)').join('');
    const reader = transport('', { 'SKILL.md': manifest + links });
    for (let i = 0; i < MAX_SKILL_FILES; i++) reader.entries.push({ path: i + '.md', mode: '100644', size: 1 });
    expect(await (await catalog(reader)).acquire('')).toMatchObject({ status: 'limit' });
    expect(reader.file).toHaveBeenCalledTimes(1);
  });

  it('names what the text leads to and the package lacks, without downloading it', async () => {
    const reader = transport('', {
      'SKILL.md': manifest + '[guide](references/guide.md) [gone](gone.md) ![figure](figure.png) 运行scripts/run.py后核对。See LICENSE.txt, README and extra.csv.',
      'references/guide.md': '[next](next.md) [up](../../other.md) [web](https://example.invalid/x.md) then `terms.json`',
      'references/next.md': 'x', 'references/terms.json': '{}', 'scripts/run.py': 'x', 'scripts/unused.py': 'x', 'LICENSE.txt': 'Synthetic licence', README: 'x', 'extra.csv': 'a', 'unnamed.md': 'x',
    });
    const result = await (await catalog(reader)).acquire('');
    if (result.status !== 'ok') throw Error(result.status);
    expect(result.members.map(member => member.path)).toEqual(['LICENSE.txt', 'SKILL.md', 'references/guide.md']);
    const gap = (path: string, reason: string, neededBy: string, core: boolean) => ({ path, reason, neededBy, core });
    expect(result.gaps).toEqual([
      gap('../other.md', 'missing', 'references/guide.md', false), gap('extra.csv', 'not-acquired', 'SKILL.md', true), gap('figure.png', 'missing', 'SKILL.md', false),
      gap('gone.md', 'missing', 'SKILL.md', true), gap('references/next.md', 'not-acquired', 'references/guide.md', false),
      gap('references/terms.json', 'not-acquired', 'references/guide.md', false), gap('scripts/', 'not-acquired', 'SKILL.md', true), gap('scripts/run.py', 'not-acquired', 'SKILL.md', true),
    ]);
    expect(await (await catalog(transport())).acquire('two')).toMatchObject({ status: 'ok', gaps: [] });
  });

  it('never expands links, executable files or submodules', async () => {
    for (const mode of ['120000', '100755', '160000']) {
      const reader = transport();
      if (mode === '160000') reader.entries.push({ path: 'one/references', mode, size: 0 });
      else reader.entries[1]!.mode = mode;
      expect(await (await catalog(reader)).acquire('one')).toEqual({ status: 'unsupported', path: 'one/references/a.md' });
      expect(reader.file).toHaveBeenCalledTimes(2);
    }
  });

  it('rejects binary and mislabeled data, and observes cancellation during the last read', async () => {
    const reader = transport();
    const list = await catalog(reader);
    const controller = new AbortController();
    reader.file.mockResolvedValueOnce(Buffer.from([0, 255])).mockResolvedValueOnce(Buffer.from('#!'))
      .mockResolvedValueOnce(Buffer.from('too long')).mockImplementationOnce(async () => {
        controller.abort();
        return Buffer.from('{}');
      });
    for (const status of ['unsupported', 'unsupported', 'error', 'cancelled']) {
      expect(await list.acquire('two', controller.signal)).toEqual(status === 'cancelled' ? { status } : { status, path: 'two/file.json' });
    }
  });
});
