import type { TaskCallDetail, TaskTokenPair } from '../shared/protocol/task-plan.js';
import type { UnitPrices } from '../shared/preferences.js';
import { estimateUsageCost } from '../shared/usage.js';
import { elapsedLabel } from './plan-preview-labels.js';

const na = '不可用';
type Charge = TaskTokenPair & { route: string | null };
function estimate(charges: Charge[], prices: UnitPrices): string {
  const cost = estimateUsageCost(charges.map(c => ({ ...c, runCount: 1 })), prices);
  return cost.state === 'estimated'
    ? cost.amounts.map(a => `${a.currency} ${a.amount.toFixed(6)}`).join('、') + `（单价录于 ${cost.enteredOn.join('、')}）` : na;
}

export function taskCallLines(rows: readonly (TaskCallDetail | null)[], prices: UnitPrices): string[] {
  const sums: Charge[] = [], valid: Charge[] = [], failed: Charge[] = [];
  const lines = rows.map((row, i) => {
    const label = `子任务 ${i + 1}`;
    if (!row) return `${label} · 调用记录不可用`;
    const { route, model, calls, elapsedMs, inputTokens, outputTokens, split } = row;
    if (inputTokens !== null && outputTokens !== null) sums.push({ route, inputTokens, outputTokens });
    if (split) { valid.push({ route, ...split.valid }); failed.push({ route, ...split.failed }); }
    return `${label} · ${model ?? na} · ${calls} 次 · 用时 ${elapsedMs === null ? na : elapsedLabel(elapsedMs)} · 输入 ${inputTokens ?? na} / 输出 ${outputTokens ?? na} Token · 重试 ${row.retries} 次 · 分段重复输入 ${row.repeatedInputs ?? na} · 已报告缓存命中 Token ${row.cacheReadTokens ?? na}`;
  });
  const complete = rows.length > 0 && sums.length === rows.length;
  const split = complete && valid.length === rows.length;
  return [`总 Token（输入与输出） ${complete ? sums.reduce((n, c) => n + c.inputTokens + c.outputTokens, 0) : na}`,
    `估算费用 ${complete ? estimate(sums, prices) : na} · 有效调用 ${split ? estimate(valid, prices) : na} · 失败调用 ${split ? estimate(failed, prices) : na}`,
    ...lines, '按已记录的输入与输出及设置中的单价估算。重复输入只统计请求内容完全一致的分段，无法据此判断重复扣费。'];
}

export function taskCallPanel(rows: readonly (TaskCallDetail | null)[], readPrices: () => Promise<UnitPrices>): HTMLElement {
  const panel = document.createElement('details');
  panel.className = 'task-plan-usage';
  const summary = document.createElement('summary');
  summary.textContent = '查看调用与费用估算';
  panel.append(summary);
  panel.addEventListener('toggle', async () => {
    if (!panel.open) return;
    let prices: UnitPrices = {};
    try { prices = await readPrices(); } catch { /* Leave cost unavailable. */ }
    const lines = taskCallLines(rows, prices);
    panel.replaceChildren(summary, ...lines.map(line => {
      const p = document.createElement('p'); p.textContent = line; return p;
    }));
  });
  return panel;
}
