import { channel } from 'node:diagnostics_channel';
import { registerHooks } from 'node:module';
import { DatabaseSync, StatementSync } from 'node:sqlite';

// node --max-old-space-size=256 --experimental-transform-types tests/service/save-undo-run.mjs repeated
// Choose one of save, long, repeated, unrelated, away, move, version, huge, dense, across. Every group also times typing and the
// first window after a restart. Append --warm to compare the first round with the last, --profile for a separate instrumented run.
// Use the pinned runtime in one process, resolving the repository's NodeNext source imports.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.endsWith('.ts') && !context.parentURL.includes('/node_modules/')) {
      return nextResolve(specifier.slice(0, -3) + '.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

// Count work on the service connection without extra queries. Only aggregate timings and counts leave this process.
// The statement shapes are diagnostic, never assertions in a test. Compare uninstrumented wall times separately.
function profile() {
  let sample;
  const anchors = new Map();
  channel('save-undo').subscribe(name => {
    if (sample) console.info(JSON.stringify(sample));
    anchors.clear();
    sample = name ? { name } : null;
  });
  function add(key, amount = 1) {
    sample[key] = (sample[key] ?? 0) + amount;
  }
  for (const [owner, methods] of [[DatabaseSync, ['exec']], [StatementSync, ['all', 'run', 'get']]]) {
    for (const method of methods) {
      const original = owner.prototype[method];
      owner.prototype[method] = function (...args) {
        if (!sample) return original.apply(this, args);
        const sql = method === 'exec' ? args[0] : this.sourceSQL;
        const start = performance.now();
        const result = original.apply(this, args);
        const elapsed = performance.now() - start;
        if (method === 'exec') {
          add('transactionMs', elapsed);
          if (sql === 'COMMIT') add('commitMs', elapsed);
        } else if (sql.includes(', from_grapheme, to_grapheme, anchor_state, pinned_text, status FROM editorial_marks')) {
          add('readMs', elapsed);
          anchors.clear();
          for (const row of result) anchors.set(row.rowid ?? row.mark_id, row);
        } else if (/^UPDATE editorial_marks SET (from_grapheme|to_grapheme|followed_journal_sequence) =/.test(sql) && sql.includes('followed_journal_sequence = ?')) {
          const old = anchors.get(args.at(-1));
          const kind = !old ? 'unclassified' : args.length === 2 ? 'versionOnly'
            : (args.length === 5 && old.from_grapheme !== args[0]) || old.to_grapheme !== args.at(-4) ? 'moved'
              : old.anchor_state !== args.at(-3) ? 'stateChanged' : 'versionOnly';
          add(kind);
          add(kind + 'Ms', elapsed);
        } else if (sql.startsWith('SELECT em.mark_id, em.kind, em.block_id, em.from_grapheme')) {
          add('windows');
          add('windowMarksMs', elapsed);
        } else if (sql.includes('FROM manuscript_command_edits')) {
          add('commandReads');
          add('commandReadMs', elapsed);
        } else if (sql.startsWith('SELECT kind FROM manuscript_block_versions WHERE revision_id = ?')) {
          add('noteLookupMs', elapsed);
        }
        return result;
      };
    }
  }
}

if (process.argv.includes('--profile')) profile();
await import('./save-undo.bench.ts');
