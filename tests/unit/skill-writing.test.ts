import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBaselineSchema } from '../../src/service/baseline-schema.js';
import { acquireSkillFiles } from '../../src/service/imported-skills.js';
import { SkillAuthoring } from '../../src/service/skill-authoring.js';
import { prepareSkillLabels, settleSkillLabels } from '../../src/service/skill-library/label-translation.js';
import { SkillWriting, type SkillModelAnswer } from '../../src/service/skill-library/writing.js';
import { readSkillWritingAnswer, SKILL_WRITING_CONTRACTS } from '../../src/service/skill-library/writing-contract.js';
import { routeSkillRequest } from '../../src/service/skill-library/writing-request.js';
import type { SkillWritingRequest, SkillWritingResult } from '../../src/shared/protocol/skill-writing.js';

// Every answer below is a synthetic stand-in for a captured reply. Nothing here can reach a model.
let db: DatabaseSync;
let author: SkillAuthoring;
let writing: SkillWriting;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  author = new SkillAuthoring(db);
  writing = new SkillWriting(author);
  db.exec('BEGIN');
  createBaselineSchema(db);
  db.exec('COMMIT');
});
afterEach(() => db.close());

const live = new AbortController().signal;
const reply = (value: object): SkillModelAnswer => ({ kind: 'answered', text: JSON.stringify({ schema: 'ai7.skill-writing.result/1', status: 'complete', ...value }) });
const ask = (request: SkillWritingRequest, value: object): SkillWritingResult => writing.settle(writing.prepare(request), reply(value), live);
function drafted(result: SkillWritingResult): Extract<SkillWritingResult, { status: 'drafted' }> {
  if (result.status !== 'drafted') throw Error(JSON.stringify(result));
  return result;
}
const payload = (message: string) => JSON.parse(message.slice(message.indexOf('\n') + 1)) as { request: object; skill: Record<string, unknown> | null; findings?: string[] };
const count = (table: string): number => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
const written = (): number[] => ['imported_skill_drafts', 'imported_skill_revisions', 'imported_skill_execution_events'].map(count);

const FRONT = '---\n# kept by its author\nname: citation-check\nlicense: MIT\ndescription: >\n  Check citations\n  in a manuscript.\nversion: 1.2.0\nallowed-tools: WebFetch Bash\n---\n';
const BODY = '\nRead [the style](style.md) first, then https://example.org/guide.\n\nCopyright (c) 2025 Synthetic Press\n';
const PACKAGE = [
  { path: 'SKILL.md', text: FRONT + BODY },
  { path: 'style.md', text: 'Cite as in [the manual](https://example.org/manual).\n' },
  { path: 'LICENSE', text: 'Synthetic licence text.\n' },
];
function external(extra: readonly { path: string; text: string }[] = []) {
  const source = 'github.com/synthetic/citations';
  const files = [...PACKAGE, ...extra].map(({ path, text }) => ({ path, bytes: Buffer.from(text) }));
  return author.skills.keep(acquireSkillFiles({ source, files, origin: { kind: 'github', repository: 'synthetic/citations', directory: '', commit: 'a'.repeat(40),
    digest: acquireSkillFiles({ source, files }).contentSha256, gaps: [] } }));
}
const textOf = (result: Extract<SkillWritingResult, { status: 'drafted' }>, path: string): string => result.draft.entries.find((entry) => entry.path === path)!.text;
const CREATED = { name: '参考文献核对', description: '核对参考文献的著录格式。', instructions: '# 步骤\n\n1. 按 [体例](style.md) 逐条核对。', files: [{ path: 'style.md', text: '作者在前。' }] };
const NEW: SkillWritingRequest = { task: 'write', target: { kind: 'new' }, intent: '写一个核对参考文献的技能', output: '问题清单', constraints: ['不改原文'] };

describe('writing one draft over several turns', () => {
  it('goes from a request to a draft and two revisions, each comparable and none saved or enabled', () => {
    const prepared = writing.prepare(NEW);
    expect(payload(prepared.message)).toEqual({ request: { intent: NEW.intent, output: '问题清单', constraints: ['不改原文'] }, skill: null });
    expect(prepared.disclosure).toMatchObject({ files: [], kept: [], leftOut: [] });
    const first = drafted(writing.settle(prepared, reply(CREATED), live));
    expect(first).toMatchObject({ draft: { version: 1, change: 'create', source: null, name: '参考文献核对' }, compatibility: { verdict: 'compatible' }, unfinished: [], notes: [] });

    const target = { kind: 'draft', draftId: first.draft.draftId, version: 1 } as const;
    const next = writing.prepare({ task: 'write', target, intent: '体例里加上年份' });
    expect(payload(next.message).skill).toMatchObject({ name: '参考文献核对', files: [{ path: 'style.md', text: '作者在前。\n' }] });
    const second = drafted(writing.settle(next, reply({ files: [{ path: 'style.md', text: '作者在前，年份在后。' }] }), live));
    expect(second.changes.map(({ path, change }) => [path, change])).toEqual([['SKILL.md', 'unchanged'], ['style.md', 'upstream']]);
    expect(textOf(second, 'SKILL.md')).toBe(textOf(first, 'SKILL.md'));

    const third = drafted(ask({ task: 'write', target: { ...target, version: 2 }, intent: '说明更短' }, { description: '核对“著录”格式，含 "a" 与 \'b\'。' }));
    expect(third.draft).toMatchObject({ draftId: first.draft.draftId, version: 3, change: 'revise', description: '核对“著录”格式，含 "a" 与 \'b\'。' });
    expect(author.compare(third.draft, 1).map(({ change }) => change)).toEqual(['upstream', 'upstream']);
    expect(written()).toEqual([3, 0, 0]);
  });

  it('takes up a kept Skill as version 1 exactly, sends no licence, and keeps every line the answer may not change', () => {
    const { revisionId, skillId } = external([{ path: 'run.sh', text: 'echo synthetic\n' }]);
    const prepared = writing.prepare({ task: 'write', target: { kind: 'edit', revisionId }, intent: '说明更短' });
    expect(prepared.disclosure).toMatchObject({ kept: ['LICENSE'], leftOut: ['run.sh'], files: [{ path: 'SKILL.md' }, { path: 'style.md' }] });
    expect(prepared.message).not.toContain('Synthetic licence text');
    expect(payload(prepared.message).skill).toMatchObject({ declarations: ['# kept by its author', 'license: MIT', 'version: 1.2.0', 'allowed-tools: WebFetch Bash'] });
    const result = drafted(writing.settle(prepared, reply({ description: 'Check citations.', instructions: 'Read [the style](style.md) first.' }), live));
    expect(result.draft).toMatchObject({ version: 2, change: 'revise', source: { kind: 'edit', revisionId } });
    expect(textOf(result, 'SKILL.md')).toBe(FRONT.replace('>\n  Check citations\n  in a manuscript.', '"Check citations."') + '\nRead [the style](style.md) first.\n\nCopyright (c) 2025 Synthetic Press\n');
    expect(textOf(result, 'LICENSE')).toBe('Synthetic licence text.\n');
    expect(result.notes).toEqual([expect.stringContaining('https://example.org/guide'), expect.stringContaining('版权'), expect.stringContaining('run.sh')]);
    expect(author.inspect({ draftId: result.draft.draftId, version: 1 }).files.map(({ path }) => path)).toEqual(['LICENSE', 'SKILL.md', 'style.md']);
    expect(author.skills.currentRevisionId(skillId)).toBe(revisionId);
  });

  it('follows the package where its SKILL.md lies, and its line ends', () => {
    const source = 'github.com/synthetic/nested';
    const files = PACKAGE.map(({ path, text }) => ({ path: path === 'LICENSE' ? path : `pack/${path}`, bytes: Buffer.from(text.replaceAll('\n', '\r\n')) }));
    const { revisionId } = author.skills.keep(acquireSkillFiles({ source, files }));
    const prepared = writing.prepare({ task: 'write', target: { kind: 'copy', revisionId }, intent: '补一份样例' });
    expect(payload(prepared.message).skill).toMatchObject({ files: [{ path: 'style.md' }] });
    const result = drafted(writing.settle(prepared, reply({ description: 'Short.', files: [{ path: 'style.md', text: 'Cite.\nhttps://example.org/manual' }, { path: 'samples.md', text: 'One.' }] }), live));
    expect(result.draft.entries.map(({ path }) => path)).toEqual(['LICENSE', 'pack/SKILL.md', 'pack/samples.md', 'pack/style.md']);
    expect(textOf(result, 'pack/style.md')).toBe('Cite.\r\nhttps://example.org/manual\r\n');
    expect(textOf(result, 'pack/SKILL.md')).toContain('description: "Short."\r\nversion: 1.2.0\r\n');
  });

  it('asks, declines or says there is nothing to change without writing', () => {
    const { revisionId } = external();
    const target = { kind: 'copy', revisionId } as const;
    expect(ask({ task: 'write', target, intent: '改好' }, { status: 'question', question: '要改哪一步？' })).toEqual({ status: 'question', question: '要改哪一步？' });
    expect(ask({ task: 'write', target, intent: '第一步', answers: { intent: '改好', question: '要改哪一步？' } }, { status: 'blocked', reason: '需要运行程序。' })).toEqual({ status: 'blocked', reason: '需要运行程序。' });
    expect(ask({ task: 'write', target, intent: '照旧' }, { instructions: BODY.trim() })).toMatchObject({ status: 'unchanged' });
    expect(written()).toEqual([0, 1, 0]);
  });
});

describe('what an answer cannot do', () => {
  it('leaves scope, grants, unsafe paths, scripts and protected fields out and keeps the rest', () => {
    const { revisionId } = external();
    const result = drafted(ask({ task: 'write', target: { kind: 'copy', revisionId }, intent: '改短' }, {
      scope: 'all-books', grant: { mode: 'automatic' }, description: 'Short.',
      files: [{ path: '../escape.md', text: 'x' }, { path: 'run.js', text: 'x' }, { path: 'LICENSE', text: 'mine' }, { path: 'more.md', text: 'More.' }],
      remove: ['LICENSE'], removeFields: ['allowed-tools', 'license'],
    }));
    expect(result.draft.entries.map(({ path }) => path)).toEqual(['LICENSE', 'SKILL.md', 'more.md', 'style.md']);
    expect(textOf(result, 'LICENSE')).toBe('Synthetic licence text.\n');
    expect(textOf(result, 'SKILL.md')).toContain('license: MIT');
    expect(textOf(result, 'SKILL.md')).not.toContain('Bash');
    expect(result.notes[0]).toContain('scope、grant');
    expect(result.unfinished).toEqual([expect.stringMatching(/^\.\.\/escape\.md：没有采用/u), expect.stringMatching(/^run\.js：没有采用/u)]);
    expect(written()[2]).toBe(0);
  });

  it.each([
    ['no JSON', 'Sure, here is your Skill.'], ['another shape', '{"result":"ok"}'], ['no instructions', JSON.stringify({ name: 'a', description: 'b' })],
    ['hidden characters', JSON.stringify({ ...CREATED, instructions: '步骤‮' })], ['a broken start', '{"status":"complete","name":"核'],
  ])('keeps nothing of an answer with %s', (_name, text) => {
    expect(writing.settle(writing.prepare(NEW), { kind: 'answered', text }, live)).toMatchObject({ status: 'unusable-answer' });
    expect(written()).toEqual([0, 0, 0]);
  });

  it('reads an answer through a fence and keeps what arrived whole of a broken one, saying so', () => {
    const fenced = writing.settle(writing.prepare(NEW), { kind: 'answered', text: `好的：\n\`\`\`json\n${JSON.stringify(CREATED)}\n\`\`\`` }, live);
    expect(drafted(fenced).unfinished).toEqual([]);
    const text = JSON.stringify({ ...CREATED, files: [...CREATED.files, { path: 'more.md', text: '后面' }] });
    const broken = drafted(writing.settle(writing.prepare(NEW), { kind: 'answered', text: text.slice(0, text.indexOf('后面')) }, live));
    expect(broken.draft.entries.map(({ path }) => path)).toEqual(['SKILL.md', 'style.md']);
    expect(broken.unfinished).toEqual([expect.stringContaining('断开')]);
    expect(readSkillWritingAnswer(JSON.stringify({ ...CREATED, status: 'blocked', reason: '缺少样例。' }))).toMatchObject({ status: 'partial', missing: ['缺少样例。'] });
  });
});

describe('an answer that comes too late', () => {
  it('never replaces a newer draft, a discarded one or another version of the Skill', () => {
    const first = drafted(ask(NEW, CREATED)).draft;
    const request = { task: 'write', target: { kind: 'draft', draftId: first.draftId, version: 1 }, intent: '改短' } as const;
    const late = writing.prepare(request);
    const newer = author.revise(first, 'revise', first.entries.map((entry) => ({ ...entry, text: `${entry.text}编辑自己加的。\n` })));
    expect(writing.settle(late, reply({ name: '旧回答' }), live)).toMatchObject({ status: 'review-required' });
    expect(author.pending()).toEqual([newer]);
    expect(() => writing.prepare(request)).toThrow(expect.objectContaining({ code: 'SKILL_DRAFT_STALE' }));
    const discarded = writing.prepare({ ...request, target: { ...request.target, version: 2 } });
    author.discard(newer);
    expect(writing.settle(discarded, reply({ name: '旧回答' }), live)).toMatchObject({ status: 'review-required' });

    const { revisionId } = external();
    const edit = { task: 'write', target: { kind: 'edit', revisionId }, intent: '改短' } as const;
    const overtaken = writing.prepare(edit);
    const own = author.start({ source: { kind: 'edit', revisionId }, entries: PACKAGE.map((entry) => entry.path === 'style.md' ? { ...entry, text: 'Mine.\n' } : entry) });
    const { compatibility } = author.preview(own);
    const grant = { mode: 'manual', scope: { kind: 'all-books' }, acceptedOmissions: compatibility.omissions.map(({ message }) => message) } as const;
    author.confirm(own, author.preview(own, grant).reviewDigest, grant);
    const before = written();
    expect(writing.settle(overtaken, reply({ description: 'Late.' }), live)).toMatchObject({ status: 'review-required' });
    expect(() => writing.prepare(edit)).toThrow(expect.objectContaining({ code: 'SKILL_DRAFT_STALE' }));
    expect(written()).toEqual(before);
  });

  it('writes nothing once cancelled or failed, says when the request may have counted, and takes one answer once', () => {
    const cancelled = AbortSignal.abort();
    const prepared = writing.prepare(NEW);
    expect(writing.settle(prepared, reply(CREATED), cancelled)).toMatchObject({ status: 'cancelled' });
    expect(() => writing.settle(prepared, reply(CREATED), live)).toThrow(expect.objectContaining({ code: 'SKILL_REQUEST_SETTLED' }));
    const unknown = { kind: 'failed', message: '没有收到完整回答。', outcomeUnknown: true } as const;
    expect(writing.settle(writing.prepare(NEW), unknown, live)).toEqual({ status: 'not-answered', outcomeUnknown: true, message: unknown.message });
    expect(writing.settle(writing.prepare(NEW), unknown, cancelled)).toMatchObject({ status: 'cancelled', message: expect.stringContaining('计入用量') as string });
    expect(written()).toEqual([0, 0, 0]);
  });
});

describe('text that came from learning', () => {
  it('is refused before a request exists, as a draft, as the Skill it became and as a copy of that', () => {
    const eligible = [{ memoryId: randomUUID(), version: 1 }];
    author = new SkillAuthoring(db, draft => expect(draft.memories).toEqual(eligible));
    writing = new SkillWriting(author);
    const learned = author.start({ entries: PACKAGE, memories: eligible });
    const refused = expect.objectContaining({ code: 'SKILL_LEARNED_TEXT_WITHHELD' }) as Error;
    for (const task of ['write', 'translate'] as const) expect(() => writing.prepare({ task, target: { kind: 'draft', ...learned }, intent: '改短' })).toThrow(refused);
    const revised = author.revise(learned, 'revise', PACKAGE.slice(0, 2));
    expect(() => writing.prepare({ task: 'write', target: { kind: 'draft', ...revised }, intent: '改短' })).toThrow(refused);
    const { revision } = author.confirm(revised, author.preview(revised).reviewDigest);
    const copy = author.start({ source: { kind: 'copy', revisionId: revision.revisionId } });
    expect(() => writing.prepare({ task: 'write', target: { kind: 'draft', ...copy }, intent: '改短' })).toThrow(refused);
    expect(() => writing.prepare({ task: 'translate', target: { kind: 'edit', revisionId: revision.revisionId } })).toThrow(refused);
    expect(drafted(ask(NEW, CREATED)).draft.version).toBe(1);
  });

  it('is refused again when the answer arrives for a target whose author now withholds it', () => {
    const first = drafted(ask(NEW, CREATED)).draft;
    const prepared = writing.prepare({ task: 'write', target: { kind: 'draft', draftId: first.draftId, version: 1 }, intent: '改短' });
    const open = author.open.bind(author);
    author.open = (key) => { const opened = open(key); return { ...opened, draft: { ...opened.draft, memories: [{ memoryId: randomUUID(), version: 1 }] } }; };
    expect(writing.settle(prepared, reply({ name: '旧回答' }), live)).toMatchObject({ status: 'review-required' });
    expect(written()).toEqual([1, 0, 0]);
  });
});

describe('translating the whole text', () => {
  const ZH = { name: '改名', description: '核对稿件中的引文。', instructions: '先读 [体例](style.md)，再看 https://example.org/guide。', files: [{ path: 'style.md', text: '按 [手册](https://example.org/manual) 著录。' }, { path: 'extra.md', text: '多出的文件' }] };

  it('keeps the identifier, links, notices and other files, and takes no file it was not asked for', () => {
    const { revisionId } = external([{ path: 'terms.json', text: '{"a":"b"}\n' }]);
    const prepared = writing.prepare({ task: 'translate', target: { kind: 'edit', revisionId } });
    expect(prepared.systemPrompt).toBe(SKILL_WRITING_CONTRACTS.translate.systemPrompt);
    expect(prepared.disclosure.files.map(({ path }) => path)).toEqual(['SKILL.md', 'style.md']);
    expect(payload(prepared.message)).toMatchObject({ request: {}, skill: { name: 'citation-check', description: 'Check citations in a manuscript.' } });
    const result = drafted(writing.settle(prepared, reply(ZH), live));
    expect(result.draft).toMatchObject({ version: 2, change: 'translate', name: 'citation-check', description: '核对稿件中的引文。' });
    expect(textOf(result, 'SKILL.md')).toBe(FRONT.replace('>\n  Check citations\n  in a manuscript.', '"核对稿件中的引文。"') + '\n先读 [体例](style.md)，再看 https://example.org/guide。\n\nCopyright (c) 2025 Synthetic Press\n');
    expect(textOf(result, 'terms.json')).toBe('{"a":"b"}\n');
    expect(result.notes).toEqual([expect.stringContaining('版权'), expect.stringContaining('extra.md')]);
    expect(result.unfinished).toEqual([]);
  });

  it('keeps the original of a file whose translation lost a link, and names what was not translated', () => {
    const { revisionId } = external();
    const result = drafted(ask({ task: 'translate', target: { kind: 'copy', revisionId } }, { description: ZH.description, instructions: '先读体例。', files: [ZH.files[0]] }));
    expect(textOf(result, 'SKILL.md')).toContain(BODY);
    expect(result.unfinished).toEqual([expect.stringMatching(/^SKILL\.md：.*style\.md/u)]);
    const partly = drafted(ask({ task: 'translate', target: { kind: 'copy', revisionId } }, { files: [ZH.files[0]] }));
    expect(partly.unfinished).toEqual(['简介没有译出，保留原文。', 'SKILL.md：没有译出，保留原文。']);
    const described = author.start({ entries: [{ path: 'SKILL.md', text: '---\nname: check\ndescription: 核对引文。\n---\nRead it all.\n' }] });
    expect(drafted(ask({ task: 'translate', target: { kind: 'draft', ...described } }, { instructions: '通读全文。' })).unfinished).toEqual([]);
  });

  it('sends only the files named, and nothing at all for text that is Chinese already or is data', () => {
    const { revisionId } = external([{ path: 'terms.json', text: '{"a":"b"}\n' }]);
    const target = { kind: 'copy', revisionId } as const;
    const prepared = writing.prepare({ task: 'translate', target, paths: ['style.md'] });
    expect(payload(prepared.message).skill).toEqual({ name: 'citation-check', files: [{ path: 'style.md', text: PACKAGE[1]!.text }] });
    const result = drafted(writing.settle(prepared, reply({ ...ZH, files: [ZH.files[0]] }), live));
    expect(result.draft).toMatchObject({ description: 'Check citations in a manuscript.' });
    expect(result.changes.filter(({ change }) => change !== 'unchanged').map(({ path }) => path)).toEqual(['style.md']);
    for (const path of ['terms.json', 'LICENSE', '../x.md']) expect(() => writing.prepare({ task: 'translate', target, paths: [path] })).toThrow(expect.objectContaining({ code: 'SKILL_PATH_INVALID' }));
    const chinese = drafted(ask(NEW, CREATED)).draft;
    expect(() => writing.prepare({ task: 'translate', target: { kind: 'draft', draftId: chinese.draftId, version: 1 } })).toThrow(expect.objectContaining({ code: 'SKILL_ALREADY_CHINESE' }));
  });
});

describe('the Chinese name shown before an installation', () => {
  const preview = (name: string, description: string) => ({ previewId: randomUUID(), reviewDigest: randomUUID(), name, description, installable: true });
  const english = preview('proofread', 'Proofread a manuscript for typos.');
  const other = preview('slides', 'Make slides.');

  it('sends two lines of the previews not in Chinese, and nothing when there are none', () => {
    const prepared = prepareSkillLabels([english, preview('校对', '校对稿件，含 PDF。'), other])!;
    expect(JSON.parse(prepared.message.split('\n')[1]!)).toEqual({ items: [{ n: 1, name: 'proofread', description: english.description }, { n: 2, name: 'slides', description: 'Make slides.' }] });
    expect(prepareSkillLabels([preview('校对', '校对稿件。')])).toBeNull();
    expect(prepareSkillLabels([preview('x', 'Hidden ‮ text')])).toBeNull();
  });

  it('takes each of the two lines for itself: the one in Chinese is neither sent nor replaced', () => {
    const named = preview('proofread', '校对稿件，含 PDF。');
    const described = preview('幻灯片', 'Make slides.');
    const prepared = prepareSkillLabels([named, described, { ...english, installable: false }])!;
    expect(JSON.parse(prepared.message.split('\n')[1]!)).toEqual({ items: [{ n: 1, name: 'proofread' }, { n: 2, description: 'Make slides.' }] });
    const digests = new Map<string, string>([named, described].map(({ previewId, reviewDigest }) => [previewId, reviewDigest]));
    const settle = (items: unknown) => settleSkillLabels(prepared, { kind: 'answered', text: JSON.stringify({ items }) }, (id) => digests.get(id), live);
    expect(settle([{ n: 1, name: '校对', description: '换掉的简介' }, { n: 2, name: '换掉的名称', description: '制作幻灯片。' }])).toMatchObject({ status: 'translated', labels: [
      { name: 'proofread', nameZh: '校对', descriptionZh: '校对稿件，含 PDF。' }, { name: '幻灯片', nameZh: '幻灯片', descriptionZh: '制作幻灯片。' }] });
    expect(settle([{ n: 1, description: '换掉的简介' }, { n: 2, name: '换掉的名称' }])).toMatchObject({ status: 'unusable-answer' });
    expect(prepareSkillLabels([{ ...english, installable: false }])).toBeNull();
    expect(written()).toEqual([0, 0, 0]);
  });

  it('answers for the exact previews only, each still bound to what was shown', () => {
    const digests = new Map<string, string>([[english.previewId, english.reviewDigest], [other.previewId, 'changed']]);
    const settle = (items: unknown, signal = live) => settleSkillLabels(prepareSkillLabels([english, other])!, { kind: 'answered', text: JSON.stringify({ items }) }, (id) => digests.get(id), signal);
    const items = [{ n: 2, name: '幻灯片', description: '制作幻灯片。' }, { n: 1, name: 'proofread', description: '校对稿件中的错别字。', enable: true }, { n: 9, name: '多余', description: '多余' }];
    const { previewId, reviewDigest, name, description } = english;
    expect(settle(items)).toEqual({ status: 'translated', labels: [{ previewId, reviewDigest, name, description, nameZh: null, descriptionZh: '校对稿件中的错别字。' }] });
    expect(settle([{ n: 1, name: 'proofread', description: 'same' }])).toMatchObject({ status: 'unusable-answer' });
    expect(settle(items, AbortSignal.abort())).toMatchObject({ status: 'cancelled' });
    expect(written()).toEqual([0, 0, 0]);
  });
});

describe('what the editor asks for', () => {
  it.each([
    ['写一个核对参考文献的技能，只给问题清单', null, 'write'], ['写一个翻译技能', null, 'write'], ['适合学术书的注释核查', 'new', 'write'],
    ['把比较两种引文格式的步骤加进去', 'skill', 'write'], ['删除第三步', 'skill', 'write'], ['语气再严格一点，改好后启用', 'skill', 'write'],
    ['请翻译成中文', 'skill', 'translate'], ['把全文译成中文，不要启用', 'skill', 'translate'],
    ['检查更新', 'skill', 'check-update'], ['有没有新版本？', 'skill', 'check-update'], ['和上一版有什么区别', 'skill', 'compare'], ['比较一下当前版本和上游', 'skill', 'compare'],
    ['回退到上一版', 'skill', 'rollback'], ['恢复修改前的版本', 'skill', 'rollback'], ['撤销刚才的修改', 'skill', 'rollback'], ['停用', 'skill', 'use'], ['导出', 'skill', 'export'], ['删除这个技能', 'skill', 'retire'],
    ['安装 https://github.com/synthetic/skills，翻译成中文', null, 'install'],
  ] as const)('reads %s', (text, about, expected) => {
    const route = routeSkillRequest(text, about);
    expect(route.kind === 'handoff' ? route.to : route.kind).toBe(expected);
  });

  it.each([['', 'skill'], ['更新', 'skill'], ['改一下', 'skill'], ['翻译成中文', null], ['语气再严格一点', null], ['翻译成中文，再把第三步改短', 'skill'], ['翻译成中文，然后回退到上一版', 'skill'],
    ['参照 https://github.com/synthetic/skills 写一个新的技能', null]] as const)('asks about %s', (text, about) => {
    expect(routeSkillRequest(text, about)).toMatchObject({ kind: 'clarify' });
  });
});
