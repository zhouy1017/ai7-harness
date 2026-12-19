/** Count recorded turns and outstanding reading work. Keep one open item for the result
 * while it is still being produced. Optional model steps change the denominator. */
export function runningWork(activity: { stage: string; unitsSettled: number; unitsTotal: number; completedAttempts?: number;
  completedRequests?: number; parallel?: number; inFlightUnits?: readonly unknown[] }) {
  const calls = activity.completedRequests ?? activity.completedAttempts ?? 0;
  const pending = activity.stage === 'units' ? Math.max(0, activity.unitsTotal - activity.unitsSettled) : 0;
  const active = activity.inFlightUnits?.length ?? activity.parallel ?? 0;
  const settled = Math.max(activity.unitsSettled, calls);
  const remaining = pending ? `分段调用预计还需 ${pending} 次${active > 0 ? `（并行 ${active} 项）` : ''}` : '正在整理结果';
  return { settled, total: settled + pending + 1,
    text: `${activity.completedRequests === undefined ? `已完成 ${calls} 轮` : `已完成 ${calls} 次调用`} · ${remaining}` };
}
