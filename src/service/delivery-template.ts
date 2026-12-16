import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryKey, DeliveryPoint, DeliveryScope, DeliveryStatus } from '../shared/protocol/delivery-drafts.js';
import type { ContentGap, DeliveryTemplate, EditorialContentPin } from '../shared/protocol/editorial-content.js';
import type { ReviewLedgerProjection } from '../shared/protocol/review-ledger.js';
import { contentGap } from './editorial-content/catalogue.js';
import { EditorialContentError, EditorialContentService } from './editorial-content/service.js';
import type { DeliveryCandidate } from './delivery-draft-edit.js';
import { deliveryPinDigest } from './delivery-draft-store.js';
import { pinnedEditorialContent } from './review/read-through-content.js';
import { requireStore } from './store-records.js';

const view = { outline: 'initial-review', chapter: 'chapter-edit', proof: 'final-proof' } as const;

export function contentUnavailable(status: DeliveryStatus, error: unknown) {
  if (!(error instanceof EditorialContentError) || error.code !== 'EDITORIAL_CONTENT_UNAVAILABLE') throw error;
  status.contentGaps = error.gaps;
  status.gaps.push(...(error.gaps.length ? error.gaps.map(g => g.message) : [error.message]));
}

/** All views use the content the review itself froze. A historical draft grants no new permission. */
export class DeliveryTemplates {
  private readonly content: EditorialContentService;

  constructor(private readonly db: DatabaseSync) {
    this.content = new EditorialContentService(db);
  }

  open(scope: DeliveryScope, status: DeliveryStatus) {
    const pin = pinnedEditorialContent(this.db, scope.bookId, scope.runId, scope.revisionId);
    let templates: DeliveryTemplate[] = [];
    try {
      if (!pin) {
        const gap = contentGap('DEPENDENCY_MISSING', 'K05', '这次审阅没有保存通读时的交付模板版本，请重新进行全面审阅。');
        throw new EditorialContentError('EDITORIAL_CONTENT_UNAVAILABLE', gap.message, [gap]);
      }
      const saved = deliveryPinDigest(this.db, scope);
      // K02 is a mechanical scan, outside K05's dependency chain. Disclose it without reclassifying that scan.
      const gaps: ContentGap[] = pin.gaps.filter(gap => gap.groupId !== 'K02');
      for (const gap of pin.gaps) if (gap.groupId === 'K02') status.pending.push(gap.message);
      if (saved && saved !== pin.digest) gaps.push(contentGap('DIGEST_MISMATCH', 'K05', '草稿的模板版本与这次审阅不符，请核对交付记录。'));
      for (const change of this.content.checkPin(pin, scope.bookId).changes) {
        if (change.groupId !== 'K05' || gaps.some(gap => gap.groupId === 'K05')) continue;
        gaps.push({
          groupId: change.groupId, ruleId: null, message: change.message,
          code: change.code === 'VERSION_CHANGED' ? 'DEPENDENCY_VERSION' : change.code === 'CHOICES_CHANGED' ? 'DISABLED'
            : change.code === 'WITHDRAWN' ? 'WITHDRAWN' : 'FILE_MISSING',
        });
      }
      if (pin.rulesOff.includes('DELIVER-01')) gaps.push(contentGap('DISABLED', 'K05', '交付模板的字段检查已停用。', 'DELIVER-01'));
      if (gaps.length) throw new EditorialContentError('EDITORIAL_CONTENT_UNAVAILABLE', gaps[0]!.message, gaps);
      templates = this.content.templates(pin);
    } catch (error) {
      contentUnavailable(status, error);
    }
    return { pin, templates };
  }

  check(key: DeliveryKey, ledger: ReviewLedgerProjection, pin: EditorialContentPin, templates: DeliveryTemplate[],
    points: DeliveryPoint[], items: DeliveryCandidate[]) {
    const author = key.audience === 'author';
    const template = templates.find(t => t.view === view[key.view] && t.audience === (author ? 'author' : 'internal'));
    requireStore(template, 'DELIVERY_TEMPLATE_MISSING', '这一用途没有对应的受众模板，请重新选择。');

    // Only the checker sees these private words. They never become draft text or export fields.
    const internalTexts = author ? [
      ...ledger.judgments.flatMap(j => [j.claim, j.risk, j.counterexample?.statement, j.standingReason, j.decision?.note,
        ...(j.premises ?? []).map(p => p.statement)]),
      ...ledger.members.flatMap(m => [m.note, m.stateLine, m.handling?.detail, m.decision?.note]),
    ].filter((text): text is string => !!text) : [];
    const candidates = new Map(items.map(item => [item.id, item]));
    const judgments = new Map(ledger.judgments.map(j => ['judgment:' + j.judgmentKey, j]));
    for (const point of points) {
      const { topic, question, request } = Object.fromEntries(point.paragraphs.map(p => [p.field, p.handEdit ?? p.generated]));
      for (const member of point.members) {
        const candidate = candidates.get(member.id);
        const original = candidate?.anchor;
        const judgment = judgments.get(member.id);
        const location = original ? member.location : null;
        const values = author
          ? { topic, question, request, location, verifiedExcerpt: member.includeExcerpt ? original : null }
          : key.view === 'outline'
            ? { claim: topic, primaryExcerpt: original, premises: judgment?.premises?.map(p => p.statement),
              counterevidence: question, impact: judgment?.risk, nextAction: request }
            : key.view === 'chapter'
              ? { original, proposal: topic, reason: question, decision: candidate?.decision ? member.decision : null }
              : { section: candidate?.exception ? '例外' : '机械项', location, original,
                proposal: topic, basis: question, exception: request };
        member.check = this.content.checkDeliveryItem(pin, ledger.key.branchId, template.templateId, values, internalTexts);
        if (member.check.state === 'omitted' || member.check.notices.length) {
          member.verifiedExcerpt = null;
          member.excerptReason = member.check.notices.join('、');
          member.blocker = member.excerptReason;
        }
      }
    }
    return { templateId: template.templateId, title: template.title, version: template.version };
  }
}
