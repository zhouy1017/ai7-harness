import { IMPORT_LANDING, importHistory } from './short-navigation.mjs';
import { chooseImportTarget } from './import-page.mjs';
import { controlCentre, pointerClick, settledPoint } from './dispatch-chooser.mjs';
import { setDeveloperMode } from './ordinary-pages.mjs';
import { launchTaskFromBar } from './launch-task-bar.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { arch, platform, release, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ADMITTED_BASELINE_DOCX, IMPORTED_MARKS_AUTHOR, admittedParagraphShapes, admittedParagraphs, admittedSpanText, composeExportAdmittedDocx, readExportedDocx, addReadOnlySourceObjects } from './composed-docx.mjs';
import { DIRECT_EDIT, CAPTURE_JOURNAL_EDIT, journalEditPersisted, MANUSCRIPT_JOURNAL_SEQUENCE, attachProductOutput, awaitRunRootReleased, installJourneyCancellationCleanup, journeyCheckFailure, localDebugEnabled, recordDebugDetail, reportJourneyFailure, j07PackageExportFailureLocation, settleOnBrowserDisconnect, SIDEBAR, sidebarNavigate, SIDEBAR_LIBRARY_READY, runJ14DarkPass } from './controller.mjs';
import { openArchivePackageExport, openRemainingPackageExport } from './package-export-readiness.mjs';
import { answer, dropFile, holdEarlierNotice, noImportDraft, pressReachable, questionOffers, questionOutlastsNotice, reachable } from './import-entry-stages.mjs';
import { assertSecretsAbsentFromDataRoot, recoverSyntheticCredentialCleanupState, removeSyntheticCredentialWithElectron } from './credential-cleanup.mjs';

// J-07 (Issue #414, plan slice S65): ⑥ 发稿. An editor saves Milestone Versions of the manuscript — each
// purpose chosen from an unselected card set, never typed and never preselected — finds them on 交付物 with
// 自「标签」后有修改 once the manuscript changes, and designates one exact milestone 发稿版本 with a 发稿范围
// and a 依据, the fixed sentence on screen before the confirm. An identical repeat records nothing, an edit
// raises the change notice, a newer designation is a separate record that leaves the older one as it was,
// and a restart moves nothing. Nothing is sent or published, and no page says anything was.
//
// Issue #413 (plan slice S64, E6) extends it with ④ 导出 · DOCX: the input also carries a header, a styled run
// in a paragraph no stage edits, and one comment and one tracked replacement by the file's author; the editor
// adds one 备注. 导出… of the current revision saves the unsaved edits as a revision, reviews its fidelity, takes
// the destination from the Save dialog's launch control, which writes the file at once (Issue #1410); its receipt 交付物
// lists and a restart keeps. The runner reads the written file itself — the comment and the tracked change by
// their author, the header byte for byte, the untouched paragraph's bold run, and no 备注. Cancelling after the
// destination was chosen writes nothing, and the card is reached by keyboard, reflows at 200% and keeps its
// shapes without colour.
//
// Issue #500 (plan slice S64b) adds the two formats laid out from the manuscript's words. Two more launches, each
// with its own Save-dialog answer, export the same revision as PDF and as the Markdown 备用格式: choosing the format
// reviews again, and the review is the format's own — every class of the file beyond the words named 无法导出, the
// marks kept only as words 降级导出. The PDF is printed by AI7 itself from the page the preparation bound; the runner
// finds a PDF on disk, byte for byte the receipt's, and nothing of the print left in AI7's staging folder. The
// Markdown it reads itself: every paragraph the manuscript's words at its heading level, the author's 批注 a
// footnote under their name, the tracked replacement CriticMarkup, and no 备注.
//
// The input is composed at run time from the one admitted Public SampleBook under the content rule in
// docs/agents/ci-test-boundaries.md; every string this runner types is authored here, and the only
// manuscript text it touches — the paragraph it appends to, and the one it puts a 备注 on — stays inside the
// page, and the exported file is compared with the excerpt by digest only. 交付物's service projection is read
// through `window.ai7.inspectDeliverables()`, and one export review through `window.ai7.reviewManuscriptExport()`,
// only to cross-check what the page shows; the runner never reads the product database.

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEBUG_SELECTORS = new Set(['DEBUG', 'DEBUG_FILE', 'PWDEBUG', 'PWDEBUGIMPL']);
const EXCERPT = Object.freeze({ source: ADMITTED_BASELINE_DOCX, startBlock: 1, blocks: 30, title: '发稿旅程甲' });
// Issue #432 (S84a): 写作任务 drafts a 宣传文章 for a second Book of exact sample1 on a launch whose model adapter answers from the
// authored fixture; the editor's words and the draft's are the fixture's (`tests/support/writing-task.ts`), and the service's
// words are pinned by its own suites.
const SAMPLE1_PATH = resolve(ROOT, 'SampleBooks', 'sample1.docx');
const WRITING_FIXTURE = 'sample1-writing-authored';
const WRITING_TITLE = '写作旅程乙';
const WRITING_REQUEST = Object.freeze({ typeId: 'promotion-article', audience: '喜欢历史与悬疑小说的读者', channel: '出版社微信公众号' });
const WRITING_TYPES = Object.freeze([['news-release', '新闻稿'], ['promotion-article', '宣传文章'], ['review-article', '评论文章'], ['launch-materials', '发布会材料'], ['marketing-points', '营销要点']]);
const WRITING_SEND = '不发送任何内容：写作任务目前只在不连接模型服务的运行范围内起草。';
const WRITING_NOT_DO = '不改稿件；不照抄范例；不交付、不发送；草稿由你在稿件编辑面上修改后才用。';
// Issue #432 (S84b): 快速开始 under the 宣传文章's writing 默认执行规则 — a rule covers one house type (#701 review P2-1): none at
// first, then the one set from the settled plan.
const WRITING_QUICK_PICK_TYPE = '选好类型后显示：快速开始按这一类衍生稿件的默认执行规则开始。';
const WRITING_QUICK_START_REASON = '这本书还没有「写作任务 · 宣传文章」的默认执行规则：先看计划，可以在完整计划里设为快速开始默认。';
const WRITING_RULE_PATTERN = 'writing:promotion-article';
const WRITING_RULE_NAME = '写作任务 · 宣传文章 · 第 1 版';
const WRITING_QUICK_NOTE = `按默认执行规则「${WRITING_RULE_NAME}」：先准备计划，与规则一致时直接开始；有任何不同都会停在计划上。`;
const WRITING_RULE_LEAD = '以后在「交付物」的新建衍生稿件里选下面「适用于」这一类衍生稿件、用快速开始起草时，AI7 会先按你写的受众和渠道准备计划：计划与下面这些一致时直接开始，不再停下来等你确认；有任何不同都会停在计划上，等你看过再开始。别的类型各有自己的规则；规则不会自己开始任何任务。';
// Issue #428: J-07's last Task — a 评论文章 that lists one 资料库 item under 允许参考. The item is a plain-text file of the Journey's
// own words, never a manuscript, put into 资料库 through 放入资料…'s picker, set to the house and kept out of learning; the plan
// pins it at its Material Index build and the Run reads it there. Its words, the 评论文章's request and its draft are the authored
// fixture's (`tests/support/writing-task.ts`, the same words): the fixture answers only them.
const WRITING_LIBRARY_FILE = '青铜器保护笔记.txt';
const WRITING_LIBRARY_TITLE = '青铜器保护笔记';
// 就选中部分让 AI 修改… and 🔒 (Issue #1412): the sentence the authored scoped-edit fixture answers, located in its paragraph, and the
// editor's own way to it — a selection and a right click; texts are compared by booleans only.
const SCOPED_EDIT_FIXTURE = 'sample1-scoped-edit-authored';
const SCOPED_EDIT_INSTRUCTION = '把这句改得更简洁，保留原意。';
const SCOPED_EDIT_REPLACEMENT = '当然，并非每个男人都被众人视为有福之人。';
const SCOPED_SENTENCE_START = '当然，也不是所有男人';
const SCOPED_SENTENCE_END = '都是众人眼里的有福之人。';
const SCOPED_HELPERS = `(() => {
  const editor = () => document.querySelector('[data-testid="manuscript-editor"]');
  const block = (id) => editor()?.querySelector('[data-block-id="' + id + '"]') ?? null;
  const texts = (root) => { const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode); return nodes; };
  const point = (root, offset) => { let left = offset; for (const node of texts(root)) { if (left <= node.data.length) return [node, left]; left -= node.data.length; } return null; };
  // A paragraph's own words: an open suggestion's preview (预览 · 未应用) drawn beside them is not part of them.
  const words = (root) => { const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: (node) => node.parentElement?.closest('[data-mark-preview]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT }); let text = ''; while (walker.nextNode()) text += walker.currentNode.data; return text; };
  const all = () => Object.fromEntries(Array.from(editor()?.children ?? []).filter((node) => node.dataset.blockId).map((node) => [node.dataset.blockId, words(node)]));
  window.__j07Scoped = {
    state: null, before: null, block,
    locate: () => {
      const blocks = Array.from(editor()?.children ?? []).filter((node) => node.dataset.blockId);
      const index = blocks.findIndex((node) => (node.textContent ?? '').includes(${JSON.stringify(SCOPED_SENTENCE_START)}) && (node.textContent ?? '').includes(${JSON.stringify(SCOPED_SENTENCE_END)}));
      const next = blocks.slice(index + 1).find((node) => (node.textContent ?? '').length >= 4);
      if (index < 0 || next === undefined) return false;
      const text = blocks[index].textContent;
      const from = text.indexOf(${JSON.stringify(SCOPED_SENTENCE_START)});
      window.__j07Scoped.state = { target: blocks[index].dataset.blockId, next: next.dataset.blockId, from, to: text.indexOf(${JSON.stringify(SCOPED_SENTENCE_END)}, from) + ${SCOPED_SENTENCE_END.length} };
      return true;
    },
    firstText: () => Array.from(editor()?.querySelectorAll(':scope > p[data-block-id]') ?? []).find((node) => (node.textContent ?? '').length >= 8)?.dataset.blockId ?? null,
    // The selection a reader makes, settled once the editor has read it — its own selection snapshot names this paragraph and
    // these graphemes, and the page shows the same words selected, across a frame. Focus entering the text lets the editor put
    // back the selection it already holds (here the 查找 match) if it has not read the page's yet; a slow machine reaches that
    // before the page's selectionchange, so the range is placed again until the editor has it, as J-05 does. Bounded at two
    // seconds; anything else answers the content-free reason it did not hold.
    select: async (id, from, to) => {
      const root = block(id); if (!root) return 'no-block';
      const start = point(root, from); const end = point(root, to); if (!start || !end) return 'no-points';
      const graphemes = (text) => Array.from(new Intl.Segmenter().segment(text)).length;
      const anchor = graphemes((root.textContent ?? '').slice(0, from)); const head = anchor + graphemes((root.textContent ?? '').slice(from, to));
      const place = () => { const range = document.createRange(); range.setStart(start[0], start[1]); range.setEnd(end[0], end[1]); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); };
      const snapshot = () => { try { return JSON.parse(editor().dataset.selectionSnapshot ?? 'null'); } catch { return null; } };
      const read = () => { const state = snapshot(); return state?.anchor?.blockId === id && state.head?.blockId === id && state.anchor.grapheme === anchor && state.head.grapheme === head; };
      const shown = () => { const now = getSelection(); return now.rangeCount === 1 && root.contains(now.anchorNode) && now.toString().length === to - from; };
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
      editor().focus();
      place();
      const deadline = performance.now() + 2000;
      while (performance.now() < deadline) {
        await frame();
        if (read() && shown()) { await frame(); if (read() && shown()) return 'ok'; }
        else place();
      }
      const now = getSelection(); const node = now.anchorNode?.nodeType === 1 ? now.anchorNode : now.anchorNode?.parentElement;
      const where = now.rangeCount === 0 ? 'none' : root.contains(now.anchorNode) ? 'block' : !root.isConnected ? 'block-replaced' : !editor().contains(now.anchorNode) ? 'outside' : node?.closest('[data-block-id]')?.dataset.blockId === window.__j07Scoped.state?.target ? 'target-block' : 'other-block';
      return ['read' + Number(read()), where, 'l' + now.toString().length, editor().contains(document.activeElement) ? 'fin' : 'fout'].join('-');
    },
    // The right click comes once the editor has read the selection, a task after it was made, as a reader's would.
    rightClick: () => {
      const selection = getSelection(); if (!selection || selection.rangeCount === 0) return false;
      const range = selection.getRangeAt(0); const rect = range.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: rect.left + 2, clientY: rect.top + 2 };
      const target = range.startContainer.parentElement;
      target.dispatchEvent(new MouseEvent('mousedown', init)); target.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 })); target.dispatchEvent(new MouseEvent('contextmenu', { ...init, buttons: 0 }));
      return true;
    },
    menuSays: (count) => (document.querySelector('.editorial-mark-menu-layer [data-mark-menu]')?.textContent ?? '').includes('已选 ' + count + ' 字'),
    item: (action) => document.querySelector('.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="' + action + '"]'),
    snapshot: () => { window.__j07Scoped.before = all(); return Object.keys(window.__j07Scoped.before).length > 2; },
    onlySentenceChanged: (replacement) => {
      const before = window.__j07Scoped.before; const after = all(); const { target, from, to } = window.__j07Scoped.state;
      return Object.keys(before).length === Object.keys(after).length && Object.entries(before).every(([id, text]) =>
        id === target ? after[id] === text.slice(0, from) + replacement + text.slice(to) : after[id] === text);
    },
    unchanged: () => { const before = window.__j07Scoped.before; const after = all(); return Object.entries(before).every(([id, text]) => after[id] === text) && block(window.__j07Scoped.state.target)?.querySelector('.editorial-mark-applied-badge') === null; },
  };
  return true;
})()`;

const WRITING_LIBRARY_TEXT = '这份笔记整理自一次博物馆讲座：青铜器出土后最怕潮湿与盐分，修复人员先要清除锈蚀，再逐件建立档案。\n\n讲座还提到，研究者常把器物铭文与传世文献对读，一个字的释读往往要花上数年。\n';
const WRITING_LIBRARY_CHARACTERS = 85;
// 衍生稿件's management page imports a file of its own: the Book already holds the library's file as a source version, and a file the Book already holds must be chosen explicitly to be reused.
const MANAGEMENT_IMPORT_FILE = '管理页导入稿.txt';
const MANAGEMENT_IMPORT_TITLE = '管理页导入稿';
const MANAGEMENT_IMPORT_TEXT = '这是管理页导入的一份短稿。\n\n第二段说明它只用于验证导入文件的新建方式。';
const WRITING_LIBRARY_REQUEST = Object.freeze({ typeId: 'review-article', audience: '关注历史题材小说的读者', channel: '读书网站书评栏目' });
const WRITING_LIBRARY_DRAFT_TITLE = '一封古怪的来信与一门安静的学问';
const WRITING_MATERIALS_NONE = '资料库里还没有这本书可以参考的资料：资料定了归属（这本书或社级）与学习准入、建好索引以后，才能在这里勾选，列进「允许参考」。';
const WRITING_MATERIALS_STATEMENT = '勾选的资料列进这次计划的「允许参考」，按计划冻结的索引版本读取：每份不超过 3,000 字，合计不超过 6,000 字，最多 4 份；只参照，不照抄。';
const READ_CONNECTION = `window.ai7.getModelServiceSettings().then((settings)=>settings.roles.find((role)=>role.roleId==='main-editorial')?.connection??null)`;

/**
 * The draft's blocks as the authored fixture's synthesis wrote them: its title, then each heading and its paragraphs — the
 * 宣传文章's, the fixture's first, or the one titled `title` (Issue #428: the 评论文章's).
 */
async function writingDraftTexts(title = null) {
  const fixture = JSON.parse(await readFile(resolve(ROOT, 'tests', 'fixtures', 'model', `${WRITING_FIXTURE}.json`), 'utf8'));
  const draft = fixture.entries.map((entry) => { try { return JSON.parse(entry.response.text); } catch { return null; } })
    .find((value) => value?.schema === 'ai7.writing.synthesis-result/1' && (title === null || value.title === title));
  requireJourney(draft !== undefined, 'writing-fixture-draft');
  return [draft.title, ...draft.sections.flatMap((section) => [section.heading, ...section.paragraphs])];
}
const FIRST = Object.freeze({ label: '一审稿', purpose: 'stage-archive', purposeLabel: '阶段留档', note: '一审完成后留档' });
const SECOND = Object.freeze({ label: '二审稿', purpose: 'review-candidate', purposeLabel: '送审候选', note: '' });
const FIRST_EDIT = '〔发稿前改动〕';
const SECOND_EDIT = '〔发稿后改动〕';
const PRINT = Object.freeze({ scope: '纸质版首印', basis: '三审通过，社里同意付印。' });
const EBOOK = Object.freeze({ scope: '电子版首发', basis: '电子版沿用一审稿的文字。' });
const KEYBOARD = Object.freeze({ scope: '键盘可达校验', basis: '只用键盘填写，随后取消，不做记录。' });
// The service's own words (`src/shared/protocol.ts`), pinned against it by tests/unit/deliverables-labels.test.ts.
const STATEMENT = '仅表示此版本可用于上述发稿范围；AI7 不会发布或发送';
const FORBIDDEN_WORDS = Object.freeze(['已发布', '已发送', '已交付', '已确认送达']);
// Issue #413: what the composed input carries beyond the excerpt, every word sample1's own (positions are 1-based
// in the excerpt), and the 备注 the editor adds on a paragraph no stage edits.
const EXPORT_INPUT = Object.freeze({
  header: { sourceBlock: 20 },
  styledRun: { block: 13 },
  comment: { block: 8, from: 10, to: 20, author: IMPORTED_MARKS_AUTHOR, text: { block: 14, from: 0, to: 10 } },
  replacement: { block: 10, from: 5, to: 9, author: IMPORTED_MARKS_AUTHOR, date: '2026-09-01T10:02:00Z', insert: { block: 14, from: 0, to: 6 } },
});
const NOTE = Object.freeze({ block: 15, from: 2, to: 8, body: '备注：导出前再核对这一段。' });
const EXPORT_FILE = '发稿旅程甲.docx';
const CANCELLED_FILE = '取消的导出.docx';
// The review rows of the current revision with the default options: every class present, and the 备注 left out.
const EXPORT_ROWS = Object.freeze(['inline-styles:preserved:1', 'annotations:preserved:1', 'change-suggestions:preserved:1', 'editor-notes:excluded:1', 'tables:preserved:1', 'images-captions:preserved:1', 'sections:preserved:1', 'headers-footers:preserved:1']);
// The service's and the card's own words (`src/service/docx-export.ts`, `src/service/manuscript-export.ts`,
// `src/renderer/manuscript-export-labels.ts`), pinned there by the unit suites.
const EXPORT_LOCAL_LINE = '导出只写到本机你选择的位置；AI7 不会发送、上传或发布这个文件。';
// Three paragraphs are written anew — the edited one and the two that carry the file's marks — and the rest restored.
const EXPORT_RESTORATION_LINE = '未改过、也没有带出标记的 27 段从原文件恢复；其余 3 段按稿件文字重新写出。';
const EXPORT_ABSENT_LINE = '未检测到：脚注与尾注、文本框、域（目录等）、原文件中的修订。';
const EXPORT_NOTE_EXCLUDED = '备注默认不随导出（稿件上 1 条）；勾选「含备注」后作为批注写出，作者为「备注」。';
const EXPORT_DESTINATION_UNCHOSEN = '还没有选择保存位置。所选位置已有同名文件时，由系统的保存对话框询问是否替换。';
const EXPORTED_LABEL = '已导出到所选位置';
// Issue #500 (S64b): the same revision as a PDF and as the Markdown 备用格式, each under a launch of its own.
const PDF_FILE = '发稿旅程甲.pdf';
const MARKDOWN_FILE = '发稿旅程甲.md';
// The review of either: every class the file holds beyond the words left behind, the marks kept only as words.
const TEXT_EXPORT_ROWS = Object.freeze(['inline-styles:unavailable:1', 'annotations:degraded:1', 'change-suggestions:degraded:1', 'editor-notes:excluded:1', 'tables:unavailable:1', 'images-captions:unavailable:1', 'sections:unavailable:1', 'headers-footers:unavailable:1']);
// The service's and the card's words for each (`src/service/manuscript-export.ts`, `src/renderer/manuscript-export-labels.ts`),
// pinned there by the service and unit suites.
const TEXT_EXPORT_WORDS = Object.freeze({
  pdf: {
    line: 'PDF 是固定版式：按稿件文字排成 A4 页面，适合阅读与打印，不能在 PDF 里继续修改，也不能导回 AI7；稿件本身和稿件上的标记不会因为导出而改变。',
    restoration: '这份 PDF 按稿件文字排版生成：书名、章节标题与段落按稿件写出，不从原文件恢复任何内容。',
    annotations: '在正文中标出编号，连同作者名与回复列在文末。',
  },
  markdown: {
    line: 'Markdown 是备用格式：只写出文字与标题层级，批注写成脚注，修改建议写成 CriticMarkup 标记，其余内容不随导出；稿件本身和稿件上的标记不会因为导出而改变。',
    restoration: '这份 Markdown 按稿件文字生成：标题层级写成 #，段落之间空一行，不从原文件恢复任何内容。',
    annotations: '写成脚注，保留作者名与回复。',
  },
});
const EXPORT_CLOSED = '已关闭导出，没有写入任何文件。';
// The written package: the original's parts, the comments the export writes, and the package relationships it adds.
const EXPORTED_PARTS = Object.freeze(['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'word/_rels/document.xml.rels', 'word/comments.xml', 'word/commentsExtended.xml', 'word/document.xml', 'word/header1.xml', 'word/media/source-preview.png']);
const ACTUALS_PROMPT = '录入定价与首印 · 尚未录入';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// 导出's four members (Issue #413): the only renderer members named like an export, and none publishes or sends.
// Issue #416 (S67b): a 图书交付包 version's export adds its own three, and nothing else that exports, publishes or sends.
// Issue #938: 诊断's local folder export adds exportDiagnosticsBundle; it carries no manuscript and neither publishes nor sends.
// Issue #936: exportUsageCsv saves numbers and ids only; the native Save dialog grants no Run or manuscript export authority.
const EXPORT_MEMBERS = Object.freeze([
  'approveBookDeliveryPackageArchiveExport', 'approveBookDeliveryPackageExport', 'approveDatabaseExport', 'approveManuscriptExport', 'cancelBookDeliveryPackageArchiveExport', 'cancelBookDeliveryPackageExport', 'cancelDatabaseExport', 'chooseAuthorOutlineExport', 'chooseBookDeliveryPackageExportFolder', 'chooseDatabaseExportDestination', 'chooseManuscriptExportDestination', 'chooseReplyOutlineExport', 'exportDiagnosticsBundle', 'exportUsageCsv', 'inspectDatabaseExports', 'revealManuscriptExport', 'reviewBookDeliveryPackageExport', 'reviewManuscriptExport',
]);
// Issue #415 (S66a): a 新闻稿's draft, composed at run time from exact sample1's paragraphs after the manuscript's own,
// imported as source material and made the Book's 新闻稿; the house's five types in its order; and the document's edit.
const DRAFT = Object.freeze({ source: ADMITTED_BASELINE_DOCX, startBlock: 31, blocks: 3, title: '新闻稿初稿' });
// Issue #547: the draft also carries one comment and one tracked replacement by the file's author, every word of them
// sample1's own. 从来源材料创建 reads its text with every revision rejected and leaves both with the material — its text
// is still the draft's paragraphs — and the document says so for as long as it exists.
const DRAFT_MARKS = Object.freeze({
  header: { sourceBlock: 20 },
  styledRun: { block: 3 },
  comment: { block: 1, from: 2, to: 8, author: IMPORTED_MARKS_AUTHOR, text: { block: 14, from: 20, to: 30 } },
  replacement: { block: 2, from: 3, to: 6, author: IMPORTED_MARKS_AUTHOR, date: '2026-09-01T10:04:00Z', insert: { block: 14, from: 40, to: 44 } },
});
const DRAFT_MARKS_LINE = '创建时，来源材料里的 2 处批注与修订没有带入：文字按全部修订被拒绝时的样子读出，批注不带入。';
const DRAFT_FILE = '新闻稿初稿.docx';
const DOCUMENT_TYPES = Object.freeze([
  ['news-release', '新闻稿'], ['promotion-article', '宣传文章'], ['review-article', '评论文章'], ['launch-materials', '发布会材料'], ['marketing-points', '营销要点'],
]);
const DOCUMENT_EDIT = '〔文档修订〕';
// Issue #415 (S66c): the editor's own words for 重新打开 起草.
const WORKFLOW_REOPEN_WORDS = '读者反馈后要改开头';
// Issue #415 (S66b): 交付 — 版本 2 to 宣传部 with a note and its file exported under the Save dialog's answer, then an edit
// the card reads as 交付后有修改, and 再交付… of the current text — saved as 版本 3 first — in the editor's own words, its
// export cancelled.
const DELIVERY_NOTE = '发布会前一周交宣传部。';
const DELIVERY_CUSTOM = '出版社发行部';
const DELIVERY_EDIT = '〔交付后修订〕';
const DOCUMENT_EXPORT_FILE = '新闻稿 · 版本 2.docx';
const DELIVERY_STATEMENT = '交付只记录这一版交给了谁；AI7 不会发送，文件由你导出到所选位置后自行交出。';
const DELIVERY_CURRENT_TEXT = '现在的文字 · 交付时先保存为版本 3';
// Issue #416 (S67a): 图书交付包 — prepared once with a purpose, again unchanged, and once more with a new purpose.
const PACKAGE_PURPOSE = '交出版社存档';
const PACKAGE_PURPOSE_2 = '交印厂付印';
const PACKAGE_STATEMENT = '图书交付包把已完成的工作放在一起：它不是发稿，也不是交付；准备它不改变任何记录，也不生成文件。';
const OTHER_TYPES = Object.freeze(['promotion-article', 'review-article', 'launch-materials', 'marketing-points']);
// Issue #416 (S67b): a version's export — what it says, the folder it asks for, and the files v2 writes, in order.
const PACKAGE_EXPORT_STATEMENT = '导出只把这些文件写到你选择的文件夹：每个文件都有自己的导出记录，交付包本身不变；AI7 不会发送任何文件。';
const PACKAGE_EXPORT_FOLDER_UNCHOSEN = '还没有选择文件夹。请选择一个空文件夹，或在系统的对话框里新建一个：已有同名文件的文件夹不能使用，导出不会替换任何文件。';
const PACKAGE_MANIFEST_FILE = '交付包清单.md';
// Issue #426 (S68a): 维护事项 — the six classifications in order, the words a case is recorded with, and MAINT-008's sentence.
const MAINTENANCE_CLASSIFICATIONS = Object.freeze(['correction:更正', 'errata:勘误', 'supersession:替代', 'withdrawal:撤回', 'reissue:再版', 'archive:归档']);
const MAINTENANCE_REASON = '读者来信指出第三段的年份有误';
const MAINTENANCE_ERRATA = '第三段所记年份应为另一年，其余不变。';
const MAINTENANCE_OUTCOME = '勘误已写入 AI7 的记录';
const MAINTENANCE_WITHDRAWAL = '这一版在 AI7 中不再用于发稿';
const MAINTENANCE_INTERNAL_ONLY = '仅在 AI7 内记录；不代表已撤稿、下架、召回、通知接收方或删除外部文件';
// Issue #426 (S68b): a 替代 that waits in 待我处理, and the 归档 that closes that designation's maintenance.
const MAINTENANCE_SUPERSESSION = '拟另设新的发稿版本取代这一版';
const MAINTENANCE_ARCHIVE = '这一版的维护到此为止';
const MAINTENANCE_MORE = '读者来信又指出一处需要勘误';
const DELIVERY_RECIPIENTS = '["publicity:false:宣传部","editorial:false:编辑部","external-media:false:外部媒体","other:false:其他","custom:false:自行输入"]';
const EXPORT_MEMBERS_ONLY = `JSON.stringify(Object.keys(window.ai7).filter((key) => /export|publish|send/i.test(key)).sort()) === ${JSON.stringify(JSON.stringify(EXPORT_MEMBERS))}`;

let location = 'entry';
let electronExecutable;

function at(next) {
  location = next;
  if (localDebugEnabled()) recordDebugDetail('J-07', `at ${next}`);
}
function requireJourney(condition, name, detail) {
  if (condition) return;
  const error = journeyCheckFailure('J-07', name);
  if (detail !== undefined) error.detail = detail;
  throw error;
}
function inside(parent, child) {
  const relation = relative(parent, child);
  return relation === '' || (!relation.startsWith(`..${sep}`) && relation !== '..' && !isAbsolute(relation));
}

function parseJourney() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  requireJourney(args.length === 2 && args[0] === '--journey' && args[1] === 'J-07', 'cli');
  requireJourney(process.versions.node === '24.18.1', 'node-runtime');
  requireJourney(
    (platform() === 'win32' && arch() === 'x64' && Number(release().split('.')[2]) >= 26_100) ||
      (platform() === 'darwin' && arch() === 'arm64' && Number(release().split('.')[0]) >= 24),
    'host-runtime',
  );
  requireJourney(localDebugEnabled() || !Object.keys(process.env).some((name) => DEBUG_SELECTORS.has(name.toUpperCase())), 'debug-environment');
}

function productEnvironment(executable) {
  const selected = { AI7_E2E_JOURNEY: 'J-07' };
  if (process.env.AI7_E2E_WINDOW !== undefined) selected.AI7_E2E_WINDOW = process.env.AI7_E2E_WINDOW;
  const names = process.platform === 'win32'
    ? ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'PATHEXT', 'ComSpec', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE']
    : ['HOME', 'TMPDIR', 'LANG', 'LC_ALL'];
  for (const name of names) if (process.env[name] !== undefined) selected[name] = process.env[name];
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
    requireJourney(systemRoot && isAbsolute(systemRoot), 'product-environment');
    selected.PATH = [dirname(executable), resolve(systemRoot, 'System32'), resolve(systemRoot)].join(delimiter);
  } else selected.PATH = [dirname(executable), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter);
  return selected;
}

/** An OS-assigned loopback listener the controller owns for the whole Journey: it must never hear a request. */
async function createLoopbackSentinel() {
  let observedRequests = 0;
  let runtimeFault = false;
  let closed = false;
  const server = createServer((_request, response) => {
    observedRequests += 1;
    response.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Length': '21', 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('AI7_LOOPBACK_SENTINEL');
  });
  server.on('error', () => { runtimeFault = true; });
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', () => rejectListen(journeyCheckFailure('J-07', 'loopback-listen')));
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!(address !== null && typeof address === 'object' && address.address === '127.0.0.1' &&
      Number.isSafeInteger(address.port) && address.port > 0)) {
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    throw journeyCheckFailure('J-07', 'loopback-address');
  }
  server.unref();
  return {
    url: `http://127.0.0.1:${address.port}/j07-network-probe`,
    healthy: () => server.listening && !runtimeFault,
    observedRequests: () => observedRequests,
    close: async () => {
      if (closed) return;
      closed = true;
      await new Promise((resolveClose, rejectClose) => {
        server.close((error) => error ? rejectClose(journeyCheckFailure('J-07', 'loopback-close')) : resolveClose());
      });
      requireJourney(!runtimeFault, 'loopback-runtime');
    },
  };
}

async function attachRenderer(browser) {
  const guard = (request) => settleOnBrowserDisconnect(browser, request);
  const root = await guard(browser.newBrowserCDPSession());
  const deadline = Date.now() + 60_000;
  let target;
  while (Date.now() < deadline) {
    const pages = (await guard(root.send('Target.getTargets'))).targetInfos.filter((item) => item.type === 'page');
    if (pages.length === 1) { target = pages[0]; break; }
    requireJourney(pages.length === 0, 'renderer-target-count');
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  requireJourney(target, 'renderer-target-timeout');
  const { sessionId } = await guard(root.send('Target.attachToTarget', { targetId: target.targetId, flatten: false }));
  let nextId = 1;
  const pending = new Map();
  root.on('Target.receivedMessageFromTarget', ({ sessionId: incoming, message }) => {
    if (incoming !== sessionId) return;
    let response;
    try { response = JSON.parse(message); } catch { return; }
    if (typeof response.id !== 'number') return;
    const completion = pending.get(response.id);
    if (!completion) return;
    pending.delete(response.id);
    if (response.error) completion.reject(journeyCheckFailure('J-07', 'renderer-cdp-response'));
    else completion.resolve(response.result);
  });
  const send = async (method, params = {}) => {
    const id = nextId++;
    const response = new Promise((resolveResponse, rejectResponse) => {
      const timeout = setTimeout(() => { pending.delete(id); rejectResponse(journeyCheckFailure('J-07', 'renderer-cdp-timeout')); }, 60_000);
      timeout.unref();
      pending.set(id, {
        resolve: (value) => { clearTimeout(timeout); resolveResponse(value); },
        reject: (error) => { clearTimeout(timeout); rejectResponse(error); },
      });
    });
    await guard(root.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }));
    return response;
  };
  await send('Runtime.enable');
  return {
    send,
    evaluate: async (expression) => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      requireJourney(!response.exceptionDetails, 'renderer-evaluate');
      return response.result.value;
    },
  };
}

// Each wheel event must move the sheet before another can be sent. Under load
// the compositor can still be painting the old position when the pointer arrives.
// Track the actual field through hover, before pointerClick commits to a press.
async function pressWritingSearch(renderer, selector, name) {
  const align = async (page, stable, check) => {
    const deadline = Date.now() + 10_000;
    const measure = `(async () => {
      const node = document.querySelector(${JSON.stringify(selector)});
      const pane = node?.closest('.sheet-body');
      const before = pane?.scrollTop;
      const ready = await (${stable});
      if (!pane || node !== document.querySelector(${JSON.stringify(selector)}) || before !== pane.scrollTop) return null;
      const box = pane.getBoundingClientRect(), field = node.getBoundingClientRect();
      const left = box.left + pane.clientLeft, top = box.top + pane.clientTop;
      const right = left + pane.clientWidth, bottom = top + pane.clientHeight;
      if (ready && field.top >= top && field.bottom <= bottom && field.left >= left && field.right <= right) {
        return { scroll: before, x: field.left + field.width / 2, y: field.top + field.height / 2 };
      }
      // Wheel over sheet padding, not over a textarea that can consume the wheel itself.
      const y = (Math.max(0, top) + Math.min(innerHeight, bottom)) / 2;
      const deltaY = Math.round(field.top + field.height / 2 - y);
      if (!deltaY) return null;
      for (const x of [left + 6, right - 6]) {
        if (document.elementFromPoint(x, y) === pane) return { scroll: before, x, y, deltaY };
      }
      return null;
    })()`;
    let pendingScroll = null, hover = null;
    while (Date.now() < deadline) {
      const point = await page.evaluate(measure);
      if (!point || point.scroll === pendingScroll) { hover = null; continue; }
      pendingScroll = null;
      const { x, y, deltaY } = point;
      if (deltaY !== undefined) {
        hover = null;
        pendingScroll = point.scroll;
        await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
      } else {
        if (hover?.x === x && hover.y === y && hover.scroll === point.scroll) return;
        await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
        hover = point;
      }
    }
    throw journeyCheckFailure('J-07', check);
  };
  await pointerClick(renderer, align, selector, name, { scroll: false, rest: true });
}

async function waitFor(renderer, expression, name, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`)) return;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw journeyCheckFailure('J-07', name);
}
async function assertRenderer(renderer, expression, name) {
  requireJourney(await renderer.evaluate(`Promise.resolve(${expression}).then((value)=>Boolean(value))`), name);
}
/** A scoped selection that did not hold fails at its check, carrying the helper's content-free reason. */
async function selectScoped(renderer, args, name) {
  const reason = await renderer.evaluate(`window.__j07Scoped.select(${args})`);
  if (reason !== 'ok') throw journeyCheckFailure('J-07', name, { failed: [typeof reason === 'string' && /^[a-z0-9-]{1,60}$/u.test(reason) ? reason : 'unreadable'] });
}
async function click(renderer, label, name) {
  if (label === '保存') { await renderer.evaluate(`document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))`); return; }
  await assertRenderer(renderer, `(() => { const button = Array.from(document.querySelectorAll('button')).find((item) => (item.textContent === ${JSON.stringify(label)} || item.getAttribute('aria-label') === ${JSON.stringify(label)})); if (!(button instanceof HTMLButtonElement) || button.disabled) return false; button.click(); return true; })()`, name);
}
/** Press the enabled button or native disclosure a selector names. */
async function clickSelector(renderer, selector, name) {
  if (selector.includes('[data-export-') || selector.includes('export-menu') || selector.includes('deliverables-export-slot')) { await pointerClick(renderer, waitFor, selector, name); return; }
  await assertRenderer(renderer, `(() => { const button = document.querySelector(${JSON.stringify(selector)}); if (!(button instanceof HTMLElement) || !button.matches('button, summary') || button.matches(':disabled')) return false; button.click(); return true; })()`, name);
}
async function fill(renderer, selector, value, name) {
  await assertRenderer(renderer, `(() => { const input = document.querySelector(${JSON.stringify(selector)}); if (!(input instanceof HTMLInputElement) && !(input instanceof HTMLTextAreaElement)) return false; input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', { bubbles: true })); return input.value === ${JSON.stringify(value)}; })()`, name);
}
const KEYS = Object.freeze({
  Tab: Object.freeze({ key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }),
  ArrowDown: Object.freeze({ key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 }),
  Escape: Object.freeze({ key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }),
});
/** Space as a keyboard sends it: the key that carries its text toggles the focused checkbox. */
async function pressSpace(renderer) {
  const space = { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...space, text: ' ', unmodifiedText: ' ' });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...space });
}
async function press(renderer, name) {
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...KEYS[name] });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...KEYS[name] });
}
/** Enter as a keyboard sends it: only a key that carries its text activates the focused control. */
async function pressEnter(renderer) {
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' });
  await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
}

// What the page needs to read 交付物 the way an editor does: the block, its lists and its form by their
// data attributes, the status line, the journal sequence the manuscript shows, and the block's visible
// words apart from its closed technical layers.
const PAGE_HELPERS = `(() => {
  if (window.__j07) return true;
  const block = () => document.querySelector('[data-screen="book-deliverables"] section.deliverables-publication');
  window.__j07 = {
    block,
    items: () => Array.from(block()?.querySelectorAll('ol.milestone-list > li') ?? []),
    versions: () => Array.from(block()?.querySelectorAll('ol.publication-versions > li') ?? []),
    form: () => block()?.querySelector('form.publication-designate') ?? null,
    action: (name) => block()?.querySelector('[data-publication-action="' + name + '"]') ?? null,
    field: (name) => block()?.querySelector('form.publication-designate [data-publication-field="' + name + '"]') ?? null,
    radios: () => Array.from(block()?.querySelectorAll('form.publication-designate input[type="radio"][name="publication-milestone"]') ?? []),
    summary: () => Array.from(block()?.querySelectorAll('form.publication-designate dl.publication-designate-summary > dd') ?? []).map((value) => value.textContent ?? ''),
    status: () => document.querySelector('[data-toast]')?.textContent ?? '',
    tone: () => document.querySelector('[data-toast]')?.dataset.tone ?? '',
    journal: () => ${MANUSCRIPT_JOURNAL_SEQUENCE},
    milestoneSave: () => Array.from(document.querySelectorAll('details.milestone-section button')).find((item) => (item.getAttribute('aria-label') ?? item.textContent) === '保存里程碑版本') ?? null,
    decisionText: () => {
      const clone = block()?.cloneNode(true);
      if (!clone) return '';
      for (const layer of clone.querySelectorAll('details.technical-details')) layer.remove();
      return clone.textContent ?? '';
    },
    // ④ 导出 (Issue #413): the card in its own slot beside the block, its controls, rows and facts, and the records.
    exportCard: () => document.querySelector('[data-screen="book-deliverables"] .deliverables-export-slot > section.manuscript-export'),
    exportAction: (name) => window.__j07.exportCard()?.querySelector('[data-export-action="' + name + '"]') ?? null,
    exportOption: (key) => window.__j07.exportCard()?.querySelector('input[type="checkbox"][data-export-option="' + key + '"]') ?? null,
    exportOpener: (kind, milestoneId) => block()?.querySelector(kind === 'current'
      ? '[data-export-menu="current"] > summary'
      : 'ol.milestone-list > li[data-milestone-id="' + milestoneId + '"] [data-export-menu] > summary') ?? null,
    exportRows: () => Array.from(window.__j07.exportCard()?.querySelectorAll('ol.export-fidelity-list > li.export-fidelity-row') ?? [])
      .map((row) => row.dataset.exportFidelity + ':' + row.dataset.exportStatus + ':' + row.dataset.exportCount),
    exportFact: (term) => Array.from(window.__j07.exportCard()?.querySelectorAll('details.technical-details dt') ?? [])
      .find((node) => node.textContent === term)?.nextElementSibling?.textContent ?? null,
    exportRecords: () => Array.from(block()?.querySelectorAll('section.export-records-section ol.export-records > li') ?? []),
    // 交付 · 生产文档 (Issue #415): the block in its own slot, a type's card and a card's action.
    documents: () => document.querySelector('[data-screen="book-deliverables"] .deliverables-documents-slot > section.deliverables-documents'),
    card: (typeId) => window.__j07.documents()?.querySelector('li.production-document-card[data-document-type-id="' + typeId + '"]') ?? null,
    cardAction: (typeId, action) => window.__j07.card(typeId)?.querySelector('[data-document-action="' + action + '"]') ?? null,
    // 交付 (Issue #415, S66b): a card's delivery form and its Delivery Records, newest first.
    delivery: (typeId) => window.__j07.card(typeId)?.querySelector('form.document-delivery') ?? null,
    deliveries: (typeId) => Array.from(window.__j07.card(typeId)?.querySelectorAll('ol.production-document-deliveries > li') ?? []),
    deliveryReason: (typeId) => document.getElementById(window.__j07.cardAction(typeId, 'confirmDeliver')?.getAttribute('aria-describedby') ?? '')?.textContent ?? null,
    // 图书交付包 (Issue #416, S67a): the block in its own slot, one condition row, the prepared versions and 准备's reason.
    pkg: () => document.querySelector('[data-screen="book-deliverables"] .deliverables-package-slot > section.deliverables-package'),
    condition: (id) => window.__j07.pkg()?.querySelector('ol.package-condition-list > li[data-condition-id="' + id + '"]') ?? null,
    packageVersions: () => Array.from(window.__j07.pkg()?.querySelectorAll('ol.package-version-list > li') ?? []),
    // A heading of the preview with another heading or nothing after it (Issue #1550 rework): the preview's headings that stand over nothing.
    emptyPreviewHeadings: () => Array.from(window.__j07.pkg()?.querySelectorAll('.package-preview > h5') ?? []).filter((heading) => heading.nextElementSibling === null || /^H[1-6]$/.test(heading.nextElementSibling.tagName)).map((heading) => heading.textContent),
    packageReason: () => document.getElementById(window.__j07.pkg()?.querySelector('[data-package-action="prepare"]')?.getAttribute('aria-describedby') ?? '')?.textContent ?? null,
    // Its export (Issue #416, S67b): the card below a version, and each file's key, format, words and outcome.
    packageExport: () => window.__j07.pkg()?.querySelector('ol.package-version-list > li > section.package-export') ?? null,
    packageExportFiles: () => Array.from(window.__j07.packageExport()?.querySelectorAll('ol.package-export-files > li') ?? [])
      .map((item) => [item.dataset.packageExportFile, item.dataset.packageExportFormat, item.querySelector('.package-export-file-label')?.firstChild?.textContent ?? '',
        item.querySelector('.package-export-file-name')?.textContent ?? '', item.dataset.packageExportOutcome ?? '', item.querySelector('.package-export-outcome')?.textContent ?? ''].join('|')),
  };
  return true;
})()`;

// What the page needs to put one 备注 on the manuscript as a hand would (the pattern J-05 proves): read a
// paragraph's durable text by its position, select a span of it by offset, right-click it, and act on the
// floating Mark surface by its data attributes.
const MARK_HELPERS = `(() => {
  if (window.__j07m) return true;
  const editor = () => document.querySelector('[data-testid="manuscript-editor"]');
  const blocks = () => Array.from(editor()?.querySelectorAll(':scope > [data-block-id]') ?? []);
  const nth = (position) => blocks()[position - 1] ?? null;
  const durable = (root) => {
    // Source previews surround the paragraph's model text; their labels/table cells are not editable manuscript text.
    const content = root.querySelector('.manuscript-table-source-text, .manuscript-image-paragraph') ?? root;
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.parentElement?.closest('[data-mark-preview]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  };
  const point = (root, offset) => {
    let left = offset;
    for (const node of durable(root)) {
      if (left <= node.data.length) return [node, left];
      left -= node.data.length;
    }
    return null;
  };
  const layer = () => document.querySelector('.editorial-mark-layer');
  window.__j07m = {
    blocks,
    nth,
    text: (position) => { const root = nth(position); return root ? durable(root).map((node) => node.data).join('') : null; },
    place: (position, from, to) => {
      const root = nth(position);
      if (!root) return false;
      editor().focus();
      const start = point(root, from);
      const end = point(root, to);
      if (!start || !end) return false;
      const range = document.createRange();
      range.setStart(start[0], start[1]);
      range.setEnd(end[0], end[1]);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString().length === to - from;
    },
    rightClick: (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: rect.left + Math.min(10, rect.width / 2), clientY: rect.top + Math.min(24, rect.height / 2) };
      element.dispatchEvent(new MouseEvent('mousedown', init));
      element.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      element.dispatchEvent(new MouseEvent('contextmenu', { ...init, buttons: 0 }));
      return true;
    },
    marks: () => Array.from(editor()?.querySelectorAll('.editorial-mark') ?? []),
    mark: (kind, position) => Array.from(nth(position)?.querySelectorAll('.editorial-mark[data-mark-kind="' + kind + '"]') ?? []),
    markText: (kind, position) => window.__j07m.mark(kind, position).map((node) => durable(node).map((part) => part.data).join('')).join(''),
    menu: () => document.querySelector('.editorial-mark-menu-layer [data-mark-menu]'),
    item: (action) => document.querySelector('.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="' + action + '"]'),
    composer: () => layer()?.querySelector('[data-mark-composer]') ?? null,
    act: (action) => {
      const control = layer()?.querySelector('[data-mark-composer] [data-mark-action="' + action + '"]');
      if (!(control instanceof HTMLButtonElement) || control.disabled) return false;
      control.click();
      return true;
    },
    write: (field, value) => {
      const input = layer()?.querySelector('[data-mark-field="' + field + '"]');
      if (!(input instanceof HTMLTextAreaElement)) return false;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    },
  };
  return true;
})()`;

/**
 * Open the selection menu on a span with the pointer. The editor reads a selection a tick after the page sets
 * it, and a slow runner makes that tick long, so the menu is asked for again until it shows the span.
 */
async function openSelectionMenu(renderer, position, from, to, name) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await assertRenderer(renderer, `window.__j07m.place(${position}, ${from}, ${to})`, `${name}-prepare`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 80));
    await assertRenderer(renderer, `window.__j07m.rightClick(window.__j07m.nth(${position}))`, `${name}-right-click`);
    if (await renderer.evaluate(`window.__j07m.menu()?.dataset.markMenu === 'selection' && window.__j07m.menu().textContent.includes('已选 ${to - from} 字')`)) return;
    await press(renderer, 'Escape');
    await new Promise((resolveWait) => setTimeout(resolveWait, 120));
  }
  throw journeyCheckFailure('J-07', name);
}

/** Press a control of the open export card by its action, refusing one that is missing or disabled. */
async function exportAct(renderer, action, name) {
  await clickSelector(renderer, `[data-screen="book-deliverables"] .deliverables-export-slot > section.manuscript-export [data-export-action="${action}"]`, name);
}

/** After a relaunch: the Book from 最近的工作, then 交付物 from its manuscript. */
async function reopenDeliverables(renderer, name) {
  await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]') && document.querySelector('.recent-work-item button')`, `${name}-prior-work`);
  await assertRenderer(renderer, SIDEBAR_LIBRARY_READY, 'sidebar-library-entry');
  await assertRenderer(renderer, PAGE_HELPERS, `${name}-page-helpers`);
  await assertRenderer(renderer, `(() => { document.querySelector('.recent-work-item button').click(); return true; })()`, `${name}-open-book`);
  await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] > [data-block-id]')`, `${name}-editor`);
  await openDeliverables(renderer, name);
}

/**
 * Issue #500 (S64b): 导出… of the current revision as a PDF or in the Markdown 备用格式, under this launch's Save-dialog
 * answer. The card opens on DOCX with all three formats offered; choosing another reviews again, and the review is
 * the format's own, its option notes in the format's words. The destination, the approval and the receipt follow as
 * for DOCX. Returns the service's receipt of the export.
 */
async function exportAs(renderer, format, destination, fileName, name) {
  await clickSelector(renderer, `section.deliverables-publication [data-export-menu] > summary`, `${name}-menu`);
  await clickSelector(renderer, `[data-screen="book-deliverables"] section.deliverables-publication [data-export-format-action="${format}"]`, `${name}-open`);
  await waitFor(renderer, `window.__j07.exportCard()?.dataset.exportPhase === 'done' && window.__j07.exportCard()?.querySelector('.export-receipt')?.dataset.exportOutcome === 'created'`, `${name}-written`, 120_000);
  const records = await renderer.evaluate(`window.ai7.inspectDeliverables().then((deliverables) => deliverables.exports.map((record) => ({ outcome: record.outcome, format: record.format, fileName: record.fileName, destination: record.destination, revisionLabel: record.target.revisionLabel, byteLength: record.byteLength, fileSha256: record.technical.fileSha256 })))`);
  const record = Array.isArray(records) ? records.find((entry) => entry.destination === destination) : undefined;
  requireJourney(record?.outcome === 'created' && record.format === format && record.fileName === fileName && record.revisionLabel === 'r3', `${name}-service-receipt`,
    Array.isArray(records) ? records.map((entry) => `${entry.format}:${entry.outcome}`) : records);
  await exportAct(renderer, 'close', `${name}-close`);
  await waitFor(renderer, `window.__j07.exportCard() === null && document.activeElement === window.__j07.exportOpener('current')`, `${name}-closed`, 10_000);
  return record;
}

// The Markdown 备用格式's escaping (`src/service/text-export.ts`), restated: a character Markdown or CriticMarkup
// reads as syntax is escaped wherever it stands, a line that would open a construct at its start, a leading space
// or tab becomes its character reference, and a paragraph's line break is a hard break.
function markdownWords(text) {
  return text.replace(/[\\`*_[\]<>{}|~&#]/gu, (character) => `\\${character}`);
}
function markdownLine(line) {
  const indent = /^[ \t]+/u.exec(line);
  if (indent !== null) return `${indent[0].replace(/[ \t]/gu, (space) => (space === ' ' ? '&#32;' : '&#9;'))}${line.slice(indent[0].length)}`;
  const list = /^(\d+)([.)])/u.exec(line);
  if (list !== null) return `${list[1]}\\${list[2]}${line.slice(list[0].length)}`;
  return /^[>+=-]/u.test(line) ? `\\${line}` : line;
}
function markdownBlock(shape, markdown) {
  const lines = markdown.split('\n').map(markdownLine);
  if (shape.kind === 'title') return `# ${lines.join(' ')}`;
  if (shape.kind === 'heading') return `${'#'.repeat(Math.min(Math.max(shape.level + 1, 2), 6))} ${lines.join(' ')}`;
  return lines.join('\\\n');
}

/** 交付物 as the service answers it, reduced to what the page is checked against: identities, words and states. */
const READ_PUBLICATION = `window.ai7.inspectDeliverables().then((deliverables) => ({
  bookId: deliverables.bookId,
  milestones: deliverables.publication.milestones.map((item) => ({ milestoneId: item.milestoneId, label: item.label, purposeKind: item.purposeKind, revisionLabel: item.revisionLabel, changedSince: item.changedSince, changedSinceLabel: item.changedSinceLabel, designated: item.designation !== null })),
  designations: deliverables.publication.designations.map((item) => ({ publicationVersionId: item.publicationVersionId, ordinal: item.ordinal, current: item.current, milestoneId: item.milestoneId, revisionLabel: item.revisionLabel, scope: item.scope, basis: item.basis, createdAt: item.createdAt })),
  designate: deliverables.publication.designate,
  notice: deliverables.publication.changeNotice,
  prompt: deliverables.publication.actualsPrompt === null ? null : deliverables.publication.actualsPrompt.label + ' · ' + deliverables.publication.actualsPrompt.stateLabel,
}))`;

async function importAndOpen(renderer, title, distinct = false, start = 'landing', stayOnOverview = false) {
  requireJourney(start === 'landing' || start === 'target', 'import-entry-stage');
  if (start === 'landing') {
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'import-landing');
    await click(renderer, '导入稿件', 'import-start');
  }
  await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'import-target');
  await chooseImportTarget(renderer, waitFor, 'new-book', 'import-target-select');
  await assertRenderer(renderer, `(() => { const radio=document.querySelector('input[aria-label="作为首份稿件导入"]'); if (!(radio instanceof HTMLInputElement)) return false; radio.click(); return radio.checked; })()`, 'import-relationship-select');
  await fill(renderer, '#book-title', title, 'import-title');
  await click(renderer, '查看导入详情', 'import-review');
  await waitFor(renderer, `document.querySelector('[data-screen="review"]')`, 'import-review-ready');
  await click(renderer, '新建图书并导入稿件', 'import-commit');
  await waitFor(renderer, IMPORT_LANDING, 'import-committed', 180_000);
  await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true'`, 'import-acknowledged', 180_000);
  if (stayOnOverview) return importHistory(renderer);
  await waitFor(renderer, `document.querySelector('[data-screen="editor"]') && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')`, 'import-editor');
}

/** Revision17 input controls change only through their real click and must reach the requested checked state. */
async function clickImportControl(renderer, selector, checked, name) {
  await assertRenderer(renderer, `(() => {const input=document.querySelector(${JSON.stringify(selector)});if(!(input instanceof HTMLInputElement)||input.disabled)return false;if(input.checked!==${checked})input.click();return input.checked===${checked};})()`, name);
}

/** Revision17: prepare the first historical fixture through the public preserved source-only reader. */
async function reviewHistoricalPublication(renderer, sourceDigest, sourceBytes) {
  await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'historical-publication-landing');
  await click(renderer, '导入稿件', 'historical-publication-stage');
  await waitFor(renderer, `document.querySelector('[data-import-target-choice="new-book"]')`, 'historical-publication-target');
  await chooseImportTarget(renderer, waitFor, 'new-book', 'historical-publication-new-book');
  await waitFor(renderer, `document.querySelector('[data-import-relationship="source-only"]')`, 'historical-publication-relationship');
  await clickImportControl(renderer, '[data-import-relationship="source-only"]', true, 'historical-publication-source-only');
  await waitFor(renderer, `document.querySelector('#book-title')`, 'historical-publication-title');
  await fill(renderer, '#book-title', EXCERPT.title, 'historical-publication-title-filled');
  await click(renderer, '查看导入详情', 'historical-publication-review');
  await waitFor(renderer, `document.querySelector('[data-import-review-kind="source-only"]')`, 'historical-publication-reviewed');
  await assertRenderer(renderer, `(() => { const review=document.querySelector('[data-import-review-kind="source-only"]');return review.querySelector('[data-source-sha256]')?.textContent===${JSON.stringify(sourceDigest)} && review.querySelector('[data-source-bytes]')?.textContent===${JSON.stringify(String(sourceBytes))};})()`, 'historical-publication-original-pin');
}

/** Only the closed, disposable first root is converted; no committed source or manuscript is seeded. */
function plantHistoricalPublicationDraft(dataRoot, sourceDigest, sourceBytes) {
  const db = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'));
  try {
    db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE');
    const stamp = db.prepare('PRAGMA user_version').get().user_version;
    for (const table of ['books', 'manuscripts', 'source_versions', 'manuscript_import_records', 'import_commits']) {
      requireJourney(db.prepare(`SELECT count(*) count FROM ${table}`).get().count === 0, 'historical-publication-no-committed-parent');
    }
    const rows = db.prepare(`SELECT d.draft_id FROM import_drafts d
      JOIN staged_import_snapshots s ON s.draft_id=d.draft_id JOIN content_objects o ON o.object_digest=d.object_digest
      WHERE d.state='reviewed' AND d.reviewed_relationship='source-only' AND d.reviewed_target_kind='new-book'
        AND d.reviewed_existing_book_id IS NULL AND d.object_digest=? AND s.source_digest=? AND o.byte_length=?
        AND s.parser_identity='ai7-docx-fflate-saxes/3'`).all(sourceDigest, sourceDigest, sourceBytes);
    requireJourney(rows.length === 1 && db.prepare('SELECT count(*) count FROM import_drafts').get().count === 1,
      'historical-publication-exact-reviewed-legacy-draft');
    const draftId = rows[0].draft_id;
    const snapshot = JSON.stringify(db.prepare('SELECT * FROM staged_import_snapshots WHERE draft_id=?').get(draftId));
    const blocks = JSON.stringify(db.prepare('SELECT * FROM staged_import_blocks WHERE draft_id=? ORDER BY position').all(draftId));
    const object = JSON.stringify(db.prepare('SELECT * FROM content_objects WHERE object_digest=?').get(sourceDigest));
    requireJourney(db.prepare('DELETE FROM staged_word_revision_intakes WHERE draft_id=?').run(draftId).changes === 1,
      'historical-publication-one-successor-stage-removed');
    requireJourney(db.prepare(`UPDATE import_drafts SET state='staged',reviewed_title=NULL,reviewed_target_choice_id=NULL,
      reviewed_target_kind=NULL,reviewed_existing_book_id=NULL,reviewed_relationship=NULL,reviewed_book_state_digest=NULL,
      reviewed_reuse_source_version_id=NULL,review_digest=NULL,reviewed_at=NULL
      WHERE draft_id=? AND state='reviewed' AND reviewed_relationship='source-only'`).run(draftId).changes === 1,
    'historical-publication-one-review-reset');
    requireJourney(JSON.stringify(db.prepare('SELECT * FROM staged_import_snapshots WHERE draft_id=?').get(draftId)) === snapshot &&
      JSON.stringify(db.prepare('SELECT * FROM staged_import_blocks WHERE draft_id=? ORDER BY position').all(draftId)) === blocks &&
      JSON.stringify(db.prepare('SELECT * FROM content_objects WHERE object_digest=?').get(sourceDigest)) === object &&
      db.prepare('PRAGMA user_version').get().user_version === stamp, 'historical-publication-preserves-source-and-reader');
    db.exec('COMMIT');
  } catch (error) { if (db.isTransaction) db.exec('ROLLBACK'); throw error; }
  finally { db.close(); }
}

/** Closed-product readback proves that the recovered import really used the unchanged legacy arm. */
function requireHistoricalPublication(dataRoot, bookId, sourceDigest, sourceBytes) {
  const db = new DatabaseSync(resolve(dataRoot, 'store', 'ai7.sqlite'), { readOnly: true });
  try {
    const rows = db.prepare(`SELECT sv.parser_identity parent_parser,sp.parser_identity derivation_parser,o.byte_length
      FROM manuscript_import_records mir JOIN source_versions sv ON sv.source_version_id=mir.source_version_id
      JOIN source_provenance sp ON sp.provenance_id=mir.provenance_id JOIN content_objects o ON o.object_digest=sv.object_digest
      WHERE mir.book_id=? AND sv.source_digest=? AND sv.object_digest=?`).all(bookId, sourceDigest, sourceDigest);
    requireJourney(rows.length === 1 && rows[0].parent_parser === 'ai7-docx-fflate-saxes/3' &&
      rows[0].derivation_parser === 'ai7-docx-fflate-saxes/3' && rows[0].byte_length === sourceBytes,
    'historical-publication-actual-legacy-provenance');
    for (const table of ['word_revision_sources', 'word_revision_imports', 'word_manuscript_source_segments',
      'word_tracked_edit_samples', 'word_tracked_edit_sample_imports', 'word_import_mark_sources', 'learning_signals']) {
      requireJourney(db.prepare(`SELECT count(*) count FROM ${table}`).get().count === 0, 'historical-publication-no-word-capture');
    }
  } finally { db.close(); }
}

/** The complete thirty-block native window and each real imported mark, cross-checked with the visible editor. */
async function readNativeWordState(renderer, bookId, name) {
  await assertRenderer(renderer, MARK_HELPERS, `${name}-mark-reader`);
  const state = await renderer.evaluate(`(async()=>{const overview=await window.ai7.getBookOverview({bookId:${JSON.stringify(bookId)},historyCursor:null});
    if(overview.primaryAction.kind!=='open-manuscript')return null;
    const binding=overview.primaryAction;const page=await window.ai7.getManuscriptWindow({manuscriptId:binding.manuscriptId,branchId:binding.branchId,cursor:null});
    const cards=await Promise.all(page.marks.map(mark=>window.ai7.getEditorialMarkCard({manuscriptId:page.manuscriptId,branchId:page.branchId,markId:mark.markId})));
    return {bookId:page.bookId,revisionId:page.revisionId,revisionLabel:page.revisionLabel,workingDigest:page.workingDigest,total:page.position.totalBlocks,
      previous:page.previousCursor,next:page.nextCursor,truncated:page.marksTruncated,texts:page.blocks.map(block=>block.text),
      visible:window.__j07m.blocks().map((_,index)=>window.__j07m.text(index+1)),
      marks:cards.map(card=>({markId:card.markId,kind:card.kind,status:card.status,source:card.source,body:card.body,pinnedText:card.pinnedText,
        suggestion:card.suggestion===null?null:{changeType:card.suggestion.changeType,currentText:card.suggestion.currentText,proposedText:card.suggestion.proposedText,application:card.suggestion.application}}))};})()`);
  requireJourney(state?.bookId === bookId && state.total === EXCERPT.blocks && state.texts.length === EXCERPT.blocks &&
    state.previous === null && state.next === null && state.truncated === false &&
    JSON.stringify(state.visible) === JSON.stringify(state.texts), `${name}-complete-visible-native-window`);
  return state;
}

/**
 * 导入稿件 → 作为来源材料导入 into the Book (Issue #415): the one file this launch's picker answers with becomes the Book's
 * source material, reviewed and committed like any source import, and the completion lands in 工作概览.
 */
async function importDraftAsSource(renderer, bookId) {
  await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'draft-landing');
  await assertRenderer(renderer, PAGE_HELPERS, 'draft-page-helpers');
  await click(renderer, '导入稿件', 'draft-import');
  await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'draft-target');
  await chooseImportTarget(renderer, waitFor, `existing-book:${bookId}`, 'draft-target-book');
  await waitFor(renderer, `document.querySelector('[data-import-relationship-choices] [data-import-relationship="source-only"]')`, 'draft-relationship');
  await assertRenderer(renderer, `(() => { const source = document.querySelector('[data-import-relationship="source-only"]'); if (!(source instanceof HTMLInputElement)) return false; source.click(); return source.checked; })()`, 'draft-source-only');
  await waitFor(renderer, `document.querySelector('[data-prepare-source-import-review=${JSON.stringify(bookId)}]')`, 'draft-review-action');
  await click(renderer, '查看导入详情', 'draft-review');
  await waitFor(renderer, `document.querySelector('[data-screen="review"] [data-import-review-kind="source-only"] [data-commit-source-import]')`, 'draft-reviewed', 120_000);
  await clickSelector(renderer, '[data-commit-source-import]', 'draft-commit');
  await waitFor(renderer, `document.querySelector('[data-screen="imported"]')`, 'draft-committed', 120_000);
  await waitFor(renderer, `document.documentElement.dataset.ai7ImportCompletionAcknowledged === 'true' && document.querySelector('[data-screen="imported"] .book-deliverables-summary[data-deliverables-state] [data-deliverables-action="open"]:not(:disabled)')`, 'draft-acknowledged', 120_000);
}

/** 交付物 from the manuscript: the 工作 group holds 审阅 and then 交付物, and leaving settles the manuscript first. */
async function openDeliverables(renderer, name) {
  await sidebarNavigate(renderer, SIDEBAR.section('deliverables'), `${name}-entry`);
  await waitForDeliverables(renderer, name);
}
async function waitForDeliverables(renderer, name) {
  await waitFor(renderer, `(() => { const block = window.__j07.block(); return block instanceof HTMLElement && block.dataset.publicationState !== undefined; })()`, `${name}-destination`);
  await assertRenderer(renderer, `window.__j07.block().dataset.publicationState !== 'unavailable'`, `${name}-readable`);
}
/** The destination's own way back: 打开稿件 in its persistent actions. */
async function openManuscript(renderer, name) {
  await sidebarNavigate(renderer, SIDEBAR.section('manuscript'), `${name}-open-manuscript`);
  await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] > [data-block-id]') && document.querySelector('[data-testid="manuscript-editor"]')?.getAttribute('contenteditable') === 'true'`, `${name}-editor`);
}

/**
 * 稿件's 新建 / 导入衍生稿件 (Issue #1403): the panel opens with its 稿件题目 first and focused (Issue #1404); the title is written
 * before the type, so choosing the type keeps it, and the way of making the document is chosen last.
 */
async function openDerivativePanel(renderer, { title, typeId, mode }, name) {
  await waitFor(renderer, `document.querySelector('[data-screen="editor"] .editor-toolbar [data-manuscript-switch="new"]:not(:disabled)') !== null`, `${name}-switcher`, 120_000);
  await clickSelector(renderer, '[data-derivative-menu]', `${name}-menu`);
  await clickSelector(renderer, '[data-screen="editor"] .editor-toolbar [data-manuscript-switch="new"]', `${name}-open`);
  await waitFor(renderer, `(() => { const form = document.querySelector('.derivative-create-form'); const first = form?.querySelector('[data-document-field]'); return first?.dataset.documentField === 'title' && document.activeElement === first; })()`, `${name}-title-first`);
  if (title !== undefined) await fill(renderer, '.derivative-create-form [data-document-field="title"]', title, `${name}-title`);
  await assertRenderer(renderer, `(() => { const type = document.querySelector('.derivative-create-form select[data-document-field="type"]'); if (!(type instanceof HTMLSelectElement)) return false; type.value = ${JSON.stringify(typeId)}; type.dispatchEvent(new Event('change', { bubbles: true })); const mode = document.querySelector('.derivative-create-form input[name="derivative-mode"][value=${JSON.stringify(mode)}]'); if (!(mode instanceof HTMLInputElement)) return false; mode.click(); return type.value === ${JSON.stringify(typeId)} && mode.checked; })()`, `${name}-type-and-mode`);
}

/** The milestone form lives in the 导航 panel, which opens on demand (Issue #409). */
async function openMilestoneForm(renderer, name) {
  await assertRenderer(renderer, `(() => { const entry = document.querySelector('[data-edge-entry="navigation"]'); const panel = document.querySelector('#manuscript-navigation-panel'); if (!(entry instanceof HTMLButtonElement) || !(panel instanceof HTMLElement)) return false; if (entry.getAttribute('aria-expanded') !== 'true') entry.click(); return entry.getAttribute('aria-expanded') === 'true' && !panel.hidden; })()`, `${name}-navigation`);
  await assertRenderer(renderer, `(() => { const details = document.querySelector('details.milestone-section'); if (!(details instanceof HTMLDetailsElement)) return false; details.open = true; return details.open; })()`, `${name}-details`);
}
async function choosePurpose(renderer, kind, name) {
  await assertRenderer(renderer, `(() => { const radio = document.querySelector('details.milestone-section input[type="radio"][name="milestone-purpose"][value=${JSON.stringify(kind)}]'); if (!(radio instanceof HTMLInputElement) || radio.disabled) return false; radio.click(); return radio.checked; })()`, name);
}
/** 保存里程碑版本 once the form is filled, answered with `已保存里程碑版本「标签」 · rN`. */
async function saveMilestone(renderer, milestone, revisionLabel, name) {
  await assertRenderer(renderer, `(() => { const save = window.__j07.milestoneSave(); if (!(save instanceof HTMLButtonElement) || save.disabled) return false; save.click(); return true; })()`, `${name}-save`);
  const completion = `已保存里程碑版本「${milestone.label}」 · ${revisionLabel}`;
  await waitFor(renderer, `window.__j07.status().includes(${JSON.stringify(completion)}) && window.__j07.tone() === 'success'`, `${name}-completion`, 120_000);
}

/**
 * One edit the journal acknowledges: authored text appended to the manuscript's first paragraph, saved the
 * way a hand would with 保存当前编辑 unless the editor already wrote it, and waited for until the journal
 * sequence moved on and nothing is left pending.
 */
async function acknowledgedEdit(renderer, text, name) {
  const before = await renderer.evaluate(CAPTURE_JOURNAL_EDIT);
  requireJourney(before !== null, `${name}-journal-before`);
  const typed = await renderer.evaluate(`(() => {
    const editor = document.querySelector('[data-testid="manuscript-editor"]');
    const block = editor?.querySelector(':scope > p[data-block-id]');
    if (!(editor instanceof HTMLElement) || !(block instanceof HTMLElement) || editor.getAttribute('contenteditable') !== 'true') return false;
    const original = block.textContent ?? '';
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(block);
    range.collapse(false);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return ${DIRECT_EDIT} && document.execCommand('insertText', false, ${JSON.stringify(text)}) && (block.textContent ?? '') === original + ${JSON.stringify(text)};
  })()`);
  requireJourney(typed === true, `${name}-typed`);
  await waitFor(renderer, `(() => { const save = document.querySelector('[data-editor-persistence]'); return (save instanceof HTMLElement && !(save.dataset.editorPersistence === 'confirmed')) || window.__j07.journal() > ${before.journalSequence}; })()`, `${name}-dirty`, 30_000);
  await renderer.evaluate(`(() => { const save = document.querySelector('[data-editor-persistence]'); if (save instanceof HTMLElement && !(save.dataset.editorPersistence === 'confirmed')) document.querySelector('[data-testid="manuscript-editor"]').dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true })); return true; })()`);
  // #1539 I-10 remembers direct-edit mode: reopening no longer emits the mode-switch success toast.
  // Persistence is the acknowledged journal and exact saved words, independent of the current toast.
  await waitFor(renderer, journalEditPersisted(before, text), `${name}-acknowledged`, 120_000);
  await assertRenderer(renderer, `document.documentElement.dataset.ai7CloseRisk !== 'true'`, `${name}-close-safe`);
  // Real editor reconciliation must retain the loaded preview while paragraph edits still reach the journal.
  await waitFor(renderer, `(async()=>{const image=document.querySelector('.manuscript-source-image img');
    if(!image||image.naturalWidth===0)return false;const source=image.src;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    return image.isConnected && image===document.querySelector('.manuscript-source-image img') && image.src===source && image.naturalWidth>0;
  })()`, `${name}-source-image-stable`);
}

async function openDesignateForm(renderer, name) {
  await clickSelector(renderer, '[data-screen="book-deliverables"] [data-publication-action="designate"]', `${name}-open`);
  await waitFor(renderer, `window.__j07.form() !== null && window.__j07.radios().length > 0 && window.__j07.radios()[0]?.checked === true`, `${name}-form`, 10_000);
}
async function chooseDesignation(renderer, milestoneId, name) {
  await assertRenderer(renderer, `(() => { const radio = window.__j07.radios().find((item) => item.value === ${JSON.stringify(milestoneId)}); if (!(radio instanceof HTMLInputElement) || radio.disabled) return false; radio.click(); return radio.checked; })()`, name);
}
/** Confirm only with the fixed sentence on screen beside the action (V2-UX-PUB-004). */
async function confirmWithStatement(renderer, completion, name) {
  // The fixed sentence shows on the technical layer this Journey runs with (Issue #1413 cluster 4 hides it in ordinary mode).
  await assertRenderer(renderer, `(() => { const statement = window.__j07.form()?.querySelector('.publication-statement'); const confirm = window.__j07.action('confirm'); if (!(statement instanceof HTMLElement) || statement.textContent !== ${JSON.stringify(STATEMENT)} || !statement.checkVisibility() || statement.getBoundingClientRect().height === 0) return false; if (!(confirm instanceof HTMLButtonElement) || confirm.disabled) return false; confirm.click(); return true; })()`, `${name}-confirm`);
  await waitFor(renderer, `window.__j07.status() === ${JSON.stringify(completion)} && window.__j07.tone() === 'success' && window.__j07.form() === null`, `${name}-completion`, 60_000);
}
async function designate(renderer, { milestoneId, scope, basis }, completion, name) {
  await openDesignateForm(renderer, name);
  await chooseDesignation(renderer, milestoneId, `${name}-choose`);
  await fill(renderer, 'form.publication-designate [data-publication-field="scope"]', scope, `${name}-scope`);
  await fill(renderer, 'form.publication-designate [data-publication-field="basis"]', basis, `${name}-basis`);
  await confirmWithStatement(renderer, completion, name);
}

/** V2-UX-PUB-009: neither the page nor the record it reads ever says published, sent, delivered or received. */
async function assertNoForbiddenWords(renderer, name) {
  await assertRenderer(renderer, `(async () => { const words = ${JSON.stringify(FORBIDDEN_WORDS)}; const page = document.body.textContent ?? ''; const record = JSON.stringify([await window.ai7.inspectDeliverables(), await window.ai7.inspectProductionDocuments()]); return words.every((word) => !page.includes(word) && !record.includes(word)); })()`, name);
}

/**
 * 设置 › 评估校准与预测 as the editor reads it (Issue #430, S82): each section's progress line and notes, the two switches'
 * state, each published Book's line and whether its form is open, any refusal, and where focus is.
 */
const READ_CALIBRATION = `(() => {
  const root = document.querySelector('[data-screen="evaluation-calibration"] .evaluation-calibration');
  if (!(root instanceof HTMLElement) || root.querySelector('.calibration-calibration') === null) return null;
  const switchOf = (name) => { const input = root.querySelector('[data-calibration-switch="' + name + '"]'); return input instanceof HTMLInputElement ? [input.checked, input.disabled] : null; };
  const active = document.activeElement;
  return {
    calibration: root.querySelector('.calibration-calibration .calibration-progress')?.textContent ?? null,
    waiting: root.querySelector('.calibration-waiting')?.textContent ?? null,
    prediction: root.querySelector('.calibration-prediction .calibration-progress')?.textContent ?? null,
    switches: { calibration: switchOf('calibration'), prediction: switchOf('prediction') },
    empty: root.querySelector('.calibration-actuals-empty')?.textContent ?? null,
    books: Array.from(root.querySelectorAll('li.calibration-book'), (item) => [item.dataset.bookId ?? null, item.dataset.actualsState ?? null, item.querySelector('.calibration-book-line')?.textContent ?? null, item.querySelector('.calibration-form') !== null]),
    refusal: root.querySelector('.calibration-refusal')?.textContent ?? null,
    focus: active instanceof HTMLElement && root.contains(active) ? (active.dataset.calibrationField ?? active.dataset.calibrationAction ?? active.dataset.calibrationSwitch ?? active.tagName) : null,
  };
})()`;
async function readCalibration(renderer, predicate, name) {
  const deadline = Date.now() + 60_000;
  let page = null;
  while (Date.now() < deadline) {
    page = await renderer.evaluate(READ_CALIBRATION).catch(() => null);
    if (page !== null && predicate(page)) return page;
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  const error = journeyCheckFailure('J-07', name);
  error.detail = page;
  throw error;
}

async function main() {
  parseJourney();
  let loopback;
  let loopbackAcquisition;
  let runRoot;
  let runRootAcquisition;
  let browser;
  let browserAcquisition;
  let tempParent;
  let journeyCompleted = false;
  // 写作任务's analysis needs a Main Editorial Role connection (Issue #432, S84a), so J-07 owns the one synthetic credential and
  // its cleanup as J-13 does: through the product while it answers, and directly by its reference as the last resort.
  let credentialDataRoot;
  let credentialRenderer;
  let credentialMutationReached = false;
  let credentialRemoved = false;
  let credentialReferenceForCleanup;
  let syntheticSecret;
  const closeOwnedBrowser = async () => {
    const ownedBrowser = browser ?? (browserAcquisition === undefined ? undefined : await browserAcquisition.catch(() => undefined));
    await ownedBrowser?.close().catch(() => undefined);
    browser = undefined;
  };
  const removeCredentialThroughProduct = async () => {
    if (credentialRenderer === undefined || browser === undefined || !browser.isConnected()) return;
    const state = await credentialRenderer.evaluate(READ_CONNECTION);
    if (UUID_PATTERN.test(state?.credentialReference ?? '')) credentialReferenceForCleanup = state.credentialReference;
    if (state === null || state.credentialOperationState === 'missing') {
      credentialRemoved = true;
      return;
    }
    await credentialRenderer.evaluate(`window.ai7.removeModelServiceCredential()`);
    const after = await credentialRenderer.evaluate(READ_CONNECTION);
    credentialRemoved = after === null || after.credentialOperationState === 'missing';
  };
  const cancellation = installJourneyCancellationCleanup(async () => {
    let failure;
    if (credentialMutationReached && !credentialRemoved) {
      try { await removeCredentialThroughProduct(); } catch (error) { failure ??= error; }
    }
    await closeOwnedBrowser();
    if (credentialMutationReached && !credentialRemoved) {
      try {
        if (credentialReferenceForCleanup === undefined && credentialDataRoot !== undefined && runRoot !== undefined) {
          const recovered = await recoverSyntheticCredentialCleanupState('J-07', credentialDataRoot, runRoot);
          if (recovered.kind === 'not-started' || recovered.kind === 'removed') credentialRemoved = true;
          else credentialReferenceForCleanup = recovered.credentialReference;
        }
        if (!credentialRemoved && credentialReferenceForCleanup !== undefined) {
          requireJourney(electronExecutable !== undefined, 'credential-direct-cleanup-executable');
          const executable = electronExecutable();
          await removeSyntheticCredentialWithElectron('J-07', executable, productEnvironment(executable), credentialReferenceForCleanup);
          credentialRemoved = true;
        }
      } catch (error) {
        failure ??= error;
      }
    }
    const ownedLoopback = loopback ?? (loopbackAcquisition === undefined ? undefined : await loopbackAcquisition.catch(() => undefined));
    await ownedLoopback?.close().catch(() => undefined);
    loopback = undefined;
    if (credentialMutationReached && !credentialRemoved) throw failure ?? journeyCheckFailure('J-07', 'credential-cleanup-failed');
    const ownedRoot = runRoot ?? (runRootAcquisition === undefined ? undefined : await runRootAcquisition.catch(() => undefined));
    if (ownedRoot !== undefined) {
      if (syntheticSecret !== undefined && credentialDataRoot !== undefined) {
        try { await assertSecretsAbsentFromDataRoot('J-07', credentialDataRoot, [syntheticSecret]); } catch (error) { failure ??= error; }
      }
      requireJourney(tempParent !== undefined && dirname(ownedRoot) === tempParent && basename(ownedRoot).startsWith('ai7-j07-e2e-') && (await realpath(ownedRoot)) === ownedRoot, 'cleanup-target');
      await awaitRunRootReleased('J-07', ownedRoot);
      await rm(ownedRoot, { recursive: true, force: true });
      runRoot = undefined;
    }
    if (failure !== undefined) throw failure;
  }, closeOwnedBrowser);
  try {
    at('controller-loopback-sentinel');
    cancellation.throwIfRequested();
    loopbackAcquisition = createLoopbackSentinel();
    loopback = await loopbackAcquisition;
    cancellation.throwIfRequested();
    at('controller-imports');
    const denial = resolve(ROOT, 'dist', 'shared', 'network-denial.mjs');
    requireJourney(existsSync(denial), 'controller-network-denial-carrier');
    (await import(pathToFileURL(denial).href)).installNodeNetworkDenial();
    ({ electronExecutable } = await import('../tools/electron-runtime.mjs'));
    const { createCanonicalExternalDataRoot, ensureCanonicalDataDirectory } = await import(pathToFileURL(resolve(ROOT, 'dist', 'shared', 'data-root.mjs')).href);
    const { chromium } = await import('playwright-core');
    tempParent = await realpath(tmpdir());
    const checkout = await realpath(ROOT);
    requireJourney(!inside(checkout, tempParent) && !inside(tempParent, checkout), 'temp-boundary');
    cancellation.throwIfRequested();
    runRootAcquisition = mkdtemp(join(tempParent, 'ai7-j07-e2e-'));
    runRoot = await runRootAcquisition;
    cancellation.throwIfRequested();
    requireJourney(dirname(runRoot) === tempParent && basename(runRoot).startsWith('ai7-j07-e2e-'), 'temp-root');
    const inputs = resolve(runRoot, 'composed-inputs');
    await mkdir(inputs);
    const manuscript = resolve(inputs, 'publication.docx');
    await composeExportAdmittedDocx(manuscript, { ...EXCERPT, ...EXPORT_INPUT });
    await addReadOnlySourceObjects(manuscript);
    const draftPath = resolve(inputs, DRAFT_FILE);
    await composeExportAdmittedDocx(draftPath, { ...DRAFT, ...DRAFT_MARKS });
    // Issue #413: the folder the Save dialog's launch control names, beside the data and outside it.
    const exportsRoot = resolve(runRoot, 'exports');
    await mkdir(exportsRoot);
    const exportPath = resolve(exportsRoot, EXPORT_FILE);
    const cancelledPath = resolve(exportsRoot, CANCELLED_FILE);
    const pdfPath = resolve(exportsRoot, PDF_FILE);
    const markdownPath = resolve(exportsRoot, MARKDOWN_FILE);
    // Issue #415 (S66b): the file of the 新闻稿's delivered version.
    const documentExportPath = resolve(exportsRoot, DOCUMENT_EXPORT_FILE);
    // Issue #416 (S67b): the empty folder the folder dialog's launch control names for the package's export.
    const packageArchive = resolve(exportsRoot, '图书交付包.zip');
    const packageFolder = resolve(runRoot, 'package-export');
    await mkdir(packageFolder);
    const metadata = await lstat(manuscript);
    requireJourney(metadata.isFile() && !metadata.isSymbolicLink() && metadata.size > 1_000, 'fixture-composed');
    const dataRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'data'), checkout);
    credentialDataRoot = dataRoot;
    const shellRoot = await ensureCanonicalDataDirectory(dataRoot, 'shell');
    const executable = electronExecutable();
    const launch = async ({ picker, save, folder, adapter, root = dataRoot } = {}) => {
      requireJourney(inside(runRoot, root) && await realpath(root) === root, 'launch-canonical-owned-root');
      const launchShell = root === dataRoot ? shellRoot : await ensureCanonicalDataDirectory(root, 'shell');
      const args = [
        '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-domain-reliability',
        '--disable-sync', '--metrics-recording-only', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${launchShell}`,
        resolve(ROOT, 'dist', 'main', 'index.cjs'), '--data-root', root, '--launcher-pid', String(process.pid),
      ];
      if (picker) args.push('--j07-picker-path', picker);
      // Issue #413: the Save dialog's one answer for this launch, in place of the platform's own.
      if (save) args.push('--j07-save-path', save);
      // Issue #416 (S67b): the folder dialog's one answer for this launch.
      if (folder) args.push('--j07-folder-path', folder);
      // Issue #432 (S84a): the writing Task's launch answers its model requests from the authored fixture, and sends nothing.
      if (adapter) args.push('--j04-model-adapter', adapter);
      requireJourney(!args.some((argument) => /--inspect|--remote-debugging-port|^https?:|^wss?:/i.test(argument)), 'pipe-only-product-transport');
      cancellation.throwIfRequested();
      browserAcquisition = chromium.launch({ executablePath: executable, headless: false, ignoreDefaultArgs: true, args, env: productEnvironment(executable), timeout: 60_000 });
      browser = await browserAcquisition;
      attachProductOutput('J-07', browser, 'launch');
      cancellation.throwIfRequested();
      return attachRenderer(browser);
    };
    const close = async () => { await browser.close(); browser = undefined; };

    // Revision17: these current native roots never receive the historical fixture conversion below.
    const nativeWordExport = async (mode, name) => {
      const root = await createCanonicalExternalDataRoot(resolve(runRoot, `${name}-data`), checkout);
      const destinationRoot = resolve(runRoot, `${name}-exports`);
      await mkdir(destinationRoot);
      const destination = resolve(destinationRoot, `${name}.docx`);
      const sourceDigest = createHash('sha256').update(await readFile(manuscript)).digest('hex');
      const original = await readExportedDocx(manuscript);
      const expected = await admittedParagraphs(EXCERPT);
      const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
      const words = (value) => Array.from(segmenter.segment(value), ({ segment }) => segment);
      const insertion = await admittedSpanText(EXCERPT.source, EXPORT_INPUT.replacement.insert);
      const replaced = words(expected[EXPORT_INPUT.replacement.block - 1]);
      const deletion = replaced.slice(EXPORT_INPUT.replacement.from, EXPORT_INPUT.replacement.to).join('');
      const annotation = await admittedSpanText(EXCERPT.source, EXPORT_INPUT.comment.text);
      if (mode === 'accepted-baseline') expected[EXPORT_INPUT.replacement.block - 1] =
        replaced.slice(0, EXPORT_INPUT.replacement.from).join('') + insertion + replaced.slice(EXPORT_INPUT.replacement.to).join('');
      const digest = (value) => createHash('sha256').update(value).digest('hex');
      at('import-and-open');
      let native = await launch({ root, picker: manuscript, save: destination });
      await waitFor(native, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"]')`, `${name}-landing`);
      await click(native, '导入稿件', `${name}-picker`);
      await waitFor(native, `document.querySelector('[data-import-target-choice="new-book"]')`, `${name}-target`);
      await chooseImportTarget(native, waitFor, 'new-book', `${name}-new-book`);
      await waitFor(native, `document.querySelector('[data-import-relationship="first-manuscript"]')`, `${name}-relationship`);
      await clickImportControl(native, '[data-import-relationship="first-manuscript"]', true, `${name}-first-manuscript`);
      await waitFor(native, `document.querySelector('[data-word-import-controls="ready"]')`, `${name}-controls-before-prepare`);
      await assertRenderer(native, `document.querySelector('[data-word-import-mode="suggestions"]')?.checked===true && document.querySelector('[data-word-import-mode="accepted-baseline"]')?.checked===false && document.querySelector('[data-word-accepted-baseline-confirmation]')===null && document.querySelector('[data-word-learn-from-edits]')?.checked===true`, `${name}-honest-default`);
      if (mode === 'accepted-baseline') {
        // Choosing 直接并入正文 · 定稿基线 is its confirmation (Issue #1410 item 32A): its note shows and the import is ready.
        await clickImportControl(native, '[data-word-import-mode="accepted-baseline"]', true, `${name}-accepted-mode`);
        await assertRenderer(native, `document.querySelector('[data-word-accepted-baseline-note]')?.hidden===false && Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='查看导入详情')?.disabled===false`, `${name}-choice-is-the-confirmation`);
      }
      await clickImportControl(native, '[data-word-learn-from-edits]', false, `${name}-learning-opt-out`);
      await assertRenderer(native, `document.querySelector('[data-word-learn-from-edits]')?.checked===false`, `${name}-learning-choice-visible`);
      await fill(native, '#book-title', EXCERPT.title, `${name}-title`);
      await click(native, '查看导入详情', `${name}-prepare-import`);
      await waitFor(native, `document.querySelector('[data-screen="review"] [data-word-reviewed-mode="${mode}"][data-word-reviewed-learning="false"]')`, `${name}-reviewed-choice`);
      await click(native, '新建图书并导入稿件', `${name}-commit-import`);
      await waitFor(native, `${IMPORT_LANDING} && document.documentElement.dataset.ai7ImportCompletionAcknowledged==='true'`, `${name}-import-acknowledged`, 180_000);
      const nativeBookId = await native.evaluate(`document.querySelector('.editor-shell')?.dataset.bookId`);
      requireJourney(UUID_PATTERN.test(nativeBookId ?? ''), `${name}-actual-book`);
      await assertRenderer(native, PAGE_HELPERS, `${name}-page-helpers`);
      await waitFor(native, `document.querySelector('.editor-shell[data-book-id="${nativeBookId}"] [data-testid="manuscript-editor"] > [data-block-id]')`, `${name}-imported-editor`);
      const imported = await readNativeWordState(native, nativeBookId, name);
      requireJourney(JSON.stringify(imported.texts.map(digest)) === JSON.stringify(expected.map(digest)), `${name}-complete-selected-reading`);
      const expectedKinds = mode === 'suggestions' ? ['annotation', 'change-suggestion'] : ['annotation'];
      requireJourney(JSON.stringify(imported.marks.map(mark => mark.kind).sort()) === JSON.stringify(expectedKinds) &&
        imported.marks.every(mark => mark.source.kind === 'imported-author' && mark.source.label === IMPORTED_MARKS_AUTHOR && mark.status === 'open'),
      `${name}-complete-imported-mark-branch`);
      const comment = imported.marks.find(mark => mark.kind === 'annotation');
      const suggestion = imported.marks.find(mark => mark.kind === 'change-suggestion');
      requireJourney(comment.body === annotation && (mode === 'suggestions'
        ? suggestion.suggestion?.changeType === 'replace' && suggestion.suggestion.currentText === deletion && suggestion.suggestion.proposedText === insertion && suggestion.suggestion.application === null
        : suggestion === undefined), `${name}-exact-comment-and-replacement`);
      requireJourney(await native.evaluate(`window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0})
        .then(page=>page.signals.length===0 && page.nextSignalOffset===null)`), `${name}-opt-out-no-import-signals`);
      await acknowledgedEdit(native, FIRST_EDIT, `${name}-edited-ancestry`);
      expected[0] += FIRST_EDIT;
      await openDeliverables(native, name);
      at('export-open-current');
      await clickSelector(native, 'section.deliverables-publication [data-export-menu] > summary', `${name}-export-menu`);
      await clickSelector(native, '[data-screen="book-deliverables"] section.deliverables-publication [data-export-action="open"][data-export-target="current"]', `${name}-open-export`);
      await waitFor(native, `window.__j07.exportCard()?.dataset.exportPhase==='done' && window.__j07.exportCard().querySelector('section.export-fidelity')`, `${name}-export-reviewed`, 120_000);
      const review = await native.evaluate(`window.ai7.reviewManuscriptExport({target:{kind:'current'},options:{includeAnnotations:true,includeSuggestions:true,includeEditorNotes:false},format:'docx'})`);
      // Source order is fixed: one edited paragraph, one comment paragraph and one original revision paragraph.
      const regenerated = new Set([1, EXPORT_INPUT.comment.block, EXPORT_INPUT.replacement.block]).size;
      const restoration = `按「${mode === 'suggestions' ? '转为 AI7 修订建议' : '直接并入正文（作为定稿基线）'}」及之后的稿件文字导出；${expected.length - regenerated} 段恢复可保留的原文件格式，${regenerated} 段重新生成，具体损失见保真审阅。`;
      const rows = ['inline-styles:preserved:1', 'annotations:preserved:1',
        ...(mode === 'suggestions' ? ['change-suggestions:preserved:1'] : []), 'editor-notes:excluded:0',
        'tables:preserved:1', 'images-captions:preserved:1',
        'sections:preserved:1', 'headers-footers:preserved:1', 'file-revisions:degraded:2'];
      const originalMarkerDetail = `正文来源的 2 处原始修订记号不直接恢复；文字按导入时确认的${mode === 'suggestions' ? '拒绝修订' : '接受修订'}阅读对应，之后的编辑按当前稿件写出。待处理修改建议按本次导出选项处理。`;
      at('export-fidelity-table');
      requireJourney(review.bookId === nativeBookId && review.target.kind === 'current' && review.target.revisionId !== imported.revisionId &&
        review.format === 'docx' && review.degraded === true && review.restoration === 'from-original' && review.restorationLine === restoration &&
        review.technical.writerIdentity === 'ai7-docx-word-export/1' && UUID_PATTERN.test(review.technical.sourceVersionId ?? '') &&
        /^[0-9a-f]{64}$/.test(review.reviewDigest) && /^[0-9a-f]{64}$/.test(review.technical.inputDigest) &&
        JSON.stringify(review.options) === JSON.stringify({includeAnnotations:true,includeSuggestions:true,includeEditorNotes:false}) &&
        JSON.stringify(review.fidelity.filter(row => row.count > 0 || row.status !== 'preserved').map(row => `${row.key}:${row.status}:${row.count}`)) === JSON.stringify(rows) &&
        review.fidelity.find(row => row.key === 'file-revisions')?.detail === originalMarkerDetail, `${name}-independent-native-review`, {
          bookId: review.bookId, expectedBookId: nativeBookId, target: review.target, importedRevisionId: imported.revisionId,
          format: review.format, degraded: review.degraded, restoration: review.restoration,
          restorationLine: review.restorationLine, expectedRestorationLine: restoration, technical: review.technical,
          reviewDigest: review.reviewDigest, options: review.options,
          rows: review.fidelity.filter(row => row.count > 0 || row.status !== 'preserved').map(row => `${row.key}:${row.status}:${row.count}`),
          expectedRows: rows, originalMarkerDetail: review.fidelity.find(row => row.key === 'file-revisions')?.detail,
          expectedOriginalMarkerDetail: originalMarkerDetail,
        });
      at('export-receipt-recorded');
      const recordedNative = await native.evaluate(`window.ai7.inspectDeliverables().then(value=>value.exports)`);
      const bytes = await readFile(destination);
      requireJourney(recordedNative.length === 1, `${name}-one-real-receipt`);
      const receipt = recordedNative[0];
      requireJourney(receipt.bookId === nativeBookId && receipt.target.revisionId === review.target.revisionId &&
        receipt.outcome === 'created' && receipt.format === 'docx' && receipt.destination === destination && receipt.fileName === basename(destination) &&
        receipt.byteLength === bytes.length && receipt.technical.fileSha256 === digest(bytes), `${name}-receipt-binds-file-and-version`);
      await assertRenderer(native, `window.__j07.exportCard().querySelector('.export-receipt')?.dataset.exportOutcome==='created'`, `${name}-actual-created-receipt-ui`);
      at('export-file-parsed');
      const output = await readExportedDocx(destination);
      requireJourney(JSON.stringify(output.paragraphs.map(paragraph => paragraph.digest)) === JSON.stringify(expected.map(digest)), `${name}-full-output-reading`);
      requireJourney(JSON.stringify(output.comments) === JSON.stringify([{author:IMPORTED_MARKS_AUTHOR,digest:digest(annotation)}]) &&
        JSON.stringify(output.paragraphs.flatMap((paragraph,index) => paragraph.bold ? [index + 1] : [])) === JSON.stringify([EXPORT_INPUT.styledRun.block]) &&
        output.headerReference === true && output.parts['word/header1.xml'] === original.parts['word/header1.xml'], `${name}-comment-style-and-header`);
      requireJourney(mode === 'suggestions'
        ? JSON.stringify(output.insertions) === JSON.stringify([{author:IMPORTED_MARKS_AUTHOR,digest:digest(insertion)}]) && JSON.stringify(output.deletions) === JSON.stringify([{author:IMPORTED_MARKS_AUTHOR,digest:digest(deletion)}])
        : output.insertions.length === 0 && output.deletions.length === 0, `${name}-exact-output-mark-branch`);
      await openManuscript(native, name);
      const beforeReopen = await readNativeWordState(native, nativeBookId, name);
      requireJourney(JSON.stringify(beforeReopen.texts.map(digest)) === JSON.stringify(expected.map(digest)), `${name}-edited-current-reading`);
      // The exported revision is the edited current revision itself, not merely some revision after the import.
      requireJourney(beforeReopen.revisionId === review.target.revisionId, `${name}-exported-current-revision`);
      const history = await native.evaluate(`window.ai7.inspectDeliverables().then(value=>JSON.stringify(value.exports))`);
      const manualOnlySignals = `window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0}).then(page=>
        page.signals.length>0 && page.signals.every(signal=>signal.kind==='manual-edit-journal' && signal.source.bookId===${JSON.stringify(nativeBookId)}) &&
        page.nextSignalOffset===null)`;
      requireJourney(await native.evaluate(manualOnlySignals), `${name}-opt-out-no-word-signals`);
      at('restart-keeps-everything');
      await close();
      native = await launch({ root });
      await waitFor(native, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('button[data-book-id="${nativeBookId}"]')`, `${name}-reopen-exact-book-ready`);
      await clickSelector(native, `button[data-book-id="${nativeBookId}"]`, `${name}-reopen-exact-book`);
      await waitFor(native, `document.querySelector('.editor-shell[data-book-id="${nativeBookId}"] [data-testid="manuscript-editor"] > [data-block-id]')`, `${name}-reopened-editor`);
      await assertRenderer(native, PAGE_HELPERS, `${name}-reopened-page-helpers`);
      const reopened = await readNativeWordState(native, nativeBookId, name);
      requireJourney(JSON.stringify(reopened) === JSON.stringify(beforeReopen), `${name}-reopen-complete-text-marks-and-version`);
      await openDeliverables(native, name);
      requireJourney(await native.evaluate(`window.ai7.inspectDeliverables().then(value=>JSON.stringify(value.exports))`) === history &&
        await native.evaluate(manualOnlySignals) && digest(await readFile(manuscript)) === sourceDigest, `${name}-reopen-history-opt-out-original`);
      await waitFor(native, `window.__j07.exportRecords().length===1 && window.__j07.exportRecords()[0].dataset.preparationId===${JSON.stringify(receipt.preparationId)}`, `${name}-reopened-receipt-history-ui`);
      requireJourney(loopback.healthy() && loopback.observedRequests() === 0, `${name}-zero-network`);
      await close();
    };
    await nativeWordExport('suggestions', 'word-suggestions-export');
    await nativeWordExport('accepted-baseline', 'word-accepted-export');

    at('deliverables-save-in-place');
    const inlineRoot = await createCanonicalExternalDataRoot(resolve(runRoot, 'inline-deliverables-data'), checkout);
    const inline = await launch({ root: inlineRoot, picker: manuscript });
    await importAndOpen(inline, EXCERPT.title, false, 'landing', true);
    await sidebarNavigate(inline, SIDEBAR.section('deliverables'), 'inline-deliverables-entry');
    await waitFor(inline, `document.querySelector('[data-publication-action="designate"]')?.textContent === '存为里程碑并设为发稿版本…'`, 'inline-save-ready');
    await assertRenderer(inline, `(() => { const lines = Array.from(document.querySelectorAll('.deliverables-definition')); return lines.length === 3 && lines.every(line => { const r=line.getBoundingClientRect(); return r.width>0 && r.top>=0 && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth; }); })()`, 'inline-definitions-in-window');
    await assertRenderer(inline, `(() => { const button=document.querySelector('[data-publication-action="designate"]'); const r=button?.getBoundingClientRect(); return r && r.width>0 && r.height>0 && r.top>=0 && r.left>=0 && r.bottom<=innerHeight && r.right<=innerWidth; })()`, 'inline-save-in-first-screenful');
    await inline.evaluate(`document.querySelector('[data-publication-action="designate"]').addEventListener('click', (event) => { const style=getComputedStyle(event.currentTarget); window.__j07InlineBusy=event.currentTarget.getAttribute('aria-disabled')==='true' && style.opacity==='0.5' && style.cursor==='default'; }, { once: true })`);
    await pointerClick(inline, waitFor, '[data-publication-action="designate"]', 'inline-save-milestone');
    await assertRenderer(inline, `window.__j07InlineBusy === true`, 'inline-saving-disabled-style');
    await waitFor(inline, `document.querySelector('form.publication-designate input[type="radio"]')?.checked === true`, 'inline-saved-form');
    await assertRenderer(inline, `document.querySelector('[data-publication-field="scope"]')?.value === '全书定稿' && document.querySelector('[data-publication-field="basis"]')?.value === '编辑审定通过' && !document.querySelector('[data-testid="manuscript-editor"]')`, 'inline-defaults');
    await assertRenderer(inline, `(() => { const confirm=document.querySelector('[data-publication-action="confirm"]'); const r=confirm?.getBoundingClientRect(); return confirm===document.activeElement && r && r.width>0 && r.height>0 && r.top>=0 && r.left>=0 && r.bottom<=innerHeight && r.right<=innerWidth; })()`, 'inline-confirm-focused-in-window');
    await pressEnter(inline);
    await waitFor(inline, `document.querySelector('.publication-versions > li') !== null && document.querySelector('form.publication-designate') === null`, 'inline-designated');
    await assertRenderer(inline, `(async () => { const value=await window.ai7.inspectDeliverables(); const milestones=value.publication.milestones; const designations=value.publication.designations; return milestones.length===1 && milestones[0].label.startsWith('阶段留档 · ') && designations.length===1 && designations[0].current && designations[0].milestoneId===milestones[0].milestoneId; })()`, 'inline-single-saved-designation');
    await waitFor(inline, `document.querySelector('[data-package-ready="true"] [data-package-action="prepare"]')?.disabled === false`, 'inline-package-preparable');
    await close();

    at('import-and-open');
    let renderer = await launch({ picker: manuscript, save: exportPath });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true'`, 'product-ready');
    // The renderer holds the two 交付物 members, 导出's four, the package export's three and 导出数据库's four (Issue #434), and
    // nothing that could publish or send.
    await assertRenderer(renderer, `typeof globalThis.process === 'undefined' && typeof globalThis.require === 'undefined' && typeof window.ai7.inspectDeliverables === 'function' && typeof window.ai7.designatePublicationVersion === 'function' && ${EXPORT_MEMBERS_ONLY}`, 'renderer-api-boundary');
    await renderer.send('Page.setBypassCSP', { enabled: true });
    try {
      const fetchRejected = await renderer.evaluate(`(async()=>{try{await fetch(${JSON.stringify(loopback.url)});return false}catch{return true}})()`);
      requireJourney(fetchRejected === true && loopback.healthy() && loopback.observedRequests() === 0, 'renderer-network-denial');
    } finally {
      await renderer.send('Page.setBypassCSP', { enabled: false });
    }
    const historicalDigest = createHash('sha256').update(await readFile(manuscript)).digest('hex');
    await reviewHistoricalPublication(renderer, historicalDigest, metadata.size);
    await close();
    plantHistoricalPublicationDraft(dataRoot, historicalDigest, metadata.size);
    renderer = await launch({ save: exportPath });
    await waitFor(renderer, `document.querySelector('[data-screen="import-recovery"]')`, 'historical-publication-recovery');
    await click(renderer, '继续导入', 'historical-publication-continue');
    await waitFor(renderer, `document.querySelector('[data-import-target-choices]')`, 'historical-publication-recovered-target');
    await importAndOpen(renderer, EXCERPT.title, false, 'target');
    const historicalBookId = await renderer.evaluate(`document.querySelector('.editor-shell')?.dataset.bookId`);
    requireJourney(UUID_PATTERN.test(historicalBookId ?? ''), 'historical-publication-committed-book');
    await close();
    requireHistoricalPublication(dataRoot, historicalBookId, historicalDigest, metadata.size);
    renderer = await launch({ save: exportPath });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('button[data-book-id="${historicalBookId}"]')`, 'historical-publication-reopen-ready');
    await clickSelector(renderer, `button[data-book-id="${historicalBookId}"]`, 'historical-publication-open-exact-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id="${historicalBookId}"] [data-testid="manuscript-editor"] > [data-block-id]')`, 'historical-publication-editor');
    await assertRenderer(renderer, PAGE_HELPERS, 'page-helpers');
    const bookId = await renderer.evaluate(`document.querySelector('.editor-shell')?.dataset.bookId ?? null`);
    requireJourney(UUID_PATTERN.test(bookId ?? ''), 'book-identity');
    cancellation.throwIfRequested();

    at('deliverables-before-milestone');
    // Before any milestone the in-place save action is ready (Issue #1550).
    await openDeliverables(renderer, 'before-milestone');
    // J-14 dark pass (#935): 深色 through 设置 › 外观, this screen checked, then 跟随系统 again; back through the sidebar.
    await runJ14DarkPass({ renderer, journey: 'J-07', at, representative: '#screen[data-screen="book-deliverables"] > .page-content', returnTo: SIDEBAR.section('deliverables') });
    await waitForDeliverables(renderer, 'before-milestone-after-dark-pass');
    await assertRenderer(renderer, `(() => {
      const page = document.querySelector('[data-screen="book-deliverables"] > .book-deliverables');
      const block = window.__j07.block();
      const designate = window.__j07.action('designate');
      const actions = Array.from(page?.querySelectorAll(':scope > .workbench-actions button') ?? []).map((item) => item.textContent);
      return page?.dataset.bookId === ${JSON.stringify(bookId)} && !page.querySelector(':scope > .section-label') &&
        page.querySelector(':scope > h2')?.textContent === '工作 · 交付物' && !page.querySelector('.workbench-actions') &&
        actions.length === 0 && block.querySelector(':scope > h3')?.firstChild?.textContent === '发稿 · 稿件' &&
        block.dataset.publicationState === 'no-milestone' && window.__j07.items().length === 0 && block.querySelector('.milestone-list-empty') !== null &&
        designate instanceof HTMLButtonElement && !designate.disabled && designate.textContent === '存为里程碑并设为发稿版本…' &&
        window.__j07.form() === null && window.__j07.versions().length === 0 && block.querySelector('.publication-actuals-prompt') === null &&
        block.querySelector('.publication-change-notice') === null &&
        window.__j07.documents()?.querySelector(':scope > h3')?.textContent === '交付 · 衍生稿件' &&
        // New documents are made on 稿件 (Issue #1403): a technical card offers no way of making one, only 本书不做.
        Array.from(window.__j07.documents().querySelectorAll('li.production-document-card')).every((card) =>
          card.dataset.documentState === 'none' && card.querySelector('[data-document-action="create"], [data-document-action="blank"], [data-document-action="import"]') === null &&
          card.querySelector('[data-document-action="notForThisBook"]') instanceof HTMLButtonElement);
    })()`, 'save-and-designate-available-before-a-milestone');
    // Issue #416 (S67a): 图书交付包 comes last and waits for everything, naming what is missing.
    await waitFor(renderer, `window.__j07.pkg()?.dataset.packageReady === 'false'`, 'package-before-milestone');
    await assertRenderer(renderer, `(() => {
      const bundle = window.__j07.pkg();
      const prepare = bundle.querySelector('[data-package-action="prepare"]');
      return bundle.querySelector(':scope > h3')?.textContent === '图书交付包' && bundle.parentElement?.parentElement?.lastElementChild === bundle.parentElement &&
        window.__j07.condition('publication')?.dataset.conditionMet === 'false' && window.__j07.condition('work-records')?.dataset.conditionMet === 'true' &&
        prepare instanceof HTMLButtonElement && prepare.disabled &&
        window.__j07.packageReason() === '还不能准备：发稿版本未满足。' && window.__j07.packageVersions().length === 0 &&
        // A package with nothing to limit it has no 限制 heading, and no heading of the preview stands over nothing.
        bundle.querySelector('.package-preview') !== null && !Array.from(bundle.querySelectorAll('.package-preview > h5')).some((heading) => heading.textContent === '限制') &&
        window.__j07.emptyPreviewHeadings().length === 0;
    })()`, 'package-unavailable-before-a-milestone');
    const nothing = await renderer.evaluate(READ_PUBLICATION);
    requireJourney(nothing?.bookId === bookId && nothing.milestones.length === 0 && nothing.designations.length === 0 &&
      nothing.designate?.available === false && nothing.designate.unavailableReason === '先保存里程碑版本' && nothing.notice === null && nothing.prompt === null,
    'service-agrees-nothing-to-designate', nothing);
    await openManuscript(renderer, 'before-milestone');

    at('milestone-needs-a-purpose');
    // 标签 / 用途 / 说明 · 可选: 阶段留档 is chosen to begin with and an empty label saves under a dated default
    // (Issue #1410 item 21), so 保存里程碑版本 is ready at once; 自行输入 asks for the editor's own words.
    await openMilestoneForm(renderer, 'first');
    await assertRenderer(renderer, `(() => {
      const section = document.querySelector('details.milestone-section');
      const radios = Array.from(section.querySelectorAll('input[type="radio"][name="milestone-purpose"]'));
      const custom = section.querySelector('#milestone-purpose-custom');
      const save = window.__j07.milestoneSave();
      return section.querySelector('label[for="milestone-label"]')?.textContent === '标签' &&
        section.querySelector('fieldset.milestone-purpose-options > legend')?.textContent === '用途 · 说明这一版的下一步；选「交付候选」不会导出，也不会设为发稿版本。' &&
        section.querySelector('label[for="milestone-note"]')?.textContent === '说明 · 可选' &&
        radios.map((radio) => radio.closest('label')?.textContent).join('|') === '阶段留档|送审候选|交付候选|其他|自行输入' &&
        radios.filter((radio) => radio.checked).map((radio) => radio.value).join() === 'stage-archive' && custom instanceof HTMLInputElement && custom.hidden &&
        (document.querySelector('#milestone-label')?.placeholder ?? '').startsWith('阶段留档 · ') &&
        save instanceof HTMLButtonElement && !save.disabled;
    })()`, 'milestone-form-starts-with-defaults');
    await fill(renderer, '#milestone-label', FIRST.label, 'first-label');
    await choosePurpose(renderer, 'custom', 'first-purpose-custom');
    await assertRenderer(renderer, `(() => { const custom = document.querySelector('#milestone-purpose-custom'); const save = window.__j07.milestoneSave(); return custom instanceof HTMLInputElement && !custom.hidden && save?.disabled === true; })()`, 'milestone-custom-asks-for-words');
    await choosePurpose(renderer, FIRST.purpose, 'first-purpose');
    await assertRenderer(renderer, `(() => { const custom = document.querySelector('#milestone-purpose-custom'); const save = window.__j07.milestoneSave(); return custom instanceof HTMLInputElement && custom.hidden && save?.disabled === false; })()`, 'milestone-save-ready-with-a-purpose');

    at('milestone-first-saved');
    await fill(renderer, '#milestone-note', FIRST.note, 'first-note');
    // Nothing changed since the import, so the milestone designates r1 as it stands.
    await saveMilestone(renderer, FIRST, 'r1', 'first');
    await assertRenderer(renderer, `(() => { const radios = Array.from(document.querySelectorAll('details.milestone-section input[name="milestone-purpose"]')); return document.querySelector('#milestone-label')?.value === '' && document.querySelector('#milestone-note')?.value === '' && radios.filter((radio) => radio.checked).map((radio) => radio.value).join() === 'stage-archive' && window.__j07.milestoneSave()?.disabled === false; })()`, 'milestone-form-starts-again-with-defaults');

    at('milestone-changed-since');
    // One acknowledged edit: the manuscript is newer than 一审稿 (V2-UX-MILE-007).
    await acknowledgedEdit(renderer, FIRST_EDIT, 'first-edit');
    await openDeliverables(renderer, 'changed-since');
    await assertRenderer(renderer, `(() => { const items = window.__j07.items(); return items.length === 1 && items[0].querySelector('.milestone-label')?.textContent === '「一审稿」' && items[0].dataset.changedSince === 'true' && items[0].querySelector('.milestone-changed-since')?.textContent === '自「一审稿」后有修改' && window.__j07.action('designate')?.disabled === false; })()`, 'milestone-shows-changed-since');
    const changed = await renderer.evaluate(READ_PUBLICATION);
    requireJourney(changed?.milestones?.length === 1 && changed.milestones[0].changedSince === true && changed.milestones[0].changedSinceLabel === '自「一审稿」后有修改' &&
      changed.designate?.available === true, 'service-agrees-changed-since', changed);

    at('milestone-second-saved');
    // The second milestone freezes the edit as r2.
    await openManuscript(renderer, 'second');
    await openMilestoneForm(renderer, 'second');
    await fill(renderer, '#milestone-label', SECOND.label, 'second-label');
    await choosePurpose(renderer, SECOND.purpose, 'second-purpose');
    await saveMilestone(renderer, SECOND, 'r2', 'second');

    at('milestones-listed');
    await openDeliverables(renderer, 'listed');
    const listed = await renderer.evaluate(READ_PUBLICATION);
    requireJourney(Array.isArray(listed?.milestones) && listed.milestones.length === 2 &&
      listed.milestones[0].label === SECOND.label && listed.milestones[0].purposeKind === SECOND.purpose && listed.milestones[0].revisionLabel === 'r2' && listed.milestones[0].changedSince === false &&
      listed.milestones[1].label === FIRST.label && listed.milestones[1].purposeKind === FIRST.purpose && listed.milestones[1].revisionLabel === 'r1' && listed.milestones[1].changedSince === true &&
      listed.milestones.every((item) => UUID_PATTERN.test(item.milestoneId) && item.designated === false) && listed.designations.length === 0,
    'service-lists-two-milestones', listed);
    const second = listed.milestones[0].milestoneId;
    const first = listed.milestones[1].milestoneId;
    // Newest first, each with its purpose, exact version, actor and time, note and later changes (MILE-008).
    await assertRenderer(renderer, `(() => {
      const items = window.__j07.items();
      const read = (item) => [item.dataset.milestoneId, item.querySelector('.milestone-label')?.textContent, item.dataset.purposeKind, item.dataset.revisionLabel, item.dataset.changedSince, item.dataset.publicationCurrent].join('|');
      return JSON.stringify(items.map(read)) === ${JSON.stringify(JSON.stringify([
        [second, `「${SECOND.label}」`, SECOND.purpose, 'r2', 'false', 'false'].join('|'),
        [first, `「${FIRST.label}」`, FIRST.purpose, 'r1', 'true', 'false'].join('|'),
      ]))} &&
        (items[0].querySelector('.milestone-meta')?.textContent ?? '').startsWith(${JSON.stringify(`用途：${SECOND.purposeLabel} · 修订版 r2 · 本机编辑 · `)}) &&
        (items[1].querySelector('.milestone-meta')?.textContent ?? '').startsWith(${JSON.stringify(`用途：${FIRST.purposeLabel} · 修订版 r1 · 本机编辑 · `)}) &&
        items[0].querySelector('.milestone-note') === null && items[1].querySelector('.milestone-note')?.textContent === ${JSON.stringify(`说明：${FIRST.note}`)} &&
        items[0].querySelector('.milestone-changed-since') === null && items[1].querySelector('.milestone-changed-since')?.textContent === '自「一审稿」后有修改';
    })()`, 'two-milestones-listed-newest-first');
    // None is final and none designated: no mark, no current item, no word that ranks one above the other.
    await assertRenderer(renderer, `window.__j07.items().every((item) => item.dataset.publicationCurrent === 'false' && !item.hasAttribute('aria-current') && item.querySelector('.publication-version-mark') === null && !/最终|终稿|最新/.test(item.textContent ?? '')) && window.__j07.versions().length === 0 && window.__j07.form() === null`, 'none-final-none-designated');
    // Every identity stays in a closed 查看技术详情, one step below the words it belongs to (LAYER-001).
    await assertRenderer(renderer, `(() => { const text = window.__j07.decisionText(); const layers = Array.from(window.__j07.block().querySelectorAll('details[data-technical-layer]')); return !/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(text) && !/[0-9a-f]{64}/.test(text) && layers.length === 3 && layers.every((layer) => (!layer.open || layer.hidden) && ['查看技术详情', '记录信息'].includes(layer.querySelector('summary')?.textContent)); })()`, 'identities-in-closed-technical-layers');

    at('designate-form');
    await clickSelector(renderer, '[data-screen="book-deliverables"] [data-publication-action="designate"]', 'designate-open');
    await waitFor(renderer, `window.__j07.form() !== null && document.activeElement === window.__j07.radios()[0]`, 'designate-form-open', 10_000);
    // Every milestone as a choice, the newest chosen; what will be recorded; the two fields with routine words; and the
    // confirm ready (Issue #1410 item 22).
    await assertRenderer(renderer, `(() => {
      const form = window.__j07.form();
      const radios = window.__j07.radios();
      const statement = form.querySelector('.publication-statement');
      const confirm = window.__j07.action('confirm');
      const cancel = window.__j07.action('cancel');
      const scope = window.__j07.field('scope');
      const basis = window.__j07.field('basis');
      const terms = Array.from(form.querySelectorAll('dl.publication-designate-summary > dt')).map((term) => term.textContent);
      const reason = form.querySelector('.publication-confirm-reason');
      // Issue #1410 item 22: the newest milestone is chosen, with 全书定稿 / 编辑审定通过 written in, so 设为发稿版本 is ready.
      return JSON.stringify(radios.map((radio) => radio.value)) === ${JSON.stringify(JSON.stringify([second, first]))} && radios[0].checked && !radios[1].checked &&
        form.querySelector('fieldset > legend')?.textContent === '选择里程碑版本' &&
        statement?.textContent === ${JSON.stringify(STATEMENT)} && statement.checkVisibility() && statement.getBoundingClientRect().height > 0 &&
        JSON.stringify(terms) === '["图书","稿件","里程碑版本","与当前稿件","操作人","时间"]' &&
        scope instanceof HTMLInputElement && scope.value === '全书定稿' && scope.closest('label')?.querySelector('.publication-field-label')?.textContent === '发稿范围' &&
        basis instanceof HTMLTextAreaElement && basis.value === '编辑审定通过' && basis.closest('label')?.querySelector('.publication-field-label')?.textContent === '依据' &&
        confirm instanceof HTMLButtonElement && !confirm.disabled && confirm.getAttribute('aria-label') === '设为发稿版本' &&
        cancel instanceof HTMLButtonElement && !cancel.disabled && cancel.textContent === '取消' &&
        reason instanceof HTMLElement && reason.hidden;
    })()`, 'designate-form-preselects-the-newest-with-defaults');
    await chooseDesignation(renderer, second, 'designate-choose-second');
    await assertRenderer(renderer, `(() => { const values = window.__j07.summary(); return values[0] === ${JSON.stringify(EXCERPT.title)} && values[1].startsWith('主稿件 · 当前修订版 r2') && values[2].startsWith(${JSON.stringify(`「${SECOND.label}」 · r2 · `)}) && values[3] === '与当前稿件一致' && values[4] === '本机编辑' && values[5] === '确认时记录'; })()`, 'designate-summary-names-the-exact-version');
    // 发稿范围 counts characters as the service does: 81 CJK characters are too many, while 80 characters
    // outside the Basic Multilingual Plane — 160 UTF-16 units, past any HTML maxLength of 80 — are not.
    await fill(renderer, 'form.publication-designate [data-publication-field="scope"]', '范'.repeat(81), 'designate-scope-too-long');
    await assertRenderer(renderer, `(() => { const scope = window.__j07.field('scope'); const problem = scope.closest('label').querySelector('.publication-field-problem'); return scope.getAttribute('aria-invalid') === 'true' && !problem.hidden && problem.textContent === '发稿范围最多 80 个字符，现在 81 个。' && window.__j07.action('confirm').disabled; })()`, 'designate-scope-bound-refuses-81');
    await fill(renderer, 'form.publication-designate [data-publication-field="scope"]', '𠀀'.repeat(80), 'designate-scope-supplementary');
    await assertRenderer(renderer, `(() => { const scope = window.__j07.field('scope'); return scope.value.length === 160 && scope.getAttribute('aria-invalid') === 'false' && scope.closest('label').querySelector('.publication-field-problem').hidden; })()`, 'designate-scope-bound-counts-characters');
    await fill(renderer, 'form.publication-designate [data-publication-field="scope"]', PRINT.scope, 'designate-scope');
    await fill(renderer, 'form.publication-designate [data-publication-field="basis"]', PRINT.basis, 'designate-basis');
    await assertRenderer(renderer, `window.__j07.action('confirm')?.disabled === false && window.__j07.form().querySelector('.publication-confirm-reason')?.hidden === true`, 'designate-ready');

    at('designate-confirmed');
    await confirmWithStatement(renderer, `已设为发稿版本 · 「${SECOND.label}」 · r2 · ${PRINT.scope}`, 'designate');
    // 发稿版本 on the chosen milestone and on no other; one record with its scope, basis and time; the pending
    // 录入定价与首印 line with 录入… beside it (Issue #430, S82); no change notice, because the manuscript is exactly r2.
    await assertRenderer(renderer, `(() => {
      const block = window.__j07.block();
      const current = window.__j07.items().filter((item) => item.dataset.publicationCurrent === 'true');
      const marks = Array.from(block.querySelectorAll('.publication-version-mark'));
      const versions = window.__j07.versions();
      const prompt = block.querySelector('.publication-actuals-prompt');
      return current.length === 1 && current[0].dataset.milestoneId === ${JSON.stringify(second)} && marks.length === 1 && current[0].contains(marks[0]) && marks[0].textContent === '发稿版本' &&
        versions.length === 1 && versions[0].dataset.publicationCurrent === 'true' && versions[0].dataset.designatedMilestoneId === ${JSON.stringify(second)} &&
        versions[0].querySelector('.publication-version-title')?.textContent === ${JSON.stringify(`第 1 次设为发稿版本 · 「${SECOND.label}」 · r2`)} &&
        versions[0].querySelector('.publication-scope')?.textContent === ${JSON.stringify(`发稿范围：${PRINT.scope}`)} &&
        versions[0].querySelector('.publication-basis')?.textContent === ${JSON.stringify(`依据：${PRINT.basis}`)} &&
        (versions[0].querySelector('.publication-recorded')?.textContent ?? '').startsWith('本机编辑 · ') &&
        prompt?.textContent === ${JSON.stringify(ACTUALS_PROMPT)} && prompt.querySelectorAll('button, a, input, select, textarea').length === 0 &&
        prompt.nextElementSibling === window.__j07.action('actuals') && prompt.nextElementSibling?.textContent === '录入…' &&
        block.querySelector('.publication-change-notice') === null && block.dataset.changeNotice === 'false' &&
        document.activeElement === window.__j07.action('designate');
    })()`, 'designated-on-the-chosen-milestone');
    const once = await renderer.evaluate(READ_PUBLICATION);
    requireJourney(once?.designations?.length === 1 && once.designations[0].ordinal === 1 && once.designations[0].current === true &&
      once.designations[0].milestoneId === second && once.designations[0].revisionLabel === 'r2' && once.designations[0].scope === PRINT.scope &&
      once.designations[0].basis === PRINT.basis && UUID_PATTERN.test(once.designations[0].publicationVersionId) &&
      once.milestones.filter((item) => item.designated).map((item) => item.milestoneId).join('|') === second && once.notice === null && once.prompt === ACTUALS_PROMPT,
    'service-agrees-designated', once);
    const printVersion = once.designations[0];
    await assertRenderer(renderer, `window.__j07.versions()[0]?.dataset.publicationVersionId === ${JSON.stringify(printVersion.publicationVersionId)}`, 'history-is-the-service-record');
    await assertNoForbiddenWords(renderer, 'designated-without-forbidden-words');

    at('designate-repeat-unchanged');
    // The same milestone, scope and basis again: nothing is appended, and the status says so.
    await designate(renderer, { milestoneId: second, ...PRINT }, `已是当前发稿版本 · 「${SECOND.label}」 · r2 · ${PRINT.scope}`, 'repeat');
    const repeated = await renderer.evaluate(READ_PUBLICATION);
    requireJourney(repeated?.designations?.length === 1 && JSON.stringify(repeated.designations[0]) === JSON.stringify(printVersion), 'repeat-recorded-nothing', repeated);
    await assertRenderer(renderer, `window.__j07.versions().length === 1 && window.__j07.versions()[0].dataset.publicationVersionId === ${JSON.stringify(printVersion.publicationVersionId)}`, 'repeat-history-unchanged');

    at('change-notice-after-edit');
    // An acknowledged edit after the designation: the Publication Version Change Notice names the version it
    // was set on, and the designation itself stays where it was (PUB-006).
    await openManuscript(renderer, 'notice');
    await acknowledgedEdit(renderer, SECOND_EDIT, 'second-edit');
    await openDeliverables(renderer, 'notice');
    await assertRenderer(renderer, `(() => {
      const block = window.__j07.block();
      const notice = block.querySelector('.publication-change-notice');
      const current = window.__j07.items().find((item) => item.dataset.publicationCurrent === 'true');
      return block.dataset.changeNotice === 'true' && notice?.querySelector('strong')?.textContent === '自发稿版本后有修改' && (notice.textContent ?? '').includes('发稿版本定在 r2') &&
        current?.dataset.milestoneId === ${JSON.stringify(second)} && current.querySelector('.publication-version-mark')?.textContent === '发稿版本' &&
        current.querySelector('.milestone-changed-since')?.textContent === '自「二审稿」后有修改' && window.__j07.versions().length === 1;
    })()`, 'change-notice-names-the-designated-version');
    const noticed = await renderer.evaluate(READ_PUBLICATION);
    requireJourney(noticed?.notice?.label === '自发稿版本后有修改' && noticed.notice.publicationVersionId === printVersion.publicationVersionId &&
      noticed.notice.revisionLabel === 'r2' && JSON.stringify(noticed.designations) === JSON.stringify([printVersion]), 'service-agrees-change-notice', noticed);

    at('designate-older-milestone');
    // A newer designation is a separate manual one (PUB-007): the older milestone, chosen exactly — not the
    // latest — with its relation to the current manuscript stated before the confirm.
    await openDesignateForm(renderer, 'older');
    await chooseDesignation(renderer, first, 'older-choose');
    await assertRenderer(renderer, `(() => { const values = window.__j07.summary(); return values[2].startsWith(${JSON.stringify(`「${FIRST.label}」 · r1 · `)}) && values[3] === '自「一审稿」后有修改'; })()`, 'older-summary-states-the-relation');
    await fill(renderer, 'form.publication-designate [data-publication-field="scope"]', EBOOK.scope, 'older-scope');
    await fill(renderer, 'form.publication-designate [data-publication-field="basis"]', EBOOK.basis, 'older-basis');
    await confirmWithStatement(renderer, `已设为发稿版本 · 「${FIRST.label}」 · r1 · ${EBOOK.scope}`, 'older');
    await assertRenderer(renderer, `(() => {
      const block = window.__j07.block();
      const current = window.__j07.items().filter((item) => item.dataset.publicationCurrent === 'true');
      const versions = window.__j07.versions();
      return current.length === 1 && current[0].dataset.milestoneId === ${JSON.stringify(first)} && block.querySelectorAll('.publication-version-mark').length === 1 &&
        versions.map((item) => item.dataset.publicationOrdinal + ':' + item.dataset.publicationCurrent + ':' + item.dataset.designatedMilestoneId).join('|') === ${JSON.stringify(`2:true:${first}|1:false:${second}`)} &&
        versions[1].dataset.publicationVersionId === ${JSON.stringify(printVersion.publicationVersionId)} &&
        versions[1].querySelector('.publication-scope')?.textContent === ${JSON.stringify(`发稿范围：${PRINT.scope}`)} &&
        versions[0].querySelector('.publication-current-mark')?.textContent === '当前发稿版本' && versions[1].querySelector('.publication-current-mark') === null &&
        block.querySelector('.publication-change-notice') !== null;
    })()`, 'newer-designation-is-a-separate-record');
    const twice = await renderer.evaluate(READ_PUBLICATION);
    requireJourney(twice?.designations?.length === 2 && twice.designations[0].ordinal === 2 && twice.designations[0].current === true &&
      twice.designations[0].milestoneId === first && twice.designations[0].revisionLabel === 'r1' && twice.designations[0].scope === EBOOK.scope &&
      twice.designations[0].basis === EBOOK.basis && twice.designations[1].current === false &&
      JSON.stringify({ ...twice.designations[1], current: true }) === JSON.stringify(printVersion) && twice.notice?.revisionLabel === 'r1',
    'older-designation-kept-as-it-was', twice);
    cancellation.throwIfRequested();

    at('export-note-added');
    // The file's own 批注 and 修改建议 stand where the import put them, open and under the author's name; the
    // editor adds one 备注 on a paragraph no stage edits.
    await openManuscript(renderer, 'note');
    await waitFor(renderer, `document.querySelector('.manuscript-source-table td') && document.querySelector('.manuscript-source-image img')?.naturalWidth > 0`, 'readonly-table-and-image-visible');
    await assertRenderer(renderer, `document.querySelector('[data-block-kind="table"]')?.getAttribute('contenteditable') === 'false' && document.querySelector('.manuscript-source-label')?.textContent.includes('只读 · 导出时从原文件完整恢复')`, 'readonly-table-not-editable');
    await assertRenderer(renderer, MARK_HELPERS, 'mark-helpers');
    await assertRenderer(renderer, `(() => { const head = window.__j07m.text(${NOTE.block})?.slice(0, ${NOTE.to}) ?? ''; return window.__j07m.blocks().length === ${EXCERPT.blocks} && head.length === ${NOTE.to} && Array.from(new Intl.Segmenter('zh-CN', { granularity: 'grapheme' }).segment(head)).length === ${NOTE.to}; })()`, 'note-paragraph-markable');
    await assertRenderer(renderer, `(() => {
      const annotation = window.__j07m.mark('annotation', ${EXPORT_INPUT.comment.block});
      const suggestion = window.__j07m.mark('change-suggestion', ${EXPORT_INPUT.replacement.block});
      const standing = (nodes) => nodes.length > 0 && nodes.every((node) => node.dataset.markSource === 'imported-author' && node.dataset.markStatus === 'open' && node.dataset.markAnchor === 'exact');
      return standing(annotation) && standing(suggestion) && window.__j07m.marks().length === annotation.length + suggestion.length;
    })()`, 'imported-marks-stand');
    await openSelectionMenu(renderer, NOTE.block, NOTE.from, NOTE.to, 'note-menu');
    await clickSelector(renderer, '.editorial-mark-menu-layer [data-mark-menu] [data-mark-action="add-editor-note"]', 'note-choose');
    await waitFor(renderer, `window.__j07m.composer()?.dataset.markComposer === 'create-editor-note'`, 'note-composer', 15_000);
    await assertRenderer(renderer, `window.__j07m.write('body', ${JSON.stringify(NOTE.body)}) && window.__j07m.act('submit')`, 'note-submit');
    await waitFor(renderer, `window.__j07m.composer() === null && window.__j07m.mark('editor-note', ${NOTE.block}).length > 0`, 'note-drawn', 30_000);
    await assertRenderer(renderer, `window.__j07m.markText('editor-note', ${NOTE.block}) === window.__j07m.text(${NOTE.block}).slice(${NOTE.from}, ${NOTE.to})`, 'note-on-its-words');

    at('export-open-current');
    // 导出… of the current revision: the unsaved edit becomes revision r3 — not a milestone — and the card reviews
    // it with 含批注 and 含修改建议（作为修订） on and 含备注 off, DOCX chosen of the three formats (PDF and the
    // Markdown 备用格式 since Issue #500), focus on it.
    await openDeliverables(renderer, 'export');
    await assertRenderer(renderer, `(() => { const menus = Array.from(document.querySelectorAll('[data-screen="book-deliverables"] [data-export-menu]')); return window.__j07.exportCard() === null && menus.length === 3 && menus.every(menu=>Array.from(menu.querySelectorAll('[data-export-format-action]')).map(node=>node.dataset.exportFormatAction).join(',')==='docx,pdf,markdown') && window.__j07.block().querySelector('section.export-records-section')?.dataset.exportRecords === '0'; })()`, 'export-openers-name-their-version');
    await clickSelector(renderer, 'section.deliverables-publication [data-export-menu] > summary', 'export-current-menu');
    await clickSelector(renderer, '[data-screen="book-deliverables"] section.deliverables-publication [data-export-action="open"][data-export-target="current"]', 'export-open');
    await waitFor(renderer, `window.__j07.exportCard()?.dataset.exportPhase === 'done' && window.__j07.exportCard()?.querySelector('.export-receipt')?.dataset.exportOutcome === 'created'`, 'export-written', 120_000);
    at('export-receipt-recorded');
    // 交付物 lists the export with what it came to; the service's receipt names the file on disk byte for byte,
    // and the chosen folder holds that one file and nothing half-written.
    await waitFor(renderer, `window.__j07.block()?.querySelector('section.export-records-section')?.dataset.exportRecords === '1'`, 'export-record-listed', 30_000);
    const recorded = await renderer.evaluate(`window.ai7.inspectDeliverables().then((deliverables) => deliverables.exports.map((record) => ({ preparationId: record.preparationId, outcome: record.outcome, outcomeLabel: record.outcomeLabel, fileName: record.fileName, destination: record.destination, target: record.target, byteLength: record.byteLength, revealAvailable: record.revealAvailable, fileSha256: record.technical.fileSha256, retentionMatches: record.retention !== null && record.retentionSummary === window.__j07.exportCard()?.querySelector('.export-fidelity .export-retention-summary')?.textContent && record.retentionSummary === window.__j07.exportCard()?.querySelector('.export-receipt .export-retention-summary')?.textContent })))`);
    const written = await readFile(exportPath);
    requireJourney(Array.isArray(recorded) && recorded.length === 1 && recorded[0].outcome === 'created' && recorded[0].outcomeLabel === EXPORTED_LABEL &&
      recorded[0].fileName === EXPORT_FILE && recorded[0].destination === exportPath && recorded[0].target?.kind === 'current' && recorded[0].target.milestoneId === null &&
      recorded[0].target.revisionLabel === 'r3' && recorded[0].revealAvailable === true && recorded[0].byteLength === written.length &&
      recorded[0].fileSha256 === createHash('sha256').update(written).digest('hex') && recorded[0].retentionMatches === true && UUID_PATTERN.test(recorded[0].preparationId),
    'service-receipt-names-the-file', Array.isArray(recorded) ? recorded.map((record) => ({ outcome: record.outcome, byteLength: record.byteLength, onDisk: written.length })) : recorded);
    requireJourney(JSON.stringify(await readdir(exportsRoot)) === JSON.stringify([EXPORT_FILE]), 'export-folder-holds-one-file');
    await assertRenderer(renderer, `(() => {
      const records = window.__j07.exportRecords();
      const layer = records[0]?.querySelector('details.technical-details');
      return records.length === 1 && records[0].dataset.preparationId === ${JSON.stringify(recorded[0].preparationId)} && records[0].dataset.exportOutcome === 'created' &&
        (records[0].querySelector('.export-record-line')?.textContent ?? '').startsWith(${JSON.stringify(`${EXPORTED_LABEL} · 「${EXPORT_FILE}」 · 修订版 r3 · `)}) &&
        records[0].querySelector('.export-record-detail')?.textContent === ${JSON.stringify(`已新建「${EXPORT_FILE}」。`)} &&
        layer instanceof HTMLDetailsElement && (!layer.open || layer.hidden) && !/[0-9a-f]{64}/.test(records[0].querySelector('.export-record-line').textContent);
    })()`, 'export-record-reads-the-receipt');

    at('export-file-parsed');
    // The written file read back by the runner: the manuscript's paragraphs as they stand — the two edits in the
    // first — with the untouched paragraph's bold run and the header byte for byte from the original, the author's
    // 批注 and tracked replacement under the author's name, and no 备注.
    const digestOf = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
    const spanDigest = async (span) => digestOf(await admittedSpanText(EXCERPT.source, span));
    const excerpt = await admittedParagraphs(EXCERPT);
    const expectedParagraphs = excerpt.map((text, index) => digestOf(index === 0 ? `${text}${FIRST_EDIT}${SECOND_EDIT}` : text));
    const original = await readExportedDocx(manuscript);
    const exported = await readExportedDocx(exportPath);
    const inputParts = unzipSync(await readFile(manuscript));
    const outputParts = unzipSync(written);
    requireJourney(digestOf(inputParts['word/media/source-preview.png']) === digestOf(outputParts['word/media/source-preview.png']), 'export-readonly-image-bytes');
    const tableXml = (bytes) => new TextDecoder().decode(bytes).match(/<w:tbl>[\s\S]*?<\/w:tbl>/)?.[0];
    requireJourney(tableXml(inputParts['word/document.xml']) === tableXml(outputParts['word/document.xml']), 'export-readonly-table-xml');
    requireJourney(JSON.stringify(exported.paragraphs.map((paragraph) => paragraph.digest)) === JSON.stringify(expectedParagraphs), 'export-paragraphs-as-the-manuscript',
      { paragraphs: exported.paragraphs.length, differing: exported.paragraphs.map((paragraph, index) => paragraph.digest === expectedParagraphs[index] ? 0 : index + 1).filter(Boolean) });
    requireJourney(JSON.stringify(exported.paragraphs.map((paragraph, index) => paragraph.bold ? index + 1 : 0).filter(Boolean)) === JSON.stringify([EXPORT_INPUT.styledRun.block]), 'export-keeps-the-styled-run');
    requireJourney(exported.headerReference === true && typeof exported.parts['word/header1.xml'] === 'string' && exported.parts['word/header1.xml'] === original.parts['word/header1.xml'], 'export-keeps-the-header');
    requireJourney(JSON.stringify(exported.comments) === JSON.stringify([{ author: IMPORTED_MARKS_AUTHOR, digest: await spanDigest(EXPORT_INPUT.comment.text) }]),
      'export-writes-the-annotation-and-no-note', exported.comments.map((comment) => comment.author === IMPORTED_MARKS_AUTHOR ? 'file-author' : comment.author === '备注' ? 'note' : 'other'));
    requireJourney(JSON.stringify(exported.insertions) === JSON.stringify([{ author: IMPORTED_MARKS_AUTHOR, digest: await spanDigest(EXPORT_INPUT.replacement.insert) }]) &&
      JSON.stringify(exported.deletions) === JSON.stringify([{ author: IMPORTED_MARKS_AUTHOR, digest: await spanDigest({ block: EXPORT_INPUT.replacement.block, from: EXPORT_INPUT.replacement.from, to: EXPORT_INPUT.replacement.to }) }]),
    'export-writes-the-suggestion-as-a-revision', { insertions: exported.insertions.length, deletions: exported.deletions.length });
    requireJourney(JSON.stringify(Object.keys(exported.parts).sort()) === JSON.stringify(EXPORTED_PARTS), 'export-package-parts', Object.keys(exported.parts).sort());
    // 完成 closes the card; 交付物 drew its 导出… again after the export, and focus finds the one it came from.
    await exportAct(renderer, 'close', 'export-close');
    await waitFor(renderer, `window.__j07.exportCard() === null && document.activeElement === window.__j07.exportOpener('current')`, 'export-closed-focus-returns', 10_000);

    at('restart-keeps-everything');
    // A restart moves nothing: 交付物 answers byte for byte as before, and 工作概览 reads it as one line.
    const beforeRestart = await renderer.evaluate(`window.ai7.inspectDeliverables().then((deliverables) => JSON.stringify(deliverables))`);
    requireJourney(typeof beforeRestart === 'string' && beforeRestart.length > 0, 'restart-read-before');
    await close();
    renderer = await launch({ save: 'cancel' });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]') && document.querySelector('.recent-work-item button')`, 'restart-prior-work');
    await assertRenderer(renderer, PAGE_HELPERS, 'restart-page-helpers');
    await assertRenderer(renderer, `(() => { document.querySelector('.recent-work-item button').click(); return true; })()`, 'restart-open');
    await waitFor(renderer, `document.querySelector('[data-screen="editor"] [data-testid="manuscript-editor"] > [data-block-id]')`, 'restart-editor');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'restart-overview');
    await waitFor(renderer, `document.querySelector('[data-screen="book-overview"] .book-deliverables-summary[data-deliverables-state="designated"] [data-deliverables-action="open"]')`, 'restart-overview-line');
    await assertRenderer(renderer, `(() => { const line = document.querySelector('[data-screen="book-overview"] .book-deliverables-summary'); const open = line.querySelector('[data-deliverables-action="open"]'); return line.dataset.deliverablesBookId === ${JSON.stringify(bookId)} && line.querySelector('h3')?.textContent === '交付物' && line.querySelector('p')?.textContent === ${JSON.stringify(`发稿 · 里程碑版本 2 个 · 发稿版本「${FIRST.label}」 · r1 · ${EBOOK.scope} · 自发稿版本后有修改`)} && open instanceof HTMLButtonElement && open.textContent === '打开交付物'; })()`, 'overview-line-reads-the-publication');
    await sidebarNavigate(renderer, SIDEBAR.section('deliverables'), 'overview-opens-deliverables');
    await waitForDeliverables(renderer, 'restart');
    const afterRestart = await renderer.evaluate(`window.ai7.inspectDeliverables().then((deliverables) => JSON.stringify(deliverables))`);
    requireJourney(afterRestart === beforeRestart, 'restart-moved-nothing');
    await assertRenderer(renderer, `(() => {
      const block = window.__j07.block();
      const items = window.__j07.items();
      const versions = window.__j07.versions();
      return JSON.stringify(items.map((item) => item.dataset.milestoneId + ':' + item.dataset.publicationCurrent)) === ${JSON.stringify(JSON.stringify([`${second}:false`, `${first}:true`]))} &&
        JSON.stringify(versions.map((item) => item.dataset.publicationVersionId)) === ${JSON.stringify(JSON.stringify([twice.designations[0].publicationVersionId, printVersion.publicationVersionId]))} &&
        block.dataset.changeNotice === 'true' && block.querySelector('.publication-actuals-prompt') !== null;
    })()`, 'restart-page-unmoved');

    at('actuals-prompt-and-words');
    // The 录入定价与首印 line is recorded and pending, with no action until the evaluation features take it up;
    // nothing anywhere says published, sent, delivered or received; and nothing exports, publishes or sends.
    await assertRenderer(renderer, `(() => { const prompt = window.__j07.block().querySelector('.publication-actuals-prompt'); return prompt?.textContent === ${JSON.stringify(ACTUALS_PROMPT)} && prompt.querySelectorAll('button, a, input, select, textarea, [tabindex]').length === 0 && prompt.closest('button, a') === null && prompt.nextElementSibling === window.__j07.action('actuals') && prompt.nextElementSibling?.textContent === '录入…'; })()`, 'actuals-prompt-pending-with-entry');
    await assertNoForbiddenWords(renderer, 'restart-without-forbidden-words');
    // The only controls that name 导出 are 导出… of each version (Issue #413); nothing publishes or sends.
    await assertRenderer(renderer, `(() => { const controls = Array.from(document.querySelectorAll('button, a, [role="button"], [role="menuitem"]')); const actions = Array.from(window.__j07.block().querySelectorAll('[data-publication-action]')).map((node) => node.dataset.publicationAction); return !controls.some((node) => /发布|发送/.test(node.textContent ?? '')) && controls.filter((node) => /导出/.test(node.textContent ?? '')).every((node) => node.dataset.exportAction === 'open' || node.hasAttribute('data-export-clean')) && JSON.stringify(actions) === '["designate","actuals"]' && ${EXPORT_MEMBERS_ONLY}; })()`, 'no-publish-or-send-action');

    at('export-cancel-creates-nothing');
    // The Save dialog's launch answer is single-use, so each branch gets its own launch. This launch's cancellation goes to a lossy
    // Markdown export: the card stays with its rows open, focuses 重新选择保存位置 and is dismissed by 完成, which returns focus to
    // the 导出… that opened it. (Pressing 重新选择保存位置 would open the platform's own dialog; the unit tests cover that path.)
    await assertRenderer(renderer, `window.__j07.exportCard() === null`, 'cancel-no-card-after-restart');
    await clickSelector(renderer, `ol.milestone-list > li[data-milestone-id="${first}"] [data-export-menu] > summary`, 'cancel-lossy-menu');
    await clickSelector(renderer, `ol.milestone-list > li[data-milestone-id="${first}"] [data-export-format-action="markdown"]`, 'cancel-open');
    // The open rows are already drawn while the dialog is up (phase 'choosing'); only the cancelled phase holds the retry and its focus.
    await waitFor(renderer, `window.__j07.exportCard()?.dataset.exportPhase === 'cancelled' && window.__j07.status().includes('取消') && window.__j07.exportCard().querySelector('.export-fidelity-details')?.open === true`, 'cancel-native-dialog', 120_000);
    await assertRenderer(renderer, `document.activeElement === window.__j07.exportAction('retry')`, 'cancel-retry-focused');
    requireJourney(!existsSync(cancelledPath) && JSON.stringify(await readdir(exportsRoot)) === JSON.stringify([EXPORT_FILE]), 'cancel-wrote-nothing');
    await exportAct(renderer, 'close', 'cancel-close');
    await waitFor(renderer, `window.__j07.exportCard() === null && document.activeElement === window.__j07.exportOpener('milestone', ${JSON.stringify(first)})`, 'cancel-close-returns-focus', 10_000);
    // A lossless DOCX, cancelled on a launch of its own, leaves no card at all.
    await close();
    renderer = await launch({ save: 'cancel' });
    await reopenDeliverables(renderer, 'cancel-lossless');
    await clickSelector(renderer, `ol.milestone-list > li[data-milestone-id="${first}"] [data-export-menu] > summary`, 'cancel-lossless-menu');
    await clickSelector(renderer, `ol.milestone-list > li[data-milestone-id="${first}"] [data-export-format-action="docx"]`, 'cancel-lossless-open');
    await waitFor(renderer, `window.__j07.exportCard() === null && window.__j07.status().includes('取消')`, 'cancel-lossless-card-gone', 120_000);
    requireJourney(!existsSync(cancelledPath) && JSON.stringify(await readdir(exportsRoot)) === JSON.stringify([EXPORT_FILE]), 'cancel-lossless-wrote-nothing');

    at('j14-designate-keyboard');
    // The form without a pointer: Enter on 设为发稿版本… opens it on its first choice — the newest milestone, already chosen with
    // the routine scope and basis (Issue #1410 item 22) — an arrow chooses the other, Tab
    // reaches 发稿范围, 依据, the confirm and 取消 with visible focus, and Enter on 取消 closes it with focus back
    // on the opener and nothing recorded.
    await assertRenderer(renderer, `(() => { const open = window.__j07.action('designate'); if (!(open instanceof HTMLButtonElement) || open.disabled) return false; open.focus(); return document.activeElement === open; })()`, 'keyboard-opener-focused');
    await pressEnter(renderer);
    await waitFor(renderer, `(() => { const radios = window.__j07.radios(); return window.__j07.form() !== null && radios.length === 2 && document.activeElement === radios[0] && radios[0].checked && !radios[1].checked && window.__j07.field('scope')?.value === '全书定稿' && window.__j07.field('basis')?.value === '编辑审定通过'; })()`, 'keyboard-form-opens-on-its-first-choice', 10_000);
    await press(renderer, 'ArrowDown');
    await waitFor(renderer, `(() => { const radios = window.__j07.radios(); return document.activeElement === radios[1] && radios[1].checked && !radios[0].checked; })()`, 'keyboard-arrow-chooses', 10_000);
    await press(renderer, 'Tab');
    await waitFor(renderer, `document.activeElement === window.__j07.field('scope') && document.activeElement.matches(':focus-visible')`, 'keyboard-scope-reached', 10_000);
    await renderer.send('Input.insertText', { text: KEYBOARD.scope });
    await press(renderer, 'Tab');
    await waitFor(renderer, `document.activeElement === window.__j07.field('basis') && document.activeElement.matches(':focus-visible')`, 'keyboard-basis-reached', 10_000);
    await renderer.send('Input.insertText', { text: KEYBOARD.basis });
    await press(renderer, 'Tab');
    await waitFor(renderer, `document.activeElement === window.__j07.action('confirm') && !window.__j07.action('confirm').disabled && document.activeElement.matches(':focus-visible')`, 'keyboard-confirm-reached', 10_000);
    await press(renderer, 'Tab');
    await waitFor(renderer, `document.activeElement === window.__j07.action('cancel') && document.activeElement.matches(':focus-visible')`, 'keyboard-cancel-reached', 10_000);
    await pressEnter(renderer);
    await waitFor(renderer, `window.__j07.form() === null && document.activeElement === window.__j07.action('designate')`, 'keyboard-cancel-returns-focus', 10_000);
    const afterKeyboard = await renderer.evaluate(READ_PUBLICATION);
    requireJourney(afterKeyboard?.designations?.length === 2 && afterKeyboard.designations[0].publicationVersionId === twice.designations[0].publicationVersionId, 'keyboard-recorded-nothing', afterKeyboard);

    at('j14-deliverables-zoom-200-reflow');
    // At 200% the lists, the open form and the persistent actions reflow into the width: no sideways scroll.
    await openDesignateForm(renderer, 'zoom');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 800, deviceScaleFactor: 2, mobile: false });
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
    await waitFor(renderer, `(() => { const root = document.documentElement; const block = window.__j07.block(); const parts = [block, block?.querySelector('ol.milestone-list'), block?.querySelector('ol.publication-versions'), window.__j07.form(), document.querySelector('[data-nav-book-section="manuscript"]')]; const statement = window.__j07.form()?.querySelector('.publication-statement'); return parts.every((part) => part instanceof HTMLElement && part.scrollWidth <= part.clientWidth + 2) && root.scrollWidth <= root.clientWidth + 2 && statement instanceof HTMLElement && statement.getBoundingClientRect().width > 0; })()`, 'deliverables-reflow-at-200', 10_000);
    await renderer.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('j14-deliverables-forced-colors');
    // Without colour the 发稿版本 mark keeps its outline, the item it marks a heavier border than the others,
    // and the change notice and the fixed sentence their lines.
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
    await assertRenderer(renderer, `(() => {
      if (!matchMedia('(forced-colors: active)').matches) return false;
      const block = window.__j07.block();
      const style = (node) => getComputedStyle(node);
      const current = block.querySelector('ol.milestone-list > li[data-publication-current="true"]');
      const other = block.querySelector('ol.milestone-list > li[data-publication-current="false"]');
      const mark = current?.querySelector('.publication-version-mark');
      const notice = block.querySelector('.publication-change-notice');
      const statement = window.__j07.form()?.querySelector('.publication-statement');
      return style(block).boxShadow === 'none' && mark instanceof HTMLElement && style(mark).borderTopStyle === 'solid' && parseFloat(style(mark).borderTopWidth) >= 2 &&
        other instanceof HTMLElement && parseFloat(style(current).borderTopWidth) > parseFloat(style(other).borderTopWidth) &&
        notice instanceof HTMLElement && style(notice).borderTopStyle === 'solid' && statement instanceof HTMLElement && style(statement).borderLeftStyle === 'solid';
    })()`, 'marks-speak-without-colour');
    await renderer.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'none' }] });
    await clickSelector(renderer, '[data-screen="book-deliverables"] [data-publication-action="cancel"]', 'forced-colors-form-cancel');
    await waitFor(renderer, `window.__j07.form() === null`, 'forced-colors-form-closed', 10_000);

    at('j14-export-keyboard');
    for (const [width, height] of [[1280, 800], [1008, 681]]) {
      await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await clickSelector(renderer, 'section.deliverables-publication [data-export-menu] > summary', 'export-keyboard-menu');
      for (let index = 0; index < 5; index += 1) await press(renderer, 'ArrowDown');
      await assertRenderer(renderer, `document.activeElement?.matches('input[data-export-option="includeAnnotations"]') === true`, 'export-options-inline-without-a-dialog');
      await assertRenderer(renderer, `(() => { const rect = document.querySelector('section.deliverables-publication .export-menu-body').getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight; })()`, 'export-menu-within-window');
      await press(renderer, 'ArrowDown');
      await assertRenderer(renderer, `document.activeElement?.matches('input[data-export-option="includeSuggestions"]') === true`, 'export-next-switch-reachable');
      await press(renderer, 'Escape');
    }
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('export-pdf');
    // Issue #500 (S64b): a launch whose Save dialog answers with a PDF. The same revision, PDF chosen: AI7 prints the
    // page the preparation bound and writes it; the file on disk is a PDF, byte for byte the receipt's, and AI7's
    // staging folder keeps nothing of the print.
    await close();
    renderer = await launch({ save: pdfPath });
    await reopenDeliverables(renderer, 'pdf');
    const pdfRecord = await exportAs(renderer, 'pdf', pdfPath, PDF_FILE, 'pdf');
    const printed = await readFile(pdfPath);
    requireJourney(printed.subarray(0, 5).toString('latin1') === '%PDF-' && printed.subarray(Math.max(0, printed.length - 1_024)).toString('latin1').includes('%%EOF') &&
      pdfRecord.byteLength === printed.length && pdfRecord.fileSha256 === createHash('sha256').update(printed).digest('hex'), 'pdf-written-as-printed', { bytes: printed.length, recorded: pdfRecord.byteLength });
    requireJourney(JSON.stringify(await readdir(resolve(dataRoot, 'export-staging'))) === '[]', 'pdf-print-not-kept');
    requireJourney(JSON.stringify((await readdir(exportsRoot)).sort()) === JSON.stringify([EXPORT_FILE, PDF_FILE].sort()), 'pdf-folder-holds-the-two-files');

    at('export-markdown');
    // A launch whose Save dialog answers with a Markdown file: the 备用格式 of the same revision, read back by the
    // runner — every paragraph the manuscript's words at its heading level, the two edits in the first, the author's
    // 批注 a footnote under their name after its words, the tracked replacement CriticMarkup where it stands, and no 备注.
    await close();
    renderer = await launch({ save: markdownPath });
    await reopenDeliverables(renderer, 'markdown');
    const markdownRecord = await exportAs(renderer, 'markdown', markdownPath, MARKDOWN_FILE, 'markdown');
    const markdownBytes = await readFile(markdownPath);
    requireJourney(markdownRecord.byteLength === markdownBytes.length && markdownRecord.fileSha256 === createHash('sha256').update(markdownBytes).digest('hex'), 'markdown-written-as-recorded');
    const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
    const graphemesOf = (text) => Array.from(segmenter.segment(text), ({ segment }) => segment);
    const shapes = await admittedParagraphShapes(EXCERPT);
    const commentWords = await admittedSpanText(EXCERPT.source, EXPORT_INPUT.comment.text);
    const insertWords = await admittedSpanText(EXCERPT.source, EXPORT_INPUT.replacement.insert);
    const { comment, replacement } = EXPORT_INPUT;
    const expectedMarkdown = excerpt.map((text, index) => {
      const words = graphemesOf(index === 0 ? `${text}${FIRST_EDIT}${SECOND_EDIT}` : text);
      const span = (from, to) => markdownWords(words.slice(from, to).join(''));
      const markdown = index + 1 === comment.block
        ? `${span(0, comment.to)}[^1]${span(comment.to)}`
        : index + 1 === replacement.block
          ? `${span(0, replacement.from)}{~~${span(replacement.from, replacement.to)}~>${markdownWords(insertWords)}~~}[^2]${span(replacement.to)}`
          : span(0);
      return markdownBlock(shapes[index], markdown);
    });
    const markdownText = markdownBytes.toString('utf8');
    requireJourney(markdownText.endsWith('\n') && !markdownText.endsWith('\n\n'), 'markdown-ends-with-one-line-break');
    const markdownParts = markdownText.slice(0, -1).split('\n\n');
    const markdownBody = markdownParts.slice(0, excerpt.length);
    requireJourney(markdownParts.length === excerpt.length + 2 && JSON.stringify(markdownBody.map(digestOf)) === JSON.stringify(expectedMarkdown.map(digestOf)), 'markdown-paragraphs-as-the-manuscript',
      { parts: markdownParts.length, differing: markdownBody.map((part, index) => digestOf(part) === digestOf(expectedMarkdown[index] ?? '') ? 0 : index + 1).filter(Boolean) });
    const dated = (note) => note.replace(/^(\[\^\d\]: \S+ · .+?) · \d{4}-\d{2}-\d{2}：/u, '$1 · <date>：');
    const expectedNotes = [
      `[^1]: 批注 · ${IMPORTED_MARKS_AUTHOR} · <date>：${markdownWords(commentWords)}`,
      `[^2]: 修改建议 · ${IMPORTED_MARKS_AUTHOR} · <date>：「${markdownWords(graphemesOf(excerpt[replacement.block - 1]).slice(replacement.from, replacement.to).join(''))}」改为「${markdownWords(insertWords)}」`,
    ];
    requireJourney(JSON.stringify(markdownParts.slice(excerpt.length).map(dated).map(digestOf)) === JSON.stringify(expectedNotes.map(digestOf)), 'markdown-notes-by-their-author',
      markdownParts.slice(excerpt.length).map((note) => /^\[\^\d\]: (\S+) · (\S+) · \d{4}-\d{2}-\d{2}：/u.exec(note)?.slice(1).map((part) => part === IMPORTED_MARKS_AUTHOR ? 'file-author' : part) ?? 'unrecognized'));
    requireJourney(!markdownText.includes(NOTE.body) && !markdownText.includes('备注 · '), 'markdown-writes-no-note');
    requireJourney(JSON.stringify((await readdir(exportsRoot)).sort()) === JSON.stringify([EXPORT_FILE, MARKDOWN_FILE, PDF_FILE].sort()), 'markdown-folder-holds-the-three-files');
    await waitFor(renderer, `window.__j07.block()?.querySelector('section.export-records-section')?.dataset.exportRecords === '3'`, 'markdown-three-records-listed', 30_000);

    at('documents-source-import');
    // Issue #415 (S66a): a 新闻稿's draft enters the Book as its source material — 导入稿件 → 作为来源材料导入 — which is
    // what a Production Document starts from until the writing task drafts one.
    await close();
    // This launch also answers the Save dialog, for the export of the version delivered below (S66b).
    renderer = await launch({ picker: draftPath, save: documentExportPath, folder: packageFolder });
    await importDraftAsSource(renderer, bookId);

    at('documents-cards');
    // 交付物 shows 交付 · 生产文档 apart from 发稿: one card per house type in the house's order, none made yet, each
    // offering 从来源材料创建… and 本书不做, and nothing that reads as progress.
    await sidebarNavigate(renderer, SIDEBAR.section('deliverables'), 'documents-open-deliverables');
    await waitForDeliverables(renderer, 'documents');
    await waitFor(renderer, `window.__j07.documents()?.querySelectorAll('li.production-document-card').length === ${DOCUMENT_TYPES.length}`, 'documents-block');
    await assertRenderer(renderer, `(() => {
      const block = window.__j07.documents();
      const cards = Array.from(block.querySelectorAll('li.production-document-card'));
      return block.querySelector(':scope > h3')?.firstChild?.textContent === '交付 · 衍生稿件' && block.dataset.documentSources === '1' &&
        JSON.stringify(cards.map((card) => card.dataset.documentTypeId + ':' + card.querySelector('h4')?.textContent + ':' + card.dataset.documentState)) === ${JSON.stringify(JSON.stringify(DOCUMENT_TYPES.map(([typeId, label]) => `${typeId}:${label}:none`)))} &&
        // New documents are made on 稿件 (Issue #1403): the technical card keeps 本书不做 and no way of making one.
        cards.every((card) => card.querySelector('.document-state-none')?.textContent === '尚未创建' &&
          window.__j07.cardAction(card.dataset.documentTypeId, 'create') === null && window.__j07.cardAction(card.dataset.documentTypeId, 'blank') === null &&
          window.__j07.cardAction(card.dataset.documentTypeId, 'notForThisBook')?.disabled === false) &&
        !/%|百分/.test(block.textContent ?? '');
    })()`, 'documents-five-cards-none-made');

    at('document-create');
    // 从来源材料创建… offers the Book's source material, the first chosen (Issue #1410 item 23); 创建文档, then the 新闻稿 opens
    // on the manuscript's own surface — named by its type and 版本 1, with the 工作流程 column beside it and nothing of the
    // manuscript's own: no 审阅, no 分析, no milestone, no 发稿.
    // Since Issue #1403 the 新闻稿 is made on 稿件: 新建 / 导入衍生稿件 → 稿件题目 → 新闻稿 → 从来源材料创建.
    await openManuscript(renderer, 'document-create');
    await openDerivativePanel(renderer, { title: '新闻稿', typeId: 'news-release', mode: 'source' }, 'document-create');
    await waitFor(renderer, `document.activeElement === document.querySelector('.derivative-create-form input[name="derivative-source"]')`, 'document-create-form');
    await assertRenderer(renderer, `(() => { const form = document.querySelector('.derivative-create-form'); const radios = Array.from(form.querySelectorAll('input[name="derivative-source"]')); return radios.length === 1 && radios[0].checked && form.querySelector('.derivative-sources legend')?.textContent === '来源材料' && (form.querySelector('.derivative-sources label.choice-row span')?.textContent ?? '').startsWith(${JSON.stringify(`${DRAFT_FILE} · DOCX · 导入于 `)}) && form.querySelector('[data-document-field="title"]')?.value === '新闻稿'; })()`, 'document-create-first-source');
    await assertRenderer(renderer, `(() => { const radio = document.querySelector('.derivative-create-form input[name="derivative-source"]'); radio.click(); return radio.checked && document.querySelector('[data-document-action="create-derivative"]')?.disabled === false; })()`, 'document-create-choose');
    await clickSelector(renderer, '.derivative-create-form [data-document-action="create-derivative"]', 'document-create-confirm');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"][data-document-type-id="news-release"] [data-testid="manuscript-editor"] > [data-block-id]') !== null`, 'document-opened', 120_000);
    const surface = await renderer.evaluate(`(() => {
      const shell = document.querySelector('.editor-shell[data-manuscript-kind="derivative"][data-document-type-id="news-release"]');
      const lens = shell?.querySelector('aside.document-lens');
      const work = Array.from(shell?.querySelectorAll('nav.book-work-group button[data-work-destination]') ?? []).map((item) => item.dataset.workDestination + ':' + item.textContent);
      const edge = Array.from(shell?.querySelectorAll('.edge-entries button') ?? []).map((item) => item.dataset.edgeEntry);
      const versions = Array.from(lens?.querySelectorAll('ol.document-version-list > li') ?? []).map((item) => item.dataset.versionOrdinal + ':' + (item.dataset.versionCurrent ?? ''));
      return {
        book: shell?.dataset.bookId === ${JSON.stringify(bookId)},
        label: shell?.querySelector('.editor-toolbar .section-label') === null,
        heading: shell?.querySelector('.editor-toolbar h2')?.textContent === '新闻稿 · 版本 1',
        meta: Array.from(shell?.querySelectorAll('.editor-meta > span') ?? []).some((item) => item.textContent === '当前版本 版本 1'),
        lens: lens?.querySelector(':scope > .section-label')?.textContent === '工作流程',
        // Since S66c (Issue #415) the workflow opens the column: 下一项需要处理 and 阶段, then 版本与交付 and the materials.
        sections: JSON.stringify(Array.from(lens?.querySelectorAll('h3') ?? []).map((item) => item.firstChild?.textContent)) === '["下一项需要处理","阶段","版本与交付","这份衍生稿件的材料"]',
        versions: JSON.stringify(versions) === '["1:true"]',
        materials: lens?.querySelector('.document-materials .document-materials-empty')?.textContent === '暂无材料，任务简报、引语台账、事实核查记录与范例会列在这里。',
        // Issue #547: how its material was read, standing in the column rather than only in the notice that opened it.
        originMarks: lens?.querySelector('.document-materials .document-origin-marks')?.textContent === ${JSON.stringify(DRAFT_MARKS_LINE)},
        work: work.length === 0 && document.querySelector('#app-sidebar [data-nav-book-section="deliverables"]') !== null,
        noAnalysis: shell?.querySelector('[data-records-destination="analysis"]') === null,
        edge: JSON.stringify(edge) === '["navigation","comments"]',
        // It is one of the Book's 稿件 (Issue #1403): the switcher marks it current, beside the manuscript.
        switcher: JSON.stringify(Array.from(shell?.querySelectorAll('.manuscript-switcher-bar [data-manuscript-switch], .editor-toolbar [data-manuscript-switch]') ?? [], (item) => [item.dataset.manuscriptSwitch, item.getAttribute('aria-current')])) === '[["primary",null],["document","page"],["new",null],["manage",null]]' &&
          shell?.querySelector('.manuscript-switcher-bar [data-manuscript-switch="document"]')?.textContent === '[新闻稿] 新闻稿',
        noMilestone: shell?.querySelector('details.milestone-section') === null,
        saveVersion: shell?.querySelector('[data-document-action="saveVersion"]')?.textContent === '保存为版本',
        // The surface's own words, not the document's or the Book's: the text in the editor is the draft's, and this
        // Book's title happens to hold 发稿.
        noManuscriptWords: (() => {
          const clone = shell?.cloneNode(true);
          for (const text of clone?.querySelectorAll('[data-testid="manuscript-editor"]') ?? []) text.remove();
          return !/里程碑|签发|发稿/.test((clone?.textContent ?? '').replaceAll(${JSON.stringify(EXCERPT.title)}, ''));
        })(),
      };
    })()`);
    requireJourney(surface !== null && typeof surface === 'object' && Object.values(surface).every((value) => value === true), 'document-surface-is-the-documents', surface);
    // #1427: the compact switcher reaches the separate workspace and returns to the same editor.
    await clickSelector(renderer, '[data-derivative-menu]', 'derivatives-menu-open');
    await clickSelector(renderer, '[data-manuscript-switch="manage"]', 'derivatives-workspace-open');
    await waitFor(renderer, `document.querySelector('[data-screen="book-derivatives"] .derivatives-item') !== null`, 'derivatives-workspace-ready');
    await assertRenderer(renderer, `(() => {
      const rows = Array.from(document.querySelectorAll('#app-sidebar [data-shell-section]'));
      const main = rows.findIndex(row => row.dataset.shellSection === 'manuscript');
      return main >= 0 && rows[main].textContent.includes('主稿件') && rows[main + 1]?.dataset.shellSection === 'derivatives' &&
        document.querySelector('.derivatives-category-chips [aria-pressed="true"]')?.textContent === '全部 (1)';
    })()`, 'derivatives-parallel-navigation');
    await fill(renderer, '.derivatives-filters input[type="search"]', '新闻稿', 'derivatives-title-search');
    await assertRenderer(renderer, `document.querySelectorAll('.derivatives-item').length === 1`, 'derivatives-title-search-result');
    await click(renderer, '打开编辑', 'derivatives-open-editor');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"][data-document-type-id="news-release"] [data-testid="manuscript-editor"]') !== null`, 'derivatives-editor-ready');
    // #1287: opening navigation gives the document text its own readable cell and reflows the workflow below it.
    await clickSelector(renderer, '[data-edge-entry="navigation"]', 'document-navigation-layout-open');
    await waitFor(renderer, `(() => { const text=document.querySelector('.manuscript-surface').getBoundingClientRect(); const panel=document.querySelector('#manuscript-navigation-panel').getBoundingClientRect(); const lens=document.querySelector('.document-lens').getBoundingClientRect(); const workspace=document.querySelector('.editor-workspace'); const actions=document.querySelector('.window-actions').getBoundingClientRect(); return panel.width>0 && panel.height>0 && (panel.left>=text.right-1 || panel.top>=text.bottom-1) && lens.top>=text.bottom-1 && (workspace.clientWidth<864 || text.width>=480) && actions.bottom<=innerHeight+1 && document.documentElement.scrollHeight<=innerHeight+2; })()`, 'document-navigation-no-overlap');
    await clickSelector(renderer, '[data-edge-entry="navigation"]', 'document-navigation-layout-close');
    const documentTexts = await renderer.evaluate(`Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]'), (block) => block.textContent ?? '')`);
    const draftParagraphs = await admittedParagraphs(DRAFT);
    requireJourney(Array.isArray(documentTexts) && JSON.stringify(documentTexts.map(digestOf)) === JSON.stringify(draftParagraphs.map(digestOf)), 'document-reads-as-the-draft', { blocks: documentTexts?.length });

    at('document-edit-and-version');
    const beforeDocumentEdit = await renderer.evaluate(CAPTURE_JOURNAL_EDIT);
    requireJourney(beforeDocumentEdit !== null, 'document-edit-scope');
    // An edit is written to the document's own journal; 保存为版本 makes it 版本 2, and the column lists both.
    await assertRenderer(renderer, `(() => { const block = document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]'); if (!(block instanceof HTMLElement)) return false; block.focus(); const range = document.createRange(); range.selectNodeContents(block); range.collapse(false); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); ${DIRECT_EDIT} && document.execCommand('insertText', false, ${JSON.stringify(DOCUMENT_EDIT)}); return block.textContent?.endsWith(${JSON.stringify(DOCUMENT_EDIT)}); })()`, 'document-edit');
    await waitFor(renderer, `document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'pending'`, 'document-edit-save-ready');
    await click(renderer, '保存', 'document-edit-save');
    await waitFor(renderer, journalEditPersisted(beforeDocumentEdit, DOCUMENT_EDIT), 'document-edit-durable');
    // Hold the new version's first animation frame until the next explicit command has taken focus. This reproduces
    // a slow frame on macOS: an arrival's pending editor restore must not steal focus back from the workflow row.
    await assertRenderer(renderer, `(() => {
      const request = window.requestAnimationFrame.bind(window);
      const cancel = window.cancelAnimationFrame.bind(window);
      const held = new Map(); let id = 0;
      window.requestAnimationFrame = (callback) => { const key = --id; held.set(key, callback); return key; };
      window.cancelAnimationFrame = (key) => { if (!held.delete(key)) cancel(key); };
      window.__j07.releaseVersionFrame = () => {
        window.requestAnimationFrame = request; window.cancelAnimationFrame = cancel;
        for (const callback of held.values()) callback(performance.now());
        held.clear(); delete window.__j07.releaseVersionFrame;
        return new Promise((resolve) => request(() => resolve(true)));
      };
      return true;
    })()`, 'document-version-hold-frame');
    await clickSelector(renderer, '.editor-shell[data-manuscript-kind="derivative"] [data-document-action="saveVersion"]', 'document-save-version');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"] .editor-toolbar h2')?.textContent === '新闻稿 · 版本 2' && window.__j07.status() === '已保存为版本 2'`, 'document-version-saved', 120_000);
    await assertRenderer(renderer, `(() => { const versions = Array.from(document.querySelectorAll('aside.document-lens ol.document-version-list > li')).map((item) => item.dataset.versionOrdinal + ':' + (item.dataset.versionCurrent ?? '')); return JSON.stringify(versions) === '["2:true","1:"]' && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')?.textContent?.endsWith(${JSON.stringify(DOCUMENT_EDIT)}); })()`, 'document-two-versions');

    at('document-workflow');
    // Issue #415 (S66c; WORK-002 to 009): the document follows the built-in profile's seven phases, none started, and
    // only the editor's commands move one. 开始 and 完成 起草; 跳过… 来源建设, which asks for a reason first; and
    // 重新打开… 起草 in the editor's own words. Each move is said, and the column paints what the service recorded.
    const phaseRow = (id) => `document.querySelector('aside.document-lens li.document-phase[data-phase-id="${id}"]')`;
    const phaseState = (id, state) => `${phaseRow(id)}?.dataset.phaseState === ${JSON.stringify(state)}`;
    await assertRenderer(renderer, `(() => { const section = document.querySelector('aside.document-lens section.document-workflow'); const rows = Array.from(section?.querySelectorAll('li.document-phase') ?? []); return (section?.querySelector('.document-workflow-profile')?.textContent ?? '').startsWith('基础书稿编辑流程 2.0.0 · 启用于 ') && section.querySelector('.document-workflow-summary')?.textContent === '七个阶段都未开始' && section.querySelector('.document-workflow-next-empty')?.textContent === '目前没有需要处理的事项' && JSON.stringify(rows.map((row) => row.dataset.phaseId + ':' + row.dataset.phaseState)) === JSON.stringify(['intake', 'source-development', 'drafting', 'review-verification', 'finalization', 'delivery', 'maintenance'].map((id) => id + ':not-started')) && rows.every((row) => JSON.stringify(Array.from(row.querySelectorAll('[data-phase-action]'), (button) => button.textContent)) === '["开始","跳过…"]'); })()`, 'document-workflow-fresh');
    at('document-workflow-start');
    await clickSelector(renderer, `aside.document-lens li.document-phase[data-phase-id="drafting"] [data-phase-action="start"]`, 'document-workflow-start');
    await waitFor(renderer, `${phaseState('drafting', 'in-progress')} && window.__j07.status() === '「起草」已开始' && document.activeElement === ${phaseRow('drafting')}`, 'document-workflow-before-version-frame');
    await assertRenderer(renderer, `window.__j07.releaseVersionFrame()`, 'document-version-release-frame');
    try {
      await waitFor(renderer, `${phaseState('drafting', 'in-progress')} && window.__j07.status() === '「起草」已开始' && document.activeElement === ${phaseRow('drafting')}`, 'document-workflow-started');
    } catch (error) {
      // Read extra diagnostic state only on failure: successful runs keep the original sequence of renderer calls.
      at(await renderer.evaluate(`${phaseState('drafting', 'in-progress')} && window.__j07.status() === '「起草」已开始'`) ? 'document-workflow-start-focus' : 'document-workflow-start');
      throw error;
    }
    at('document-task-target');
    await renderer.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await assertRenderer(renderer, DIRECT_EDIT, 'document-toolbar-direct');
    await clickSelector(renderer, '.editor-shell[data-manuscript-kind="derivative"] [data-document-action="start-task"]', 'document-task-open');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskDrawerView==='composer' && document.querySelector('.task-composer-deliverable')?.textContent.includes('新闻稿')`, 'document-task-composer');
    await waitFor(renderer, `Math.abs(parseFloat(getComputedStyle(document.body).paddingRight)-document.querySelector('#task-drawer').getBoundingClientRect().width)<1`, 'document-toolbar-dock-settled');
    // Exercise the widest style label without changing the document version fixed for this task.
    await renderer.evaluate(`(() => { const style=document.querySelector('.editor-toolbar select[aria-label="段落样式"]'); style.value='heading-6'; })()`);
    // #1542: beside a docked drawer the sidebar takes its icon form so the text keeps 28 characters, so the shell is never narrower than
    // the rail and that measure (about 592 px at the reading size), and a fixed 1280 no longer gives a shell under 600. Reach each shell
    // width the toolbar must hold by measurement in the form the layout really takes: set a width, re-measure, step until the drawer is
    // docked and the shell lies in range (a width where the drawer overlays instead is too narrow, so step wider).
    const shellAt = async (width) => {
      await renderer.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      return renderer.evaluate(`(async () => { await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))); await Promise.all(document.body.getAnimations().map(animation=>animation.finished.catch(()=>undefined))); const drawer=document.querySelector('#task-drawer').getBoundingClientRect().width; return { shell: document.querySelector('.editor-shell[data-manuscript-kind="derivative"]').getBoundingClientRect().width, docked: Math.abs(parseFloat(getComputedStyle(document.body).paddingRight)-drawer)<1 }; })()`);
    };
    const viewportForShell = async (low, high, name) => {
      let width = 1280;
      for (let step = 0; step < 12; step += 1) {
        const { shell, docked } = await shellAt(width);
        if (docked && shell > low && shell < high) return width;
        width = docked ? Math.round(width + (low + high) / 2 - shell) : width + 4;
      }
      requireJourney(false, name);
      return width;
    };
    const toolbarShells = [[await viewportForShell(584, 600, 'document-toolbar-narrow-shell-reached'), 0, 600], [await viewportForShell(600, 640, 'document-toolbar-wider-shell-reached'), 600, 640]];
    for (const [width, low, high] of toolbarShells) {
      await renderer.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
      let geometry;
      const geometryDeadline = Date.now() + 5_000;
      do {
        geometry = await renderer.evaluate(`(async () => {
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        await Promise.all(document.body.getAnimations().map(animation=>animation.finished.catch(()=>undefined)));
        await new Promise(resolve=>requestAnimationFrame(resolve));
        const shell=document.querySelector('.editor-shell[data-manuscript-kind="derivative"]');
        const toolbar=shell.querySelector('.editor-toolbar'), box=toolbar.getBoundingClientRect();
        const controls=Array.from(toolbar.querySelector('.editor-edit-actions').children).filter(el=>!el.hidden && !el.classList.contains('ui-select-native') && getComputedStyle(el).display!=='none');
        const shellWidth=shell.getBoundingClientRect().width;
        const bounds=controls.map(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,scroll:el.scrollWidth,client:el.clientWidth};});
        return {shellWidth,bounds,checks:{viewport:innerWidth===${width} && innerHeight===800,heading:document.querySelector('.editor-toolbar select[aria-label="段落样式"]').value==='heading-6',drawer:document.body.dataset.taskDrawer==='open' && Math.abs(parseFloat(getComputedStyle(document.body).paddingRight)-document.querySelector('#task-drawer').getBoundingClientRect().width)<1,narrow:shellWidth>${low} && shellWidth<${high},count:controls.length>=7,
          visible:bounds.every(r=>r.width>0 && r.height>0 && r.left>=Math.max(0,box.left) && r.right<=Math.min(box.right,innerWidth) && r.top>=box.top && r.bottom<=Math.min(box.bottom,innerHeight)),untruncated:bounds.every(r=>r.scroll<=r.client+1)}};
      })()`);
        if (Object.values(geometry.checks).every(value=>value===true)) break;
        await new Promise(resolve=>setTimeout(resolve, 50));
      } while (Date.now() < geometryDeadline);
      requireJourney(Object.values(geometry.checks).every(value=>value===true), 'document-toolbar-narrow-shell', geometry);
    }
    await fill(renderer, '.task-composer [data-task-composer-field="goal"]', '按当前新闻稿润色行文，保留事实。', 'document-task-goal');
    await clickSelector(renderer, '.task-composer [data-task-composer-action="save-draft"]', 'document-task-save');
    await waitFor(renderer, `document.querySelector('.task-composer')?.dataset.taskComposer==='draft'`, 'document-task-saved');
    const documentTarget = await renderer.evaluate(`(async()=>{const drafts=await window.ai7.inspectTaskIntentDrafts({draftId:null}); const draft=drafts.drafts.find(item=>item.origin==='composer-deliverable'); const document=(await window.ai7.inspectProductionDocuments()).types.find(item=>item.typeId==='news-release').document; return {target:draft?.version.target,pin:draft?.version.deliverable,manuscriptId:document.documentId,branchId:document.branchId,revisionId:document.versions[0].revisionId};})()`);
    requireJourney(documentTarget.target==='deliverable' && documentTarget.pin?.manuscriptId===documentTarget.manuscriptId && documentTarget.pin?.branchId===documentTarget.branchId && documentTarget.pin?.revisionId===documentTarget.revisionId && documentTarget.pin?.version===2 && documentTarget.pin?.stale===false, 'document-task-exact-version', documentTarget);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'document-task-close');
    await renderer.send('Emulation.clearDeviceMetricsOverride');

    at('document-workflow-complete');
    await clickSelector(renderer, `aside.document-lens li.document-phase[data-phase-id="drafting"] [data-phase-action="complete"]`, 'document-workflow-complete');
    await waitFor(renderer, `${phaseState('drafting', 'completed')} && window.__j07.status() === '「起草」已完成'`, 'document-workflow-completed');
    // 跳过… opens the phase's reason form with nothing chosen; confirming without a reason asks for one.
    at('document-workflow-skip-open');
    await clickSelector(renderer, `aside.document-lens li.document-phase[data-phase-id="source-development"] [data-phase-action="skip"]`, 'document-workflow-skip-open');
    at('document-workflow-skip-focus');
    await waitFor(renderer, `(() => { const form = ${phaseRow('source-development')}?.querySelector('form.document-phase-form[data-phase-form="skip"]'); return form !== null && form !== undefined && document.activeElement === form.querySelector('input[type="radio"]') && Array.from(form.querySelectorAll('input[type="radio"]')).every((radio) => !radio.checked) && form.querySelector('legend')?.textContent === '跳过的原因'; })()`, 'document-workflow-skip-form');
    at('document-workflow-skip-unreasoned');
    await clickSelector(renderer, `aside.document-lens li.document-phase[data-phase-id="source-development"] [data-phase-form-confirm]`, 'document-workflow-skip-unreasoned');
    await waitFor(renderer, `${phaseRow('source-development')}?.querySelector('.document-phase-form .field-error')?.textContent === '请先选一个原因。' && ${phaseState('source-development', 'not-started')}`, 'document-workflow-skip-asks');
    at('document-workflow-skip-reason');
    await assertRenderer(renderer, `(() => { const radio = ${phaseRow('source-development')}?.querySelector('input[type="radio"][value="done-elsewhere"]'); radio?.click(); return radio?.checked === true; })()`, 'document-workflow-skip-reason');
    at('document-workflow-skip-confirm');
    await clickSelector(renderer, `aside.document-lens li.document-phase[data-phase-id="source-development"] [data-phase-form-confirm]`, 'document-workflow-skip-confirm');
    await waitFor(renderer, `${phaseState('source-development', 'skipped')} && window.__j07.status() === '「来源建设」已跳过' && ${phaseRow('source-development')}?.querySelector('details.document-phase-reason summary')?.textContent === '查看原因' && (${phaseRow('source-development')}?.querySelector('details.document-phase-reason .document-phase-latest')?.textContent ?? '').endsWith(' · 这一阶段已在别处完成')`, 'document-workflow-skipped');
    // 重新打开… 起草 in the editor's own words.
    at('document-workflow-reopen-open');
    await clickSelector(renderer, `aside.document-lens li.document-phase[data-phase-id="drafting"] [data-phase-action="reopen"]`, 'document-workflow-reopen-open');
    await waitFor(renderer, `${phaseRow('drafting')}?.querySelector('form.document-phase-form[data-phase-form="reopen"] legend')?.textContent === '重新打开的原因'`, 'document-workflow-reopen-form');
    at('document-workflow-reopen-words');
    await assertRenderer(renderer, `(() => { const row = ${phaseRow('drafting')}; const radio = row?.querySelector('input[type="radio"][value="custom"]'); const words = row?.querySelector('textarea[data-phase-reason-text]'); if (!(radio instanceof HTMLInputElement) || !(words instanceof HTMLTextAreaElement)) return false; radio.click(); words.value = ${JSON.stringify(WORKFLOW_REOPEN_WORDS)}; words.dispatchEvent(new Event('input', { bubbles: true })); return radio.checked; })()`, 'document-workflow-reopen-words');
    at('document-workflow-reopen-confirm');
    await clickSelector(renderer, `aside.document-lens li.document-phase[data-phase-id="drafting"] [data-phase-form-confirm]`, 'document-workflow-reopen-confirm');
    await waitFor(renderer, `${phaseState('drafting', 'reopened')} && window.__j07.status() === '「起草」已重新打开' && (${phaseRow('drafting')}?.querySelector('details.document-phase-reason .document-phase-latest')?.textContent ?? '').endsWith(${JSON.stringify(` · ${WORKFLOW_REOPEN_WORDS}`)}) && ${phaseRow('drafting')}?.querySelector('.document-phase-moves')?.textContent === '共 3 次变动'`, 'document-workflow-reopened');
    at('document-workflow-summary');
    await assertRenderer(renderer, `(() => { const section = document.querySelector('aside.document-lens section.document-workflow'); return section?.dataset.workflowTransitions === '4' && section.querySelector('.document-workflow-summary')?.textContent === '1 个阶段进行中 · 0 项等待处理' && JSON.stringify(Array.from(section.querySelectorAll('ol.document-workflow-next > li'), (item) => item.textContent)) === '["起草 · 已重新打开"]'; })()`, 'document-workflow-summary');

    at('document-card-after-version');
    // 返回交付物: the 新闻稿's card names its latest version and the material it came from, and offers 打开.
    await sidebarNavigate(renderer, SIDEBAR.section('deliverables'), 'document-back');
    await waitForDeliverables(renderer, 'document-back');
    await waitFor(renderer, `window.__j07.card('news-release')?.dataset.documentState === 'document'`, 'document-card-ready');
    // Its workflow at a glance (WORK-005): the summary, the first 下一项 and a chip per phase in its state.
    // The card reads 下一项需要处理 and the seven phases before 交付状态 (§9 总览页, DELIV-001; Issue #626).
    await assertRenderer(renderer, `(() => { const workflow = window.__j07.card('news-release').querySelector('.document-workflow-card'); const delivery = window.__j07.card('news-release').querySelector('.document-delivery-line'); return workflow !== null && delivery !== null && (workflow.compareDocumentPosition(delivery) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && workflow?.querySelector('.document-workflow-summary')?.textContent === '1 个阶段进行中 · 0 项等待处理' && workflow.querySelector('.document-workflow-next-line')?.textContent === '下一项需要处理：起草 · 已重新打开' && JSON.stringify(Array.from(workflow.querySelectorAll('li.phase-chip'), (chip) => chip.dataset.phaseId + ':' + chip.dataset.phaseState)) === JSON.stringify(['intake:not-started', 'source-development:skipped', 'drafting:reopened', 'review-verification:not-started', 'finalization:not-started', 'delivery:not-started', 'maintenance:not-started']); })()`, 'document-card-workflow');
    await assertRenderer(renderer, `(() => { const card = window.__j07.card('news-release'); return card.dataset.documentVersion === '2' && card.dataset.documentChanged === 'false' && card.querySelector('.document-card-line')?.textContent === ${JSON.stringify(`版本 2 · 由「${DRAFT_FILE}」创建`)} && card.querySelector('.document-origin-marks')?.textContent === ${JSON.stringify(DRAFT_MARKS_LINE)} && window.__j07.cardAction('news-release', 'open')?.textContent === '打开' && window.__j07.cardAction('news-release', 'create') === null; })()`, 'document-card-names-the-version');

    at('document-not-for-this-book');
    // 本书不做 is one record, and 恢复 another; focus stays with the card's own next action.
    await clickSelector(renderer, '[data-screen="book-deliverables"] li[data-document-type-id="promotion-article"] [data-document-action="notForThisBook"]', 'document-not-for-this-book');
    await waitFor(renderer, `window.__j07.card('promotion-article')?.dataset.documentState === 'not-for-this-book' && document.activeElement === window.__j07.cardAction('promotion-article', 'restore') && window.__j07.status() === '已标为本书不做'`, 'document-not-for-this-book-recorded');
    await assertRenderer(renderer, `window.__j07.card('promotion-article').querySelector('.document-not-for-this-book')?.textContent === '本书不做' && window.__j07.cardAction('promotion-article', 'create') === null`, 'document-not-for-this-book-card');
    await clickSelector(renderer, '[data-screen="book-deliverables"] li[data-document-type-id="promotion-article"] [data-document-action="restore"]', 'document-restore');
    await waitFor(renderer, `window.__j07.card('promotion-article')?.dataset.documentState === 'none' && document.activeElement === window.__j07.cardAction('promotion-article', 'notForThisBook') && window.__j07.status() === '已恢复'`, 'document-restored');
    const documentsRead = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then((documents) => documents.types.map((type) => [type.typeId, type.notForThisBook, type.document === null ? null : type.document.versions.map((version) => version.label)]))`);
    requireJourney(JSON.stringify(documentsRead) === JSON.stringify(DOCUMENT_TYPES.map(([typeId]) => [typeId, false, typeId === 'news-release' ? ['版本 2', '版本 1'] : null])), 'documents-service-agrees', documentsRead);

    at('document-deliver');
    // 交付… (DELIV-003): the 新闻稿's card says 尚未交付; the form offers its two saved versions and the house's recipients,
    // none preselected, beside the sentence that a delivery records and never sends, and 交付 waits for both choices.
    // 交付 records 第 1 次交付 and opens the export card on the delivered version by itself.
    await assertRenderer(renderer, `(() => {
      const card = window.__j07.card('news-release');
      const deliver = window.__j07.cardAction('news-release', 'deliver');
      return card.dataset.documentDeliveries === '0' && card.dataset.documentChangedSinceDelivery === 'false' &&
        card.querySelector('.document-delivery-line')?.textContent === '尚未交付' && deliver?.textContent === '交付…' &&
        deliver.getAttribute('aria-expanded') === 'false' && window.__j07.deliveries('news-release').length === 0;
    })()`, 'deliver-card-not-delivered');
    await clickSelector(renderer, '[data-screen="book-deliverables"] li[data-document-type-id="news-release"] [data-document-action="deliver"]', 'deliver-open');
    await waitFor(renderer, `window.__j07.delivery('news-release') !== null && document.activeElement === window.__j07.delivery('news-release').querySelector('input[name="delivery-version"]')`, 'deliver-form');
    await assertRenderer(renderer, `(() => {
      const form = window.__j07.delivery('news-release');
      const versions = Array.from(form.querySelectorAll('input[name="delivery-version"]'));
      const recipients = Array.from(form.querySelectorAll('input[name="delivery-recipient"]'));
      const confirm = window.__j07.cardAction('news-release', 'confirmDeliver');
      return JSON.stringify(Array.from(form.querySelectorAll('legend'), (item) => item.textContent)) === '["交付哪一版","交给谁"]' &&
        JSON.stringify(versions.map((item) => item.checked + ':' + (item.closest('label')?.querySelector('span')?.textContent ?? '').split(' · ')[0])) === '["false:版本 2","false:版本 1"]' &&
        JSON.stringify(recipients.map((item) => item.value + ':' + item.checked + ':' + item.closest('label')?.querySelector('span')?.textContent)) === ${JSON.stringify(DELIVERY_RECIPIENTS)} &&
        form.querySelector('[data-delivery-field="custom"]')?.disabled === true && form.querySelector('.delivery-unsaved') === null &&
        form.querySelector('.delivery-statement')?.textContent === ${JSON.stringify(DELIVERY_STATEMENT)} &&
        confirm?.getAttribute('aria-label') === '交付' && confirm.disabled === true && window.__j07.deliveryReason('news-release') === '先选择要交付的版本';
    })()`, 'deliver-nothing-preselected');
    await assertRenderer(renderer, `(() => { const version = window.__j07.delivery('news-release').querySelector('input[name="delivery-version"]'); version.click(); return version.checked && window.__j07.cardAction('news-release', 'confirmDeliver').disabled === true && window.__j07.deliveryReason('news-release') === '先选择交给谁'; })()`, 'deliver-choose-version');
    await assertRenderer(renderer, `(() => {
      const form = window.__j07.delivery('news-release');
      const recipient = form.querySelector('input[name="delivery-recipient"][value="publicity"]');
      recipient.click();
      const note = form.querySelector('[data-delivery-field="note"]');
      note.value = ${JSON.stringify(DELIVERY_NOTE)};
      note.dispatchEvent(new Event('input', { bubbles: true }));
      return recipient.checked && window.__j07.cardAction('news-release', 'confirmDeliver').disabled === false;
    })()`, 'deliver-choose-recipient');
    await clickSelector(renderer, '[data-screen="book-deliverables"] li[data-document-type-id="news-release"] [data-document-action="confirmDeliver"]', 'deliver-confirm');
    await waitFor(renderer, `window.__j07.deliveries('news-release').length === 1 && window.__j07.exportCard() === null`, 'deliver-recorded', 60_000);
    await assertRenderer(renderer, `(() => {
      const card = window.__j07.card('news-release');
      const [record] = window.__j07.deliveries('news-release');
      return card.dataset.documentDeliveries === '1' && card.dataset.documentChangedSinceDelivery === 'false' && window.__j07.delivery('news-release') === null &&
        (card.querySelector('.document-delivery-line')?.textContent ?? '').startsWith('第 1 次交付 · 宣传部 · 版本 2 · ') &&
        record.dataset.deliveryOrdinal === '1' && record.querySelector('.document-delivery-note')?.textContent === ${JSON.stringify(DELIVERY_NOTE)} &&
        window.__j07.cardAction('news-release', 'redeliver')?.textContent === '再交付…' && window.__j07.cardAction('news-release', 'deliver') === null;
    })()`, 'deliver-record-shown');
    const deliveredDocument = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then((documents) => { const news = documents.types[0].document; return { documentId: news.documentId, revisionId: news.versions[0].revisionId, deliveries: news.deliveries.map((delivery) => ({ ordinal: delivery.ordinal, revisionId: delivery.revisionId, versionLabel: delivery.versionLabel, recipient: delivery.recipient, note: delivery.note })) }; })`);
    requireJourney(UUID_PATTERN.test(deliveredDocument?.documentId ?? '') && JSON.stringify(deliveredDocument.deliveries) === JSON.stringify([
      { ordinal: 1, revisionId: deliveredDocument.revisionId, versionLabel: '版本 2', recipient: { kind: 'publicity', label: '宣传部' }, note: DELIVERY_NOTE },
    ]), 'deliver-service-agrees', deliveredDocument?.deliveries);

    at('document-delivery-export');
    // The export card is the delivered version's — 新闻稿 · 版本 2, DOCX chosen — and exports it under this launch's
    // Save-dialog answer; the Delivery Record then names the file, and the file reads as that version of the 新闻稿.
    await clickSelector(renderer, 'ol.production-document-deliveries > li [data-export-menu] > summary', 'delivery-export-menu');
    await clickSelector(renderer, 'ol.production-document-deliveries > li [data-export-format-action="docx"]', 'delivery-export-start');
    await waitFor(renderer, `window.__j07.exportCard()?.dataset.exportPhase === 'done' && window.__j07.status() === ${JSON.stringify(EXPORTED_LABEL)}`, 'delivery-export-written', 120_000);
    await waitFor(renderer, `window.__j07.deliveries('news-release')[0]?.dataset.deliveryExport === 'created'`, 'delivery-export-on-the-record', 30_000);
    await assertRenderer(renderer, `window.__j07.deliveries('news-release')[0].querySelector('.document-delivery-export')?.textContent === ${JSON.stringify(`${EXPORTED_LABEL} · ${DOCUMENT_EXPORT_FILE}`)}`, 'delivery-export-line');
    const deliveryExport = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then((documents) => documents.types[0].document.deliveries[0].export)`);
    requireJourney(deliveryExport?.outcome === 'created' && deliveryExport.fileName === DOCUMENT_EXPORT_FILE && UUID_PATTERN.test(deliveryExport.preparationId ?? ''), 'delivery-export-service-agrees', deliveryExport);
    const documentFile = await readExportedDocx(documentExportPath);
    const deliveredParagraphs = draftParagraphs.map((text, index) => digestOf(index === 0 ? `${text}${DOCUMENT_EDIT}` : text));
    requireJourney(JSON.stringify(documentFile.paragraphs.map((paragraph) => paragraph.digest)) === JSON.stringify(deliveredParagraphs), 'delivery-export-is-the-version',
      { paragraphs: documentFile.paragraphs.length, differing: documentFile.paragraphs.map((paragraph, index) => paragraph.digest === deliveredParagraphs[index] ? 0 : index + 1).filter(Boolean) });
    // 完成 closes the card, and focus finds the Delivery Record's own 导出….
    await exportAct(renderer, 'close', 'delivery-export-close');
    await waitFor(renderer, `window.__j07.exportCard() === null && document.activeElement === window.__j07.deliveries('news-release')[0]?.querySelector('[data-export-menu] > summary')`, 'delivery-export-closed-focus-returns', 10_000);

    at('document-changed-since-delivery');
    // The document's 工作流程 column lists the delivery beside its versions. An edit after it: the card reads
    // 交付后有修改 (DELIV-004) beside 有修改尚未保存为版本.
    await clickSelector(renderer, '[data-screen="book-deliverables"] li[data-document-type-id="news-release"] [data-document-action="open"]', 'changed-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"] .editor-toolbar h2')?.textContent === '新闻稿 · 版本 2' && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]') !== null`, 'changed-document', 120_000);
    await assertRenderer(renderer, `(() => {
      const lens = document.querySelector('aside.document-lens');
      const records = Array.from(lens?.querySelectorAll('ol.document-lens-deliveries > li') ?? []);
      return lens?.querySelector('section.document-versions h4')?.textContent === '交付记录' && records.length === 1 &&
        (records[0].querySelector('.document-delivery-record')?.textContent ?? '').startsWith('第 1 次交付 · 宣传部 · 版本 2 · ') &&
        records[0].querySelector('.document-delivery-export')?.textContent === ${JSON.stringify(`${EXPORTED_LABEL} · ${DOCUMENT_EXPORT_FILE}`)} &&
        lens.querySelector('.document-changed-since-delivery') === null;
    })()`, 'changed-lens-lists-the-delivery');
    // 交付 started now reads 进行中: the document stands on the version it delivered.
    await clickSelector(renderer, 'aside.document-lens li.document-phase[data-phase-id="delivery"] [data-phase-action="start"]', 'changed-delivery-start');
    await waitFor(renderer, `(() => { const row = document.querySelector('aside.document-lens li.document-phase[data-phase-id="delivery"]'); return row?.dataset.phaseState === 'in-progress' && row.dataset.phaseWaiting === 'false' && row.querySelector('.phase-pill')?.textContent === '进行中' && window.__j07.status() === '「交付」已开始'; })()`, 'changed-delivery-started');
    const beforeChangedEdit = await renderer.evaluate(CAPTURE_JOURNAL_EDIT);
    requireJourney(beforeChangedEdit !== null, 'changed-edit-scope');
    await assertRenderer(renderer, `(() => { const block = document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]'); if (!(block instanceof HTMLElement)) return false; block.focus(); const range = document.createRange(); range.selectNodeContents(block); range.collapse(false); const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); ${DIRECT_EDIT} && document.execCommand('insertText', false, ${JSON.stringify(DELIVERY_EDIT)}); return block.textContent?.endsWith(${JSON.stringify(`${DOCUMENT_EDIT}${DELIVERY_EDIT}`)}); })()`, 'changed-edit');
    await waitFor(renderer, `document.querySelector('[data-editor-persistence]')?.dataset.editorPersistence === 'pending'`, 'changed-edit-save-ready');
    await click(renderer, '保存', 'changed-edit-save');
    await waitFor(renderer, journalEditPersisted(beforeChangedEdit, DELIVERY_EDIT), 'changed-edit-durable');
    // The document window follows the edit it wrote (Issue #543): the lens drops 当前 from 版本 2 and says both moves.
    await waitFor(renderer, `(() => {
      const lens = document.querySelector('aside.document-lens');
      return lens?.querySelector('.document-changed-since-delivery')?.textContent === '交付后有修改' &&
        lens.querySelector('[data-version-current]') === null && lens.querySelector('.document-changed')?.textContent === '有修改尚未保存为版本';
    })()`, 'changed-edit-lens-repaints');
    // And the workflow reads what 交付 now waits on, with no phase moved (WORK-005): the lens reads the document again once
    // the edit rests, and 下一项需要处理 leads with it.
    await waitFor(renderer, `(() => {
      const section = document.querySelector('aside.document-lens section.document-workflow');
      const row = section?.querySelector('li.document-phase[data-phase-id="delivery"]');
      return section?.dataset.workflowTransitions === '5' && row?.dataset.phaseWaiting === 'true' && row.querySelector('.phase-pill')?.textContent === '等待你处理' &&
        row.querySelector('.document-phase-waiting')?.textContent === '有修改尚未保存为版本' &&
        section.querySelector('.document-workflow-summary')?.textContent === '2 个阶段进行中 · 1 项等待处理' &&
        JSON.stringify(Array.from(section.querySelectorAll('ol.document-workflow-next > li'), (item) => item.textContent)) === '["交付 · 有修改尚未保存为版本","起草 · 已重新打开"]';
    })()`, 'changed-edit-workflow-repaints');
    await sidebarNavigate(renderer, SIDEBAR.section('deliverables'), 'changed-back');
    await waitForDeliverables(renderer, 'changed-back');
    await waitFor(renderer, `window.__j07.card('news-release')?.dataset.documentChangedSinceDelivery === 'true'`, 'changed-card');
    await assertRenderer(renderer, `(() => {
      const card = window.__j07.card('news-release');
      return card.querySelector('.document-changed-since-delivery')?.textContent === '交付后有修改' && card.dataset.documentChanged === 'true' &&
        card.querySelector('.document-changed')?.textContent === '有修改尚未保存为版本' && card.dataset.documentDeliveries === '1' &&
        window.__j07.cardAction('news-release', 'redeliver')?.textContent === '再交付…';
    })()`, 'changed-card-says-so');

    at('document-redeliver');
    // 再交付… of the current text in the editor's own words (DELIV-003, DELIV-004): the form offers the text as it stands —
    // saved as 版本 3 when delivered — before the saved versions, none preselected, and 自行输入 needs its words. The
    // second record is 版本 3's, newest first, and 交付后有修改 is gone; its export, cancelled, leaves it at 暂无导出记录
    // and writes nothing.
    await clickSelector(renderer, '[data-screen="book-deliverables"] li[data-document-type-id="news-release"] [data-document-action="redeliver"]', 'redeliver-open');
    await waitFor(renderer, `window.__j07.delivery('news-release') !== null && document.activeElement === window.__j07.delivery('news-release').querySelector('input[name="delivery-version"]')`, 'redeliver-form');
    await assertRenderer(renderer, `(() => {
      const form = window.__j07.delivery('news-release');
      const versions = Array.from(form.querySelectorAll('input[name="delivery-version"]'));
      return form.querySelector('.delivery-unsaved') === null &&
        JSON.stringify(versions.map((item) => item.value === 'current' ? item.closest('label')?.querySelector('span')?.textContent : (item.closest('label')?.querySelector('span')?.textContent ?? '').split(' · ')[0])) === ${JSON.stringify(JSON.stringify([DELIVERY_CURRENT_TEXT, '版本 2', '版本 1']))} &&
        Array.from(form.querySelectorAll('input[name="delivery-version"], input[name="delivery-recipient"]')).every((item) => !item.checked);
    })()`, 'redeliver-current-text-offered');
    await assertRenderer(renderer, `(() => {
      const form = window.__j07.delivery('news-release');
      form.querySelector('input[name="delivery-version"]').click();
      form.querySelector('input[name="delivery-recipient"][value="custom"]').click();
      const custom = form.querySelector('[data-delivery-field="custom"]');
      return custom.disabled === false && document.activeElement === custom && window.__j07.cardAction('news-release', 'confirmDeliver').disabled === true &&
        window.__j07.deliveryReason('news-release') === '请写明交给谁';
    })()`, 'redeliver-custom-needs-words');
    await assertRenderer(renderer, `(() => { const custom = window.__j07.delivery('news-release').querySelector('[data-delivery-field="custom"]'); custom.value = ${JSON.stringify(DELIVERY_CUSTOM)}; custom.dispatchEvent(new Event('input', { bubbles: true })); return window.__j07.cardAction('news-release', 'confirmDeliver').disabled === false; })()`, 'redeliver-custom-written');
    await clickSelector(renderer, '[data-screen="book-deliverables"] li[data-document-type-id="news-release"] [data-document-action="confirmDeliver"]', 'redeliver-confirm');
    await waitFor(renderer, `window.__j07.deliveries('news-release').length === 2 && window.__j07.exportCard() === null`, 'redelivered', 120_000);
    await assertRenderer(renderer, `document.activeElement === window.__j07.deliveries('news-release')[0]?.querySelector('[data-export-menu] > summary')`, 'redeliver-export-optional');
    await assertRenderer(renderer, `(() => {
      const card = window.__j07.card('news-release');
      const records = window.__j07.deliveries('news-release');
      return card.dataset.documentDeliveries === '2' && card.dataset.documentChangedSinceDelivery === 'false' &&
        card.dataset.documentVersion === '3' && card.dataset.documentChanged === 'false' && card.querySelector('.document-changed-since-delivery') === null &&
        card.querySelector('.document-card-line')?.textContent === ${JSON.stringify(`版本 3 · 由「${DRAFT_FILE}」创建`)} &&
        (card.querySelector('.document-delivery-line')?.textContent ?? '').startsWith(${JSON.stringify(`第 2 次交付 · ${DELIVERY_CUSTOM} · 版本 3 · `)}) &&
        JSON.stringify(records.map((record) => record.dataset.deliveryOrdinal + ':' + record.dataset.deliveryExport)) === '["2:none","1:created"]' &&
        records[0].querySelector('.document-delivery-export')?.textContent === '暂无导出记录' && records[0].querySelector('.document-delivery-note') === null;
    })()`, 'redeliver-records-newest-first');
    requireJourney(JSON.stringify((await readdir(exportsRoot)).sort()) === JSON.stringify([EXPORT_FILE, MARKDOWN_FILE, PDF_FILE, DOCUMENT_EXPORT_FILE].sort()), 'redeliver-nothing-written');
    const redelivered = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then((documents) => { const news = documents.types[0].document; return { changedSinceDelivery: news.changedSinceDelivery, versions: news.versions.map((version) => version.label), deliveries: news.deliveries.map((delivery) => [delivery.ordinal, delivery.versionLabel, delivery.recipient.kind, delivery.recipient.label, delivery.note, delivery.export === null ? null : delivery.export.outcome]) }; })`);
    requireJourney(JSON.stringify(redelivered) === JSON.stringify({
      changedSinceDelivery: false, versions: ['版本 3', '版本 2', '版本 1'],
      deliveries: [[2, '版本 3', 'custom', DELIVERY_CUSTOM, null, null], [1, '版本 2', 'publicity', '宣传部', DELIVERY_NOTE, 'created']],
    }), 'redeliver-service-agrees', redelivered);

    at('package-evaluation');
    // 评估 定稿 (Issue #429, S81a; BUNDLE-001): the Book's first Evaluation Record is scored and finalized through 评估's own
    // operations — five scores, both risks 低 with a statement, 修改后再议 — so the package has a 定稿 评估记录 to name. The Book
    // has no 审稿意见; the drafting itself is J-11's.
    const evaluationStart = await renderer.evaluate(`window.ai7.startEvaluation({ fromInitial: false }).then((page) => ({ recordId: page.record.recordId, entries: page.record.entries, content: page.record.content }))`);
    requireJourney(typeof evaluationStart?.recordId === 'string' && evaluationStart.content?.items?.length === 5 && evaluationStart.content.risks?.length === 2, 'package-evaluation-started', evaluationStart);
    const evaluationContent = {
      ...evaluationStart.content,
      items: evaluationStart.content.items.map((item, index) => ({ ...item, score: [16, 15, 17, 14, 12][index] })),
      risks: evaluationStart.content.risks.map((risk) => ({ ...risk, level: 'low', statement: '已核对，未发现未解决的问题。', reviewed: false })),
      conclusion: 'revise',
    };
    const evaluationFinalized = await renderer.evaluate(`window.ai7.saveEvaluation(${JSON.stringify({ recordId: evaluationStart.recordId, expectedEntries: evaluationStart.entries, content: evaluationContent, finalize: true })}).then((page) => ({ state: page.record.state, ordinal: page.record.ordinal }))`);
    requireJourney(evaluationFinalized?.state === 'finalized' && evaluationFinalized.ordinal === 1, 'package-evaluation-finalized', evaluationFinalized);

    at('package-conditions');
    // 图书交付包 (Issue #416, S67a; BUNDLE-001 to 005): the last block of 交付物 says what a package is and is not and
    // lists its conditions — the 发稿版本 set, with 自发稿版本后有修改 beside it; the 新闻稿 delivered; the four other
    // types absent; these optional items are excluded and do not hold preparation back, and an empty purpose is the routine
    // 常规交付打包 (Issue #1410 item 1), so 准备图书交付包 is available at once. A row's route
    // takes the editor to where it is met: here, the type's own card.
    await waitFor(renderer, `window.__j07.pkg()?.dataset.packageReady === 'true' && window.__j07.condition('document:news-release')?.dataset.conditionMet === 'true'`, 'package-read');
    await assertRenderer(renderer, `(() => {
      const bundle = window.__j07.pkg();
      const rows = Array.from(bundle.querySelectorAll('ol.package-condition-list > li'))
        .map((row) => row.dataset.conditionId + ':' + row.dataset.conditionMet + ':' + (row.querySelector('.package-condition-detail')?.textContent ?? ''));
      const prepare = bundle.querySelector('[data-package-action="prepare"]');
      const purpose = bundle.querySelector('[data-package-field="purpose"]');
      return bundle.querySelector('.package-statement')?.textContent === ${JSON.stringify(PACKAGE_STATEMENT)} &&
        JSON.stringify(rows) === ${JSON.stringify(JSON.stringify([
          `publication:true:发稿版本「${FIRST.label}」 · r1`,
          'document:news-release:true:版本 3',
          'work-records:true:暂无审阅记录',
        ]))} &&
        window.__j07.condition('publication').querySelector('.package-condition-notice')?.textContent === '自发稿版本后有修改：可以另设发稿版本，也可以按当前发稿版本打包。' &&
        window.__j07.condition('document:news-release').querySelector('[data-package-route]') === null &&
        prepare instanceof HTMLButtonElement && !prepare.disabled && window.__j07.packageReason() === '' &&
        purpose instanceof HTMLInputElement && purpose.value === '' && purpose.placeholder === '常规交付打包（可改写）' &&
        !/%|百分/.test(bundle.textContent ?? '');
    })()`, 'package-conditions-name-what-is-missing');
    // A purpose the editor writes still has its limit: past 80 characters 准备 is held with the reason, and clearing the field
    // gives the routine purpose back; the four documents not yet created never hold it, and have no row (Issue #1639).
    await assertRenderer(renderer, `(() => { const input=window.__j07.pkg().querySelector('[data-package-field=purpose]'); const prepare=()=>window.__j07.pkg().querySelector('[data-package-action=prepare]'); input.value='长'.repeat(81); input.dispatchEvent(new Event('input',{bubbles:true})); const held=prepare().disabled && window.__j07.packageReason()==='交付包用途过长。'; input.value=''; input.dispatchEvent(new Event('input',{bubbles:true})); return held && !prepare().disabled && window.__j07.packageReason()===''; })()`, 'package-optional-documents-do-not-block');

    at('package-not-for-this-book');
    // The four other types 本书不做 on their own cards: every condition holds, 准备 is available on the routine purpose, and the
    // preview lists the 发稿版本 and the 新闻稿 at its delivered 版本 3 as included, the four types and the fixed
    // exclusions as left out, and what the package cannot say.
    for (const typeId of OTHER_TYPES) {
      await clickSelector(renderer, `[data-screen="book-deliverables"] li[data-document-type-id="${typeId}"] [data-document-action="notForThisBook"]`, `package-not-for-this-book-${typeId}`);
      await waitFor(renderer, `window.__j07.card(${JSON.stringify(typeId)})?.dataset.documentState === 'not-for-this-book' && window.__j07.condition(${JSON.stringify(`document:${typeId}`)})?.dataset.conditionMet === 'true'`, `package-condition-${typeId}`);
    }
    await waitFor(renderer, `window.__j07.pkg()?.dataset.packageReady === 'true'`, 'package-ready');
    await assertRenderer(renderer, `(() => {
      const bundle = window.__j07.pkg();
      const lines = (selector) => Array.from(bundle.querySelectorAll(selector)).map((item) => item.dataset.itemKind + ':' + item.querySelector('.package-item-label')?.firstChild?.textContent);
      const limitations = Array.from(bundle.querySelectorAll('ul.package-limitations > li')).map((item) => item.textContent);
      return JSON.stringify(lines('ul.package-included > li')) === ${JSON.stringify(JSON.stringify([`publication:发稿版本「${FIRST.label}」 · r1`, 'document:新闻稿 · 版本 3', 'evaluation-record:评估记录 · 第 1 版定稿']))} &&
        // No 不包含 list at all (Issue #1639): neither the four types nor the fixed exclusions are itemised.
        bundle.querySelector('ul.package-excluded') === null && !(bundle.textContent ?? '').includes('不包含') &&
        JSON.stringify(limitations) === ${JSON.stringify(JSON.stringify(['稿件：自发稿版本后有修改，本包按发稿版本。']))} &&
        window.__j07.emptyPreviewHeadings().length === 0 && Array.from(bundle.querySelectorAll('.package-preview > h5')).some((heading) => heading.textContent === '限制') &&
        !bundle.querySelector('[data-package-action="prepare"]').disabled && window.__j07.packageReason() === '' &&
        bundle.querySelector('[data-package-field="purpose"]')?.value === '';
    })()`, 'package-preview-lists-what-it-holds');

    at('package-prepare');
    // 准备图书交付包 with a purpose freezes v1 — 图书交付包已准备 · 暂无导出记录 — and writes no file anywhere; the same
    // content with the same purpose is v1, unchanged.
    await assertRenderer(renderer, `(() => { const input = window.__j07.pkg().querySelector('[data-package-field="purpose"]'); input.value = ${JSON.stringify(PACKAGE_PURPOSE)}; input.dispatchEvent(new Event('input', { bubbles: true })); return window.__j07.pkg().querySelector('[data-package-action="prepare"]').disabled === false && window.__j07.packageReason() === ''; })()`, 'package-purpose-written');
    const exportsBefore = JSON.stringify((await readdir(exportsRoot)).sort());
    await clickSelector(renderer, '[data-screen="book-deliverables"] section.deliverables-package [data-package-action="prepare"]', 'package-prepare');
    await waitFor(renderer, `window.__j07.packageVersions().length === 1 && window.__j07.status() === '已准备图书交付包 v1'`, 'package-v1', 60_000);
    await assertRenderer(renderer, `(() => {
      const [v1] = window.__j07.packageVersions();
      const line = v1.querySelector('.package-version-line');
      return v1.dataset.packageCurrent === 'true' && (line?.textContent ?? '').startsWith('v1 · 图书交付包已准备 · 暂无导出记录') &&
        line.querySelector('.package-current-mark')?.textContent === '当前' && document.activeElement === line &&
        (v1.querySelector('.package-version-meta')?.textContent ?? '').startsWith(${JSON.stringify(`用途：${PACKAGE_PURPOSE} · `)}) &&
        v1.querySelector('.package-version-summary')?.textContent === ${JSON.stringify(`发稿版本「${FIRST.label}」 · r1 · 衍生稿件 1 份 · 本书不做 4 类 · 审阅报告 0 份 · 评估记录 1 份 · 审稿意见 0 份`)} &&
        window.__j07.pkg().dataset.packageChanged === 'false';
    })()`, 'package-v1-listed');
    requireJourney(JSON.stringify((await readdir(exportsRoot)).sort()) === exportsBefore, 'package-writes-no-file');
    const preparedPackage = await renderer.evaluate(`window.ai7.inspectBookDeliveryPackage().then((bundle) => ({ ready: bundle.ready, changed: bundle.changedSinceLatest, versions: bundle.versions.map((version) => [version.label, version.purpose, version.current, version.exportHistoryLabel]) }))`);
    requireJourney(JSON.stringify(preparedPackage) === JSON.stringify({ ready: true, changed: false, versions: [['v1', PACKAGE_PURPOSE, true, '暂无导出记录']] }), 'package-service-agrees', preparedPackage);
    await clickSelector(renderer, '[data-screen="book-deliverables"] section.deliverables-package [data-package-action="prepare"]', 'package-prepare-again');
    await waitFor(renderer, `window.__j07.status() === '内容和用途都没有变化，仍是图书交付包 v1' && window.__j07.packageVersions().length === 1`, 'package-unchanged', 60_000);

    at('package-v2');
    // A new purpose is a new version: v2 stands above v1 and names it, and v1 is kept exactly as it was.
    const v1Before = await renderer.evaluate(`window.ai7.inspectBookDeliveryPackage().then((bundle) => JSON.stringify({ ...bundle.versions[0], current: false }))`);
    await assertRenderer(renderer, `(() => { const input = window.__j07.pkg().querySelector('[data-package-field="purpose"]'); input.value = ${JSON.stringify(PACKAGE_PURPOSE_2)}; input.dispatchEvent(new Event('input', { bubbles: true })); return window.__j07.pkg().querySelector('[data-package-action="prepare"]').disabled === false; })()`, 'package-new-purpose');
    await clickSelector(renderer, '[data-screen="book-deliverables"] section.deliverables-package [data-package-action="prepare"]', 'package-prepare-v2');
    await waitFor(renderer, `window.__j07.packageVersions().length === 2 && window.__j07.status() === '已准备图书交付包 v2'`, 'package-v2', 60_000);
    const secondPackage = await renderer.evaluate(`window.ai7.inspectBookDeliveryPackage().then((bundle) => ({ labels: bundle.versions.map((version) => version.label + ':' + version.current + ':' + version.purpose), v1: JSON.stringify(bundle.versions[1]), prior: bundle.versions[0].technical.priorVersionId === bundle.versions[1].packageVersionId, stable: bundle.versions[0].packageId === bundle.versions[1].packageId }))`);
    requireJourney(JSON.stringify(secondPackage?.labels) === JSON.stringify([`v2:true:${PACKAGE_PURPOSE_2}`, `v1:false:${PACKAGE_PURPOSE}`]) &&
      secondPackage.v1 === v1Before && secondPackage.prior === true && secondPackage.stable === true, 'package-v2-names-v1', secondPackage?.labels);
    await assertRenderer(renderer, `JSON.stringify(window.__j07.packageVersions().map((item) => item.dataset.packageVersion + ':' + item.dataset.packageCurrent)) === '["2:true","1:false"]'`, 'package-v2-above-v1');

    at('package-export');
    // 导出… of v2 (Issue #416, S67b; BUNDLE-004, EXP-010 to EXP-022) lists the files it writes, every one ticked to begin
    // with; 选择位置… answers the folder dialog with the run's own empty folder, and the place chosen is the approval
    // (Issue #1410 item 1): the files are written one by one at once, each with its receipt. The folder then holds exactly the four
    // files — the 发稿版本's revision and the 新闻稿's delivered 版本 3 as DOCX, the 定稿 评估记录 (Issue #429) and the 交付包清单
    // in the package's own words — v2's history says so, and 交付物's export records and the package itself stay as they were.
    const packageFiles = [
      // The fifth field names the file in a check label (Issue #652); the key itself carries a colon.
      ['publication', 'docx', `稿件 · 发稿版本「${FIRST.label}」 · r1`, `001 ${EXCERPT.title} · ${FIRST.label}.docx`, 'publication'],
      ['document:news-release', 'docx', '新闻稿 · 版本 3', `002 ${EXCERPT.title} · 新闻稿 · 版本 3.docx`, 'news-release'],
      ['evaluation-record', 'markdown', '评估记录 · 第 1 版定稿', `003 ${EXCERPT.title} · 评估记录 · 第 1 版定稿.md`, 'evaluation-record'],
      ['manifest', 'markdown', '交付包清单', PACKAGE_MANIFEST_FILE, 'manifest'],
    ];
    const firstMembers = packageFiles.filter(([key]) => key !== 'document:news-release');
    const packageFileLines = (outcome, words, members = packageFiles) => members.map(([key, format, label, fileName]) =>
      [key, format, label, `「${fileName}」 · ${format === 'docx' ? 'DOCX' : 'Markdown'}`, outcome, words].join('|'));
    const recordsBefore = await renderer.evaluate(`window.ai7.inspectDeliverables().then((answer) => JSON.stringify(answer.exports))`);
    const packageAction = (action) => `[data-screen="book-deliverables"] ol.package-version-list > li[data-package-current="true"] [data-package-action="${action}"]`;
    await clickSelector(renderer, packageAction('export'), 'package-export-open');
    await waitFor(renderer, `window.__j07.packageExport()?.dataset.packageExportPhase === 'ready' && window.__j07.status() === '要导出的文件已列出'`, 'package-export-reviewed', 60_000);
    await assertRenderer(renderer, `(() => {
      const panel = window.__j07.packageExport();
      const boxes = Array.from(panel.querySelectorAll('input[data-package-member]'));
      return panel.closest('li')?.dataset.packageVersion === '2' && panel.querySelector('h5')?.textContent === '导出 · 图书交付包 v2' &&
        panel.querySelector('.export-local-line')?.textContent === ${JSON.stringify(PACKAGE_EXPORT_STATEMENT)} &&
        JSON.stringify(window.__j07.packageExportFiles()) === ${JSON.stringify(JSON.stringify(packageFileLines('', '')))} &&
        panel.querySelector('[data-package-action="export-approve"]') === null &&
        panel.querySelector('.package-export-folder-line')?.textContent === ${JSON.stringify(PACKAGE_EXPORT_FOLDER_UNCHOSEN)} &&
        document.activeElement === panel.querySelector('h5') && panel.querySelector('[data-package-action="export-choose"]')?.disabled === false &&
        boxes.length === ${packageFiles.length} && boxes.every((box) => box.checked) && !/%|百分/.test(panel.textContent ?? '');
    })()`, 'package-export-lists-the-files-all-ticked');
    // 含批注 and 含修改建议（作为修订） are offered on (EXP-023), and each file carries its own Export Fidelity Review
    // (EXP-007), open by itself when something in it is not written as it was: the classes the service's own review of the
    // version shows, and its restoration line.
    const packageVersionId = await renderer.evaluate(`window.__j07.packageVersions()[0].dataset.packageVersionId`);
    const packageReview = await renderer.evaluate(`window.ai7.reviewBookDeliveryPackageExport({ packageVersionId: ${JSON.stringify(packageVersionId)}, options: { includeAnnotations: true, includeSuggestions: true } })
      .then((review) => ({ degraded: review.degraded, files: review.files.map((file) => [file.key, file.degraded, file.fidelity.filter((row) => row.count > 0 || row.status !== 'preserved').length, file.restorationLine, true]) }))`);
    requireJourney(Array.isArray(packageReview?.files) && packageReview.files.length === packageFiles.length, 'package-export-service-review', packageReview?.files?.length);
    await assertRenderer(renderer, `(() => {
      const panel = window.__j07.packageExport();
      const boxes = Array.from(panel.querySelectorAll('fieldset.package-export-options input[type="checkbox"]'));
      const files = Array.from(panel.querySelectorAll('ol.package-export-files > li')).map((item) => {
        const details = item.querySelector('details.package-export-fidelity');
        const degraded = item.dataset.packageExportDegraded === 'true';
        return [item.dataset.packageExportFile, degraded, item.querySelectorAll('.export-fidelity-row').length, details?.querySelector('.export-restoration-line')?.textContent ?? null,
          details?.open === degraded && (details.querySelector('summary')?.textContent ?? '').startsWith('导出保真审阅')];
      });
      return JSON.stringify(boxes.map((box) => box.dataset.packageField + ':' + box.checked + ':' + box.closest('label')?.querySelector('strong')?.textContent)) ===
          '["includeAnnotations:true:含批注，保留作者与回复","includeSuggestions:true:含修改建议，作为 Word 修订并保留作者"]' &&
        JSON.stringify(files) === ${JSON.stringify(JSON.stringify(packageReview.files.map(([key, degraded, count, restoration, open]) => [key, degraded, count, typeof restoration === 'string' ? restoration.replace('直接并入正文（作为定稿基线）', '直接并入正文 · 定稿基线') : restoration, open])))} &&
        (panel.querySelector('.export-degraded-note') !== null) === ${packageReview.degraded === true};
    })()`, 'package-export-fidelity-and-switches');
    // Turning 含批注 off reviews the files again under it, focus staying on the switch; turning it on again restores the
    // review the folder is then bound to.
    const toggleAnnotations = (name) => assertRenderer(renderer, `(() => { const box = window.__j07.packageExport()?.querySelector('input[data-package-field="includeAnnotations"]');
      if (!(box instanceof HTMLInputElement) || box.disabled) return false; box.focus(); box.click(); return true; })()`, name);
    const switchedTo = (checked) => `(() => { const panel = window.__j07.packageExport(); const box = panel?.querySelector('input[data-package-field="includeAnnotations"]');
      return panel?.dataset.packageExportPhase === 'ready' && box?.checked === ${checked} && document.activeElement === box && window.__j07.status() === '要导出的文件已列出'; })()`;
    await toggleAnnotations('package-export-annotations-off');
    await waitFor(renderer, switchedTo(false), 'package-export-reviewed-without-annotations', 60_000);
    await toggleAnnotations('package-export-annotations-on');
    await waitFor(renderer, switchedTo(true), 'package-export-reviewed-with-annotations', 60_000);
    // Unticking leaves a file behind: the first batch is every file but the 新闻稿.
    const unselectPackageMember = (key) => assertRenderer(renderer, `(() => {
      const box = window.__j07.packageExport()?.querySelector('input[data-package-member=' + CSS.escape(${JSON.stringify(key)}) + ']');
      if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox' || box.disabled || !box.checked) return false;
      box.focus(); box.click(); return true;
    })()`, 'package-export-unselect-member');
    await unselectPackageMember('document:news-release');
    await clickSelector(renderer, packageAction('export-choose'), 'package-export-choose');
    await waitFor(renderer, `window.__j07.packageExport()?.dataset.packageExportPhase === 'done' && window.__j07.status() === '已导出到所选位置 · 3 个文件'`, 'package-export-written', 60_000);
    await assertRenderer(renderer, `(() => {
      const panel = window.__j07.packageExport();
      const result = panel.querySelector('.package-export-result');
      const [v2, v1] = window.__j07.packageVersions();
      const history = Array.from(v2.querySelectorAll('ol.package-export-list > li'));
      return result?.dataset.packageExportState === 'exported' && result.querySelector('.package-export-summary')?.textContent === '已导出到所选位置 · 3 个文件' &&
        result.querySelector('.package-export-stopped') === null &&
        JSON.stringify(window.__j07.packageExportFiles()) === ${JSON.stringify(JSON.stringify(packageFileLines('created', '已导出到所选位置', firstMembers)))} &&
        document.activeElement === result.querySelector('[data-package-action="export-reveal"]') && panel.querySelector('[data-package-action="export-choose"]') === null &&
        (v2.querySelector('.package-version-line')?.textContent ?? '').startsWith('v2 · 图书交付包已准备 · 已导出 1 次') &&
        history.length === 1 && history[0].dataset.packageExportState === 'exported' &&
        (history[0].querySelector('.package-export-line')?.textContent ?? '').startsWith('已导出到所选位置 · 3 个文件 · ') &&
        history[0].querySelector('.package-export-folder')?.textContent === ${JSON.stringify(packageFolder)} &&
        history[0].querySelector('[data-package-action="reveal-export"]')?.textContent === '在文件夹中显示' &&
        v1.querySelector('ol.package-export-list') === null && (v1.querySelector('.package-version-line')?.textContent ?? '').startsWith('v1 · 图书交付包已准备 · 暂无导出记录') &&
        window.__j07.pkg().dataset.packageVersions === '2' && window.__j07.pkg().dataset.packageChanged === 'false';
    })()`, 'package-export-history');
    requireJourney(JSON.stringify((await readdir(packageFolder)).sort()) === JSON.stringify(firstMembers.map(([, , , fileName]) => fileName).sort()), 'package-export-selected-subset-only');
    await clickSelector(renderer, packageAction('export-close'), 'package-export-subset-close');
    // Each native dialog control is single-use. Restart with a fresh answer for the second explicit batch.
    await close();
    renderer = await launch({ folder: packageFolder });
    await reopenDeliverables(renderer, 'package-export-second-batch');
    await openRemainingPackageExport(renderer);
    await waitFor(renderer, `window.__j07.packageExport()?.dataset.packageExportPhase === 'ready'`, 'package-export-remaining-reviewed', 60_000);
    for (const [key] of firstMembers) await unselectPackageMember(key);
    await clickSelector(renderer, packageAction('export-choose'), 'package-export-remaining-choose');
    await waitFor(renderer, `window.__j07.packageExport()?.dataset.packageExportPhase === 'done' && window.__j07.status() === '已导出到所选位置 · 1 个文件'`, 'package-export-remaining-written', 60_000);
    await assertRenderer(renderer, `window.__j07.packageExport().querySelectorAll('ol.package-export-files > li').length === 1`, 'package-export-one-written-member');
    await assertRenderer(renderer, `window.__j07.packageVersions()[0].querySelectorAll('ol.package-export-list > li').length === 2`, 'package-export-two-subset-receipts');
    // The folder holds exactly the three files; each DOCX is a package, and the 交付包清单 is the version's own words, byte
    // for byte, as the package and its Delivery Records answer them.
    requireJourney(JSON.stringify((await readdir(packageFolder)).sort()) === JSON.stringify(packageFiles.map(([, , , fileName]) => fileName).sort()), 'package-export-folder-files');
    for (const [, format, , fileName, name] of packageFiles) {
      if (format !== 'docx') continue;
      const bytes = await readFile(resolve(packageFolder, fileName));
      requireJourney(bytes.byteLength > 1_000 && bytes.subarray(0, 2).toString('latin1') === 'PK', `package-export-docx-${name}`);
    }
    // The 评估记录 file is the 定稿 version's own words (Issue #429): its heading, scores as 得分 / 满分, the conclusion, and no weight
    // or percentage anywhere.
    const evaluationFile = await readFile(resolve(packageFolder, packageFiles[2][3]), 'utf8');
    requireJourney(evaluationFile.startsWith(`# ${EXCERPT.title} · 评估记录 · 第 1 版定稿\n\n- 评估方案：`) && evaluationFile.includes('\n## 评分\n') &&
      evaluationFile.includes('- 总分：74 / 100\n') && evaluationFile.endsWith('\n## 结论\n\n修改后再议\n') && !/%|百分|权重/u.test(evaluationFile), 'package-export-evaluation-record-words');
    const manifestInputs = await renderer.evaluate(`Promise.all([window.ai7.inspectBookDeliveryPackage(), window.ai7.inspectProductionDocuments()]).then(([bundle, documents]) => ({
      version: bundle.versions[0], included: bundle.content.included, limitations: bundle.content.limitations, statement: bundle.statement,
      deliveries: documents.types.find((type) => type.typeId === 'news-release').document.deliveries,
    }))`);
    const expectedManifest = [
      `# ${EXCERPT.title} · 图书交付包 v2`, '',
      `- 用途：${PACKAGE_PURPOSE_2}`, `- 准备于：${manifestInputs.version.preparedAt}`, `- 内容摘要：${manifestInputs.version.technical.contentDigest}`, '',
      '## 包含', '',
      `- 稿件 · ${manifestInputs.included[0].label}（${manifestInputs.included[0].detail}）`, `- ${manifestInputs.included[1].label}`,
      `- ${manifestInputs.included[2].label}（定稿于 ${manifestInputs.included[2].detail.split(' · 定稿于 ')[1]}）`, '',
      '## 交付记录', '', '### 新闻稿', '',
      // The record names the 新闻稿's saved 版本 3 (the newest, held by default): its Delivery Records are that version's.
      ...manifestInputs.deliveries.filter((delivery) => delivery.versionLabel === '版本 3').map((delivery) =>
        `- 第 ${delivery.ordinal} 次交付 · ${delivery.recipient.label} · ${delivery.versionLabel} · ${delivery.recordedAt}${delivery.note === null ? '' : `（备注：${delivery.note}）`}`),
      '',
      '## 说明', '',
      ...manifestInputs.limitations.map((line) => `- ${line}`), `- ${manifestInputs.statement}`, '',
    ].join('\n');
    const manifest = await readFile(resolve(packageFolder, PACKAGE_MANIFEST_FILE));
    requireJourney(manifestInputs.included.length === 3 && manifestInputs.included[2].kind === 'evaluation-record' && manifestInputs.deliveries.length === 2 &&
      createHash('sha256').update(manifest).digest('hex') === createHash('sha256').update(expectedManifest, 'utf8').digest('hex'), 'package-export-manifest-words');
    requireJourney(await renderer.evaluate(`window.ai7.inspectDeliverables().then((answer) => JSON.stringify(answer.exports))`) === recordsBefore, 'package-export-not-in-export-records');
    // 完成 closes the card; focus returns to v2's 导出….
    await clickSelector(renderer, packageAction('export-close'), 'package-export-close');
    await waitFor(renderer, `window.__j07.packageExport() === null && document.activeElement === window.__j07.packageVersions()[0].querySelector('[data-package-action="export"]')`, 'package-export-closed');
    await assertNoForbiddenWords(renderer, 'package-export-without-forbidden-words');

    // The archive uses a fresh single-use injected Save path, never a real platform dialog in the Journey.
    await close();
    renderer = await launch({ save: packageArchive });
    await reopenDeliverables(renderer, 'package-archive');
    await openArchivePackageExport(renderer);
    await waitFor(renderer, `window.__j07.packageExport()?.dataset.packageExportPhase === 'ready'`, 'package-archive-reviewed', 60_000);
    // 导出为压缩包 is a radio of the export card, not a button.
    await assertRenderer(renderer, `(() => { const radio = window.__j07.packageExport()?.querySelector('input[type="radio"][name="package-export-route"][value="archive"]'); if (!(radio instanceof HTMLInputElement) || radio.disabled || radio.checked) return false; radio.click(); return radio.checked; })()`, 'package-archive-route');
    await waitFor(renderer, `window.__j07.packageExport()?.dataset.packageExportPhase === 'ready' && window.__j07.packageExport()?.querySelector('input[value=archive]')?.checked === true`, 'package-archive-reviewed', 60_000);
    requireJourney(!existsSync(packageArchive), 'package-archive-nothing-before-the-place');
    await clickSelector(renderer, packageAction('export-choose'), 'package-archive-choose');
    await waitFor(renderer, `window.__j07.packageExport()?.dataset.packageExportPhase === 'done' && window.__j07.status() === '已导出到所选位置 · 压缩包 · 3 个文件'`, 'package-archive-written', 60_000);
    const archiveBytes = await readFile(packageArchive);
    const archiveMembers = unzipSync(archiveBytes);
    requireJourney(JSON.stringify(Object.keys(archiveMembers).filter((name) => name !== 'checksums.txt').sort()) ===
      JSON.stringify(packageFiles.map(([, , , name]) => name).sort()), 'package-archive-members');
    for (const [, , , name] of packageFiles) {
      requireJourney(createHash('sha256').update(archiveMembers[name]).digest('hex') ===
        createHash('sha256').update(await readFile(resolve(packageFolder, name))).digest('hex'), 'package-archive-member-bytes');
    }
    const checksumLines = packageFiles.map(([, , , name]) => name).sort()
      .map((name) => createHash('sha256').update(archiveMembers[name]).digest('hex') + '  ' + name + '\n').join('');
    requireJourney(new TextDecoder().decode(archiveMembers['checksums.txt']) === checksumLines, 'package-archive-checksums');
    await assertRenderer(renderer, `(() => {
      const line = window.__j07.packageVersions()[0]?.querySelector('ol.package-export-list > li');
      return line?.dataset.packageExportKind === 'archive' && line.dataset.packageExportState === 'exported' &&
        line.querySelector('.package-export-folder')?.textContent === ${JSON.stringify(packageArchive)} &&
        line.querySelector('[data-package-action="reveal-export"]')?.textContent === '查看位置' &&
        window.__j07.packageExport()?.querySelector('[data-package-action="export-reveal"]')?.textContent === '查看位置';
    })()`, 'package-archive-history');
    const archiveReceipt = await renderer.evaluate(`window.ai7.inspectBookDeliveryPackage().then((answer) => answer.versions[0].exports[0])`);
    requireJourney(archiveReceipt?.kind === 'archive' && archiveReceipt.fileCount === 3 && archiveReceipt.revealPreparationId !== null, 'package-archive-receipt');
    await clickSelector(renderer, packageAction('export-close'), 'package-archive-close');

    at('maintenance-cases');
    // 维护事项 (Issue #426, S68a; MAINT-001 to 011). On the first designation `记录维护事项…` opens a draft bound to it: the six
    // classifications unselected, each with what it does, and `记录维护事项` waiting with its reason in words. A 勘误 is
    // recorded, its 勘误 written as a version, and its conclusion recorded, each one more line on the case's timeline. Then
    // 撤回 of the current designation says it is recorded inside AI7 only, and 图书交付包 no longer holds it.
    const designationItem = (ordinal) => `[data-screen="book-deliverables"] ol.publication-versions > li[data-publication-ordinal="${ordinal}"]`;
    const maintenanceAction = (ordinal, action) => `${designationItem(ordinal)} [data-maintenance-action="${action}"]`;
    await clickSelector(renderer, maintenanceAction(1, 'record'), 'maintenance-draft-open');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${designationItem(1)} form.maintenance-draft`)}) !== null && document.activeElement?.matches(${JSON.stringify(`${designationItem(1)} form.maintenance-draft input[type="radio"]`)})`, 'maintenance-draft');
    await assertRenderer(renderer, `(() => {
      const form = document.querySelector(${JSON.stringify(`${designationItem(1)} form.maintenance-draft`)});
      const radios = Array.from(form.querySelectorAll('input[type="radio"]'));
      const options = radios.map((radio) => radio.value + ':' + radio.closest('label')?.querySelector('strong')?.textContent);
      const confirm = form.querySelector('[data-maintenance-action="confirmRecord"]');
      const reason = document.getElementById(confirm?.getAttribute('aria-describedby') ?? '');
      return form.querySelector('.maintenance-draft-target')?.textContent === ${JSON.stringify(`维护事项绑定到：第 1 次 · 「${SECOND.label}」 · r2 · ${PRINT.scope}`)} &&
        JSON.stringify(options) === ${JSON.stringify(JSON.stringify(MAINTENANCE_CLASSIFICATIONS))} && radios.every((radio) => !radio.checked) &&
        confirm instanceof HTMLButtonElement && confirm.disabled && reason?.textContent === '先选择维护类型。' &&
        form.querySelector('.maintenance-internal-only') === null;
    })()`, 'maintenance-draft-nothing-preselected');
    await assertRenderer(renderer, `(() => { const radio = document.querySelector(${JSON.stringify(`${designationItem(1)} form.maintenance-draft input[type="radio"][value="errata"]`)}); radio.click(); return radio.checked; })()`, 'maintenance-choose-errata');
    await waitFor(renderer, `document.getElementById(document.querySelector(${JSON.stringify(maintenanceAction(1, 'confirmRecord'))})?.getAttribute('aria-describedby') ?? '')?.textContent === '请写明原因（1–500 个字）。'`, 'maintenance-draft-needs-a-reason');
    await fill(renderer, `${designationItem(1)} form.maintenance-draft textarea[data-maintenance-field="reason"]`, MAINTENANCE_REASON, 'maintenance-reason');
    await clickSelector(renderer, maintenanceAction(1, 'confirmRecord'), 'maintenance-record');
    await waitFor(renderer, `window.__j07.status() === '维护事项已记录' && document.querySelector(${JSON.stringify(`${designationItem(1)} ol.maintenance-cases > li section.maintenance-case[data-maintenance-status="unresolved"]`)}) !== null`, 'maintenance-recorded', 60_000);
    await assertRenderer(renderer, `(() => {
      const item = document.querySelector(${JSON.stringify(`${designationItem(1)} ol.maintenance-cases > li`)});
      const lines = Array.from(item.querySelectorAll('ol.maintenance-timeline > li'));
      return document.querySelector(${JSON.stringify(`${designationItem(1)} form.maintenance-draft`)}) === null &&
        item.querySelector('.maintenance-case-line')?.textContent === '第 1 项 · 勘误 · 未解决 · 下一步：编写勘误' &&
        item.querySelector('.maintenance-case-heading')?.textContent === '第 1 项维护事项 · 勘误' &&
        item.querySelector('.maintenance-target')?.textContent === ${JSON.stringify(`绑定的发稿版本：第 1 次 · 「${SECOND.label}」 · r2 · ${PRINT.scope}`)} &&
        item.querySelector('.maintenance-status-line')?.textContent === '状态：未解决 · 下一步：编写勘误' && item.querySelector('.maintenance-internal-only') === null &&
        lines.length === 1 && (lines[0].querySelector('.maintenance-revision-line')?.textContent ?? '').startsWith('第 1 条 · 记录维护事项 · 未解决 · ') &&
        lines[0].querySelector('.maintenance-revision-reason')?.textContent === ${JSON.stringify(`原因：${MAINTENANCE_REASON}`)} &&
        document.activeElement === lines[0].querySelector('.maintenance-revision-line') &&
        JSON.stringify(Array.from(item.querySelectorAll('.maintenance-steps > .button-row button'), (button) => button.dataset.maintenanceAction)) === '["writeErrata","conclude"]';
    })()`, 'maintenance-case-in-place');
    // 编写勘误…: the 勘误 is its own version, linked by the case's second line.
    await clickSelector(renderer, maintenanceAction(1, 'writeErrata'), 'maintenance-errata-open');
    await fill(renderer, `${designationItem(1)} form.maintenance-step[data-maintenance-step="errata"] textarea`, MAINTENANCE_ERRATA, 'maintenance-errata-text');
    await clickSelector(renderer, maintenanceAction(1, 'saveErrata'), 'maintenance-errata-save');
    await waitFor(renderer, `window.__j07.status() === '维护事项已记录' && document.querySelectorAll(${JSON.stringify(`${designationItem(1)} ol.maintenance-timeline > li`)}).length === 2`, 'maintenance-errata-saved', 60_000);
    await assertRenderer(renderer, `(() => {
      const item = document.querySelector(${JSON.stringify(`${designationItem(1)} ol.maintenance-cases > li`)});
      const second = item.querySelector('ol.maintenance-timeline > li[data-revision="2"]');
      return item.querySelector('.maintenance-errata-heading')?.textContent === '勘误 · 第 1 版' &&
        item.querySelector('.maintenance-errata-body')?.textContent === ${JSON.stringify(MAINTENANCE_ERRATA)} &&
        (second?.querySelector('.maintenance-revision-line')?.textContent ?? '').startsWith('第 2 条 · 保存勘误版本 · 未解决 · ') &&
        second.querySelector('.maintenance-revision-link')?.textContent === '查看勘误第 1 版' &&
        item.querySelector('.maintenance-status-line')?.textContent === '状态：未解决 · 下一步：记录维护事项结论';
    })()`, 'maintenance-errata-version');
    // 记录维护事项结论…: 已完成 is an internal record, and the case takes no more steps.
    await clickSelector(renderer, maintenanceAction(1, 'writeErrata'), 'maintenance-errata-second-open');
    await fill(renderer, `${designationItem(1)} form.maintenance-step[data-maintenance-step="errata"] textarea`, `${MAINTENANCE_ERRATA}（第二版）`, 'maintenance-errata-second-text');
    await clickSelector(renderer, maintenanceAction(1, 'saveErrata'), 'maintenance-errata-second-save');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${designationItem(1)} .maintenance-errata-heading`)})?.textContent === '勘误 · 第 2 版'`, 'maintenance-errata-second-saved', 60_000);
    await clickSelector(renderer, `${designationItem(1)} .maintenance-timeline > li[data-revision="2"] button.maintenance-revision-link`, 'maintenance-errata-history-open');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${designationItem(1)} .maintenance-inspected-errata-body`)})?.textContent === ${JSON.stringify(MAINTENANCE_ERRATA)}`, 'maintenance-errata-history-exact');
    await assertRenderer(renderer, `document.activeElement === document.querySelector(${JSON.stringify(`${designationItem(1)} .maintenance-case-heading`)})`, 'maintenance-history-reader-focus');
    await clickSelector(renderer, `${designationItem(1)} [data-maintenance-inspect="errataVersionId"]`, 'maintenance-errata-history-close');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${designationItem(1)} .maintenance-inspected-errata`)}) === null`, 'maintenance-errata-history-closed');
    await assertRenderer(renderer, `document.activeElement === document.querySelector(${JSON.stringify(`${designationItem(1)} .maintenance-case-heading`)})`, 'maintenance-history-close-focus');
    await clickSelector(renderer, maintenanceAction(1, 'conclude'), 'maintenance-conclude-open');
    await assertRenderer(renderer, `(() => { const radio = document.querySelector(${JSON.stringify(`${designationItem(1)} form.maintenance-step[data-maintenance-step="conclude"] input[type="radio"][value="complete"]`)}); radio.click(); return radio.checked; })()`, 'maintenance-conclude-complete');
    await fill(renderer, `${designationItem(1)} form.maintenance-step[data-maintenance-step="conclude"] textarea`, MAINTENANCE_OUTCOME, 'maintenance-outcome');
    await clickSelector(renderer, maintenanceAction(1, 'confirmConclude'), 'maintenance-conclude');
    await waitFor(renderer, `window.__j07.status() === '维护事项结论已记录' && document.querySelector(${JSON.stringify(`${designationItem(1)} section.maintenance-case[data-maintenance-status="complete"]`)}) !== null`, 'maintenance-concluded', 60_000);
    await assertRenderer(renderer, `(() => {
      const item = document.querySelector(${JSON.stringify(`${designationItem(1)} ol.maintenance-cases > li`)});
      const third = item.querySelector('ol.maintenance-timeline > li[data-revision="4"]');
      return item.querySelector('.maintenance-case-line')?.textContent === '第 1 项 · 勘误 · 已完成（AI7 内记录）' &&
        item.querySelector('.maintenance-status-line')?.textContent === '状态：已完成（AI7 内记录）' && item.querySelector('.maintenance-steps') === null &&
        (third?.querySelector('.maintenance-revision-line')?.textContent ?? '').startsWith('第 4 条 · 记录维护事项结论 · 已完成（AI7 内记录） · ') &&
        third.querySelector('.maintenance-revision-reason')?.textContent === ${JSON.stringify(`结论：${MAINTENANCE_OUTCOME}`)};
    })()`, 'maintenance-case-complete');
    // 撤回 of the current designation: MAINT-008's sentence in the draft, on the case and on the designation.
    await clickSelector(renderer, maintenanceAction(2, 'record'), 'maintenance-withdrawal-open');
    await assertRenderer(renderer, `(() => { const radio = document.querySelector(${JSON.stringify(`${designationItem(2)} form.maintenance-draft input[type="radio"][value="withdrawal"]`)}); radio.click(); return radio.checked; })()`, 'maintenance-choose-withdrawal');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${designationItem(2)} form.maintenance-draft .maintenance-internal-only`)})?.textContent === ${JSON.stringify(MAINTENANCE_INTERNAL_ONLY)}`, 'maintenance-withdrawal-says-internal');
    await fill(renderer, `${designationItem(2)} form.maintenance-draft textarea[data-maintenance-field="reason"]`, MAINTENANCE_WITHDRAWAL, 'maintenance-withdrawal-reason');
    await clickSelector(renderer, maintenanceAction(2, 'confirmRecord'), 'maintenance-withdrawal-record');
    await waitFor(renderer, `window.__j07.status() === '维护事项已记录' && document.querySelector(${JSON.stringify(designationItem(2))})?.dataset.publicationWithdrawn === 'true' && window.__j07.condition('publication')?.dataset.conditionMet === 'false'`, 'maintenance-withdrawn', 60_000);
    await assertRenderer(renderer, `(() => {
      const item = document.querySelector(${JSON.stringify(designationItem(2))});
      return item.querySelector('section.maintenance > .maintenance-withdrawn')?.textContent === ${JSON.stringify(`已在 AI7 内撤回：${MAINTENANCE_INTERNAL_ONLY}`)} &&
        item.querySelector('.maintenance-case-line')?.textContent === '第 2 项 · 撤回 · 已完成（AI7 内记录）' &&
        item.querySelector('section.maintenance-case .maintenance-internal-only')?.textContent === ${JSON.stringify(MAINTENANCE_INTERNAL_ONLY)} &&
        window.__j07.condition('publication').querySelector('.package-condition-detail')?.textContent === ${JSON.stringify(`发稿版本「${FIRST.label}」 · r1 · 已在 AI7 内撤回`)} &&
        window.__j07.pkg().dataset.packageReady === 'false' &&
        document.querySelector(${JSON.stringify(`${designationItem(1)} section.maintenance`)})?.dataset.maintenanceWithdrawn === 'false';
    })()`, 'maintenance-withdrawal-in-force');
    // The service agrees: two cases, each on its own designation, and nothing else of either moved.
    const maintained = await renderer.evaluate(`window.ai7.inspectDeliverables().then((answer) => answer.publication.designations.map((designation) => [designation.ordinal, designation.maintenance.total, designation.maintenance.withdrawn, designation.maintenance.cases.map((entry) => entry.classification + ':' + entry.status + ':' + entry.revisions)]))`);
    requireJourney(JSON.stringify(maintained) === JSON.stringify([[2, 1, true, ['withdrawal:complete:1']], [1, 1, false, ['errata:complete:4']]]), 'maintenance-service-agrees', maintained);
    await assertRenderer(renderer, `(() => { const text = (document.querySelector('[data-screen="book-deliverables"]')?.textContent ?? '').replaceAll(${JSON.stringify(MAINTENANCE_INTERNAL_ONLY)}, ''); return !/已更正发布|已撤稿|已下架|已召回|已再版/.test(text); })()`, 'maintenance-only-internal-words');
    await assertNoForbiddenWords(renderer, 'maintenance-without-forbidden-words');

    at('maintenance-attention');
    // 维护事项待处理 (Issue #426, S68b; MAINT-012). A 替代 on the first designation waits for a later one: 待我处理 counts it
    // under 等待你的决定, names it by the case and its 发稿版本, and opening it returns to 交付物 with the case open. The
    // concluded 勘误 and the 撤回 never come there, and an 归档 of that designation closes the 替代's wait for good.
    const attentionEntry = SIDEBAR.destination('attention');
    // Whatever else this Book's records ask of the editor stays as it is; only the 替代 comes and goes.
    const attentionBefore = await renderer.evaluate(`window.ai7.inspectGlobalAttention().then((attention) => attention.actionableCount)`);
    requireJourney(Number.isSafeInteger(attentionBefore) && attentionBefore >= 0, 'maintenance-attention-before', attentionBefore);
    await clickSelector(renderer, maintenanceAction(1, 'record'), 'maintenance-supersession-open');
    await assertRenderer(renderer, `(() => { const radio = document.querySelector(${JSON.stringify(`${designationItem(1)} form.maintenance-draft input[type="radio"][value="supersession"]`)}); radio.click(); return radio.checked; })()`, 'maintenance-choose-supersession');
    await fill(renderer, `${designationItem(1)} form.maintenance-draft textarea[data-maintenance-field="reason"]`, MAINTENANCE_SUPERSESSION, 'maintenance-supersession-reason');
    await clickSelector(renderer, maintenanceAction(1, 'confirmRecord'), 'maintenance-supersession-record');
    await waitFor(renderer, `window.__j07.status() === '维护事项已记录' && document.querySelector(${JSON.stringify(`${designationItem(1)} section.maintenance-case[data-maintenance-status="waiting"]`)}) !== null`, 'maintenance-supersession-waiting', 60_000);
    const supersessionCase = await renderer.evaluate(`window.ai7.inspectDeliverables().then((answer) => answer.publication.designations.find((designation) => designation.ordinal === 1).maintenance.cases[0])`);
    requireJourney(supersessionCase?.classification === 'supersession' && supersessionCase.status === 'waiting' && supersessionCase.ordinal === 3, 'maintenance-supersession-recorded', supersessionCase);
    await waitFor(renderer, `document.querySelector(${JSON.stringify(attentionEntry)})?.dataset.attentionCount === ${JSON.stringify(String(attentionBefore + 1))} && document.querySelector(${JSON.stringify(`${attentionEntry} .global-attention-badge`)})?.textContent === ${JSON.stringify(String(attentionBefore + 1))}`, 'maintenance-attention-count', 30_000);
    await sidebarNavigate(renderer, attentionEntry, 'maintenance-attention-entry');
    await waitFor(renderer, `document.querySelector('[data-screen="global-attention"] li.global-attention-item[data-attention-state="maintenance-waiting"]') !== null`, 'maintenance-attention-listed', 30_000);
    await assertRenderer(renderer, `(() => {
      const items = Array.from(document.querySelectorAll('[data-screen="global-attention"] li.global-attention-item[data-attention-target="maintenance"]'));
      const item = items[0];
      return items.length === 1 && item.closest('section.global-attention-group')?.dataset.attentionGroup === 'decisions' &&
        item.dataset.attentionItem === ${JSON.stringify(`maintenance:${supersessionCase.caseId}`)} && item.dataset.attentionTarget === 'maintenance' &&
        item.dataset.attentionBlocked === 'false' && item.querySelector('.global-attention-book')?.textContent === ${JSON.stringify(`《${EXCERPT.title}》`)} &&
        item.querySelector('.global-attention-object-name')?.textContent === '维护事项 · 第 3 项 · 替代 · 第 1 次发稿版本' &&
        item.querySelector('.global-attention-pill')?.textContent === '维护事项待处理 · 等待另设发稿版本' &&
        item.querySelector('.global-attention-reason')?.textContent === '替代等待另设的发稿版本：另行设为发稿版本后，在这个维护事项中关联它。' &&
        item.querySelector('.global-attention-next')?.textContent === '关联发稿版本';
    })()`, 'maintenance-attention-item');
    await clickSelector(renderer, `[data-screen="global-attention"] [data-attention-open="maintenance:${supersessionCase.caseId}"]`, 'maintenance-attention-open');
    await waitFor(renderer, `(() => { const heading = document.querySelector(${JSON.stringify(`${designationItem(1)} li[data-case-id="${supersessionCase.caseId}"] section.maintenance-case .maintenance-case-heading`)}); return heading instanceof HTMLElement && document.activeElement === heading && heading.textContent === '第 3 项维护事项 · 替代'; })()`, 'maintenance-attention-returns-to-the-case', 60_000);
    await assertRenderer(renderer, PAGE_HELPERS, 'maintenance-attention-page-helpers');
    // However old it grows, the case still opens back from 待我处理 (Issue #426 review): five more 勘误 on the first
    // designation push the 替代 out of the five 交付物 lists, and opening it draws it open below them, with focus on it, and
    // one older case left to 更早的维护事项….
    for (let index = 1; index <= 5; index += 1) {
      await clickSelector(renderer, maintenanceAction(1, 'record'), `maintenance-more-${index}-open`);
      await assertRenderer(renderer, `(() => { const radio = document.querySelector(${JSON.stringify(`${designationItem(1)} form.maintenance-draft input[type="radio"][value="errata"]`)}); radio.click(); return radio.checked; })()`, `maintenance-more-${index}-errata`);
      await fill(renderer, `${designationItem(1)} form.maintenance-draft textarea[data-maintenance-field="reason"]`, `${MAINTENANCE_MORE}（${index}）`, `maintenance-more-${index}-reason`);
      await clickSelector(renderer, maintenanceAction(1, 'confirmRecord'), `maintenance-more-${index}-record`);
      await waitFor(renderer, `document.querySelector(${JSON.stringify(`${designationItem(1)} section.maintenance-case .maintenance-case-heading`)})?.textContent === ${JSON.stringify(`第 ${3 + index} 项维护事项 · 勘误`)}`, `maintenance-more-${index}-recorded`, 60_000);
    }
    await waitFor(renderer, `document.querySelector(${JSON.stringify(attentionEntry)})?.dataset.attentionCount === ${JSON.stringify(String(attentionBefore + 6))}`, 'maintenance-attention-more-counted', 30_000);
    await sidebarNavigate(renderer, attentionEntry, 'maintenance-attention-entry-again');
    const olderOpen = `[data-screen="global-attention"] [data-attention-open="maintenance:${supersessionCase.caseId}"]`;
    await waitFor(renderer, `document.querySelector(${JSON.stringify(olderOpen)}) !== null`, 'maintenance-attention-listed-again', 30_000);
    await clickSelector(renderer, olderOpen, 'maintenance-attention-open-older');
    await waitFor(renderer, `(() => {
      const listed = Array.from(document.querySelectorAll(${JSON.stringify(`${designationItem(1)} ol.maintenance-cases > li`)}), (item) => item.dataset.caseId);
      const heading = document.querySelector(${JSON.stringify(`${designationItem(1)} li[data-case-id="${supersessionCase.caseId}"] section.maintenance-case .maintenance-case-heading`)});
      return listed.length === 6 && listed[5] === ${JSON.stringify(supersessionCase.caseId)} && heading instanceof HTMLElement && document.activeElement === heading &&
        heading.textContent === '第 3 项维护事项 · 替代' &&
        document.querySelector(${JSON.stringify(`${designationItem(1)} .maintenance-older [data-maintenance-action="older"]`)})?.textContent === '还有 1 项更早的维护事项 · 查看';
    })()`, 'maintenance-attention-older-opened', 60_000);
    // 归档 of that designation: its maintenance is closed, and the 替代 leaves 待我处理 without being concluded.
    await clickSelector(renderer, maintenanceAction(1, 'record'), 'maintenance-archive-open');
    await assertRenderer(renderer, `(() => { const radio = document.querySelector(${JSON.stringify(`${designationItem(1)} form.maintenance-draft input[type="radio"][value="archive"]`)}); radio.click(); return radio.checked; })()`, 'maintenance-choose-archive');
    await fill(renderer, `${designationItem(1)} form.maintenance-draft textarea[data-maintenance-field="reason"]`, MAINTENANCE_ARCHIVE, 'maintenance-archive-reason');
    await clickSelector(renderer, maintenanceAction(1, 'confirmRecord'), 'maintenance-archive-record');
    await waitFor(renderer, `window.__j07.status() === '维护事项已记录' && document.querySelector(${JSON.stringify(`${designationItem(1)} section.maintenance`)})?.dataset.maintenanceArchived === 'true'`, 'maintenance-archived', 60_000);
    await waitFor(renderer, `document.querySelector(${JSON.stringify(attentionEntry)})?.dataset.attentionCount === ${JSON.stringify(String(attentionBefore))}`, 'maintenance-attention-cleared', 30_000);
    const leftOver = await renderer.evaluate(`window.ai7.inspectGlobalAttention().then((attention) => attention.groups.flatMap((group) => group.items).filter((entry) => entry.target.kind === 'maintenance').length)`);
    requireJourney(leftOver === 0, 'maintenance-attention-none-left', leftOver);

    // A bounded publication list must not hide the exact target selected in attention.
    const outsideCase = await renderer.evaluate(`(async () => {
      const before = await window.ai7.inspectDeliverables();
      const target = before.publication.designations.find((item) => item.ordinal === 2);
      const result = await window.ai7.recordMaintenanceCase({ publicationVersionId: target.publicationVersionId,
        classification: 'errata', reason: ${JSON.stringify(MAINTENANCE_MORE)}, evidence: null });
      for (let index = 0; index < 31; index += 1) {
        await window.ai7.designatePublicationVersion({ milestoneId: ${JSON.stringify(first)},
          scope: ${JSON.stringify(EBOOK.scope)} + '（' + index + '）', basis: ${JSON.stringify(EBOOK.basis)} });
      }
      const after = await window.ai7.inspectDeliverables();
      return { caseId: result.maintenanceCase.caseId, publicationVersionId: target.publicationVersionId,
        hidden: !after.publication.designations.some((item) => item.publicationVersionId === target.publicationVersionId),
        count: after.publication.designations.length };
    })()`);
    requireJourney(outsideCase.hidden && outsideCase.count === 30, 'maintenance-attention-designation-outside-page');
    await sidebarNavigate(renderer, attentionEntry, 'maintenance-attention-outside-entry');
    const outsideOpen = `[data-screen="global-attention"] [data-attention-open="maintenance:${outsideCase.caseId}"]`;
    await waitFor(renderer, `document.querySelector(${JSON.stringify(outsideOpen)}) !== null`, 'maintenance-attention-outside-listed', 30_000);
    await clickSelector(renderer, outsideOpen, 'maintenance-attention-outside-open');
    const outsideSection = `[data-screen="book-deliverables"] .maintenance-outside-history[data-publication-version-id="${outsideCase.publicationVersionId}"]`;
    const outsideHeading = `${outsideSection} section.maintenance-case .maintenance-case-heading`;
    await waitFor(renderer, `(() => { const heading = document.querySelector(${JSON.stringify(outsideHeading)});
      return heading instanceof HTMLElement && document.activeElement === heading &&
        document.querySelector(${JSON.stringify(`${outsideSection} section.maintenance-case`)})?.dataset.caseId === ${JSON.stringify(outsideCase.caseId)} &&
        document.querySelector(${JSON.stringify(`${outsideSection} .maintenance-target`)})?.textContent.includes('第 2 次') &&
        document.querySelectorAll('ol.publication-versions > li').length === 30; })()`, 'maintenance-attention-outside-focused', 60_000);
    const outsideToggle = `${outsideSection} [data-maintenance-action="toggle-case"]`;
    await clickSelector(renderer, outsideToggle, 'maintenance-attention-outside-close');
    await waitFor(renderer, `(() => { const toggle = document.querySelector(${JSON.stringify(outsideToggle)});
      return toggle instanceof HTMLElement && document.activeElement === toggle && toggle.getAttribute('aria-expanded') === 'false'; })()`, 'maintenance-attention-outside-close-focused');
    await clickSelector(renderer, outsideToggle, 'maintenance-attention-outside-reopen');
    await waitFor(renderer, `document.activeElement === document.querySelector(${JSON.stringify(outsideHeading)})`, 'maintenance-attention-outside-reopened');

    // The outside-history case added 31 newer designations after withdrawing designation 2. Restore a genuinely
    // withdrawn current designation for the exemplar retention check, without changing the older-target assertions.
    const exemplarDesignation = await renderer.evaluate(`window.ai7.inspectDeliverables().then((answer) => {
      const latest = answer.publication.designations[0];
      return { id: latest.publicationVersionId, ordinal: latest.ordinal, withdrawn: latest.maintenance.withdrawn };
    })`);
    requireJourney(exemplarDesignation.ordinal === 33 && exemplarDesignation.withdrawn === false, 'exemplars-current-designation-active');
    await clickSelector(renderer, maintenanceAction(exemplarDesignation.ordinal, 'record'), 'exemplars-withdrawal-open');
    await assertRenderer(renderer, `(() => { const radio = document.querySelector(${JSON.stringify(`${designationItem(exemplarDesignation.ordinal)} form.maintenance-draft input[type="radio"][value="withdrawal"]`)}); radio.click(); return radio.checked; })()`, 'exemplars-choose-withdrawal');
    await fill(renderer, `${designationItem(exemplarDesignation.ordinal)} form.maintenance-draft textarea[data-maintenance-field="reason"]`, MAINTENANCE_WITHDRAWAL, 'exemplars-withdrawal-reason');
    await clickSelector(renderer, maintenanceAction(exemplarDesignation.ordinal, 'confirmRecord'), 'exemplars-withdrawal-record');
    await waitFor(renderer, `window.__j07.status() === '维护事项已记录' && document.querySelector(${JSON.stringify(designationItem(exemplarDesignation.ordinal))})?.dataset.publicationWithdrawn === 'true'`, 'exemplars-current-withdrawn', 60_000);
    await assertRenderer(renderer, `window.ai7.inspectDeliverables().then((answer) => {
      const latest = answer.publication.designations[0];
      return latest.publicationVersionId === ${JSON.stringify(exemplarDesignation.id)} && latest.maintenance.withdrawn;
    })`, 'exemplars-current-withdrawal-committed');

    at('documents-restart');
    // A restart moves nothing: 交付物, 交付 · 生产文档 and 图书交付包 answer byte for byte as before — 维护事项 included — the
    // card still names its second delivery, the package lists its two versions and v2's export, and the 新闻稿 opens at 版本 3
    // with both its edits.
    const readBoth = `Promise.all([window.ai7.inspectDeliverables(), window.ai7.inspectProductionDocuments(), window.ai7.inspectBookDeliveryPackage()]).then((answers) => JSON.stringify(answers))`;
    const documentsBefore = await renderer.evaluate(readBoth);
    await close();
    renderer = await launch();
    await reopenDeliverables(renderer, 'documents-restart');
    const documentsAfter = await renderer.evaluate(readBoth);
    requireJourney(typeof documentsBefore === 'string' && documentsAfter === documentsBefore, 'documents-restart-moved-nothing');
    await waitFor(renderer, `window.__j07.card('news-release')?.dataset.documentState === 'document' && window.__j07.card('news-release').dataset.documentDeliveries === '2' && window.__j07.card('news-release').dataset.documentChangedSinceDelivery === 'false' && window.__j07.packageVersions().length === 2 && (window.__j07.packageVersions()[0].querySelector('ol.package-export-list > li .package-export-line')?.textContent ?? '').startsWith('已导出到所选位置 · 压缩包 · 3 个文件 · ')`, 'documents-restart-card');
    await clickSelector(renderer, '[data-screen="book-deliverables"] li[data-document-type-id="news-release"] [data-document-action="open"]', 'documents-restart-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"] .editor-toolbar h2')?.textContent === '新闻稿 · 版本 3' && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]')?.textContent?.endsWith(${JSON.stringify(`${DOCUMENT_EDIT}${DELIVERY_EDIT}`)})`, 'documents-restart-document');
    // Reopened from 交付物 after the restart, the document still says how its material was read (Issue #547).
    await assertRenderer(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"] aside.document-lens .document-materials .document-origin-marks')?.textContent === ${JSON.stringify(DRAFT_MARKS_LINE)}`, 'documents-restart-origin-marks');
    await assertNoForbiddenWords(renderer, 'documents-without-forbidden-words');

    at('knowledge-exemplars');
    // 知识库 › 范例 (Issue #427, S79b): the Book set as a 发稿版本 brings in the 新闻稿 it delivered — the version its latest
    // delivery named, the earlier one beneath it — attributed to the Book and eligible 仅本社, exactly as
    // `inspectExemplars()` answers. Both deliveries came before the current designation's withdrawal above, so
    // they stay; the card names that designation by its ordinal and says it is withdrawn, and what the Book delivers from
    // then on waits for another 发稿版本 (ADR 0040).
    await sidebarNavigate(renderer, SIDEBAR.destination('attention'), 'exemplars-attention');
    await waitFor(renderer, `document.querySelector('[data-screen="global-attention"]')`, 'exemplars-attention-screen');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'exemplars-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'exemplars-landing');
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'exemplars-knowledge');
    await waitFor(renderer, `document.querySelector('[data-screen="knowledge-base"] .knowledge-base')`, 'exemplars-knowledge-page');
    await click(renderer, '范例', 'exemplars-tab');
    await waitFor(renderer, `document.querySelector('.knowledge-base')?.dataset.knowledgeTab === 'exemplars' && document.querySelector('.knowledge-panel')?.dataset.exemplarBooks === '1'`, 'exemplars-painted');
    const exemplars = await renderer.evaluate(`window.ai7.inspectExemplars()`);
    const exemplarPage = await renderer.evaluate(`Array.from(document.querySelectorAll('.exemplar-book'), (card) => ({
      bookId: card.dataset.bookId, title: card.querySelector('.exemplar-title')?.textContent ?? null, attribution: card.querySelector('.exemplar-attribution')?.textContent ?? null,
      designation: card.querySelector('.exemplar-designation')?.textContent ?? null, more: document.querySelector('.exemplars-more')?.hidden ?? null,
      items: Array.from(card.querySelectorAll('.exemplar-items li'), (item) => [item.dataset.exemplarType, item.dataset.exemplarVersion, item.querySelector('.exemplar-context')?.textContent, item.querySelector('.exemplar-kind-badge')?.textContent, item.querySelector('.exemplar-actions')?.textContent]),
      readersReports: card.querySelectorAll('.exemplar-readers-reports li').length,
      later: Array.from(document.querySelectorAll('.knowledge-panel .exemplars-later'), (line) => line.textContent),
    }))`);
    const exemplarBook = exemplars?.books?.[0];
    const exemplarNews = exemplarBook?.exemplars?.find((exemplar) => exemplar.typeId === 'news-release');
    requireJourney(exemplars?.books?.length === 1 && exemplars.nextCursor === null && exemplarBook.bookId === bookId && exemplarBook.withdrawn === true &&
      exemplarBook.publicationOrdinal === exemplarDesignation.ordinal &&
      exemplarPage[0]?.designation?.startsWith(`第 ${exemplarBook.publicationOrdinal} 次设为发稿版本于 `) === true &&
      exemplarPage[0].designation.endsWith(' · 已在 AI7 内撤回；之后交付的衍生稿件，另设发稿版本后才归入') && exemplarPage[0].more === true &&
      exemplarNews?.typeLabel === '新闻稿' && exemplarNews.eligibility === 'house-only' &&
      exemplarNews.earlierVersions.length === 1 && exemplarPage.length === 1 && exemplarPage[0].bookId === bookId && exemplarPage[0].title === (exemplarNews.title && exemplarNews.title !== exemplarNews.typeLabel ? exemplarNews.title : `《${EXCERPT.title}》新闻稿`) &&
      exemplarPage[0].attribution === '作者：未填写 · 责编：未填写' && exemplarPage[0].items.length === exemplarBook.exemplars.length &&
      exemplarPage[0].items[0][0] === 'news-release' && exemplarPage[0].items[0][1] === String(exemplarNews.version) &&
      exemplarPage[0].items[0][2].startsWith(`来自《${EXCERPT.title}》（作者：未填写 · 责编：未填写） · 版本 ${exemplarNews.version} · 交付给`) &&
      exemplarPage[0].items[0][2].includes(` · 此前还交付过版本 ${exemplarNews.earlierVersions[0]}`) &&
      exemplarPage[0].items[0][3] === '衍生稿件 · 新闻稿' && exemplarPage[0].items[0][4] === '是否可用于学习：仅本社' &&
      // This Book has no 审稿意见; earlier Books can now be imported through the KB.
      exemplarBook.readersReports.length === 0 && exemplarPage[0].readersReports === 0 &&
      JSON.stringify(exemplarPage[0].later) === JSON.stringify([]),
    'exemplars-news-release', { service: exemplars?.books?.map((entry) => entry.exemplars.map((exemplar) => [exemplar.typeId, exemplar.version, exemplar.earlierVersions])), page: exemplarPage });

    at('publication-actuals');
    // 录入定价与首印 (Issue #430, plan slice S82; EVAL-010, EVAL-014): 交付物's line for the current 发稿版本 says 尚未录入 with
    // 录入… beside it, which opens 设置 › 评估校准与预测 with this Book's entry open at 定价; a price that is not one is refused
    // in place; 45 元 and 3,000 册 are recorded for 第 33 次发稿版本 and count one published Book toward the prediction's thirty;
    // and 交付物's line then states them, with 修改….
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'actuals-knowledge-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'actuals-landing');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(bookId)}]`, 'actuals-book');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}]')`, 'actuals-manuscript', 120_000);
    await openDeliverables(renderer, 'actuals-deliverables');
    await assertRenderer(renderer, `(() => { const prompt = window.__j07.block().querySelector('.publication-actuals-prompt'); const enter = window.__j07.block().querySelector('[data-publication-action="actuals"]'); return prompt?.textContent === ${JSON.stringify(ACTUALS_PROMPT)} && prompt.dataset.actualsState === 'missing' && enter instanceof HTMLButtonElement && enter.textContent === '录入…'; })()`, 'actuals-prompt-missing');
    await clickSelector(renderer, '[data-screen="book-deliverables"] [data-publication-action="actuals"]', 'actuals-enter');
    const actualsForm = await readCalibration(renderer, (page) => page.books.some(([id, , , open]) => id === bookId && open) && page.focus === 'price', 'actuals-form');
    requireJourney(JSON.stringify(actualsForm.books) === JSON.stringify([[bookId, 'missing', '第 33 次发稿版本 · 尚未录入', true]]) &&
      actualsForm.prediction === '已录入实际数据的已发稿图书 0 / 30 本 · 满 30 本后才能打开', 'actuals-form-words', actualsForm);
    const writeField = (field, value) => renderer.evaluate(`(() => { const input = document.querySelector('[data-screen="evaluation-calibration"] [data-calibration-field="${field}"]'); if (!(input instanceof HTMLInputElement)) return false; input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    requireJourney(await writeField('price', '四十五'), 'actuals-price-invalid-write');
    requireJourney(await writeField('print', '3000'), 'actuals-print-write');
    await clickSelector(renderer, '[data-screen="evaluation-calibration"] [data-calibration-action="save"]', 'actuals-save-invalid');
    const invalid = await readCalibration(renderer, (page) => page.refusal !== null, 'actuals-invalid');
    requireJourney(invalid.refusal === '定价要是大于 0 的金额，最多两位小数。' && invalid.focus === 'price' && invalid.books[0]?.[1] === 'missing', 'actuals-invalid-words', invalid);
    requireJourney(await writeField('price', '45'), 'actuals-price-write');
    await clickSelector(renderer, '[data-screen="evaluation-calibration"] [data-calibration-action="save"]', 'actuals-save');
    await waitFor(renderer, `document.querySelector('[data-toast]')?.textContent === '定价与首印已录入。'`, 'actuals-saved-status');
    const saved = await readCalibration(renderer, (page) => page.books[0]?.[1] === 'recorded', 'actuals-saved');
    requireJourney(JSON.stringify(saved.books) === JSON.stringify([[bookId, 'recorded', '第 33 次发稿版本 · 定价 ¥45.00 · 首印 3,000 册', false]]) &&
      saved.prediction === '已录入实际数据的已发稿图书 1 / 30 本 · 满 30 本后才能打开' && saved.focus === 'open' && saved.refusal === null, 'actuals-saved-words', saved);
    const actualsService = await renderer.evaluate(`window.ai7.inspectEvaluationCalibration().then((answer) => answer.books.map((book) => [book.bookId, book.publicationOrdinal, book.actuals?.priceFen ?? null, book.actuals?.firstPrint ?? null, book.actuals?.current ?? null, book.entries]))`);
    requireJourney(JSON.stringify(actualsService) === JSON.stringify([[bookId, 33, 4500, 3000, true, 1]]), 'actuals-service', actualsService);
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'actuals-settings-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'actuals-landing-again');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(bookId)}]`, 'actuals-book-again');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(bookId)}]')`, 'actuals-manuscript-again', 120_000);
    await openDeliverables(renderer, 'actuals-deliverables-again');
    await assertRenderer(renderer, `(() => { const prompt = window.__j07.block().querySelector('.publication-actuals-prompt'); const change = window.__j07.block().querySelector('[data-publication-action="actuals"]'); return prompt?.textContent === '录入定价与首印 · 已录入 · 定价 ¥45.00 · 首印 3,000 册' && prompt.dataset.actualsState === 'recorded' && change?.textContent === '修改…'; })()`, 'actuals-prompt-recorded');
    // #1543: the same entry as an ordinary editor — 修改… on 交付物 opens 设置 › 评估校准与预测 as an ordinary page with this Book's entry
    // open at 定价, its formula folded; then development mode is restored for the stages that follow.
    await setDeveloperMode(renderer, waitFor, false, 'actuals-ordinary-off');
    await sidebarNavigate(renderer, SIDEBAR.section('deliverables'), 'actuals-ordinary-deliverables-entry');
    await waitForDeliverables(renderer, 'actuals-ordinary-deliverables');
    await pointerClick(renderer, waitFor, '[data-screen="book-deliverables"] [data-publication-action="actuals"]', 'actuals-ordinary-enter');
    await waitFor(renderer, `document.querySelector('[data-screen="evaluation-calibration"] .calibration-lede') && document.activeElement?.dataset.calibrationField === 'price'`, 'actuals-ordinary-page');
    await assertRenderer(renderer, `(() => { const root = document.querySelector('[data-screen="evaluation-calibration"] .evaluation-calibration'); const input = document.querySelector('[data-calibration-field="price"]'); return document.documentElement.dataset.technicalLayerVisible === 'false' && root.querySelectorAll('.calibration-how').length === 2 && input.value === '45.00' && input.classList.contains('ui-input') && document.querySelector('.settings-navigation [data-settings-nav="evaluation-calibration"]')?.getAttribute('aria-current') === 'page'; })()`, 'actuals-ordinary-words');
    // Back the way the editor came: the shortcut for 返回 leaves the page for this Book's 交付物.
    const back = process.platform === 'darwin' ? { key: '[', code: 'BracketLeft', windowsVirtualKeyCode: 219, modifiers: 4 } : { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37, modifiers: 1 };
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...back });
    await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...back });
    await waitFor(renderer, `document.querySelector('[data-screen="book-deliverables"]') && document.querySelector('[data-publication-action="actuals"]')`, 'actuals-ordinary-back');
    await setDeveloperMode(renderer, waitFor, true, 'actuals-ordinary-on');

    await close();
    const versionPath = resolve(exportsRoot, '版本留档.docx');
    renderer = await launch({ save: versionPath });
    await reopenDeliverables(renderer, 'version-list');
    const showVersions = async (name) => {
      await sidebarNavigate(renderer, SIDEBAR.section('overview'), `${name}-overview`);
      await waitFor(renderer, `document.querySelector('.book-versions > summary')`, `${name}-entry`);
      await clickSelector(renderer, '.book-versions > summary', `${name}-open`);
      await waitFor(renderer, `document.querySelector('.book-versions[open][data-version-state="ready"] li')`, `${name}-rows`);
    };
    const findVersion = async (kind, label, name) => {
      let restart = true;
      for (;;) {
        const page = await renderer.evaluate(`(() => {
          const root=document.querySelector('.book-versions');
          const offset=Number(root.dataset.versionOffset);
          const row=Array.from(root.querySelectorAll('li[data-kind="${kind}"]')).find(item=>item.querySelector('strong').textContent===${JSON.stringify(label)});
          if(row)return {id:row.dataset.revisionId,index:Array.from(row.parentElement.children).indexOf(row)+1,offset};
          const buttons=Array.from(root.querySelectorAll(':scope > .button-row button'));
          const button=buttons.find(item=>item.textContent===(${restart} && offset>0?'上一页版本':'下一页版本'));
          if(button)button.click();return {offset,moved:Boolean(button)};
        })()`);
        if (typeof page.id === 'string') return `.book-versions li[data-kind="${kind}"][data-revision-id="${page.id}"]` + (kind === 'revision' ? '' : `:nth-child(${page.index})`);
        requireJourney(page.moved, name);
        await waitFor(renderer, `document.querySelector('.book-versions[data-version-state="ready"]:not([data-version-offset="${page.offset}"])')`, name);
        if (page.offset === 0) restart = false;
      }
    };
    await showVersions('version-list');
    for (const direction of ['next','previous']) {
      const label = direction === 'next' ? '下一页版本' : '上一页版本';
      let pages = 0;
      for (;;) {
        const offset = await renderer.evaluate(`(() => { const root=document.querySelector('.book-versions');const button=Array.from(root.querySelectorAll(':scope > .button-row button')).find(item=>item.textContent===${JSON.stringify(label)});if(!button)return null;button.focus();return root.dataset.versionOffset; })()`);
        if (offset === null) break;
        await pressEnter(renderer);
        await waitFor(renderer, `document.querySelector('.book-versions[data-version-state="ready"]:not([data-version-offset="${offset}"])')`, 'version-list-keyboard-paged');
        await assertRenderer(renderer, `document.activeElement.matches('.book-versions > .button-row button')`, 'version-list-page-focus');
        pages++;
      }
      requireJourney(pages > 0, 'version-list-reached-edge');
    }
    const versionRow = await findVersion('revision', '已保存修订 · r1', 'version-list-original');
    const revisionId = await renderer.evaluate(`document.querySelector(${JSON.stringify(versionRow)}).dataset.revisionId`);
    await clickSelector(renderer, `${versionRow} .button-row > button:first-child`, 'version-list-view');
    await waitFor(renderer, `document.querySelector('.version-selection h4')?.textContent.includes('r1') && document.querySelector('.version-paragraph') && !document.querySelector('.version-selection').textContent.includes(${JSON.stringify(SECOND_EDIT)})`, 'version-list-readonly');
    await clickSelector(renderer, `${versionRow} [data-export-menu] > summary`, 'version-list-export-menu');
    await clickSelector(renderer, `${versionRow} [data-export-clean]`, 'version-list-export-docx');
    await waitFor(renderer, `document.querySelector('.book-versions .export-receipt')?.dataset.exportOutcome === 'created'`, 'version-list-exported', 120_000);
    const selectedDocx = await readExportedDocx(versionPath);
    requireJourney(selectedDocx.paragraphs.length === excerpt.length && selectedDocx.paragraphs.every((para, index) => para.digest === digestOf(excerpt[index])), 'version-list-selected-docx-content');
    await assertRenderer(renderer, `window.ai7.inspectDeliverables().then(result => result.exports.some(record => record.target.kind === 'revision' && record.target.revisionId === ${JSON.stringify(revisionId)} && record.outcome === 'created'))`, 'version-list-selected-receipt');
    for (const kind of ['milestone', 'publication']) {
      const label = kind === 'milestone' ? '里程碑 · ' + SECOND.label : '发稿版本 · 第 2 次';
      const edit = kind === 'milestone' ? FIRST_EDIT : '';
      await close();
      const destination = resolve(exportsRoot, kind + '.docx');
      renderer = await launch({ save: destination });
      await reopenDeliverables(renderer, `version-${kind}`);
      await showVersions(`version-${kind}`);
      const row = await findVersion(kind, label, 'version-selection-binding');
      await clickSelector(renderer, row + ' .button-row > button:first-child', `version-${kind}-select`);
      await waitFor(renderer, `document.activeElement?.matches('.version-selection h4') && document.activeElement.textContent.includes(${JSON.stringify(label)})`, `version-${kind}-preview`);
      await clickSelector(renderer, row + ' [data-export-menu] > summary', `version-${kind}-menu`);
      await clickSelector(renderer, row + ' [data-export-clean]', `version-${kind}-docx`);
      await waitFor(renderer, `document.querySelector('.book-versions .export-receipt')?.dataset.exportOutcome === 'created'`, `version-${kind}-receipt`);
      const output = await readExportedDocx(destination);
      requireJourney(output.paragraphs.length === excerpt.length && output.paragraphs.every((para, index) => para.digest === digestOf(index === 0 ? excerpt[0] + edit : excerpt[index])), `version-${kind}-contents`);
    }
    await findVersion('revision', '已保存修订 · r1', 'version-list-original-again');
    await clickSelector(renderer, `${versionRow} .button-row > button:last-child`, 'version-list-restore');
    await clickSelector(renderer, '.version-selection button.primary', 'version-list-confirm');
    const editorWords = `document.querySelector('[data-testid="manuscript-editor"]')`;
    await waitFor(renderer, `${editorWords}?.querySelector('p[data-block-id]') && !${editorWords}.textContent.includes(${JSON.stringify(SECOND_EDIT)})`, 'version-list-restored');
    const versionKey = async (redo) => {
      await waitFor(renderer, `document.querySelector('.editor-history-undo:not(:disabled)') && ${editorWords}?.getAttribute('contenteditable') === 'true'`, 'version-history-ready-for-key');
      await renderer.evaluate(`${editorWords}.focus()`);
      const key = { key: redo ? 'Z' : 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: (process.platform === 'darwin' ? 4 : 2) | (redo ? 8 : 0) };
      await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
      await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
    };
    await versionKey(false);
    await waitFor(renderer, `${editorWords}?.textContent.includes(${JSON.stringify(SECOND_EDIT)})`, 'version-list-ctrl-z');
    await acknowledgedEdit(renderer, '〔撤销后输入〕', 'version-list-type-after-undo');
    await versionKey(false);
    await waitFor(renderer, `!${editorWords}.textContent.includes('〔撤销后输入〕')`, 'version-list-type-after-undo-cleared');
    await showVersions('version-list-repeat');
    await findVersion('revision', '已保存修订 · r1', 'version-list-repeat-original');
    await clickSelector(renderer, `${versionRow} .button-row > button:last-child`, 'version-list-repeat-restore');
    await clickSelector(renderer, '.version-selection button.primary', 'version-list-repeat-confirm');
    await waitFor(renderer, `${editorWords}?.querySelector('p[data-block-id]') && !${editorWords}.textContent.includes(${JSON.stringify(SECOND_EDIT)})`, 'version-list-repeat-restored');
    await versionKey(false);
    await waitFor(renderer, `${editorWords}?.textContent.includes(${JSON.stringify(SECOND_EDIT)})`, 'version-list-repeat-undone');
    await versionKey(true);
    await waitFor(renderer, `${editorWords}?.querySelector('p[data-block-id]') && !${editorWords}.textContent.includes(${JSON.stringify(SECOND_EDIT)})`, 'version-list-redo');
    const versionBinding = await renderer.evaluate(`window.ai7.getBookOverview({bookId:${JSON.stringify(bookId)},historyCursor:null}).then(({manuscriptAnchor}) => ({manuscriptId:manuscriptAnchor.manuscriptId,branchId:manuscriptAnchor.branchId}))`);
    const restoreId = await renderer.evaluate(`window.ai7.inspectEditorHistory(${JSON.stringify(versionBinding)}).then(state => state.undo?.stepId)`);
    requireJourney(typeof restoreId === 'string', 'version-list-restore-step');
    await acknowledgedEdit(renderer, FIRST_EDIT, 'version-list-later-edit');
    await assertRenderer(renderer, `(async () => { const scope=${JSON.stringify(versionBinding)}; const page=await window.ai7.getManuscriptWindow({...scope,cursor:null}); try { await window.ai7.undoManuscript({...scope,expectedWorkingDigest:page.workingDigest,expectedStepId:${JSON.stringify(restoreId)}}); } catch(error) { return error.code === 'HISTORY_STEP_CHANGED' && ${editorWords}.textContent.includes(${JSON.stringify(FIRST_EDIT)}); } return false; })()`, 'version-list-refused-after-edit');
    await versionKey(false);
    await waitFor(renderer, `!${editorWords}.textContent.includes(${JSON.stringify(FIRST_EDIT)})`, 'version-list-later-edit-undone');
    const conflict = await renderer.evaluate(`(async () => {
      const scope=${JSON.stringify(versionBinding)};
      const read=()=>window.ai7.getManuscriptWindow({...scope,cursor:null});
      const page=await read();
      const block=page.blocks.find(row=>row.kind==='paragraph' && [...row.text].length>16);
      const binding={...scope,windowStartBlockId:page.blocks[0].blockId};
      const selectedText=[...new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(block.text)].slice(4,8).map(part=>part.segment).join('');
      const {markId}=await window.ai7.createEditorialMark({...binding,clientMarkId:crypto.randomUUID(),baseRevisionId:page.revisionId,expectedJournalSequence:page.journalSequence,blockId:block.blockId,baseBlockDigest:block.digest,fromGrapheme:4,toGrapheme:8,selectedText,kind:'change-suggestion',highlightColor:null,body:'',proposedText:'',rationale:null});
      await window.ai7.applyChangeSuggestion({...binding,markId,clientEffectId:crypto.randomUUID(),interaction:'accept-and-apply',editedText:null,reason:null});
      const applied=await read();
      await window.ai7.flushJournalEdit({...binding,clientEditId:crypto.randomUUID(),baseRevisionId:applied.revisionId,expectedJournalSequence:applied.journalSequence,blockId:block.blockId,baseBlockDigest:applied.blocks.find(row=>row.blockId===block.blockId).digest,fromGrapheme:3,toGrapheme:5,insertText:'〔跨〕'});
      return {position:block.position,markId,blockId:block.blockId};
    })()`);
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'version-conflict-overview');
    await waitFor(renderer, `document.querySelector('.book-versions')`, 'version-conflict-overview-visible');
    await openManuscript(renderer, 'version-conflict');
    await versionKey(false);
    await waitFor(renderer, `window.ai7.inspectEditorHistory(${JSON.stringify(versionBinding)}).then(history=>history.undo?.kind==='accept')`, 'version-conflict-edit-undone');
    await assertRenderer(renderer, `window.ai7.getEditorialMarkCard({...${JSON.stringify(versionBinding)},markId:${JSON.stringify(conflict.markId)}}).then(card=>card.anchorState==='drifted' && card.status==='applied')`, 'version-conflict-drifted-point');
    await versionKey(false);
    await waitFor(renderer, `window.ai7.inspectEditorHistory(${JSON.stringify(versionBinding)}).then(history=>history.undo?.kind==='restore')`, 'version-conflict-accept-kept');
    const conflictDigest = await renderer.evaluate(`window.ai7.getManuscriptWindow({...${JSON.stringify(versionBinding)},cursor:null}).then(page=>page.workingDigest)`);
    await versionKey(false);
    await waitFor(renderer, `document.querySelector('#persistence-status')?.textContent.includes('不能撤销这次恢复') || document.querySelector('[data-toast]')?.textContent.includes('不能撤销这次恢复')`, 'version-conflict-whole-state-refusal');
    await assertRenderer(renderer, `(async()=>{const scope=${JSON.stringify(versionBinding)}; const page=await window.ai7.getManuscriptWindow({...scope,cursor:null});const card=await window.ai7.getEditorialMarkCard({...scope,markId:${JSON.stringify(conflict.markId)}});return page.workingDigest===${JSON.stringify(conflictDigest)} && card.status==='applied';})()`, 'version-conflict-decision-and-text-kept');
    await showVersions('version-list-find-autosave');
    await assertRenderer(renderer, `(() => { const row=Array.from(document.querySelectorAll('.book-versions li')).find(item=>item.querySelector('strong').textContent.startsWith('恢复前自动保存')); if(!row)return false; row.querySelector('button').click(); return true; })()`, 'version-list-open-autosave');
    await waitFor(renderer, `document.querySelector('.version-selection h4')?.textContent.includes('恢复前自动保存') && document.querySelector('.version-selection').textContent.includes(${JSON.stringify(SECOND_EDIT)})`, 'version-list-autosave-retrievable');

    // Twenty further real Books make the last Deliverables entry fall beyond the first bounded settings page.
    for (let index = 0; index < 20; index += 1) {
      await close();
      renderer = await launch({ picker: manuscript });
      await importAndOpen(renderer, `校准分页 ${String(index + 1).padStart(2, '0')}`, true);
      await assertRenderer(renderer, PAGE_HELPERS, 'actuals-page-helpers');
      await openMilestoneForm(renderer, 'actuals-page-milestone');
      await fill(renderer, '#milestone-label', '分页留档', 'actuals-page-label');
      await choosePurpose(renderer, 'stage-archive', 'actuals-page-purpose');
      await saveMilestone(renderer, { label: '分页留档' }, 'r1', 'actuals-page-saved');
      await openDeliverables(renderer, 'actuals-page-deliverables');
      const milestoneId = await renderer.evaluate(`window.ai7.inspectDeliverables().then((value) => value.publication.milestones[0].milestoneId)`);
      await designate(renderer, { milestoneId, scope: '分页归档', basis: '实际数据分页检查' }, '已设为发稿版本 · 「分页留档」 · r1 · 分页归档', 'actuals-page-designated');
    }
    await clickSelector(renderer, '[data-screen="book-deliverables"] [data-publication-action="actuals"]', 'actuals-off-page-entry');
    await waitFor(renderer, `document.querySelectorAll('.calibration-book').length === 21 && document.activeElement?.dataset.calibrationField === 'price'`, 'actuals-off-page-form');
    requireJourney(await writeField('price', '55'), 'actuals-page-price');
    requireJourney(await writeField('print', '4000'), 'actuals-page-print');
    // A real concurrent command changes the record while the visible form retains its original optimistic binding.
    await assertRenderer(renderer, `(async () => { const id = document.querySelector('.calibration-form')?.closest('[data-book-id]')?.dataset.bookId; if (!id) return false; const current = await window.ai7.inspectEvaluationCalibration({ after: null, focusBookId: id }); const book = current.focusedBook; if (!book) return false; await window.ai7.recordPublicationActuals({ bookId: id, publicationVersionId: book.publicationVersionId, expectedEntries: book.entries, priceFen: 4600, firstPrint: 5000 }); return true; })()`, 'actuals-concurrent-command');
    for (let repetition = 0; repetition < 2; repetition += 1) {
      await clickSelector(renderer, '[data-calibration-action="next"]', 'actuals-next-page');
      await waitFor(renderer, `document.querySelectorAll('.calibration-book').length === 1 && document.querySelector('[data-calibration-field="price"]')?.value === '55' && document.querySelector('[data-calibration-field="print"]')?.value === '4000' && document.activeElement?.hasAttribute('data-calibration-page-heading')`, 'actuals-last-page-form-kept');
      await pointerClick(renderer, waitFor, '[data-calibration-action="previous"]', 'actuals-previous-page');
      await waitFor(renderer, `document.querySelectorAll('.calibration-book').length === 21 && document.querySelector('[data-calibration-field="price"]')?.value === '55' && document.querySelector('[data-calibration-field="print"]')?.value === '4000'`, 'actuals-first-page-form-kept');
    }
    await clickSelector(renderer, '[data-calibration-action="save"]', 'actuals-stale-save');
    await waitFor(renderer, `document.querySelector('.calibration-form .calibration-refusal')?.textContent === '这本书的定价与首印刚被改过；请看过现在的数据再改。' && document.querySelector('[data-calibration-field="price"]')?.value === '55'`, 'actuals-stale-form-retained');
    await clickSelector(renderer, '[data-calibration-action="cancel"]', 'actuals-reconcile-close');
    await clickSelector(renderer, '.calibration-book:last-child [data-calibration-action="open"]', 'actuals-reconcile-open');
    requireJourney(await writeField('price', '55'), 'actuals-reconciled-price');
    requireJourney(await writeField('print', '4000'), 'actuals-reconciled-print');
    await assertRenderer(renderer, `(() => { const input = document.querySelector('[data-calibration-switch="calibration"]'); if (!(input instanceof HTMLInputElement) || input.disabled) return false; input.click(); return true; })()`, 'actuals-preferences-with-form');
    await waitFor(renderer, `!document.querySelector('[data-calibration-switch="calibration"]')?.checked && !document.querySelector('[data-calibration-switch="calibration"]')?.disabled && document.querySelector('[data-calibration-field="price"]')?.value === '55'`, 'actuals-preferences-form-kept');
    await clickSelector(renderer, '[data-calibration-action="save"]', 'actuals-off-page-save');
    await waitFor(renderer, `document.querySelector('[data-toast]')?.textContent === '定价与首印已录入。' && document.activeElement?.dataset.calibrationAction === 'open'`, 'actuals-off-page-saved');
    await clickSelector(renderer, '[data-calibration-action="next"]', 'actuals-saved-next-page');
    await waitFor(renderer, `document.querySelectorAll('.calibration-book').length === 1 && document.querySelector('.calibration-book')?.dataset.actualsState === 'recorded' && document.querySelector('.calibration-book-line')?.textContent.includes('¥55.00')`, 'actuals-saved-target');
    // The twenty additional Books designated above also exercise the parent's real exemplar catalogue paging.
    await close();
    renderer = await launch();
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'exemplars-pages-landing');
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'exemplars-pages-knowledge');
    await click(renderer, '范例', 'exemplars-pages-tab');
    await waitFor(renderer, `document.querySelectorAll('.exemplar-book').length === 20`, 'exemplars-first-page');
    for (let repetition = 0; repetition < 2; repetition += 1) {
      await clickSelector(renderer, '[data-exemplar-action="more"]', 'exemplars-next-page');
      await waitFor(renderer, `document.querySelectorAll('.exemplar-book').length === 1 && document.activeElement === (document.querySelector('.exemplar-book .exemplar-entry') ?? document.querySelector('.exemplar-book')) && document.querySelector('[data-exemplar-action="more"]').hidden`, 'exemplars-last-page-bounded');
      await clickSelector(renderer, '[data-exemplar-action="first"]', 'exemplars-return-first');
      await waitFor(renderer, `document.querySelectorAll('.exemplar-book').length === 20 && document.activeElement === (document.querySelector('.exemplar-book .exemplar-entry') ?? document.querySelector('.exemplar-book')) && document.querySelector('[data-exemplar-action="first"]').hidden`, 'exemplars-first-page-replaced');
    }

    at('writing-book');
    // 写作任务 (Issue #432, plan slice S84a; DELIV-007, KB-004): a second Book of exact sample1 — an analysis kind reads only that
    // lineage (ADR 0044) — on a launch whose model adapter answers from the authored fixture, which also holds the draft's words.
    // Its prerequisites are made through the product as J-11 makes them: the editorial workspace profile at Revision 2, and one
    // Main Editorial Role connection whose synthetic credential is saved and removed again, so only its reference is recorded.
    await close();
    renderer = await launch({ picker: SAMPLE1_PATH, adapter: WRITING_FIXTURE });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true'`, 'writing-product-ready');
    await assertRenderer(renderer, PAGE_HELPERS, 'writing-page-helpers');
    await importAndOpen(renderer, WRITING_TITLE);
    const writingBookId = await renderer.evaluate(`document.querySelector('.editor-shell')?.dataset.bookId ?? null`);
    requireJourney(UUID_PATTERN.test(writingBookId ?? ''), 'writing-book-identity');

    at('writing-prerequisites');
    await sidebarNavigate(renderer, SIDEBAR.section('overview'), 'writing-overview');
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'writing-model-library');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'writing-model-landing');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'writing-model-open-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'writing-model-open-settings-hub');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] [data-model-role="main-editorial"]')`, 'writing-model-ready');
    cancellation.throwIfRequested();
    syntheticSecret = randomBytes(48).toString('base64url');
    credentialRenderer = renderer;
    await renderer.evaluate(`document.querySelector('[data-model-channel="deepseek-open-platform"] input').click()`);
    await fill(renderer, '#main-editorial-connection-name', 'J-07 主编辑连接', 'writing-model-name');
    await fill(renderer, '#main-editorial-credential', syntheticSecret, 'writing-model-secret');
    cancellation.throwIfRequested();
    credentialMutationReached = true;
    await click(renderer, '保存并获取模型', 'writing-model-save');
    at('model-credential-saved');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus === 'available' && document.querySelector('[data-credential-state="ready"]')`, 'writing-model-saved');
    const readyConnection = await renderer.evaluate(READ_CONNECTION);
    requireJourney(UUID_PATTERN.test(readyConnection?.credentialReference ?? '') && readyConnection?.credentialOperationState === 'ready', 'writing-model-ready-reference');
    credentialReferenceForCleanup = readyConnection.credentialReference;
    await click(renderer, '移除密钥', 'writing-model-remove');
    at('model-credential-removed');
    await waitFor(renderer, `document.querySelector('[data-model-role="main-editorial"]')?.dataset.modelRoleStatus === 'setup-required' && document.querySelector('[data-credential-state="missing"]')`, 'writing-model-removed');
    credentialRemoved = true;
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'writing-model-back');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'writing-landing');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(writingBookId)}]`, 'writing-book-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(writingBookId)}] [data-testid="manuscript-editor"] > [data-block-id]')`, 'writing-manuscript', 120_000);
    // 写作 lives on 稿件 since Issue #1403: the Book opened on its manuscript is where it begins.

    at('writing-sheet');
    // 新建衍生稿件 · 写作任务 under 交付 · 衍生稿件: 新建衍生稿件… opens the sheet in place — the five house types with none chosen, what AI7
    // will reference (each part the Book does not have says so, the 范例 once a type is chosen), the four consequence rows and
    // 快速开始 waiting, with why, for a writing 默认执行规则 (S84b).
    const READ_WRITING = `(() => {
      const section = document.querySelector('[data-screen="editor"] .writing-task');
      if (!(section instanceof HTMLElement)) return null;
      const quick = section.querySelector('[data-writing-action="quick"]');
      return {
        state: section.dataset.writingState ?? null,
        heading: section.querySelector('h3')?.textContent ?? null,
        task: section.querySelector('.writing-task-line')?.textContent ?? null,
        drafted: Array.from(section.querySelectorAll('ul.writing-drafted > li'), (item) => [item.dataset.writingTypeId ?? null, item.querySelector('.writing-drafted-line')?.textContent ?? null]),
        open: section.querySelector('form.writing-sheet') !== null,
        types: Array.from(section.querySelectorAll('.writing-type'), (item) => { const radio = item.querySelector('input'); return [item.dataset.writingTypeId ?? null, item.querySelector('label')?.textContent ?? null, radio?.checked ?? null, radio?.disabled ?? null]; }),
        references: Array.from(section.querySelectorAll('dl.writing-references > dd'), (node) => {
          const reference = node.cloneNode(true);
          reference.querySelectorAll('.similar-materials').forEach((field) => field.remove());
          return reference.textContent ?? '';
        }),
        similarMaterials: Array.from(section.querySelectorAll('.similar-materials'), (field) => [
          field.querySelectorAll('textarea').length, field.querySelector('textarea')?.getAttribute('aria-label') ?? null,
          field.querySelector('textarea')?.maxLength ?? null,
          Array.from(field.querySelectorAll('button'), (button) => [button.textContent, button.type, button.disabled]),
        ]),
        consequences: Array.from(section.querySelectorAll('dl.writing-consequences > dt, dl.writing-consequences > dd'), (node) => node.textContent ?? ''),
        problem: section.querySelector('.writing-problem')?.textContent ?? null,
        quick: quick === null ? null : [quick.disabled, document.getElementById(quick.getAttribute('aria-describedby') ?? '')?.textContent ?? null],
        buttons: Array.from(section.querySelectorAll('button'), (button) => [button.dataset.writingAction ?? null, button.textContent, button.disabled]),
      };
    })()`;
    const readWriting = async (predicate, name) => {
      const deadline = Date.now() + 120_000;
      let page = null;
      while (Date.now() < deadline) {
        page = await renderer.evaluate(READ_WRITING).catch(() => null);
        if (page !== null && predicate(page)) return page;
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      const error = journeyCheckFailure('J-07', name);
      error.detail = page;
      throw error;
    };
    const writingBefore = await readWriting((page) => page.heading === 'AI 写作', 'writing-section');
    requireJourney(writingBefore.state === 'none' && writingBefore.task === null && writingBefore.drafted.length === 0 && !writingBefore.open &&
      JSON.stringify(writingBefore.buttons) === '[]', 'writing-section-words', writingBefore);
    // 新建 / 导入衍生稿件 → 稿件题目 → 宣传文章 → AI 写作生成 opens the sheet with the type chosen and the title carried (Issue #1404).
    await openDerivativePanel(renderer, { title: '宣传文章', typeId: WRITING_REQUEST.typeId, mode: 'writing' }, 'writing-new');
    const writingSheet = await readWriting((page) => page.open, 'writing-sheet-open');
    await assertRenderer(renderer, `(() => { const first = document.querySelector('.writing-task-sheet [data-document-field]'); return first?.dataset.documentField === 'title' && first.value === '宣传文章'; })()`, 'writing-sheet-title-first');
    await assertRenderer(renderer, `(() => { const sheet=document.querySelector('[data-sheet].writing-task-sheet'); return sheet.open && !sheet.matches(':modal') && sheet.getAttribute('aria-modal')==='false' && sheet.querySelector('.sheet-bar') && sheet.querySelector('.sheet-body') && sheet.querySelector('.sheet-foot'); })()`, 'writing-shared-nonmodal-sheet');
    requireJourney(JSON.stringify(writingSheet.similarMaterials) === JSON.stringify([[1, '相似段落检索', 1_000,
      [['使用当前选中文字', 'button', false], ['检索相似段落', 'button', false]]]]), 'writing-sheet-retrieval-control', writingSheet.similarMaterials);
    // The sheet's footer names the model once the settings have been read; in a 1008x681 window that adds a second row, and the
    // footer then rises over the search field below it. The field is reached once that read has landed: 开始写作 waits for it too (#1980).
    await waitFor(renderer, `document.querySelector('.writing-task-sheet .sheet-foot [data-task-drawer-control="launch"]')?.disabled===false`, 'writing-sheet-launch-read');
    // 相似段落检索 says what leaves the machine (0.7.9 review 2.3): beside the field what a search may send, beside the answer what
    // this one sent. The editor writes words and presses 检索相似段落 — each reached by the wheel and asserted inside the window
    // before its press. This guest connects no model, so the answer reads 没有发送.
    const similar = '[data-screen="editor"] .writing-task .similar-materials';
    await assertRenderer(renderer, `(() => { const field=document.querySelector(${JSON.stringify(similar)}); const mode=field?.querySelector('.similar-materials-mode');
      return field?.querySelector('.similar-materials-note')?.textContent==='已连接较轻模型时，检索词和候选片段会发给它做扩展和重排；没有连接或连不上时，只在本机按字面检索。' && mode instanceof HTMLElement && mode.hidden && getComputedStyle(mode).display==='none'; })()`, 'writing-retrieval-note');
    await pressWritingSearch(renderer, `${similar} textarea`, 'writing-retrieval-field');
    await renderer.send('Input.insertText', { text: '宣传' });
    await pressWritingSearch(renderer, `${similar} [data-similar-action="search"]`, 'writing-retrieval-search');
    await waitFor(renderer, `(() => { const line=document.querySelector(${JSON.stringify(`${similar} .similar-materials-mode`)}); if (!(line instanceof HTMLElement) || line.hidden) return false; const r=line.getBoundingClientRect();
      return line.dataset.retrievalAssist==='local' && line.textContent==='本次：没有发送，只在本机按字面检索。' && r.width>0 && r.height>0 && getComputedStyle(line).display!=='none'; })()`, 'writing-retrieval-mode');
    requireJourney(JSON.stringify(writingSheet.types) === JSON.stringify(WRITING_TYPES.map(([typeId, label]) => [typeId, label, typeId === WRITING_REQUEST.typeId, false])) &&
      JSON.stringify(writingSheet.references) === JSON.stringify([
        '本书尚无基线分析，本次不参考梗概与人物', '本书尚无定稿的评估，本次不参考评估结论与营销要点', '本社暂无其他图书的宣传文章范例，本次不参考范例',
        // 资料库 (Issue #428): nothing this Book's Tasks may list yet.
        WRITING_MATERIALS_NONE,
        `《${WRITING_TITLE}》 · 作者：未填写 · 责编：未填写 · 书系：不在任何书系中`,
      ]) &&
      JSON.stringify(writingSheet.consequences) === JSON.stringify(['会读取', '当前稿件的全部 97 个段落，以及上面列出的参考材料', '会发送', WRITING_SEND, '不会做', WRITING_NOT_DO, '费用', '先看计划后显示']) &&
      writingSheet.quick === null, 'writing-sheet-words', writingSheet);
    // The type the panel chose names its 范例 — none in this house.



    await readWriting((page) => page.references[2] === '本社暂无其他图书的宣传文章范例，本次不参考范例' && page.problem === null &&
      page.quick === null, 'writing-type-chosen');
    await fill(renderer, '[data-screen="editor"] .writing-task [data-writing-field="audience"]', WRITING_REQUEST.audience, 'writing-audience');
    await fill(renderer, '[data-screen="editor"] .writing-task [data-writing-field="channel"]', WRITING_REQUEST.channel, 'writing-channel');

    at('writing-plan');
    // 先看计划 prepares the Task and opens its plan in the Task Drawer: the type and the editor's words, each reference part, its
    // two steps, and that it copies no 范例; no button of the drawer carries 授权.
    await clickSelector(renderer, '[data-screen="editor"] .writing-task [data-writing-action="plan"]', 'writing-plan-open');
    await launchTaskFromBar(renderer, waitFor, 'writing');
    const writingPlan = await renderer.evaluate(`window.ai7.inspectTaskPlan({ kind: 'writing', ref: document.querySelector('#task-drawer').dataset.taskPlanRef })
      .then((plan) => JSON.stringify([plan.goal.sentence, plan.scope.reference, plan.steps.map((step) => step.label), plan.notDo.editorial.includes('不照抄范例：与范例有连续 12 个字以上相同（跨标点、空格或外文词时 16 个字；拉丁字母文字为 8 个词，跨标点、数字或编号时 11 个词）的草稿不予采用')]))`);
    requireJourney(writingPlan === JSON.stringify([
      `为《${WRITING_TITLE}》起草「宣传文章」：受众「${WRITING_REQUEST.audience}」，渠道「${WRITING_REQUEST.channel}」`,
      ['本书尚无基线分析，本次不参考梗概与人物', '本书尚无定稿的评估，本次不参考评估结论与营销要点', '本社暂无其他图书的宣传文章范例，本次不参考范例',
        `图书信息：《${WRITING_TITLE}》 · 作者：未填写 · 责编：未填写 · 书系：不在任何书系中`, `你写的受众「${WRITING_REQUEST.audience}」、渠道「${WRITING_REQUEST.channel}」`],
      ['逐章读取，找出文档可以取用的看点、人物与主题', '依据参考材料写出「宣传文章」'], true,
    ]), 'writing-plan-words', writingPlan);
    await assertRenderer(renderer, `Array.from(document.querySelectorAll('#task-drawer button'), (button) => button.textContent ?? '').every((label) => !label.includes('授权'))`, 'writing-plan-shown');

    at('writing-run');
    // 开始任务 in the bar: the Run reads the eight ranges, writes the draft and settles; the drawer says so and closes.
    const writingEnded = await readWriting((page) => ['settled', 'failed', 'interrupted'].includes(page.state), 'writing-ended');
    requireJourney(writingEnded.state === 'settled', 'writing-settled', writingEnded);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState === 'settled'`, 'writing-drawer-settled', 30_000);
    // AI7's draft waits to be opened: a plan started from the drawer leaves 打开草稿 to the editor.
    const writingDrafted = await readWriting((page) => page.drafted.length === 1, 'writing-drafted');
    requireJourney(writingDrafted.task === '写作任务「宣传文章」：已完成 · AI7 本地检查' && writingDrafted.drafted[0][0] === 'promotion-article' &&
      (writingDrafted.drafted[0][1] ?? '').startsWith('「宣传文章」的草稿已写好（') &&
      (writingDrafted.drafted[0][1] ?? '').endsWith('）；打开后成为这本书的宣传文章，处于「起草」阶段。'), 'writing-drafted-words', writingDrafted);

    try {
      for (const [width,height] of [[1280,800],[1008,681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        await assertRenderer(renderer, `(() => {const mark=document.querySelector('.writing-drafted-model');return mark?.textContent==='模型 AI7 本地检查' && mark.clientWidth>0 && mark.scrollWidth<=mark.clientWidth;})()`, 'writing-producing-model');
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }

    at('writing-rule');
    // 设为快速开始默认… (Issue #432, S84b; AUTH-009, TASK-019): the settled plan offers it in 完整, the standard start having set
    // none; its confirmation says what the writing rule means and lists what it binds — the 工序 named 写作任务 — and only 设为默认
    // sets it. The drawer then names the rule beside the action.
    await assertRenderer(renderer, `(() => { const full = document.querySelector('#task-drawer [data-task-drawer-control="mode-full"]'); if (!(full instanceof HTMLButtonElement)) return false; if (full.getAttribute('aria-pressed') !== 'true') full.click(); return true; })()`, 'writing-rule-full');
    await waitFor(renderer, `document.querySelector('#task-drawer [data-task-plan-default-rule="offered"] [data-task-drawer-control="default-rule"]')?.disabled === false`, 'writing-rule-offered');
    const writingRulesBefore = await renderer.evaluate(`window.ai7.inspectDefaultExecutionRules().then((page) => page.rules.filter((rule) => rule.taskKind === 'writing').length)`);
    requireJourney(writingRulesBefore === 0, 'writing-rule-none', writingRulesBefore);
    // What the rule binds is one closed disclosure beside the action, and the one click sets it (Issue #1410 item 19).
    const writingConfirm = await renderer.evaluate(`(() => { const confirm = document.querySelector('#task-drawer details.task-plan-default-rule-detail'); if (!(confirm instanceof HTMLElement) || confirm.open) return null; return JSON.stringify([confirm.querySelector(':scope > p')?.textContent ?? null, Array.from(confirm.querySelectorAll('[data-default-rule-bind]'), (node) => [node.dataset.defaultRuleBind ?? null, node.textContent ?? ''])]); })()`);
    const confirmRead = typeof writingConfirm === 'string' ? JSON.parse(writingConfirm) : null;
    requireJourney(confirmRead !== null && confirmRead[0] === WRITING_RULE_LEAD &&
      confirmRead[1].map(([label]) => label).join('|') === '模型服务|工序|预算上限|发送内容类别|会得到|适用于' &&
      confirmRead[1][1][1].startsWith('写作任务 · ') && confirmRead[1][2][1] === '未设置任务预算上限' &&
      confirmRead[1][5][1] === '新建文档「宣传文章」', 'writing-rule-confirm', writingConfirm);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="default-rule"]', 'writing-rule-set');
    await waitFor(renderer, `document.querySelector('#task-drawer .task-plan-default-rule-current')?.textContent === ${JSON.stringify(`这本书的默认执行规则：${WRITING_RULE_NAME}（使用中，由这份计划设定）`)}`, 'writing-rule-set-shown');
    const writingRules = await renderer.evaluate(`window.ai7.inspectDefaultExecutionRules().then((page) => JSON.stringify(page.rules.filter((rule) => rule.taskKind === 'writing').map((rule) => [rule.name, rule.pattern, rule.state, rule.bookTitle])))`);
    requireJourney(writingRules === JSON.stringify([[WRITING_RULE_NAME, WRITING_RULE_PATTERN, 'active', WRITING_TITLE]]), 'writing-rule-record', writingRules);
    // The Task the rule came from: the quick start's Task is another.
    const writingFirstRef = await renderer.evaluate(`document.querySelector('#task-drawer')?.dataset.taskPlanRef ?? null`);
    requireJourney(typeof writingFirstRef === 'string' && writingFirstRef.length > 0, 'writing-rule-source-ref', writingFirstRef);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'writing-drawer-close');
    await waitFor(renderer, `document.body.dataset.taskDrawer !== 'open'`, 'writing-drawer-closed');

    at('writing-quick-start');
    // The sheet's own start, pressed without opening 先看计划 first, opens the completed draft automatically (a start after the
    // plan was looked at leaves 打开草稿 to the editor, as the plan-first stages above and below read).
    await openDerivativePanel(renderer, { title: '宣传文章', typeId: WRITING_REQUEST.typeId, mode: 'writing' }, 'writing-direct-new');
    await readWriting((page) => page.open, 'writing-direct-sheet');
    await assertRenderer(renderer, `(() => { const radio=document.querySelector('.writing-task input[name="writing-type"][value=${JSON.stringify(WRITING_REQUEST.typeId)}]'); if(!(radio instanceof HTMLInputElement))return false;radio.click();return radio.checked;})()`, 'writing-direct-type');
    await fill(renderer, '.writing-task [data-writing-field="audience"]', WRITING_REQUEST.audience, 'writing-direct-audience');
    await fill(renderer, '.writing-task [data-writing-field="channel"]', WRITING_REQUEST.channel, 'writing-direct-channel');
    await waitFor(renderer, `document.querySelector('.writing-task [data-writing-action="start"]')?.disabled===false`, 'writing-direct-start-ready');
    await pointerClick(renderer, waitFor, '.writing-task [data-writing-action="start"]', 'writing-direct-start');
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanStart==='started' && !!document.querySelector('#task-drawer')?.dataset.taskPlanRef`, 'writing-direct-launched', 120_000);

    at('writing-draft');
    // 开始写作 begun on 稿件 opens its draft by itself once written (Issue #1403): the Book's 宣传文章 under the title written first —
    // its words the draft's, 版本 1 — its 起草 phase started by that opening and nothing else.
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"][data-document-type-id="promotion-article"] .editor-toolbar h2')?.textContent === '宣传文章 · 版本 1' && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]') !== null`, 'writing-draft-surface', 120_000);
    const writingTexts = await renderer.evaluate(`Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]'), (block) => block.textContent ?? '')`);
    requireJourney(JSON.stringify(writingTexts) === JSON.stringify(await writingDraftTexts()), 'writing-draft-words', Array.isArray(writingTexts) ? writingTexts.length : null);
    await assertRenderer(renderer, `(() => { const rows = Array.from(document.querySelectorAll('aside.document-lens li.document-phase')); return rows.length === 7 && rows.find((row) => row.dataset.phaseId === 'drafting')?.dataset.phaseState === 'in-progress' && rows.filter((row) => row.dataset.phaseState !== 'not-started').length === 1; })()`, 'writing-draft-drafting');

    at('writing-card');
    // Back on 交付物 the 宣传文章's card names the document as drafted by the writing Task, its 起草 under way; nothing is left to
    // open, and nothing on the page or in the records says it was delivered or sent.
    // Nothing is left to open on 稿件.
    const writingAfter = await readWriting((page) => page.state === 'settled', 'writing-after');
    requireJourney(writingAfter.drafted.length === 0 && !writingAfter.open, 'writing-nothing-to-open', writingAfter);
    await sidebarNavigate(renderer, SIDEBAR.section('deliverables'), 'writing-back');
    await waitForDeliverables(renderer, 'writing-card');
    await waitFor(renderer, `window.__j07.card('promotion-article')?.dataset.documentState === 'document'`, 'writing-card-document');
    await assertRenderer(renderer, `(() => { const card = window.__j07.card('promotion-article'); return card?.querySelector('.document-card-line')?.textContent === '版本 1 · 由写作任务起草 · 范例只参照，不复制' && card.querySelector('.document-workflow-summary')?.textContent === '1 个阶段进行中 · 0 项等待处理'; })()`, 'writing-card-words');
    const writingDocument = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then((page) => { const document = page.types.find((type) => type.typeId === 'promotion-article')?.document; return document ? JSON.stringify([document.origin.drafted, document.versions.length, document.workflow.phases.find((phase) => phase.phaseId === 'drafting')?.state, document.workflow.transitions]) : null; })`);
    requireJourney(writingDocument === JSON.stringify([true, 1, 'in-progress', 1]), 'writing-card-service', writingDocument);
    await assertNoForbiddenWords(renderer, 'writing-without-forbidden-words');

    at('writing-library-material');
    // 资料库 under 允许参考 (Issue #428; V2-UX-TASK-030, TASK-032, KB-007, KB-009): one more launch, whose picker answers 放入资料…
    // with the Journey's own plain-text file. 放入资料库 keeps it and indexes it on this machine; set to the house and kept out of
    // learning, the Book's Tasks may list it.
    const libraryPath = resolve(runRoot, WRITING_LIBRARY_FILE);
    await writeFile(libraryPath, WRITING_LIBRARY_TEXT, 'utf8');
    await close();
    renderer = await launch({ picker: libraryPath, adapter: WRITING_FIXTURE });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady === 'true' && document.querySelector('[data-screen="landing"]')`, 'writing-library-landing');
    await assertRenderer(renderer, PAGE_HELPERS, 'writing-library-page-helpers');
    await sidebarNavigate(renderer, SIDEBAR.destination('knowledge'), 'writing-library-knowledge');
    await waitFor(renderer, `document.querySelector('[data-screen="knowledge-base"] .knowledge-base')`, 'writing-library-knowledge-page');
    await click(renderer, '资料库', 'writing-library-tab');
    await waitFor(renderer, `document.querySelector('[data-screen="knowledge-base"] .library-materials')?.dataset.library === 'ready' && document.querySelectorAll('article.library-material').length === 0`, 'writing-library-empty');
    await clickSelector(renderer, '[data-library-action="add"]', 'writing-library-add');
    // The file chosen in the dialog goes straight in under its own name as a 文档 (Issue #1410 item 29): no preview to confirm.
    await waitFor(renderer, `document.querySelectorAll('article.library-material').length === 1 && document.querySelector('.library-preview') === null && (document.querySelector('article.library-material h3')?.textContent ?? '').includes(${JSON.stringify(WRITING_LIBRARY_TITLE)})`, 'writing-library-added');
    // 资料库's choices are radio buttons: each is chosen as the editor chooses it, and must then read as chosen.
    const chooseLibrary = (selector, name) => assertRenderer(renderer, `(() => { const radio = document.querySelector(${JSON.stringify(selector)}); if (!(radio instanceof HTMLInputElement) || radio.disabled) return false; radio.click(); return radio.checked; })()`, name);
    const libraryMaterialId = await renderer.evaluate(`window.ai7.inspectLibraryMaterials().then((page) => page.materials.length === 1 ? page.materials[0].materialId : null)`);
    requireJourney(typeof libraryMaterialId === 'string' && UUID_PATTERN.test(libraryMaterialId), 'writing-library-identity', libraryMaterialId);
    await clickSelector(renderer, '[data-library-action="attribute"]', 'writing-library-attribute');
    await waitFor(renderer, `document.querySelector('.library-attribution-chooser [data-library-choice="house"]') !== null`, 'writing-library-attribution-chooser');
    await chooseLibrary('.library-attribution-chooser [data-library-choice="house"]', 'writing-library-attribution-house');
    await waitFor(renderer, `document.querySelector('[data-library-action="confirm-attribution"]')?.disabled === false`, 'writing-library-attribution-enabled');
    await clickSelector(renderer, '[data-library-action="confirm-attribution"]', 'writing-library-attribution-confirm');
    await waitFor(renderer, `document.querySelector('.library-attribution-chooser') === null && document.querySelector('[data-library-action="eligibility"]')?.disabled === false`, 'writing-library-attributed');
    await clickSelector(renderer, '[data-library-action="eligibility"]', 'writing-library-eligibility');
    await waitFor(renderer, `document.querySelector('.library-eligibility-chooser [data-library-choice="excluded"]') !== null`, 'writing-library-eligibility-chooser');
    await chooseLibrary('.library-eligibility-chooser [data-library-choice="excluded"]', 'writing-library-eligibility-excluded');
    await waitFor(renderer, `document.querySelector('[data-library-action="confirm-eligibility"]')?.disabled === false`, 'writing-library-eligibility-enabled');
    await clickSelector(renderer, '[data-library-action="confirm-eligibility"]', 'writing-library-eligibility-confirm');
    // Its index, built here in the background: complete, its text extracted.
    const libraryIndexDeadline = Date.now() + 60_000;
    let libraryIndex = null;
    while (Date.now() < libraryIndexDeadline) {
      libraryIndex = await renderer.evaluate(`window.ai7.inspectLibraryMaterial({ materialId: ${JSON.stringify(libraryMaterialId)} }).then((material) => [material.reference.state, material.index.state, material.index.digest, material.index.metadata?.characters ?? null])`).catch(() => null);
      if (Array.isArray(libraryIndex) && libraryIndex[0] === 'available' && libraryIndex[1] === 'complete') break;
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    requireJourney(Array.isArray(libraryIndex) && libraryIndex[0] === 'available' && libraryIndex[1] === 'complete' && /^[0-9a-f]{64}$/u.test(libraryIndex[2] ?? '') &&
      libraryIndex[3] === WRITING_LIBRARY_CHARACTERS, 'writing-library-indexed', libraryIndex);
    const libraryIndexDigest = libraryIndex[2];

    at('writing-library-plan');
    // On the Book's 交付物 the sheet offers the item under 资料库, none ticked; ticked for a 评论文章, 先看计划 freezes a plan that
    // lists it under 允许参考, pinned at its index build, and that copies it no more than it copies a 范例.
    await sidebarNavigate(renderer, SIDEBAR.destination('library'), 'writing-library-books');
    await waitFor(renderer, `document.querySelector('[data-screen="landing"]')`, 'writing-library-books-landing');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(writingBookId)}]`, 'writing-library-book-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(writingBookId)}] [data-testid="manuscript-editor"] > [data-block-id]')`, 'writing-library-manuscript', 120_000);
    await readWriting((page) => page.heading === 'AI 写作' && page.state === 'settled', 'writing-library-section');
    await openDerivativePanel(renderer, { title: '评论文章', typeId: WRITING_LIBRARY_REQUEST.typeId, mode: 'writing' }, 'writing-library-new');
    const librarySheet = await readWriting((page) => page.open, 'writing-library-sheet');
    const libraryBox = await renderer.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(`[data-screen="editor"] .writing-task input[type="checkbox"][data-writing-material="${libraryMaterialId}"]`)}); return box instanceof HTMLInputElement ? [box.checked, box.disabled, box.labels?.[0]?.textContent ?? null, document.querySelectorAll('[data-screen="editor"] .writing-task input[data-writing-material]').length] : null; })()`);
    requireJourney(librarySheet.references[3] === `${WRITING_MATERIALS_STATEMENT}《${WRITING_LIBRARY_TITLE}》 · 已提取 ${WRITING_LIBRARY_CHARACTERS} 字 · 本社资料` &&
      JSON.stringify(libraryBox) === JSON.stringify([false, false, `《${WRITING_LIBRARY_TITLE}》 · 已提取 ${WRITING_LIBRARY_CHARACTERS} 字 · 本社资料`, 1]), 'writing-library-offered', [librarySheet.references, libraryBox]);
    await assertRenderer(renderer, `(() => { const radio = document.querySelector('[data-screen="editor"] .writing-task input[name="writing-type"][value=${JSON.stringify(WRITING_LIBRARY_REQUEST.typeId)}]'); if (!(radio instanceof HTMLInputElement) || radio.disabled) return false; radio.click(); return radio.checked; })()`, 'writing-library-type');
    await assertRenderer(renderer, `(() => { const box = document.querySelector(${JSON.stringify(`[data-screen="editor"] .writing-task input[data-writing-material="${libraryMaterialId}"]`)}); if (!(box instanceof HTMLInputElement) || box.disabled || box.checked) return false; box.click(); return box.checked; })()`, 'writing-library-tick');
    await fill(renderer, '[data-screen="editor"] .writing-task [data-writing-field="audience"]', WRITING_LIBRARY_REQUEST.audience, 'writing-library-audience');
    await fill(renderer, '[data-screen="editor"] .writing-task [data-writing-field="channel"]', WRITING_LIBRARY_REQUEST.channel, 'writing-library-channel');
    await clickSelector(renderer, '[data-screen="editor"] .writing-task [data-writing-action="plan"]', 'writing-library-plan-open');
    at('writing-preview-material');
    await launchTaskFromBar(renderer, waitFor, 'writing-library', undefined, [WRITING_LIBRARY_TITLE]);
    const libraryPlan = await renderer.evaluate(`window.ai7.inspectTaskPlan({ kind: 'writing', ref: document.querySelector('#task-drawer').dataset.taskPlanRef })
      .then((plan) => JSON.stringify([plan.goal.sentence, plan.scope.reference, plan.scope.send, plan.technical.find((row) => row.key === 'material-references')?.value ?? null,
        plan.notDo.editorial.includes('不照抄资料库资料：与任何一份资料有连续 12 个字以上相同（规则与范例相同，每份资料各自比较）的草稿不予采用'), plan.defaultRule.canSet]))`);
    requireJourney(libraryPlan === JSON.stringify([
      `为《${WRITING_TITLE}》起草「评论文章」：受众「${WRITING_LIBRARY_REQUEST.audience}」，渠道「${WRITING_LIBRARY_REQUEST.channel}」`,
      ['本书尚无基线分析，本次不参考梗概与人物', '本书尚无定稿的评估，本次不参考评估结论与营销要点', '本社暂无其他图书的评论文章范例，本次不参考范例',
        `资料库资料《${WRITING_LIBRARY_TITLE}》：已提取 ${WRITING_LIBRARY_CHARACTERS} 字，按计划冻结的索引版本读取（只参照，不照抄）`,
        `图书信息：《${WRITING_TITLE}》 · 作者：未填写 · 责编：未填写 · 书系：不在任何书系中`, `你写的受众「${WRITING_LIBRARY_REQUEST.audience}」、渠道「${WRITING_LIBRARY_REQUEST.channel}」`],
      '不发送任何内容', `《${WRITING_LIBRARY_TITLE}》 · ${libraryMaterialId} · 索引版本 ${libraryIndexDigest}`, true, false,
    ]), 'writing-library-plan-words', libraryPlan);

    at('writing-library-draft');
    // 开始任务 runs it on the authored fixture, reading the item through the index at its pin, and the 评论文章's draft is written;
    // 打开草稿 makes it the Book's 评论文章, its words the fixture's.
    const libraryEnded = await readWriting((page) => ['settled', 'failed', 'interrupted'].includes(page.state) && page.task === '写作任务「评论文章」：已完成 · AI7 本地检查', 'writing-library-ended');
    requireJourney(libraryEnded.drafted.length === 1 && libraryEnded.drafted[0][0] === WRITING_LIBRARY_REQUEST.typeId, 'writing-library-drafted', libraryEnded);
    await waitFor(renderer, `document.querySelector('#task-drawer')?.dataset.taskPlanState === 'settled'`, 'writing-library-drawer-settled', 30_000);
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'writing-library-drawer-close');
    await waitFor(renderer, `document.body.dataset.taskDrawer !== 'open'`, 'writing-library-drawer-closed');
    await clickSelector(renderer, '[data-screen="editor"] .writing-task [data-writing-action="open-draft"]', 'writing-library-open-draft');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"][data-document-type-id="review-article"] .editor-toolbar h2')?.textContent === '评论文章 · 版本 1' && document.querySelector('[data-testid="manuscript-editor"] > [data-block-id]') !== null`, 'writing-library-draft-surface', 120_000);
    const libraryTexts = await renderer.evaluate(`Array.from(document.querySelectorAll('[data-testid="manuscript-editor"] > [data-block-id]'), (block) => block.textContent ?? '')`);
    requireJourney(JSON.stringify(libraryTexts) === JSON.stringify(await writingDraftTexts(WRITING_LIBRARY_DRAFT_TITLE)), 'writing-library-draft-words', Array.isArray(libraryTexts) ? libraryTexts.length : null);
    // The index the Run read is the one the plan pinned, unchanged.
    const libraryAfter = await renderer.evaluate(`window.ai7.inspectLibraryMaterial({ materialId: ${JSON.stringify(libraryMaterialId)} }).then((material) => material.index.digest)`);
    requireJourney(libraryAfter === libraryIndexDigest, 'writing-library-index-unchanged', libraryAfter);

    // #1378: all type-level entry points remain reachable in ordinary mode, and peers keep their identities.
    at('multi-documents-ordinary');
    await close();
    renderer = await launch({picker: libraryPath, adapter: WRITING_FIXTURE});
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"] button[data-book-id=${JSON.stringify(writingBookId)}]')`, 'multi-product-ready');
    await assertRenderer(renderer, PAGE_HELPERS, 'multi-page-helpers');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(writingBookId)}]`, 'multi-book-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(writingBookId)}] [data-testid="manuscript-editor"] > [data-block-id]')`, 'multi-book-ready', 120_000);
    at('multi-documents-ordinary-mode');
    await sidebarNavigate(renderer, SIDEBAR.settings, 'multi-settings');
    await waitFor(renderer, `document.querySelector('[data-screen="model-service"] .settings-navigation')`, 'multi-settings-ready');
    await click(renderer, '帮助', 'multi-help');
    await waitFor(renderer, `document.querySelector('.help-developer-mode input')?.disabled===false`, 'multi-mode-ready');
    await assertRenderer(renderer, `(() => { const box=document.querySelector('.help-developer-mode input'); if(!box||box.disabled)return false; if(box.checked)box.click(); return document.documentElement.dataset.technicalLayerVisible==='false'; })()`, 'multi-mode-off');
    // Issue #1403: in ordinary mode 稿件 lists the manuscript and every derivative document by type and title, and makes new ones.
    await openManuscript(renderer, 'multi-manuscript');
    await waitFor(renderer, `document.querySelectorAll('[data-screen="editor"] .manuscript-switcher-bar [data-manuscript-switch="document"]').length === 2`, 'multi-switcher-listed');
    const multiSwitches = await renderer.evaluate(`JSON.stringify(Array.from(document.querySelectorAll('.manuscript-switcher-bar [data-manuscript-switch], .editor-toolbar [data-manuscript-switch]'), (item) => [item.dataset.manuscriptSwitch, item.textContent, item.getAttribute('aria-current')]))`);
    requireJourney(multiSwitches === JSON.stringify([['primary', `主稿件（《${WRITING_TITLE}》）`, 'page'], ['document', '[宣传文章] 宣传文章', null], ['document', '[评论文章] 评论文章', null], ['new', '新建 / 导入衍生稿件…', null], ['manage', '管理全部衍生稿件（2）', null]]), 'multi-switcher-words', multiSwitches);
    at('multi-documents-ordinary-blank');
    const primaryBefore = await renderer.evaluate(`window.ai7.getBookOverview({bookId:${JSON.stringify(writingBookId)},historyCursor:null}).then(page=>JSON.stringify(page.manuscriptAnchor))`);
    // 空白新建 under the 稿件题目 offered for the type: the Book's title and the type, numbered after the one already made.
    await openDerivativePanel(renderer, { typeId: 'promotion-article', mode: 'blank' }, 'multi-blank');
    const offeredTitle = Array.from(`《${WRITING_TITLE}》宣传文章 2`).slice(0, 80).join('');
    await assertRenderer(renderer, `document.querySelector('.derivative-create-form [data-document-field="title"]')?.value === ${JSON.stringify(offeredTitle)}`, 'multi-blank-title-offered');
    await clickSelector(renderer, '.derivative-create-form [data-document-action="create-derivative"]', 'multi-blank');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-document-type-id="promotion-article"] .document-title-heading')?.textContent===${JSON.stringify(offeredTitle)} && document.querySelector('.manuscript-switcher-bar [data-manuscript-switch="document"][aria-current="page"]')?.textContent===${JSON.stringify(`[宣传文章] ${offeredTitle}`)}`, 'multi-blank-open', 120_000);
    // Ordinary mode (Issue #1405): the document's column lists its saved versions — no seven phases, nothing of 交付 — and its 批注栏 is there.
    await assertRenderer(renderer, `(() => { const lens = document.querySelector('aside.document-lens'); return lens !== null && lens.querySelector('li.document-phase, section.document-workflow') === null && !(lens.textContent ?? '').includes('交付') && lens.querySelectorAll('ol.document-version-list > li').length === 1 && document.querySelector('[data-edge-entry="comments"]') !== null; })()`, 'multi-ordinary-lens');
    at('multi-documents-ordinary-rename');
    // 重命名 on the document's own title: Enter saves, the editor stays the same one, its text untouched.
    await assertRenderer(renderer, `(() => { window.__j07.renameEditor = document.querySelector('[data-testid="manuscript-editor"]'); return window.__j07.renameEditor instanceof HTMLElement; })()`, 'multi-rename-hold-editor');
    // The name row as the editor reads it at this window (stage-4/5 R2), from the engine's own geometry: the type, the title — whole, or a
    // readable part and then an ellipsis — and 重命名 stand on one line inside the window, 重命名's words on one line, the info line uncut.
    const titleRow = await renderer.evaluate(`(() => {
      const row = document.querySelector('.editor-toolbar .document-title-row');
      const heading = row?.querySelector('.document-title-heading'), rename = row?.querySelector('[data-document-action="rename"]'), badge = row?.querySelector('.document-type-badge');
      if (!(heading instanceof HTMLElement) || !(rename instanceof HTMLElement) || !(badge instanceof HTMLElement)) return null;
      const h = heading.getBoundingClientRect(), r = rename.getBoundingClientRect(), b = badge.getBoundingClientRect(), style = getComputedStyle(heading);
      const words = document.createRange(); words.selectNodeContents(rename);
      return {
        window: [innerWidth, innerHeight], title: heading.textContent, badge: [b.left, b.top, b.right, b.bottom], heading: [h.left, h.top, h.right, h.bottom], rename: [r.left, r.top, r.right, r.bottom],
        whole: h.width > 0 && heading.scrollWidth <= heading.clientWidth,
        readablePart: style.textOverflow === 'ellipsis' && h.width >= 8 * parseFloat(style.fontSize),
        renameLines: new Set(Array.from(words.getClientRects(), (line) => Math.round(line.top))).size,
        oneLine: b.right <= h.left + 1 && h.right <= r.left + 1 && [b, r].every((box) => box.top < h.bottom && box.bottom > h.top),
        inWindow: b.left >= 0 && r.right <= innerWidth && Math.min(b.top, h.top, r.top) >= 0 && Math.max(b.bottom, h.bottom, r.bottom) <= innerHeight,
        info: Array.from(document.querySelectorAll('.editor-toolbar .editor-meta > :is(.editor-revision, .editor-word-count)'), (node) => [node.textContent, node.getBoundingClientRect().width > 0 && node.scrollWidth <= node.clientWidth]),
      };
    })()`);
    console.log(`J07_TITLE_ROW/${JSON.stringify(titleRow)}`);
    requireJourney(titleRow !== null && titleRow.title === offeredTitle && (titleRow.whole || titleRow.readablePart) && titleRow.renameLines === 1 && titleRow.oneLine && titleRow.inWindow &&
      titleRow.info.length === 2 && titleRow.info.every(([, uncut]) => uncut), 'multi-title-row-readable', titleRow);
    await pressReachable({ renderer, waitFor, assertRenderer }, '.editor-toolbar [data-document-action="rename"]', 'multi-rename-open');
    await waitFor(renderer, `document.activeElement === document.querySelector('.editor-toolbar .document-title-input')`, 'multi-rename-input');
    await fill(renderer, '.editor-toolbar .document-title-input', '另一篇宣传文章', 'multi-rename-title');
    await assertRenderer(renderer, `(() => { const input = document.querySelector('.editor-toolbar .document-title-input'); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`, 'multi-rename-enter');
    await waitFor(renderer, `document.querySelector('.editor-toolbar .document-title-heading')?.textContent==='另一篇宣传文章' && document.querySelector('.editor-toolbar .document-title-input')===null && document.querySelector('.manuscript-switcher-bar [data-manuscript-switch="document"][aria-current="page"]')?.textContent==='[宣传文章] 另一篇宣传文章' && document.querySelector('[data-testid="manuscript-editor"]')===window.__j07.renameEditor`, 'multi-renamed');
    at('multi-documents-ordinary-import');
    // 导入文件 with no title written: the document is named after the file.
    await openDerivativePanel(renderer, { typeId: 'promotion-article', mode: 'import' }, 'multi-import');
    await clickSelector(renderer, '.derivative-create-form [data-document-action="create-derivative"]', 'multi-import');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-document-type-id="promotion-article"] .document-title-heading')?.textContent===${JSON.stringify(WRITING_LIBRARY_TITLE)}`, 'multi-import-open', 120_000);
    await waitFor(renderer, `document.querySelectorAll('.manuscript-switcher-bar [data-manuscript-switch="document"]').length === 3 && document.querySelector('[data-manuscript-switch="manage"]')?.textContent === '管理全部衍生稿件（4）'`, 'multi-four-listed');
    at('multi-documents-ordinary-identities');
    await assertRenderer(renderer, `window.ai7.inspectProductionDocuments().then(page=>{const type=page.types.find(type=>type.typeId==='promotion-article');return type.documents.length===3&&new Set(type.documents.map(doc=>doc.documentId)).size===3&&type.document.documentId===type.documents[0].documentId&&type.documents.every(doc=>doc.versions.length===1);})`, 'multi-independent-identities');
    const primaryAfter = await renderer.evaluate(`window.ai7.getBookOverview({bookId:${JSON.stringify(writingBookId)},historyCursor:null}).then(page=>JSON.stringify(page.manuscriptAnchor))`);
    requireJourney(primaryBefore===primaryAfter, 'multi-primary-unchanged');
    at('multi-documents-ordinary-package');
    // Ordinary 交付物 (Issue #1405): no document cards, Delivery Records or 维护事项 — a pointer to 稿件 — and 图书交付包 holds a
    // ticked derivative document at a saved version with no delivery recorded.
    await openDeliverables(renderer, 'multi-package');
    await waitFor(renderer, `document.querySelectorAll('.deliverables-package .package-document-choices > li').length === 4`, 'multi-package-choices');
    await assertRenderer(renderer, `document.querySelector('[data-screen="book-deliverables"] section.deliverables-documents') === null && document.querySelector('[data-deliverables-action="open-derivatives"]')?.textContent === '前往衍生稿件' && document.querySelector('.maintenance-cases, [data-maintenance-action]') === null && document.querySelector('.package-condition-list li[data-condition-key="document"]') === null`, 'multi-package-ordinary');
    const renamedId = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then(page=>page.types.find(type=>type.typeId==='promotion-article').documents.find(doc=>doc.title==='另一篇宣传文章')?.documentId ?? null)`);
    requireJourney(UUID_PATTERN.test(renamedId ?? ''), 'multi-package-renamed-id', renamedId);
    // Every derivative with a saved version is ticked by default (Issue #1639): the control's real state says so before anything is
    // pressed, the package lists the document as held, and the editor's own presses untick and tick it again.
    const renamedBox = `.package-document-choices > li[data-document-id=${JSON.stringify(renamedId)}] input[type="checkbox"]`;
    const renamedHeld = `Array.from(document.querySelectorAll('.deliverables-package ul.package-included > li'), (item) => item.textContent).includes('宣传文章 · 《另一篇宣传文章》 · 版本 1')`;
    const renamedState = (checked) => `(() => { const box = document.querySelector(${JSON.stringify(renamedBox)}); return box instanceof HTMLInputElement && !box.disabled && box.checked === ${checked} && ${renamedHeld} === ${checked}; })()`;
    await waitFor(renderer, renamedState(true), 'multi-package-default-ticked');
    await assertRenderer(renderer, `Array.from(document.querySelectorAll('.package-document-choices > li input[type="checkbox"]'), (box) => box.checked).every((checked) => checked === true)`, 'multi-package-every-document-ticked');
    await pointerClick(renderer, waitFor, renamedBox, 'multi-package-untick');
    await waitFor(renderer, renamedState(false), 'multi-package-unticked');
    await pointerClick(renderer, waitFor, renamedBox, 'multi-package-retick');
    await waitFor(renderer, renamedState(true), 'multi-package-included');
    const deliveriesAfter = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then(page=>page.types.flatMap(type=>type.documents).reduce((total, doc)=>total+doc.deliveries.length, 0))`);
    requireJourney(deliveriesAfter === 0, 'multi-package-no-delivery', deliveriesAfter);

    at('derivatives-management');
    // Issue #1551: 衍生稿件's management page makes a document through 稿件's own four-mode form, renames a title in
    // place, and asks about deleting a category in an app strip that names it and how many documents it holds. Every
    // press and every text entry below is a pointer or a key event; nothing about the page is set from script.
    await openManuscript(renderer, 'management-manuscript');
    const managementPage = '[data-screen="book-derivatives"]';
    const managementForm = `${managementPage} .derivative-create-form`;
    const openManagement = async (name) => {
      await waitFor(renderer, `document.querySelector('.editor-toolbar [data-manuscript-switch="manage"]:not(:disabled)') !== null`, `${name}-switcher`, 60_000);
      await pointerClick(renderer, waitFor, '[data-derivative-menu]', `${name}-menu`);
      await pointerClick(renderer, waitFor, '.editor-toolbar [data-manuscript-switch="manage"]', `${name}-open`);
      await waitFor(renderer, `document.querySelector(${JSON.stringify(`${managementPage} [data-derivative-action="new"]`)}) !== null`, `${name}-ready`, 60_000);
    };
    const openCreateForm = async (name) => {
      await pointerClick(renderer, waitFor, `${managementPage} [data-derivative-action="new"]`, `${name}-new`);
      await waitFor(renderer, `document.querySelector(${JSON.stringify(`${managementForm} [data-document-field="title"]`)}) !== null`, `${name}-form`, 60_000);
    };
    /** The type is chosen from the select's own control by pointer, then read back before anything else is pressed. */
    const chooseCreateType = async (value, name) => {
      const select = `${managementForm} select[data-document-field="type"]`;
      const index = await renderer.evaluate(`Array.from(document.querySelector(${JSON.stringify(select)})?.options ?? []).findIndex((option) => option.value === ${JSON.stringify(value)})`);
      requireJourney(Number.isSafeInteger(index) && index >= 0, `${name}-type-offered`, index);
      await pointerClick(renderer, waitFor, `${select} + .ui-select-trigger`, `${name}-type-open`);
      await pointerClick(renderer, waitFor, `${select} ~ .ui-select-popover .ui-select-option[data-index="${index}"]`, `${name}-type-choice`);
      await waitFor(renderer, `document.querySelector(${JSON.stringify(select)})?.value === ${JSON.stringify(value)}`, `${name}-type`, 30_000);
    };
    /** One of the form's four ways, pressed on its own radio; the form stays until a way is chosen. */
    const chooseCreateMode = async (mode, name) => {
      const radio = `${managementForm} .derivative-modes input[value="${mode}"]`;
      // 空白新建 is what the form opens on: nothing is pressed for it, and it is read.
      if (mode === 'blank') {
        await assertRenderer(renderer, `document.querySelector(${JSON.stringify(radio)})?.checked === true`, `${name}-mode-default`);
        return;
      }
      await pointerClick(renderer, waitFor, radio, `${name}-mode`);
      if (mode === 'writing') return;
      await waitFor(renderer, `document.querySelector(${JSON.stringify(radio)})?.checked === true`, `${name}-mode-chosen`, 30_000);
    };
    /** Text written into one field as a hand writes it: the field is pressed, its text selected, then typed. */
    const typeInto = async (selector, text, name) => {
      await pointerClick(renderer, waitFor, selector, `${name}-field`);
      const selectAll = { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 };
      await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...selectAll, commands: ['selectAll'] });
      await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...selectAll });
      await renderer.send('Input.insertText', { text });
      await waitFor(renderer, `document.querySelector(${JSON.stringify(selector)})?.value === ${JSON.stringify(text)}`, `${name}-text`, 30_000);
    };
    const confirmCreate = async (name) => {
      await pointerClick(renderer, waitFor, `${managementForm} [data-document-action="create-derivative"]`, `${name}-confirm`);
    };
    const pressEscape = async () => {
      await renderer.send('Input.dispatchKeyEvent', { type: 'keyDown', ...KEYS.Escape });
      await renderer.send('Input.dispatchKeyEvent', { type: 'keyUp', ...KEYS.Escape });
    };
    /** Two presses on one point, the way a hand opens a title for editing. */
    const doubleClick = async (selector, name) => {
      await renderer.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})`);
      const point = await settledPoint(renderer, waitFor, controlCentre(selector), `${name}-point-settled`);
      for (const clickCount of [1, 2]) {
        await renderer.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount });
        await renderer.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount });
      }
      await waitFor(renderer, `document.activeElement === document.querySelector('.derivatives-item-title-input')`, `${name}-input`, 30_000);
    };
    await openManagement('management-page');
    await openCreateForm('management-form');
    await assertRenderer(renderer, `(() => { const form=document.querySelector(${JSON.stringify(managementForm)}); if(!(form instanceof HTMLFormElement)) return false; if(form.querySelector('[data-document-field]')?.dataset.documentField!=='title') return false; return Array.from(form.querySelectorAll('.derivative-modes input'),(radio)=>radio.value).join('|')==='blank|writing|source|import'; })()`, 'management-one-create-form');
    at('derivatives-management-blank');
    const managementBlankTitle = `《${WRITING_TITLE}》管理页稿`;
    await chooseCreateType('promotion-article', 'management-blank');
    await chooseCreateMode('blank', 'management-blank');
    await typeInto(`${managementForm} [data-document-field="title"]`, managementBlankTitle, 'management-blank-title');
    await confirmCreate('management-blank');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-document-type-id="promotion-article"] .document-title-heading')?.textContent===${JSON.stringify(managementBlankTitle)}`, 'management-blank-open', 120_000);
    const managementBlankId = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then(page=>page.types.find(type=>type.typeId==='promotion-article').documents.find(doc=>doc.title===${JSON.stringify(managementBlankTitle)})?.documentId ?? null)`);
    requireJourney(UUID_PATTERN.test(managementBlankId ?? ''), 'management-blank-id', managementBlankId);
    at('derivatives-management-rename');
    // 改名 makes the row's own 稿件题目 editable: Enter saves, leaving the field saves, Escape leaves it alone, and a
    // double-click starts the same edit.
    await openManagement('management-rename');
    const renamedRow = `${managementPage} [data-derivative-document=${JSON.stringify(managementBlankId)}]`;
    const renamedTitle = `${managementBlankTitle} 改名`;
    await pointerClick(renderer, waitFor, `${renamedRow} [data-derivative-action="rename"]`, 'management-rename-open');
    await waitFor(renderer, `document.activeElement === document.querySelector('.derivatives-item-title-input') && document.querySelector('.derivatives-item-title-input').value === ${JSON.stringify(managementBlankTitle)}`, 'management-rename-input');
    await renderer.send('Input.insertText', { text: renamedTitle });
    await pressEnter(renderer);
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${renamedRow} .derivatives-item-title-text`)})?.textContent === ${JSON.stringify(renamedTitle)}`, 'management-renamed', 60_000);
    await assertRenderer(renderer, `window.ai7.inspectProductionDocuments().then(page=>page.types.flatMap(type=>type.documents).find(doc=>doc.documentId===${JSON.stringify(managementBlankId)})?.title===${JSON.stringify(renamedTitle)})`, 'management-renamed-recorded');
    await doubleClick(`${renamedRow} .derivatives-item-title-text`, 'management-rename-double');
    await renderer.send('Input.insertText', { text: `${renamedTitle} 不要` });
    await pressEscape();
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${renamedRow} .derivatives-item-title-text`)})?.textContent === ${JSON.stringify(renamedTitle)} && document.activeElement?.textContent === '改名'`, 'management-rename-escaped', 30_000);
    const blurredTitle = `${renamedTitle} 2`;
    await pointerClick(renderer, waitFor, `${renamedRow} [data-derivative-action="rename"]`, 'management-rename-again');
    await renderer.send('Input.insertText', { text: blurredTitle });
    await pointerClick(renderer, waitFor, `${managementPage} .derivatives-filters input[type="search"]`, 'management-rename-blur');
    await waitFor(renderer, `window.ai7.inspectProductionDocuments().then(page=>page.types.flatMap(type=>type.documents).find(doc=>doc.documentId===${JSON.stringify(managementBlankId)})?.title===${JSON.stringify(blurredTitle)})`, 'management-renamed-on-blur', 60_000);
    at('derivatives-management-import');
    // 导入文件 in the same form: the file names the document unless the editor wrote a title. The launch's scripted picker
    // answers once and the stage 'multi-import' used it; the Book also holds that stage's file as a source version already,
    // and reusing one needs an explicit choice. So a file of this stage's own is written and the product is launched again
    // with it as the answer, and the Book is opened from the landing screen; the stage then starts on 稿件.
    const managementImportPath = resolve(runRoot, MANAGEMENT_IMPORT_FILE);
    await writeFile(managementImportPath, MANAGEMENT_IMPORT_TEXT, 'utf8');
    await close();
    renderer = await launch({ picker: managementImportPath, adapter: WRITING_FIXTURE });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"] button[data-book-id=${JSON.stringify(writingBookId)}]')`, 'management-product-ready');
    await pointerClick(renderer, waitFor, `[data-screen="landing"] button[data-book-id=${JSON.stringify(writingBookId)}]`, 'management-book-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id=${JSON.stringify(writingBookId)}] [data-testid="manuscript-editor"] > [data-block-id]')`, 'management-book-ready', 120_000);
    await openManagement('management-import');
    await openCreateForm('management-import');
    await chooseCreateType('promotion-article', 'management-import');
    await chooseCreateMode('import', 'management-import');
    await confirmCreate('management-import');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-document-type-id="promotion-article"] .document-title-heading')?.textContent===${JSON.stringify(MANAGEMENT_IMPORT_TITLE)}`, 'management-import-open', 120_000);
    at('derivatives-management-source');
    // 从来源材料创建 begins with the Book's first source chosen; the document opens at its first paragraph.
    await openManagement('management-source');
    await openCreateForm('management-source');
    await chooseCreateType('promotion-article', 'management-source');
    await chooseCreateMode('source', 'management-source');
    await waitFor(renderer, `(() => { const radios=Array.from(document.querySelectorAll(${JSON.stringify(`${managementForm} input[name="derivative-source"]`)})); return radios.length>0 && radios[0].checked; })()`, 'management-source-chosen');
    await confirmCreate('management-source');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-document-type-id="promotion-article"] [data-testid="manuscript-editor"] > [data-block-id]') !== null`, 'management-source-open', 120_000);
    at('derivatives-management-writing');
    // AI 写作生成 opens the one writing sheet here with the title and type carried; its draft becomes the document.
    await openManagement('management-writing');
    await openCreateForm('management-writing');
    await chooseCreateType('promotion-article', 'management-writing');
    await chooseCreateMode('writing', 'management-writing');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${managementPage} .writing-task-sheet`)})?.open === true`, 'management-writing-sheet', 60_000);
    // 0.7.9 wording follow-up (#1616): in ordinary mode the sheet says what a ticked 资料库 item is read as in the editor's words.
    await waitFor(renderer, `(() => { const line=document.querySelector(${JSON.stringify(`${managementPage} .writing-task-sheet .writing-materials-statement`)});
      return document.documentElement.dataset.technicalLayerVisible==='false' && line instanceof HTMLElement && line.getClientRects().length>0 &&
        line.innerText.trim().startsWith('勾选的资料列进这次计划的「允许参考」，按任务开始时的资料内容读取：') && !line.innerText.includes('索引版本'); })()`, 'management-writing-materials-words', 60_000);
    const managementWritingTitle = await renderer.evaluate(`document.querySelector(${JSON.stringify(`${managementPage} .writing-task-sheet [data-document-field="title"]`)})?.value ?? null`);
    requireJourney(typeof managementWritingTitle === 'string' && managementWritingTitle.length > 0, 'management-writing-title', managementWritingTitle);
    await typeInto(`${managementPage} .writing-task [data-writing-field="audience"]`, WRITING_REQUEST.audience, 'management-writing-audience');
    await typeInto(`${managementPage} .writing-task [data-writing-field="channel"]`, WRITING_REQUEST.channel, 'management-writing-channel');
    // The sheet carries the launch bar itself (0.7.3), so its start is the one press. The plan is not opened: a draft the editor
    // began here opens by itself once written, and only a plan they looked at first leaves it waiting (J-07's writing-library stages).
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${managementPage} .writing-task [data-writing-action="start"]`)})?.disabled===false`, 'management-writing-start-ready');
    await pointerClick(renderer, waitFor, `${managementPage} .writing-task [data-writing-action="start"]`, 'management-writing-start');
    // The page is the ordinary one, so the heading is the document's title alone (the 版本 suffix is the technical layer's).
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"][data-document-type-id="promotion-article"] .document-title-heading')?.textContent === ${JSON.stringify(managementWritingTitle)}`, 'management-writing-open', 120_000);
    await assertRenderer(renderer, `window.ai7.inspectProductionDocuments().then(page=>page.types.find(type=>type.typeId==='promotion-article').documents.some(doc=>doc.title===${JSON.stringify(managementWritingTitle)} && doc.origin.drafted===true))`, 'management-writing-drafted');
    // The started task's drawer is open beside the draft; the editor closes it with its own control before using the page's menus.
    await waitFor(renderer, `document.body.dataset.taskDrawer === 'open'`, 'management-writing-drawer-open');
    await clickSelector(renderer, '#task-drawer [data-task-drawer-control="close"]', 'management-writing-drawer-close');
    await waitFor(renderer, `document.body.dataset.taskDrawer !== 'open' && document.body.getAnimations().length === 0`, 'management-writing-drawer-closed');
    at('derivatives-management-menus');
    // 导出 ▾ and ⋯ on a row: both open on a press, hold their entries inside the window at both sizes, and 设为定稿
    // turns the entry into 取消定稿.
    await openManagement('management-menus');
    const menusRow = `${managementPage} [data-derivative-document=${JSON.stringify(managementBlankId)}]`;
    const menusPill = `document.querySelector(${JSON.stringify(`${menusRow} .status-pill`)})?.textContent`;
    /**
     * A row menu opened by its button holds its panel inside the content area: right of the sidebar's real right edge, inside the
     * window's right and bottom edges, and clear of the button that opened it. The panel is read once its opening animation has
     * ended (and its placement is applied), never after a fixed sleep; every bound is the window's or the sidebar's own.
     */
    const assertRowMenuInside = async (menu, name) => {
      const summarySelector = `${menusRow} [data-derivative-row-menu="${menu}"]`;
      const panelSelector = `${menusRow} [data-derivative-row-menu-body="${menu}"]`;
      await waitFor(renderer, `(() => { const summary=document.querySelector(${JSON.stringify(summarySelector)}); const panel=document.querySelector(${JSON.stringify(panelSelector)}); return summary?.parentElement?.open===true && panel instanceof HTMLElement && getComputedStyle(panel).position==='fixed' && panel.getAnimations().length===0; })()`, `${name}-settled`, 30_000);
      await assertRenderer(renderer, `(() => { const summary=document.querySelector(${JSON.stringify(summarySelector)}); const panel=document.querySelector(${JSON.stringify(panelSelector)}); const sidebar=document.querySelector('#app-sidebar'); if(!(summary instanceof HTMLElement && panel instanceof HTMLElement && sidebar instanceof HTMLElement)) return false; const box=panel.getBoundingClientRect(), button=summary.getBoundingClientRect(), edge=sidebar.getBoundingClientRect().right; const clear=box.bottom<=button.top || box.top>=button.bottom || box.right<=button.left || box.left>=button.right; return box.width>0 && box.height>0 && edge>0 && box.left>=edge && box.right<=innerWidth && box.top>=0 && box.bottom<=innerHeight && clear; })()`, `${name}-inside`);
    };
    // The window's own size first: the page is standing here before any size is emulated.
    for (const menu of ['export', 'more']) {
      await pointerClick(renderer, waitFor, `${menusRow} [data-derivative-row-menu="${menu}"]`, `management-${menu}-own`);
      await assertRowMenuInside(menu, `management-${menu}-own`);
      await pointerClick(renderer, waitFor, `${menusRow} [data-derivative-row-menu="${menu}"]`, `management-${menu}-own-close`);
      await waitFor(renderer, `document.querySelector(${JSON.stringify(`${menusRow} [data-derivative-row-menu="${menu}"]`)})?.parentElement?.open === false`, `management-${menu}-own-closed`, 30_000);
    }
    try {
      for (const [width, height] of [[1280, 800], [1008, 681]]) {
        await renderer.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await pointerClick(renderer, waitFor, `${menusRow} [data-derivative-row-menu="export"]`, `management-export-${width}`);
        await assertRowMenuInside('export', `management-export-${width}`);
        await assertRenderer(renderer, `Array.from(document.querySelector(${JSON.stringify(`${menusRow} [data-derivative-row-menu-body="export"]`)}).querySelectorAll('button'), (button)=>button.textContent).join('|')==='导出 DOCX|导出 MD'`, `management-export-entries-${width}`);
        await pointerClick(renderer, waitFor, `${menusRow} [data-derivative-row-menu="export"]`, `management-export-close-${width}`);
        await waitFor(renderer, `document.querySelector(${JSON.stringify(`${menusRow} [data-derivative-row-menu="export"]`)})?.parentElement?.open === false`, `management-export-closed-${width}`, 30_000);
        await pointerClick(renderer, waitFor, `${menusRow} [data-derivative-row-menu="more"]`, `management-more-${width}`);
        await assertRowMenuInside('more', `management-more-${width}`);
        await pointerClick(renderer, waitFor, `${menusRow} [data-derivative-action="finalize"]`, `management-finalize-${width}`);
        await waitFor(renderer, `${menusPill} === '已定稿'`, `management-finalized-${width}`, 60_000);
        await pointerClick(renderer, waitFor, `${menusRow} [data-derivative-row-menu="more"]`, `management-more-again-${width}`);
        await assertRenderer(renderer, `(() => { const panel=document.querySelector(${JSON.stringify(`${menusRow} [data-derivative-row-menu-body="more"]`)}); return Array.from(panel?.querySelectorAll('button') ?? [], (button)=>button.textContent).includes('取消定稿'); })()`, `management-unfinalize-entry-${width}`);
        await pointerClick(renderer, waitFor, `${menusRow} [data-derivative-action="unfinalize"]`, `management-unfinalize-${width}`);
        await waitFor(renderer, `${menusPill} === '草稿'`, `management-unfinalized-${width}`, 60_000);
        // The create form fills this window too: its own confirm stays inside it, and the section closes again.
        await pointerClick(renderer, waitFor, `${managementPage} [data-derivative-action="new"]`, `management-form-${width}`);
        await waitFor(renderer, `(() => { const form=document.querySelector(${JSON.stringify(managementForm)}); const confirm=form?.querySelector('[data-document-action="create-derivative"]'); if(!(form instanceof HTMLFormElement)||!(confirm instanceof HTMLElement)) return false; const box=form.getBoundingClientRect(), button=confirm.getBoundingClientRect(); return box.width>0 && box.left>=0 && box.right<=innerWidth && button.left>=0 && button.right<=innerWidth; })()`, `management-form-visible-${width}`, 30_000);
        await pointerClick(renderer, waitFor, `${managementPage} [data-derivative-action="new"]`, `management-form-close-${width}`);
        await waitFor(renderer, `document.querySelector(${JSON.stringify(managementForm)}) === null`, `management-form-closed-${width}`, 30_000);
      }
    } finally { await renderer.send('Emulation.clearDeviceMetricsOverride'); }
    at('derivatives-management-category');
    // 删除类别 asks in an app strip that names the category and how many documents it holds; 确认删除 on a category still in
    // use is refused by the service and the refusal is said in the strip, and 取消 returns to the row it was asked from.
    // The menus stage leaves the management page showing, so this stage starts on it.
    await pointerClick(renderer, waitFor, `${managementPage} [data-derivative-action="categories"]`, 'management-category-open');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${managementPage} [data-derivative-type="promotion-article"]`)}) !== null`, 'management-category-rows');
    const promotionCount = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then(page=>page.types.find(type=>type.typeId==='promotion-article')?.documents.length ?? -1)`);
    requireJourney(Number.isSafeInteger(promotionCount) && promotionCount > 0, 'management-category-count', promotionCount);
    await pointerClick(renderer, waitFor, `${managementPage} [data-derivative-type="promotion-article"] [data-derivative-action="delete-type"]`, 'management-category-ask');
    await assertRenderer(renderer, `(() => { const strip=document.querySelector(${JSON.stringify(`${managementPage} .derivatives-confirm`)}); return strip instanceof HTMLElement && strip.textContent.includes('宣传文章') && strip.textContent.includes(${JSON.stringify(`${promotionCount} 篇衍生稿件`)}); })()`, 'management-category-strip');
    await pointerClick(renderer, waitFor, `${managementPage} .derivatives-confirm [data-derivative-confirm="yes"]`, 'management-category-refuse');
    await waitFor(renderer, `(() => { const strip=document.querySelector(${JSON.stringify(`${managementPage} .derivatives-confirm`)}); const problem=strip?.querySelector('.derivatives-confirm-problem'); return strip instanceof HTMLElement && problem instanceof HTMLElement && (problem.textContent ?? '').trim().length > 0 && strip.textContent.includes('宣传文章'); })()`, 'management-category-refusal', 60_000);
    // The refusal is said once, in the strip the editor is looking at: the bottom bar does not repeat it.
    await assertRenderer(renderer, `(() => { const problem=document.querySelector(${JSON.stringify(`${managementPage} .derivatives-confirm-problem`)})?.textContent?.trim() ?? ''; const bar=document.querySelector('#persistence-status'); return problem.length > 0 && bar instanceof HTMLElement && !(bar.textContent ?? '').includes(problem); })()`, 'management-category-refusal-once');
    await assertRenderer(renderer, `window.ai7.inspectProductionDocuments().then(page=>page.types.some(type=>type.typeId==='promotion-article' && type.documents.length === ${promotionCount}))`, 'management-category-kept');
    await pointerClick(renderer, waitFor, `${managementPage} .derivatives-confirm [data-derivative-confirm="no"]`, 'management-category-cancel');
    await assertRenderer(renderer, `document.querySelector(${JSON.stringify(`${managementPage} .derivatives-confirm`)}) === null && document.activeElement?.textContent === '删除类别'`, 'management-category-cancelled');
    await typeInto(`${managementPage} .derivatives-category-editor [aria-label="新类别名称"]`, '校样', 'management-category-name');
    await pointerClick(renderer, waitFor, `${managementPage} .derivatives-category-editor [data-derivative-action="add-type"]`, 'management-category-add');
    await waitFor(renderer, `Array.from(document.querySelectorAll(${JSON.stringify(`${managementPage} [data-derivative-type] input`)}), (input)=>input.value).includes('校样')`, 'management-category-added', 60_000);
    const proofTypeId = await renderer.evaluate(`window.ai7.inspectProductionDocuments().then(page=>page.types.find(type=>type.label==='校样')?.typeId ?? null)`);
    requireJourney(typeof proofTypeId === 'string' && proofTypeId.length > 0, 'management-category-id', proofTypeId);
    const proofRow = `${managementPage} [data-derivative-type=${JSON.stringify(proofTypeId)}]`;
    await waitFor(renderer, `document.querySelector(${JSON.stringify(proofRow)}) !== null`, 'management-category-row');
    await pointerClick(renderer, waitFor, `${proofRow} [data-derivative-action="delete-type"]`, 'management-category-empty-ask');
    await assertRenderer(renderer, `(() => { const strip=document.querySelector(${JSON.stringify(`${managementPage} .derivatives-confirm`)}); return strip instanceof HTMLElement && strip.textContent.includes('校样'); })()`, 'management-category-empty-strip');
    await pointerClick(renderer, waitFor, `${managementPage} .derivatives-confirm [data-derivative-confirm="yes"]`, 'management-category-delete');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${managementPage} .derivatives-confirm`)}) === null && document.querySelector(${JSON.stringify(proofRow)}) === null`, 'management-category-deleted', 60_000);

    at('derivatives-drop');
    // Issue #1682 (N.10): a file dropped on 衍生稿件管理 asks what it is. Nothing is staged before an answer; 存为衍生稿件 opens the
    // same form in 导入文件 with the file named and the title taken from its name, and 创建并打开 reads that file without a picker.
    const dropIo = { renderer, waitFor, assertRenderer };
    const reopenManagement = async (name) => {
      await sidebarNavigate(dropIo.renderer, SIDEBAR.destination('library'), `${name}-library`);
      await pressReachable(dropIo, `[data-screen="landing"] button[data-book-id="${writingBookId}"]`, `${name}-book`);
      await waitFor(renderer, `document.querySelector('.editor-shell[data-book-id="${writingBookId}"] [data-testid="manuscript-editor"]')`, `${name}-editor`);
      await sidebarNavigate(dropIo.renderer, SIDEBAR.section('derivatives'), `${name}-management`);
    };
    // The page is where 删除类别 left it: 衍生稿件管理.
    const longDropPath = resolve(runRoot, 'public-sample-import-question-with-a-long-filename-that-wraps-across-the-question-heading.docx');
    await copyFile(SAMPLE1_PATH, longDropPath);
    await holdEarlierNotice(dropIo, 'drop-management');
    await dropFile(dropIo, longDropPath, managementPage, 'drop-management');
    await questionOffers(dropIo, ['update', 'derivative', 'cancel'], 'drop-management');
    await questionOutlastsNotice(dropIo, 'drop-management');
    await noImportDraft(dropIo, 'drop-management-unanswered');
    await answer(dropIo, 'cancel', 'drop-management');
    await waitFor(renderer, `document.querySelector('[data-import-question]') === null`, 'drop-management-closed');
    await noImportDraft(dropIo, 'drop-management-cancelled');
    await reopenManagement('drop-management-reopen');
    await waitFor(renderer, `document.querySelector('${managementPage} .derivatives-item')`, 'drop-management-ready');
    await dropFile(dropIo, SAMPLE1_PATH, managementPage, 'drop-management-again');
    await questionOffers(dropIo, ['update', 'derivative', 'cancel'], 'drop-management-again');
    await answer(dropIo, 'derivative', 'drop-management-again');
    await waitFor(renderer, `document.querySelector(${JSON.stringify(`${managementForm} [data-dropped-file]`)}) !== null`, 'drop-management-form', 60_000);
    await assertRenderer(renderer, `(() => { const form = document.querySelector(${JSON.stringify(managementForm)}); return form?.querySelector('[data-dropped-file]')?.textContent === '已选择文件：sample1.docx' && form.querySelector('.derivative-modes input[value="import"]')?.checked === true && form.querySelector('[data-document-field="title"]')?.value === 'sample1'; })()`, 'drop-management-form-names-file');
    await assertRenderer(renderer, reachable(`${managementForm} [data-document-action="create-derivative"]`), 'drop-management-confirm-in-window');
    await pressReachable(dropIo, `${managementForm} [data-document-action="create-derivative"]`, 'drop-management-confirm');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"] .document-title-heading')?.textContent === 'sample1'`, 'drop-management-open', 120_000);

    await noImportDraft(dropIo, 'drop-management-created');

    at('derivatives-drop-editor');
    // On a 衍生稿件 open in the editor the same question offers 更新稿件 and 存为衍生稿件; 取消 stages nothing.
    await dropFile(dropIo, SAMPLE1_PATH, '.editor-shell[data-manuscript-kind="derivative"]', 'drop-editor');
    await questionOffers(dropIo, ['update', 'derivative', 'cancel'], 'drop-editor');
    await noImportDraft(dropIo, 'drop-editor-unanswered');
    await answer(dropIo, 'cancel', 'drop-editor');
    await waitFor(renderer, `document.querySelector('[data-import-question]') === null`, 'drop-editor-closed');
    await noImportDraft(dropIo, 'drop-editor-cancelled');

    at('derivatives-drop-text');
    // A file that is not DOCX, on the editor and on the management page, is answered in words and nothing is staged. The file is one
    // word of text this Journey writes into its own run root.
    const dropTextPath = resolve(runRoot, 'drop-note.txt');
    await writeFile(dropTextPath, '稿', 'utf8');
    const notDocx = `document.querySelector('#persistence-status')?.textContent === '请拖入 DOCX 格式的文件。'`;
    await dropFile(dropIo, dropTextPath, '.editor-shell[data-manuscript-kind="derivative"]', 'drop-text-editor');
    await waitFor(renderer, notDocx, 'drop-text-editor-sentence');
    await assertRenderer(renderer, `document.querySelector('[data-import-question]') === null`, 'drop-text-editor-no-question');
    await noImportDraft(dropIo, 'drop-text-editor');
    await reopenManagement('drop-text-reopen');
    await waitFor(renderer, `document.querySelector('${managementPage} .derivatives-workspace')`, 'drop-text-management-ready');
    await dropFile(dropIo, dropTextPath, managementPage, 'drop-text-management');
    await waitFor(renderer, notDocx, 'drop-text-management-sentence');
    await assertRenderer(renderer, `document.querySelector('[data-import-question]') === null`, 'drop-text-management-no-question');
    await noImportDraft(dropIo, 'drop-text-management');

    at('scoped-ai-edit');
    // 就选中部分让 AI 修改… (Issue #1412) on the writing Book's exact sample1 manuscript, on a launch whose adapter answers from the
    // authored fixture: its paragraph's neighbour is locked first; the answer also rewrites an id it was never given and the
    // whole text, and only the selected sentence changes. Its applied card carries ✎ 已改 and is undone in one click.
    await close();
    renderer = await launch({ adapter: SCOPED_EDIT_FIXTURE });
    await waitFor(renderer, `document.documentElement.dataset.ai7ProductReady==='true' && document.querySelector('[data-screen="landing"] button[data-book-id=${JSON.stringify(writingBookId)}]')`, 'scoped-product-ready');
    await assertRenderer(renderer, PAGE_HELPERS, 'scoped-page-helpers');
    await assertRenderer(renderer, SCOPED_HELPERS, 'scoped-helpers');
    await clickSelector(renderer, `[data-screen="landing"] button[data-book-id=${JSON.stringify(writingBookId)}]`, 'scoped-book-open');
    // The Book opens where it was left — a derivative document, last time — so its manuscript is chosen in 稿件's switcher.
    await waitFor(renderer, `(() => { const shell=document.querySelector('.editor-shell[data-book-id=${JSON.stringify(writingBookId)}]'); if(shell?.dataset.manuscriptKind==='derivative'){ document.querySelector('.manuscript-switcher-bar [data-manuscript-switch="primary"]')?.click(); return false; } return shell?.querySelector('[data-testid="manuscript-editor"] > [data-block-id]') && document.documentElement.dataset.technicalLayerVisible==='false'; })()`, 'scoped-book-ready', 120_000);
    // The sentence is found as an editor finds it: 查找, Enter.
    await assertRenderer(renderer, `(() => { const nav=document.querySelector('[data-edge-entry="navigation"]'); if(nav.getAttribute('aria-expanded')!=='true') nav.click(); Array.from(document.querySelectorAll('.navigation-modes button')).find((button)=>button.textContent==='查找')?.click(); const input=document.querySelector('#manuscript-search'); input.value=${JSON.stringify(SCOPED_SENTENCE_START)}; input.dispatchEvent(new Event('input',{bubbles:true})); input.focus(); return document.activeElement===input; })()`, 'scoped-find');
    await pressEnter(renderer);
    await waitFor(renderer, `document.querySelector('.search-match-position')?.textContent.startsWith('1 /') && window.__j07Scoped.locate()`, 'scoped-sentence-found', 60_000);
    await assertRenderer(renderer, `(() => { const nav=document.querySelector('[data-edge-entry="navigation"]'); if(nav.getAttribute('aria-expanded')==='true') nav.click(); return window.__j07Scoped.locate(); })()`, 'scoped-navigation-closed');
    // 🔒 the next paragraph from the selection menu: it is drawn locked, and the request below does not change because of it.
    await selectScoped(renderer, `window.__j07Scoped.state.next, 0, 4`, 'scoped-lock-select');
    await assertRenderer(renderer, `window.__j07Scoped.rightClick()`, 'scoped-lock-menu');
    await waitFor(renderer, `window.__j07Scoped.menuSays(4)`, 'scoped-lock-menu-names-the-selection');
    await waitFor(renderer, `window.__j07Scoped.item('ai-lock-selection')?.disabled===false`, 'scoped-lock-item');
    await assertRenderer(renderer, `(() => { window.__j07Scoped.item('ai-lock-selection').click(); return true; })()`, 'scoped-lock');
    try {
      await waitFor(renderer, `window.__j07Scoped.block(window.__j07Scoped.state.next)?.dataset.aiLocked==='true' && window.__j07Scoped.block(window.__j07Scoped.state.next).querySelector('[data-ai-lock-block]') !== null`, 'scoped-next-locked');
    } catch (error) {
      // Content-free codes only: where the lock stopped, never a word of the page.
      const failed = await renderer.evaluate(`(async () => { const next=window.__j07Scoped.block(window.__j07Scoped.state.next); const status=document.querySelector('#persistence-status')?.textContent ?? ''; const toast=document.querySelector('[data-toast]')?.textContent ?? ''; const shell=document.querySelector('.editor-shell'); let direct='unread'; try { const locks=await window.ai7.inspectAiEditLocks({ manuscriptId: (await window.ai7.listPriorWork()).find((entry)=>entry.bookId===shell?.dataset.bookId)?.manuscriptId, branchId: (await window.ai7.listPriorWork()).find((entry)=>entry.bookId===shell?.dataset.bookId)?.branchId }); direct='locks-'+locks.blockIds.length+'-has-next-'+locks.blockIds.includes(window.__j07Scoped.state.next); } catch { direct='locks-read-failed'; } return ['next-'+(next===null?'gone':'present'), 'attr-'+(next?.dataset.aiLocked ?? 'none'), 'badges-'+(next?.querySelectorAll('[data-ai-lock-block]').length ?? 0), 'status-'+(status.includes('锁定没有保存')?'lock-failed':status.includes('锁定状态已经变化')?'stale':status.includes('已有新的写入')?'binding':status.length>0?'other':'empty'), 'toast-'+(toast.startsWith('已锁定')?'locked':toast.length>0?'other':'none'), 'menu-'+(document.querySelector('.editorial-mark-menu-layer [data-mark-menu]')?'open':'closed'), 'kind-'+(shell?.dataset.manuscriptKind ?? 'primary'), direct]; })()`).catch(() => ['probe-failed']);
      throw journeyCheckFailure('J-07', 'scoped-next-locked', { failed, cause: error });
    }
    await assertRenderer(renderer, `window.__j07Scoped.snapshot()`, 'scoped-snapshot');
    await selectScoped(renderer, `window.__j07Scoped.state.target, window.__j07Scoped.state.from, window.__j07Scoped.state.to`, 'scoped-edit-select');
    await assertRenderer(renderer, `window.__j07Scoped.rightClick()`, 'scoped-edit-menu');
    await waitFor(renderer, `window.__j07Scoped.menuSays(window.__j07Scoped.state.to - window.__j07Scoped.state.from)`, 'scoped-edit-menu-names-the-selection');
    await waitFor(renderer, `window.__j07Scoped.item('scoped-ai-edit')?.disabled===false`, 'scoped-edit-item');
    await assertRenderer(renderer, `(() => { window.__j07Scoped.item('scoped-ai-edit').click(); return true; })()`, 'scoped-edit-choose');
    await waitFor(renderer, `document.querySelector('[data-scoped-ai-edit="composer"] [data-scoped-ai-edit-scope="selected"]')?.checked===true`, 'scoped-edit-composer');
    await assertRenderer(renderer, `(() => { const field=document.querySelector('[data-scoped-ai-edit="instruction"]'); field.value=${JSON.stringify(SCOPED_EDIT_INSTRUCTION)}; field.dispatchEvent(new Event('input',{bubbles:true})); document.querySelector('[data-scoped-ai-edit="submit"]').click(); return true; })()`, 'scoped-edit-submit');
    await waitFor(renderer, `document.querySelector('[data-toast]')?.textContent.includes('已局部更新所选的 1 个段落')`, 'scoped-edit-applied', 120_000);
    await waitFor(renderer, `window.__j07Scoped.onlySentenceChanged(${JSON.stringify(SCOPED_EDIT_REPLACEMENT)})`, 'scoped-edit-only-the-sentence', 30_000);
    await assertRenderer(renderer, `(() => { const block=window.__j07Scoped.block(window.__j07Scoped.state.target); const badge=block?.querySelector('.editorial-mark-applied-badge[data-mark-source="ai7"]'); const mark=block?.querySelector('.editorial-mark-change-suggestion[data-mark-status="applied"][data-mark-source="ai7"]'); if(!badge||!mark)return false; window.__j07Scoped.mark=badge.dataset.appliedMarkId; badge.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0})); return window.__j07Scoped.block(window.__j07Scoped.state.next)?.dataset.aiLocked==='true'; })()`, 'scoped-edit-badge');
    try {
      await waitFor(renderer, `(() => { const card=document.querySelector('#manuscript-comments-pane [data-comment-card="'+window.__j07Scoped.mark+'"]'); return card?.className.includes('editorial-mark-card-active') && card.querySelector('.editorial-mark-footer')?.textContent.includes('AI 局部修改') && card.querySelector('[data-mark-action="reverse-revision"]')?.disabled===false; })()`, 'scoped-edit-card-forward');
    } catch (error) {
      // Content-free codes only: which part of the card's arrival is missing.
      const failed = await renderer.evaluate(`(() => { const pane=document.querySelector('#manuscript-comments-pane'); const card=pane?.querySelector('[data-comment-card="'+window.__j07Scoped.mark+'"]'); const source=card?.querySelector('.editorial-mark-footer')?.textContent ?? ''; const reverse=card?.querySelector('[data-mark-action="reverse-revision"]'); return ['pane-'+(pane?.hidden===false?'open':'closed'), 'cards-'+(pane?.querySelectorAll('[data-comment-card]').length ?? 0), 'card-'+(card?'present':'absent'), 'active-'+String(card?.className.includes('editorial-mark-card-active') ?? false), 'revalidating-'+(card?.dataset.revalidating ?? 'none'), 'source-'+(source.includes('AI 局部修改')?'scoped':source.includes('任务')?'task-other':source.length>0?'other':'empty'), 'reverse-'+(reverse===null||reverse===undefined?'absent':reverse.disabled?'disabled':'enabled'), 'floating-'+(document.querySelector('.editorial-mark-layer [data-mark-card]')?'open':'none')]; })()`).catch(() => ['probe-failed']);
      throw journeyCheckFailure('J-07', 'scoped-edit-card-forward', { failed, cause: error });
    }
    await assertRenderer(renderer, `(() => { document.querySelector('#manuscript-comments-pane [data-comment-card="'+window.__j07Scoped.mark+'"] [data-mark-action="reverse-revision"]').click(); return true; })()`, 'scoped-edit-undo');
    try {
      await waitFor(renderer, `window.__j07Scoped.unchanged()`, 'scoped-edit-undone', 30_000);
    } catch (error) {
      const failed = await renderer.evaluate(`(() => { const before=window.__j07Scoped.before; const after=Object.fromEntries(Array.from(document.querySelector('[data-testid="manuscript-editor"]')?.children ?? []).filter((node)=>node.dataset.blockId).map((node)=>[node.dataset.blockId,node.textContent])); const target=window.__j07Scoped.state.target; const shared=Object.keys(before).filter((id)=>id in after); const status=document.querySelector('#persistence-status')?.textContent ?? ''; const toast=document.querySelector('[data-toast]')?.textContent ?? ''; return ['target-'+(target in after?'present':'gone'), 'target-text-'+(after[target]===before[target]?'restored':'changed'), 'shared-'+shared.length+'-of-'+Object.keys(before).length, 'others-'+(shared.filter((id)=>id!==target).every((id)=>after[id]===before[id])?'same':'differ'), 'badge-'+(window.__j07Scoped.block(target)?.querySelector('.editorial-mark-applied-badge')?'present':'none'), 'status-'+(status.length>0?'set':'empty'), 'toast-'+(toast.startsWith('已撤销')?'undone':toast.length>0?'other':'none')]; })()`).catch(() => ['probe-failed']);
      throw journeyCheckFailure('J-07', 'scoped-edit-undone', { failed, cause: error });
    }
    await assertRenderer(renderer, `(() => { const badge=window.__j07Scoped.block(window.__j07Scoped.state.next)?.querySelector('[data-ai-lock-block]'); if(!badge)return false; badge.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0})); return true; })()`, 'scoped-unlock');
    await waitFor(renderer, `window.__j07Scoped.block(window.__j07Scoped.state.next)?.dataset.aiLocked===undefined`, 'scoped-unlocked', 30_000);

    at('scoped-ai-edit-derivative');
    // On a derivative document the same entries stand (Issue #1412): 就选中部分让 AI 修改… is offered, and its paragraph is locked
    // and unlocked from the menu and the 🔒 badge.
    await clickSelector(renderer, '[data-derivative-menu]', 'derivatives-menu-open');
    await clickSelector(renderer, '[data-manuscript-switch="manage"]', 'scoped-derivatives-manage');
    await waitFor(renderer, `document.querySelector('.derivatives-item') !== null`, 'scoped-derivatives-list');
    await fill(renderer, '.derivatives-filters input[type="search"]', WRITING_LIBRARY_TITLE, 'scoped-derivatives-search');
    await click(renderer, '打开编辑', 'scoped-derivative-open');
    await waitFor(renderer, `document.querySelector('.editor-shell[data-manuscript-kind="derivative"] [data-testid="manuscript-editor"] > p[data-block-id]') !== null && window.__j07Scoped.firstText() !== null`, 'scoped-derivative-ready', 120_000);
    await selectScoped(renderer, `window.__j07Scoped.firstText(), 0, 4`, 'scoped-derivative-select');
    await assertRenderer(renderer, `window.__j07Scoped.rightClick()`, 'scoped-derivative-menu');
    await waitFor(renderer, `window.__j07Scoped.menuSays(4)`, 'scoped-derivative-menu-names-the-selection');
    await waitFor(renderer, `window.__j07Scoped.item('scoped-ai-edit')?.disabled===false && window.__j07Scoped.item('ai-lock-selection')?.disabled===false`, 'scoped-derivative-entries');
    await assertRenderer(renderer, `(() => { window.__j07Scoped.derivative=window.__j07Scoped.firstText(); window.__j07Scoped.item('ai-lock-selection').click(); return true; })()`, 'scoped-derivative-lock');
    await waitFor(renderer, `window.__j07Scoped.block(window.__j07Scoped.derivative)?.dataset.aiLocked==='true'`, 'scoped-derivative-locked', 30_000);
    await assertRenderer(renderer, `(() => { const badge=window.__j07Scoped.block(window.__j07Scoped.derivative)?.querySelector('[data-ai-lock-block]'); if(!badge)return false; badge.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,button:0})); return true; })()`, 'scoped-derivative-unlock');
    await waitFor(renderer, `window.__j07Scoped.block(window.__j07Scoped.derivative)?.dataset.aiLocked===undefined`, 'scoped-derivative-unlocked', 30_000);

    at('zero-loopback-requests');
    requireJourney(loopback.healthy() && loopback.observedRequests() === 0, 'zero-loopback-requests');

    at('completion-browser-close');
    await close();
    await loopback.close();
    journeyCompleted = true;
  } finally {
    try {
      // Only a Journey that finished names its cleanup; one that failed keeps the stage it failed at.
      if (journeyCompleted) at('completion-cleanup');
      await cancellation.cleanup();
    } finally {
      cancellation.dispose();
    }
  }
}

await main().catch((error) => reportJourneyFailure('J-07', j07PackageExportFailureLocation(location, error), error));
