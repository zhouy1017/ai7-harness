import { writeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { EditorialStore } from '../../src/service/store.js';
import { installNodeNetworkDenial } from '../../src/shared/network-denial.js';
import type { ApplyChangeSuggestionInput } from '../../src/shared/protocol.js';

// One accept-and-apply in a process of its own that dies at a chosen point of the write (Issue #1847).
//   before-receipt | before-commit  inside the product's transaction
//   after-commit                    once the product has answered, without a clean shutdown: the ordinary control
//   torn                            the text committed on its own before the decision is written: a build that splits the write, the known-bad control
installNodeNetworkDenial();
const [dataRoot, codeRoot, point, input] = process.argv.slice(2);
/** Says where it stands, then stops for good: Windows ends a process a moment after asked, so nothing may run in between. */
const die = (): never => {
  writeSync(1, `died:${point}`);
  process.kill(process.pid, 'SIGKILL');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  throw new Error('unreachable');
};
// Patched before the store opens, since it keeps its connections' own methods, and armed only for the one command.
let armed = false;
const { exec, prepare } = DatabaseSync.prototype;
DatabaseSync.prototype.exec = function (sql) {
  if (armed && point === 'before-commit' && sql === 'COMMIT') die();
  exec.call(this, sql);
};
DatabaseSync.prototype.prepare = function (sql, ...rest) {
  if (armed && point === 'before-receipt' && /INSERT INTO manuscript_effect_receipts/u.test(sql)) die();
  if (armed && point === 'torn' && /INSERT INTO proposal_item_decisions/u.test(sql)) { exec.call(this, 'COMMIT'); die(); }
  return prepare.call(this, sql, ...rest);
};
const store = await EditorialStore.open(dataRoot!, codeRoot!);
armed = true;
store.applyChangeSuggestion(JSON.parse(input!) as ApplyChangeSuggestionInput);
die();
