import type { SkillLabelResult, SkillLabelSubject } from '../../shared/protocol/skill-writing.js';
import { canonicalJson, extractModelJson, isRecord, modelInteger, sha256Hex } from '../analysis/canonical.js';
import { HIDDEN } from '../imported-skill-compatibility.js';
import { readsAsChinese, withoutAnswer, type SkillModelAnswer } from './writing.js';
import { shownLine, SKILL_LABEL_CONTRACT, type SkillRequestContract } from './writing-contract.js';

/**
 * Issue #1772 (K5d): the Chinese name and description shown beside a package before it is installed. Only those two lines of the exact
 * previews go out, and only of the ones not in Chinese. The answer belongs to those previews and nothing else: it is not stored, the
 * installation never reads it, and one whose preview has changed meanwhile is dropped.
 */
export interface PreparedSkillLabels extends SkillRequestContract {
  readonly message: string;
  readonly messageDigest: string;
  readonly subjects: readonly SkillLabelSubject[];
}

/** Null when there is nothing to translate, and so nothing to send. */
export function prepareSkillLabels(previews: readonly SkillLabelSubject[]): PreparedSkillLabels | null {
  const build = (items: readonly SkillLabelSubject[]): string => `AI7 技能名称和简介\n${canonicalJson({ items: items.map(({ name, description }, index) => ({ n: index + 1, name, description })) })}`;
  const subjects: SkillLabelSubject[] = [];
  for (const { previewId, reviewDigest, name, description } of previews) {
    const text = `${name} ${description}`;
    if (description.trim() === '' || readsAsChinese(description) || !text.isWellFormed() || HIDDEN.test(text)) continue;
    const subject = { previewId, reviewDigest, name, description };
    if (Buffer.byteLength(build([...subjects, subject])) <= SKILL_LABEL_CONTRACT.budget.maxInputBytes) subjects.push(subject);
  }
  if (subjects.length === 0) return null;
  const message = build(subjects);
  return Object.freeze({ ...SKILL_LABEL_CONTRACT, message, messageDigest: sha256Hex(message), subjects });
}

/** `current` gives the digest a preview has now, or nothing once it is gone. */
export function settleSkillLabels({ subjects }: PreparedSkillLabels, answer: SkillModelAnswer, current: (previewId: string) => string | undefined, signal: AbortSignal): SkillLabelResult {
  const missing = withoutAnswer(answer, signal);
  if (missing !== null || answer.kind !== 'answered') return missing!;
  const items = extractModelJson(answer.text, { partial: true, arrayKey: 'items' })?.items;
  const chinese = (value: unknown, maximum: number): string | null => { const line = shownLine(value, maximum); return /\p{Script=Han}/u.test(line) ? line : null; };
  const labels = subjects.map((subject, index) => {
    const item: unknown = Array.isArray(items) ? items.find((entry) => isRecord(entry) && modelInteger(entry.n) === index + 1) : undefined;
    return { ...subject, nameZh: isRecord(item) ? chinese(item.name, 60) : null, descriptionZh: isRecord(item) ? chinese(item.description, 1000) : null };
  });
  if (labels.every(({ nameZh, descriptionZh }) => nameZh === null && descriptionZh === null)) return { status: 'unusable-answer', message: '没有得到中文名称和简介，显示原文。' };
  return { status: 'translated', labels: labels.filter(({ previewId, reviewDigest }) => current(previewId) === reviewDigest) };
}
