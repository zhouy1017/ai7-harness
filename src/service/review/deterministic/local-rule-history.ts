import type { LocalCheckPlanSchema } from '../../../shared/protocol/procedures.js';

// Stored order and versions are part of the digest. Never derive these from today's selectable rules.
const prose = ['P01', 'P02', 'P03', 'N01', 'N02'] as const;
const house = [...prose, 'H01'] as const;
const tables = [...house, 'C01', 'C02', 'V01', 'T01'] as const;

export function localRuleHistory(schema: LocalCheckPlanSchema) {
  const ids = schema === 'ai7.review.local-plan/1' ? prose : schema === 'ai7.review.local-plan/2' ? house : tables;
  const library = schema === 'ai7.review.local-plan/5' || schema === 'ai7.review.local-plan/6';
  return ids.map(id => ({ id, version: schema === 'ai7.review.local-plan/6' && (id === 'V01' || id === 'C02') ? 3
    : library && (id === 'C01' || id === 'C02' || id === 'V01') ? 2 : 1 }));
}

export const HISTORICAL_HOUSE_TITLE = '命中本社词条，请编辑判断';
