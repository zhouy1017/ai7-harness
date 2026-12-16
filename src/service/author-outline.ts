import { unzipSync } from 'fflate';
import type { AuthorOutlinePreview, DeliveryDraft, DeliveryRef } from '../shared/protocol/delivery-drafts.js';
import { escapeWordText, freshBodyPackage } from './docx-export.js';
import { canonicalRecord } from './analysis/canonical.js';
import { requireStore, StoreError } from './store-records.js';

const title = '作者讨论提纲';

/** No full source record or renderer-supplied paragraph reaches the writer. */
export function authorPreview(draft: DeliveryDraft, ref: DeliveryRef): AuthorOutlinePreview {
  requireStore(draft.key.view === 'outline' && draft.key.audience === 'author',
    'DELIVERY_WRONG_AUDIENCE', '请打开给作者的初审提纲。');
  const paragraphs = [title];
  const changed: string[] = [];
  for (const point of draft.points) {
    for (const member of point.members) if (member.changed) changed.push(member.location);
    if (!point.selected) continue;
    const blocked = point.members.find(m => m.blocker);
    requireStore(!blocked, 'DELIVERY_MEMBER_BLOCKED', blocked?.blocker ?? '请核对所选条目的主依据。');
    for (const [index, member] of point.members.entries()) {
      const check = member.check;
      requireStore(check && check.state !== 'refused', 'DELIVERY_TEMPLATE_REFUSED',
        check?.refusals[0]?.message ?? '请重新核对交付模板。');
      requireStore(check.state === 'ready', 'DELIVERY_WORDING_MISSING', '请补齐：' + check.missing.join('、'));
      for (const field of check.fields) {
        const wording = index === 0 && ['topic', 'question', 'request'].includes(field.key);
        const excerpt = field.key === 'verifiedExcerpt' && member.includeExcerpt;
        if ((wording || excerpt || field.key === 'location') && typeof field.value === 'string') {
          paragraphs.push(...(field.label + '：' + field.value).split(/\r\n?|\n/u));
        }
      }
    }
  }
  requireStore(paragraphs.length > 1, 'DELIVERY_EMPTY', '请至少选入一个有对外措辞的讨论点。');
  const preview = { ref, revisionLabel: draft.status.revisionLabel, pending: draft.status.pending, changed, paragraphs };
  return { ...preview, digest: canonicalRecord(preview).digest };
}

function bodyOf(paragraphs: readonly string[]) {
  return paragraphs.map((text, index) => {
    requireStore(text.isWellFormed() && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(text),
      'DELIVERY_TEXT_INVALID', '提纲中有无法写入的文字，请修正后重试。');
    const style = index === 0 ? '<w:pPr><w:pStyle w:val="Title"/></w:pPr>' : '';
    return '<w:p>' + style + '<w:r><w:t xml:space="preserve">' + escapeWordText(text) + '</w:t></w:r></w:p>';
  }).join('');
}

// The fresh DOCX template has no links to the manuscript, hidden runs, marks or personal properties.
// Compare *all* unpacked parts exactly, rather than redacting strings that resemble internal language.
const slot = '<w:p/>';
const template = unzipSync(freshBodyPackage(title, slot));
const main = 'word/document.xml';
const templateBody = Buffer.from(template[main]!).toString('utf8');

export function verifyAuthorOutline(bytes: Uint8Array, paragraphs: readonly string[]): void {
  const expected = bodyOf(paragraphs);
  try {
    let count = 0;
    const parts = unzipSync(bytes, { filter: () => { count++; return true; } });
    if (count !== Object.keys(template).length) throw new Error();
    for (const [name, part] of Object.entries(template)) {
      const safe = name === main ? Buffer.from(templateBody.replace(slot, () => expected)) : Buffer.from(part);
      if (!parts[name] || !safe.equals(parts[name])) throw new Error();
    }
  } catch {
    throw new StoreError('DELIVERY_DOCX_INVALID', '文档损坏或与预览不符，未写入。请重新预览。');
  }
}

export function authorDocx(paragraphs: readonly string[]): Uint8Array {
  const bytes = freshBodyPackage(title, bodyOf(paragraphs));
  verifyAuthorOutline(bytes, paragraphs);
  return bytes;
}
