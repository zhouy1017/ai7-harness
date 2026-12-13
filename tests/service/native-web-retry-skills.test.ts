import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { skillsBeforeSwitch } from '../../src/service/analysis/task-skills.js';
import { readTaskSkillUsage } from '../../src/service/analysis/unit-skills.js';
import { ImportedSkillExecution } from '../../src/service/imported-skill-execution.js';
import { acquireSkillFiles, ImportedSkills } from '../../src/service/imported-skills.js';
import { inspectNativeWebSwitch, pressNativeWebSwitch } from '../../src/service/native-web-switch.js';
import { parseReviewCategoryUnitMessageHeader } from '../../src/service/review/review-category-contract.js';
import { armPerTicketHostAdmission } from '../../src/shared/network-denial.js';
import type { ServiceOperationMap } from '../../src/shared/protocol.js';
import { NativeWebBook } from '../support/native-web-suite.js';

armPerTicketHostAdmission();

it('retries the same Skill-bearing unit once and refuses a stale switch before launching any category', async () => {
  const book = await NativeWebBook.open('anthropic-claude', { saved: true });
  const db = new DatabaseSync(join(book.roots.dataRoot, 'store', 'ai7.sqlite'));
  try {
    const use = new ImportedSkillExecution(db, new ImportedSkills(db), () => null);
    const { skillId } = use.skills.keep(acquireSkillFiles({ source: 'synthetic', files: [{ path: 'SKILL.md',
      bytes: Buffer.from('---\nname: synthetic\ndescription: Synthetic check.\n---\nSynthetic joined method.') }] }));
    use.optIn({ ...use.preview(skillId), mode: 'manual', scope: { kind: 'all-books' }, acceptedOmissions: [] });
    const category = 'academic-integrity';
    const first = () => book.of('unit').filter(wire => parseReviewCategoryUnitMessageHeader(wire.user)!.ordinal === 1);
    book.reply = (wire, _nth, kind) => kind === 'unit' && parseReviewCategoryUnitMessageHeader(wire.user)!.ordinal === 1 &&
      first().length <= 2 ? { native: 'failed', text: '{invalid' } : null;
    const run = await book.drive(book.launch([category], { skills: { requestedSkillIds: [skillId], excludedSkillIds: [] } }), category);
    expect(first().map(wire => wire.native.join())).toEqual(['web_search,web_fetch', 'web_search,web_fetch', 'web_fetch']);
    expect(first()[0]!.user.includes('Synthetic joined method.')).toBe(true);
    expect(first()[1]!.user.startsWith(first()[0]!.user + '\n\n【联网工具重试】')).toBe(true);
    expect(book.searchServices).toEqual([]);
    expect(book.charged(run)).toEqual({ admitted: book.requests, paid: book.requests });
    const receipts = readTaskSkillUsage(db, run.runRecordId, book.bookId).filter(item => item.unitOrdinal === 1);
    expect(receipts.map(item => item.skillId)).toEqual([skillId, skillId, skillId]);
    expect(new Set(receipts.map(item => item.unitMessageDigest)).size).toBe(1);
    expect(new Set(receipts.map(item => item.requestId)).size).toBe(3);
    const host = book.store.nativeWebSwitchHost(book.policy);
    const source = { bookId: book.bookId, runRecordId: run.runRecordId };
    const offer = inspectNativeWebSwitch(host, source).offers[0]!;
    const press = () => pressNativeWebSwitch(host, { ...source, ability: 'search', digest: offer.digest, clientCommandId: randomUUID() });
    const pressed = press();
    if (pressed.outcome !== 'launch') throw new Error('Missing switch');
    use.withdraw(skillId);
    expect(inspectNativeWebSwitch(host, source).offers).toEqual([]);
    expect(press().outcome).toBe('stale');
    const input = { ...pressed.launch.input, bookId: book.bookId } as ServiceOperationMap['launchReviewRun']['input'];
    expect(() => book.store.launchReviewRun(input, book.policy)).toThrow('已停用');
    expect(book.read<number>('SELECT count(*) FROM review_runs')).toBe(1);
  } finally { db.close(); await book.close(); }
});

it('keeps each sibling’s own selection and leaves a new automatic Skill out of a switched review', async () => {
  const book = await NativeWebBook.open('anthropic-claude', { saved: true });
  const db = new DatabaseSync(join(book.roots.dataRoot, 'store', 'ai7.sqlite'));
  try {
    const use = new ImportedSkillExecution(db, new ImportedSkills(db), () => null);
    function automatic(name: string) {
      const { skillId } = use.skills.keep(acquireSkillFiles({ source: name, files: [{ path: 'SKILL.md',
        bytes: Buffer.from(`---\nname: ${name}\ndescription: Synthetic checking.\n---\nSynthetic ${name}.`) }] }));
      use.optIn({ ...use.preview(skillId), mode: 'automatic', scope: { kind: 'all-books' }, acceptedOmissions: [] });
      return skillId;
    }
    const academic = automatic('academic'), style = automatic('style');
    const category = 'academic-integrity';
    book.reply = (wire, _nth, kind) => kind === 'unit' && wire.native.includes('web_search') &&
      parseReviewCategoryUnitMessageHeader(wire.user)!.ordinal === 1 ? { native: 'failed', text: '{invalid' } : null;
    const run = await book.drive(book.launch([category, 'style-and-format']), category);
    const prior = (kind: string) => skillsBeforeSwitch(db, kind, { runRecordId: run.runRecordId,
      kind: 'editorial-review/academic-integrity', abilities: ['search'] })?.frozen?.selected.map(entry => entry.pin.skillId);
    expect(prior('editorial-review/academic-integrity')).toEqual([academic]);
    expect(prior('editorial-review/style-and-format')).toEqual([style]);
    expect(prior('editorial-review/typos-and-usage')).toBeUndefined();
    automatic('integrity');
    const host = book.store.nativeWebSwitchHost(book.policy);
    const source = { bookId: book.bookId, runRecordId: run.runRecordId };
    const offer = inspectNativeWebSwitch(host, source).offers[0]!;
    const pressed = pressNativeWebSwitch(host, { ...source, ability: 'search', digest: offer.digest, clientCommandId: randomUUID() });
    if (pressed.outcome !== 'launch') throw new Error('Missing switch');
    book.reply = () => null;
    const input = { ...pressed.launch.input, bookId: book.bookId } as ServiceOperationMap['launchReviewRun']['input'];
    const again = await book.drive(book.store.launchReviewRun(input, book.policy).projection.run!.reviewRunId, category);
    const used = readTaskSkillUsage(db, again.runRecordId, book.bookId);
    expect(new Set(used.map(entry => entry.skillId))).toEqual(new Set([academic]));
  } finally { db.close(); await book.close(); }
});
