// node build.mjs <版本> <入口.ts> <输出名>
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
const [version, entry, out] = process.argv.slice(2);
const base = join(import.meta.dirname, '..');
const tree = join(base, version, 'tree');
const at = join(tree, 'node_modules/.pnpm/@vitest+expect@4.1.11/node_modules');
const inner = name => pathToFileURL(createRequire(join(at, '@vitest/expect/package.json')).resolve(name)).href;
const shown = p => pathToFileURL(p).href.replace(pathToFileURL(join(base, version)).href, encodeURI('file:///D:/样例'));
const { build } = createRequire(join(tree, 'package.json'))('esbuild');
await build({ entryPoints: [entry], outfile: join(tree, out), bundle: true, format: 'esm', platform: 'node', packages: 'external', logLevel: 'error', sourcemap: 'inline',
  plugins: [{ name: 'old', setup(b) {
    b.onResolve({ filter: /^@old\// }, a => { let p = join(tree, a.path.slice(5)); p = p.replace(/\.js$/, '.ts'); return existsSync(p) ? { path: p } : { path: a.path, namespace: 'missing' }; });
    b.onResolve({ filter: /^vitest$/ }, () => ({ path: join(base, 'gen', 'vitest-shim.ts') }));
    // 这两个只在 pnpm 的内层目录里，按绝对地址引用。
    b.onResolve({ filter: /^(chai|@vitest\/expect)$/ }, a => ({ path: inner(a.path), external: true }));
    // 打包后仍按源文件自己的位置找夹具。
    b.onLoad({ filter: /tests[\\/]support[\\/].*\.ts$/ }, async a => ({ loader: 'ts', contents: (await readFile(a.path, 'utf8')).replaceAll('import.meta.url', JSON.stringify(shown(a.path))) }));
    // 核查没有现成的公共辅助函数，只有测试文件里的局部函数：借来用，数据目录改成我们指定的。
    b.onLoad({ filter: /factual-verification\.test\.ts$/ }, async a => ({ loader: 'ts', contents: (await readFile(a.path, 'utf8')).replaceAll('import.meta.url', JSON.stringify(shown(a.path)))
      .replace(/roots = await create\w*ServiceTestRoots\([^)]*\);/, 'roots = (globalThis as any).__roots;').replace('const seed = await seeded();', '').replace('seed.place(roots.dataRoot);', '').replace('placedBook = seed.book;', '').replace("'合成普通连接', null", "'合成普通连接', (globalThis as any).__credential()")
      + '\nexport { setup, review }; export const now = () => ({ store, owner, requestGovernor }); export const begin = () => { requestGovernor = new ModelRequestGovernor(); connected = true; };' }));
    b.onLoad({ filter: /.*/, namespace: 'missing' }, () => ({ contents: 'module.exports = new Proxy({}, { get: (_, k) => undefined })', loader: 'js' }));
  } }] });
