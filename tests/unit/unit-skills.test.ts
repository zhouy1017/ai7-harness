import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { ImportedSkillExecution } from '../../src/service/imported-skill-execution.js';
import { acquireSkillFiles, ImportedSkills } from '../../src/service/imported-skills.js';
import { taskSkillDisplay } from '../../src/service/task-skill-usage.js';
import { unitSkillSession } from '../../src/service/analysis/unit-skills.js';
import type { Selection } from '../../src/service/analysis/task-skills.js';
import { sha256Hex } from '../../src/service/analysis/canonical.js';

function session() {
  const db = new DatabaseSync(':memory:');
  createBaselineSchema(db);
  const bookId = randomUUID(), taskId = randomUUID();
  db.prepare("INSERT INTO books (book_id, stable_identity, title, created_at) VALUES (?, ?, '合成图书', 'now')").run(bookId, 'book:' + bookId);
  const choices = { requestedSkillIds: [] as string[], excludedSkillIds: [] };
  const use = new ImportedSkillExecution(db, new ImportedSkills(db), () => ({ taskId, bookId, tools: [], ...choices }));
  function install(name: string, required: boolean) {
    const body = '---\nname: ' + name + '\ndescription: Citations\n---\n' + name + ' [a](footnotes.md)';
    const { skillId } = use.skills.keep(acquireSkillFiles({ source: 'https://example.invalid/' + name,
      files: [{ path: 'SKILL.md', bytes: Buffer.from(body) }, { path: 'footnotes.md', bytes: Buffer.from('detail') }] }));
    if (required) choices.requestedSkillIds.push(skillId);
    use.optIn({ ...use.preview(skillId), mode: required ? 'manual' : 'automatic', scope: { kind: 'all-books' }, acceptedOmissions: [] });
    const result = use.pin(taskId, skillId);
    if (!result.ok) throw Error(result.code);
    return result.pin;
  }
  const required = install('required', true), optional = install('optional', false);
  const selected = [{ pin: required, references: [] }];
  // Fixed size per method isolates the reservation from prompt formatting and model token estimates.
  function compose(entries: readonly Selection[]) {
    const suffix = entries.map(({ pin }) => {
      const result = use.loadInstructions(pin);
      if (!result.ok) throw Error(result.code);
      return result.name;
    }).join('');
    return { suffix, digest: sha256Hex(suffix), usage: entries.map(({ pin }) => ({ pin, files: [] })) };
  }
  const open = (maxTotalTokens: number, legacy = false, scope: 'ordinary-production' | 'development-ci' = 'ordinary-production') => unitSkillSession(use, {
    choices, scope, candidates: [optional], selected, digest: compose(selected).digest, ...(legacy ? {} : { discoveryVersion: 1 }),
  }, { bookId, runRecordId: taskId, runBudgetCeiling: { kind: 'tokens', maxTotalTokens } }, compose(selected), compose, 4, 'imported-skill-reference');
  return { db, use, required, optional, open };
}

it('reserves both required units before admitting the first optional hit and charges a retry only once', () => {
  const { db, open } = session();
  try {
    const bounded = open(16);
    bounded.reserve([1, 2]);
    expect(bounded.message(1, 'citations')).toBe('citationsrequired');
    expect(bounded.message(1, 'citations')).toBe('citationsrequired');
    expect(bounded.message(2, 'next')).toBe('nextrequired');
    expect(() => open(15).reserve([1, 2])).toThrow(/预算/u);
  } finally { db.close(); }
});

it('keeps unversioned Runs on literal name matching without new files and rechecks each pinned grant', () => {
  const { db, open, use, optional } = session();
  try {
    const old = open(64, true);
    expect(old.message(1, 'citations footnotes')).toBe('citations footnotesrequired');
    expect(old.message(2, 'optional')).toBe('optionalrequiredoptional');
    const current = open(64);
    expect(current.message(1, 'citations footnotes')).toBe('citations footnotesrequiredoptional');
    expect(current.receipt(1, 'admission')).toEqual({});
    expect(current.current(1)).toBe(true);
    use.withdraw(optional.skillId);
    expect(current.current(1)).toBe(false);
    expect(current.message(2, 'citations')).toBe('citationsrequired');
    expect(old.current(2)).toBe(false);
  } finally { db.close(); }
});

it('retains admitted deterministic resources without claiming ordinary transport entry', () => {
  const { db, open } = session();
  try {
    const fixture = open(64, false, 'development-ci');
    const message = fixture.message(1, 'citations');
    fixture.sent(1, 'request', 'payload', message);
    expect(fixture.receipt(1, null)).toEqual({});
    expect(fixture.receipt(1, 'payload')).toEqual({ skillUsage: fixture.usageFor(1) });
  } finally { db.close(); }
});

it('bounds the drawer by UTF-8 bytes while keeping identities and only complete, safe package labels', () => {
  const entry = { runOrdinal: 2, categoryLabel: '体例与格式', name: '合成'.repeat(50), version: 3 };
  const files = Array.from({ length: 40 }, (_, i) => '资料/' + '例'.repeat(100) + i + '.md');
  const display = taskSkillDisplay([{ ...entry, files }, { ...entry, runOrdinal: 3, files: [] }])!;
  expect(Buffer.byteLength(JSON.stringify(display))).toBeLessThanOrEqual(8192);
  expect(display.truncated).toBe(true);
  expect(display.entries).toMatchObject([entry, { ...entry, runOrdinal: 3 }]);
  const shown = display.entries[0]!.files;
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThan(files.length);
  expect(shown).toEqual(files.slice(0, shown.length));
  expect(taskSkillDisplay([{ ...entry, files: ['../x', '/root', 'f'.repeat(64), '资料/例.md'] }])).toEqual({
    entries: [{ ...entry, files: ['资料/例.md'] }], truncated: true,
  });
  expect(taskSkillDisplay([{ ...entry, name: '../hidden', files }])).toEqual({ entries: [], truncated: true });
  expect(taskSkillDisplay([])).toBeUndefined();
});

it('rechecks carried Skill grants and only exempts the exact standalone accounting turn', () => {
  const { db, open, use, required, optional } = session();
  try {
    const fixture = open(64, false, 'development-ci');
    const user = (text: string) => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] });
    const prompt = fixture.message(1, 'citations footnotes') + ' additional context';
    fixture.noteSubmission(1, prompt);
    const prior = user(prompt);
    const next = { stage: 'units', unitOrdinal: 2, message: fixture.message(2, 'next') };
    fixture.noteSubmission(2, next.message);
    const turn = { stage: 'run-report-reflection', unitOrdinal: null, message: 'accounting' };
    const fresh = { provider: 'local', model: 'synthetic', messages: [user(turn.message)] };
    const accumulated = { ...fresh, messages: [prior, ...fresh.messages] };
    expect(fixture.requestCurrent(turn, accumulated)).toBe(true);
    use.withdraw(optional.skillId);
    expect(fixture.requestCurrent(turn, accumulated)).toBe(false);
    const continuation = { ...fresh, messages: [
      user(next.message),
      { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'tool-call', id: 'lookup', name: 'search', arguments: '{}' }] },
      { role: 'user', source: { kind: 'tool', callId: 'lookup' }, content: [{ type: 'tool-result', toolCallId: 'lookup', content: [{ type: 'text', text: 'result' }] }] },
    ] };
    expect(fixture.requestCurrent(next, continuation)).toBe(true);
    expect(fixture.requestCurrent(next, { ...continuation, messages: [prior, ...continuation.messages] })).toBe(false);
    use.withdraw(required.skillId);
    expect(fixture.requestCurrent(turn, fresh)).toBe(true);
    expect(fixture.requestCurrent(turn, null)).toBe(false);
    expect(fixture.requestCurrent(turn, { ...fresh, messages: [prior] })).toBe(false);
    expect(fixture.requestCurrent({ ...turn, stage: 'assurance-sampling' }, fresh)).toBe(false);
    expect(fixture.requestCurrent({ ...turn, unitOrdinal: 1 }, fresh)).toBe(false);
    expect(fixture.requestCurrent(turn, accumulated)).toBe(false);
  } finally { db.close(); }
});
