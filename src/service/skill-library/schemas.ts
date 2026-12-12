import { z } from 'zod';
import type { TaskSkillChoices } from '../../shared/protocol/skill-library.js';

/** Issue #1772 (K4c): what main may send for the Skill library and for the Skills of one task. Anything else never reaches an owner. */
const uuid = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const path = z.string().min(1).max(240);
const text = (max: number) => z.string().max(max).refine((value) => value.isWellFormed());
const mode = z.enum(['automatic', 'manual']);
const scope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all-books') }).strict(),
  z.object({ kind: z.literal('books'), bookIds: z.array(uuid).max(500) }).strict(),
]);
/** The finding sentences named back: as many and as long as a package of 96 KiB can give; the frame still bounds the whole. */
const acceptedOmissions = z.array(text(96 * 1024)).max(4096);
const use = z.object({ mode, scope, acceptedOmissions }).strict();
const categoryIds = z.array(z.string().min(1).max(80)).min(1).max(32);

const version = z.number().int().positive();
const key = { draftId: uuid, version };
const entries = z.array(z.object({
  path: path.refine(value => !/[\\:\x00-\x1f]/u.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..')),
  text: text(96 * 1024),
}).strict()).min(1).max(32);
const source = z.object({ kind: z.enum(['copy', 'edit']), revisionId: uuid }).strict();

const existing = z.union([source, z.object({ kind: z.literal('draft'), ...key }).strict()]);
const request = z.discriminatedUnion('task', [
  z.object({ task: z.literal('write'), target: z.union([existing, z.object({ kind: z.literal('new') }).strict()]),
    intent: text(4000), output: text(1000).optional(), constraints: z.array(text(500)).max(12).optional(),
    answers: z.object({ intent: text(4000), question: text(500) }).strict().optional() }).strict(),
  z.object({ task: z.literal('translate'), target: existing, paths: z.array(path).min(1).max(32).optional(), intent: text(4000).optional() }).strict(),
]);
export const skillLibraryInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('writing-preview'), request }).strict(),
  z.object({ action: z.literal('writing'), workId: uuid, request, reviewDigest: digest }).strict(),
  z.object({ action: z.literal('translate-labels'), workId: uuid, items: z.array(z.object({ previewId: uuid, reviewDigest: digest }).strict()).min(1).max(24) }).strict(),
  z.object({ action: z.literal('draft-list'), query: text(200).optional() }).strict(),
  z.object({ action: z.literal('draft-start'), source: source.optional(), entries: entries.optional() }).strict()
    .refine(input => (input.source === undefined) !== (input.entries === undefined)),
  z.object({ action: z.literal('draft-view'), ...key }).strict(),
  z.object({ action: z.literal('draft-compare'), ...key, earlierVersion: version }).strict(),
  z.object({ action: z.literal('draft-revise'), ...key, change: z.enum(['translate', 'revise']), entries }).strict(),
  z.object({ action: z.literal('draft-restore'), ...key, earlierVersion: version }).strict(),
  z.object({ action: z.literal('draft-discard'), ...key }).strict(),
  z.object({ action: z.literal('draft-preview'), ...key, grant: use.nullable() }).strict(),
  z.object({ action: z.literal('draft-confirm'), ...key, grant: use.nullable(), reviewDigest: digest }).strict(),
  z.object({ action: z.literal('update-preview'), candidateId: uuid }).strict(),
  z.object({ action: z.literal('update-resolve'), candidateId: uuid, reviewDigest: digest, acceptItems: acceptedOmissions,
    resolutions: z.array(z.object({ path, choice: z.enum(['local', 'upstream']) }).strict()).max(96) }).strict(),
  z.object({ action: z.literal('retire-preview'), skillId: uuid }).strict(),
  z.object({ action: z.literal('retire-confirm'), skillId: uuid, reviewDigest: digest }).strict(),
  z.object({ action: z.literal('list'), collection: z.enum(['all', 'built-in', 'local', 'external']).optional(), filter: z.enum(['all', 'in-use', 'not-in-use', 'needs-review', 'unusable']).optional(), query: text(200).optional(), bookId: uuid.optional(), before: uuid.optional() }).strict(),
  z.object({ action: z.literal('export'), skillId: uuid, revisionId: uuid, reviewDigest: digest }).strict(),
  z.object({ action: z.literal('inspect'), skillId: uuid }).strict(),
  z.object({ action: z.literal('read'), skillId: uuid, path }).strict(),
  z.object({ action: z.literal('opt-in'), skillId: uuid, revisionId: uuid, reviewDigest: digest, mode, scope, acceptedOmissions }).strict(),
  z.object({ action: z.literal('withdraw'), skillId: uuid }).strict(),
  z.object({ action: z.literal('task-options'), bookId: uuid,
    task: z.discriminatedUnion('kind', [z.object({ kind: z.literal('baseline-analysis') }).strict(), z.object({ kind: z.literal('review'), categoryIds }).strict()]) }).strict(),
  z.object({ action: z.literal('github-find'), workId: uuid, text: text(4000).optional(),
    address: z.object({ repository: text(140), ref: z.object({ kind: z.enum(['tag', 'branch', 'commit']), name: text(240) }).strict().optional(), directory: text(240).optional() }).strict().optional() }).strict(),
  z.object({ action: z.literal('github-preview'), workId: uuid, findId: uuid, directories: z.array(z.string().max(240)).min(1).max(24) }).strict(),
  z.object({ action: z.literal('github-check-update'), workId: uuid, skillId: uuid }).strict(),
  z.object({ action: z.literal('github-install'), workId: uuid, items: z.array(z.object({ previewId: uuid, reviewDigest: digest, use: use.nullable() }).strict()).min(1).max(24) }).strict(),
  z.object({ action: z.literal('cancel'), workId: uuid }).strict(),
  z.object({ action: z.literal('github-wait'), workId: uuid }).strict(),
]);

const taskSkillChoices: z.ZodType<TaskSkillChoices> = z.object({
  requestedSkillIds: z.array(uuid).max(64), excludedSkillIds: z.array(uuid).max(512),
  references: z.array(z.object({ skillId: uuid, path }).strict()).max(16).optional(),
}).strict();
export const validTaskSkillChoices = (value: unknown): boolean => value === undefined || taskSkillChoices.safeParse(value).success;
