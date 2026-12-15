import { describe, expect, it } from 'vitest';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { checkVersionConsistency, parseLedger } from '../../tools/check-version.mjs';
// @ts-expect-error Plain build tooling intentionally has no TypeScript declarations.
import { releaseCandidate } from '../../tools/release.mjs';

// ADR 0098: package.json, the version ledger, PROGRESS and the development plan name one version.
const ledger = [
  '# Software, data and build identity', '', 'prose', '', '## Version ledger', '',
  '| Version | Status | Wave or scope | Integrated dev commit | Tag / release |',
  '| --- | --- | --- | --- | --- |',
  '| 0.1.0 | integrated | Waves 1–20 and the governance wave | `a40bf0b8` | none |',
  '| 0.2.0 | planned | Wave 21 — the core completes | — | — |',
  '| 0.3.0 | planned | Wave 22 — desk work | — | — |',
  '| 0.5.0 | planned | Wave 23 — functional Beta | — | — |',
  '', '## Canonical inputs', '', '| Version | Status |', '| 9.9.9 | planned |',
].join('\n');
const progress = 'Checkpoint.\n\nVersion: integrated **0.1.0**, next **0.2.0** (Wave 21), under ADR 0098.\n';
const plan = [
  '3. **Wave 21 → 0.2.0 — the core completes:** …',
  '4. **Wave 22 → 0.3.0 — desk work:** …',
  '5. **Wave 23 → 0.5.0 — functional Beta:** …',
].join('\n');
const agreeing = { packageJson: { version: '0.1.0' }, ledgerMarkdown: ledger, progressMarkdown: progress, planMarkdown: plan };

const withCurrent = (version: string) => ({
  ...agreeing, packageJson: { version }, ledgerMarkdown: ledger.replace('0.1.0', version),
  progressMarkdown: progress.replace('0.1.0', version),
});
const tagFor = (version: string) => releaseCandidate({ sha: 'a'.repeat(40), gateRun: '1', version }).tag;

describe('reserved Windows versions across the four records and tag selection', () => {
  it.each(['0.1.0', '0.1.0-rc.1', '0.1.0-rc.10'])('accepts %s without implying publication', (version) => {
    expect(tagFor(version)).toBe(`v${version}`);
    expect(checkVersionConsistency(withCurrent(version))).toEqual([]);
  });

  it.each(['0.1.0-rc.0', '0.1.0-rc.01', '0.1.0-beta.1', '0.1.0+build', '10000.1.0'])('rejects %s even when repeated', (version) => {
    expect(() => tagFor(version)).toThrow(/input/);
    expect(checkVersionConsistency(withCurrent(version))).toEqual(expect.arrayContaining([
      'package-version-invalid', `ledger-version-invalid:${version}`,
    ]));
  });

  it('orders RC numbers before stable and compares the whole next version in both projections', () => {
    const rc = {
      packageJson: { version: '0.2.0-rc.2' },
      ledgerMarkdown: ledger.replace('| 0.2.0 | planned', [
        '| 0.2.0-rc.2 | candidate | Wave 21 | — | none |',
        '| 0.2.0-rc.10 | planned | Wave 21 | — | — |',
        '| 0.2.0 | planned',
      ].join('\n')),
      progressMarkdown: 'Version: candidate **0.2.0-rc.2**, next **0.2.0-rc.10**',
      planMarkdown: `Wave 21 → 0.2.0-rc.10\n${plan}`,
    };
    expect(checkVersionConsistency(rc)).toEqual([]);
    const changed = (patch: Partial<typeof rc>) => checkVersionConsistency({ ...rc, ...patch });
    expect(changed({ packageJson: { version: '0.2.0' } })).toContain('package-ledger-mismatch:0.2.0!=0.2.0-rc.2');
    expect(changed({ progressMarkdown: rc.progressMarkdown.replace('-rc.2', '') })).toContain('progress-integrated-mismatch:0.2.0');
    expect(changed({ progressMarkdown: rc.progressMarkdown.replace('-rc.10', '-rc.1') })).toContain('progress-next-mismatch:0.2.0-rc.1');
    expect(changed({ ledgerMarkdown: rc.ledgerMarkdown.replace('-rc.10', '-rc.2') })).toContain('ledger-version-duplicate:0.2.0-rc.2');
    expect(changed({ ledgerMarkdown: rc.ledgerMarkdown.replace('-rc.10', '-rc.1') })).toContain('ledger-order:0.2.0-rc.1');
    expect(changed({ ledgerMarkdown: rc.ledgerMarkdown.replace('-rc.2', '') })).toContain('ledger-order:0.2.0-rc.10');
    expect(changed({ planMarkdown: 'Wave 21 → 0.2.0-rc.10' })).toContain('plan-pair-missing:Wave 21 → 0.2.0');
    expect(changed({ planMarkdown: rc.planMarkdown.replace('-rc.10', '-rc.101') })).toContain('plan-pair-missing:Wave 21 → 0.2.0-rc.10');
  });

  it.each(['0.2.01', '0.2.0+build', '0.2.0-beta.1', '0.2.0.1'])('does not match a plan prefix in %s', (version) => {
    expect(checkVersionConsistency({ ...agreeing, planMarkdown: plan.replace('0.2.0', version) }))
      .toContain('plan-pair-missing:Wave 21 → 0.2.0');
  });
});

describe('one x.y.z version across package.json, the ledger, PROGRESS and the plan (ADR 0098)', () => {
  it('reads only the ledger section and keeps its row order', () => {
    const parsed = parseLedger(ledger);
    expect(parsed.findings).toEqual([]);
    expect(parsed.rows.map((row: { version: string; status: string }) => `${row.version}:${row.status}`))
      .toEqual(['0.1.0:integrated', '0.2.0:planned', '0.3.0:planned', '0.5.0:planned']);
    expect(parseLedger('# no ledger here').findings).toEqual(['ledger-section-missing']);
  });

  it('passes when every record names the same integrated and next versions', () => {
    expect(checkVersionConsistency(agreeing)).toEqual([]);
    const released = { ...agreeing, ledgerMarkdown: ledger.replace('| 0.1.0 | integrated |', '| 0.1.0 | released |') };
    expect(checkVersionConsistency(released)).toEqual([]);
    // Windows working trees check out CRLF; the records still agree.
    const crlf = (text: string) => text.replace(/\n/gu, '\r\n');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: crlf(ledger), progressMarkdown: crlf(progress), planMarkdown: crlf(plan) })).toEqual([]);
  });

  it('keeps Wave 23 at 0.5.0 Beta while the current package remains 0.4.1', () => {
    const beta = {
      packageJson: { version: '0.4.1' },
      ledgerMarkdown: ledger.replace('| 0.1.0 | integrated |', '| 0.4.1 | integrated |')
        .split('\n').filter((line) => !line.includes('| 0.2.0 |') && !line.includes('| 0.3.0 |')).join('\n'),
      progressMarkdown: 'Version: integrated **0.4.1**, next **0.5.0** (Wave 23 Beta)',
      planMarkdown: 'Wave 23 → 0.5.0 — functional Beta',
    };
    expect(checkVersionConsistency(beta)).toEqual([]);
    expect(checkVersionConsistency({ ...beta, packageJson: { version: '1.0.0' } }))
      .toContain('package-ledger-mismatch:1.0.0!=0.4.1');
  });

  it('records a Beta candidate without inventing a later wave or release', () => {
    const candidate = {
      packageJson: { version: '0.5.0' },
      ledgerMarkdown: ledger.split('\n').filter((line) => !line.includes('| 0.2.0 |') && !line.includes('| 0.3.0 |'))
        .join('\n').replace('| 0.5.0 | planned |', '| 0.5.0 | candidate |'),
      progressMarkdown: 'Version: candidate **0.5.0** (Wave 23 Beta); human testing pending.',
      planMarkdown: plan,
    };
    expect(checkVersionConsistency(candidate)).toEqual([]);
    expect(checkVersionConsistency({ ...candidate, packageJson: { version: '1.0.0' } }))
      .toContain('package-ledger-mismatch:1.0.0!=0.5.0');
  });

  it('names each disagreement instead of guessing', () => {
    expect(checkVersionConsistency({ ...agreeing, packageJson: { version: '0.2.0' } })).toContain('package-ledger-mismatch:0.2.0!=0.1.0');
    expect(checkVersionConsistency({ ...agreeing, packageJson: { version: 'v0.1.0' } })).toContain('package-version-invalid');
    expect(checkVersionConsistency({ ...agreeing, progressMarkdown: 'no version line' })).toContain('progress-version-line-missing');
    expect(checkVersionConsistency({ ...agreeing, progressMarkdown: progress.replace('**0.1.0**', '**0.0.9**') })).toContain('progress-integrated-mismatch:0.0.9');
    expect(checkVersionConsistency({ ...agreeing, progressMarkdown: progress.replace('**0.2.0**', '**0.3.0**') })).toContain('progress-next-mismatch:0.3.0');
    expect(checkVersionConsistency({ ...agreeing, planMarkdown: plan.replace('Wave 22 → 0.3.0', 'Wave 22 — desk work') })).toContain('plan-pair-missing:Wave 22 → 0.3.0');
    const disordered = ledger.replace('| 0.3.0 | planned | Wave 22', '| 0.1.5 | planned | Wave 22');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: disordered })).toContain('ledger-order:0.1.5');
    const duplicate = ledger.replace('| 0.3.0 | planned | Wave 22', '| 0.2.0 | planned | Wave 22');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: duplicate })).toContain('ledger-version-duplicate:0.2.0');
    const noWave = ledger.replace('Wave 22 — desk work', 'desk work');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: noWave })).toContain('ledger-planned-without-wave:0.3.0');
    const badStatus = ledger.replace('| 0.2.0 | planned |', '| 0.2.0 | someday |');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: badStatus })).toContain('ledger-status-invalid:0.2.0');
    const onlyPlanned = ledger.replace('| 0.1.0 | integrated |', '| 0.1.0 | planned |');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: onlyPlanned })).toContain('ledger-no-integrated-row');
    const badVersion = ledger.replace('| 0.2.0 | planned |', '| v0.2.0 | planned |');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: badVersion })).toContain('ledger-version-invalid:v0.2.0');
    const empty = ledger.split('\n').filter((line) => !/^[|] [0-9]/u.test(line)).join('\n');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: empty })).toContain('ledger-empty');
    const plannedBehind = ledger.replace('| 0.1.0 | integrated |', '| 0.1.0 | planned |').replace('| 0.2.0 | planned |', '| 0.2.0 | integrated |');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: plannedBehind })).toContain('ledger-planned-not-after-integrated');
    const nothingPlanned = ledger.split('\n').filter((line) => !line.includes('| planned |')).join('\n');
    expect(checkVersionConsistency({ ...agreeing, ledgerMarkdown: nothingPlanned })).toContain('progress-next-without-planned-row');
  });
});
