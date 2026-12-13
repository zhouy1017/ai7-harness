import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { discoverGitHubSkills } from '../../src/service/skill-github/index.js';
import { skillJourney } from '../../src/service/skill-github/journey.js';
import { openSkillLibraryBridge } from '../support/skill-library-bridge.js';

const preset = 'j13-skill-install';
const address = 'https://github.com/synthetic/j13-skills';

it('admits only the J-13 CI preset and the bundled public repository at its root', async () => {
  for (const scope of ['ordinary-production', 'developer-live', 'unknown']) expect(() => skillJourney(preset, 'J-13', scope)).toThrow();
  expect(() => skillJourney(preset, 'J-04', 'development-ci')).toThrow();
  expect(skillJourney('sample1-review-cross-chapter-authored', 'J-13', 'development-ci').reader).toBeNull();
  const reader = skillJourney(preset, 'J-13', 'development-ci').reader!;
  for (const url of [address + '-other', address + '/tree/main/style', 'file:///other']) {
    expect((await discoverGitHubSkills(url, reader)).status).toBe('unsupported');
  }
  await expect(reader.file({ repository: 'synthetic/j13-skills', commit: 'a'.repeat(40), path: 'other', maxBytes: 100,
    signal: new AbortController().signal, credentials: 'omit', redirect: 'error' })).rejects.toThrow();
});

it('moves only at confirmation and requires a fresh review without any outbound fetch', async () => {
  const bridge = await openSkillLibraryBridge({});
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'));
  try {
    bridge.restart(false).connect(skillJourney(preset, 'J-13', 'development-ci').reader!);
    const preview = async () => {
      const found = await bridge.skillLibrary<'github-find'>({ action: 'github-find', workId: randomUUID(), text: '请安装 ' + address + ' 里的技能' });
      if (found.status !== 'found') throw Error(found.status);
      expect(found.question).toBeTruthy();
      expect(found.skills).toHaveLength(2);
      const shown = await bridge.skillLibrary<'github-preview'>({ action: 'github-preview', workId: randomUUID(), findId: found.findId, directories: ['style'] });
      if (shown.status !== 'previewed') throw Error(shown.status);
      return shown.previews[0]!;
    };
    await preview();
    const { previewId, reviewDigest } = await preview();
    const changed = await bridge.skillLibrary<'github-install'>({ action: 'github-install', workId: randomUUID(), items: [{ previewId, reviewDigest, use: null }] });
    expect(changed).toMatchObject({ status: 'changed', previews: [{ source: { commit: 'b'.repeat(40) }, canOptIn: true, license: 'MIT' }] });
    expect((await bridge.skillLibrary<'list'>({ action: 'list' })).skills).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); bridge.close(); }
});
