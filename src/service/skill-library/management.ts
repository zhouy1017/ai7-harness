import type { DatabaseSync } from 'node:sqlite';
import type { ImportedSkillFile } from '../../shared/protocol.js';
import type {
  SkillDraftSummary, SkillDraftView, SkillLibraryCommand, SkillManagementActions, SkillTextEntries,
} from '../../shared/protocol/skill-library.js';
import { assessSkillText, skillReferenceText } from '../imported-skill-compatibility.js';
import { ImportedSkillError, requireSkill } from '../imported-skills.js';
import { SkillAuthoring, type SkillDraft } from '../skill-authoring.js';
import { compatibilityView, learningView, originView } from './views.js';

type Action = keyof SkillManagementActions;
type Output = SkillManagementActions[Action]['output'];

function summary(draft: SkillDraft, author: SkillAuthoring): SkillDraftSummary {
  const { draftId, version, source, recordedAt, change, restoredFrom, files } = draft;
  const { name, description } = assessSkillText(files);
  return { draftId, version, recordedAt, change, restoredFrom, name, description,
    source: source && { kind: source.kind, revisionId: source.revisionId }, learned: learningView(draft.memories, () => author.memoriesHold(draft)) };
}

function entries(files: readonly ImportedSkillFile[]): SkillTextEntries {
  return files.map(file => {
    const text = skillReferenceText(file);
    requireSkill(Buffer.from(text).toString('base64') === file.base64, 'SKILL_TEXT_INVALID', '这个文件不能作为文字查看。');
    return { path: file.path, text };
  });
}

export function view(draft: SkillDraft, author: SkillAuthoring): SkillDraftView {
  return { ...summary(draft, author), entries: entries(draft.files) };
}

// Older update records embed the selected file locator in the source-change warning.
// Bind the displayed warning back to the immutable original only after exact acknowledgement.
function warning(item: string): string {
  return item.startsWith('来源改变：') ? '来源改变：从 GitHub 改为本机文件' : item;
}

// Keep the canonical records, source locators, memory provenance and execution capabilities inside the service.
export function manageSkill(db: DatabaseSync, command: SkillLibraryCommand<Action>, requireMemories: (draft: SkillDraft) => void): Output {
  const author = new SkillAuthoring(db, requireMemories);
  try {
    switch (command.action) {
      case 'draft-list': {
        const query = command.query?.trim().toLowerCase() ?? '';
        return { drafts: author.pending().map(draft => summary(draft, author)).filter(item => (item.name + ' ' + item.description).toLowerCase().includes(query)) };
      }
      case 'draft-start':
        return view(author.start('source' in command ? { source: command.source } : { entries: command.entries }), author);
      case 'draft-view':
      case 'draft-compare': {
        const draft = author.inspect(command);
        const head = db.prepare('SELECT state FROM imported_skill_drafts WHERE draft_id = ? ORDER BY version DESC LIMIT 1').get(command.draftId);
        requireSkill(head?.state === 'pending', 'SKILL_DRAFT_NOT_FOUND', '草稿已结束。');
        if (draft.source) author.skills.requireLive(author.skills.revision(draft.source.revisionId).skillId);
        if (command.action === 'draft-view') return view(draft, author);
        requireSkill(command.earlierVersion < draft.version, 'SKILL_CHANGE_INVALID', '请选择更早的版本。');
        return { changes: author.compare(command, command.earlierVersion) };
      }
      case 'draft-revise': return view(author.revise(command, command.change, command.entries), author);
      case 'draft-restore': return view(author.restore(command, command.earlierVersion), author);
      case 'draft-discard':
        author.discard(command);
        return { discarded: true };
      case 'draft-preview': {
        const { draft, base, source, current, compatibility, changes, grant, reviewDigest } = author.preview(command, command.grant);
        return { draft: view(draft, author), base: base && entries(base.workingFiles), current: current?.status ?? null,
          origin: source && originView(source.origin, source.sourcePath === 'ai7-local:' + source.skillId),
          compatibility: compatibilityView(compatibility), changes, grant, reviewDigest };
      }
      case 'draft-confirm': {
        const { revision: { skillId, revisionId, ordinal }, status } = author.confirm(command, command.reviewDigest, command.grant);
        return { status: 'confirmed', skillId, revisionId, ordinal, use: status };
      }
      case 'update-preview': {
        const { candidate, original, local, upstream, reviewDigest } = author.compareUpdate(command.candidateId);
        requireSkill(!candidate.stale && candidate.status === 'open', 'SKILL_DRAFT_STALE', '请重新检查更新。');
        return { skillId: candidate.skillId, revisionId: local.revisionId, original: entries(original.files),
          local: entries(local.workingFiles), upstream: entries(upstream.files), changes: candidate.files,
          conflicts: candidate.conflicts, acceptItems: candidate.acceptItems.map(warning), reviewDigest };
      }
      case 'update-resolve': {
        const { candidate, reviewDigest } = author.compareUpdate(command.candidateId);
        requireSkill(command.reviewDigest === reviewDigest, 'SKILL_DRAFT_STALE', '请重新检查更新。');
        const accepted = command.acceptItems.map(item => candidate.acceptItems.find(original => warning(original) === item));
        requireSkill(accepted.every(item => item !== undefined), 'SKILL_CHANGE_INVALID', '请重新查看更新内容。');
        const { adoptedRevisionId } = author.resolveUpdate(command.candidateId, reviewDigest, accepted, command.resolutions);
        return { status: 'adopted', revisionId: adoptedRevisionId! };
      }
      case 'retire-preview': {
        const { current, rule, drafts, reviewDigest } = author.previewRetirement(command.skillId);
        return { revisionId: current.revisionId, use: current.status, activeRule: rule.active, drafts, reviewDigest };
      }
      case 'retire-confirm':
        author.retire(command.skillId, command.reviewDigest);
        return { status: 'retired' };
    }
  } catch (error) {
    if (error instanceof ImportedSkillError && ['draft-preview', 'draft-confirm', 'update-preview', 'update-resolve', 'retire-confirm'].includes(command.action) &&
      ['SKILL_DRAFT_STALE', 'SKILL_RETIRED', 'IMPORTED_SKILL_UPDATE_STALE', 'IMPORTED_SKILL_UPDATE_RESOLVED'].includes(error.code)) {
      return { status: 'review-required', message: error.message };
    }
    throw error;
  }
}
