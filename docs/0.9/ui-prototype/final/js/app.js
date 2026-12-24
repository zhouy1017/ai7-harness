/* AI7 0.9.0 界面样稿 · 合成稿 —— 纯静态，数据写死，交互是真的（接受一条，正文就变，能撤销）。 */
(() => {
  'use strict';
  const D = window.DATA, SAMPLES = window.SAMPLES;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ICON = {
    library: '<path d="M4 5h3v14H4zM9.5 5h3v14h-3zM14.6 6.4l2.9-.8 3.3 12.6-2.9.8z"/>',
    rules: '<path d="M4 5.6c2.6-1 5.2-1 8 .6v12.6c-2.8-1.6-5.4-1.6-8-.6zM20 5.6c-2.6-1-5.2-1-8 .6v12.6c2.8-1.6 5.4-1.6 8-.6z"/>',
    tasks: '<path d="M4 6.6l1.6 1.6L8.4 5.2M11.5 6.8H20M4 12.3l1.6 1.6 2.8-3M11.5 12.5H20M4 18l1.6 1.6 2.8-3M11.5 18.2H20"/>',
    settings: '<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.5" cy="7" r="2.3"/><circle cx="8.5" cy="17" r="2.3"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.3-4.3"/>',
    focus: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    panelR: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M14.5 5v14"/>',
    panelL: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M9.5 5v14"/>',
    down: '<path d="M6 9.5l6 6 6-6"/>', up: '<path d="M6 14.5l6-6 6 6"/>', right: '<path d="M9.5 6l6 6-6 6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    undo: '<path d="M9 7l-4 4 4 4M5 11h9a5 5 0 010 10h-2"/>', send: '<path d="M5 12h13M13 6l6 6-6 6"/>',
    pen: '<path d="M5 19l1-4L16 5l3 3L9 18zM14 7l3 3"/>', chat: '<path d="M5 6h14v10h-8l-4 3.4V16H5z"/>',
    note: '<path d="M6 4h12v16l-6-3.6L6 20z"/>',
  };
  const SPRIG = '<svg class="sprig" viewBox="0 0 96 72" fill="currentColor" aria-hidden="true"><path d="M6 66C30 58 58 40 90 8" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M24 59c-2-9 2-16 10-19 2 8-2 15-10 19zM38 51c-3-10 1-18 10-22 2 9-1 17-10 22zM52 40c-3-10 0-18 9-23 3 9 0 17-9 23zM66 27c-2-8 1-15 8-19 2 7 0 14-8 19zM30 56c8 4 16 3 22-3-7-4-15-3-22 3zM46 45c8 4 16 2 21-4-7-4-14-2-21 4zM60 33c7 3 14 1 19-5-7-3-13-1-19 5zM76 18c5 2 10 0 13-5-5-2-10 0-13 5z" opacity=".85"/></svg>';
  const icon = (n, c = '') => `<svg class="i ${c}" viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;
  const KIND = { sug: '建议', ann: '批注', note: '备注' };
  const LENS = { author: '要和作者谈的', chapter: '逐章要改的', batch: '机械类可批量' };
  const PAGES = { manuscript: '稿件', review: '审阅', docs: '文档', delivery: '交付', chat: '对话与专项', bookSettings: '本书设置' };
  const GLOBAL = { library: ['书库', '书库', 'library'], rules: ['规范资料', '规范与资料', 'rules'], tasks: ['任务', '任务', 'tasks'], settings: ['设置', '设置', 'settings'] };

  /* ───────── 状态 ───────── */
  const qs = new URLSearchParams(location.search);
  const S = {
    route: { page: 'library' }, theme: qs.get('theme') === 'paper' ? 'paper' : 'jade', frame: qs.get('size') || 'auto',
    lrail: qs.get('lrail') === '1' ? 'open' : 'closed', rail: qs.get('rail') === '0' ? 'closed' : 'open', railTab: 'marks',
    focus: false, font: [16, 17, 18, 19, 20].includes(+qs.get('font')) ? +qs.get('font') : 18, chead: qs.get('chead') === 'plain' ? 'plain' : 'rich', anim: qs.get('anim') || 'normal', typo: 0,
    density: 'normal', dev: false, autoResume: true, lastBook: 'zhaohua', docId: 'report', rvTab: 'overview', lens: 'author',
    rulesTab: 'rules', rulesNode: 'book', upgrade: 'offered', ruleSugs: {}, habits: {}, libQ: '', setQ: '', keyOpen: {}, ovOpen: new Set(), docRail: null,
    apis: JSON.parse(JSON.stringify(D.APIS)), clis: null, tiers: JSON.parse(JSON.stringify(D.TIERS)), tasks: null, skills: [...D.SKILLS],
    books: {},
  };
  const K = () => (S.anim === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : S.anim === 'slow' ? 5 : 1);
  const after = (ms, fn) => setTimeout(fn, ms * K());
  const hm = (ts) => { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const HALF = (() => { const d = new Date(Date.now() + 25 * 60000); d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0); return hm(d); })();   /* 别的书的任务用：下一个整点或半点 */
  let app, wsMs, wsPage, undoSeq = 0, rvAuto = 0, leaveT = 0, leaveFn = null, followHold = 0;
  const holdFollow = (ms = 900) => { followHold = performance.now() + ms; };   /* 程序自己滚正文时，右栏先不跟 */
  const withTime = (o) => JSON.parse(JSON.stringify(o).replaceAll('14:30', HALF));
  S.clis = withTime(D.CLIS); S.tasks = withTime(D.TASKS);
  const LH = { 15: 30, 16: 31, 17: 33, 18: 36, 19: 38, 20: 40 };   /* 字号对应的行高 */
  /* 一条“接入”：一把密钥，或一份订阅。ok：现在能不能用 */
  const lineById = (id) => { const k = S.apis.find((x) => x.id === id); if (k) return { id, kind: 'key', name: k.name, bill: k.bill || '按量付费', ok: !!k.on, models: k.models || ['默认模型'], quota: k.quota || [] }; const c = S.clis.find((x) => x.id === id); return c ? { id, kind: 'sub', name: c.name, bill: '订阅', ok: c.stage === 3, models: c.models, quota: c.quota || [] } : null; };
  const linesReady = () => [...S.apis.filter((x) => x.on), ...S.clis.filter((x) => x.stage === 3)].map((x) => lineById(x.id));
  const nm = (s) => (/^[A-Za-z]/.test(s) ? ' ' : '') + s + (/[A-Za-z]$/.test(s) ? ' ' : '');   /* 西文名字两头留空 */
  const charge = (l) => (l.kind === 'sub' ? `用${nm(l.name)}的额度，不另收费` : l.bill === '套餐' ? `扣${nm(l.name)}的套餐额度` : `按量付费，扣${nm(l.name)}的余额`);
  const quotaWord = (l) => (l.quota[0] ? `${l.quota[0][0]}已用 ${l.quota[0][1]}%` : l.kind === 'sub' ? '额度由订阅管' : '余额要到对方平台上看');
  const tierOf = (id) => { const t = S.tiers.find((x) => x.id === id), l = lineById(t.line); return { ...t, l, who: l.name, note: charge(l) }; };

  function makeBook(id) {
    const src = SAMPLES.find((x) => x.id === id);
    const b = { id, title: src.title, author: src.author, toc: src.toc, meta: D.META[id], paras: {}, order: [], chOf: {}, hasText: {}, chTitle: {},
      marks: [], hls: [], flash: [], arrived: new Set(), cur: null, open: new Set(), stacks: new Set(), filter: 'all', scroll: null, undo: [], seq: 0,
      find: { open: false, q: '', to: '', hits: [], idx: 0 }, preview: null, chat: [], unsent: {}, attach: null, orders: [], docs: [], thread: 0,
      delivery: { mode: 'tracked', versions: id === 'zhaohua' ? [{ t: '初稿', d: '12 月 14 日 · 带修订批注 · 发给校注者', tone: 'done', status: '已导出', vid: 'v2' }] : [], pack: {} } };
    src.toc.forEach((c, i) => { b.chTitle[c.id] = c.title; c.no = i + 1; });
    for (const c of src.chapters) { b.hasText[c.id] = true; for (const p of c.paragraphs) { b.paras[p.id] = { text: p.text, ch: c.id }; b.order.push(p.id); } }
    const late = (pid) => id === 'zhaohua' && b.paras[pid].ch === 'zhaohua-c010';
    const add = (o) => b.marks.push({ id: 'm' + (++b.seq), state: late(o.pid) ? 'late' : 'pending', lens: [], source: '高档 · Claude', ...o });
    for (const pid of b.order) for (const v of D.VARIANTS) { v.re.lastIndex = 0; let m; while ((m = v.re.exec(b.paras[pid].text))) add({ pid, s: m.index, e: m.index + m[0].length, quote: m[0], to: v.to, kind: 'sug', title: v.title, reason: v.reason, lens: ['batch'], source: '按规则扫出' }); }
    for (const h of [...(D.HAND[id] || []), ...(D.HAND[id + '_late'] || [])]) { const s = b.paras[h[0]].text.indexOf(h[1]); add({ pid: h[0], s, e: s + h[1].length, quote: h[1], kind: h[2], lens: h[3], title: h[4], reason: h[5], to: h[6] || undefined, source: h[7] || (h[2] === 'sug' ? '中档 · 豆包' : '高档 · Claude') }); }
    sortMarks(b);
    b.review = id === 'zhaohua'
      ? { status: 'idle', seq: [1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12], i: 0, done: new Set([7]), trial: new Set([7]), plan: 'none', scope: '全书', tier: 'high', web: '不查', last: '试审《从百草园到三味书屋》，12 月 22 日' }
      : { status: 'done', seq: [], i: 0, done: new Set(src.toc.map((c) => c.no)), trial: new Set(), plan: 'none', last: id === 'nahan' ? '全面审阅，12 月 20 日' : '全面审阅，12 月 18 日' };
    b.lastPid = b.meta.last;
    seedDrafts(b);
    b.docs = buildDocs(b);
    return b;
  }
  /* ───────── 稿次与版本：数据 ─────────
     稿次：作者每返一稿算一稿。版本：同一稿里留下的一步。版本存的是那一刻的全部文字、批注和高亮。 */
  const DRAFT_NAMES = ['初稿', '二稿', '三稿', '四稿', '五稿', '六稿'];
  const hashStr = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return h; };
  const textSig = (b) => hashStr(b.order.map((p) => b.paras[p].text).join('\n'));
  const sigOf = (b) => textSig(b) + '|' + hashStr(b.marks.map((m) => m.id + m.state + m.s).join(','));
  const takeSnap = (b) => ({ t: Object.fromEntries(b.order.map((p) => [p, b.paras[p].text])), m: JSON.parse(JSON.stringify(b.marks)), h: JSON.parse(JSON.stringify(b.hls)) });
  const nowLabel = () => '今天 ' + hm(Date.now());
  const ver = (b, id) => b.versions.find((v) => v.id === id);
  const draftOf = (b, id) => b.drafts.find((x) => x.id === id);
  const vName = (v) => v.name || v.why;
  const vFull = (b, v) => `${draftOf(b, v.draft).name} · ${vName(v)}`;
  const vLabel = (b, id) => { if (id === 'now') return '现在'; const v = ver(b, id); return `“${v.draft !== b.draft ? draftOf(b, v.draft).name + ' · ' : ''}${vName(v)}”`; };
  const verText = (b, id, pid) => (id === 'now' ? b.paras[pid].text : ver(b, id).snap.t[pid] ?? '');
  const finalOf = (b) => ver(b, b.finals[b.finals.length - 1]);
  /* 存一版。和这一稿里已有的某一版一模一样（文字、处置都没变）就不另存 */
  function saveVersion(b, { name = '', why = '', kind = 'auto' }) {
    const sig = sigOf(b), mine = b.versions.filter((v) => v.draft === b.draft && v.sig === sig), same = (kind === 'named' && mine.find((v) => v.name === name)) || mine[0];
    /* 编辑自己起名存的，总是存下（除非连名字都一样）；自动留的，没有变化就不另存 */
    if (same && kind === 'named' && same.kind === 'auto') { same.kind = 'named'; same.name = name; return { v: same }; }
    if (same && kind !== 'sys' && (kind !== 'named' || same.name === name)) { if (kind === 'auto' && same.kind === 'auto' && why && !same.why.split('、').includes(why)) same.why += '、' + why; return { v: same, dup: true }; }
    const v = { id: 'v' + (++b.vseq), draft: b.draft, name, why, kind, at: nowLabel(), snap: takeSnap(b), sig, tsig: textSig(b) }; b.versions.push(v); return { v };
  }
  function seedDrafts(b) {
    b.vseq = 0; b.versions = []; b.finals = []; b.view = null; b.restored = null; b.returns = [];
    const seed = (draft, name, at, kind, t) => { const snap = takeSnap(b); if (t) { snap.t = { ...snap.t, ...t }; snap.m = []; snap.h = []; } b.versions.push({ id: 'v' + (++b.vseq), draft, name, why: '', kind, at, snap, sig: t ? 'old' + b.vseq : sigOf(b), tsig: hashStr(b.order.map((p) => snap.t[p]).join('\n')) }); };
    if (b.id !== 'zhaohua') { b.drafts = [{ id: 'd1', name: '初稿', note: b.id === 'nahan' ? '12 月 16 日导入' : '12 月 17 日导入' }]; b.draft = 'd1'; seed('d1', '导入时', b.id === 'nahan' ? '12 月 16 日 10:20' : '12 月 17 日 15:40', 'sys'); return; }
    b.drafts = [{ id: 'd1', name: '初稿', note: '12 月 12 日导入' }, { id: 'd2', name: '二稿', note: '12 月 22 日导入 · 校注者返回' }]; b.draft = 'd2';
    const sent = {}, first = {};
    for (const r of D.RET) { const t = sent[r.pid] ?? b.paras[r.pid].text; if (!t.includes(r.now)) console.error('返稿对照的引文核不上', r.id); sent[r.pid] = t.replace(r.now, r.was); first[r.pid] = (first[r.pid] ?? b.paras[r.pid].text).replace(r.now, r.first ?? r.was); const x = diffHTML(r.was, r.now); b.returns.push({ id: r.id, ch: b.chTitle[b.paras[r.pid].ch], pid: r.pid, before: x.before, after: x.after, reply: r.reply, old: r.old, state: 'unchecked', kind: r.kind }); }
    b.returns.push({ id: 'x4', ch: '位置待确认', pid: null, before: '（初稿）“不必说……”一段后的编者按', after: '（二稿）找不到对应的位置', reply: '校注者没有说明。', old: '你在初稿里给这一处写过备注。', state: 'relocate', kind: 'relocate' });
    seed('d1', '导入时', '12 月 12 日 09:10', 'sys', first); seed('d1', '送校注者前', '12 月 14 日 17:30', 'named', sent); seed('d2', '导入时', '12 月 22 日 14:05', 'sys');
  }
  const sortMarks = (b) => b.marks.sort((x, y) => b.order.indexOf(x.pid) - b.order.indexOf(y.pid) || x.s - y.s || y.e - x.e);
  const B = (id) => { id = id || S.route.bookId || S.lastBook; return S.books[id] || (S.books[id] = makeBook(id)); };
  const pending = (b) => b.marks.filter((m) => m.state === 'pending');
  const chNo = (b, ch) => b.toc.find((c) => c.id === ch).no;
  const where = (b, pid) => `${b.chTitle[b.paras[pid].ch]} · 第 ${+pid.slice(-4)} 段`;

  /* ───────── 文档：数据 ─────────
     每篇文档有自己的版本序列。cur 是现在的样子（手改自动保存在这里，不增版）；AI 每出一次完整稿、编辑点“存为版本”，才添一版。 */
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const DOC_GROUPS = ['报告', '给作者', '宣传文案', '资料表'];
  const DOC_KINDS = [{ k: 'press', name: '新闻稿', re: /新闻稿/ }, { k: 'blurb', name: '内容简介', re: /内容简介/ }, { k: 'bio', name: '作者简介', re: /作者简介/ }, { k: 'pitch', name: '编辑推荐语', re: /推荐语/ }, { k: 'news', name: '书讯', re: /书讯/ }];
  const docLast = (x) => x.vers[x.vers.length - 1];
  const docBody = (x, id) => (id === 'now' ? x.cur : x.vers[+id - 1].body);
  const docStale = (b, x) => { const v = docLast(x), sig = textSig(b); return !x.live && !!v && v.tsig !== sig && v.okAt !== sig; };
  /* 添一版。src：这一版的文字照哪儿来——'now' 是照现在的稿子新写的；给一个旧版就是从它恢复出来的；不给，就是在上一版上接着改。
     后两种都沿用来源那一版的“依据哪一稿”和“引文核到哪儿”，所以稿件改过的提醒不会被悄悄抹掉。 */
  function docCommit(b, x, by, note, src) {
    const from = src === 'now' ? null : src || docLast(x);
    x.vers.push({ n: x.vers.length + 1, by, note, at: nowLabel(), body: clone(x.cur), basis: from ? from.basis : b.meta.rev, tsig: from ? from.tsig : textSig(b), okAt: from ? from.okAt : null }); x.dirty = false; x.checkRes = null;
  }
  function buildDocs(b) {
    const sig = textSig(b); b.dseq = 0;
    const mk = (o, hist) => ({ ...o, vers: hist.map((h, i) => ({ n: i + 1, by: h.by || 'ai', note: h.note, at: h.at, body: clone(h.body), basis: h.basis || '二稿', tsig: sig })), cur: hist.length ? clone(hist[hist.length - 1].body) : null, dirty: false });
    if (b.id !== 'zhaohua') return [mk({ id: 'report', kind: '审稿报告', group: '报告', title: `《${b.title}》审稿报告`, empty: '这本书还没有出审稿报告。' }, [])];
    const n = b.marks.filter((m) => m.quote === '著').length;
    const t = (pid, q) => ({ pid, q });
    const report = {
      lead: '这一稿底本清楚，注释扎实，可以进入下一轮。要处理的问题集中在两处：用字的原则还没有写进凡例；少数注文的出处有待核对。',
      groups: [
        ['站得住的地方', [
          ['底本用字保留得完整', '“拥肿”“桑椹”“扁”这些作者当时的写法都照底本排，没有被径改。', t(D.P('zhaohua', 7, 2), '拥肿')],
          ['作者的夹注和编者注分得清', '“叫天子（云雀）”保留了圆括号，没有混进脚注。', t(D.P('zhaohua', 7, 2), '轻捷的叫天子（云雀）')],
        ]],
        ['要处理的问题', [
          ['助词“著”还没有统一', `已载入的两篇里共 ${n} 处，按本社体例应写作“着”。“著作”一处不在此列。`, t(D.P('zhaohua', 7, 2), '缠络著')],
          ['省略号后面的句号前后不一', '有的地方作“……。”，有的作“……”。需要在凡例里定一个说法，再统一。', t(D.P('zhaohua', 7, 21), '……。')],
          ['一处注文的出处待核', '“怪哉”虫的出处，旧注多引《殷芸小说》，我没有核到原书。', t(D.P('zhaohua', 7, 12), '名曰“怪哉”'), true],
        ]],
        ['建议', [
          ['把用字原则写进凡例', '“那/哪”“的/地”“利害”这一类全书保留的写法，在凡例里集中交代一次，正文不逐处出注。', t(D.P('zhaohua', 7, 12), '那里')],
        ]],
      ],
      scores: [['底本与校勘', 30, 8.5, '底本选择有交代，异文处理一致。'], ['用字与标点体例', 25, 6.5, '原则没有成文，助词“著”和省略号前后不一。'], ['注释', 25, 8.0, '注文准确、克制；一处出处待核。'], ['版式', 10, 8.0, '篇末日期的位置需要统一。'], ['文字差错', 10, 9.0, '未见排印错误。']] };
    const outline = { lead: '请校注者先定下面三件事。定了以后，其余的改动我这边可以一次做完。',
      groups: [['请你定', [
        ['助词“著”是否统一作“着”', '本社体例是统一。如果你认为应当保留底本的“著”，请告诉我，我把它写进凡例。', t(D.P('zhaohua', 7, 2), '缠络著')],
        ['省略号后面的句号留不留', '底本作“……。”。留的话全书照留，并在凡例说明。', t(D.P('zhaohua', 7, 21), '……。')],
        ['“怪哉”虫的注文', '请核对出处后补一条注。', t(D.P('zhaohua', 7, 12), '名曰“怪哉”')],
      ]]] };
    const news = draftDoc(b, 'news');
    return [
      mk({ id: 'report', kind: '审稿报告', group: '报告', title: '《朝花夕拾》二稿审稿报告' }, [{ note: '试审之后出的', at: '12 月 22 日 16:20', body: { ...report, lead: '这一稿底本清楚，注释扎实。用字的原则还没有写进凡例。', groups: report.groups.slice(0, 2) } }, { note: '补了“建议”一节', at: '12 月 23 日 11:05', body: report }]),
      mk({ id: 'outline', kind: '给作者的提纲', group: '给作者', title: '给校注者的修改提纲' }, [{ note: '照审稿报告拟的', at: '12 月 23 日 11:40', body: outline }]),
      mk({ id: 'article', kind: '书讯', group: '宣传文案', title: news.title, aud: '读者', ch: '对外' }, [{ note: '第一稿', at: '12 月 23 日 15:10', body: { text: news.text, quotes: news.quotes } }]),
      ...[['people', '人物表', '人物表', [['长妈妈', '作者幼时的保姆，又称阿长', D.P('zhaohua', 7, 4), '长妈妈曾经讲给我一个故事听'], ['闰土的父亲', '教作者雪地捕鸟', D.P('zhaohua', 7, 8), '这是闰土的父亲所传授的方法'], ['三味书屋的先生', '作者的塾师，“极方正，质朴，博学”', D.P('zhaohua', 7, 11), '他是一个高而瘦的老人'], ['藤野严九郎', '仙台医学专门学校的解剖学教授', D.P('zhaohua', 10, 7), '我就是叫作藤野严九郎的']]],
        ['setting', '设定集', '地点与名物', [['百草园', '作者家屋后的园子', D.P('zhaohua', 7, 1), '相传叫作百草园'], ['三味书屋', '“出门向东，不上半里”', D.P('zhaohua', 7, 10), '三味书屋'], ['仙台', '“一个市镇，并不大；冬天冷得利害”', D.P('zhaohua', 10, 4), '仙台是一个市镇'], ['日暮里', '东京到仙台途中的驿站', D.P('zhaohua', 10, 4), '日暮里']]]]
        .map(([id, kind, title, full]) => ({ ...mk({ id, kind, group: '资料表', title, live: true }, [{ note: '试审之后出的', at: '12 月 22 日 16:20', body: { table: full.filter((r) => b.paras[r[2]].ch === 'zhaohua-c007') } }]), full })),   /* 只审过一篇，表里先只有这一篇的；全书审完再添一版 */
    ];
  }
  /* 起草一篇文案。材料只取书里和本书简报里有的；引文原样取自节选。alt：这一类的第几篇，换一句引文开头 */
  function draftDoc(b, k, o = {}) {
    const x = D.DOCX[b.id], Q = x.q, alt = o.alt || 0, q1 = Q[alt % Q.length], q2 = Q[(alt + 1) % Q.length], T = `《${b.title}》`, plan = D.BRIEF[b.id].find((r) => r[0] === '计划发稿')[1], when = plan === '待定' ? '' : `，计划于 ${plan}发稿`;
    const edition = `以${x.base}为底本，保留作者当时的用字和标点，只在首次出现的地方出注；生僻字随文注音`;
    if (k === 'press') return { title: `新闻稿：${T}校注本即将推出`, text: [`“${q1[1]}”${q1[2]}。本社近代文学编辑室校注的${T}，列入“近代文学经典 · 校注本”书系${when}。`, `这个校注本${edition}，方便中学生和一般读者阅读。`, `${x.what}。${q2[3]}：“${q2[1]}”`], quotes: [q1, q2] };
    if (k === 'blurb') return { title: `内容简介：${T}`, text: [`${T}，${b.author}著。${x.what}。${q1[3]}：“${q1[1]}”`, `本书是“近代文学经典 · 校注本”书系的一种，${edition}。`], quotes: [q1] };
    if (k === 'bio') return { title: `作者简介：${b.author}`, text: [x.author, `本社“近代文学经典 · 校注本”书系收有他的${T}。`], quotes: [] };
    if (k === 'pitch') return { title: `编辑推荐语：${T}`, text: [`回到${x.base}的用字，读作者当年落笔时的样子。`, `“${x.term}”这样今天不常用的写法都不改，只在首次出现的地方说明来历。`, '生僻字随文注音，中学生也能顺着读下去。'], quotes: [] };
    return { title: `书讯：${T}校注本`, text: [`“${q1[1]}”${q1[2]}。这个校注本${edition}。${x.what}。${q2[3]}：“${q2[1]}”`], quotes: [q1, q2] };
  }
  /* 对话里能办的三种改法。都在现在的文字上动，编辑手改过的地方不会被盖掉 */
  const REV = [
    { k: 'short', note: '短一点', test: /短|精简|压缩|删掉一/, run(b, body) { const t = body.text; if (t.length >= 3) { t.pop(); return ''; } const i = t.reduce((m, s, j) => (s.length > t[m].length ? j : m), 0), ss = t[i].match(/[^。！？]+[。！？]”?/g) || []; if (ss.length < 2) return '已经很短了，再删就不成篇了。'; t[i] = ss.slice(0, -1).join(''); return ''; } },
    { k: 'note', note: '补一句校注者做了什么', test: /校注者|注释|做了什么|补一句|加一句/, run(b, body) { const s = `校注者逐条核对了底本的异文，对“${D.DOCX[b.id].term}”这类写法说明来历，不改动原文。`, t = body.text; if (t.join('').includes('逐条核对了底本的异文')) return '这一句已经有了。'; const i = Math.min(1, t.length - 1); t[i] += s; return ''; } },
    { k: 'lead', note: '换个开头', test: /开头|起头|第一句/, run(b, body) { const t = body.text, Q = D.DOCX[b.id].q, q = Q.find((x) => !t.join('').includes(x[1])) || Q.find((x) => !t[0].includes(x[1])); if (!q) return '能用来开头的句子都用过了。'; const lead = `“${q[1]}”${q[2]}。`, m = t[0].match(/^“[^”]*”[^。]*。/); t[0] = m ? lead + t[0].slice(m[0].length) : lead + t[0]; if (!body.quotes.some((x) => x[1] === q[1])) body.quotes.push(q); return ''; } },
  ];
  const tidyQuotes = (body) => { body.quotes = body.quotes.filter((q) => body.text.join('').includes(q[1])); return body; };
  function newDoc(b, kind, o = {}) {
    const alt = b.docs.filter((x) => x.kind === kind.name).length, body = draftDoc(b, kind.k, { alt }); let title = body.title, n = 1;
    while (b.docs.some((x) => x.title === title)) title = `${body.title}（${'二三四五六七八九'[n++ - 1]}）`;
    const x = { id: 'n' + (++b.dseq), kind: kind.name, group: '宣传文案', title, aud: o.aud || '读者', ch: o.ch || '对外', vers: [], cur: { text: [], quotes: [] }, dirty: false, from: 'chat' };
    b.docs.push(x); return { x, body: { text: body.text, quotes: body.quotes } };
  }
  /* AI 写一稿：一段一段出来，写的过程中可以停。写完才成版；之前若有手改，先把手改存成一版 */
  function writeDoc(b, x, body, note, msg, src) {
    if (x.dirty) docCommit(b, x, 'me', '我改的');
    if (src === 'now' || !x.vers.length) src = { basis: b.meta.rev, tsig: textSig(b), okAt: null };      /* 照现在的稿子新写的：记下开写这一刻 */
    x.view = null; x.writing = { body, i: 0, msg };
    const step = () => { const w = x.writing; if (!w) return; w.i++;
      if (w.i > body.text.length) { x.cur = clone(body); x.writing = null; docCommit(b, x, 'ai', note, src); if (msg) { msg.job.state = 'done'; msg.job.n = x.vers.length; } docRefresh(); bookToast(b, `${x.kind}${(x.title.match(/（[二三四五六七八九]）$/) || [''])[0]}第 ${x.vers.length} 版写好了，存在“文档”里`); }
      else { docRefresh(); w.t = setTimeout(step, 520); } };
    docRefresh(); x.writing.t = setTimeout(step, 520);
  }
  /* 后台办完的事：人不在这本书里，就说清是哪本书的 */
  const bookToast = (b, text) => toast(S.route.bookId === b.id ? text : `《${b.title}》：${text}`);
  function docRefresh() { if (S.route.page === 'docs' || S.route.page === 'chat') renderPage(); else if (S.route.page === 'manuscript' && S.railTab === 'chat' && !B().view) renderRail(); }
  /* 文档里引到的原文，现在还对不对得上 */
  function docQuotes(body) { const out = []; for (const q of body.quotes || []) out.push({ pid: q[0], q: q[1] }); for (const g of body.groups || []) for (const e of g[1]) if (e[2]) out.push({ pid: e[2].pid, q: e[2].q, t: e[0] }); return out; }
  const quoteOK = (b, q) => b.paras[q.pid].text.includes(q.q);
  function quoteNow(b, q) { const t = b.paras[q.pid].text, js = align(q.q, t).map.filter((x) => x >= 0); if (js.length < q.q.length * .7) return null; const s = js[0], e = js[js.length - 1] + 1; return Math.abs(e - s - q.q.length) <= 4 ? t.slice(s, e) : null; }

  /* ───────── 外壳 ───────── */
  function buildShell() {
    document.body.innerHTML = `
    <div class="viewport"><div class="frame"><span class="frame-tag"></span>
      <div class="app" id="app">
        <nav class="lrail" aria-label="全局"><div class="lrail-in">
          <div class="brand"><b>7</b><span>AI7 编校</span></div>
          <div class="nav" id="nav"></div><div class="recent" id="recent"></div>
          <div class="org"><b>近代文学编辑室</b>近代文学经典 · 校注本</div>
          <div class="lrail-foot"><button class="nav-item" data-act="lrail" title="收放左栏（Ctrl+\\）">${icon('panelL')}<span class="lab-l">收起</span></button></div>
        </div></nav>
        <div class="main">
          <header class="bar" id="bar"></header>
          <div class="body">
            <section class="ws ws-ms is-parked" id="ws-ms" aria-label="稿件">
              <div class="stage"><div class="viewbar" id="viewbar"></div><div class="findbar" id="findbar"></div>
                <button class="btn sm focus-exit" data-act="focus">退出专注 <span class="kbd">Esc</span></button>
                <div class="scroller" id="scroller" tabindex="-1"><article class="sheet" id="sheet"></article></div></div>
              <div class="track" id="track"><div class="track-in" id="track-in"></div></div>
              <div class="track-tip" id="track-tip"></div>
              <aside class="rail" id="rail" aria-label="右栏"></aside>
              <svg class="link" id="link"><path/><circle r="2.5"/></svg>
            </section>
            <section class="ws ws-page" id="ws-page"></section>
          </div>
          <footer class="status" id="status"></footer>
        </div>
        <div class="toasts" id="toasts"></div>
      </div></div></div>
    <div class="proto" id="proto"></div>`;
    app = $('#app'); wsMs = $('#ws-ms'); wsPage = $('#ws-page');
  }
  function applyChrome() {
    app.dataset.theme = S.theme; app.dataset.lrail = S.lrail; app.dataset.rail = S.rail; app.dataset.focus = S.focus ? 1 : 0;
    app.dataset.chead = S.chead; app.dataset.anim = S.anim; app.dataset.density = S.density;
    app.style.setProperty('--k', S.anim === 'slow' ? 5 : S.anim === 'off' ? 0 : 1);
    const vp = $('.viewport'), fr = $('.frame'), dims = { 1440: [1440, 900], 1024: [1024, 720] }[S.frame];
    vp.dataset.frame = dims ? 'fixed' : 'auto';
    if (dims) { const k = Math.min(1, (innerWidth - 24) / dims[0], (innerHeight - 56) / dims[1]); fr.style.cssText = `width:${dims[0]}px;height:${dims[1]}px;transform:scale(${k})`; $('.frame-tag').textContent = `${dims[0]} × ${dims[1]}${k < 1 ? ` · 缩到 ${Math.round(k * 100)}%` : ''}`; }
    else { fr.style.cssText = ''; $('.frame-tag').textContent = ''; }
    const w = app.clientWidth; app.dataset.size = w >= 1320 ? 'wide' : w < 1200 ? 'compact' : 'mid';
    const fs = S.font - (app.dataset.size === 'compact' ? 1 : 0); app.style.setProperty('--fs', fs + 'px'); app.style.setProperty('--lh', String(LH[fs] / fs));   /* 窗口窄时自动小一号 */
    $('#bar').inert = $('#status').inert = S.focus;
  }
  function renderNav() {
    const waiting = S.tasks.filter((t) => t.group === 'needs').length;
    $('#nav').innerHTML = Object.entries(GLOBAL).map(([k, [s, l, ic]]) => `<button class="nav-item" data-act="go" data-page="${k}" ${S.route.page === k || (k === 'library' && S.route.page === 'series') ? 'aria-current="page"' : ''} title="${l}">${icon(ic)}<span class="lab-s">${s}</span><span class="lab-l">${l}</span>${k === 'tasks' && waiting ? `<i class="cnt" title="${waiting} 件要你处理">${waiting}</i>` : ''}</button>`).join('');
    $('#recent').innerHTML = `<h3>最近的书</h3>` + SAMPLES.map((b) => `<button data-act="open" data-book="${b.id}" aria-current="${S.route.bookId === b.id}"><i style="background:${D.META[b.id].color}"></i><b>${b.title}</b><span>${D.META[b.id].rev}</span></button>`).join('');
  }
  function renderBar() {
    const r = S.route, bar = $('#bar');
    if (r.bookId) {
      const b = B(), rv = b.review, ms = r.page === 'manuscript';
      bar.innerHTML = `<button class="book-btn" data-act="switcher" title="换一本书（Ctrl+P）">${esc(b.title)}${icon('down', 's')}</button><button class="rev-btn" data-act="ver-menu" title="存版本、看旧版、导入返稿">${b.meta.rev} · 版本${icon('down', 's')}</button>
        <div class="tabs" id="tabs" role="tablist">${Object.entries(PAGES).map(([k, l]) => `<button class="tab" role="tab" data-act="go" data-page="${k}" ${r.page === k ? 'aria-current="page"' : ''}>${l}${k === 'review' && rv.status === 'running' ? '<span class="dot">◐</span>' : k === 'review' && rv.status === 'quota' ? '<span class="dot">◷</span>' : ''}</button>`).join('')}<i class="tab-ink"></i></div>
        <div class="bar-actions"><button class="icon-btn" id="undo-btn" data-act="undo" title="撤销上一步（Ctrl+Z）" ${b.undo.length ? '' : 'disabled'}>${icon('undo')}</button>${ms ? `<button class="icon-btn" data-act="find" title="查找替换（Ctrl+F）">${icon('search')}</button><button class="icon-btn" data-act="focus" title="专注模式（F8）">${icon('focus')}</button><button class="icon-btn" data-act="rail" aria-pressed="${S.rail === 'open'}" title="右栏（F9）">${icon('panelR')}</button>` : ''}</div>`;
      moveInk($('#tabs'), '[aria-current="page"]');
    } else {
      const t = r.page === 'series' ? D.SERIES.title : GLOBAL[r.page][1];
      bar.innerHTML = `<h1>${t}</h1><div class="bar-actions">${r.page === 'library' ? `<input class="field search" id="lib-q" placeholder="找书名或作者" value="${esc(S.libQ)}">` : ''}</div>`;
    }
  }
  const syncUndo = () => { const u = $('#undo-btn'); if (u) { const b = B(); u.disabled = !b.undo.length; u.title = b.undo.length ? `撤销：${b.undo[b.undo.length - 1].label}（Ctrl+Z）` : '没有可以撤销的'; } };
  function moveInk(host, sel) {
    if (!host) return; const ink = $('.tab-ink, .seg-ink', host), cur = $(sel, host); if (!ink) return;
    if (!cur) { ink.style.width = 0; return; }
    const pad = ink.classList.contains('seg-ink') ? 0 : 13;
    ink.style.left = cur.offsetLeft + pad + 'px'; ink.style.width = cur.offsetWidth - pad * 2 + 'px';
  }
  function renderStatus() {
    const st = $('#status'), r = S.route;
    if (!r.bookId) { const q = S.tasks.filter((t) => t.tone === 'quota').length + (B('zhaohua').review.status === 'quota' ? 1 : 0); st.innerHTML = `<span>三本书在编</span><span class="place">${q ? `◷ ${q} 个任务在等额度重置` : ''}</span>`; return; }
    const b = B(), rv = b.review, tot = b.toc.length, chars = b.order.reduce((n, p) => n + b.paras[p].text.length, 0);
    let job = '';
    if (rv.status === 'running') job = `<span class="glyph running">◐</span><span>全面审阅 ${rv.done.size} / ${tot} 篇</span><span class="mini"><i style="width:${rv.done.size / tot * 100}%"></i></span><button class="lk" data-act="go" data-page="review">看进度</button>`;
    else if (rv.status === 'quota' && rv.plan === 'scheduled') job = `<span class="glyph">◷</span><span>${hm(rv.at)} 自动继续</span><button class="btn sm primary" data-act="rv-retry">立即继续</button>${switchBtn(rv, 'lk')}<button class="lk dim" data-act="rv-cancel">取消自动继续</button>`;
    else if (rv.status === 'quota') job = `<span class="glyph">◷</span><span>已取消自动继续 ·</span><button class="lk" data-act="rv-auto">恢复</button><button class="btn sm primary" data-act="rv-retry">立即继续</button>${switchBtn(rv, 'lk')}`;
    else if (rv.status === 'done' && rv.fresh) job = `<span>✓ 全面审阅完成</span><button class="lk" data-act="go" data-page="review">看批注总览</button>`;
    st.innerHTML = `<span class="save" id="save"><i></i><span>已保存</span></span><span class="meta">${b.meta.rev}<span id="fvflag"></span> · ${chars.toLocaleString()} 字</span>${job ? `<span class="job">${job}</span>` : ''}<span class="place"><span id="place"></span><span id="todo"></span></span>`;
    updatePlace(); syncFinal();
  }
  /* 定过发稿版本以后：稿子有没有再改 */
  function syncFinal() { const el = $('#fvflag'), b = S.route.bookId && B(); if (!el || !b) return; const fv = finalOf(b); el.textContent = fv ? (fv.tsig !== textSig(b) ? ' · 发稿后有修改' : ' · 已定发稿版本') : ''; el.classList.toggle('warn', !!fv && fv.tsig !== textSig(b)); }
  function blinkSave() { syncFinal(); rwRepaint(); const s = $('#save'); if (!s) return; s.classList.add('busy'); s.lastElementChild.textContent = '保存中…'; after(500, () => { s.classList.remove('busy'); s.lastElementChild.textContent = '已保存'; }); }

  /* ───────── 路由 ───────── */
  function go(route, opts = {}) {
    const prev = S.route; if (prev.page === 'manuscript' && prev.bookId && B(prev.bookId).view) exitView();
    if (prev.page === 'docs' && prev.bookId) B(prev.bookId).docs.forEach((x) => { x.view = null; });
    if (prev.page === 'manuscript' && prev.bookId) { rwSync(); const pb = B(prev.bookId); pb.scroll = $('#scroller').scrollTop; pb.typo = S.typo; }
    if (prev.bookId !== route.bookId) $$('.toast').forEach((x) => x.remove());      /* 提示跟着书走，换书即收 */
    S.route = route; if (route.bookId) S.lastBook = route.bookId;
    if (route.page === 'manuscript' && wsMs.dataset.book === route.bookId && B().typo !== S.typo) placeAt = B().lastPid;   /* 字号等变过：按读到哪一段对位，别让旧的像素位置把它带偏 */
    if (app.dataset.size !== 'wide' && S.lrail === 'open') S.lrail = 'closed';
    if (route.page !== 'manuscript') S.focus = false;
    closeFloats(); applyChrome(); renderNav(); renderBar(); renderStatus();
    const ms = route.page === 'manuscript';
    wsMs.classList.toggle('is-parked', !ms); wsMs.inert = !ms; wsPage.classList.toggle('is-parked', ms);
    if (ms) { if (wsMs.dataset.book !== route.bookId) mountManuscript(); else { const b = B(); renderAllParas(); renderRail(); if (b.typo !== S.typo) { b.typo = S.typo; placeAt = b.lastPid; replace(); } renderTrack(); onScroll(); } if (B().rw) showRewrite(); if (opts.then) opts.then(); }
    else { wsPage.scrollTop = 0; renderPage(); }
    history.replaceState(null, '', location.pathname + location.search + '#/' + (route.bookId ? `${route.bookId}/${route.page}` : route.page));
  }
  function renderPage() {
    const p = S.route.page, f = { library: pgLibrary, series: pgSeries, rules: pgRules, tasks: pgTasks, settings: pgSettings, review: pgReview, docs: pgDocs, delivery: pgDelivery, chat: pgChat, bookSettings: pgBookSettings }[p];
    const keep = wsPage.scrollTop, dk = $('#doc-main')?.scrollTop, vk = $('#vlist', wsPage)?.scrollTop; wsPage.innerHTML = f(); wsPage.scrollTop = keep; if (dk != null && $('#doc-main')) $('#doc-main').scrollTop = dk; if (vk != null && $('#vlist', wsPage)) $('#vlist', wsPage).scrollTop = vk;
    wsPage.style.overflow = p === 'docs' || p === 'chat' ? 'hidden' : '';
    $$('.seg', wsPage).forEach((s) => moveInk(s, '[aria-pressed="true"]'));
    if (p === 'chat' || p === 'docs') { const t = $('.thread', wsPage); if (t) t.scrollTop = t.scrollHeight; }
    if (p === 'chat' && S.chatRef) { const { doc, n } = S.chatRef, el = (n && $(`.msg[data-ref="${doc}"][data-n="${n}"]`, wsPage)) || $(`.msg[data-ref="${doc}"]`, wsPage); S.chatRef = null; if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('ref'); } }
  }

  /* ───────── 稿件：正文 ───────── */
  function mountManuscript() {
    const b = B(); wsMs.dataset.book = b.id;
    $('#sheet').innerHTML = `<div class="book-title"><h1>${esc(b.title)}</h1><p>${esc(b.author)} · ${b.meta.rev}</p></div>` + b.toc.map((c) => {
      const ps = b.order.filter((pid) => b.paras[pid].ch === c.id);
      return `<header class="chead" id="${c.id}" data-ch="${c.id}"><div class="eyebrow">${esc(b.author)} / ${esc(b.title)} · ${String(c.no).padStart(2, '0')}</div><h2>${esc(c.title)}</h2>${SPRIG}</header>` + (ps.length ? ps.map((pid) => `<p class="para${/^[一二三四五六七八九十]+月[一二三四五六七八九十]+日。$/.test(b.paras[pid].text) ? ' date' : ''}" id="${pid}" data-pid="${pid}" data-n="${+pid.slice(-4)}"></p>`).join('') : `<div class="omit">这一篇的正文还没有载入（约 ${c.chars.toLocaleString()} 字）</div>`);
    }).join('');
    renderAllParas(); renderFindbar(); renderRail();
    const sc = $('#scroller'), first = b.scroll == null;
    if (first || b.typo !== S.typo) { const p = document.getElementById(b.lastPid); placeAt = b.lastPid; b.typo = S.typo; sc.scrollTop = p.offsetTop - sc.clientHeight * .3; if (first) { p.insertAdjacentHTML('afterbegin', '<span class="last-read"></span>'); setTimeout(() => $('.last-read')?.remove(), 3400 * Math.max(1, K())); } }
    else { placeAt = null; sc.scrollTop = b.scroll; }
    renderTrack(); onScroll(); railFollow(b.lastPid);
  }
  /* 续读时右栏跟到同一段：把这一段（或之后最近一段）的第一张卡滚到列表顶上，不替编辑选中 */
  function railFollow(pid, smooth) {
    const b = B(), l = $('#mlist'); if (!l || S.railTab !== 'marks') return;
    const at = b.order.indexOf(pid), it = railModel(b).find((x) => (x.mark || x.marks?.[0]) && b.order.indexOf((x.mark || x.marks[0]).pid) >= at);
    const el = it && document.getElementById('c-' + (it.mark ? it.mark.id : 's:' + it.stack));
    const top = el ? Math.max(0, el.offsetTop - l.offsetTop - 30) : l.scrollHeight - l.clientHeight;      /* 这一段往后都没有批注：停在最后几条 */ if (Math.abs(top - l.scrollTop) > 4) l.scrollTo({ top, behavior: smooth && K() ? 'smooth' : 'auto' });
  }
  /* 正文停下后调用。编辑正在右栏里做事（指针在右栏、键盘走查、展开着理由、在改字）时不动 */
  function maybeFollow() {
    const b = B(), l = $('#mlist'); if (!l || S.route.page !== 'manuscript' || S.rail !== 'open' || S.focus || b.preview || b.rw || b.editing || b.view) return;
    if (performance.now() < followHold || $('#rail').matches(':hover') || document.activeElement === l || (b.cur && b.open.has(b.cur))) return;
    railFollow(b.lastPid, true);
  }
  const viewing = (b) => b.view && (b.view.cmp || b.view.sel !== 'now');   /* 稿面上现在不是活的稿子 */
  function paraHTML(b, pid) {
    if (viewing(b)) return b.view.cmp ? cmpRes(b).by[pid] ?? esc(verText(b, b.view.cmp[1], pid)) : esc(verText(b, b.view.sel, pid));
    const text = b.paras[pid].text, now = Date.now(), rs = [];
    for (const m of b.marks) if (m.pid === pid && m.state === 'pending') rs.push({ s: m.s, e: m.e, mk: m });
    for (const h of b.hls) if (h.pid === pid) rs.push({ s: h.s, e: h.e, hl: h.c });
    b.find.hits.forEach((h, i) => { if (h.pid === pid) rs.push({ s: h.s, e: h.e, hit: i === b.find.idx ? 'cur' : 'on' }); });
    for (const f of b.flash) if (f.pid === pid && now - f.t < 1600 * Math.max(K(), 1)) rs.push({ s: f.s, e: f.e, fl: 1 });
    if (b.rw && b.rw.pid === pid && !b.rw.lost) { const r = b.rw; rs.push({ s: r.s, e: r.e, keep: 1 }); if (text.slice(r.s, r.e) === r.text) for (const [i, j] of rwDels(r)) rs.push({ s: r.s + i, e: r.s + j, rwdel: 1 }); }
    const cuts = [...new Set([0, text.length, ...rs.flatMap((r) => [r.s, r.e])])].filter((x) => x >= 0 && x <= text.length).sort((a, z) => a - z);
    let out = '';
    for (let i = 0; i < cuts.length - 1; i++) {
      const s = cuts[i], e = cuts[i + 1], cov = rs.filter((r) => r.s <= s && r.e >= e && r.e > r.s), seg = esc(text.slice(s, e));
      if (!cov.length) { out += seg; continue; }
      const mks = cov.filter((r) => r.mk).map((r) => r.mk), cls = [];
      if (mks.length) { const k = mks.find((m) => m.kind === 'sug') || mks.find((m) => m.kind === 'note') || mks[0]; cls.push('mk', k.kind); if (mks.some((m) => m.id === b.cur)) cls.push('is-cur'); }
      const hl = cov.find((r) => r.hl); if (hl) cls.push('hl' + hl.hl);
      const hit = cov.find((r) => r.hit); if (hit) cls.push('hit', hit.hit === 'cur' ? 'cur' : '');
      if (cov.some((r) => r.fl)) cls.push('flash');
      if (cov.some((r) => r.keep)) cls.push('keep');
      if (cov.some((r) => r.rwdel)) cls.push('rwdel');
      out += `<span class="${cls.join(' ')}"${mks.length ? ` data-m="${mks.map((m) => m.id).join(' ')}"` : ''}>${seg}</span>`;
    }
    return out;
  }
  function renderPara(pid) {
    const b = B(), el = document.getElementById(pid); if (!el) return;
    const keep = $('.last-read', el); el.innerHTML = paraHTML(b, pid); if (keep) el.prepend(keep);
    if (viewing(b)) { el.style.setProperty('--edge', b.view.cmp && cmpRes(b).by[pid] ? 'var(--status-attention)' : 'transparent'); return; }
    const kinds = [...new Set(b.marks.filter((m) => m.pid === pid && m.state === 'pending').map((m) => m.kind))];
    const col = { sug: 'var(--mark-suggestion)', ann: 'var(--mark-annotation)', note: 'var(--mark-note)' };
    el.style.setProperty('--edge', kinds.length ? `linear-gradient(${kinds.map((k, i) => `${col[k]} ${i / kinds.length * 100}% ${(i + 1) / kinds.length * 100}%`).join(',')})` : 'transparent');
  }
  function renderAllParas() { const b = B(), now = Date.now(); b.flash = b.flash.filter((f) => now - f.t < 9000); b.order.forEach(renderPara); }

  /* 新旧两段文字逐字对齐。map[i]：旧文第 i 个字在新文里的位置（没有了是 -1）；kind / newKind：same 原样、sub 等长替换、gone 删去、ins 新加 */
  function align(a, b) {
    const n = a.length, m = b.length, L = []; for (let i = 0; i <= n; i++) L.push(new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const pairs = [[-1, -1]]; let i = 0, j = 0; while (i < n && j < m) { if (a[i] === b[j]) { pairs.push([i, j]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; } pairs.push([n, m]);
    const map = new Array(n).fill(-1), kind = new Array(n).fill('gone'), newKind = new Array(m).fill('ins');
    for (let k = 1; k < pairs.length; k++) { const [pa, pb] = pairs[k - 1], [qa, qb] = pairs[k], la = qa - pa - 1; if (la && la === qb - pb - 1) for (let x = 1; x <= la; x++) { map[pa + x] = pb + x; kind[pa + x] = 'sub'; newKind[pb + x] = 'sub'; } if (qa < n) { map[qa] = qb; kind[qa] = 'same'; newKind[qb] = 'same'; } }
    return { map, kind, newKind };
  }
  function diffHTML(a, b) {
    const { kind, newKind } = align(a, b); let runs = 0;
    const wrap = (s, ks, tag) => { let out = '', i = 0; while (i < s.length) { const on = ks[i] !== 'same'; let j = i; while (j < s.length && (ks[j] !== 'same') === on) j++; if (on) runs++; out += on ? `<${tag}>${esc(s.slice(i, j))}</${tag}>` : esc(s.slice(i, j)); i = j; } return out; };
    const before = wrap(a, kind, 'del'), r1 = runs; runs = 0; const after = wrap(b, newKind, 'ins');
    return { before, after, n: Math.max(r1, runs) };
  }
  function editText(b, pid, s, e, to) {
    const p = b.paras[pid], old = p.text.slice(s, e), d = to.length - (e - s), res = { settled: 0, stale: 0 }; let al = null;
    p.text = p.text.slice(0, s) + to + p.text.slice(e);
    for (const m of [...b.marks, ...b.hls]) {
      if (m.pid !== pid) continue; const isMark = m.quote !== undefined, live = isMark && (m.state === 'pending' || m.state === 'late');
      if (m.s >= e) { m.s += d; m.e += d; }
      else if (m.e <= s) { /* 在前面，不动 */ }
      else if (m.s <= s && m.e >= e) { m.e += d; if (live) m.quote = p.text.slice(m.s, m.e); }
      else if (m.s >= s && m.e <= e) {            /* 整条落在改过的那一段里 */
        al = al || align(old, to); const i0 = m.s - s, len = m.e - m.s, js = []; for (let k = 0; k < len; k++) js.push(al.map[i0 + k]);
        if (js.every((x, k) => x >= 0 && x === js[0] + k)) {
          const now = to.slice(js[0], js[0] + len); m.s = s + js[0]; m.e = m.s + len;
          if (live && now !== m.quote) { if (m.kind === 'sug' && now === m.to) { m.state = 'accepted'; res.settled++; } else { m.state = 'stale'; res.stale++; } }
        } else if (!isMark) m.dead = true; else if (live) { m.state = 'stale'; res.stale++; }
      } else if (!isMark) m.dead = true; else if (live) { m.state = 'stale'; res.stale++; }
    }
    b.hls = b.hls.filter((h) => !h.dead);
    const r = b.rw; if (r && r.pid === pid && !r.writing) { if (r.s >= e) { r.s += d; r.e += d; } else if (r.e <= s) { /* 在前面 */ } else if (s >= r.s && e <= r.e) r.e += d; else { r.s = Math.min(r.s, s); r.e = Math.max(r.e + d, s + to.length); } }   /* 在改的那一段范围跟着走 */
    b.flash.push({ pid, s, e: s + to.length, t: Date.now() });
    return res;
  }
  const snap = (b) => JSON.stringify({ t: Object.fromEntries(b.order.map((p) => [p, b.paras[p].text])), m: b.marks, h: b.hls });
  function pushUndo(b, label) { const ms = S.route.page === 'manuscript' && wsMs.dataset.book === b.id; b.undo.push({ id: ++undoSeq, label, snap: snap(b), restored: b.restored, cur: b.cur, tab: S.railTab, scroll: ms ? $('#scroller').scrollTop : null, list: ms ? $('#mlist')?.scrollTop ?? null : null }); if (b.undo.length > 40) b.undo.shift(); syncUndo(); return undoSeq; }
  function undo(uid) {
    const b = B(), top = b.undo[b.undo.length - 1];
    if (b.view) { toast('正在看旧版。先回到现在，再撤销'); return; }
    if (!top) { toast('没有可以撤销的了'); return; }
    if (uid && top.id !== uid) { toast('这一步后面又做了别的，请用顶上的撤销一步步退'); return; }
    clearTimeout(leaveT); leaveFn = null; holdFollow();
    const u = b.undo.pop(), st = JSON.parse(u.snap), rwOld = b.rw && b.paras[b.rw.pid].text;
    for (const p of b.order) b.paras[p].text = st.t[p]; rwReanchor(b, rwOld); b.marks = st.m; b.hls = st.h; b.flash = []; b.cur = u.cur; b.editing = null; b.restored = u.restored || null;
    for (const m of b.marks) if (m.state === 'late' && b.arrived.has(m.id)) m.state = 'pending';      /* 这一步之后才到的批注留着 */
    if (b.find.open) computeHits(b);
    if (u.cur && !u.cur.startsWith('s:')) { const m = b.marks.find((x) => x.id === u.cur); if (m) { const key = sentOf(b, m); if (railModel(b).some((x) => x.stack === key)) b.stacks.add(key); } }
    blinkSave(); syncUndo();
    if (S.route.page === 'manuscript') {
      if (u.tab === 'marks') S.railTab = 'marks';
      renderAllParas(); renderRail(); renderTrack();
      if (u.scroll != null) { placeAt = null; $('#scroller').scrollTop = u.scroll; }
      if (u.list != null && $('#mlist')) $('#mlist').scrollTop = u.list;
      if (b.rw) showRewrite(); findCount();
      setCur(u.cur, { text: u.scroll == null }); if (S.railTab === 'marks' && !b.preview && !b.rw) $('#mlist')?.focus({ preventScroll: true });
    } else if (S.route.bookId) renderPage();
    toast(`已撤销：${u.label}`);
  }
  function refreshManuscript() { if (S.route.page === 'manuscript') { renderAllParas(); renderRail(); renderTrack(); drawLink(); } else if (S.route.bookId) renderPage(); syncUndo(); }
  /* ───────── 稿件：右栏 ───────── */
  const sentOf = (b, m) => m.pid + ':' + (b.paras[m.pid].text.slice(0, m.s).match(/[。！？]/g) || []).length;
  function railModel(b) {
    const ms = pending(b).filter((m) => b.filter === 'all' || m.kind === b.filter), items = []; let ch = null;
    for (let i = 0; i < ms.length;) {
      const m = ms[i], key = sentOf(b, m); let j = i; while (j < ms.length && sentOf(b, ms[j]) === key) j++;
      if (b.paras[m.pid].ch !== ch) { ch = b.paras[m.pid].ch; items.push({ sep: ch }); }
      if (j - i >= 3) items.push({ stack: key, marks: ms.slice(i, j) }); else for (let k = i; k < j; k++) items.push({ mark: ms[k] });
      i = j;
    }
    return items;
  }
  /* 眼前这一段（或之后最近）的第一张卡；选中的那张在正文和右栏里都看不见了，就算没有选中 */
  function eyeStart(b) { const at = b.order.indexOf(b.lastPid); for (const it of railModel(b)) { const m = it.mark || it.marks?.[0]; if (m && b.order.indexOf(m.pid) >= at) return it.mark ? it.mark.id : 's:' + it.stack; } const o = focusables(b); return o[o.length - 1] ?? null; }
  function curGone(b) {
    if (!b.cur || !focusables(b).includes(b.cur)) return true; const card = document.getElementById('c-' + b.cur), l = $('#mlist'); if (!card || !l) return true;
    const c = (card.classList.contains('stack') ? $('.stack-h', card) : card).getBoundingClientRect(), lr = l.getBoundingClientRect(), sp = anchorSpans(b.cur)[0], s = $('#scroller').getBoundingClientRect(), a = sp && sp.getBoundingClientRect();
    return !(c.bottom > lr.top && c.top < lr.bottom) && !(a && a.bottom > s.top && a.top < s.bottom);
  }
  function focusables(b) { const out = []; for (const it of railModel(b)) { if (it.mark) out.push(it.mark.id); if (it.stack) { out.push('s:' + it.stack); if (b.stacks.has(it.stack)) it.marks.forEach((m) => out.push(m.id)); } } return out; }
  function cardHTML(b, m) {
    const cur = b.cur === m.id, open = b.open.has(m.id);
    const q = m.kind === 'sug' ? `<div class="mc-q"><del>${esc(m.quote)}</del><span class="arr">→</span><ins>${esc(m.to)}</ins></div>` : `<div class="mc-q plain">${esc(m.quote)}</div>`;
    const back = !m.back ? '' : m.back === 'accepted' ? '<p class="mc-back">接受过，已退回。恢复以后这里的字回到了原样，要改就再接受一次。</p>' : `<p class="mc-back">这一句你手改过。恢复以后回到了原样，手改留在恢复前那一版里。<a class="link-a" data-act="ver-view" data-id="${m.backV}">看那一版</a></p>`;
    const acts = m.kind === 'sug'
      ? `<button class="btn sm primary" data-act="accept" data-id="${m.id}">${m.back === 'accepted' ? '再接受' : '接受'} <span class="kbd">A</span></button><button class="btn sm" data-act="reject" data-id="${m.id}">拒绝 <span class="kbd">R</span></button><button class="btn sm quiet" data-act="edit" data-id="${m.id}">改一改再接受</button>`
      : m.kind === 'ann' ? `<button class="btn sm primary" data-act="accept" data-id="${m.id}">已处理 <span class="kbd">A</span></button><button class="btn sm" data-act="reject" data-id="${m.id}">不处理 <span class="kbd">R</span></button>`
        : `<button class="btn sm primary" data-act="accept" data-id="${m.id}">办完了 <span class="kbd">A</span></button><button class="btn sm" data-act="reject" data-id="${m.id}">删掉 <span class="kbd">R</span></button>`;
    return `<div class="mc ${m.kind}${cur ? ' is-cur' : ''}${open ? ' is-open' : ''}" id="c-${m.id}" data-id="${m.id}" role="option" aria-selected="${cur}">
      <div class="mc-h"><i class="kd ${m.kind}"></i><b>${esc(m.title)}</b><small>${KIND[m.kind]}</small><button class="mc-why" data-act="toggle" data-id="${m.id}" title="${open ? '收起理由' : '看理由'}（Enter）" aria-expanded="${open}">${icon('down', 's')}</button></div>${back}${q}
      <p class="mc-r">${esc(m.reason)}</p><p class="mc-src">出自：${esc(m.source)} · ${where(b, m.pid)}</p>
      ${b.editing === m.id ? `<div class="mc-edit"><input class="field" id="edit-in" value="${esc(m.to)}" aria-label="改后的文字"><button class="btn sm primary" data-act="edit-ok" data-id="${m.id}">接受</button><button class="btn sm quiet" data-act="edit-no">取消</button></div>` : `<div class="mc-a">${acts}</div>`}</div>`;
  }
  function renderRail() {
    const b = B(), rail = $('#rail'), pend = pending(b), n = (k) => pend.filter((m) => m.kind === k).length;
    if (b.view) { const sc = $('#vlist')?.scrollTop; rail.innerHTML = verRailHTML(b); if (sc != null && $('#vlist')) $('#vlist').scrollTop = sc; return; }
    const tabs = `<div class="rtabs" id="rtabs" role="tablist">${[['marks', '批注', pend.length], ['chat', '对话'], ['toc', '目录']].map(([k, l, c]) => `<button class="rtab" role="tab" data-act="rtab" data-tab="${k}" aria-selected="${S.railTab === k}">${l}${c != null ? `<span class="n">${c}</span>` : ''}</button>`).join('')}<i class="tab-ink"></i><button class="icon-btn" data-act="rail" title="收起右栏（F9）">${icon('right', 's')}</button></div>`;
    let body = '';
    if (S.railTab === 'marks') {
      const items = railModel(b), rn = b.restored, lost = b.marks.filter((m) => m.state === 'lost');
      const rnote = rn ? `<div class="rnote"><div><b>已恢复到${vLabel(b, rn.to)}</b><span>${[rn.c.again && `${rn.c.again} 条要重新确认`, rn.c.rej && `${rn.c.rej} 条拒绝照旧`, rn.c.hand && `${rn.c.hand} 条所在的句子手改退掉了`, rn.c.fresh && `${rn.c.fresh} 条新批注留着`, rn.c.lost && `${rn.c.lost} 条位置待确认`].filter(Boolean).join(' · ') || '批注都照旧'}</span></div><button class="btn sm" data-act="ver-back">回到恢复之前</button><button class="icon-btn" data-act="rnote-x" title="知道了">${icon('close', 's')}</button></div>` : '';
      const lostHTML = lost.length ? `<div class="ch-sep">位置待确认 · ${lost.length} 条</div>` + lost.map((m) => `<div class="mc lost ${m.kind}"><div class="mc-h"><i class="kd ${m.kind}"></i><b>${esc(m.title)}</b><small>位置待确认</small></div><div class="mc-q plain">${esc(m.quote)}</div><p class="mc-r" style="display:block">这一版的稿子里找不到这几个字了。这一条先留在这里，不会丢。</p><div class="mc-a"><button class="btn sm" data-act="lost-drop" data-id="${m.id}">不要了</button></div></div>`).join('') : '';
      body = rnote + `<div class="rfilter">${[['all', '全部', null], ['sug', '建议', n('sug')], ['ann', '批注', n('ann')], ['note', '备注', n('note')]].map(([k, l, c]) => `<button class="chip" data-act="filter" data-k="${k}" aria-pressed="${b.filter === k}">${k !== 'all' ? `<i class="${k}"></i>` : ''}${l}${c != null ? ` ${c}` : ''}</button>`).join('')}</div>
        <div class="mlist" id="mlist" tabindex="0" role="listbox" aria-label="待处置的批注" aria-activedescendant="${b.cur ? 'c-' + b.cur : ''}">${items.length ? items.map((it) => it.sep ? `<div class="ch-sep">${esc(b.chTitle[it.sep])}</div>` : it.mark ? cardHTML(b, it.mark) : stackHTML(b, it)).join('') + lostHTML : lostHTML || `<div class="empty"><b>${pend.length ? '这一类没有了' : '都处置完了'}</b>${pend.length ? '换个类别看看。' : (b.review.status === 'idle' ? '还有十一篇没有审。去“审阅”开始。' : '这一稿没有待处置的批注。')}</div>`}</div>
        <div class="rfoot"><span><span class="kbd">↑</span><span class="kbd">↓</span> 走查</span><span><span class="kbd">A</span> 接受</span><span><span class="kbd">R</span> 拒绝</span><span><span class="kbd">↵</span> 理由</span></div>`;
    } else if (S.railTab === 'toc') {
      body = `<div class="toc" id="toc">${b.toc.map((c) => { const k = pend.filter((m) => b.paras[m.pid].ch === c.id).length; return `<button data-act="jump-ch" data-ch="${c.id}" class="${b.hasText[c.id] ? '' : 'omitted'}"><span class="no">${c.no}</span><span class="t">${esc(c.title)}</span><span class="m">${k ? k + ' 条' : ''}</span></button>`; }).join('')}</div>`;
    } else body = chatHTML(b, true);
    const sc = $('#mlist')?.scrollTop, hadFocus = document.activeElement?.id === 'mlist';
    rail.innerHTML = tabs + `<div class="rpanel">${body}</div><div class="drawer${b.preview ? ' open' : ''}" id="drawer">${b.preview ? previewHTML(b) : ''}</div>`;
    moveInk($('#rtabs'), '[aria-selected="true"]');
    if (sc != null && $('#mlist')) $('#mlist').scrollTop = sc;
    if (hadFocus) $('#mlist')?.focus({ preventScroll: true });
    if (S.railTab === 'chat') { const t = $('.thread', rail); t.scrollTop = t.scrollHeight; }
    if (S.railTab === 'toc') updatePlace();
    const tb = $('#tabs .tab'); if (tb) tb.title = `还有 ${pend.length} 条批注待处置`;
  }
  function stackHTML(b, it) {
    const key = it.stack, open = b.stacks.has(key), cur = b.cur === 's:' + key, kinds = [...new Set(it.marks.map((m) => m.kind))];
    return `<div class="stack${open ? ' open' : ''}${cur ? ' is-cur' : ''}" id="c-s:${key}" data-id="s:${key}"><button class="stack-h" data-act="stack" data-key="${key}" aria-expanded="${open}"><span class="dots">${kinds.map((k) => `<i class="kd ${k}"></i>`).join('')}</span><b>这一句有 ${it.marks.length} 条</b><span class="q">${esc(sentBounds(b, it.marks[0]).slice(0, 14))}…</span>${icon('down', 's')}</button>
      <ul class="stack-peek">${it.marks.slice(0, 3).map((m) => `<li>${esc(m.title)}</li>`).join('')}${it.marks.length > 3 ? `<li>还有 ${it.marks.length - 3} 条</li>` : ''}</ul>
      <div class="stack-b"><div>${it.marks.map((m) => cardHTML(b, m)).join('')}</div></div></div>`;
  }
  function setCur(id, o = {}) {
    const b = B(); b.cur = id; b.editing = null;
    $$('.is-cur', wsMs).forEach((el) => el.classList.remove('is-cur'));
    const card = id && document.getElementById('c-' + id); if (card) { card.classList.add('is-cur'); $('#mlist')?.setAttribute('aria-activedescendant', 'c-' + id); }
    $$('.mc', wsMs).forEach((c) => c.setAttribute('aria-selected', c === card));
    const spans = anchorSpans(id); spans.forEach((s) => s.classList.add('is-cur'));
    if (card && o.card !== false) { const l = $('#mlist'), top = card.offsetTop - l.offsetTop, h = (card.classList.contains('stack') ? $('.stack-h', card) : card).offsetHeight; if (top < l.scrollTop + 32) l.scrollTo({ top: top - 40, behavior: K() ? 'smooth' : 'auto' }); else if (top + h > l.scrollTop + l.clientHeight) l.scrollTo({ top: top + h - l.clientHeight + 12, behavior: K() ? 'smooth' : 'auto' }); }
    if (spans[0] && o.text !== false) { const sc = $('#scroller'), r = spans[0].getBoundingClientRect(), s = sc.getBoundingClientRect(); if (r.top < s.top + 60 || r.bottom > s.bottom - 80) { holdFollow(); placeAt = null; sc.scrollTo({ top: sc.scrollTop + r.top - s.top - sc.clientHeight * .35, behavior: K() ? 'smooth' : 'auto' }); } }
    drawLink();
  }
  function anchorSpans(id) {
    if (!id) return [];
    if (id.startsWith('s:')) { const b = B(), it = railModel(b).find((x) => x.stack === id.slice(2)); return it ? it.marks.flatMap((m) => anchorSpans(m.id)) : []; }
    return $$('.mk', $('#sheet')).filter((el) => el.dataset.m.split(' ').includes(id));
  }
  function drawLink() {
    const svg = $('#link'), b = S.route.bookId && B(), path = $('path', svg), dot = $('circle', svg);
    const hide = () => { svg.style.opacity = 0; };
    if (!b || !b.cur || b.view || S.railTab !== 'marks' || S.rail !== 'open' || S.focus || b.preview || b.rw || scrolling || S.route.page !== 'manuscript') return hide();
    const card = document.getElementById('c-' + b.cur), sp = anchorSpans(b.cur)[0]; if (!card || !sp) return hide();
    const o = wsMs.getBoundingClientRect(), k = o.width / wsMs.offsetWidth || 1, a = sp.getClientRects()[0], cEl = card.classList.contains('stack') ? $('.stack-h', card) : card, c = cEl.getBoundingClientRect(), s = $('#scroller').getBoundingClientRect(), l = $('#mlist').getBoundingClientRect();
    if (!a || a.bottom < s.top + 4 || a.top > s.bottom - 4 || c.top + 18 < l.top || c.top + 18 > l.bottom) return hide();
    const x1 = (a.right - o.left) / k - 1, y1 = (a.bottom - o.top) / k + 5, x2 = (c.left - o.left) / k, y2 = (c.top - o.top) / k + 19, mx = Math.min(x2 - 18, Math.max(x1 + 20, ($('#sheet').getBoundingClientRect().right - o.left) / k + 14));
    path.setAttribute('d', `M${x1} ${y1} L${mx - 14} ${y1} C${mx} ${y1} ${mx} ${y2} ${mx + 14} ${y2} L${x2} ${y2}`); dot.setAttribute('cx', x1); dot.setAttribute('cy', y1);
    const m = b.marks.find((x) => x.id === b.cur); svg.style.setProperty('--kc', m ? `var(--mark-${{ sug: 'suggestion', ann: 'annotation', note: 'note' }[m.kind]})` : 'var(--boundary-strong)'); svg.style.opacity = 1;
  }
  function decide(ids, op, edited, quietLabel) {
    if (leaveFn) { clearTimeout(leaveT); const f = leaveFn; leaveFn = null; f(); }
    const b = B(), ms = ids.map((id) => b.marks.find((m) => m.id === id)).filter((m) => m && m.state === 'pending'); if (!ms.length) return;
    const order = focusables(b), at = order.indexOf(b.cur), single = ms.length === 1; let skipped = 0; holdFollow();
    let label = quietLabel || (single ? `${op === 'accept' ? (ms[0].kind === 'sug' ? '接受' : ms[0].kind === 'ann' ? '标为已处理' : '办完') : (ms[0].kind === 'sug' ? '拒绝' : ms[0].kind === 'ann' ? '不处理' : '删掉')}「${ms[0].title}」` : `${op === 'accept' ? '接受' : '拒绝'} ${ms.length} 条`);
    const uid = pushUndo(b, label);
    ms.sort((x, y) => (x.pid === y.pid ? y.s - x.s : 0));
    for (const m of ms) {
      if (op === 'accept' && m.kind === 'sug' && b.paras[m.pid].text.slice(m.s, m.e) !== m.quote) { m.state = 'stale'; skipped++; continue; }   /* 原文已经不是它引的那几个字了：不写 */
      m.state = m.dec = op === 'accept' ? 'accepted' : 'rejected'; delete m.back; if (op === 'accept' && m.kind === 'sug') { m.wrote = edited ?? m.to; editText(b, m.pid, m.s, m.e, m.wrote); }
    }
    if (skipped) label += `，跳过 ${skipped} 条（原文已改，对不上）`;
    if (b.find.open) computeHits(b);
    b.editing = null; blinkSave(); toast('已' + label, { book: b.id, uid });
    if (S.route.page !== 'manuscript') { renderPage(); renderBar(); return; }
    if (b.find.open) { renderAllParas(); findCount(); } else [...new Set(ms.map((m) => m.pid))].forEach(renderPara); renderTrack();
    const nextId = () => { const now = focusables(b); let n = null; for (let i = at + 1; i < order.length && !n; i++) if (now.includes(order[i])) n = order[i]; for (let i = at - 1; i >= 0 && !n; i--) if (now.includes(order[i])) n = order[i]; return n || now[0] || null; };
    const card = single && document.getElementById('c-' + ms[0].id);
    const finish = () => { const keep = !ids.includes(b.cur) && focusables(b).includes(b.cur) ? b.cur : nextId(); b.cur = keep; renderRail(); setCur(keep); };
    if (card && K()) { card.style.setProperty('--h', card.offsetHeight + 'px'); card.classList.add('leaving'); $('#link').style.opacity = 0; leaveFn = finish; leaveT = setTimeout(() => { const f = leaveFn; leaveFn = null; f && f(); }, 320 * K()); } else finish();
  }

  /* ───────── 位置轨、滚动、所在位置 ───────── */
  function renderTrack() {
    const b = B(), sc = $('#scroller'), H = sc.scrollHeight, tin = $('#track-in'), o = $('#sheet').offsetTop;
    const y = (el, f = 0) => ((el.offsetTop + o + el.offsetHeight * f) / H * 100).toFixed(3) + '%';
    tin.innerHTML = b.toc.map((c) => `<i class="ch" style="top:${y(document.getElementById(c.id))}" data-ch="${c.id}"></i>`).join('') +
      (viewing(b) ? (b.view.cmp ? cmpRes(b).list.map((g) => `<i class="tk sug" style="top:${y(document.getElementById(g.pid), .5)}"></i>`) : []) : pending(b).map((m) => { const p = document.getElementById(m.pid); return `<i class="tk ${m.kind}" style="top:${y(p, m.s / Math.max(1, b.paras[m.pid].text.length))}"></i>`; })).join('') + '<i class="thumb" id="thumb"></i>';
    placeThumb();
  }
  function placeThumb() { const sc = $('#scroller'), t = $('#thumb'); if (!t) return; t.style.top = sc.scrollTop / sc.scrollHeight * 100 + '%'; t.style.height = sc.clientHeight / sc.scrollHeight * 100 + '%'; }
  let raf = 0, placeAt = null, scrolling = 0;   /* 开书后、读者自己滚动之前，字体或窗口变了就重新对准上次读到的那一段 */
  function replace() { if (!placeAt || S.route.page !== 'manuscript') return; const p = document.getElementById(placeAt), sc = $('#scroller'); if (p) sc.scrollTop = p.offsetTop - sc.clientHeight * .3; }
  function onScroll() {
    if (!scrolling) $('#link').style.opacity = 0; clearTimeout(scrolling); scrolling = setTimeout(() => { scrolling = 0; drawLink(); maybeFollow(); }, 200);
    if (raf) return; raf = requestAnimationFrame(() => { raf = 0; placeThumb(); updatePlace(); placeSelbar(); });
  }
  function curChapter() { const sc = $('#scroller'), y = sc.scrollTop + sc.clientHeight * .3, hs = $$('.chead', $('#sheet')); let cur = hs[0]; for (const h of hs) if (h.offsetTop <= y) cur = h; return cur; }
  function updatePlace() {
    if (S.route.page !== 'manuscript') { const p = $('#place'); if (p) p.textContent = ''; const td = $('#todo'); if (td && S.route.bookId) td.textContent = `${pending(B()).length} 条待处置`; return; }
    const b = B(), sc = $('#scroller'), h = curChapter(); if (!h || wsMs.dataset.book !== b.id) return;
    const p = $('#place'), td = $('#todo');
    $$('#toc button').forEach((x) => x.setAttribute('aria-current', x.dataset.ch === h.dataset.ch));
    if (!placeAt) { const y = sc.scrollTop + sc.clientHeight * .3; let lo = 0, hi = b.order.length - 1, hit = b.order[0]; while (lo <= hi) { const mid = (lo + hi) >> 1, el = document.getElementById(b.order[mid]); if (el.offsetTop <= y) { hit = b.order[mid]; lo = mid + 1; } else hi = mid - 1; } b.lastPid = hit; }
    if (p) p.textContent = `${b.chTitle[b.paras[b.lastPid].ch]} · 全书 ${readAt(b).pct}%`; if (td) td.textContent = `${pending(b).length} 条待处置`;
  }
  /* 切字号、章名样式、窗口尺寸时，保住眼前这一段的位置 */
  function keepPlace(fn) {
    if (S.route.page !== 'manuscript') return fn();
    const sc = $('#scroller'), b = B(), el = document.getElementById(b.lastPid), off = el ? el.getBoundingClientRect().top - sc.getBoundingClientRect().top : 0;
    fn(); if (el) { sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - off; } renderTrack(); drawLink();
  }
  function jumpTo(pid, quote, id) {
    const b = B(), el = document.getElementById(pid); if (!el) return; const sc = $('#scroller'); placeAt = null;
    sc.scrollTo({ top: el.offsetTop - sc.clientHeight * .3, behavior: K() ? 'smooth' : 'auto' });
    if (id) { S.railTab = 'marks'; renderRail(); setCur(id); return; }
    if (quote) { const s = b.paras[pid].text.indexOf(quote); if (s >= 0) { b.flash.push({ pid, s, e: s + quote.length, t: Date.now() }); renderPara(pid); } }
  }

  /* ───────── 选段浮条 ───────── */
  let sel = null;
  function readSelection() {
    const s = getSelection(); if (!s.rangeCount || s.isCollapsed) return null;
    const r = s.getRangeAt(0), p = (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement).closest('p.para'); if (!p || !$('#sheet').contains(p)) return null;
    const off = (node, o) => { if (!p.contains(node)) return p.textContent.length; const pre = document.createRange(); pre.selectNodeContents(p); pre.setEnd(node, o); return pre.toString().length; };   /* 三击选整段时，边界落在段落节点上，也要算得对 */
    const st = off(r.startContainer, r.startOffset), en = off(r.endContainer, r.endOffset); if (en <= st) return null;
    return { pid: p.dataset.pid, s: st, e: en, text: B().paras[p.dataset.pid].text.slice(st, en), range: r };
  }
  function showSelbar() {
    sel = readSelection(); $('.selbar')?.remove(); $('.menu')?.remove(); if (!sel || B().composing || B().view) return;
    app.insertAdjacentHTML('beforeend', `<div class="selbar" id="selbar" role="toolbar" aria-label="对选中的文字"><button data-act="sel-rewrite">${icon('pen', 's')}改这段</button><button data-act="sel-ask">${icon('chat', 's')}提问</button><span class="sep"></span><button class="sw" data-act="sel-hl" data-c="1" title="高亮"><i style="background:var(--hl-1)"></i></button><button class="sw" data-act="sel-hl" data-c="2" title="高亮"><i style="background:var(--hl-2)"></i></button><button class="sw" data-act="sel-hl" data-c="3" title="高亮"><i style="background:var(--hl-3)"></i></button><span class="sep"></span><button data-act="sel-note">${icon('note', 's')}备注</button></div>`);
    placeSelbar();
  }
  function placeSelbar() {
    const bar = $('#selbar'); if (!bar || !sel) return;
    const o = app.getBoundingClientRect(), k = o.width / app.offsetWidth || 1, rs = sel.range.getClientRects(), r = rs[0]; if (!r) return bar.remove();
    const s = $('#scroller').getBoundingClientRect(); if (r.bottom < s.top || r.top > s.bottom) { bar.style.visibility = 'hidden'; return; } bar.style.visibility = '';
    const line = [...rs].filter((x) => Math.abs(x.top - r.top) < 6 && x.width > 0), lx = Math.min(...line.map((x) => x.left)), rx = Math.max(...line.map((x) => x.right));
    const w = bar.offsetWidth, cx = ((lx + rx) / 2 - o.left) / k, lo = (s.left - o.left) / k + 8, left = Math.max(lo, Math.min(cx - w / 2, app.offsetWidth - w - 8));   /* 不伸到左栏底下：窗口窄、选的又靠左时，原来会被左栏盖住点不到 */
    let top = (r.top - o.top) / k - 46; const below = top < (s.top - o.top) / k + 4; if (below) top = (rs[rs.length - 1].bottom - o.top) / k + 10;
    bar.classList.toggle('below', below); bar.style.left = left + 'px'; bar.style.top = top + 'px'; bar.style.setProperty('--ax', Math.min(w - 14, Math.max(14, cx - left)) + 'px');
  }
  function menuAt(html, anchor) {
    $('.menu')?.remove(); app.insertAdjacentHTML('beforeend', `<div class="menu" id="menu">${html}</div>`); const m = $('#menu'), o = app.getBoundingClientRect(), k = o.width / app.offsetWidth || 1, a = anchor.getBoundingClientRect();
    m.style.left = Math.min(Math.max(8, (a.left - o.left) / k), app.offsetWidth - m.offsetWidth - 8) + 'px';
    const top = (a.bottom - o.top) / k + 8; m.style.top = (top + m.offsetHeight > app.offsetHeight - 8 ? (a.top - o.top) / k - m.offsetHeight - 8 : top) + 'px'; return m;
  }
  const PY = { 畦: 'qí', 椹: 'shèn', 蝥: 'máo', 秕: 'bǐ', 蜕: 'tuì', 攒: 'cuán' };
  const RW = [   /* 前两项是快捷选项；后三项要自己写出来 */
    { k: 'pinyin', label: '给生僻字加注音', test: /注音|拼音|读音/, re: /畦|椹|蝥|秕|蜕|攒/g, to: (ch, seen) => (seen.has(ch) ? ch : (seen.add(ch), `${ch}（${PY[ch]}）`)) },
    { k: 'yiti', label: '只改异体字', test: /异体/, re: /繋|馀|彿|偸|儍/g, to: (ch) => ({ 繋: '系', 馀: '余', 彿: '佛', 偸: '偷', 儍: '傻' }[ch]) },
    { k: 'quote', label: '引号改成现行的', test: /引号/, re: /『|』/g, to: (ch) => ({ '『': '“', '』': '”' }[ch]) },
    { k: 'char', label: '按本社体例统一用字', chip: true, test: /用字|体例|统一|著/, re: /著(?!作)|繋|馀|彿|偸|儍/g, to: (ch) => ({ 著: '着', 繋: '系', 馀: '余', 彿: '佛', 偸: '偷', 儍: '傻' }[ch]) },
    { k: 'punct', label: '把标点改成现行体例', chip: true, test: /标点|省略号/, re: /……。|『|』/g, to: (ch) => ({ '……。': '……', '『': '“', '』': '”' }[ch]) },
  ];
  function startRewrite() {
    const b = B(), s = sel; closeFloats(); getSelection().removeAllRanges(); closeRewrite();
    b.rw = { pid: s.pid, s: s.s, e: s.e, text: s.text, ask: '', draft: null, label: '', msg: '', showOrig: false };
    showRewrite(true); $('#rw-ask')?.focus({ preventScroll: true });
  }
  /* 把输入框里的要求和手改过的“改后”收回来，再生成、换页面都不丢 */
  function rwSync() { const r = S.route.bookId && B().rw; if (!r || wsMs.dataset.book !== S.route.bookId) return; const a = $('#rw-ask'), d = $('#rw-after'); if (a) r.ask = a.value; if (d) r.draft = d.innerText.replace(/\n/g, ''); }
  /* 草稿是照 r.text 这段原文写的，这一点不改（只有编辑点“改”重出一份时才换成现在的原文）。
     稿子里 [s,e) 现在还是不是这段话，每次现算：不是，就不能采用。
     lost：整篇文字被换掉以后（恢复旧版、撤销），这一段里已经找不到它对着的那段话。草稿照样留着，回到那一版又能用。 */
  const rwStale = (b) => { const r = b.rw; return !!r && (!!r.lost || b.paras[r.pid].text.slice(r.s, r.e) !== r.text); };
  function rwReanchor(b, oldText) {
    const r = b.rw; if (!r) return; const t = b.paras[r.pid].text; r.lost = false;
    if (t.slice(r.s, r.e) === r.text) return;
    let at = -1, best = Infinity; for (let i = r.text ? t.indexOf(r.text) : -1; i >= 0; i = t.indexOf(r.text, i + 1)) if (Math.abs(i - r.s) < best) { best = Math.abs(i - r.s); at = i; }
    if (at >= 0) { r.s = at; r.e = at + r.text.length; return; }                                   /* 原话还在，只是挪了地方 */
    const p = oldText != null ? mapRange(oldText, t, r.s, r.e) : null; if (p) [r.s, r.e] = p; else r.lost = true;   /* 原话变了：对得上位置就标“原文变过”，对不上就先挂着 */
  }
  /* 改稿删掉了原文里的哪些字：标到稿面上 */
  function rwDels(r) {
    if (r.draft == null) return []; const key = r.text + '\u0001' + r.draft;
    if (r._k !== key) { const { kind } = align(r.text, r.draft), runs = []; for (let i = 0; i < kind.length;) { if (kind[i] === 'same') { i++; continue; } let j = i; while (j < kind.length && kind[j] !== 'same') j++; runs.push([i, j]); i = j; } r._k = key; r._runs = runs; }
    return r._runs;
  }
  function rwRun(rule) {
    const b = B(), r = b.rw; rwSync(); const seen = new Set(); if (r.lost) return;
    if (!rule) { r.msg = '这个要求我现在还办不了。可以写“给生僻字加注音”，或“只改异体字，著先不动”。'; showRewrite(true); $('#rw-ask')?.focus({ preventScroll: true }); return; }
    r.text = b.paras[r.pid].text.slice(r.s, r.e);                                  /* 重出一份：照现在的原文 */
    const out = r.text.replace(new RegExp(rule.re.source, 'g'), (ch) => rule.to(ch, seen));
    r.label = rule.label; r.msg = out === r.text ? '按这个要求，选中的这段没有要改的地方。' : ''; r.draft = out === r.text ? null : out;
    showRewrite(true); (r.draft != null ? $('[data-act="rw-ok"]') : $('#rw-ask'))?.focus({ preventScroll: true });
  }
  function rwInner(b, r) {
    const d = r.draft != null ? diffHTML(r.text, r.draft) : null, stale = rwStale(b), off = r.lost ? 'disabled' : '';
    const msg = r.lost ? '这份改稿是照另一版的原文写的，现在这一版里找不到它对着的那段话。草稿先留着：回到那一版就能接着用；要在这一版里改，请放弃它，重新选一段。'
      : stale && d ? '这一段的原文刚才在别处改过了。这份改稿是照旧原文写的，不能直接采用；请点上面的“改”或常用改法，照现在的原文重改一遍。' : r.msg;
    return `<div class="rw-ask"><textarea class="field" id="rw-ask" rows="2" placeholder="写下想怎么改，回车开始" aria-label="想怎么改" ${off}>${esc(r.ask)}</textarea><button class="btn primary" data-act="rw-go" ${off}>改</button></div>
      <div class="rw-sugs"><span>常用：</span>${RW.filter((x) => x.chip).map((x) => `<button data-act="rw-quick" data-k="${x.k}" ${off}>${x.label}</button>`).join('')}</div>
      ${msg ? `<p class="rw-msg">${msg}</p>` : ''}
      <button class="rw-orig" data-act="rw-orig" aria-expanded="${!!r.showOrig}">${icon('right', 's')}<span>${r.showOrig ? '收起原文' : stale ? '看它对着的原文' : '看原文'}</span>${d && !stale ? '<small>删掉的字已经用删除线标在上面的稿子里</small>' : ''}</button>
      ${r.showOrig ? `<div class="blk rw-before">${d ? d.before : esc(r.text)}</div>` : ''}
      ${d ? `<h5><span>改后${r.label ? ` · ${r.label}` : ''} · ${d.n} 处改动</span><span>${r.lost ? '' : '可以直接在这里动笔'}</span></h5><div class="blk rw-after" id="rw-after" ${r.lost ? '' : 'contenteditable="plaintext-only"'} spellcheck="false" role="textbox" aria-label="改后的文字">${d.after}</div>` : ''}`;
  }
  const rwFoot = (b, r) => (r.draft != null ? `<button class="btn primary" data-act="rw-ok" ${rwStale(b) ? 'disabled' : ''}>采用</button><button class="btn" data-act="rw-no">放弃</button>` : '<button class="btn" data-act="rw-no">放弃</button>');
  const rwCard = (b, r) => `<header>${icon('pen', 's')}<b>改这段</b><span class="faint">${where(b, r.pid)}</span><button class="icon-btn" data-act="rw-no" title="放弃（Esc）">${icon('close', 's')}</button></header>${rwInner(b, r)}<footer>${rwFoot(b, r)}</footer>`;
  /* 稿子在别处被改了（在右栏接受一条、替换）：改写框开着的话，当场把“能不能采用”改过来，不等到点了才说 */
  function rwRepaint() { const b = S.route.bookId && B(), el = $('#rewrite'); if (!b || !b.rw || !el || b.view || wsMs.dataset.book !== b.id) return; const now = String(rwStale(b)); if (el.dataset.stale === now) return; rwSync(); el.dataset.stale = now; el.innerHTML = rwCard(b, b.rw); renderPara(b.rw.pid); }
  function showRewrite(reveal) {
    const b = B(), r = b.rw; if (!r || b.view) return;
    const inner = rwCard(b, r);
    const old = $('#rewrite'); if (old && old.previousElementSibling?.id === r.pid) old.innerHTML = inner;
    else { old?.remove(); document.getElementById(r.pid).insertAdjacentHTML('afterend', `<div class="rewrite" id="rewrite">${inner}</div>`); }
    $('#rewrite').dataset.stale = String(rwStale(b)); renderPara(r.pid); renderRail(); drawLink(); renderTrack();
    if (reveal) { const el = $('#rewrite'), sc = $('#scroller'), q = el.getBoundingClientRect(), o = sc.getBoundingClientRect(); let dy = 0;       /* 框顶一定要看得见；放得下的话整个框都露出来 */
      if (q.top < o.top + 16) dy = q.top - o.top - 16; else if (q.bottom > o.bottom - 16) dy = Math.min(q.bottom - o.bottom + 32, q.top - o.top - 16);
      if (dy) { holdFollow(); placeAt = null; sc.scrollTo({ top: sc.scrollTop + dy, behavior: reveal === 'now' || !K() ? 'auto' : 'smooth' }); } }
  }
  function closeRewrite() {
    const b = B(), r = b.rw; if (!r) return; b.rw = null; $('#rewrite')?.remove();
    renderPara(r.pid); renderRail(); renderTrack(); after(220, drawLink);
  }
  /* ───────── 稿次与版本：菜单、看旧版、比较、恢复、导入返稿 ───────── */
  const toMs = (fn) => (S.route.page === 'manuscript' ? fn() : openBook(S.route.bookId || S.lastBook, 'manuscript', fn));
  function verMenu(anchor) {
    const b = B(), cur = draftOf(b, b.draft), recent = b.versions.filter((v) => v.draft === b.draft).slice(-4).reverse();
    const m = menuAt(`<div class="vsave"><input class="field" id="ver-name" placeholder="起个名，比如：送作者前" aria-label="版本的名字" maxlength="20"><button class="btn sm primary" data-act="ver-save">存为版本</button></div>
      <h4>${cur.name}最近的版本</h4>${recent.map((v) => `<button class="it" data-act="ver-view" data-id="${v.id}"><span>${esc(vName(v))}${v === finalOf(b) ? ' ' + pill('done', '发稿版本') : ''}</span><small>${v.at}</small></button>`).join('')}
      <button class="it" data-act="ver-all"><span>全部版本</span><small>${b.versions.length} 个${b.drafts.length > 1 ? '，含旧稿次' : ''}</small></button>
      <hr><button class="it" data-act="ver-import"><span>导入返稿</span><small>作者改回来的稿子，成为下一稿</small></button>`, anchor);
    m.classList.add('vmenu'); $('#ver-name', m).focus();
  }
  /* 进入“看旧版”：右栏临时换成版本清单，稿面只读。原来的右栏、位置、查找都记下，回到现在时还原 */
  function enterView(sel = 'now') {
    const b = B();
    if (!b.view) { rwSync(); b.view = { sel, picks: new Set(), cmp: null, res: null, k: -1, open: new Set(), prev: { rail: S.rail, tab: S.railTab, focus: S.focus, scroll: $('#scroller').scrollTop, list: $('#mlist')?.scrollTop ?? null, find: b.find.open } }; b.find.open = false; b.find.hits = []; b.preview = null; b.editing = null; S.focus = false; S.rail = 'open'; closeFloats(); getSelection().removeAllRanges(); $('#rewrite')?.remove(); renderFindbar(); applyChrome(); renderBar(); }
    else { b.view.sel = sel; b.view.cmp = null; b.view.res = null; }
    paintView();
  }
  function paintView() { keepPlace(() => { renderViewbar(); renderAllParas(); }); renderRail(); $('#link').style.opacity = 0; }
  function exitView() {
    const b = B(), v = b.view; if (!v) return; b.view = null; S.rail = v.prev.rail; S.railTab = v.prev.tab; S.focus = v.prev.focus; holdFollow();
    if (v.prev.find) { b.find.open = true; computeHits(b); } applyChrome(); renderBar(); renderViewbar(); renderFindbar(); renderAllParas(); renderRail();
    placeAt = null; $('#scroller').scrollTop = v.prev.scroll; if (v.prev.list != null && $('#mlist')) $('#mlist').scrollTop = v.prev.list;
    if (b.rw) showRewrite(); renderTrack(); onScroll(); if (b.cur) setCur(b.cur, { text: false, card: false });
  }
  function renderViewbar() {
    const b = B(), el = $('#viewbar'), v = b.view; el.classList.toggle('open', !!v); if (!v) { el.innerHTML = ''; return; }
    const exit = `<button class="btn sm" data-act="ver-exit">回到现在 <span class="kbd">Esc</span></button>`;
    if (v.cmp) { const r = cmpRes(b); el.innerHTML = `<div class="vb-t"><b>在比：${vLabel(b, v.cmp[0])} → ${vLabel(b, v.cmp[1])}</b><span>${r.n ? `改了 ${r.n} 处，涉及 ${r.chs} 篇。红的是去掉的，绿的是加上的。` : '这两版的文字一模一样。'}</span></div><span class="sp"></span>${r.n ? `<button class="icon-btn" data-act="ver-cmp-step" data-d="-1" title="上一处">${icon('up', 's')}</button><button class="icon-btn" data-act="ver-cmp-step" data-d="1" title="下一处">${icon('down', 's')}</button>` : ''}<button class="btn sm" data-act="ver-cmp-exit">不比了</button>${exit}`; return; }
    if (v.sel === 'now') { el.innerHTML = `<div class="vb-t"><b>全部版本</b><span>在右边点一版，看那时的稿子；勾两版可以比较。</span></div><span class="sp"></span>${exit}`; return; }
    const x = ver(b, v.sel), old = x.draft !== b.draft;
    el.innerHTML = `<div class="vb-t"><b>正在看：${esc(vFull(b, x))}</b><span>${x.at} · 只读${old ? ' · 旧稿次只能看和比较' : ''}</span></div><span class="sp"></span><button class="btn sm" data-act="ver-cmp-now">和现在比较</button>${old ? '' : '<button class="btn sm primary" data-act="ver-restore">恢复到这一版</button>'}${exit}`;
  }
  /* 两段文字合成一段：去掉的标红，加上的标绿。k0 是这一处在全书里排第几 */
  function mergeDiff(a, z, k0) {
    const { kind, newKind } = align(a, z), groups = []; let i = 0, j = 0, html = '', g = null;
    const close = () => { if (!g) return; g.post = z.slice(j, j + 8); html += `<span class="chg" data-k="${k0 + groups.length}">${g.del ? `<del>${esc(g.del)}</del>` : ''}${g.ins ? `<ins>${esc(g.ins)}</ins>` : ''}</span>`; groups.push(g); g = null; };
    while (i < a.length || j < z.length) {
      const da = i < a.length && kind[i] !== 'same', dz = j < z.length && newKind[j] !== 'same';
      if (da || dz) { g = g || { del: '', ins: '', pre: z.slice(Math.max(0, j - 8), j) }; if (da) g.del += a[i++]; else g.ins += z[j++]; }
      else { close(); html += esc(z[j] ?? ''); i++; j++; }
    }
    close(); return { html, groups };
  }
  function cmpRes(b) {
    const v = b.view; if (v.res) return v.res; const [x, y] = v.cmp, res = { by: {}, list: [], n: 0, chs: 0 }, chs = new Set();
    for (const pid of b.order) { const a = verText(b, x, pid), z = verText(b, y, pid); if (a === z) continue; const d = mergeDiff(a, z, res.list.length); res.by[pid] = d.html; for (const g of d.groups) res.list.push({ pid, ...g }); chs.add(b.paras[pid].ch); }
    res.n = res.list.length; res.chs = chs.size; return (v.res = res);
  }
  function startCompare(x, y) {
    const b = B(), ord = (id) => (id === 'now' ? 1e9 : b.versions.indexOf(ver(b, id))); if (ord(x) > ord(y)) [x, y] = [y, x];
    b.view.cmp = [x, y]; b.view.res = null; b.view.k = -1; paintView(); if (cmpRes(b).n) cmpGo(0);
  }
  function cmpGo(k) {
    const b = B(), r = cmpRes(b); if (!r.n) return; k = (k + r.n) % r.n; b.view.k = k;
    $$('#sheet .chg.cur').forEach((x) => x.classList.remove('cur')); const el = $(`#sheet .chg[data-k="${k}"]`);
    if (el) { el.classList.add('cur'); const sc = $('#scroller'), q = el.getBoundingClientRect(), o = sc.getBoundingClientRect(); if (q.top < o.top + 60 || q.bottom > o.bottom - 60) { placeAt = null; sc.scrollTo({ top: sc.scrollTop + q.top - o.top - sc.clientHeight * .35, behavior: K() ? 'smooth' : 'auto' }); } }
    $$('#vlist .cg').forEach((x, i) => x.setAttribute('aria-current', i === k)); $('#vlist .cg[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }
  function verRailHTML(b) {
    const v = b.view;
    if (v.cmp) {
      const r = cmpRes(b); let ch = null;
      const rows = r.list.map((g, k) => { const cid = b.paras[g.pid].ch; let h = ''; if (cid !== ch) { ch = cid; h = `<div class="ch-sep">${esc(b.chTitle[cid])} · ${r.list.filter((x) => b.paras[x.pid].ch === cid).length} 处</div>`; } return h + `<button class="cg" data-act="ver-cmp-go" data-k="${k}" aria-current="${k === v.k}"><span class="ctx">…${esc(g.pre)}${g.del ? `<del>${esc(g.del)}</del>` : ''}${g.ins ? `<ins>${esc(g.ins)}</ins>` : ''}${esc(g.post)}…</span><small>第 ${+g.pid.slice(-4)} 段</small></button>`; }).join('');
      return `<div class="rtabs vhead"><button class="lk" data-act="ver-cmp-exit">${icon('right', 's')}版本清单</button><b>改了哪里</b><button class="icon-btn" data-act="ver-exit" title="回到现在（Esc）">${icon('close', 's')}</button></div><div class="rpanel"><div class="vlist" id="vlist">${rows || '<div class="empty"><b>一模一样</b>这两版的文字没有出入。</div>'}</div></div>`;
    }
    const row = (id, title, sub, extra = '') => `<div class="vrow" role="button" tabindex="0" data-act="ver-view" data-id="${id}" aria-current="${v.sel === id}"><input type="checkbox" data-act="ver-pick" data-id="${id}" ${v.picks.has(id) ? 'checked' : ''} aria-label="勾上，用来比较" title="勾两版来比较"><div><b>${title}</b><small>${sub}</small></div>${extra}</div>`;
    const groups = [...b.drafts].reverse().map((d) => {
      const vs = b.versions.filter((x) => x.draft === d.id).reverse(), shown = vs.filter((x) => x.kind !== 'auto' || x.final), autos = vs.filter((x) => x.kind === 'auto' && !x.final), open = v.open.has(d.id) || autos.some((x) => x.id === v.sel || v.picks.has(x.id));
      return `<div class="ch-sep">${d.name}${d.id === b.draft ? '（现在这一稿）' : '（只读）'} · ${d.note}</div>${shown.map((x) => row(x.id, esc(vName(x)), x.at, !x.final ? '' : x === finalOf(b) ? pill('done', '发稿版本') : pill('idle', '更早的发稿版本'))).join('')}${autos.length ? `<button class="vfold" data-act="ver-auto" data-d="${d.id}" aria-expanded="${open}">${icon('right', 's')}<span>自动留的 ${autos.length} 个</span><small>批量接受、全部替换、导出、恢复之前各留一版</small></button>${open ? autos.map((x) => row(x.id, esc(x.why), x.at)).join('') : ''}` : ''}`;
    }).join('');
    const two = v.picks.size === 2;
    return `<div class="rtabs vhead"><b>全部版本</b><button class="icon-btn" data-act="ver-exit" title="回到现在（Esc）">${icon('close', 's')}</button></div><div class="rpanel"><div class="vlist" id="vlist">${row('now', '现在的稿子', `${draftOf(b, b.draft).name} · 自动保存着`)}${groups}</div><div class="rfoot vfoot"><span>${two ? '' : v.picks.size ? '再勾一版' : '勾两版可以比较'}</span><button class="btn sm ${two ? 'primary' : ''}" data-act="ver-cmp" ${two ? '' : 'disabled'}>比较勾上的两版</button></div></div>`;
  }
  /* 现在的 [s,e) 这几个字，在另一版的同一段里落在哪儿；对不上就是 null */
  function mapRange(a, z, s, e) { if (a === z) return [s, e]; if (e <= s) return null; const { map } = align(a, z), js = []; for (let i = s; i < e; i++) js.push(map[i]); return js.every((x, k) => x >= 0 && x === js[0] + k) ? [js[0], js[0] + (e - s)] : null; }
  /* 恢复到某一版以后，每条批注该是什么状态。只算，不动现在的稿子。
     规矩：文字回到那一版；编辑做过的决定不回退，逐条对照恢复后的稿面——
     接受过、字已退回的：回到待处置，标“接受过，已退回”；拒绝过的：仍是拒绝；所在句子手改过、手改退掉的：回到待处置；
     没动过的：不变；那一版之后才有的：留着，找不到原文的标“位置待确认”。 */
  function reconcile(b, snap) {
    const inV = new Map(snap.m.filter((x) => x.state !== 'late').map((x) => [x.id, x])), c = { text: 0, again: 0, rej: 0, hand: 0, fresh: 0, lost: 0 }, marks = [];
    for (const pid of b.order) if (b.paras[pid].text !== snap.t[pid]) c.text++;
    for (const m0 of b.marks) {
      const m = { ...m0 }, was = m0.state, v = inV.get(m.id), txt = snap.t[m.pid]; delete m.back; delete m.backV;
      const fixed = m.dec === 'rejected' || (m.kind !== 'sug' && m.dec === 'accepted');        /* 不动字的决定，照旧 */
      const pos = v ? [v.s, v.e] : mapRange(b.paras[m.pid].text, txt, m.s, m.e);
      if (!pos) { if (was === 'late') m.gone = true; else if (!fixed && was !== 'stale') { m.state = 'lost'; c.lost++; } marks.push(m); continue; }
      [m.s, m.e] = pos; const at = txt.slice(m.s, m.e), q = v ? v.quote : m.quote;
      if (was === 'late') { m.gone = at !== q; marks.push(m); continue; }
      if (m.kind === 'sug' && at !== q && at === (m.wrote ?? m.to)) m.state = 'accepted';
      else if (at === q) {
        m.quote = q;
        if (fixed) m.state = m.dec;
        else if (m.kind === 'sug' && m.dec === 'accepted') { m.state = 'pending'; m.back = 'accepted'; }
        else if (was === 'stale' || (m.kind === 'sug' && was === 'accepted')) { m.state = 'pending'; m.back = 'hand'; }
        else m.state = was === 'lost' ? 'pending' : was;
      } else if (!fixed) m.state = 'stale';
      if (m.back === 'accepted') c.again++; if (m.back === 'hand') c.hand++;
      if (m.state === 'rejected' && m.dec === 'rejected' && (!v || v.state === 'pending')) c.rej++;
      if (!v && m.state === 'pending' && !m.back) c.fresh++;
      marks.push(m);
    }
    const hls = b.hls.map((h) => { const p = mapRange(b.paras[h.pid].text, snap.t[h.pid], h.s, h.e); return p && { ...h, s: p[0], e: p[1] }; }).filter(Boolean);
    const rw = b.rw ? mapRange(b.paras[b.rw.pid].text, snap.t[b.rw.pid], b.rw.s, b.rw.e) : null;
    return { c, marks, hls, rw };
  }
  function restoreDialog(vid) {
    const b = B(), v = ver(b, vid), c = reconcile(b, v.snap).c, li = [];
    li.push(c.text ? `文字回到那一版：有 ${c.text} 段和现在不一样。` : '文字和现在一样，不用动。');
    if (c.again) li.push(`<b>${c.again} 条</b>你接受过的建议，字会退回去，要重新确认。`);
    if (c.rej) li.push(`${c.rej} 条你拒绝过的，仍然是拒绝。`);
    if (c.hand) li.push(`${c.hand} 条批注所在的句子你手改过。手改会退掉，这几条回到待处置。`);
    if (c.fresh) li.push(`${c.fresh} 条后来才有的批注留着。`);
    if (c.lost) li.push(`${c.lost} 条批注在那一版里找不到原文，标“位置待确认”。`);
    if (b.rw) { const r = b.rw, t = v.snap.t[r.pid]; li.push(t.slice(r.s, r.e) === r.text || (r.text && t.includes(r.text)) ? '改到一半的那段草稿留着，到那一版照样能用。' : mapRange(b.paras[r.pid].text, t, r.s, r.e) ? '改到一半的那段草稿留着；那一版里这段原文不一样，要照那一版重改一遍才能采用。' : '改到一半的那段草稿留着，但那一版里找不到它对着的那段话，暂时不能采用；回到恢复之前就能接着用。'); }
    dialog(`<header><h2>恢复到${vLabel(b, vid)}？</h2><p>${draftOf(b, v.draft).name} · ${v.at}</p></header>
      <div class="dlg-b"><p>现在的样子会先存成一版，随时可以回来。</p><ul class="plainlist">${li.map((x) => `<li>${x}</li>`).join('')}</ul><p class="faint">对话不受影响，只添一行记录。</p></div>
      <footer><button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="ver-restore-ok" data-id="${vid}">恢复到这一版</button></footer>`);
  }
  function doRestore(vid) {
    const b = B(), v = ver(b, vid); closeDialog(); if (b.view) exitView();
    const pre = saveVersion(b, { why: '恢复之前' }).v, res = reconcile(b, v.snap), uid = pushUndo(b, `恢复到${vLabel(b, vid)}`);
    const rwOld = b.rw && b.paras[b.rw.pid].text; for (const pid of b.order) b.paras[pid].text = v.snap.t[pid]; rwReanchor(b, rwOld);
    b.marks = res.marks; for (const m of b.marks) if (m.back) m.backV = pre.id; sortMarks(b); b.hls = res.hls; b.flash = []; b.editing = null; b.cur = null; b.filter = 'all';
    b.restored = { pre: pre.id, to: v.id, c: res.c };
    b.chat.push({ from: 'sys', text: `稿件恢复到了${vLabel(b, vid)}那一版。恢复之前的样子也存着。对话记录没有动。` });
    S.railTab = 'marks'; S.rail = 'open'; applyChrome(); renderBar(); renderAllParas(); renderRail(); renderTrack(); refreshFind(b); if (b.rw) showRewrite(); blinkSave(); holdFollow();
    const first = b.marks.find((m) => m.back && m.state === 'pending'); if (first) { const key = sentOf(b, first); if (railModel(b).some((x) => x.stack === key)) { b.stacks.add(key); renderRail(); } setCur(first.id); } $('#mlist')?.focus({ preventScroll: true });
    const c = res.c, bits = [c.again && `${c.again} 条要重新确认`, c.rej && `${c.rej} 条拒绝照旧`, c.fresh && `${c.fresh} 条新批注留着`].filter(Boolean);
    syncUndo(); toast(`已恢复到${vLabel(b, vid)}${bits.length ? '。' + bits.join('，') : ''}`, { book: b.id, uid });
  }
  /* 样稿里的返稿：校注者照着本社体例改了几处。从现在的稿子里现找，所以和稿面对得上 */
  function retPlan(b) {
    const occ = []; for (const pid of b.order) for (const v of D.VARIANTS) { const t = b.paras[pid].text; for (const m of t.matchAll(new RegExp(v.re.source, 'g'))) occ.push({ pid, s: m.index, e: m.index + m[0].length, from: m[0], to: v.to }); }
    const n = occ.length; return [...new Set([Math.floor(n * .2), Math.floor(n * .45), Math.floor(n * .7), n - 1])].filter((i) => i >= 0 && i < n).map((i) => occ[i]);
  }
  function importDialog() {
    const b = B(); if (['running', 'quota'].includes(b.review.status)) return toast('全面审阅还没有做完。等它审完，再导入返稿');
    const plan = retPlan(b), cur = draftOf(b, b.draft), next = DRAFT_NAMES[b.drafts.length], chs = new Set(plan.map((x) => b.paras[x.pid].ch));
    const mine = plan.filter((x) => b.marks.some((m) => ['pending', 'late'].includes(m.state) && m.pid === x.pid && m.s === x.s && m.to === x.to)).length;
    dialog(`<header><h2>导入返稿</h2><p>《${esc(b.title)}》· 现在是${cur.name}</p></header>
      <div class="dlg-b">
        <div class="filerow">${icon('note', 's')}<div><b>《${esc(b.title)}》${next}.docx</b><small>校注者今天发回</small></div></div>
        <p>${plan.length ? `和${cur.name}比，改了 <b>${plan.length} 处</b>，涉及 ${chs.size} 篇。章节没有变，不用重新确认。` : `和${cur.name}比，文字没有出入。`}</p>
        ${plan.length ? `<div class="difflist">${plan.map((x) => { const t = b.paras[x.pid].text; return `<div><span class="ctx">…${esc(t.slice(Math.max(0, x.s - 8), x.s))}<del>${esc(x.from)}</del><ins>${esc(x.to)}</ins>${esc(t.slice(x.e, x.e + 8))}…</span><small>${where(b, x.pid)}</small></div>`; }).join('')}</div>` : ''}
        <ul class="plainlist"><li>导入以后它成为“${next}”。${cur.name}整份留着，只读，随时可以在“版本”里打开看、拿来比较。</li><li>你做过的处置都带到新稿里${mine ? `；其中 ${mine} 条建议校注者已经照改，随之结清` : ''}。</li><li><b>这一步不能撤销。</b>撤销记录从新稿重新开始；${cur.name}留着可以看、可以比，但回不到“还没导入”的时候。</li></ul>
      </div>
      <footer><button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="ver-import-ok">导入，成为${next}</button></footer>`);
    dialog.plan = plan;
  }
  function doImport() {
    const b = B(), plan = dialog.plan, cur = draftOf(b, b.draft), next = DRAFT_NAMES[b.drafts.length]; closeDialog(); if (b.view) exitView();
    saveVersion(b, { name: '最后的样子', kind: 'sys' });                                 /* 旧稿次整份留着 */
    b.drafts.push({ id: 'd' + (b.drafts.length + 1), name: next, note: '今天导入 · 校注者返回' }); b.draft = b.drafts[b.drafts.length - 1].id; b.meta.rev = next;
    b.returns = plan.map((x, i) => { const t = b.paras[x.pid].text, pre = esc(t.slice(Math.max(0, x.s - 6), x.s)), post = esc(t.slice(x.e, x.e + 6)), m = b.marks.find((k) => k.pid === x.pid && k.s === x.s && k.to === x.to), rej = m && m.state === 'rejected';
      return { id: 'y' + i, ch: b.chTitle[b.paras[x.pid].ch], pid: x.pid, before: `${pre}<del>${esc(x.from)}</del>${post}`, after: `${pre}<ins>${esc(x.to)}</ins>${post}`, reply: '照本社体例改了。', old: rej ? `你在${cur.name}里拒绝过这条建议。校注者还是改了。` : m ? `你在${cur.name}里提过这条建议，当时还没有处置。` : '你没有提过这一处。', state: 'unchecked', kind: rej ? 'conflict' : 'ok' }; });
    for (const x of [...plan].sort((p, q) => (p.pid === q.pid ? q.s - p.s : 0))) editText(b, x.pid, x.s, x.e, x.to);
    let settled = 0; for (const m of b.marks) if (['pending', 'late'].includes(m.state) && m.kind === 'sug' && b.paras[m.pid].text.slice(m.s, m.e) === m.to) { m.state = 'accepted'; m.by = 'author'; delete m.back; settled++; }
    b.undo = []; b.restored = null; b.cur = null; b.review.changed = new Set(plan.map((x) => chNo(b, b.paras[x.pid].ch)));
    saveVersion(b, { name: '导入时', kind: 'sys' });
    b.chat.push({ from: 'sys', text: `导入了${next}，校注者改了 ${plan.length} 处。${cur.name}留着，只读。` });
    renderNav(); renderBar(); renderStatus(); syncUndo();
    if (S.route.page === 'manuscript') { $('.book-title p').textContent = `${b.author} · ${next}`; renderAllParas(); renderRail(); renderTrack(); refreshFind(b); if (b.rw) showRewrite(); } else renderPage();
    blinkSave(); toast(`${next}导入好了，改了 ${plan.length} 处${settled ? `，${settled} 条建议随之结清` : ''}。${cur.name}留着，在“版本”里随时能打开`);
  }
  function finalDialog() {
    const b = B(), same = b.versions.find((v) => v.draft === b.draft && v.sig === sigOf(b)), vs = b.versions.filter((v) => v.draft === b.draft && v !== same).reverse().slice(0, 4);
    dialog(`<header><h2>定发稿版本</h2><p>《${esc(b.title)}》${b.meta.rev}</p></header>
      <div class="dlg-b">
        <div class="frow"><span class="l">用哪一版</span><div class="opts" data-group="fv"><div class="opt" role="radio" tabindex="0" aria-checked="true" data-act="opt" data-v="now"><i class="rd"></i><div><b>现在的样子</b><small>${same ? `和“${esc(vName(same))}”那一版一样` : '先存成一版'}</small></div></div>${vs.map((v) => `<div class="opt" role="radio" tabindex="0" aria-checked="false" data-act="opt" data-v="${v.id}"><i class="rd"></i><div><b>${esc(vName(v))}</b><small>${v.at}</small></div></div>`).join('')}</div></div>
        <ul class="plainlist"><li>只是记下“发稿用的是这一版”，不发送、不发布任何东西。</li><li>锁住的只是这一版。稿子可以接着改，改了会标“发稿后有修改”。</li><li>以后可以再定新的发稿版本，旧的留着。</li></ul>
      </div>
      <footer><button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="dv-final-ok">定为发稿版本</button></footer>`);
  }

  /* ───────── 查找替换 ───────── */
  function computeHits(b) { const f = b.find; f.hits = []; if (f.q) for (const pid of b.order) { const t = b.paras[pid].text; let i = -1; while ((i = t.indexOf(f.q, i + 1)) >= 0) f.hits.push({ pid, s: i, e: i + f.q.length }); } f.idx = Math.min(f.idx, Math.max(0, f.hits.length - 1)); }
  function renderFindbar() {
    const b = B(), f = b.find, fb = $('#findbar'); fb.classList.toggle('open', f.open);
    fb.innerHTML = `<input class="field" id="find-q" placeholder="查找" value="${esc(f.q)}" aria-label="查找"><input class="field" id="find-to" placeholder="替换为" value="${esc(f.to)}" aria-label="替换为"><span class="cnt" id="find-cnt"></span>
      <button class="icon-btn" data-act="find-prev" title="上一处（Shift+Enter）">${icon('up', 's')}</button><button class="icon-btn" data-act="find-next" title="下一处（Enter）">${icon('down', 's')}</button>
      <button class="btn sm" data-act="find-preview" id="find-pv">预览全部替换</button><span class="sp"></span><button class="icon-btn" data-act="find-close" title="关闭（Esc）">${icon('close', 's')}</button>`;
    findCount();
  }
  function refreshFind(b) { if (!b.find.open) return; computeHits(b); if (S.route.page === 'manuscript' && wsMs.dataset.book === b.id) { renderAllParas(); findCount(); } }
  function findCount() { const f = B().find, c = $('#find-cnt'); if (!c) return; c.textContent = !f.q ? '' : f.hits.length ? `第 ${f.idx + 1} / ${f.hits.length} 处` : '没有找到'; $('#find-pv').disabled = !(f.q && f.to && f.hits.length) || f.q === f.to; }
  function findGo(d) { const b = B(), f = b.find; if (!f.hits.length) return; placeAt = null; f.idx = (f.idx + d + f.hits.length) % f.hits.length; renderAllParas(); findCount(); const h = f.hits[f.idx], el = document.getElementById(h.pid), sc = $('#scroller'), sp = $('.hit.cur', el), r = (sp || el).getBoundingClientRect(), o = sc.getBoundingClientRect(); if (r.top < o.top + 60 || r.bottom > o.bottom - 60) sc.scrollTo({ top: sc.scrollTop + r.top - o.top - sc.clientHeight * .35, behavior: K() ? 'smooth' : 'auto' }); }
  function openPreview() {
    const b = B(), f = b.find;
    b.preview = { q: f.q, to: f.to, items: f.hits.map((h, i) => { const t = b.paras[h.pid].text, flag = f.q === '著' && t[h.e] === '作'; return { i, ...h, pre: t.slice(Math.max(0, h.s - 9), h.s), post: t.slice(h.e, h.e + 9), on: flag ? null : true, flag }; }) };
    if (S.rail !== 'open') { S.rail = 'open'; applyChrome(); renderBar(); } renderRail(); drawLink();
  }
  function previewHTML(b) {
    const p = b.preview, on = p.items.filter((x) => x.on).length, und = p.items.filter((x) => x.on === null).length;
    return `<header><b>把“${esc(p.q)}”换成“${esc(p.to)}”</b><button class="icon-btn" data-act="pv-close" title="关闭">${icon('close', 's')}</button></header>
      <div class="list">${[...p.items].sort((x, y) => (y.on === null) - (x.on === null) || x.i - y.i).map((x) => `<div class="rp${x.flag ? ' flag' : ''}${x.on === false ? ' off' : ''}" data-act="pv-jump" data-i="${x.i}">${x.flag ? '<span></span>' : `<input type="checkbox" ${x.on ? 'checked' : ''} data-act="pv-check" data-i="${x.i}" aria-label="换这一处">`}<div><div class="ctx">…${esc(x.pre)}<del>${esc(p.q)}</del><ins>${esc(p.to)}</ins>${esc(x.post)}…</div><div class="where">${where(b, x.pid)}</div></div>${x.flag ? `<div class="ask">▲ 这里是“著作”，多半不该换。${x.on === null ? `<button class="btn sm" data-act="pv-set" data-i="${x.i}" data-v="0">不换</button><button class="btn sm" data-act="pv-set" data-i="${x.i}" data-v="1">也换</button>` : `<b>${x.on ? '也换' : '不换'}</b><button class="btn sm quiet" data-act="pv-set" data-i="${x.i}" data-v="">重选</button>`}</div>` : ''}</div>`).join('')}</div>
      <footer><small>${und ? `还有 ${und} 处要你定` : `共 ${p.items.length} 处，换 ${on} 处`}</small><button class="btn" data-act="pv-close">取消</button><button class="btn primary" data-act="pv-apply" ${und || !on ? 'disabled' : ''}>替换 ${on} 处</button></footer>`;
  }
  function applyPreview() {
    const b = B(), p = b.preview, items = p.items.filter((x) => x.on); saveVersion(b, { why: '全部替换之前' }); const uid = pushUndo(b, `把“${p.q}”换成“${p.to}”，${items.length} 处`);
    let skip = 0; for (const x of [...items].sort((a, z) => (a.pid === z.pid ? z.s - a.s : 0))) { if (b.paras[x.pid].text.slice(x.s, x.e) !== p.q) { skip++; continue; } editText(b, x.pid, x.s, x.e, p.to); }
    for (const m of b.marks) if (m.state === 'pending' && m.kind === 'sug' && b.paras[m.pid].text.slice(m.s, m.e) === m.to) m.state = 'accepted';
    for (const m of b.marks) if (m.state === 'late' && m.kind === 'sug' && b.paras[m.pid].text.slice(m.s, m.e) === m.to) m.state = 'accepted';
    b.preview = null; computeHits(b); renderAllParas(); renderRail(); renderTrack(); findCount(); blinkSave(); toast(`已替换 ${items.length - skip} 处${skip ? `，${skip} 处原文已经变了，没有换` : ''}`, { book: b.id, uid });
  }

  /* ───────── 对话与专项 ───────── */
  const jobHTML = (b, j) => (j.state === 'writing' ? `<div class="order job"><h4>在写“${esc(j.title)}”${pill('running', '在写')}</h4><div class="acts"><button class="btn sm" data-act="doc-stop" data-id="${j.doc}">停下</button></div></div>` : j.state === 'done' ? ((x) => `<div class="order job"><h4>已存至文档</h4><p>${esc(j.title)} · 第 ${j.n} 版</p><div class="acts"><button class="btn sm primary" data-act="doc-open" data-id="${j.doc}" data-n="${j.n}">打开第 ${j.n} 版</button>${x && x.vers.length > j.n ? `<button class="btn sm quiet" data-act="doc-open" data-id="${j.doc}">看最新的第 ${x.vers.length} 版</button>` : ''}</div></div>`)(b.docs.find((r) => r.id === j.doc)) : `<div class="order job"><p class="muted">“${esc(j.title)}”写到一半停下了，没有存成版本。</p></div>`);
  function chatHTML(b, inRail, doc) {
    const list = doc ? b.chat.filter((m) => m.doc === doc.id) : b.chat, ref = (m) => (m.job?.doc || m.doc ? ` data-ref="${m.job?.doc || m.doc}"${m.job?.n ? ` data-n="${m.job.n}"` : ''}` : ''), tag = (m) => (!doc && m.doc ? `<div class="about">在“${esc(b.docs.find((r) => r.id === m.doc)?.title || '')}”里说的</div>` : '');
    const msgs = list.map((m, i) => m.from === 'sys' ? `<div class="msg sys">${esc(m.text)}</div>` : m.from === 'me' ? `<div class="msg me"${ref(m)}>${tag(m)}${m.quote ? `<div class="quote" data-act="jump" data-pid="${m.quote.pid}" data-q="${esc(m.quote.text.slice(0, 40))}" title="回到原文">${esc(m.quote.text)}</div>` : ''}${esc(m.text)}</div>` : m.typing ? `<div class="msg ai"><div class="who">AI7</div><span class="typing"><i></i><i></i><i></i></span></div>` : `<div class="msg ai"${ref(m)}><div class="who">AI7</div>${m.html}${m.order ? orderHTML(b, m.order) : ''}${m.job ? jobHTML(b, m.job) : ''}${m.asks ? `<div class="sugs">${m.asks.map((q) => `<button data-act="chat-say" data-t="${esc(q[1])}"${q[2] ? ` data-to="${q[2]}"` : ''}>${esc(q[0])}</button>`).join('')}</div>` : ''}</div>`).join('');
    const emptyMsg = doc ? `<div class="empty"><b>说一句，改这一篇</b>在这里说的都是改“${esc(doc.title)}”。每改一次是新的一版，旧的留着。说“再写一篇”会另起一篇。</div>` : `<div class="empty"><b>有事直接说</b>可以交代一件专项，可以说“写一篇新闻稿”，也可以先在稿子里选一段再来问。</div>`;
    const sugs = doc ? REV.map((r) => r.note) : b.attach ? ['这里有哪些旧式用字？', '哪些词该加注？'] : [...(b.orders.length ? [] : ['把全书的旧式用字和异体字查一遍，列一张表']), b.docs.some((r) => r.from) ? '再写一篇' : '写一篇新闻稿'];
    return `<div class="thread">${msgs || emptyMsg}</div><div class="composer"${doc ? ` data-doc="${doc.id}"` : ''}>${!doc && b.attach ? `<div class="attach"><span>${esc(b.attach.text)}</span><button class="icon-btn" data-act="chat-detach" title="不带这段" style="width:22px;height:22px">${icon('close', 's')}</button></div>` : ''}${sugs.length ? `<div class="sugs">${sugs.map((s) => `<button data-act="chat-sug">${s}</button>`).join('')}</div>` : ''}<div class="inp"><textarea class="field" id="${doc ? 'chat-in-doc' : inRail ? 'chat-in-rail' : 'chat-in'}" rows="1" placeholder="${doc ? '想怎么改这一篇' : b.attach ? '就这一段问点什么' : '交代一件事，或问一个问题'}" aria-label="对话输入">${esc(b.unsent[doc ? doc.id : 'main'] || '')}</textarea><button class="btn primary" data-act="chat-send" title="发送（Enter）">${icon('send', 's')}</button></div></div>`;
  }
  function orderHTML(b, id) {
    const o = b.orders.find((x) => x.id === id), tot = b.toc.length;
    if (o.state === 'offered') return `<div class="order"><h4>${esc(o.title)}</h4><dl><dt>做什么</dt><dd>逐篇扫一遍，列出每个字在哪里；只列表，不改稿</dd><dt>范围</dt><dd>全书 ${tot} 篇</dd><dt>用哪个</dt><dd>中档 · 豆包</dd></dl><div class="acts"><button class="btn sm primary" data-act="order-start" data-id="${o.id}">开始</button><button class="btn sm" data-act="order-drop" data-id="${o.id}">不做了</button></div></div>`;
    if (o.state === 'dropped') return `<div class="order"><h4>${esc(o.title)}</h4><p class="muted">没有做。</p></div>`;
    const done = o.state === 'done';
    return `<div class="order"><h4>${esc(o.title)}<span class="pill ${done ? 'done' : 'running'}">${done ? '完成' : '在办'}</span></h4><div class="bar2"><i style="width:${o.done / tot * 100}%"></i></div><div class="faint">${tot} 篇，${o.done} 篇完成</div>
      <details><summary>每一篇的进展</summary><ul>${b.toc.map((c, i) => `<li><span>${esc(c.title)}</span><span>${i < o.done ? '查完' : '排着'}</span></li>`).join('')}</ul></details>
      ${done ? `<div class="acts"><button class="btn sm primary" data-act="order-open" data-id="${o.id}">打开报告</button>${o.saved ? '<small>已存为起手式，在“规范与资料”里</small>' : `<button class="btn sm" data-act="order-save" data-id="${o.id}">存为起手式</button>`}</div>` : `<div class="acts"><button class="btn sm" data-act="order-cancel" data-id="${o.id}">停下</button></div>`}</div>`;
  }
  function refreshChat() { if (S.route.page === 'chat' || S.route.page === 'docs') renderPage(); else if (S.route.page === 'manuscript' && S.railTab === 'chat' && !B().view) renderRail(); }
  /* 这句话是不是在说文档的事：新写一篇、改某一篇、问引文。
     改哪一篇，按这个次序认：点了选项的（target）→ 话里点了名的 → 正开着的那一篇。点名的和正开着的不是同一篇，先问，不猜。 */
  const CN_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  /* 话里指的第几版：没提是 0；提了说不清是哪一版（“上一版”）是 -1 */
  const verAsked = (t) => { const m = t.match(/第\s*([0-9]+|[一二三四五六七八九十])\s*版/); return m ? +m[1] || CN_NUM[m[1]] : /上一版|前一版|旧版|原来那一?版|最初那一?版|早先那一?版/.test(t) ? -1 : 0; };
  const verWords = (n) => (n > 0 ? `的第 ${n} 版` : n < 0 ? '的上一版' : '');
  function docIntent(b, text, ctx) {
    const kind = DOC_KINDS.find((k) => k.re.test(text)), texts = b.docs.filter((x) => x.cur && x.cur.text), here = ctx.doc && b.docs.find((x) => x.id === ctx.doc), target = ctx.target && b.docs.find((x) => x.id === ctx.target);
    const again = /再写|另写|再来一篇|重写一篇|另起一篇/.test(text), write = /写|起草|拟|来一篇|出一篇|来一份|出一份/.test(text), rev = REV.find((r) => r.test.test(text)), want = verAsked(text);
    const vague = /第\s*([0-9]+|[一二三四五六七八九十])\s*篇|另一篇|另外一篇|另外那篇|那一篇|那篇|上一篇|前一篇|后一篇|下一篇|别的那篇/.test(text);   /* 指了“哪一篇”，却没有点名 */
    const aud = /读者/.test(text) ? '读者' : /媒体|记者/.test(text) ? '媒体' : /书店|发行/.test(text) ? '书店和发行' : /社内|同事|内部/.test(text) ? '社内' : /给作者|给校注者/.test(text) ? '作者' : '';
    const ch = /对外/.test(text) ? '对外' : /对内|社内|内部/.test(text) ? '对内' : /给作者|给校注者/.test(text) ? '给作者' : aud ? { 社内: '对内', 作者: '给作者' }[aud] || '对外' : '';
    if (again) { const k = kind || (here && DOC_KINDS.find((q) => q.name === here.kind)) || DOC_KINDS.find((q) => q.name === [...b.docs].reverse().find((x) => x.from)?.kind); return k ? { op: 'new', kind: k, again: true, aud, ch } : { op: 'askKind' }; }
    if (rev) {
      let named = texts.filter((x) => text.includes(x.title)); if (named.length > 1) { const mx = Math.max(...named.map((x) => x.title.length)); named = named.filter((x) => x.title.length === mx); }
      let doc = null, cands = [];
      if (target) doc = target;
      else if (named.length === 1) { if (here && named[0] !== here) return { op: 'clash', here, others: named, rev, want }; doc = named[0]; }
      else if (named.length > 1) cands = named;
      else if (vague) { cands = kind ? texts.filter((x) => x.kind === kind.name) : texts; if (kind && !cands.length) return { op: 'nodoc', kind, here }; if (cands.length === 1) { if (here && cands[0] !== here) return { op: 'clash', here, others: cands, rev, want }; doc = cands[0]; cands = []; } }
      else if (here) { const others = kind && kind.name !== here.kind ? texts.filter((x) => x.kind === kind.name) : []; if (kind && kind.name !== here.kind) return others.length ? { op: 'clash', here, others, rev, want } : { op: 'nodoc', kind, here }; doc = here; }
      else { cands = kind ? texts.filter((x) => x.kind === kind.name) : /这篇|这一篇|那篇|文案|稿/.test(text) ? texts : []; if (kind && !cands.length) return { op: 'nodoc', kind }; if (cands.length === 1) { doc = cands[0]; cands = []; } }
      if (doc) { if (doc.writing) return { op: 'busy', doc }; if (want && want !== doc.vers.length) return { op: 'oldver', doc, n: want, rev }; return { op: 'rev', doc, rev }; }
      if (cands.length > 1) return { op: 'which', cands, rev, want };
    }
    if (kind && write && !rev) return { op: 'new', kind, aud, ch };
    if (write && /文案|宣传|文章|介绍|材料/.test(text)) return { op: 'askKind' };
    if (here && /引文|核对|原文/.test(text)) return { op: 'quotes', doc: here };
    if (here) return { op: 'cant' };
    return null;
  }
  function answer(b, text, quote, ctx = {}) {
    const typing = { from: 'ai', typing: true, doc: ctx.doc }; b.chat.push(typing); refreshChat();
    after(700, () => {
      const at = b.chat.indexOf(typing); if (at >= 0) b.chat.splice(at, 1);      /* 只撤掉自己那一条“在想”，中间插进来的记录不动 */
      let html, order; const it = !quote && docIntent(b, text, ctx), say = (o) => { b.chat.push({ from: 'ai', doc: ctx.doc, ...o }); refreshChat(); };
      if (it) {
        if (it.op === 'new') {
          const prev = [...b.docs].reverse().find((x) => x.kind === it.kind.name), aud = it.aud || (it.again && prev && prev.aud) || '读者', ch = it.ch || (it.again && prev && prev.ch) || '对外', { x, body } = newDoc(b, it.kind, { aud, ch });
          const msg = { from: 'ai', doc: ctx.doc, html: it.again && prev ? `好，另写一篇，不动“${esc(prev.title)}”。` : it.aud || it.ch ? `好。给${aud}看，${ch}用。` : `好。${it.kind.name}按给读者看、对外用来写：对外的稿子管得最严，不带内部的审稿意见。要换对象，告诉我。`, job: { doc: x.id, title: x.title, state: 'writing' } };
          b.chat.push(msg); writeDoc(b, x, body, it.again ? '另写的一篇' : '第一稿', msg); return;
        }
        if (it.op === 'rev') { const x = it.doc, body = clone(x.cur), err = it.rev.run(b, body); if (err) return say({ html: err }); tidyQuotes(body); const hand = x.dirty, msg = { from: 'ai', doc: ctx.doc, html: `${hand ? '你手改过的先存成了一版。' : ''}在“${esc(x.title)}”现在的第 ${x.vers.length + (hand ? 1 : 0)} 版上改：${it.rev.note}。`, job: { doc: x.id, title: x.title, state: 'writing' } }; b.chat.push(msg); writeDoc(b, x, body, it.rev.note, msg); return; }
        if (it.op === 'which') return say({ html: `有 ${it.cands.length} 篇，改哪一篇？`, asks: it.cands.map((x) => [x.title, `改“${x.title}”${verWords(it.want)}：${it.rev.note}`, x.id]) });
        if (it.op === 'clash') return say({ html: `你是在“${esc(it.here.title)}”里说的，话里指的却是${it.others.length > 1 ? '别的几篇' : `“${esc(it.others[0].title)}”`}。改哪一篇？`, asks: [...it.others, it.here].map((x) => [x === it.here ? `改这一篇：${x.title}` : x.title, `改“${x.title}”${verWords(it.want)}：${it.rev.note}`, x.id]) });
        if (it.op === 'nodoc') return say({ html: `这本书还没有${it.kind.name}${it.here ? `，你现在开着的是“${esc(it.here.title)}”` : ''}。要改哪一篇，点名告诉我；要新写，说“写一篇${it.kind.name}”。` });
        if (it.op === 'busy') return say({ html: `“${esc(it.doc.title)}”正在写。等它写完，或者先点“停下”，再说怎么改。` });
        if (it.op === 'oldver') return say({ html: `${it.n > 0 ? `你点名的是第 ${it.n} 版` : '你说的“上一版”我拿不准是哪一版'}，“${esc(it.doc.title)}”现在是第 ${it.doc.vers.length} 版。我只在现在的样子上改，不去动旧版。要从${it.n > 0 ? `第 ${it.n} 版` : '旧的某一版'}改起，先打开它，点“恢复到这一版”。${it.n >= 1 && it.n < it.doc.vers.length ? `<p style="margin-top:8px"><a class="link-a" data-act="doc-open" data-id="${it.doc.id}" data-n="${it.n}">打开第 ${it.n} 版</a></p>` : ''}`, asks: [[`就在现在的第 ${it.doc.vers.length} 版上改`, it.rev.note, it.doc.id]] });
        if (it.op === 'askKind') return say({ html: '要写哪一种？每一种给谁看、发到哪不一样，定了我再动笔。', asks: DOC_KINDS.map((k) => [k.name, `写一篇${k.name}`]) });
        if (it.op === 'quotes') { const qs = docQuotes(it.doc.cur).filter((q) => !it.doc.cur.text || it.doc.cur.text.join('').includes(q.q)); return say({ html: qs.length ? `这一篇引了 ${qs.length} 处原文：<ul>${qs.map((q) => `<li><q>${esc(q.q)}</q> ${quoteOK(b, q) ? '和现在的稿子一致' : '<b>和现在的稿子对不上</b>'}</li>`).join('')}</ul><p style="margin-top:8px">只是核对，没有出新的一版。</p>` : '这一篇没有引原文。' }); }
        return say({ html: `这个改法我现在还办不了。能办的有：${REV.map((r) => r.note).join('、')}。也可以直接在左边动笔。` });
      }
      if (quote) {
        const us = D.USAGE.filter(([re]) => re.test(quote.text)).map(([, say]) => say), ts = D.TERMS.filter(([k]) => quote.text.includes(k));
        const wantU = !/注/.test(text) || /用字|旧式|写/.test(text), wantT = !/用字|旧式/.test(text) || /注/.test(text);
        html = (wantU ? (us.length ? `这一段里我能确定的用字有 ${us.length} 处：<ul>${us.map((u) => `<li>${u}</li>`).join('')}</ul>` : '这一段里没有发现旧式用字或异体字。') : '') + (wantT ? (ts.length ? `<p style="margin-top:8px">可以出注的词：</p><ul>${ts.map(([k, v]) => `<li><q>${k}</q>：${v}</li>`).join('')}</ul>` : '<p style="margin-top:8px">这一段里没有我能确定该出注的词。</p>') : '');
      } else if (/查|清查|列一张|专项/.test(text) && !S.apis.some((k) => k.on)) {
        html = '这件事要一步步查、反复取材料，只能走密钥。现在只配了订阅：问答照常，这一类专项办不了。<p style="margin-top:8px"><a class="link-a" data-act="go" data-page="settings">去设置里配一把密钥</a></p>';
      } else if (/查|清查|列一张|专项/.test(text)) {
        const o = { id: 'o' + (b.orders.length + 1), title: '旧式用字与异体字清查', state: 'offered', done: 0 }; b.orders.push(o); order = o.id; html = '可以。这件事我当一件专项来办，办完出一份能逐条跳回原文的清单。你看这样行不行：';
      } else html = '这件事我现在还办不了。眼下能办的有三类：在稿子里选一段，问用字或注释；交代“清查旧式用字”这样的专项；说“写一篇新闻稿”，或者点名改某一篇文案。';
      b.chat.push({ from: 'ai', html, order, doc: ctx.doc }); refreshChat();
    });
  }
  function sendChat(text, ctx = {}) {
    const b = B(); text = text.trim(); if (!text) return; const quote = ctx.doc ? null : b.attach;
    b.chat.push({ from: 'me', text, quote, doc: ctx.doc }); if (!ctx.doc) b.attach = null; if (!ctx.keep) b.unsent[ctx.doc || 'main'] = ''; refreshChat(); answer(b, text, quote, ctx);
  }
  function runOrder(b, o) {
    const tick = () => { if (o.state !== 'running') return; o.done++; if (o.done >= b.toc.length) { o.state = 'done'; makeSpecial(b); bookToast(b, '专项办完了，报告在“文档”里'); } refreshChat(); if (S.route.page === 'tasks') renderPage(); if (o.state === 'running') setTimeout(tick, 260); };
    o.state = 'running'; refreshChat(); setTimeout(tick, 260);
  }
  function makeSpecial(b) {
    const rows = []; const scan = (re, label, note) => { const locs = []; for (const pid of b.order) { const t = b.paras[pid].text; for (const m of t.matchAll(new RegExp(re.source, 'g'))) locs.push({ pid, q: t.slice(Math.max(0, m.index - 3), m.index + m[0].length + 3) }); } if (locs.length) rows.push([`${label} · ${locs.length} 处`, note, locs[0], false, locs]); };
    scan(/著(?!作)/, '著（助词，今作“着”）', '按本社体例统一。'); scan(/繋/, '繋（“系”的异体）', '按规范字改。'); scan(/馀/, '馀（今作“余”）', '按规范字改。'); scan(/彿/, '彿（“佛”的异体）', '按规范字改。');
    scan(/那里(?=听|去)/, '那里（表示疑问）', '作者年代的写法，保留。'); scan(/拥肿/, '拥肿（今作“臃肿”）', '底本用字，保留并出注。'); scan(/桑椹/, '桑椹（今作“桑葚”）', '底本用字，保留并出注。'); scan(/扁/, '扁（今作“匾”）', '底本用字，保留并出注。'); scan(/利害/, '利害（今作“厉害”）', '保留。'); scan(/烂熳/, '烂熳（今作“烂漫”）', '保留并出注。');
    b.docs = b.docs.filter((d) => d.id !== 'special'); const body = { lead: `全书 ${b.toc.length} 篇都扫过了，下面是已载入正文的两篇里查到的。前四项按规范改，后面几项是作者当时的写法，建议保留。`, groups: [['按规范改', rows.slice(0, 4)], ['保留并说明', rows.slice(4)]].filter((g) => g[1].length) };
    b.docs.push({ id: 'special', kind: '专项报告', group: '报告', title: '旧式用字与异体字一览', from: 'chat', vers: [{ n: 1, by: 'ai', note: '专项办完时出的', at: nowLabel(), body, basis: b.meta.rev, tsig: textSig(b) }], cur: clone(body), dirty: false });
  }

  /* ───────── 审阅 ───────── */
  let rvTimer = 0;
  function rvTick() {
    const b = B('zhaohua'), rv = b.review; if (rv.status !== 'running') return;
    const no = rv.seq[rv.i]; rv.done.add(no); rv.i++;
    if (no === 10) { let n = 0; for (const m of b.marks) if (m.state === 'late') { m.state = m.gone ? 'lost' : 'pending'; b.arrived.add(m.id); n++; } bookToast(b, `《藤野先生》审完了，新到 ${n} 条批注`); if (wsMs.dataset.book === 'zhaohua' && S.route.page === 'manuscript') { renderAllParas(); renderRail(); renderTrack(); } }
    if (rv.i === 6 && !rv.hitOnce) {
      rv.hitOnce = true; rv.status = 'quota'; rv.plan = S.autoResume ? 'scheduled' : 'cancelled'; rv.at = Date.now() + 90000;
      clearTimeout(rvAuto); rvAuto = setTimeout(() => { if (rv.status === 'quota' && rv.plan === 'scheduled') { bookToast(b, '额度重置了，自动接着审'); rvResume(); } }, 90000);
    }
    else if (rv.i >= rv.seq.length) { rv.status = 'done'; rv.fresh = true; rv.last = '全面审阅，刚刚'; for (const x of b.docs) if (x.live && x.full && x.cur.table.length < x.full.length) { x.cur.table = clone(x.full); docCommit(b, x, 'ai', '全面审阅之后更新', 'now'); } bookToast(b, '全面审阅完成'); }
    else rvTimer = setTimeout(rvTick, 900);
    rvRefresh();
  }
  function rvRefresh() { renderStatus(); renderBar(); renderNav(); if (['review', 'tasks'].includes(S.route.page)) renderPage(); }
  function rvResume() { const rv = B('zhaohua').review; clearTimeout(rvTimer); clearTimeout(rvAuto); rv.status = 'running'; rv.plan = 'none'; rvRefresh(); rvTimer = setTimeout(rvTick, 900); }
  const rvLine = (rv) => lineById(rv.via || S.tiers.find((t) => t.id === (rv.tier || 'high')).line);
  const rvAlts = (rv) => linesReady().filter((l) => l.id !== rvLine(rv).id);
  const switchBtn = (rv, cls = 'btn sm') => (rvAlts(rv).length ? `<button class="${cls}" data-act="rv-switch">改用别的</button>` : '');
  /* 额度用完时手动换一条：就是把开工确认框再开一次，只列没做的部分 */
  function switchDialog() {
    const b = B('zhaohua'), rv = b.review, cur = rvLine(rv), left = b.toc.length - rv.done.size, next = b.toc.find((c) => c.no === rv.seq[rv.i]);
    dialog(`<header><h2>改用别的，接着审</h2><p>《${esc(b.title)}》${b.meta.rev} · 还没审的 ${left} 篇，从《${esc(next.title)}》接着审</p></header>
      <div class="dlg-b">
        <p class="muted">${cur.name}这一时段的额度用完了，${hm(rv.at)} 重置。停下的时候《${esc(next.title)}》还没有发出去，换一条不会重复扣费；已经审完的 ${rv.done.size} 篇不重做。</p>
        <div class="frow"><span class="l">改用</span><div class="opts" data-group="alt">${rvAlts(rv).map((l, i) => { const t = S.tiers.find((x) => x.line === l.id); return `<div class="opt" role="radio" tabindex="0" aria-checked="${i === 0}" data-act="opt" data-v="${l.id}"><i class="rd"></i><div><b>${l.name}</b><small>${charge(l)} · ${quotaWord(l)}${t ? ` · 现在定为${t.name}` : ''}</small></div></div>`; }).join('')}</div></div>
        <p class="faint">只对这一次审阅有效，设置里的三档不变。原来定的“到点自动继续”随之取消。</p>
      </div>
      <footer><button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="rv-switch-ok">改用它，接着审</button></footer>`);
  }
  function startDialog() {
    const b = B(), rv = b.review, left = b.toc.length - rv.done.size;
    dialog(`<header><h2>开始审阅</h2><p>《${esc(b.title)}》${b.meta.rev} · 还有 ${left} 篇没有审</p></header>
      <div class="dlg-b">
        <div class="frow"><span class="l">范围</span><div class="opts" data-group="scope">${[['全书', `还没审的 ${left} 篇`], ['只审有改动的', `校注者这一稿改过的 ${rv.changed ? rv.changed.size : 3} 篇`]].map(([t, d], i) => `<div class="opt" role="radio" tabindex="0" aria-checked="${i === 0}" data-act="opt" data-v="${t}"><i class="rd"></i><div><b>${t}</b><small>${d}</small></div></div>`).join('')}</div></div>
        <div class="frow"><span class="l">用哪个</span><div class="opts" data-group="tier">${S.tiers.slice().reverse().map((t, i) => { const v = tierOf(t.id); return `<div class="opt" role="radio" tabindex="0" aria-checked="${i === 0}" data-act="opt" data-v="${t.id}"><i class="rd"></i><div><b>${t.name} · ${v.who}</b><small>${t.model} · ${v.note}</small></div></div>`; }).join('')}</div></div>
        <div class="frow"><span class="l">联网核查</span><div><div class="opts inline" data-group="web">${['不查', '仅高必要', '中高必要', '全部必核'].map((t, i) => `<div class="opt" role="radio" tabindex="0" aria-checked="${i === 0}" data-act="opt" data-v="${t}"><b>${t}</b></div>`).join('')}</div><p class="faint" style="margin-top:6px">散文集默认不查。要核对注文里的出处，可以选“仅高必要”。</p></div></div>
      </div>
      <footer><button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="rv-start">开始审阅</button></footer>`);
  }

  /* ───────── 页面 ───────── */
  const pill = (tone, text) => `<span class="pill ${tone === 'idle' ? '' : tone}">${esc(text)}</span>`;
  const seg = (act, cur, items) => `<div class="seg">${items.map(([k, l, n]) => `<button data-act="${act}" data-k="${k}" aria-pressed="${cur === k}">${l}${n != null ? `<span class="n">${n}</span>` : ''}</button>`).join('')}<i class="seg-ink"></i></div>`;

  function readAt(b) { const ch = b.paras[b.lastPid].ch, ps = b.order.filter((p) => b.paras[p].ch === ch), no = b.toc.find((c) => c.id === ch).no; return { text: where(b, b.lastPid), pct: Math.round((no - 1 + ps.indexOf(b.lastPid) / ps.length) / b.toc.length * 100) }; }
  function pgLibrary() {
    const q = S.libQ.trim(), list = SAMPLES.filter((b) => !q || b.title.includes(q) || b.author.includes(q));
    return `<div class="page wide"><div class="page-h"><div><h2>在编的书</h2><p>点一本，回到上次读到的那一段。</p></div></div>
      <div class="shelf">${list.map((s, i) => { const m = D.META[s.id], b = B(s.id), n = pending(b).length, at = readAt(b), st = s.id === 'zhaohua' ? rvPill(b) : pill(m.tone, m.status); return `<button class="bookcard" data-act="open" data-book="${s.id}"><div class="cover" style="--c:${m.color}"><b>${s.title}</b><span>${s.author}　著</span>${SPRIG}<em>近代文学经典 · ${String(SAMPLES.indexOf(s) + 1).padStart(2, '0')}</em></div><div class="bk"><h3>${s.title}</h3><div class="by">${m.by} · ${m.rev}</div>${st}<dl><dt>上次读到</dt><dd>${at.text}</dd><dt>进度</dt><dd>全书 ${at.pct}%</dd><dt>待处置</dt><dd>${n} 条批注</dd></dl></div></button>`; }).join('') || '<div class="empty"><b>没有找到</b>换个书名或作者试试。</div>'}</div>
      <div class="sec"><h3>书系</h3><div class="panel rows"><div class="row click" data-act="go" data-page="series"><div class="grow"><div class="t" style="font-family:var(--font-serif);font-size:16px">${D.SERIES.title}</div><div class="d">三种 · ${D.SERIES.todo.length} 件事待定</div></div>${pill('warn', '有事待定')}<span class="go">${icon('right', 's')}</span></div></div></div></div>`;
  }
  const rvPill = (b) => { const rv = b.review; return rv.status === 'running' ? pill('running', `审阅中 ${rv.done.size}/${b.toc.length}`) : rv.status === 'quota' ? pill('quota', '在等额度重置') : rv.status === 'done' ? pill('done', '审阅完成') : pill('warn', '审到一半'); };
  function pgSeries() {
    const s = D.SERIES;
    return `<div class="page"><div class="page-h"><div><h2>${s.title}</h2><p>${s.note}</p></div><div class="sp"><button class="btn quiet" data-act="go" data-page="library">回书库</button></div></div>
      <div class="sec"><h3>成员</h3><div class="panel rows">${s.volumes.map(([id, no]) => { const b = SAMPLES.find((x) => x.id === id), m = D.META[id]; return `<div class="row click" data-act="open" data-book="${id}"><span class="faint" style="width:44px">第 ${no} 种</span><div class="grow"><div class="t" style="font-family:var(--font-serif);font-size:16px">${b.title}</div><div class="d">${m.by} · ${m.rev}</div></div>${id === 'zhaohua' ? rvPill(B(id)) : pill(m.tone, m.status)}<span class="go">${icon('right', 's')}</span></div>`; }).join('')}</div></div>
      <div class="sec"><h3>待定的事</h3><div class="panel rows">${s.todo.map((t) => `<div class="row"><div class="grow"><div class="t">${t.t}</div><div class="d">${t.d}</div></div>${pill(t.tone, t.status)}</div>`).join('')}</div></div>
      <div class="sec"><h3>书系规则</h3><div class="panel rows">${D.RULES.filter((r) => r.level === 'series').map(ruleRow).join('')}</div><p class="faint" style="margin-top:8px">要改规则，去 <a class="link-a" data-act="go" data-page="rules">规范与资料</a>。</p></div></div>`;
  }
  const LV = { press: ['本社', ''], series: ['书系', 'series'], book: ['本书', 'book'] };
  const ruleRow = (r) => `<div class="row${r.overBy ? ' over' : ''}"><span class="lvl ${LV[r.level][1]}">${LV[r.level][0]}</span><div class="grow"><div class="t">${r.t}</div><div class="d">${r.overBy ? `在这套书系里不用这一条，改用“${D.RULES.find((x) => x.id === r.overBy).t}”。` : r.d}</div></div>${r.over ? '<span class="faint">盖过本社的一条</span>' : ''}</div>`;
  function pgRules() {
    const node = S.rulesNode, lv = { press: ['press'], series: ['press', 'series'], book: ['press', 'series', 'book'] }[node];
    const sugs = D.RULE_SUGS.filter((s) => !S.ruleSugs[s.id]), up = D.UPGRADE;
    const upg = S.upgrade === 'dismissed' ? '' : `<div class="upg"><h4>${S.upgrade === 'applied' ? '已经用上新做法' : up.t}</h4><p>${S.upgrade === 'applied' ? '觉得不好，随时可以退回去。' : up.d}</p><table><tr><th></th><th>现在</th><th>新做法</th></tr>${up.rows.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</table><div class="acts">${S.upgrade === 'applied' ? '<button class="btn sm" data-act="upg" data-v="offered">退回原来的</button>' : '<button class="btn sm primary" data-act="upg" data-v="applied">用新做法</button><button class="btn sm quiet" data-act="upg" data-v="dismissed">先不用</button>'}</div></div>`;
    const tabs = seg('rules-tab', S.rulesTab, [['rules', '规则'], ['sugs', '待确认的规则建议', sugs.length], ['habits', 'AI7 学到的习惯'], ['skills', '起手式与技能', S.skills.length]]);
    let body = '';
    if (S.rulesTab === 'rules') body = `<div class="split" style="height:auto;grid-template-columns:232px minmax(0,1fr);gap:20px"><div class="tree panel" style="padding:8px;align-self:start"><button data-act="rules-node" data-k="press" aria-current="${node === 'press'}"><span class="lvl">本社</span>全社通用<small>4</small></button><button class="l2" data-act="rules-node" data-k="series" aria-current="${node === 'series'}"><span class="lvl series">书系</span>近代文学经典<small>3</small></button><button class="l3" data-act="rules-node" data-k="book" aria-current="${node === 'book'}"><span class="lvl book">本书</span>朝花夕拾<small>1</small></button></div>
      <div><p class="muted" style="margin-bottom:10px">${{ press: '全社所有的书都照这些办。', series: '这套书系照这些办。和本社的规则相抵时，以书系的为准。', book: '《朝花夕拾》实际生效的全部规则。本书的优先，其次书系，再次本社。' }[node]}</p><div class="panel rows">${D.RULES.filter((r) => lv.includes(r.level)).map(ruleRow).join('')}</div></div></div>`;
    else if (S.rulesTab === 'sugs') body = sugs.length ? `<div class="panel rows">${sugs.map((s) => `<div class="row" style="align-items:flex-start"><div class="grow"><div class="t">${s.t}</div><div class="d">${s.d}</div><details style="margin-top:6px"><summary class="link-a" style="font-size:13px">看依据（${s.ev.length} 处）</summary><ul class="faint" style="margin-top:4px;line-height:1.9">${s.ev.map((e) => `<li>${e}</li>`).join('')}</ul></details></div><button class="btn sm primary" data-act="rule-sug" data-id="${s.id}" data-v="yes">记成规则</button><button class="btn sm" data-act="rule-sug" data-id="${s.id}" data-v="no">不用</button></div>`).join('')}</div>` : '<div class="empty"><b>都定完了</b>有新的建议会出现在这里。</div>';
    else if (S.rulesTab === 'habits') body = `<p class="muted" style="margin-bottom:10px">这些只影响批注和文档怎么写，不影响找什么错。不想要的随时关掉。</p><div class="panel rows">${D.HABITS.map((h) => { const on = S.habits[h.id] ?? h.on; return `<div class="row"><div class="grow"><div class="t">${h.t}</div><div class="d">${h.d}</div></div><button class="switch" role="switch" aria-checked="${on}" data-act="habit" data-id="${h.id}" aria-label="${h.t}"></button></div>`; }).join('')}</div>`;
    else body = `<div class="panel rows">${S.skills.map((k) => `<div class="row"><div class="grow"><div class="t">${k.t}</div><div class="d">${k.d}</div></div>${k.mine ? pill('done', '我存的') : '<span class="faint">出厂自带</span>'}</div>`).join('')}</div>`;
    return `<div class="page wide">${S.rulesTab === 'rules' ? upg : ''}<div class="page-h"><div><h2>规范与资料</h2><p>规矩分三层：本社、书系、本书。越靠近这本书的越优先。</p></div></div>${tabs}<div class="lens-body" style="margin-top:16px">${body}</div></div>`;
  }
  function taskLive() {
    const b = B('zhaohua'), rv = b.review, tot = b.toc.length, base = { id: 't1', book: 'zhaohua', t: '全面审阅', sub: rv.scope || '全书', done: rv.done.size, total: tot };
    if (rv.status === 'running') return { ...base, group: 'active', tone: 'running', status: '在审', d: `已审 ${rv.done.size} 篇，还有 ${tot - rv.done.size} 篇。`, acts: [] };
    if (rv.status === 'quota') return { ...base, group: 'active', tone: 'quota', status: '在等额度重置', d: rv.plan === 'scheduled' ? `${rvLine(rv).name}这一时段的额度用完了，将于 ${hm(rv.at)} 自动继续。` : `已取消自动继续。${hm(rv.at)} 额度重置后，要你自己回来点继续。`, plan: rv.plan, live: true };
    if (rv.status === 'done' && rv.fresh) return { ...base, group: 'done', tone: 'done', status: '完成', d: '刚刚 · 全书审完。' };
    return null;
  }
  function pgTasks() {
    const live = taskLive(), rv = B('zhaohua').review, all = [...(live ? [live] : []), ...S.tasks], g = (k) => all.filter((t) => t.group === k), q = all.filter((t) => t.tone === 'quota').length;
    const row = (t) => { const b = B(t.book); let acts = '';
      if (t.tone === 'quota') acts = t.plan === 'scheduled' ? `<button class="btn sm" data-act="${t.live ? 'rv-cancel' : 'task-op'}" data-id="${t.id}" data-op="cancelAuto">取消自动继续</button><button class="btn sm" data-act="${t.live ? 'rv-retry' : 'task-op'}" data-id="${t.id}" data-op="retry">立即继续</button>${t.live ? switchBtn(rv) : ''}` : `<button class="btn sm" data-act="${t.live ? 'rv-auto' : 'task-op'}" data-id="${t.id}" data-op="auto">恢复自动继续</button><button class="btn sm" data-act="${t.live ? 'rv-retry' : 'task-op'}" data-id="${t.id}" data-op="retry">立即继续</button>${t.live ? switchBtn(rv) : ''}`;
      if (t.group === 'needs') acts = `<button class="btn sm primary" data-act="task-op" data-id="${t.id}" data-op="resend">重新发这一步</button><button class="btn sm" data-act="task-op" data-id="${t.id}" data-op="skip">先跳过</button>`;
      return `<div class="task"><div class="t">${t.t}<small>《${b.title}》${t.sub ? ' · ' + t.sub : ''}</small></div><div class="acts">${pill(t.tone, t.status)}${acts}<button class="btn sm quiet" data-act="open" data-book="${t.book}" data-page="${t.t === '全面审阅' ? 'review' : 'manuscript'}">去这本书</button></div><div class="d">${t.d}</div>${t.group !== 'done' ? `<div class="meter"><i style="width:${t.done / t.total * 100}%"></i></div>` : ''}</div>`; };
    return `<div class="page"><div class="page-h"><div><h2>任务</h2><p>${q ? `◷ ${q} 个任务在等额度重置，到点会自己接着做。` : '所有书的后台工作都在这里。'}</p></div></div>
      <div class="sec" style="margin-top:0"><h3>需要我处理</h3>${g('needs').length ? `<div class="panel rows">${g('needs').map(row).join('')}</div>` : '<div class="panel"><div class="empty" style="padding:20px">没有要你处理的事。</div></div>'}</div>
      <div class="sec"><h3>进行中</h3>${g('active').length ? `<div class="panel rows">${g('active').map(row).join('')}</div>` : '<div class="panel"><div class="empty" style="padding:20px">现在没有在跑的任务。</div></div>'}</div>
      <div class="sec"><h3>已完成</h3><div class="panel rows">${g('done').map(row).join('')}</div></div>
      <div class="sec"><h3>这个月用了多少</h3><div class="panel rows"><div class="row"><div class="grow"><div class="t">只是给你看的</div><div class="d">用量不会拦住任何任务。额度由各家服务自己管，用完了会在上面显示 ◷。</div></div><div class="qbar"><small>豆包 · 本月套餐 42%</small><div class="meter"><i style="width:42%"></i></div></div><div class="qbar"><small>Claude 订阅 · 5 小时 62%</small><div class="meter"><i style="width:62%"></i></div></div></div></div></div></div>`;
  }
  const qbar = (q) => (q || []).map(([l, p, r]) => `<div class="qbar"><small>${l} ${p}% · ${r}</small><div class="meter"><i style="width:${p}%"></i></div></div>`).join('');
  /* 两区：用密钥接入、用订阅登录。搜一家，两区一起筛 */
  function acctHTML() {
    const q = S.setQ.trim().toLowerCase(), hit = (x) => !q || `${x.name} ${x.alias || ''} ${x.cli || ''}`.toLowerCase().includes(q);
    const pair = (x) => { const p = x.pair && (S.clis.find((y) => y.id === x.pair) || S.apis.find((y) => y.id === x.pair)); return p ? `<span class="pairnote">和“${p.name}”是两份账，分开算</span>` : ''; };
    const keyRow = (k) => {
      const head = `<div class="grow"><div class="t">${k.name}</div><div class="d">${k.on ? `${k.bill} · ${k.model}` : '未配置'}${pair(k) ? ' · ' + pair(k) : ''}</div></div>`;
      if (k.adding) return `<div class="row" style="flex-wrap:wrap">${head}<div class="addform">${k.url ? '<input class="field" id="key-url" placeholder="接口地址，比如 https://…/v1" aria-label="接口地址">' : ''}<input class="field" type="password" id="key-in" placeholder="把密钥贴在这里" aria-label="${k.name} 的密钥">${k.plans ? '<span class="bill"><label><input type="radio" name="bill" value="按量付费" checked>按量付费</label><label><input type="radio" name="bill" value="套餐">套餐</label></span>' : ''}<button class="btn sm primary" data-act="api-save" data-id="${k.id}">保存</button><button class="btn sm quiet" data-act="api-add" data-id="">取消</button></div></div>`;
      if (!k.on) return `<div class="row">${head}<button class="btn sm" data-act="api-add" data-id="${k.id}">添加</button></div>`;
      return `<div class="row" style="flex-wrap:wrap">${head}${qbar(k.quota)}${k.checking ? pill('running', '在测') : k.checked ? pill('done', '连得上') : ''}<button class="btn sm" data-act="api-test" data-id="${k.id}">测一下连接</button><button class="btn sm quiet" data-act="api-del" data-id="${k.id}">移除</button>${k.checked && !k.checking ? `<div class="out" style="margin:10px 0 0;width:100%;font-family:var(--font-sans)">账号连得上 · 看得到“${k.model}” · 还没有试过生成（测连接不发稿子）</div>` : ''}</div>`;
    };
    const STG = ['没有安装', '已安装，还没登录', '已登录，还没验证', '可以用了'], NEXT = ['安装', '登录', '验证', null];
    const subRow = (s) => `<div class="row" style="flex-wrap:wrap"><div class="grow"><div class="t">${s.name}</div><div class="d">用 ${s.cli}登录${s.ver ? ` · 版本 ${s.ver}` : ''}${pair(s) ? ' · ' + pair(s) : ''}</div><div class="steps">${[0, 1, 2].map((i) => `<i class="${s.stage > i ? 'on' : ''}"></i>`).join('')}<span style="margin-left:6px">${STG[s.stage]}${s.acct ? ' · ' + s.acct : ''}</span></div></div>${qbar(s.quota)}${s.busy ? pill('running', s.busy) : s.stage === 3 ? pill('done', '可以用了') : ''}${s.confirm ? `<button class="btn sm primary" data-act="cli-go" data-id="${s.id}">确认安装</button><button class="btn sm quiet" data-act="cli-cancel" data-id="${s.id}">取消</button>` : !s.busy && NEXT[s.stage] ? `<button class="btn sm primary" data-act="cli-next" data-id="${s.id}">${NEXT[s.stage]}</button>` : ''}${!s.busy && s.stage === 3 && s.up ? `<button class="btn sm" data-act="cli-up" data-id="${s.id}">升级到 ${s.up}</button>` : ''}
      ${s.confirm ? `<div class="out" style="margin:10px 0 0;width:100%;font-family:var(--font-sans)">要装的是：${s.cli}（官方原版，AI7 不改动它）<br>从哪里装：对方的官方发布渠道<br>装到哪里：你的用户目录下，不需要管理员权限<br>由对方提供和更新。AI7 只负责帮你运行安装命令。</div>` : ''}${s.out && s.out.length ? `<pre class="out" style="margin:10px 0 0;width:100%">${s.out.map(esc).join('\n')}</pre>` : ''}</div>`;
    const on = S.apis.filter((k) => k.on && hit(k)), off = S.apis.filter((k) => !k.on && hit(k)), subs = S.clis.filter(hit);
    const GRP = [['cn', '国内'], ['intl', '国外'], ['custom', '自定义地址']];
    const offHTML = q ? off.map(keyRow).join('') : GRP.map(([g, l]) => { const list = off.filter((k) => k.grp === g); if (!list.length) return ''; const open = S.keyOpen[g] || list.some((k) => k.adding); return `<div class="row click grp" data-act="key-grp" data-g="${g}" aria-expanded="${!!open}">${icon('right', 's')}<span class="muted"><b>${l}</b> · ${list.length} ${g === 'custom' ? '种' : '家'}未配置${open ? '' : `：${list.slice(0, 4).map((k) => k.name.replace(/（.*?）|自定义地址 · /g, '')).join('、')}${list.length > 4 ? '……' : ''}`}</span></div>${open ? list.map(keyRow).join('') : ''}`; }).join('');
    const none = '<div class="empty" style="padding:18px">这一区没有叫这个名字的。</div>';
    return `<div class="sec"><h3>用密钥接入</h3><p class="muted zone-p">到对方的开放平台申请一把密钥，贴进来就能用。多数按量付费，有几家可以买套餐。密钥存在系统的保险箱里，这里不再显示。</p><div class="panel rows">${on.map(keyRow).join('') + offHTML || none}</div></div>
      <div class="sec"><h3>用订阅登录</h3><p class="muted zone-p">用你自己买的订阅。登录在对方的程序里完成，AI7 不经手你的密码。对话里交办的专项（要反复取材料、一步步查的事）只能走密钥；只配了订阅时，问答照常，专项会先请你配一把密钥。</p><div class="panel rows">${subs.map(subRow).join('') || none}</div></div>`;
  }
  function pgSettings() {
    const fs = S.font, eff = fs - (app.dataset.size === 'compact' ? 1 : 0);
    return `<div class="page"><div class="page-h"><div><h2>设置</h2></div></div>
      <div class="sec" style="margin-top:0"><h3>高、中、低三档各用哪个</h3><div class="tiers">${S.tiers.map((t) => { const v = tierOf(t.id); return `<button class="tier" data-act="tier-edit" data-id="${t.id}" title="点一下可以改"><h4>${t.name} · ${t.use}<span>改</span></h4><b>${v.who}</b><p>${t.model}</p><small>${v.note}</small></button>`; }).join('')}</div></div>
      <div class="sec"><h3>接入的账号</h3><input class="field search" id="set-q" placeholder="找一家：ChatGPT、Claude、豆包……" value="${esc(S.setQ)}" aria-label="找一家" style="width:100%;max-width:360px"></div>
      <div id="acct">${acctHTML()}</div>
      <div class="sec"><h3>额度用完以后</h3><div class="panel rows"><div class="row"><div class="grow"><div class="t">时段额度用完后，到点自动继续</div><div class="d">等待的时候不弹窗、不打扰，只在状态栏和任务页显示 ◷；那里也可以点“改用别的”。AI7 不会自己从订阅换到密钥。电脑睡眠或 AI7 关着的时候不会继续。</div></div><button class="switch" role="switch" aria-checked="${S.autoResume}" data-act="auto-resume" aria-label="到点自动继续"></button></div></div></div>
      <div class="sec"><h3>外观</h3><div class="panel rows">
        <div class="row"><div class="grow"><div class="t">配色</div></div><div class="swatches">${[['jade', '素玉', '#f5f8f3', '#12432f'], ['paper', '暖纸', '#fbf9f4', '#7a3e28']].map(([k, l, bg, fg]) => `<button class="swatch" role="radio" aria-checked="${S.theme === k}" data-act="theme" data-k="${k}"><i style="background:${bg};color:${fg}"></i>${l}</button>`).join('')}</div></div>
        <div class="row" style="flex-wrap:wrap"><div class="grow"><div class="t">正文字号</div><div class="d">默认 18 号。窗口窄的时候自动小一号${eff !== fs ? `，现在实际是 ${eff} 号` : ''}。</div></div><div class="stepper"><button class="icon-btn" data-act="font" data-d="-1" ${fs <= 16 ? 'disabled' : ''} title="小一号" aria-label="小一号">−</button><b id="fs-now">${fs} 号</b><button class="icon-btn" data-act="font" data-d="1" ${fs >= 20 ? 'disabled' : ''} title="大一号" aria-label="大一号">＋</button></div><div class="fs-demo" style="font-size:${eff}px;line-height:${LH[eff]}px">我家的后面有一个很大的园，相传叫作百草园。现在是早已并屋子一起卖给朱文公的子孙了。</div></div>
        <div class="row"><div class="grow"><div class="t">篇名怎么排</div><div class="d">翻到新一篇时的样子。窗口窄的时候都不带饰图。</div></div>${seg('chead', S.chead, [['rich', '大标题配饰图'], ['plain', '素的居中']])}</div>
        <div class="row"><div class="grow"><div class="t">阅读密度</div><div class="d">只改行距和段距，一行的字数不变。</div></div>${seg('density', S.density, [['compact', '紧'], ['normal', '适中'], ['loose', '松']])}</div></div></div>
      <div class="sec"><h3>其他</h3><div class="panel rows"><div class="row"><div class="grow"><div class="t">开发者模式</div><div class="d">打开以后，各处会多出技术细节：每次发出了哪几类内容、发给了谁。平时用不着。</div></div><button class="switch" role="switch" aria-checked="${S.dev}" data-act="dev" aria-label="开发者模式"></button></div></div></div></div>`;
  }
  function tierDialog(id, lineId, model) {
    const t = S.tiers.find((x) => x.id === id), lines = linesReady(); lineId = lineId || t.line; const cur = lineById(lineId); model = cur.models.includes(model) ? model : (lineId === t.line && cur.models.includes(t.model) ? t.model : cur.models[0]);
    dialog(`<header><h2>${t.name}用哪个</h2><p>${t.use}</p></header>
      <div class="dlg-b" data-tier="${id}">
        <div class="frow"><span class="l">用哪一条</span><div class="opts" data-group="line">${lines.map((l) => `<div class="opt" role="radio" tabindex="0" aria-checked="${l.id === lineId}" data-act="tier-line" data-v="${l.id}"><i class="rd"></i><div><b>${l.name}</b><small>${l.kind === 'sub' ? '订阅' : l.bill} · ${quotaWord(l)}</small></div></div>`).join('')}</div></div>
        <div class="frow"><span class="l">模型</span><div class="opts" data-group="model">${cur.models.map((m) => `<div class="opt" role="radio" tabindex="0" aria-checked="${m === model}" data-act="opt" data-v="${esc(m)}"><i class="rd"></i><div><b>${esc(m)}</b></div></div>`).join('')}</div></div>
        <p class="faint">${charge(cur)}。这里只列已经配好的。没有想用的，先到“用密钥接入”或“用订阅登录”里配上，再回来选。</p>
      </div>
      <footer><button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="tier-save">就用这个</button></footer>`);
  }

  function sentBounds(b, m) { const t = b.paras[m.pid].text; let s = m.s, e = m.s; while (s > 0 && !/[。！？]/.test(t[s - 1])) s--; while (e < t.length && !/[。！？]/.test(t[e])) e++; return t.slice(s, Math.min(t.length, e + 1)); }
  function pgReview() {
    const b = B(), rv = b.review, tot = b.toc.length, pend = pending(b), byLens = (l) => pend.filter((m) => m.lens.includes(l));
    const nowNo = rv.seq[rv.i], nowT = nowNo ? b.toc[nowNo - 1].title : '', few = tot <= 16, done = rv.done.size;
    const sg = (c) => { const d = rv.done.has(c.no), st = d ? (rv.trial.has(c.no) && rv.status !== 'done' ? 'trial' : 'done') : rv.status === 'running' && nowNo === c.no ? 'now' : rv.status === 'quota' && nowNo === c.no ? 'wait' : ''; return `<i class="sg ${st}" title="${c.no}　${esc(c.title)} · ${{ trial: '已试审', done: '审完', now: '在审', wait: '等额度', '': '没审' }[st]}">${few ? `<b>${c.no}</b>${st === 'trial' ? '<em>已试审</em>' : ''}` : ''}</i>`; };
    let line, acts = '';
    if (rv.status === 'idle') { line = `已审 ${done} / ${tot} 篇 · 还有 ${tot - done} 篇没有审`; acts = `<button class="btn primary" data-act="rv-dialog">开始审阅</button>`; }
    else if (rv.status === 'running') { line = `已审 ${done} / ${tot} 篇 · 正在审《${esc(nowT)}》`; acts = pill('running', '在审'); }
    else if (rv.status === 'quota') { line = `已审 ${done} / ${tot} 篇 · 停在《${esc(nowT)}》前`; acts = pill('quota', '在等额度重置'); }
    else { line = `已审 ${tot} / ${tot} 篇 · 全书审完`; acts = pill('done', '审完'); }
    const quota = rv.status !== 'quota' ? '' : rv.plan === 'scheduled'
      ? `<div class="quota-line"><span>◷</span><span>${rvLine(rv).name}这一时段的额度用完了，将于 <b>${hm(rv.at)}</b> 自动继续。已经审完的都保住了。</span><span class="sp"><button class="btn sm quiet" data-act="rv-cancel">取消自动继续</button>${switchBtn(rv)}<button class="btn sm primary" data-act="rv-retry">立即继续</button></span></div>`
      : `<div class="quota-line"><span>◷</span><span>已取消自动继续。<b>${hm(rv.at)}</b> 额度重置后，要你自己回来点继续。</span><span class="sp"><button class="btn sm" data-act="rv-auto">恢复自动继续</button>${switchBtn(rv)}<button class="btn sm primary" data-act="rv-retry">立即继续</button></span></div>`;
    const tabs = seg('rv-tab', S.rvTab, [['overview', '批注总览', pend.length], ['coverage', '覆盖与缺口'], ['returns', '返稿对照', b.returns.filter((r) => r.state !== 'confirmed').length || null]]);
    let body = '';
    if (S.rvTab === 'overview') {
      const ms = byLens(S.lens), groups = {}; for (const m of ms) (groups[b.paras[m.pid].ch] ||= []).push(m);
      const row = (m, sub) => `<div class="ov-row${sub ? ' sub' : ''}" data-act="to-mark" data-id="${m.id}" title="到稿件里看这一条"><i class="kd ${m.kind}"></i><span class="q">${m.kind === 'sug' ? `…${esc(ctx(b, m))}` : esc(m.quote)}</span><span class="w">${esc(m.title)}</span><span class="p">第 ${+m.pid.slice(-4)} 段</span></div>`;
      const rows = (list) => { let out = ''; for (let i = 0; i < list.length;) { const key = sentOf(b, list[i]); let j = i; while (j < list.length && sentOf(b, list[j]) === key) j++; if (j - i >= 2) { const open = S.ovOpen.has(key), g = list.slice(i, j), s = sentBounds(b, g[0]); out += `<div class="ov-row grp" data-act="ov-open" data-key="${key}" aria-expanded="${open}"><span class="dots">${[...new Set(g.map((m) => m.kind))].map((k) => `<i class="kd ${k}"></i>`).join('')}</span><span class="q">${esc(s.length > 30 ? s.slice(0, 30) + '…' : s)}</span><span class="w">这一句 ${g.length} 条</span><span class="p">第 ${+g[0].pid.slice(-4)} 段 ${icon(open ? 'up' : 'down', 's')}</span></div>` + (open ? g.map((m) => row(m, true)).join('') : ''); } else out += row(list[i]); i = j; } return out; };
      body = `<div class="subtabs" style="margin-top:14px">${seg('lens', S.lens, Object.entries(LENS).map(([k, l]) => [k, l, byLens(k).length]))}<span class="note">三种看法有重叠，条数不相加</span></div>
        <div class="lens-body">${ms.length ? `<div class="panel">${Object.entries(groups).map(([ch, list]) => `<div class="ov-group"><span>${esc(b.chTitle[ch])} · ${list.length} 条</span>${S.lens === 'batch' ? `<span class="sp"><button class="btn sm" data-act="batch" data-ch="${ch}">这一篇的 ${list.length} 条全部接受</button></span>` : ''}</div><div class="rows">${rows(list)}</div>`).join('')}</div>` : `<div class="panel"><div class="empty"><b>这一类没有了</b>${rv.status === 'idle' ? '只审过一篇。开始审阅以后，新的批注会陆续出现。' : ''}</div></div>`}</div>`;
    } else if (S.rvTab === 'coverage') {
      body = `<div class="panel rows" style="margin-top:14px">${b.toc.map((c) => { const d = rv.done.has(c.no), n = pend.filter((m) => b.paras[m.pid].ch === c.id).length; return `<div class="row click" data-act="open" data-book="${b.id}" data-ch="${c.id}"><span class="faint" style="width:24px;text-align:right">${c.no}</span><div class="grow"><span style="font-family:var(--font-serif);font-size:15px">${esc(c.title)}</span></div><span class="faint">${n ? n + ' 条待处置' : ''}</span>${pill(d ? 'done' : 'idle', d ? (rv.trial.has(c.no) && rv.status !== 'done' ? '已试审' : '审完') : '没审')}</div>`; }).join('')}</div>
        ${b.id === 'zhaohua' ? `<div class="sec"><h3>还有缺口的地方</h3><div class="panel rows"><div class="row"><div class="grow"><div class="t">“怪哉”虫的出处没有核到</div><div class="d">没有开联网核查。可以重审时选“仅高必要”，或者请校注者核。</div></div>${pill('warn', '未核实')}<button class="btn sm quiet" data-act="jump-open" data-pid="${D.P('zhaohua', 7, 12)}" data-q="名曰“怪哉”">看原文</button></div></div></div>` : ''}`;
    } else {
      const stale = b.returns.some((r) => r.kind === 'conflict' && r.state === 'unchecked');
      const pick = { theirs: '照校注者的', mine: '维持旧决定', ok: '确认无误' }, prevDraft = b.drafts[b.drafts.length - 2]?.name || '';
      body = b.returns.length ? `<div style="margin-top:14px">${stale ? '<div class="banner">▲ 校注者改回了你接受过的一处。审稿报告里“省略号”那一条标为“沿用旧稿结论，未复核”，等你在这里定了再更新。</div>' : ''}<div class="panel rows">${b.returns.map((r) => `<div class="ret"><div class="hd"><b>${r.ch}</b>${r.state === 'confirmed' ? pill('done', '定了') : r.state === 'relocate' ? pill('warn', '位置待确认') : r.kind === 'conflict' ? pill('block', '和旧决定相抵') : pill('idle', '没看')}<span class="sp">${r.pid ? `<button class="btn sm quiet" data-act="jump-open" data-pid="${r.pid}">看原文</button>` : ''}${r.state === 'unchecked' ? (r.kind === 'conflict' ? `<button class="btn sm primary" data-act="ret" data-id="${r.id}" data-v="theirs">照校注者的</button><button class="btn sm" data-act="ret" data-id="${r.id}" data-v="mine">维持旧决定</button>` : `<button class="btn sm primary" data-act="ret" data-id="${r.id}" data-v="ok">确认</button>`) : r.state === 'confirmed' ? `<button class="btn sm quiet" data-act="ret" data-id="${r.id}" data-v="">重新选</button>` : ''}</span></div><div class="cmp"><div><small>${prevDraft}（返稿前）</small>${r.before}</div><div><small>${b.meta.rev}（校注者返回）</small>${r.after}</div></div><dl class="say"><dt>校注者意见</dt><dd>${r.reply}</dd><dt>责编旧决定</dt><dd>${r.old}</dd><dt>本次选择</dt><dd>${r.choice ? `<b>${pick[r.choice]}</b>` : r.state === 'relocate' ? '先到稿件里找到对应的位置，再回来定。' : '还没有选'}</dd></dl></div>`).join('')}</div><p class="faint" style="margin-top:8px">红字带删除线是返稿里去掉的，绿底是返稿里加上的。</p></div>` : '<div class="panel" style="margin-top:14px"><div class="empty"><b>还没有返稿</b>作者返回修改稿以后，这里会并排列出改了哪些地方。</div></div>';
    }
    return `<div class="page"><div class="panel rv-head"><div class="top"><h3>${line}</h3><span class="sp">${acts}</span></div><div class="segs${few ? ' few' : ''}">${b.toc.map(sg).join('')}</div><div class="faint">${b.meta.rev} · 上次：${rv.last}${rv.via ? ` · 这一次改用${lineById(rv.via).name}` : ''}${few ? '' : ' · 把鼠标停在进度条上看是哪一篇'}</div>${quota}</div>
      <div class="subtabs">${tabs}</div>${body}</div>`;
  }
  const ctx = (b, m) => { const t = b.paras[m.pid].text; return `${t.slice(Math.max(0, m.s - 6), m.s)}【${m.quote}→${m.to}】${t.slice(m.e, m.e + 6)}`; };

  const curDoc = (b = B()) => b.docs.find((x) => x.id === b.docId) || b.docs.find((x) => !x.empty) || b.docs[0];
  const byWord = (x) => (x.dirty ? '我改过' : { ai: 'AI 写的', me: '我改的', restore: '恢复来的' }[docLast(x).by]);
  const verWord = (v) => (v.by === 'ai' ? `AI：${v.note}` : v.by === 'me' ? (v.note === '我改的' ? '我改的' : `我存的：${v.note}`) : v.note);
  const flat = (body) => [body.lead, ...(body.text || []), ...(body.groups || []).flatMap((g) => g[1].map((e) => `${e[0]}：${e[1]}`)), ...(body.table || []).map((r) => `${r[0]}：${r[1]}`), ...(body.scores || []).map((r) => `${r[0]}（${r[1]}%）${r[2].toFixed(1)} 分：${r[3]}`)].filter(Boolean);
  /* 两版按段对齐：一样的段原样；改过的段先按句对齐，只动了几个字的句子逐字标，整句换掉的整句标；整段没有的整段标 */
  function seqOps(A, Z) {
    const n = A.length, m = Z.length, L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0)), ops = []; let ga = [], gz = [], i = 0, j = 0;
    for (let p = n - 1; p >= 0; p--) for (let q = m - 1; q >= 0; q--) L[p][q] = A[p] === Z[q] ? L[p + 1][q + 1] + 1 : Math.max(L[p + 1][q], L[p][q + 1]);
    const flush = () => { if (ga.length || gz.length) ops.push(['gap', ga, gz]); ga = []; gz = []; };
    while (i < n && j < m) { if (A[i] === Z[j]) { flush(); ops.push(['same', Z[j]]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) ga.push(A[i++]); else gz.push(Z[j++]); }
    while (i < n) ga.push(A[i++]); while (j < m) gz.push(Z[j++]); flush(); return ops;
  }
  const alike = (x, y) => align(x, y).kind.filter((q) => q === 'same').length / Math.max(x.length, y.length, 1);
  function sentDiff(x, y, k0) {
    const cut = (s) => s.match(/[^。！？]+[。！？]?”?/g) || [s]; let html = '', n = 0;
    for (const [op, p, q] of seqOps(cut(x), cut(y))) {
      if (op === 'same') { html += esc(p); continue; }
      while (p.length && q.length) { const s = p.shift(), t = q.shift(); if (alike(s, t) > .6) { const r = mergeDiff(s, t, k0 + n); n += r.groups.length; html += r.html; } else { html += `<span class="chg"><del>${esc(s)}</del><ins>${esc(t)}</ins></span>`; n++; } }
      for (const s of p) { html += `<span class="chg"><del>${esc(s)}</del></span>`; n++; } for (const t of q) { html += `<span class="chg"><ins>${esc(t)}</ins></span>`; n++; }
    }
    return { html, n };
  }
  function paraDiff(A, Z) {
    const out = []; let k = 0;
    for (const [op, p, q] of seqOps(A, Z)) {
      if (op === 'same') { out.push(esc(p)); continue; }
      while (p.length && q.length) { const x = p.shift(), y = q.shift(); if (alike(x, y) > .3) { const r = sentDiff(x, y, k); k += r.n; out.push(r.html); } else { out.push(`<del>${esc(x)}</del>`, `<ins>${esc(y)}</ins>`); k++; } }
      for (const x of p) { out.push(`<del>${esc(x)}</del>`); k++; } for (const y of q) { out.push(`<ins>${esc(y)}</ins>`); k++; }
    }
    return { paras: out, n: k };
  }
  function docBodyHTML(b, x, body, ro) {
    const ent = ([t, text, tg, unv]) => `<div class="ent"><b>${esc(t)}${unv ? ' <span class="unv">▲ 未核实</span>' : ''}</b><p>${esc(text)}${tg ? ` <q>${esc(tg.q)}</q>` : ''}</p>${tg ? `<button class="btn sm quiet jump" data-act="jump-open" data-pid="${tg.pid}" data-q="${esc(tg.q)}">跳到原文</button>` : ''}</div>`;
    const total = body.scores ? body.scores.reduce((s, r) => s + r[1] * r[2], 0) / 100 : 0, qs = (body.quotes || []).filter((q) => (body.text || []).join('').includes(q[1]));
    return `${body.lead ? `<p class="lead">${esc(body.lead)}</p>` : ''}
      ${body.text ? `<div class="doc-text">${body.text.map((p, i) => `<p class="dp" data-i="${i}" ${ro ? '' : 'contenteditable="plaintext-only" spellcheck="false"'}>${esc(p)}</p>`).join('')}</div>${ro ? '' : '<p class="faint doc-tip">可以直接在上面动笔。改的字自动保存，不算新的一版；要留一步，点标题下面的“版本”。</p>'}` : ''}
      ${qs.length ? `<h3>文中引到的原文<small>${qs.length} 处</small></h3>${qs.map((q) => { const ok = quoteOK(b, { pid: q[0], q: q[1] }); return `<div class="ent"><b>${where(b, q[0])}${ok ? '' : ' <span class="unv">▲ 和现在的稿子对不上</span>'}</b><p><q>${esc(q[1])}</q></p><button class="btn sm quiet jump" data-act="jump-open" data-pid="${q[0]}" data-q="${esc(q[1])}">跳到原文</button></div>`; }).join('')}` : ''}
      ${(body.groups || []).map(([g, es]) => `<h3>${g}<small>${es.length} 条</small></h3>${es.map(ent).join('')}`).join('')}
      ${body.table ? `<table class="plain"><tr><th>${x.id === 'people' ? '人物' : '名称'}</th><th>说明</th><th>首次出现</th></tr>${body.table.map(([n, s, pid, q]) => `<tr><td>${n}</td><td>${s}</td><td><a class="link-a" data-act="jump-open" data-pid="${pid}" data-q="${esc(q)}">${where(b, pid)}</a></td></tr>`).join('')}</table>` : ''}
      ${body.scores ? `<details class="score"><summary>${icon('down', 's')}<b>看算分</b><small>先看上面的依据，再看分数 · 合计 ${total.toFixed(1)} / 10</small></summary><table><tr><th>项目</th><th>权重</th><th>得分</th><th>说明</th></tr>${body.scores.map(([l, w, v, n]) => `<tr><td>${l}</td><td>${w}%</td><td class="n"><span class="barx"><i style="width:${v * 10}%"></i></span>${v.toFixed(1)}</td><td class="muted">${n}</td></tr>`).join('')}</table></details>` : ''}`;
  }
  function docVerRail(x) {
    const v = x.view, last = x.vers.length, row = (id, title, sub) => `<div class="vrow" role="button" tabindex="0" data-act="dver-view" data-id="${id}" aria-current="${String(v.sel) === String(id)}"><input type="checkbox" data-act="dver-pick" data-id="${id}" ${v.picks.has(String(id)) ? 'checked' : ''} aria-label="勾上，用来比较" title="勾两版来比较"><div><b>${title}</b><small>${sub}</small></div></div>`, two = v.picks.size === 2;
    return `<div class="rtabs vhead"><b>全部版本</b><button class="icon-btn" data-act="dver-exit" title="回到现在（Esc）">${icon('close', 's')}</button></div><div class="rpanel"><div class="vlist" id="vlist">${row('now', '现在的样子', x.dirty ? '有手改，自动保存着，还没存成版本' : `和第 ${last} 版一样`)}${[...x.vers].reverse().map((r) => row(r.n, `第 ${r.n} 版`, `${esc(verWord(r))} · ${r.at} · 依据${r.basis}`)).join('')}</div><div class="rfoot vfoot"><span>${two ? '' : v.picks.size ? '再勾一版' : '勾两版可以比较'}</span><button class="btn sm ${two ? 'primary' : ''}" data-act="dver-cmp" ${two ? '' : 'disabled'}>比较勾上的两版</button></div></div>`;
  }
  const dvLabel = (id) => (id === 'now' ? '现在' : `第 ${id} 版`);
  function pgDocs() {
    const b = B(), docs = b.docs, x = curDoc(b); b.docId = x.id;
    for (const r of docs) if (r.checkRes && r.checkAt !== textSig(b)) r.checkRes = null;
    const isText = !!(x.cur && x.cur.text), v = x.view, w = x.writing, stale = !x.empty && docStale(b, x);
    const railOn = !x.empty && (v || (isText && (S.docRail ?? app.dataset.size !== 'compact')));
    const row = (r) => `<button data-act="doc" data-id="${r.id}" aria-current="${r.id === x.id}"><b>${esc(r.title)}</b><small>${r.empty ? '还没有' : r.writing && !r.vers.length ? '在写…' : `第 ${r.vers.length} 版 · ${r.live ? '随审阅更新' : byWord(r)} · 依据${docLast(r).basis}`}</small>${!r.empty && docStale(b, r) ? '<em class="flag">此后稿件有改动</em>' : ''}</button>`;
    const aside = `<aside><div class="aside-h"><h3>这本书的文档</h3><button class="btn sm primary" data-act="doc-new">新建</button></div>${DOC_GROUPS.map((g) => { const list = docs.filter((r) => r.group === g); return list.length ? `<h3>${g}</h3>${list.map(row).join('')}` : ''; }).join('')}</aside>`;
    let main;
    if (x.empty) main = `<div class="empty" style="padding-top:120px"><b>${esc(x.title)}</b>${x.empty}<br>要写新闻稿、内容简介这一类，点左上的“新建”。</div>`;
    else if (w) main = `<div class="doc-in"><h2>${esc(x.title)}</h2><div class="meta"><span>${x.kind}</span>${pill('running', x.vers.length ? '在改' : '在写')}<button class="btn sm" data-act="doc-stop" data-id="${x.id}">停下</button></div><div class="doc-text">${w.body.text.slice(0, w.i).map((p) => `<p class="dp">${esc(p)}</p>`).join('')}<p class="dp writing"><span class="typing"><i></i><i></i><i></i></span></p></div></div>`;
    else {
      const last = x.vers.length, origin = b.chat.some((m) => m.doc === x.id || m.job?.doc === x.id);
      const head = `<h2>${esc(x.title)}</h2><div class="meta"><span>${x.kind}${x.aud ? ` · 给${x.aud}看 · ${x.ch}` : ''}</span>${x.live ? pill('done', '随审阅更新') : ''}<button class="rev-btn" data-act="dver-menu" title="存版本、看旧版">第 ${last} 版 · 版本${icon('down', 's')}</button><span>依据${docLast(x).basis}</span><span id="doc-saved">${x.dirty ? '手改已自动保存，还没存成版本' : '已保存'}</span><span class="sp"></span>${origin ? '<button class="btn sm quiet" data-act="doc-origin">回到当时的对话</button>' : ''}${isText && !v ? `<button class="btn sm" data-act="doc-rail" aria-pressed="${!!railOn}">${icon('chat', 's')}和 AI 改这一篇</button>` : ''}</div>`;
      let bar = '', body;
      if (v && v.cmp) { const r = paraDiff(flat(docBody(x, v.cmp[0])), flat(docBody(x, v.cmp[1]))); bar = `<div class="viewbar open"><div class="vb-t"><b>在比：${dvLabel(v.cmp[0])} → ${dvLabel(v.cmp[1])}</b><span>${r.n ? `改了 ${r.n} 处。红的是去掉的，绿的是加上的。` : '这两版一模一样。'}</span></div><span class="sp"></span><button class="btn sm" data-act="dver-cmp-exit">不比了</button><button class="btn sm" data-act="dver-exit">回到现在 <span class="kbd">Esc</span></button></div>`; body = `<div class="doc-text cmp">${r.paras.map((p) => `<p class="dp">${p}</p>`).join('')}</div>`; }
      else if (v && v.sel !== 'now') { const r = x.vers[+v.sel - 1]; bar = `<div class="viewbar open"><div class="vb-t"><b>正在看：第 ${r.n} 版</b><span>${esc(verWord(r))} · ${r.at} · 只读</span></div><span class="sp"></span><button class="btn sm" data-act="dver-cmp-now">和现在比较</button><button class="btn sm primary" data-act="dver-restore">恢复到这一版</button><button class="btn sm" data-act="dver-exit">回到现在 <span class="kbd">Esc</span></button></div>`; body = docBodyHTML(b, x, r.body, true); }
      else {
        if (v) bar = `<div class="viewbar open"><div class="vb-t"><b>全部版本</b><span>在右边点一版来看；勾两版可以比较。</span></div><span class="sp"></span><button class="btn sm" data-act="dver-exit">回到现在 <span class="kbd">Esc</span></button></div>`;
        else if (x.checkRes) { const bad = x.checkRes.filter((q) => !q.ok); bar = bad.length ? `<div class="banner col"><div>▲ 有 ${bad.length} 处引文和现在的稿子对不上：</div>${bad.map((q) => `<div class="qdiff"><q>${esc(q.q)}</q>${q.now ? `<span>现在的稿子里是</span><q>${esc(q.now)}</q>` : '<span>现在的稿子里找不到了</span>'}</div>`).join('')}<div class="acts">${isText ? '<button class="btn sm primary" data-act="doc-renew">按现在的稿子另起一版</button>' : ''}<button class="btn sm quiet" data-act="doc-check-x">先不管</button></div></div>` : `<div class="banner ok">✓ 稿件改过，刚核对了 ${x.checkRes.length} 处引文，都还对得上。</div>`; }
        else if (stale) bar = `<div class="banner">▲ 这一篇写成以后，稿件又改过。不会自动重写。<span class="sp"></span><button class="btn sm" data-act="doc-check">核对引文</button>${isText ? '<button class="btn sm" data-act="doc-renew">按现在的稿子另起一版</button>' : ''}</div>`;
        body = docBodyHTML(b, x, x.cur, !!v);
      }
      main = `${bar}<div class="doc-in">${head}${body}</div>`;
    }
    const rail = !railOn ? '' : v ? `<div class="drail">${docVerRail(x)}</div>` : `<div class="drail"><div class="rtabs vhead"><b>和 AI 改这一篇</b><button class="icon-btn" data-act="doc-rail" title="收起">${icon('right', 's')}</button></div><div class="rpanel">${chatHTML(b, 'doc', x)}</div></div>`;
    return `<div class="split${rail ? ' has-rail' : ''}">${aside}<div class="doc" id="doc-main">${main}</div>${rail}</div>`;
  }
  function docDialog() {
    const b = B();
    dialog(`<header><h2>新建文档</h2><p>《${esc(b.title)}》${b.meta.rev} · 写完存在“文档”里，对话里留一条记录</p></header>
      <div class="dlg-b">
        <div class="frow"><span class="l">写什么</span><div class="opts two" data-group="kind">${DOC_KINDS.map((k, i) => `<div class="opt" role="radio" tabindex="0" aria-checked="${i === 0}" data-act="opt" data-v="${k.k}"><i class="rd"></i><div><b>${k.name}</b></div></div>`).join('')}</div></div>
        <div class="frow"><span class="l">给谁看</span><div class="opts inline" data-group="aud">${['读者', '媒体', '书店和发行', '社内'].map((t, i) => `<div class="opt" role="radio" tabindex="0" aria-checked="${i === 0}" data-act="opt" data-v="${t}"><b>${t}</b></div>`).join('')}</div></div>
        <div class="frow"><span class="l">发到哪</span><div><div class="opts inline" data-group="ch">${['对外', '对内', '给作者'].map((t, i) => `<div class="opt" role="radio" tabindex="0" aria-checked="${i === 0}" data-act="opt" data-v="${t}"><b>${t}</b></div>`).join('')}</div><p class="faint" style="margin-top:6px">对外的稿子不会带上内部的审稿意见。</p></div></div>
        <div class="frow"><span class="l">要求</span><textarea class="field" id="doc-ask" rows="2" placeholder="可以不写。比如：短一点；补一句校注者做了什么" aria-label="有什么要求"></textarea></div>
      </div>
      <footer><button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="doc-new-ok">开始写</button></footer>`);
  }
  function pgDelivery() {
    const b = B(), dv = b.delivery, fv = finalOf(b), changed = fv && fv.tsig !== textSig(b), packs = b.docs.filter((x) => x.vers && x.vers.length), pend = pending(b), unread = b.toc.length - b.review.done.size, unret = b.returns.filter((r) => r.state !== 'confirmed').length, tracked = dv.mode === 'tracked';
    const gaps = [[pend.length, `还有 ${pend.length} 条批注没有处置`, tracked ? '会作为 Word 批注原样带上，对方看得到。' : `净稿里没有批注。这 ${pend.length} 条只留在你这里，排版看不到。`, 'manuscript'], [unread, `还有 ${unread} 篇没有审`, '这些篇里可能还有没发现的问题。', 'review'], [unret, `返稿对照还有 ${unret} 处没有定`, '', 'review']].filter((g) => g[0]);
    return `<div class="page"><div class="page-h"><div><h2>交付</h2><p>导出给校注者或排版。导出前先看一眼下面的缺口。</p></div></div>
      <div class="choices" role="radiogroup"><button class="choice" role="radio" aria-checked="${tracked}" data-act="dv-mode" data-k="tracked"><div class="thumb"><i></i><i class="del"></i><i class="ins"></i><i></i><i style="width:70%"></i><i></i><u style="top:18px"></u><u style="top:52px"></u></div><div><h4>带修订批注的 Word</h4><p>改过的地方用修订标出，没处置的批注作为 Word 批注带上。给校注者看用这个。</p></div></button>
        <button class="choice" role="radio" aria-checked="${!tracked}" data-act="dv-mode" data-k="clean"><div class="thumb"><i></i><i style="width:80%"></i><i></i><i></i><i style="width:55%"></i><i></i></div><div><h4>净稿 Word</h4><p>只有改定的文字，没有修订，也没有批注。给排版用这个。</p></div></button></div>
      <div class="sec"><h3>缺口清单</h3><div class="panel rows">${gaps.length ? gaps.map(([, t, d, pg]) => `<div class="row"><div class="grow"><div class="t">${t}</div>${d ? `<div class="d">${d}</div>` : ''}</div>${pill('warn', '缺口')}<button class="btn sm quiet" data-act="go" data-page="${pg}">去处理</button></div>`).join('') : '<div class="empty" style="padding:20px">没有缺口，可以放心导出。</div>'}</div>${gaps.length ? `<p class="faint" style="margin-top:8px">${tracked ? '这份清单会附在 Word 的最后一页，校注者看得到。' : '这份清单不放进净稿，不会交给排版；它留在这本书里，只给你自己看。'}</p>` : ''}</div>
      <div class="sec"><h3>导出</h3><div class="panel rows"><div class="row"><div class="grow"><div class="t">《${b.title}》${b.meta.rev} · ${tracked ? '带修订批注' : '净稿'}</div><div class="d">${tracked ? `带 ${pend.length} 条批注${gaps.length ? '，末页附缺口清单' : ''}。` : '只有正文，不带批注和清单。'}</div></div><button class="btn primary" data-act="dv-export">导出 Word</button></div></div></div>
      <div class="sec"><h3>发稿版本</h3><div class="panel rows">${fv ? `<div class="row" style="flex-wrap:wrap"><div class="grow"><div class="t">${esc(vFull(b, fv))}</div><div class="d">${fv.finalAt} 定的。锁住的只是这一版；稿子可以接着改，也可以再定新的。</div></div>${pill('done', '发稿版本')}${changed ? pill('warn', '发稿后有修改') : ''}${changed ? '<button class="btn sm" data-act="dv-diff">看改了哪里</button>' : ''}<button class="btn sm" data-act="dv-final">定新的发稿版本</button></div>${b.finals.slice(0, -1).reverse().map((id) => { const v = ver(b, id); return `<div class="row"><div class="grow"><div class="d">更早定过：${esc(vFull(b, v))} · ${v.finalAt}</div></div><button class="btn sm quiet" data-act="ver-view" data-id="${v.id}">看这一版</button></div>`; }).join('')}` : `<div class="row"><div class="grow"><div class="t">还没有定</div><div class="d">定下来只是记一笔“发稿用的是这一版”，不发送任何东西。定了以后稿子还可以接着改。</div></div><button class="btn sm" data-act="dv-final">定发稿版本</button></div>`}</div></div>
      <div class="sec"><h3>图书交付包</h3>${fv ? `<div class="panel rows"><div class="row"><div class="grow"><div class="t">稿件</div><div class="d">用发稿版本：${esc(vFull(b, fv))}</div></div>${pill('done', '带上')}</div>${packs.map((x) => { const p = dv.pack[x.id] || (dv.pack[x.id] = { on: true, n: 0 }), last = x.vers.length; return `<div class="row"><input type="checkbox" data-act="pack-on" data-id="${x.id}" ${p.on ? 'checked' : ''} aria-label="带上${esc(x.title)}"><div class="grow"><div class="t" style="font-weight:400">${esc(x.title)}</div><div class="d">${x.kind}</div></div><select class="field" data-pack="${x.id}" aria-label="用哪一版">${x.vers.map((v) => `<option value="${v.n}" ${(p.n || last) === v.n ? 'selected' : ''}>第 ${v.n} 版${v.n === last ? '（最新）' : ''} · ${v.note}</option>`).reverse().join('')}</select></div>`; }).join('')}<div class="row"><span class="muted">每篇文档用哪一版，在这里勾；默认用最新的。</span><span class="sp" style="margin-left:auto"></span><button class="btn sm primary" data-act="pack-ok">备好交付包</button></div></div>` : '<div class="panel"><div class="empty" style="padding:20px">要先定发稿版本，才能准备交付包。</div></div>'}</div>
      ${dv.versions.length ? `<div class="sec"><h3>导出记录</h3><div class="panel rows">${dv.versions.map((v) => `<div class="row"><div class="grow"><div class="t" style="font-weight:400">${v.t}</div><div class="d">${v.d}</div></div>${pill(v.tone, v.status)}${v.vid ? `<button class="btn sm quiet" data-act="ver-view" data-id="${v.vid}">看导出时的那一版</button>` : ''}</div>`).join('')}</div></div>` : ''}</div>`;
  }
  function pgChat() {
    const b = B();
    const made = b.docs.filter((x) => x.from && x.vers.length);
    return `<div class="chat-page"><aside><h3>这本书的对话</h3><button aria-current="true"><b>${b.orders.length ? '清查旧式用字' : b.chat.length ? esc(b.chat.find((m) => m.from === 'me')?.text || '新的对话').slice(0, 14) : '新的对话'}</b><small>刚刚</small></button>${made.length ? `<h3 style="margin-top:18px">对话里写出的文档</h3>${made.map((x) => `<button data-act="doc-open" data-id="${x.id}"><b>${esc(x.title)}</b><small>${x.kind} · 第 ${x.vers.length} 版</small></button>`).join('')}` : ''}<h3 style="margin-top:18px">办过的专项</h3>${b.orders.filter((o) => o.state !== 'offered' && o.state !== 'dropped').map((o) => `<button data-act="${o.state === 'done' ? 'order-open' : ''}" data-id="${o.id}"><b>${o.title}</b><small>${o.state === 'done' ? '完成 · 有报告' : '在办'}</small></button>`).join('') || '<p class="faint" style="padding:0 10px">还没有。</p>'}</aside><div class="chat-main">${chatHTML(b, false)}</div></div>`;
  }
  function pgBookSettings() {
    const b = B();
    return `<div class="page"><div class="page-h"><div><h2>本书设置</h2><p>《${b.title}》的简报、规矩和来源。</p></div></div>
      <div class="sec" style="margin-top:0"><h3>本书简报</h3><div class="panel rows">${D.BRIEF[b.id].map(([l, v]) => `<div class="row"><span class="muted" style="width:88px">${l}</span><div class="grow">${v}</div></div>`).join('')}</div></div>
      <div class="sec"><h3>所属书系</h3><div class="panel rows"><div class="row click" data-act="go" data-page="series"><div class="grow"><div class="t" style="font-family:var(--font-serif);font-size:16px">${D.SERIES.title}</div><div class="d">第 ${D.SERIES.volumes.find((v) => v[0] === b.id)[1]} 种 · 书系的规则对这本书生效</div></div><span class="go">${icon('right', 's')}</span></div></div></div>
      <div class="sec"><h3>这本书实际生效的规则</h3><div class="panel rows">${D.RULES.filter((r) => !r.overBy).slice(0, 5).map(ruleRow).join('')}<div class="row click" data-act="go" data-page="rules"><span class="muted">看全部规则，或者给这本书另立例外</span><span class="go" style="margin-left:auto">${icon('right', 's')}</span></div></div></div>
      <div class="sec"><h3>来源与证据</h3><div class="panel rows">${D.SOURCES.map((s) => `<div class="row"><div class="grow"><div class="t">${s.t}</div><div class="d">${s.d}</div></div>${pill(s.tone, s.status)}</div>`).join('')}</div></div></div>`;
  }

  /* ───────── 浮层：提示、确认框、面板 ───────── */
  function toast(text, undoable) {
    const el = document.createElement('div'); el.className = 'toast'; el.innerHTML = `<span>${esc(text)}</span>${undoable ? `<button data-act="undo" data-book="${undoable.book}" data-uid="${undoable.uid}">撤销 <span class="kbd" style="background:transparent;border-color:currentColor;color:inherit;opacity:.7">Ctrl Z</span></button>` : ''}`;
    const host = $('#toasts'); $$('.toast', host).forEach((x) => x.remove()); host.append(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, undoable ? 6000 : 2600);
  }
  function dialog(html) { closeDialog(); app.insertAdjacentHTML('beforeend', `<div class="scrim" data-act="dlg-close"></div><dialog class="dlg" id="dlg" open aria-modal="true">${html}</dialog>`); $('#dlg .btn.primary')?.focus(); }
  function closeDialog() { $('#dlg')?.remove(); $('.scrim')?.remove(); }
  function confirmDlg(title, body, ok, fn) { dialog(`<header><h2>${title}</h2></header><div class="dlg-b"><p>${body}</p></div><footer><button class="btn" data-act="dlg-close">取消</button><button class="btn primary" data-act="dlg-ok">${ok}</button></footer>`); dialog.ok = fn; }
  function palette(mode) {
    $('.palette')?.remove();
    const cmds = mode === 'books' ? SAMPLES.map((b) => [`《${b.title}》`, D.META[b.id].rev + ' · ' + D.META[b.id].lastText, () => openBook(b.id)])
      : [...Object.entries(GLOBAL).map(([k, v]) => ['去 ' + v[1], '', () => go({ page: k })]), ...(S.route.bookId ? Object.entries(PAGES).map(([k, l]) => ['去 ' + l, '本书', () => go({ page: k, bookId: S.route.bookId })]) : []),
        ['专注模式', 'F8', () => ACT.focus()], ['收放右栏', 'F9', () => ACT.rail()], ['查找替换', 'Ctrl F', () => ACT.find()], ['换一本书', 'Ctrl P', () => palette('books')], ['撤销上一步', 'Ctrl Z', undo], ['配色：素玉', '', () => setTheme('jade')], ['配色：暖纸', '', () => setTheme('paper')]];
    app.insertAdjacentHTML('beforeend', `<div class="scrim" data-act="pal-close" style="background:transparent"></div><div class="palette" id="palette"><input placeholder="${mode === 'books' ? '换一本书' : '想做什么'}" aria-label="命令"><div class="menu-in"></div></div>`);
    const inp = $('#palette input'), list = $('#palette .menu-in'); let cur = 0, shown = cmds;
    const draw = () => { shown = cmds.filter((c) => c[0].includes(inp.value.trim())); cur = Math.min(cur, Math.max(0, shown.length - 1)); list.innerHTML = shown.map((c, i) => `<button class="it${i === cur ? ' on' : ''}" data-i="${i}">${esc(c[0])}<small>${esc(c[1])}</small></button>`).join('') || '<div class="empty" style="padding:16px">没有这个</div>'; };
    const run = (i) => { const c = shown[i]; closePalette(); c && c[2](); };
    inp.addEventListener('input', () => { cur = 0; draw(); });
    inp.addEventListener('keydown', (e) => { if (e.isComposing) return; if (e.key === 'ArrowDown') { cur = (cur + 1) % shown.length; draw(); e.preventDefault(); } else if (e.key === 'ArrowUp') { cur = (cur - 1 + shown.length) % shown.length; draw(); e.preventDefault(); } else if (e.key === 'Enter') run(cur); else if (e.key === 'Escape') closePalette(); e.stopPropagation(); });
    list.addEventListener('click', (e) => { const it = e.target.closest('.it'); if (it) run(+it.dataset.i); });
    draw(); inp.focus();
  }
  function closePalette() { $('#palette')?.remove(); $$('.scrim').forEach((s) => s.dataset.act === 'pal-close' && s.remove()); }
  function closeFloats() { $('#selbar')?.remove(); $('#menu')?.remove(); sel = null; }
  function setTheme(t) { S.theme = t; applyChrome(); if (S.route.page === 'settings') renderPage(); }
  function openBook(id, page = 'manuscript', then) { go({ page, bookId: id }, { then }); }

  /* ───────── 动作 ───────── */
  const ACT = {
    go(el) { const p = el.dataset.page; go(GLOBAL[p] || p === 'series' ? { page: p } : { page: p, bookId: S.route.bookId || S.lastBook }); },
    open(el) { const id = el.dataset.book, ch = el.dataset.ch; openBook(id, el.dataset.page || 'manuscript', ch ? () => ACT['jump-ch']({ dataset: { ch } }) : null); },
    lrail() { S.lrail = S.lrail === 'open' ? 'closed' : 'open'; applyChrome(); after(220, () => { moveInk($('#tabs'), '[aria-current="page"]'); drawLink(); }); },
    rail() { if (S.route.page === 'manuscript' && B().view) return; S.rail = S.rail === 'open' ? 'closed' : 'open'; applyChrome(); renderBar(); $('#link').style.opacity = 0; if (S.rail === 'open' && S.railTab === 'marks' && S.route.page === 'manuscript') { const b = B(); if (curGone(b)) railFollow(b.lastPid); } after(220, drawLink); },
    focus() { if (S.route.page !== 'manuscript' || B().view) return; S.focus = !S.focus; applyChrome(); $('#link').style.opacity = 0; after(220, drawLink); if (S.focus) toast('专注模式。按 Esc 或 F8 退出'); },
    switcher() { palette('books'); },
    rtab(el) { S.railTab = el.dataset.tab; renderRail(); if (S.railTab === 'marks') { const b = B(); if (curGone(b)) { if (b.cur) { b.cur = null; renderRail(); } railFollow(b.lastPid); } $('#mlist')?.focus(); } drawLink(); },
    filter(el) { const b = B(); b.filter = el.dataset.k; renderRail(); setCur(focusables(b).includes(b.cur) ? b.cur : null, { text: false }); },
    stack(el) { const b = B(), k = el.dataset.key; b.stacks.has(k) ? b.stacks.delete(k) : b.stacks.add(k); renderRail(); setCur('s:' + k, { text: false }); $('#mlist').focus(); after(220, drawLink); },
    toggle(el) { const b = B(), id = el.dataset.id; b.open.has(id) ? b.open.delete(id) : b.open.add(id); renderRail(); setCur(id, { text: false }); },
    accept(el) { decide([el.dataset.id], 'accept'); $('#mlist')?.focus(); },
    reject(el) { decide([el.dataset.id], 'reject'); $('#mlist')?.focus(); },
    edit(el) { const b = B(); b.editing = el.dataset.id; renderRail(); const i = $('#edit-in'); i.focus(); i.select(); },
    'edit-ok'(el) { const v = $('#edit-in').value; if (v) decide([el.dataset.id], 'accept', v); $('#mlist')?.focus(); },
    'edit-no'() { B().editing = null; renderRail(); $('#mlist').focus(); },
    undo(el) { if (el?.dataset?.book && el.dataset.book !== S.route.bookId) { el.closest('.toast')?.remove(); return; } undo(el?.dataset?.uid ? +el.dataset.uid : 0); el?.closest?.('.toast')?.remove(); },
    'jump-ch'(el) { const h = document.getElementById(el.dataset.ch), sc = $('#scroller'); placeAt = null; sc.scrollTo({ top: h.offsetTop - 16, behavior: K() ? 'smooth' : 'auto' }); },
    jump(el) { if (S.route.page !== 'manuscript') return ACT['jump-open'](el); jumpTo(el.dataset.pid, el.dataset.q); },
    'jump-open'(el) { const { pid, q } = el.dataset; openBook(S.route.bookId || S.lastBook, 'manuscript', () => jumpTo(pid, q)); },
    'to-mark'(el) { const id = el.dataset.id; openBook(S.route.bookId, 'manuscript', () => { const b = B(), m = b.marks.find((x) => x.id === id); b.filter = 'all'; const key = sentOf(b, m); if (railModel(b).some((x) => x.stack === key)) b.stacks.add(key); S.railTab = 'marks'; if (S.rail !== 'open') { S.rail = 'open'; applyChrome(); renderBar(); } renderRail(); setCur(id); $('#mlist').focus(); }); },
    'sel-rewrite'() { startRewrite(); },
    'rw-quick'(el) { rwRun(RW.find((x) => x.k === el.dataset.k)); },
    'rw-go'() { rwSync(); const q = B().rw.ask.trim(); if (!q) { $('#rw-ask').focus(); return; } rwRun(RW.find((x) => x.test.test(q))); },
    'rw-ok'() { rwSync(); const b = B(), r = b.rw, out = r.draft; if (out == null) return; if (rwStale(b)) { showRewrite(true); return; }      /* 原文变了：不写，留着草稿，请编辑照新原文重改 */
      if (out === r.text) { closeRewrite(); toast('改后和原文一样，没有动'); return; } const uid = pushUndo(b, `改这段${r.label ? `（${r.label}）` : ''}`); r.writing = true; const res = editText(b, r.pid, r.s, r.e, out); closeRewrite(); refreshFind(b); blinkSave(); toast('已采用改后的文字' + (res.settled ? `，${res.settled} 条建议随之结清` : '') + (res.stale ? `，${res.stale} 条批注因原文已改而作废` : ''), { book: b.id, uid }); },
    'rw-no'() { closeRewrite(); },
    'rw-orig'() { rwSync(); const r = B().rw; r.showOrig = !r.showOrig; showRewrite(); $('.rw-orig')?.focus({ preventScroll: true }); },
    'sel-ask'() { const b = B(); b.attach = { pid: sel.pid, text: sel.text }; closeFloats(); getSelection().removeAllRanges(); S.railTab = 'chat'; if (S.rail !== 'open') { S.rail = 'open'; applyChrome(); renderBar(); } renderRail(); drawLink(); $('#chat-in-rail').focus(); },
    'sel-hl'(el) { const b = B(), uid = pushUndo(b, '高亮'); b.hls.push({ pid: sel.pid, s: sel.s, e: sel.e, c: +el.dataset.c }); const pid = sel.pid; closeFloats(); getSelection().removeAllRanges(); renderPara(pid); blinkSave(); toast('已高亮', { book: b.id, uid }); },
    'sel-note'(el) { const m = menuAt(`<div class="note-box"><textarea class="field" id="note-in" rows="3" placeholder="写给自己的备注" aria-label="备注"></textarea><div><button class="btn sm quiet" data-act="note-no">取消</button><button class="btn sm primary" data-act="note-ok">存下 <span class="kbd">Ctrl ↵</span></button></div></div>`, el); $('#note-in', m).focus(); },
    'note-no'() { $('#menu')?.remove(); },
    'note-ok'() { const b = B(), v = $('#note-in').value.trim(); if (!v || !sel) return; const uid = pushUndo(b, '写备注'); const m = { id: 'm' + (++b.seq), state: 'pending', kind: 'note', pid: sel.pid, s: sel.s, e: sel.e, quote: sel.text, title: '我的备注', reason: v, source: '我', lens: [] }; b.marks.push(m); sortMarks(b); b.open.add(m.id); const pid = sel.pid; closeFloats(); getSelection().removeAllRanges(); b.filter = 'all'; S.railTab = 'marks'; if (S.rail !== 'open') { S.rail = 'open'; applyChrome(); renderBar(); } renderPara(pid); renderRail(); renderTrack(); setCur(m.id); blinkSave(); toast('备注存下了', { book: b.id, uid }); },
    find() { if (S.route.page !== 'manuscript') return; const b = B(); if (b.view) return toast('正在看旧版。先回到现在，再查找'); b.find.open = true; const s = readSelection(); if (s && s.text.length < 20) b.find.q = s.text; computeHits(b); renderFindbar(); renderAllParas(); after(220, drawLink); const i = $('#find-q'); i.focus(); i.select(); },
    'find-close'() { const b = B(); b.find.open = false; b.find.hits = []; b.preview = null; renderFindbar(); renderAllParas(); renderRail(); after(220, drawLink); },
    'find-next'() { findGo(1); }, 'find-prev'() { findGo(-1); },
    'find-preview'() { openPreview(); },
    'pv-close'() { B().preview = null; renderRail(); drawLink(); },
    'pv-check'(el, e) { const p = B().preview, x = p.items[+el.dataset.i]; x.on = el.checked; e.stopPropagation(); $('#drawer').innerHTML = previewHTML(B()); },
    'pv-set'(el, e) { const x = B().preview.items[+el.dataset.i], v = el.dataset.v; x.on = v === '' ? null : v === '1'; e.stopPropagation(); const l = $('#drawer .list').scrollTop; $('#drawer').innerHTML = previewHTML(B()); $('#drawer .list').scrollTop = l; },
    'pv-jump'(el) { const b = B(), x = b.preview.items[+el.dataset.i]; b.find.idx = b.find.hits.findIndex((h) => h.pid === x.pid && h.s === x.s); findGo(0); },
    'pv-apply'() { applyPreview(); },
    'chat-sug'(el) { sendChat(el.textContent, { doc: el.closest('.composer').dataset.doc, keep: true }); }, 'chat-detach'() { B().attach = null; refreshChat(); },
    'chat-say'(el) { sendChat(el.dataset.t, { doc: el.closest('.rpanel')?.querySelector('.composer')?.dataset.doc, target: el.dataset.to, keep: true }); },
    'chat-send'(el) { const cp = el.closest('.composer'), t = $('textarea', cp); sendChat(t.value, { doc: cp.dataset.doc }); },
    'doc-new'() { docDialog(); },
    'doc-new-ok'() { const b = B(), v = (g) => $(`#dlg [data-group="${g}"] [aria-checked="true"]`).dataset.v, kind = DOC_KINDS.find((k) => k.k === v('kind')), aud = v('aud'), ch = v('ch'), ask = $('#doc-ask').value.trim(); closeDialog();
      const { x, body } = newDoc(b, kind, { aud, ch }); for (const r of REV) if (ask && r.test.test(ask)) r.run(b, body); tidyQuotes(body);
      b.chat.push({ from: 'me', doc: x.id, text: `（在文档页新建）写一篇${kind.name}，给${aud}看，${ch}用。${ask}` }); const msg = { from: 'ai', doc: x.id, html: `好。写完存在“文档”里。`, job: { doc: x.id, title: x.title, state: 'writing' } }; b.chat.push(msg); b.docId = x.id; writeDoc(b, x, body, ask ? `第一稿（${ask.slice(0, 12)}）` : '第一稿', msg); },
    /* 卡片上写第几版，就开第几版；不是最新的那一版，只读地看 */
    'doc-open'(el) { const b = B(), x = b.docs.find((r) => r.id === el.dataset.id); if (!x) return toast('这一篇已经不在了'); const n = +el.dataset.n || 0; b.docs.forEach((r) => { r.view = null; }); b.docId = x.id;
      x.view = n && (n !== x.vers.length || x.dirty) ? { sel: String(n), picks: new Set(), cmp: null } : null; if (S.route.page === 'docs') { renderPage(); $('#doc-main').scrollTop = 0; } else go({ page: 'docs', bookId: b.id }); },
    'doc-stop'(el) { const b = B(), x = b.docs.find((r) => r.id === el.dataset.id), w = x.writing; if (!w) return; clearTimeout(w.t); if (w.msg) w.msg.job.state = 'stopped'; x.writing = null; if (!x.vers.length) { b.docs = b.docs.filter((r) => r !== x); if (b.docId === x.id) b.docId = null; } docRefresh(); toast('停下了。没有存成版本，原来的各版都没动'); },
    'doc-rail'() { S.docRail = !(S.docRail ?? app.dataset.size !== 'compact'); renderPage(); if (S.docRail) $('#chat-in-doc')?.focus(); },
    'doc-origin'() { const x = curDoc(); S.chatRef = { doc: x.id, n: x.view && x.view.sel !== 'now' ? +x.view.sel : 0 }; go({ page: 'chat', bookId: S.route.bookId }); },
    'doc-check'() { const b = B(), x = curDoc(b); x.checkAt = textSig(b); x.checkRes = docQuotes(x.cur).filter((q) => !x.cur.text || x.cur.text.join('').includes(q.q)).map((q) => ({ ...q, ok: quoteOK(b, q), now: quoteOK(b, q) ? null : quoteNow(b, q) })); if (x.checkRes.every((q) => q.ok)) docLast(x).okAt = textSig(b); renderPage(); },
    'doc-check-x'() { const b = B(), x = curDoc(b); x.checkRes = null; docLast(x).okAt = textSig(b); renderPage(); },
    'doc-renew'() { const b = B(), x = curDoc(b), body = clone(x.cur); let n = 0; for (const q of body.quotes) { if (quoteOK(b, { pid: q[0], q: q[1] })) continue; const now = quoteNow(b, { pid: q[0], q: q[1] }); if (!now) continue; body.text = body.text.map((p) => p.split(q[1]).join(now)); q[1] = now; n++; } x.checkRes = null;
      const msg = { from: 'ai', doc: x.id, html: n ? `照现在的稿子把 ${n} 处引文换成了新的，别的没有动。` : '引文都还对得上，照现在的稿子另存一版。', job: { doc: x.id, title: x.title, state: 'writing' } }; b.chat.push({ from: 'me', doc: x.id, text: '（在文档页点的）按现在的稿子另起一版' }, msg); writeDoc(b, x, body, '按现在的稿子更新引文', msg, body.quotes.every((q) => quoteOK(b, { pid: q[0], q: q[1] })) ? 'now' : undefined); },
    'dver-menu'(el) { if ($('#menu.vmenu')) { $('#menu').remove(); return; } const x = curDoc(), m = menuAt(`<div class="vsave"><input class="field" id="dver-name" placeholder="起个名，比如：送营销前" aria-label="版本的名字" maxlength="20"><button class="btn sm primary" data-act="dver-save">存为版本</button></div><h4>最近的版本</h4>${x.vers.slice(-4).reverse().map((v) => `<button class="it" data-act="dver-view" data-id="${v.n}"><span>第 ${v.n} 版 · ${esc(verWord(v))}</span><small>${v.at}</small></button>`).join('')}<button class="it" data-act="dver-all"><span>全部版本</span><small>${x.vers.length} 个</small></button>`, el); m.classList.add('vmenu'); $('#dver-name', m).focus(); },
    'dver-save'() { const b = B(), x = curDoc(b), name = $('#dver-name').value.trim(); if (!name) { $('#dver-name').focus(); return toast('先给这一版起个名'); } $('#menu')?.remove(); if (!x.dirty && JSON.stringify(x.cur) === JSON.stringify(docLast(x).body)) return toast(`和第 ${x.vers.length} 版一模一样，没有另存`); docCommit(b, x, 'me', name); renderPage(); toast(`存好了：第 ${x.vers.length} 版 · ${name}`); },
    'dver-view'(el) { $('#menu')?.remove(); const x = curDoc(); x.view = x.view || { picks: new Set() }; x.view.sel = el.dataset.id; x.view.cmp = null; x.checkRes = null; renderPage(); },
    'dver-all'() { $('#menu')?.remove(); const x = curDoc(); x.view = { sel: 'now', picks: new Set(), cmp: null }; renderPage(); },
    'dver-exit'() { curDoc().view = null; renderPage(); },
    'dver-pick'(el) { const v = curDoc().view, id = el.dataset.id; if (el.checked) { v.picks.add(id); if (v.picks.size > 2) v.picks.delete([...v.picks][0]); } else v.picks.delete(id); renderPage(); },
    'dver-cmp'() { const v = curDoc().view, ord = (id) => (id === 'now' ? 1e9 : +id); v.cmp = [...v.picks].sort((p, q) => ord(p) - ord(q)); renderPage(); },
    'dver-cmp-now'() { const v = curDoc().view; v.cmp = [v.sel, 'now']; renderPage(); },
    'dver-cmp-exit'() { curDoc().view.cmp = null; renderPage(); },
    'dver-restore'() { const x = curDoc(), n = +x.view.sel; confirmDlg(`恢复到第 ${n} 版？`, `恢复出来的是新的第 ${x.vers.length + (x.dirty ? 2 : 1)} 版，内容和第 ${n} 版一样。${x.dirty ? '现在没存成版本的手改，会先存成一版。' : ''}旧的各版都留着，随时可以再回来。`, '恢复到这一版', () => { const b = B(); if (x.dirty) docCommit(b, x, 'me', '恢复之前的手改'); x.cur = clone(x.vers[n - 1].body); docCommit(b, x, 'restore', `恢复自第 ${n} 版`, x.vers[n - 1]); x.view = null; renderPage(); toast(`恢复好了，成了第 ${x.vers.length} 版。旧的各版都留着`); }); },
    'order-start'(el) { const b = B(); runOrder(b, b.orders.find((o) => o.id === el.dataset.id)); },
    'order-drop'(el) { const b = B(); b.orders.find((o) => o.id === el.dataset.id).state = 'dropped'; refreshChat(); },
    'order-cancel'(el) { const b = B(); b.orders.find((o) => o.id === el.dataset.id).state = 'dropped'; refreshChat(); toast('停下了'); },
    'order-open'() { B().docId = 'special'; go({ page: 'docs', bookId: S.route.bookId }); },
    'order-save'(el) { const b = B(), o = b.orders.find((x) => x.id === el.dataset.id); o.saved = true; S.skills.push({ id: 'k' + o.id, t: '清查旧式用字', d: '从《朝花夕拾》的一次专项存下来的。下一本书可以直接用，不会改掉出厂的做法。', mine: true }); refreshChat(); toast('存为起手式了'); },
    doc(el) { const b = B(), old = curDoc(b); if (old) old.view = null; b.docId = el.dataset.id; renderPage(); $('#doc-main').scrollTop = 0; },
    'rv-dialog'() { startDialog(); },
    opt(el) { $$('.opt', el.parentElement).forEach((o) => o.setAttribute('aria-checked', o === el)); },
    'rv-start'() { const rv = B('zhaohua').review, v = (g) => $(`[data-group="${g}"] [aria-checked="true"]`).dataset.v; rv.scope = v('scope'); rv.tier = v('tier'); rv.web = v('web'); rv.via = null; closeDialog(); rv.status = 'running'; rvRefresh(); toast('审阅开始了。批注会边出边进稿，你可以先去读稿'); rvTimer = setTimeout(rvTick, 900); },
    'rv-cancel'() { const rv = B('zhaohua').review; rv.plan = 'cancelled'; rvRefresh(); },
    'rv-auto'() { const rv = B('zhaohua').review; rv.plan = 'scheduled'; if (Date.now() >= rv.at) { toast('重置时刻已经过了，接着审'); rvResume(); } else rvRefresh(); },
    'rv-retry'() { toast('额度够了，接着审'); rvResume(); },
    'rv-switch'() { switchDialog(); },
    'rv-switch-ok'() { const rv = B('zhaohua').review, l = lineById($('#dlg [data-group="alt"] [aria-checked="true"]').dataset.v); closeDialog(); rv.via = l.id; toast(`改用${nm(l.name)}接着审，${charge(l)}`); rvResume(); },
    'rv-tab'(el) { S.rvTab = el.dataset.k; renderPage(); }, lens(el) { S.lens = el.dataset.k; moveInk(el.parentElement, `[data-k="${S.lens}"]`); $$('button', el.parentElement).forEach((x) => x.setAttribute('aria-pressed', x === el)); after(0, renderPage); },
    batch(el) { const b = B(); saveVersion(b, { why: '批量接受之前' }); const ids = pending(b).filter((m) => m.lens.includes('batch') && b.paras[m.pid].ch === el.dataset.ch).map((m) => m.id); decide(ids, 'accept', undefined, `接受《${b.chTitle[el.dataset.ch]}》的 ${ids.length} 条机械类建议`); },
    ret(el) { const b = B(), r = b.returns.find((x) => x.id === el.dataset.id), v = el.dataset.v; r.choice = v || null; r.state = v ? 'confirmed' : 'unchecked'; renderPage(); },
    'ov-open'(el) { const k = el.dataset.key; S.ovOpen.has(k) ? S.ovOpen.delete(k) : S.ovOpen.add(k); renderPage(); },
    'dv-mode'(el) { B().delivery.mode = el.dataset.k; renderPage(); },
    'dv-export'() { const b = B(), dv = b.delivery, v = saveVersion(b, { why: '导出之前' }).v; dv.versions.unshift({ t: `${b.meta.rev}`, d: `${nowLabel()} · ${dv.mode === 'tracked' ? `带修订批注${pending(b).length ? ` · 带着 ${pending(b).length} 条没处置的批注` : ''}` : '净稿 · 不带批注'}`, tone: 'done', status: '已导出', vid: v.id }); renderPage(); toast('导出好了。导出时的样子留了一版'); },
    'dv-final'() { finalDialog(); },
    'dv-final-ok'() { const b = B(), id = $('#dlg [data-group="fv"] [aria-checked="true"]').dataset.v, nth = b.versions.filter((x) => /^发稿版/.test(x.name)).length, v = id === 'now' ? saveVersion(b, { name: nth ? `发稿版（第 ${nth + 1} 次）` : '发稿版', kind: 'named' }).v : ver(b, id); closeDialog(); v.final = true; v.finalAt = nowLabel(); b.finals = b.finals.filter((x) => x !== v.id); b.finals.push(v.id); renderPage(); renderStatus(); toast(`已把“${vName(v)}”定为发稿版本。稿子可以接着改`); },
    'dv-diff'() { const fv = finalOf(B()); toMs(() => { enterView('now'); startCompare(fv.id, 'now'); }); },
    'pack-on'(el) { B().delivery.pack[el.dataset.id].on = el.checked; },
    'pack-ok'() { const b = B(), n = Object.values(b.delivery.pack).filter((p) => p.on).length; toast(`交付包备好了：发稿版本的稿件，加 ${n} 篇文档`); },
    'ver-menu'(el) { if ($('#menu.vmenu')) { $('#menu').remove(); return; } verMenu(el); },
    'ver-save'() { const b = B(), name = $('#ver-name').value.trim(); if (!name) { $('#ver-name').focus(); return toast('先给这一版起个名'); } const r = saveVersion(b, { name, kind: 'named' }); $('#menu')?.remove(); toast(r.dup ? `已经有一版叫“${name}”，内容也一样，没有另存` : `存好了：${draftOf(b, b.draft).name} · ${name}`); if (b.view) renderRail(); },
    'ver-view'(el) { const id = el.dataset.id; $('#menu')?.remove(); toMs(() => enterView(id)); },
    'ver-all'() { $('#menu')?.remove(); toMs(() => enterView('now')); },
    'ver-exit'() { exitView(); },
    'ver-pick'(el) { const v = B().view, id = el.dataset.id; if (el.checked) { v.picks.add(id); if (v.picks.size > 2) v.picks.delete([...v.picks][0]); } else v.picks.delete(id); renderRail(); },
    'ver-auto'(el) { const v = B().view, d = el.dataset.d; v.open.has(d) ? v.open.delete(d) : v.open.add(d); renderRail(); },
    'ver-cmp'() { const [x, y] = [...B().view.picks]; startCompare(x, y); },
    'ver-cmp-now'() { startCompare(B().view.sel, 'now'); },
    'ver-cmp-exit'() { const v = B().view; v.cmp = null; v.res = null; paintView(); },
    'ver-cmp-go'(el) { cmpGo(+el.dataset.k); },
    'ver-cmp-step'(el) { cmpGo(B().view.k + +el.dataset.d); },
    'ver-restore'() { restoreDialog(B().view.sel); },
    'ver-restore-ok'(el) { doRestore(el.dataset.id); },
    'ver-back'() { restoreDialog(B().restored.pre); },
    'rnote-x'() { B().restored = null; renderRail(); },
    'lost-drop'(el) { const b = B(), m = b.marks.find((x) => x.id === el.dataset.id), uid = pushUndo(b, `不要「${m.title}」`); m.state = 'rejected'; m.dec = 'rejected'; renderRail(); blinkSave(); toast('这一条不要了', { book: b.id, uid }); },
    'ver-import'() { $('#menu')?.remove(); importDialog(); },
    'ver-import-ok'() { doImport(); },
    'dlg-close'() { closeDialog(); }, 'dlg-ok'() { const f = dialog.ok; closeDialog(); f && f(); }, 'pal-close'() { closePalette(); },
    'rules-tab'(el) { S.rulesTab = el.dataset.k; renderPage(); }, 'rules-node'(el) { S.rulesNode = el.dataset.k; renderPage(); },
    'rule-sug'(el) { S.ruleSugs[el.dataset.id] = el.dataset.v; renderPage(); toast(el.dataset.v === 'yes' ? '记成本社规则了' : '好，不记'); },
    habit(el) { const h = D.HABITS.find((x) => x.id === el.dataset.id); S.habits[h.id] = !(S.habits[h.id] ?? h.on); el.setAttribute('aria-checked', S.habits[h.id]); },
    upg(el) { S.upgrade = el.dataset.v; renderPage(); toast({ applied: '用上新做法了，随时可以退回', offered: '退回原来的做法了', dismissed: '好，先不用' }[S.upgrade]); },
    'task-op'(el) { const t = S.tasks.find((x) => x.id === el.dataset.id), op = el.dataset.op;
      if (op === 'cancelAuto') { t.plan = 'cancelled'; t.d = `已取消自动继续。${HALF} 额度重置后，要你自己回来点继续。`; } if (op === 'auto') { t.plan = 'scheduled'; t.d = `已达时段限额，将于 ${HALF} 自动继续。已核 31 条，还有 22 条。`; }
      if (op === 'retry') { toast('还在限额里，没有发出去'); if (t.plan === 'scheduled') t.d = `刚才试了一次，仍在限额内。还是 ${HALF} 自动继续。`; else t.d = `刚才试了一次，仍在限额内。${HALF} 重置，到点不会自己继续。`; }
      if (op === 'resend') { t.group = 'active'; t.tone = 'running'; t.status = '在导入'; t.d = '重新发出了这一步，接着导入剩下的 10 回。'; } if (op === 'skip') { t.group = 'done'; t.tone = 'warn'; t.status = '跳过了一步'; t.d = '导入了 10 回，剩下的没有导入。'; }
      renderPage(); renderNav(); renderStatus(); },
    'key-grp'(el) { const g = el.dataset.g; S.keyOpen[g] = !S.keyOpen[g]; renderPage(); },
    'api-add'(el) { S.apis.forEach((a) => (a.adding = a.id === el.dataset.id)); renderPage(); $('#key-url', wsPage)?.focus(); if (!$('#key-url', wsPage)) $('#key-in', wsPage)?.focus(); },
    'api-save'(el) { const a = S.apis.find((x) => x.id === el.dataset.id), v = $('#key-in', wsPage).value.trim(), u = $('#key-url', wsPage); if (u && !u.value.trim()) { u.focus(); return toast('先填接口地址'); } if (!v) { $('#key-in', wsPage).focus(); return toast('先把密钥贴进来'); }
      a.bill = $('input[name=bill]:checked', wsPage)?.value || a.bill || '按量付费'; a.on = true; a.adding = false; a.model = a.models?.[0] || '默认模型'; a.quota = []; renderPage(); toast(`${a.name}配好了，${a.bill}。上面三档里现在可以选它`); },
    'api-del'(el) { const a = S.apis.find((x) => x.id === el.dataset.id), used = S.tiers.find((t) => t.line === a.id); if (used) return toast(`${used.name}正在用它。先把${used.name}换成别的，再移除`); confirmDlg(`移除${a.name}的密钥？`, '只是从 AI7 里拿掉这把密钥，对方平台上的账号和余额不受影响。', '移除', () => { a.on = false; a.checked = false; renderPage(); toast(`${a.name}的密钥移除了`); }); },
    'tier-edit'(el) { tierDialog(el.dataset.id); },
    'tier-line'(el) { tierDialog($('#dlg .dlg-b').dataset.tier, el.dataset.v, $('#dlg [data-group="model"] [aria-checked="true"]')?.dataset.v); $(`#dlg [data-act="tier-line"][data-v="${el.dataset.v}"]`)?.focus(); },
    'tier-save'() { const id = $('#dlg .dlg-b').dataset.tier, t = S.tiers.find((x) => x.id === id), v = (g) => $(`#dlg [data-group="${g}"] [aria-checked="true"]`).dataset.v; t.line = v('line'); t.model = v('model'); closeDialog(); renderPage(); const tv = tierOf(id); toast(`${t.name}改用：${tv.who} · ${t.model}。${tv.note}`); },
    font(el) { const n = S.font + +el.dataset.d; if (n < 16 || n > 20) return; S.font = n; S.typo++; applyChrome(); renderPage(); $(`[data-act="font"][data-d="${el.dataset.d}"]`, wsPage)?.focus(); },
    chead(el) { S.chead = el.dataset.k; S.typo++; applyChrome(); renderPage(); },
    'api-test'(el) { const a = S.apis.find((x) => x.id === el.dataset.id); a.checking = true; a.checked = false; renderPage(); setTimeout(() => { a.checking = false; a.checked = true; if (S.route.page === 'settings') renderPage(); }, 900); },
    'cli-next'(el) { const c = S.clis.find((x) => x.id === el.dataset.id); if (c.stage === 0) { c.confirm = true; renderPage(); return; } cliRun(c, c.stage === 1 ? ['登录', ['已经在浏览器里打开登录页…', '登录完成。'], () => { c.stage = 2; c.acct = 'AI7 专用登录'; }] : ['验证', ['发了一句不带稿子的测试…', '连得上，读得到结果。'], () => { c.stage = 3; }]); },
    'cli-go'(el) { const c = S.clis.find((x) => x.id === el.dataset.id); c.confirm = false; cliRun(c, ['安装', ['从官方渠道下载…', '校验发布者…', '安装完成，版本 1.6。'], () => { c.stage = 1; c.ver = '1.6'; }]); },
    'cli-cancel'(el) { S.clis.find((x) => x.id === el.dataset.id).confirm = false; renderPage(); },
    'cli-up'(el) { const c = S.clis.find((x) => x.id === el.dataset.id); if (B('zhaohua').review.status === 'running' && c.id === 'claude') return toast('这个客户端正在审稿。等这一轮做完，或者停下以后再升级'); cliRun(c, ['升级', ['检查新版本…', `下载 ${c.up}…`, '升级完成。重新验证…', '连得上，读得到结果。'], () => { c.ver = c.up; c.up = null; }]); },
    'auto-resume'(el) { S.autoResume = !S.autoResume; el.setAttribute('aria-checked', S.autoResume); if (!S.autoResume) { const rv = B('zhaohua').review; if (rv.plan === 'scheduled') rv.plan = 'cancelled'; S.tasks.forEach((t) => { if (t.plan === 'scheduled') { t.plan = 'cancelled'; t.d = `已取消自动继续。${HALF} 额度重置后，要你自己回来点继续。`; } }); renderStatus(); } },
    theme(el) { setTheme(el.dataset.k); }, density(el) { S.density = el.dataset.k; S.typo++; applyChrome(); renderPage(); }, dev(el) { S.dev = !S.dev; el.setAttribute('aria-checked', S.dev); toast(S.dev ? '开发者模式开了' : '开发者模式关了'); },
    proto() { S.protoOpen = !S.protoOpen; renderProto(); },
    'p-set'(el) { const { k, v } = el.dataset;
      keepPlace(() => { if (k === 'frame') S.frame = v; if (k === 'anim') S.anim = v; applyChrome(); }); renderProto(); after(240, () => { if (S.route.page === 'manuscript') { renderTrack(); drawLink(); } moveInk($('#tabs'), '[aria-current="page"]'); }); },
    'p-time'() { const rv = B('zhaohua').review; if (rv.status !== 'quota') return toast('现在没有任务在等额度'); rv.at = Date.now(); if (rv.plan === 'scheduled') { toast('额度重置了，自动接着审'); rvResume(); } else { rvRefresh(); toast('额度重置了。自动继续已取消，所以没有动'); } },
  };
  function cliRun(c, [name, lines, done]) { c.busy = name + '中'; c.out = []; renderPage(); let i = 0; const step = () => { if (i < lines.length) { c.out.push(lines[i++]); if (S.route.page === 'settings') renderPage(); setTimeout(step, 600); } else { c.busy = null; done(); if (S.route.page === 'settings') renderPage(); toast(`${c.cli}${name}好了`); } }; setTimeout(step, 400); }
  function renderProto() {
    const g = (k, cur, items) => `<div class="g">${items.map(([v, l]) => `<button data-act="p-set" data-k="${k}" data-v="${v}" aria-pressed="${String(cur) === v}">${l}</button>`).join('')}</div>`;
    $('#proto').innerHTML = `<button data-act="proto" title="这不是产品界面的一部分">样稿控制 ${S.protoOpen ? '×' : '▾'}</button>${S.protoOpen ? `<div class="proto-p">
      <div><label>窗口</label>${g('frame', S.frame, [['auto', '跟随浏览器'], ['1440', '1440×900'], ['1024', '1024×720']])}</div>
      <div><label>动画</label>${g('anim', S.anim, [['normal', '正常'], ['slow', '放慢 5 倍'], ['off', '关']])}</div>
      <div><label>时间</label><div class="g"><button data-act="p-time">拨到额度重置的时刻</button></div><p>样稿里等额度只等 90 秒；也可以点这里直接到点。</p></div>
      <div><label>这一轮新加的三处，从哪里点</label><p>接入的账号：设置 › 搜 ChatGPT 或 Claude；点最上面的档位卡可以换。<br>稿次与版本：稿件顶上书名旁的“二稿 · 版本”。<br>文案：文档 › 新建，或在对话里说“写一篇新闻稿”。</p></div>
      <p>这块面板只为看样稿用，不属于产品。样书只有节选，其余篇目没有正文；改写、问答、报告、文案和作者返稿都是预先备好的；导出、导入不读写文件。</p></div>` : ''}`;
  }
  /* ───────── 事件 ───────── */
  function bind() {
    document.addEventListener('click', (e) => {
      const el = e.target.closest('[data-act]');
      if (el && ACT[el.dataset.act]) { if (el.tagName !== 'INPUT') e.preventDefault(); ACT[el.dataset.act](el, e); return; }
      const mk = e.target.closest('.mk'); if (mk && getSelection().isCollapsed && !B().view) { const b = B(), ids = mk.dataset.m.split(' '), id = ids[(ids.indexOf(b.cur) + 1) % ids.length]; ACT['to-mark']({ dataset: { id } }); return; }
      const card = e.target.closest('.mc:not(.lost)'); if (card && !e.target.closest('button, input, a')) { setCur(card.dataset.id); $('#mlist').focus(); }
    });
    document.addEventListener('mousedown', (e) => { if (!e.target.closest('#selbar, #menu')) closeFloats(); if (S.lrail === 'open' && app.dataset.size !== 'wide' && !e.target.closest('.lrail, #proto')) { S.lrail = 'closed'; applyChrome(); } });
    document.addEventListener('mouseup', (e) => { if (S.route.page === 'manuscript' && e.target.closest('#sheet') && !e.target.closest('.rewrite')) setTimeout(showSelbar, 0); });
    document.addEventListener('input', (e) => {
      const b = S.route.bookId && B(), t = e.target;
      if (t.id === 'find-q' || t.id === 'find-to') { if (e.isComposing) return; b.find[t.id === 'find-q' ? 'q' : 'to'] = t.value; if (t.id === 'find-q') { b.find.idx = 0; computeHits(b); renderAllParas(); if (b.find.hits.length) findGo(0); } findCount(); }
      if (t.classList?.contains('dp')) { const x = curDoc(b); x.cur.text[+t.dataset.i] = t.innerText.replace(/\n/g, ''); x.dirty = true; x.checkRes = null; const s = $('#doc-saved'); if (s) s.textContent = '手改已自动保存，还没存成版本'; const sm = $('.split aside button[aria-current="true"] small'); if (sm) sm.textContent = `第 ${x.vers.length} 版 · 我改过 · 依据${docLast(x).basis}`; }
      if (t.id === 'chat-in' || t.id === 'chat-in-rail' || t.id === 'chat-in-doc') { b.unsent[t.closest('.composer').dataset.doc || 'main'] = t.value; t.style.height = 'auto'; t.style.height = Math.min(120, t.scrollHeight + 2) + 'px'; }
      if (t.id === 'rw-ask' || t.id === 'rw-after') { rwSync(); if (t.id === 'rw-after') renderPara(b.rw.pid); }        /* 随输入存草稿；稿面上的删字标记跟着变 */
      if (t.id === 'lib-q') { S.libQ = t.value; if (!e.isComposing) { wsPage.innerHTML = pgLibrary(); } }
      if (t.matches?.('select[data-pack]')) b.delivery.pack[t.dataset.pack].n = +t.value;
      if (t.id === 'set-q') { S.setQ = t.value; if (!e.isComposing) $('#acct').innerHTML = acctHTML(); }
    });
    document.addEventListener('compositionend', (e) => { e.target.dispatchEvent(new Event('input', { bubbles: true })); });
    $('#scroller').addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('scroll', (e) => { if (e.target.id === 'mlist') drawLink(); }, true);
    const track = $('#track'), tip = $('#track-tip'), frac = (e) => { const r = $('#track-in').getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)); };
    track.addEventListener('click', (e) => { const sc = $('#scroller'); sc.scrollTo({ top: frac(e) * sc.scrollHeight - sc.clientHeight / 2, behavior: K() ? 'smooth' : 'auto' }); });
    track.addEventListener('mousemove', (e) => { const f = frac(e), sc = $('#scroller'), y = f * sc.scrollHeight, hs = $$('.chead', $('#sheet')); let cur = hs[0]; for (const h of hs) if (h.offsetTop <= y + 8) cur = h; const o = wsMs.getBoundingClientRect(), k = o.width / wsMs.offsetWidth || 1; tip.textContent = $('h2', cur).textContent; tip.style.top = (e.clientY - o.top) / k + 'px'; tip.style.right = wsMs.offsetWidth - track.offsetLeft + 6 + 'px'; tip.classList.add('on'); });
    track.addEventListener('mouseleave', () => tip.classList.remove('on'));
    for (const evn of ['wheel', 'touchstart', 'keydown', 'mousedown']) $('#ws-ms').addEventListener(evn, () => { placeAt = null; }, { passive: true });
    addEventListener('resize', () => { applyChrome(); if (S.route.page === 'manuscript') { replace(); renderTrack(); drawLink(); } moveInk($('#tabs'), '[aria-current="page"]'); });
    document.addEventListener('keydown', onKey);
  }
  function onKey(e) {
    if (e.isComposing || e.keyCode === 229) return;                      /* 输入法组字期间什么都不抢 */
    const t = e.target, typing = t.matches?.('input, textarea') || t.isContentEditable, ctrl = e.ctrlKey || e.metaKey, ms = S.route.page === 'manuscript', key = e.key;
    if (key === 'Escape') { if ($('#palette')) return closePalette(); if ($('#dlg')) return closeDialog(); if ($('#menu')) return $('#menu').remove(); if ($('#selbar')) { closeFloats(); getSelection().removeAllRanges(); return; } if (ms && B().view) return B().view.cmp ? ACT['ver-cmp-exit']() : exitView(); if (S.route.page === 'docs' && curDoc().view) return curDoc().view.cmp ? ACT['dver-cmp-exit']() : ACT['dver-exit'](); if (ms && B().editing) return ACT['edit-no'](); if (ms && B().rw) return ACT['rw-no'](); if (ms && B().preview) return ACT['pv-close'](); if (ms && B().find.open) return ACT['find-close'](); if (S.focus) return ACT.focus(); return; }
    if ($('#dlg') || $('#palette')) return;
    if (ctrl && key.toLowerCase() === 'k') { e.preventDefault(); return palette(); }
    if (ctrl && key.toLowerCase() === 'p') { e.preventDefault(); return palette('books'); }
    if (ctrl && key === '\\') { e.preventDefault(); return ACT.lrail(); }
    if (ctrl && key.toLowerCase() === 'f') { e.preventDefault(); if (!ms && S.route.bookId) return openBook(S.route.bookId, 'manuscript', ACT.find); return ACT.find(); }
    if (key === 'F8') { e.preventDefault(); return ACT.focus(); }
    if (key === 'F9') { e.preventDefault(); if (ms) ACT.rail(); return; }
    if (key === 'F7') { e.preventDefault(); return go({ page: 'tasks' }); }
    if (ctrl && key.toLowerCase() === 'z' && !typing && S.route.bookId) { e.preventDefault(); return undo(); }
    if (typing) {
      if (t.id === 'find-q' && key === 'Enter') { e.preventDefault(); findGo(e.shiftKey ? -1 : 1); }
      if (t.id === 'find-to' && key === 'Enter') { e.preventDefault(); if (!$('#find-pv').disabled) openPreview(); }
      if ((t.id === 'chat-in' || t.id === 'chat-in-rail' || t.id === 'chat-in-doc') && key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(t.value, { doc: t.closest('.composer').dataset.doc }); }
      if (t.classList?.contains('dp') && key === 'Enter') e.preventDefault();
      if (t.id === 'dver-name' && key === 'Enter') { e.preventDefault(); ACT['dver-save'](); }
      if (t.id === 'edit-in' && key === 'Enter') { e.preventDefault(); ACT['edit-ok']({ dataset: { id: B().editing } }); }
      if (t.id === 'note-in' && key === 'Enter' && ctrl) { e.preventDefault(); ACT['note-ok'](); }
      if (t.id === 'ver-name' && key === 'Enter') { e.preventDefault(); ACT['ver-save'](); }
      if (t.id === 'rw-after' && key === 'Enter') { e.preventDefault(); if (ctrl) ACT['rw-ok'](); }
      if (t.id === 'rw-ask' && key === 'Enter' && !e.shiftKey) { e.preventDefault(); ACT['rw-go'](); }
      return;
    }
    if ((key === 'Enter' || key === ' ') && t.matches?.('.opt, .row.click, .ov-row, .vrow')) { e.preventDefault(); t.click(); return; }
    if (ms && t.id === 'mlist') {
      const b = B(), order = focusables(b), i = order.indexOf(b.cur), k = key.toLowerCase(), m = b.marks.find((x) => x.id === b.cur);
      if ((key === 'ArrowDown' || k === 'j' || key === 'ArrowUp' || k === 'k') && curGone(b)) { e.preventDefault(); setCur(eyeStart(b)); }
      else if (key === 'ArrowDown' || k === 'j') { e.preventDefault(); setCur(order[Math.min(order.length - 1, i + 1)] ?? order[0]); }
      else if (key === 'ArrowUp' || k === 'k') { e.preventDefault(); setCur(order[Math.max(0, i - 1)] ?? order[0]); }
      else if (key === 'Enter') { e.preventDefault(); if (b.cur?.startsWith('s:')) ACT.stack({ dataset: { key: b.cur.slice(2) } }); else if (m) ACT.toggle({ dataset: { id: m.id } }); }
      else if (k === 'a' && m && !ctrl) { e.preventDefault(); decide([m.id], 'accept'); }
      else if (k === 'r' && m && !ctrl) { e.preventDefault(); decide([m.id], 'reject'); }
    }
  }

  /* ───────── 启动 ───────── */
  function boot() {
    buildShell(); applyChrome(); renderProto(); bind();
    const h = location.hash.replace(/^#\//, '').split('/'), book = SAMPLES.find((b) => b.id === h[0]);
    go(book ? { page: PAGES[h[1]] ? h[1] : 'manuscript', bookId: book.id } : { page: GLOBAL[h[0]] || h[0] === 'series' ? h[0] : 'library' });
    document.fonts?.ready.then(() => { if (S.route.page === 'manuscript') { replace(); renderTrack(); drawLink(); } moveInk($('#tabs'), '[aria-current="page"]'); $$('.seg', wsPage).forEach((s) => moveInk(s, '[aria-pressed="true"]')); });
    addEventListener('hashchange', () => { const h = location.hash.replace(/^#\//, '').split('/'), bk = SAMPLES.find((b) => b.id === h[0]); go(bk ? { page: PAGES[h[1]] ? h[1] : 'manuscript', bookId: bk.id } : { page: GLOBAL[h[0]] || h[0] === 'series' ? h[0] : 'library' }); });
    window.__ai7 = { S, B, go, ACT, decide, undo, setCur, focusables };
  }
  boot();
})();
