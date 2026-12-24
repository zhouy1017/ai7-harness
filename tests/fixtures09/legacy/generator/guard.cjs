// 预加载：禁网。文件访问由 node --permission 限死在 工作目录。
const net = require('node:net'), dns = require('node:dns'), dgram = require('node:dgram');
const no = what => () => { throw new Error(`[guard] 禁止联网：${what}`); };
net.Socket.prototype.connect = no('connect'); net.Server.prototype.listen = no('listen');
dgram.createSocket = no('udp'); dns.lookup = no('dns'); dns.resolve = no('dns'); dns.promises.lookup = no('dns');
// 权限模式不许 fsync；这里只是少一次落盘保证，写出的内容不变。
const fs = require('node:fs'); fs.fsyncSync = () => {}; fs.fdatasyncSync = () => {}; fs.fsync = (_fd, done) => done(null);
fs.promises.open = (raw => async (...a) => { const h = await raw(...a); h.sync = async () => {}; h.datasync = async () => {}; return h; })(fs.promises.open);

// 旧程序会把来源文件、导出目的地的完整路径写进库。让它从头到尾只看见一个编出来的位置 D:\样例，
// 真正读写时才换成隔离目录里的实际位置；这样库里不会留下本机路径，也不用事后改库。
const REAL = process.env.AI7_LEGACY_REAL, SHOWN = 'D:\\样例';
const swap = (from, to) => value => {
  if (value instanceof URL && value.protocol === 'file:') { const p = require('node:url').fileURLToPath(value); const q = swap(from, to)(p); return q === p ? value : q; }
  if (typeof value !== 'string') return value;
  const plain = value.replace(/^\\\\\?\\/, '').replaceAll('/', '\\');
  return plain.toLowerCase() === from.toLowerCase() || plain.toLowerCase().startsWith(from.toLowerCase() + '\\') ? to + plain.slice(from.length) : value;
};
const real = swap(SHOWN, REAL), toShown = swap(REAL, SHOWN);
// Node 自己找模块时要真实位置，只对旧程序的代码换名。
const loading = () => /node:internal\/modules/.test(new Error().stack.split('\n').slice(3, 7).join());
const shown = value => typeof value === 'string' && loading() ? value : toShown(value);
const answersPath = name => /^(realpath|mkdtemp|readlink)/.test(name);
const seen = value => Array.isArray(value) ? value.map(seen) : value && typeof value === 'object' && 'parentPath' in value ? Object.assign(value, { parentPath: shown(value.parentPath) }) : shown(value);
const wrap = (owner, promised) => {
  for (const name of Object.keys(owner)) {
    const raw = owner[name];
    if (typeof raw !== 'function' || /^[A-Z_]/.test(name) || /^f(sync|datasync|stat|chmod|chown|truncate|utimes)/.test(name)) continue;
    const fixed = function (...a) {
      if (a.length > 0) a[0] = real(a[0]);
      if (a.length > 1 && /^(rename|copyFile|cp|link|symlink)/.test(name)) a[1] = real(a[1]);
      const back = answersPath(name) || /^readdir/.test(name);
      if (back && !promised && typeof a.at(-1) === 'function') { const done = a.pop(); a.push((e, v) => done(e, e ? v : seen(v))); }
      const v = raw.apply(this, a);
      return !back ? v : promised ? v.then(seen) : seen(v);
    };
    owner[name] = Object.assign(fixed, raw);
    if (raw.native) fixed.native = (...a) => { a[0] = real(a[0]); if (typeof a.at(-1) === 'function') { const done = a.pop(); a.push((e, v) => done(e, e ? v : shown(v))); return raw.native(...a); } return shown(raw.native(...a)); };
  }
};
wrap(fs, false); wrap(fs.promises, true);
const cwd = process.cwd.bind(process); process.cwd = () => shown(cwd());
// SQLite 自己也用 TEMP，所以环境变量留真实位置，只改旧程序问到的 tmpdir。
process.env.TEMP = process.env.TMP = REAL + '\\tmp'; fs.mkdirSync(process.env.TEMP, { recursive: true }); require('node:os').tmpdir = () => SHOWN + '\\tmp';
globalThis.fetch = no('fetch');
// SQLite 不受 --permission 管，自己拦：库文件只能在 工作目录 里。
const sqlite = require('node:sqlite'), path = require('node:path');
const root = path.resolve(__dirname, '..').toLowerCase() + path.sep;
const inside = p => { const at = path.resolve(String(p)).toLowerCase(); if (String(p) !== ':memory:' && !at.startsWith(root)) throw new Error(`[guard] 库在隔离目录之外：${p}`); };
const Raw = sqlite.DatabaseSync;
sqlite.DatabaseSync = class DatabaseSync extends Raw {
  constructor(file, ...rest) { file = real(file); inside(file); super(file, ...rest); }
  exec(sql) { for (const [, p] of String(sql).matchAll(/(?:ATTACH(?:\s+DATABASE)?|VACUUM\s+INTO)\s+'([^']+)'/gi)) inside(p); return super.exec(sql); }
  prepare(sql, ...rest) { const s = super.prepare(sql, ...rest); if (/^\s*(ATTACH|VACUUM\s+INTO)/i.test(sql)) { const run = s.run.bind(s); s.run = (p, ...m) => { inside(real(p)); return run(real(p), ...m); }; } return s; }
};
const copy = sqlite.backup; sqlite.backup = (db, to, ...rest) => { inside(real(to)); return copy(db, real(to), ...rest); };
require('node:module').syncBuiltinESMExports();
