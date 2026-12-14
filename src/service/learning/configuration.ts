/** ADR 0109 background learning limits. Outbound framing, context and task budgets still apply. */
export const BACKGROUND_LEARNING = {
  /** The provider policy versions that admit the automatic synthesis. Without one, granted work waits in the local queue. */
  synthesisPolicies: ['v38', 'v39', 'v40'] as readonly string[],
  queue: { triggerEvents: 6, maxBatchEvents: 10, maxWaitMs: 24 * 60 * 60 * 1000, concurrency: 1 },
  activation: { explicitEvents: 1, bookEvents: 3, houseEvents: 5, houseBooks: 2 },
  request: { maxMemories: 20, wordLimit: null },
} as const;
