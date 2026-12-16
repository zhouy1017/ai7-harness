import { SKILL_WRITING_CONTRACTS, skillWritingMessage } from '../skill-library/writing-contract.js';
import { canonicalJson } from '../analysis/canonical.js';

/**
 * The fixed synthetic Skill of the ADR 0108 recording (Issue #1829): what may be written, translated, labelled and given to a
 * review under a recording launch. Any other Skill text is the house's own and refuses before a send.
 */
export const RECORDING_SKILL_TEXT = '---\nname: check-headings\ndescription: Check the format of chapter headings\n---\n\nRead each chapter heading once. Note a heading whose numbering differs from the others.\n';
export const RECORDING_SKILL_INTENT = '编写一个合成技能：逐条核对章节标题的编号格式是否一致，只列出不一致的标题。';

const [, name, description, body] = /^---\nname: (.+)\ndescription: (.+)\n---\n\n([\s\S]+)$/u.exec(RECORDING_SKILL_TEXT)!;
const MESSAGES: Readonly<Record<'skill-writing' | 'skill-label-translation', ReadonlySet<string>>> = {
  'skill-writing': new Set([skillWritingMessage('write', { intent: RECORDING_SKILL_INTENT }, null, []),
    skillWritingMessage('translate', {}, { name: name!, description: description!, instructions: body!.trim(), files: [] }, [])]),
  'skill-label-translation': new Set([`AI7 技能名称和简介\n${canonicalJson({ items: [{ n: 1, name, description }] })}`]),
};

export function isSyntheticSkillMessage(kind: 'skill-writing' | 'skill-label-translation', message: string): boolean {
  return MESSAGES[kind].has(message);
}

/** The whole reference text one task takes: the fixed Skill's instructions and nothing beside them. */
export function isSyntheticTaskSkill(resources: ReadonlyArray<{ readonly text: string; readonly references: readonly unknown[] }>): boolean {
  return resources.length === 1 && resources[0]!.references.length === 0 && resources[0]!.text.trim() === body!.trim();
}
