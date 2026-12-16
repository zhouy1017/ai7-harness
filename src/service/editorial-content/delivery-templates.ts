import type { ContentAnchor, DeliveryItemCheck, DeliveryTemplate } from '../../shared/protocol/editorial-content.js';
import { isRecord } from '../analysis/canonical.js';
import type { ContentGroup, ContentRule } from './catalogue.js';
import type { ManuscriptSource } from './manuscript-source.js';

const EDITOR_DECIDES = ['给谁看', '选哪些条目', '是否同意改稿', '是否对外发送'];

export function deliveryTemplates(group: ContentGroup): DeliveryTemplate[] {
  return group.templates.map(({ id, version, view, audience, title, fields, limits }) => ({ templateId: id, version, view, audience, title, fields, limits, editorDecides: EDITOR_DECIDES }));
}

function anchorOf(value: unknown): ContentAnchor | null {
  return isRecord(value) && typeof value.blockId === 'string' && typeof value.quote === 'string' &&
    Number.isSafeInteger(value.fromGrapheme) && Number.isSafeInteger(value.toGrapheme) ? value as unknown as ContentAnchor : null;
}
/** The editor's words for one field; null when the value is not text, or not a list of texts where one is asked for. */
function writtenOf(value: unknown, list: boolean): string | string[] | null {
  if (!list) return typeof value === 'string' ? value.trim() : null;
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.map((item: string) => item.trim()).filter((item) => item !== '') : null;
}

/**
 * K05: check one delivery item against its template. Original words come from the manuscript, never from the caller. An author
 * item accepts only the fields meant for the author, and refuses text copied from the internal analysis.
 */
export function checkDeliveryItem(rule: ContentRule, template: DeliveryTemplate, values: Readonly<Record<string, unknown>>, source: ManuscriptSource,
  internalTexts: readonly string[] = []): DeliveryItemCheck {
  const { authorFields, editorDecides, sharedTextReach } = rule.params as { authorFields: readonly string[]; editorDecides: readonly string[]; sharedTextReach: number };
  const author = template.audience === 'author';
  const fields: DeliveryItemCheck['fields'][number][] = [];
  const missing: string[] = [];
  const notices: string[] = [];
  const refusals: DeliveryItemCheck['refusals'][number][] = [];
  for (const key of Object.keys(values)) {
    if (editorDecides.includes(key)) refusals.push({ code: 'EDITOR_DECIDES', field: key, message: '受众、选稿、授权和外发由编辑另行决定，模板不代填。' });
    else if (!template.fields.some((field) => field.key === key) || author && !authorFields.includes(key)) {
      refusals.push({ code: 'FIELD_NOT_ALLOWED', field: key, message: author ? '这一项不属于作者稿，不能带出。' : '模板没有这一项。' });
    }
  }
  const long = (text: string): boolean => [...text].length >= sharedTextReach;
  const internal = internalTexts.map((value) => value.trim()).filter(long);
  let omitted = false;
  for (const field of template.fields) {
    const value = values[field.key];
    if (value !== undefined && value !== null && field.kind === 'excerpt') {
      const anchor = anchorOf(value);
      if (anchor === null) refusals.push({ code: 'FIELD_INVALID', field: field.key, message: '原文须给出稿件里的位置，不能直接填写文字。' });
      else if (source.unread(anchor) === null) fields.push({ key: field.key, label: field.label, value: anchor.quote });
      else {
        notices.push(`${field.label}与这一稿核对不上，没有带出。`);
        if (field.required && template.view === 'chapter-edit') omitted = true;
        else if (field.required) missing.push(field.label);
      }
      continue;
    }
    const written = value === undefined || value === null ? '' : writtenOf(value, field.kind === 'list');
    if (written === null) refusals.push({ code: 'FIELD_INVALID', field: field.key, message: `${field.label}的内容格式不正确。` });
    else if (written.length === 0) { if (field.required) missing.push(field.label); }
    else {
      const joined = typeof written === 'string' ? written : written.join('\n');
      if (author && internal.some((text) => joined.includes(text) || long(joined) && text.includes(joined))) {
        refusals.push({ code: 'INTERNAL_TEXT', field: field.key, message: '这段话与内部分析相同，请为作者另写。' });
      } else fields.push({ key: field.key, label: field.label, value: written });
    }
  }
  // A refused or omitted item carries no field, so nothing half-checked can be copied out of it.
  if (refusals.length > 0) return { state: 'refused', fields: [], missing, notices, refusals };
  if (omitted) return { state: 'omitted', fields: [], missing, notices, refusals };
  return { state: missing.length > 0 ? 'draft' : 'ready', fields, missing, notices, refusals };
}
