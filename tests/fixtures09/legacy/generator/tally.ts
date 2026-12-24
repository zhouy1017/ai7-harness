import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
/** 收拢 WAL、数行数、记下每一步成没成。 */
export async function tally(dataRoot: string, inputRoot: string, version: string, outcome: any[]) {
  const db = new DatabaseSync(join(dataRoot, 'store', 'ai7.sqlite'));
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map((r: any) => String(r.name));
  const counts = Object.fromEntries(names.map(n => [n, Number((db.prepare(`SELECT count(*) n FROM "${n}"`).get() as any).n)]));
  db.close();
  await writeFile(join(inputRoot, '..', 'counts.json'), JSON.stringify(counts, null, 1));
  await writeFile(join(inputRoot, '..', 'steps.json'), JSON.stringify(outcome, null, 1));
  for (const o of outcome) if (!o.ok) console.log('✗', o.step, '—', o.error);
  console.log(`${version} 步骤 ${outcome.filter(o => o.ok).length}/${outcome.length}，有内容的表 ${Object.values(counts).filter(n => n > 0).length}/${names.length}`);
}
