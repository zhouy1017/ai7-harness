import type { GitHubSkillPreviewView } from '../../shared/protocol/skill-library.js';
import type { SkillLabelResult, SkillLabelSubject } from '../../shared/protocol/skill-writing.js';
import { canonicalJson, extractModelJson, isRecord, modelInteger, sha256Hex } from '../analysis/canonical.js';
import { HIDDEN } from '../imported-skill-compatibility.js';
import { withoutAnswer, type SkillModelAnswer } from './writing.js';
import { readsAsChinese, shownLine, SKILL_LABEL_CONTRACT, type SkillRequestContract } from './writing-contract.js';

/**
 * Issue #1772 (K5d): the Chinese name and description shown beside a package before it is installed. Only those two lines of the exact
 * previews go out, each only when it is not in Chinese itself; one that is stands as it is, whatever an answer says of it. The answer
 * belongs to those previews and nothing else: it is not stored, the installation never reads it, and one whose preview has changed
 * meanwhile is dropped.
 */
export interface PreparedSkillLabels extends SkillRequestContract {
  readonly message: string;
  readonly messageDigest: string;
  readonly subjects: readonly SkillLabelSubject[];
}

const foreign = (text: string): boolean => /\p{L}/u.test(text) && !readsAsChinese(text);
const message = (subjects: readonly SkillLabelSubject[]): string => `AI7 技能名称和简介\n${canonicalJson({ items: subjects.map(({ name, description }, index) => ({
  n: index + 1, ...(foreign(name) ? { name } : {}), ...(foreign(description) ? { description } : {}) })) })}`;

/** Null when there is nothing to translate, and so nothing to send. A package that cannot be installed is shown as it is. */
export function prepareSkillLabels(previews: ReadonlyArray<SkillLabelSubject & Pick<GitHubSkillPreviewView, 'installable'>>): PreparedSkillLabels | null {
  const subjects: SkillLabelSubject[] = [];
  for (const { previewId, reviewDigest, name, description, installable } of previews) {
    const text = `${name} ${description}`;
    if (!installable || !text.isWellFormed() || HIDDEN.test(text) || !(foreign(name) || foreign(description))) continue;
    const subject = { previewId, reviewDigest, name, description };
    if (Buffer.byteLength(message([...subjects, subject])) <= SKILL_LABEL_CONTRACT.budget.maxInputBytes) subjects.push(subject);
  }
  if (subjects.length === 0) return null;
  const text = message(subjects);
  return Object.freeze({ ...SKILL_LABEL_CONTRACT, message: text, messageDigest: sha256Hex(text), subjects });
}

/** `current` gives the digest a preview has now, or nothing once it is gone. */
export function settleSkillLabels({ subjects }: PreparedSkillLabels, answer: SkillModelAnswer, current: (previewId: string) => string | undefined, signal: AbortSignal): SkillLabelResult {
  const missing = withoutAnswer(answer, signal);
  if (missing !== null || answer.kind !== 'answered') return missing!;
  const items = extractModelJson(answer.text, { partial: true, arrayKey: 'items' })?.items;
  let given = false;
  const shown = (original: string, value: unknown, maximum: number): string | null => {
    if (!foreign(original)) return readsAsChinese(original) ? original : null;
    const line = shownLine(value, maximum);
    if (!/\p{Script=Han}/u.test(line)) return null;
    given = true;
    return line;
  };
  const labels = subjects.map((subject, index) => {
    const found: unknown = Array.isArray(items) ? items.find((entry) => isRecord(entry) && modelInteger(entry.n) === index + 1) : undefined;
    const item = isRecord(found) ? found : {};
    return { ...subject, nameZh: shown(subject.name, item.name, 60), descriptionZh: shown(subject.description, item.description, 1000) };
  });
  if (!given) return { status: 'unusable-answer', message: '没有得到中文名称和简介，显示原文。' };
  return { status: 'translated', labels: labels.filter(({ previewId, reviewDigest }) => current(previewId) === reviewDigest) };
}
