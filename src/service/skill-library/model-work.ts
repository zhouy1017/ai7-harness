import type { SkillLibraryActions, SkillLibraryCommand, SkillLibraryWorking } from '../../shared/protocol/skill-library.js';
import type { SkillWritingRequest } from '../../shared/protocol/skill-writing.js';
import type { FastRoleProvenance, FastRoleExecutionOwner } from '../fast-role/fast-role-execution.js';
import { ImportedSkillError, requireSkill } from '../imported-skills.js';
import type { GitHubSkillInstallations } from './github.js';
import { prepareSkillLabels, settleSkillLabels } from './label-translation.js';
import type { SkillWriting, SkillModelAnswer } from './writing.js';

type Command = SkillLibraryCommand<'writing' | 'translate-labels'>;
type Result = SkillLibraryActions[Command['action']]['output'];
type Pending = { id: string; end: (timeout: boolean) => void; settle?: () => Result };
type Ended = Extract<Result, { status: 'cancelled' | 'not-answered' }>;
const moved = (): Result => ({ status: 'review-required', message: '技能、要求或模型服务有变化，请重新查看后确认。' });
const unavailable = (): Result => ({ status: 'not-answered', outcomeUnknown: false, message: '模型服务不可用，可以手动编辑或安装。' });

/** One editor action, one send. Only the collecting service turn can apply its answer. */
export class SkillModelWork {
  owner?: FastRoleExecutionOwner;
  #work: Pending | undefined;
  // Recent work IDs reject duplicate submissions. Keep no packets, drafts or model text after collection or expiry.
  readonly #recent = new Map<string, Ended | null>();

  has(id: string): boolean { return this.#recent.has(id); }
  stop(): void { this.#work?.end(false); }
  cancel(id: string) {
    if (this.#work?.id !== id) return undefined;
    this.#work.end(false);
    return { cancelled: true };
  }
  wait(id: string): Result | SkillLibraryWorking | undefined {
    const work = this.#work;
    if (!work || work.id !== id) {
      const ended = this.#recent.get(id);
      if (ended === undefined) return undefined;
      this.#recent.set(id, null);
      return ended ?? { status: 'cancelled', message: '请求已结束。' };
    }
    if (!work.settle) return { status: 'working', workId: id };
    this.#work = undefined;
    return work.settle();
  }

  preview(writing: SkillWriting, request: SkillWritingRequest): SkillLibraryActions['writing-preview']['output'] {
    const packet = writing.prepare(request);
    try {
      const recipient = this.owner?.skillRecipient(packet.kindId);
      requireSkill(recipient, 'SKILL_MODEL_UNAVAILABLE', '请先设置模型服务，也可以手动编辑。');
      return { ...packet.disclosure, reviewDigest: writing.reviewDigest(packet, recipient) };
    } finally { writing.release(packet); }
  }

  start(writing: SkillWriting, github: GitHubSkillInstallations | null, command: Command): Result | SkillLibraryWorking {
    const { workId } = command;
    requireSkill(!this.#work && !this.has(workId), 'SKILL_WORK_BUSY', '请等待上次请求结束，并使用新的请求编号。');
    const label = (id: string) => github?.currentLabel(id, revisionId => writing.requireOwnWords({ kind: 'edit', revisionId }));
    const labels = (input: SkillLibraryCommand<'translate-labels'>) => prepareSkillLabels(input.items.map(item => {
      const shown = label(item.previewId);
      requireSkill(shown && shown.reviewDigest === item.reviewDigest, 'SKILL_GITHUB_PREVIEW_GONE', '请重新查看要安装的内容。');
      return shown;
    }));
    const owner = this.owner;
    let packet: ReturnType<SkillWriting['prepare']> | ReturnType<typeof labels>;
    try { packet = command.action === 'writing' ? writing.prepare(command.request) : labels(command); }
    catch (error) {
      if (command.action === 'writing' && error instanceof ImportedSkillError &&
          ['SKILL_DRAFT_STALE', 'SKILL_DRAFT_NOT_FOUND', 'SKILL_RETIRED'].includes(error.code)) return moved();
      throw error;
    }
    if (!packet) return { status: 'translated', labels: [] };
    const release = () => { if ('disclosure' in packet) writing.release(packet); };
    const recipient = owner?.skillRecipient(packet.kindId);
    if (!owner || !recipient) { release(); return unavailable(); }
    if ('disclosure' in packet && command.action === 'writing' && writing.reviewDigest(packet, recipient) !== command.reviewDigest) {
      release(); return moved();
    }
    const current = (): boolean => {
      try {
        if (owner.skillRecipient(packet.kindId) !== recipient) return false;
        if (command.action === 'writing') return this.preview(writing, command.request).reviewDigest === command.reviewDigest;
        return labels(command)?.messageDigest === packet.messageDigest;
      } catch { return false; }
    };
    const controller = new AbortController();
    const { signal } = controller;
    let sent = false;
    let usage: FastRoleProvenance['usage'] = null;
    let uncertain = false;
    const work: Pending = { id: workId, end: timeout => {
      if (this.#work !== work) return;
      this.#work = undefined;
      clearTimeout(deadline);
      const outcomeUnknown = sent && (!work.settle || uncertain);
      const note = outcomeUnknown ? '请求可能已计入用量，不会自动重发。' : '';
      this.#recent.set(workId, timeout
        ? { status: 'not-answered', usage, outcomeUnknown, message: '请求超时，没有改动任何内容。' + note }
        : { status: 'cancelled', usage, outcomeUnknown, message: '已取消，没有改动任何内容。' + note });
      delete work.settle;
      release();
      controller.abort();
    } };
    this.#work = work;
    this.#recent.set(workId, null);
    if (this.#recent.size > 128) this.#recent.delete(this.#recent.keys().next().value!);
    // The deadline covers collection too. Main may disappear while the answer is waiting.
    const deadline = setTimeout(() => work.end(true), 5 * 60_000);
    deadline.unref();
    const collect = (answer: SkillModelAnswer, reported: FastRoleProvenance['usage']) => {
      if (this.#work !== work) return;
      usage = reported;
      uncertain = answer.kind === 'failed' && answer.outcomeUnknown;
      if (!sent) release();
      work.settle = () => {
        clearTimeout(deadline);
        try {
          if ('disclosure' in packet && (!sent || answer.kind === 'answered') && !current()) return { ...moved(), usage };
          if (!sent) return { ...unavailable(), usage };
          if ('disclosure' in packet) return { ...writing.settle(packet, answer, signal), usage };
          return { ...settleSkillLabels(packet, answer, id => label(id)?.reviewDigest, signal), usage };
        } finally { release(); }
      };
    };
    void owner.askSkill(packet, signal, () => {
      requireSkill(!signal.aborted && !sent && current(), 'SKILL_DRAFT_STALE', '请重新查看后确认。');
      sent = true;
    }).then(answer => {
      const facts = answer.kind === 'answered' ? answer.binding.provenance : answer.provenance;
      const failed = answer.kind === 'answered' && facts?.failureCode;
      collect(failed ? { kind: 'failed', outcomeUnknown: true, message: '回答不完整，可能已经计入用量。' } : answer, facts?.usage ?? null);
    }, () => collect({ kind: 'failed', outcomeUnknown: sent, message: '未收到回答，请求可能已计入用量。' }, null));
    return { status: 'working', workId };
  }
}
