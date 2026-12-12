import type { ResolvedModelFixture } from '../provider/model-fixture.js';
import { JOURNEY_FIXTURE, offlineSkillAuthor, withSkillEcho } from '../skill-library/journey.js';
import { GitHubSkillRefusal, type GitHubSkillReader } from './index.js';

const repository = 'synthetic/j13-skills';
const first = 'a'.repeat(40);
const second = 'b'.repeat(40);

/** A single J-13 adapter preset pairs the existing replay with a process-local, offline public source and the synthetic answers K8b's stage reads. */
export function skillJourney(control: string | undefined, journey: string | undefined, scope: string) {
  if (control !== 'j13-skill-install') return { adapter: control, reader: null, author: null, replay: (fixture: ResolvedModelFixture) => fixture };
  if (journey !== 'J-13' || scope !== 'development-ci') throw new GitHubSkillRefusal('unsupported');
  return { adapter: JOURNEY_FIXTURE, reader: offlineReader(), author: offlineSkillAuthor(), replay: withSkillEcho };
}

function offlineReader(): GitHubSkillReader {
  // One discarded discovery, then a second discovery. The source moves on the first confirmation and stays put.
  let discoveries = 0;
  function check(request: Parameters<GitHubSkillReader[keyof GitHubSkillReader]>[0]) {
    request.signal.throwIfAborted();
    if (request.repository !== repository || request.credentials !== 'omit' || request.redirect !== 'error') throw new GitHubSkillRefusal('unsupported');
  }
  function files(commit: string) {
    if (commit !== first && commit !== second) throw new GitHubSkillRefusal('not-found');
    const manifest = (name: string, description: string) => new TextEncoder().encode(
      `---\nname: ${name}\ndescription: ${description}\nlicense: MIT\n---\n\n核对标点。\n`,
    );
    return new Map([
      ['style/SKILL.md', manifest('j13-style', commit === first ? '合成体例甲' : '合成体例乙')],
      ['notes/SKILL.md', manifest('j13-notes', '合成注释')],
    ]);
  }
  return {
    async resolve(request) {
      check(request);
      const { refs } = request;
      if (refs.length !== 1 || refs[0]?.kind !== 'default' || refs[0].name !== '') throw new GitHubSkillRefusal('unsupported');
      return { visibility: 'public', matches: [{ name: '', commit: ++discoveries <= 2 ? first : second }] };
    },
    async tree(request) {
      check(request);
      if (request.directory !== '' || request.maxEntries < 2) throw new GitHubSkillRefusal('unsupported');
      return { truncated: false, entries: Array.from(files(request.commit), ([path, bytes]) => ({ path, mode: '100644', size: bytes.length })) };
    },
    async file(request) {
      check(request);
      const bytes = files(request.commit).get(request.path);
      if (!bytes || bytes.length > request.maxBytes) throw new GitHubSkillRefusal('not-found');
      return bytes;
    },
  };
}
