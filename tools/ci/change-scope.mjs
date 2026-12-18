import { changeDigest, readChanges } from '../l1-diff.mjs';

// The one decision on what a pull request's complete difference needs. Routing, publication, merging
// and diagnosis all read it from trusted control code over exact Git objects; nothing in it comes from
// the candidate's word, a label or a listing the hosting API may cut short.

// Operational prose includes the plan and checkpoint. Their version references are checked
// against the ledger in product and final builds. The ledger, policy and generated inputs stay out.
export const DOCUMENTATION_DIRECTORIES = ['docs/adr/', 'docs/agents/', 'docs/architecture-v2/', 'docs/domain/', 'docs/prd/', 'docs/ui-ux-v2/'];
export const DOCUMENTATION_FILES = ['PROGRESS.md', 'docs/development/development-plan.md', 'AGENTS.md', 'CLAUDE.md', 'CONTEXT-MAP.md', 'GLOSSARY.md', 'README.md', 'UBIQUITOUS_LANGUAGE.md', 'docs/README.md'];
// A skill manifest is content the product loads, wherever it is put.
const SKILL_MANIFEST = /(?:^|\/)SKILL\.md$/iu;

export function documentationPath(path) {
  if (typeof path !== 'string' || /[\\:\x00-\x1f]|(?:^|\/)\.{1,2}(?:\/|$)|\/\//u.test(path)) return false;
  return DOCUMENTATION_FILES.includes(path) ||
    (path.endsWith('.md') && !SKILL_MANIFEST.test(path) && DOCUMENTATION_DIRECTORIES.some((directory) => path.startsWith(directory)));
}

/** `documentation` only when every change adds or edits reviewed prose. Everything else, known or not, is `product`. */
export function classifyChanges(changes) {
  if (!Array.isArray(changes) || changes.length === 0) return { scope: 'product', reason: 'empty-diff' };
  // A rename, deletion or type change can take away something a path list cannot see.
  if (!changes.every(({ status }) => status === 'A' || status === 'M')) return { scope: 'product', reason: 'renamed-deleted-or-retyped' };
  return changes.every(({ paths }) => paths.length === 1 && documentationPath(paths[0]))
    ? { scope: 'documentation', reason: 'reviewed-prose-only' } : { scope: 'product', reason: 'product-or-unreviewed-path' };
}

/**
 * The scope of `base...head` in a checkout that holds both commits. A difference that is empty,
 * ambiguous or cannot be read in full widens to `product` with its reason; it never exempts.
 * `changes`, `paths` (both ends of a rename) and `fingerprint` are for a consumer that selects further.
 */
export function readChangeScope({ cwd, base, head }) {
  try {
    const { mergeBase, changes, paths, fingerprint } = readChanges({ cwd, base, head });
    let result = classifyChanges(changes);
    // Only ordinary 100644 blobs in this exact comparison have a committed digest.
    if (result.scope === 'documentation' && changeDigest(changes, paths) === null) {
      result = { scope: 'product', reason: 'unproven-file-mode' };
    }
    return { ...result, base, head, mergeBase, changes, paths, fingerprint };
  } catch (error) {
    const reason = /^[a-z-]+$/u.test(error?.message ?? '') ? error.message : 'unreadable-diff';
    return { scope: 'product', reason, base, head, mergeBase: null, changes: [], paths: [], fingerprint: null };
  }
}
