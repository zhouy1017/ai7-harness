import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ImportedSkillFile } from '../shared/protocol.js';
import { canonicalRecord, UUID_PATTERN } from './analysis/canonical.js';
import { assessSkillText, skillReferenceText } from './imported-skill-compatibility.js';
import { ImportedSkillExecution, type SkillUseMode, type SkillUseScope } from './imported-skill-execution.js';
import { ImportedSkillUpdates, reconcileFiles } from './imported-skill-updates.js';
import {
  acquireSkillFiles, convertFromSource, filesOf, hasExecutableBytes, ImportedSkills, isCodePath, isSkillFile, MAX_SKILL_FILES,
  MAX_SKILL_PACKAGE_BYTES, recordOf, requireSkill, type Row,
} from './imported-skills.js';

export interface SkillTextEntry { readonly path: string; readonly text: string }
export interface SkillDraftKey { readonly draftId: string; readonly version: number }
export interface SkillMemorySource { readonly memoryId: string; readonly version: number }
export interface SkillDraft extends SkillDraftKey {
  readonly state: 'pending' | 'discarded' | 'confirmed';
  readonly source: { readonly kind: 'edit' | 'copy'; readonly revisionId: string; readonly selection: number } | null;
  readonly memories: readonly SkillMemorySource[];
  readonly change: 'create' | 'edit' | 'copy' | 'translate' | 'revise' | 'restore';
  readonly restoredFrom: number | null;
  readonly recordedAt: string;
  readonly files: readonly ImportedSkillFile[];
  readonly digest: string;
  readonly confirmedRevisionId: string | null;
}
export interface SkillDraftGrant {
  readonly mode: SkillUseMode;
  readonly scope: SkillUseScope;
  readonly acceptedOmissions: readonly string[];
}

function fresh(value: unknown): asserts value {
  requireSkill(value, 'SKILL_DRAFT_STALE', '草稿、来源或权限已变更，请重新查看。');
}

/** Whether a draft can hold this file: text by its name and bytes, read without loss. */
export function isSkillText(file: ImportedSkillFile): boolean {
  return /(?:\.(?:md|markdown|txt|json|ya?ml|csv|tsv)|(?:^|\/)(?:LICENSE|NOTICE|COPYING))$/iu.test(file.path) &&
    !isCodePath(file.path) && !hasExecutableBytes(file) && Buffer.from(skillReferenceText(file)).toString('base64') === file.base64;
}

// Only losslessly round-trippable text packages cross the authoring/export boundary.
export function textPackage(entries: readonly SkillTextEntry[]) {
  requireSkill(Array.isArray(entries) && entries.length <= MAX_SKILL_FILES, 'SKILL_SIZE_INVALID', '文件数量超过上限。');
  const acquired = acquireSkillFiles({ source: 'ai7-draft', files: entries.map(({ path, text }) => {
    requireSkill(typeof path === 'string' && typeof text === 'string' && text.isWellFormed() && text.length <= MAX_SKILL_PACKAGE_BYTES &&
      !path.split('/').some(part => /[<>:"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)),
    'SKILL_TEXT_INVALID', '文件名或文字无效。');
    return { path, bytes: Buffer.from(text) };
  }) });
  requireSkill(acquired.files.filter(isSkillFile).length === 1, 'SKILL_NOT_A_PACKAGE', '需要一份 SKILL.md。');
  for (const file of acquired.files) {
    requireSkill(isSkillText(file), 'SKILL_TEXT_INVALID', '只能使用安全的文字资料。');
  }
  requireSkill(assessSkillText(acquired.files).verdict !== 'rejected', 'SKILL_TEXT_INVALID', '技能包不安全。');
  return acquired;
}

export function entriesOf(files: readonly ImportedSkillFile[]): SkillTextEntry[] {
  return files.map(({ path, base64 }) => ({ path, text: Buffer.from(base64, 'base64').toString('utf8') }));
}

export class SkillAuthoring {
  readonly skills: ImportedSkills;
  readonly updates: ImportedSkillUpdates;
  readonly #execution: ImportedSkillExecution;

  /** `requireMemories` throws unless what background learning built the draft from still holds. Without it no such draft is ever saved. */
  constructor(readonly db: DatabaseSync, private readonly requireMemories: ((draft: SkillDraft) => void) | null = null) {
    this.skills = new ImportedSkills(db);
    this.updates = new ImportedSkillUpdates(db, this.skills);
    this.#execution = new ImportedSkillExecution(db, this.skills, () => null);
  }

  #read(row: Row | undefined): SkillDraft {
    requireSkill(row, 'SKILL_DRAFT_NOT_FOUND', '找不到草稿。');
    const data = recordOf(row);
    requireSkill(data.schema === 'ai7.skill-draft/1' && data.draftId === row.draft_id && data.version === row.version &&
      data.state === row.state && data.recordedAt === row.recorded_at && typeof data.digest === 'string',
    'IMPORTED_SKILL_RECORD_INVALID', '草稿记录不一致。');
    filesOf(data.files, data.digest);
    return data as unknown as SkillDraft;
  }

  inspect({ draftId, version }: SkillDraftKey): SkillDraft {
    return this.#read(this.db.prepare('SELECT * FROM imported_skill_drafts WHERE draft_id = ? AND version = ?').get(draftId, version));
  }

  pending(): SkillDraft[] {
    return this.db.prepare(`SELECT * FROM imported_skill_drafts d WHERE state = 'pending'
      AND version = (SELECT max(version) FROM imported_skill_drafts WHERE draft_id = d.draft_id)
      ORDER BY recorded_at DESC`).all().map(row => this.#read(row));
  }

  // Historical audit remains available independently of ordinary library access.
  provenance(revisionId: string) {
    const revision = this.skills.revision(revisionId);
    const row = this.db.prepare('SELECT * FROM imported_skill_revisions WHERE revision_id = ?').get(revisionId)!;
    const record = recordOf(row);
    const draft = typeof record.draftId === 'string' && typeof record.draftVersion === 'number'
      ? this.inspect({ draftId: record.draftId, version: record.draftVersion }) : null;
    const retired = this.db.prepare('SELECT * FROM imported_skill_retirements WHERE skill_id = ?').get(revision.skillId);
    return { revision, source: this.skills.snapshot(revision.snapshotId), draft, retirement: retired ? recordOf(retired) : null };
  }

  #head(key: SkillDraftKey): SkillDraft {
    const draft = this.#read(this.db.prepare('SELECT * FROM imported_skill_drafts WHERE draft_id = ? ORDER BY version DESC LIMIT 1').get(key.draftId));
    fresh(draft.version === key.version && draft.state === 'pending');
    return draft;
  }

  /** Whether a learned draft may still be saved. A check that cannot be made does not hold, and the draft can still be discarded. */
  memoriesHold(draft: SkillDraft): boolean {
    if (draft.memories.length === 0) return true;
    try { this.requireMemories!(draft); return true; } catch { return false; }
  }

  #append(input: Omit<SkillDraft, 'recordedAt'>): SkillDraft {
    const draft = { ...input, recordedAt: new Date().toISOString() };
    const record = canonicalRecord({ schema: 'ai7.skill-draft/1', ...draft });
    this.db.prepare('INSERT INTO imported_skill_drafts VALUES (?, ?, ?, ?, ?, ?)').run(
      draft.draftId, draft.version, draft.state, draft.recordedAt, record.json, record.digest);
    return this.inspect(draft);
  }

  start(input: {
    readonly source?: { readonly kind: 'edit' | 'copy'; readonly revisionId: string };
    readonly entries?: readonly SkillTextEntry[];
    readonly memories?: readonly SkillMemorySource[];
  }): SkillDraft {
    return this.skills.transaction(() => {
      const base = input.source && this.skills.revision(input.source.revisionId);
      let source: SkillDraft['source'] = null;
      if (base && input.source) {
        this.skills.requireLive(base.skillId);
        fresh(input.source.kind === 'copy' || (input.source.kind === 'edit' && this.skills.currentRevisionId(base.skillId) === base.revisionId));
        source = { kind: input.source.kind, revisionId: base.revisionId, selection: this.skills.selectionSequence(base.skillId) };
      }
      const memories = (input.memories ?? []).map(({ memoryId, version }) => {
        requireSkill(UUID_PATTERN.test(memoryId) && Number.isSafeInteger(version) && version > 0, 'SKILL_MEMORY_INVALID', '记忆来源无效。');
        return { memoryId, version };
      });
      const pkg = textPackage(input.entries ?? entriesOf(base?.workingFiles ?? []));
      return this.#append({ draftId: randomUUID(), version: 1, state: 'pending', change: source?.kind ?? 'create',
        source, memories, restoredFrom: null, files: pkg.files, digest: pkg.contentSha256, confirmedRevisionId: null });
    });
  }

  revise(key: SkillDraftKey, change: 'translate' | 'revise', entries: readonly SkillTextEntry[]): SkillDraft {
    return this.skills.transaction(() => {
      const current = this.#head(key);
      requireSkill(change === 'translate' || change === 'revise', 'SKILL_CHANGE_INVALID', '草稿修改类型无效。');
      const pkg = textPackage(entries);
      return this.#append({ ...current, version: current.version + 1, change, restoredFrom: null, files: pkg.files, digest: pkg.contentSha256 });
    });
  }

  restore(key: SkillDraftKey, version: number): SkillDraft {
    return this.skills.transaction(() => {
      const current = this.#head(key);
      const earlier = this.inspect({ draftId: current.draftId, version });
      fresh(version < current.version);
      return this.#append({ ...current, version: current.version + 1, change: 'restore', restoredFrom: version, files: earlier.files, digest: earlier.digest });
    });
  }

  discard(key: SkillDraftKey): SkillDraft {
    return this.skills.transaction(() => {
      const current = this.#head(key);
      return this.#append({ ...current, version: current.version + 1, state: 'discarded' });
    });
  }

  compare(key: SkillDraftKey, version: number) {
    const earlier = this.inspect({ draftId: key.draftId, version });
    return reconcileFiles(earlier.files, earlier.files, this.inspect(key).files);
  }

  /** The pending draft at exactly this version, while the Skill it came from still stands where the draft took it up. */
  open(key: SkillDraftKey) {
    const draft = this.#head(key);
    if (draft.memories.length > 0) this.requireMemories?.(draft);
    const base = draft.source && this.skills.revision(draft.source.revisionId);
    if (base && draft.source) {
      this.skills.requireLive(base.skillId);
      fresh(this.skills.selectionSequence(base.skillId) === draft.source.selection &&
        (draft.source.kind === 'copy' || this.skills.currentRevisionId(base.skillId) === base.revisionId));
    }
    return { draft, base };
  }

  preview(key: SkillDraftKey, grant: SkillDraftGrant | null = null) {
    const { draft, base } = this.open(key);
    const current = base && this.#execution.preview(base.skillId);
    const source = base && this.skills.snapshot(base.snapshotId);
    const pkg = textPackage(entriesOf(draft.files));
    fresh(pkg.contentSha256 === draft.digest);
    const compatibility = assessSkillText(pkg.files, draft.source?.kind === 'edit' ? source?.origin : null);
    if (draft.source?.kind === 'copy' && source?.origin) {
      requireSkill(!assessSkillText(pkg.files, source.origin).blocking.some(item => item.code === 'source-gap'),
        'SKILL_NOT_USABLE', '复制前请补齐来源缺少的核心资料。');
    }
    const reviewDigest = canonicalRecord({ draft, current, source, basePreview: base?.previewDigest, assessment: compatibility.digest, grant }).digest;
    return { draft, base, current, source, compatibility, grant, reviewDigest,
      changes: reconcileFiles(base?.workingFiles ?? [], base?.workingFiles ?? [], draft.files) };
  }

  confirm(key: SkillDraftKey, reviewDigest: string, grant: SkillDraftGrant | null = null) {
    return this.skills.transaction(() => {
      const { draft, base, source, compatibility, reviewDigest: expected } = this.preview(key, grant);
      fresh(reviewDigest === expected && (draft.memories.length === 0 || this.requireMemories !== null));
      requireSkill(compatibility.verdict === 'compatible' || compatibility.verdict === 'partial', 'SKILL_NOT_USABLE', '请先解决技能兼容性问题。');
      const edit = draft.source?.kind === 'edit' ? base : null;
      const skillId = edit?.skillId ?? randomUUID();
      const pkg = textPackage(entriesOf(draft.files));
      const sourcePath = 'ai7-local:' + skillId;
      if (!edit) this.skills.insertIdentity(skillId, sourcePath);
      const snapshotId = edit?.snapshotId ?? this.skills.insertSnapshot(skillId, { ...pkg, sourcePath });
      const revisionId = this.skills.insertRevision({
        skillId, snapshotId, previousRevisionId: edit?.revisionId ?? null, files: pkg.files,
        // The name the preview showed: the converter keeps the escapes of a quoted one, which the assessment reads.
        conversion: { ...(edit ? { ...convertFromSource(pkg.files, pkg.contentSha256, edit.name, source?.origin ?? null),
          sourceRevision: edit.sourceRevision } : pkg.conversion), name: compatibility.name },
        provenance: { draftId: draft.draftId, draftVersion: draft.version, reviewDigest },
      });
      this.skills.appendSelection(skillId, revisionId, 'import', null, null);
      const shown = this.#execution.preview(skillId);
      fresh(shown.compatibility.digest === compatibility.digest);
      const status = grant === null ? shown.status : this.#execution.optIn({ ...grant, skillId, revisionId, reviewDigest: shown.reviewDigest });
      const closed = this.#append({ ...draft, version: draft.version + 1, state: 'confirmed', confirmedRevisionId: revisionId });
      return { draft: closed, revision: this.skills.revision(revisionId), status };
    });
  }

  compareUpdate(candidateId: string) {
    const candidate = this.updates.inspectCandidate(candidateId);
    this.skills.requireLive(candidate.skillId);
    const local = this.skills.revision(candidate.working.revisionId);
    const upstream = this.skills.snapshot(candidate.incoming.snapshotId);
    const current = this.#execution.preview(candidate.skillId);
    const reviewDigest = canonicalRecord({ candidate, current, local: local.previewDigest, upstream: upstream.contentSha256 }).digest;
    return { candidate, original: this.skills.snapshot(local.snapshotId), local, upstream, reviewDigest };
  }

  resolveUpdate(candidateId: string, reviewDigest: string, acceptItems: readonly string[],
    resolutions: readonly { readonly path: string; readonly choice: 'local' | 'upstream' }[]) {
    return this.skills.transaction(() => {
      const review = this.compareUpdate(candidateId);
      fresh(review.reviewDigest === reviewDigest);
      const { candidate } = review;
      requireSkill(resolutions.length === candidate.conflicts.length && new Set(resolutions.map(item => item.path)).size === resolutions.length &&
        resolutions.every(item => candidate.conflicts.includes(item.path) && (item.choice === 'local' || item.choice === 'upstream')),
      'SKILL_CONFLICT_UNRESOLVED', '请逐项选择保留本地或上游文件。');
      return this.updates.adopt(candidateId, { reviewDigest: candidate.reviewDigest, acceptItems,
        upstreamPaths: resolutions.filter(item => item.choice === 'upstream').map(item => item.path) });
    });
  }

  exportEntries(revisionId: string): SkillTextEntry[] {
    const revision = this.skills.revision(revisionId);
    this.skills.requireLive(revision.skillId);
    const entries = entriesOf(revision.workingFiles);
    fresh(textPackage(entries).contentSha256 === revision.workingSha256);
    const { verdict } = assessSkillText(revision.workingFiles, this.skills.snapshot(revision.snapshotId).origin);
    requireSkill(verdict === 'compatible' || verdict === 'partial', 'SKILL_NOT_USABLE', '请先解决技能兼容性问题。');
    return entries;
  }

  previewRetirement(skillId: string) {
    this.skills.requireLive(skillId);
    const current = this.#execution.preview(skillId);
    const rule = this.updates.rule(skillId);
    const drafts = this.db.prepare(`SELECT draft_id, version FROM imported_skill_drafts d WHERE state = 'pending'
      AND version = (SELECT max(version) FROM imported_skill_drafts WHERE draft_id = d.draft_id)
      AND json_extract(canonical_json, '$.source.revisionId') IN (SELECT revision_id FROM imported_skill_revisions WHERE skill_id = ?)
      ORDER BY draft_id`).all(skillId).map(row => ({ draftId: String(row.draft_id), version: Number(row.version) }));
    return { current, rule, drafts, reviewDigest: canonicalRecord({ current, rule, drafts }).digest };
  }

  retire(skillId: string, reviewDigest: string): void {
    this.skills.transaction(() => {
      const shown = this.previewRetirement(skillId);
      fresh(shown.reviewDigest === reviewDigest);
      this.#execution.withdraw(skillId);
      for (const key of shown.drafts) this.discard(key);
      if (shown.rule.active) this.updates.revokeRule(skillId);
      const recordedAt = new Date().toISOString();
      const record = canonicalRecord({ schema: 'ai7.skill-retirement/1', skillId, revisionId: shown.current.revisionId, reviewDigest, recordedAt });
      this.db.prepare('INSERT INTO imported_skill_retirements VALUES (?, ?, ?, ?, ?)').run(skillId, shown.current.revisionId, recordedAt, record.json, record.digest);
    });
  }
}
