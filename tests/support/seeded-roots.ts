import { cpSync } from 'node:fs';
import { afterAll } from 'vitest';
import { EditorialStore } from '../../src/service/store.js';
import { createServiceTestRoots, type ServiceTestRoots } from './temp-data-root.js';

export type { ServiceTestRoots } from './temp-data-root.js';

/**
 * Service-test roots whose Agent Data Root already holds an empty, cleanly closed store (#1621).
 *
 * Building an empty store (schema, triggers, seeds, the first version record) is most of what `EditorialStore.open` costs on a
 * data root that does not exist yet, and a case that only wants an empty Book pays it again and again. These roots build that
 * store once per test file, in a data root of its own, and copy it into each case's data root, so the case's own
 * `EditorialStore.open` — with its own options — is the second open of a store that is already complete. The case still has a
 * store, a data root and an input root of its own and shares no state with another case.
 *
 * What every case holds equal is what the first open wrote: the seeded rows and their timestamps. A case that tests the first
 * open itself, needs a data root that does not exist, or compares a store with another one made the same way keeps
 * `createServiceTestRoots`.
 */
let template: Promise<ServiceTestRoots> | null = null;

async function emptyStore(): Promise<ServiceTestRoots> {
  const roots = await createServiceTestRoots('ai7-empty-store-');
  try {
    const store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    try { store.markCleanShutdown(); } finally { store.close(); }
    return roots;
  } catch (error) {
    await roots.dispose();
    throw error;
  }
}

afterAll(async () => {
  const built = template;
  template = null;
  if (built !== null) await (await built.catch(() => null))?.dispose();
});

export async function createSeededServiceTestRoots(prefix = 'ai7-service-'): Promise<ServiceTestRoots> {
  const roots = await createServiceTestRoots(prefix);
  try {
    cpSync((await (template ??= emptyStore())).dataRoot, roots.dataRoot, { recursive: true });
  } catch (error) {
    await roots.dispose();
    throw error;
  }
  return roots;
}
