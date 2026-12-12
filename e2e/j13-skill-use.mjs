import { writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { SIDEBAR } from './controller.mjs';
import { pointerClick } from './dispatch-chooser.mjs';
import { launchReviewFromSheet } from './launch-review-sheet.mjs';

// Issue #1772 (K8b): the Skill K8a's stage installed, from its first use to its withdrawal, on one Book and one real review. The
// author, the model, the marks and the clauses below are the `j13-skill-install` preset's own synthetic answers; everything else is the
// product. They show that the version a review received can change what its card displays, and nothing about a better review.
const INTENT = '请加上标题层级的核对，细则写成一份参考文件。';
const MARKS = ['〔合成甲〕', '〔合成乙〕'];
const CLAUSES = { none: 'style-and-format/1', first: 'style-and-format/3', second: 'style-and-format/2' };
const KIND = 'editorial-review/style-and-format';
const talk = (name) => `.skill-library-conversation [data-skill-conversation-action="${name}"]`;

/**
 * One Run as this Journey's own store kept it, read and never written: Review Run → task → Run → attempt → unit requests, the sample
 * its result set holds, and the cards its cross-chapter findings became. Every join is by identity, so nothing is counted that another
 * Run or Book did.
 */
function readRun(databasePath, book, taskIntentId, reviewRunId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const runs = database.prepare('SELECT r.run_record_id id FROM analysis_run_records r JOIN analysis_task_intents t USING(task_intent_id) WHERE t.task_intent_id=? AND t.book_id=? AND t.kind=?').all(taskIntentId, book, KIND);
    if (runs.length !== 1) return null;
    const runId = String(runs[0].id);
    const parsed = (sql, ...values) => database.prepare(sql).all(...values).map((row) => JSON.parse(String(row.json)));
    const units = parsed('SELECT s.canonical_json json FROM analysis_harness_spans s JOIN analysis_execution_attempts a USING(attempt_id) WHERE a.run_record_id=? ORDER BY s.ordinal', runId);
    const [outcome] = parsed('SELECT canonical_json json FROM analysis_task_outcomes WHERE run_record_id=?', runId);
    const [revision] = parsed('SELECT canonical_json json FROM analysis_result_set_revisions WHERE revision_id=?', outcome?.resultSetRevisionId ?? '');
    const [state] = database.prepare('SELECT state FROM analysis_run_states WHERE run_record_id=? ORDER BY sequence DESC LIMIT 1').all(runId);
    const crossed = (revision?.findings ?? []).filter(({ crossChapter }) => crossChapter !== undefined).map(({ findingId }) =>
      ({ source: findingId, cards: database.prepare('SELECT finding_id id FROM review_findings WHERE review_run_id=? AND kind_ref=?').all(reviewRunId, findingId).map(({ id }) => String(id)) }));
    return { runId, units, crossed, state: state?.state, classification: outcome?.classification, accounted: outcome?.report?.units, reasons: (revision?.assuranceSample?.dispositions ?? []).map(({ reason }) => reason) };
  } finally { database.close(); }
}

/** When one version was allowed, or a Skill was stopped, as the append-only use record holds it. */
function readUse(databasePath, skillId) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try { return database.prepare('SELECT action, revision_id revisionId, sequence, recorded_at recordedAt FROM imported_skill_execution_events WHERE skill_id=? ORDER BY sequence').all(skillId); } finally { database.close(); }
}

/** Continue the skill stage after the GitHub installation, whose ordinary launch is still open with the Skill withdrawn. */
export async function exerciseSkillUse({ window, skillId, revisionId: first, restart, openSkillLibrary, openReview, toLibrary, waitFor, requireJourney, member, targetBook, localSkill, holdPath, databasePath }) {
  const click = (selector, name) => pointerClick(window, waitFor, selector, 'skill-use-' + name);
  const wait = (expression, name, timeout) => waitFor(window, expression, 'skill-use-' + name, timeout);
  const read = (expression) => window.evaluate(expression);
  const check = async (expression, name) => requireJourney(await read(expression), 'skill-use-' + name);
  const inspect = (id = skillId) => read(`window.ai7.skillLibrary({action:'inspect',skillId:${JSON.stringify(id)}})`);
  const detailOf = (id) => `[data-skill-owner="${id}"]`;
  const openSkill = async (id, name) => {
    await openSkillLibrary(window, 'skill-use-' + name);
    await wait(`document.querySelector('.skill-library-entry[data-skill-id="${id}"] [data-skill-action="inspect"]')`, name + '-listed');
    await click(`.skill-library-entry[data-skill-id="${id}"] [data-skill-action="inspect"]`, name + '-inspect');
    await wait(`document.querySelector('${detailOf(id)}')`, name + '-open');
  };
  const pick = async (selector, name) => { if (!(await read(`document.querySelector(${JSON.stringify(selector)})?.checked===true`))) await click(selector, name); };
  /** 自动 and this one Book, in the form of a kept Skill or of a reviewed draft. */
  const chooseUse = async (form, field, name) => {
    await pick(field('mode', 'automatic'), name + '-automatic');
    await pick(field('scope', 'books'), name + '-books');
    const box = field('book', member);
    for (let pages = 0; pages < 10 && !(await read(`!!document.querySelector(${JSON.stringify(box)})`)); pages += 1) {
      const listed = `document.querySelectorAll('${form} input[type="checkbox"]').length`, before = await read(listed);
      await click(field('more'), name + '-more');
      await wait(`${listed}>${before}`, name + '-more-listed');
    }
    await pick(box, name + '-book');
  };
  const stop = async (id, name) => {
    await click(`${detailOf(id)} [data-skill-action="withdraw"]`, name);
    await wait(`document.querySelector('${detailOf(id)}')?.dataset.skillUse==='withdrawn'`, name + 'ped');
  };
  const say = async (name) => {
    const field = '.skill-library-conversation [data-skill-conversation-field="text"]';
    await click(field, name + '-field');
    await window.send('Input.insertText', { text: INTENT });
    await check(`document.querySelector('${field}').value===${JSON.stringify(INTENT)}`, name + '-words');
    await click(talk('proceed'), name + '-proceed');
  };

  // An ordinary launch has no model behind 继续: it says so in the service's own words, keeps the editor's and sends nothing.
  await openSkill(skillId, 'ordinary');
  await say('ordinary');
  await wait(`document.querySelector('.skill-library-conversation [data-skill-conversation-said="refused"]')?.textContent.includes('请先设置模型服务，也可以手动编辑。')`, 'ordinary-refused');
  await check(`document.querySelector('.skill-library-conversation [data-skill-conversation-field="text"]').value===${JSON.stringify(INTENT)} && !document.querySelector('[data-skill-conversation-disclosure], [data-skill-conversation-result]')`, 'ordinary-kept');

  window = await restart('j13-skill-install');
  // The package imported earlier in this stage is stopped first, so one Skill alone can match the task below.
  await openSkill(localSkill, 'local');
  await stop(localSkill, 'local-stop');
  await openSkill(skillId, 'enable');
  const kept = (name, value) => name === 'more' ? '[data-skill-use-form] [data-skill-action="more-books"]' : name === 'book' ? `[data-skill-use-form] [data-skill-book="${value}"]` : `[data-skill-use-form] [data-skill-field="${name}"][data-skill-value="${value}"]`;
  await chooseUse('[data-skill-use-form]', kept, 'enable');
  await click('[data-skill-action="opt-in"]', 'enable');
  await wait(`document.querySelector('${detailOf(skillId)}')?.dataset.skillUse==='active'`, 'enabled');
  const offered = async (book) => (await read(`window.ai7.skillLibrary({action:'task-options',bookId:${JSON.stringify(book)},task:{kind:'review',categoryIds:['style-and-format']}})`));
  const requireOffers = async (here, name) => {
    const [own, other] = [await offered(member), await offered(targetBook)];
    requireJourney(own.available && other.available && other.skills.length === 0 && JSON.stringify(own.skills.map((skill) => [skill.skillId, skill.mode])) === JSON.stringify(here), 'skill-use-offers-' + name, { own: own.skills.length, other: other.skills.length });
  };
  await requireOffers([[skillId, 'automatic']], 'chosen-book-only');

  // The review page's own Book is the one a Review Run is read from, so these two are asked there.
  const inspectRun = (reviewRunId) => read(`window.ai7.inspectReviewWorkspace({reviewRunId:${JSON.stringify(reviewRunId)}}).then(workspace=>workspace.run)`);
  const openMemberReview = async () => { await toLibrary(window); await openReview(window); };
  /**
   * 体例与格式 over the whole Book, with nothing chosen about Skills: the plan says what the task will use before it starts. A Book that is
   * offered no Skill gets no such line; the sheet says so beside its options once the plan is computed.
   */
  const startReview = async (line, name) => {
    await openMemberReview();
    await click('[data-review-action="new-review"]', name + '-new');
    await wait(`document.querySelector('dialog.review-sheet')?.open===true && document.querySelector('[data-review-field="procedure"]')`, name + '-sheet');
    await check(`(() => { const sheet=document.querySelector('dialog.review-sheet'); for(const value of Array.from(sheet.querySelectorAll('input[name="review-category"]:checked'), input=>input.value))sheet.querySelector('input[name="review-category"][value="'+value+'"]').click();
      const box=sheet.querySelector('input[name="review-category"][value="style-and-format"]'); if(!(box instanceof HTMLInputElement)||box.disabled)return false; box.click();
      const whole=sheet.querySelector('input[name="review-scope"][value="whole"]'); if(!(whole instanceof HTMLInputElement)||whole.disabled)return false; whole.click();
      const prepare=sheet.querySelector('[data-review-action="prepare"]'); if(!(prepare instanceof HTMLButtonElement)||prepare.disabled)return false; prepare.click(); return true; })()`, name + '-choose');
    await wait(`(() => { const sheet=document.querySelector('dialog.review-sheet'); if(!sheet)return false; const line=${JSON.stringify(line)}, lines=Array.from(sheet.querySelectorAll('.review-skill-plan p'), (item)=>item.textContent);
      if(line!==null)return lines.length===1 && new RegExp(line,'u').test(lines[0]);
      return lines.length===0 && sheet.querySelector('[data-task-skills="none"]')?.textContent.includes('这本书还没有启用的技能。') && /^预计.+；(?:用时暂无可靠估计|按最近同类任务，.+)。$/u.test(sheet.querySelector('.review-consequences [data-consequence="cost"]')?.textContent ?? ''); })()`, name + '-plan');
    const reviewRunId = await launchReviewFromSheet(window, waitFor);
    await click('#task-drawer [data-task-drawer-control="close"]', name + '-drawer-close');
    await wait(`document.body.dataset.taskDrawer!=='open'`, name + '-drawer-closed');
    const run = await inspectRun(reviewRunId);
    requireJourney(run.categories.length === 1 && typeof run.categories[0].taskIntentId === 'string', 'skill-use-' + name + '-one-task');
    return { reviewRunId, taskIntentId: run.categories[0].taskIntentId };
  };
  /** The settled Run beside its own record: every reading range answered, and what each of its requests carried. */
  const settled = async ({ reviewRunId, taskIntentId }, name) => {
    await wait(`window.ai7.inspectReviewWorkspace({reviewRunId:${JSON.stringify(reviewRunId)}}).then(workspace=>workspace.run?.state==='settled')`, name + '-settled', 300_000);
    const run = await inspectRun(reviewRunId);
    const record = readRun(databasePath, member, taskIntentId, reviewRunId);
    const units = record?.units ?? [];
    requireJourney(run.categories[0].state === 'settled' && record !== null && record.classification === 'completed' && units.length > 1 &&
      record.accounted?.submitted === units.length && record.accounted.recomputed === units.length && record.accounted.gaps === 0 &&
      units.every((unit, index) => unit.unitOrdinal === index + 1 && /^[0-9a-f]{64}$/u.test(unit.payloadDigest ?? '') && /^[0-9a-f]{64}$/u.test(unit.unitMessageDigest ?? '')) && record.reasons.length > 0 && run.findings.length > 0,
    'skill-use-' + name + '-complete', { state: run.categories[0].state, classification: record?.classification, units: units.length, accounted: record?.accounted, reasons: record?.reasons.length, findings: run.findings.length });
    // 统合总结 answers after the findings are in, and the sample judged every one of them.
    requireJourney(run.synthesis?.state === 'completed' && record.reasons.length === run.findings.length, 'skill-use-' + name + '-summarised', { synthesis: run.synthesis?.state, reasons: record.reasons.length, findings: run.findings.length });
    const [crossed] = record.crossed, card = crossed?.cards[0];
    requireJourney(record.crossed.length === 1 && crossed.cards.length === 1 && run.findings.filter(({ findingId }) => findingId === card).length === 1, 'skill-use-' + name + '-one-cross-chapter-card', { crossed: record.crossed.length, cards: crossed?.cards.length });
    return { ...record, source: crossed.source, card, findings: run.findings.map(({ findingId, blockId, quote, note, severity, clauseRefs }) => [blockId, quote, note, severity, findingId === card ? null : clauseRefs.map(({ clauseId }) => clauseId)]) };
  };
  /** The same finding's ordinary card on the open 审阅 page, by its identity in this Run: the one 依据 line it shows, in reach of the eye. */
  const requireCard = ({ card }, clauseId, name) => wait(`(() => { const lines=document.querySelectorAll('article.review-finding[data-finding-id="${card}"] .review-finding-basis'); if(lines.length!==1)return false;
    lines[0].scrollIntoView({block:'center',behavior:'instant'}); const place=lines[0].getBoundingClientRect();
    return place.width>0 && place.height>0 && place.top>=0 && place.bottom<=innerHeight && lines[0].contains(document.elementFromPoint(place.left+place.width/2, place.top+place.height/2)) && lines[0].textContent.startsWith(${JSON.stringify(`依据：条款 ${clauseId} · `)}); })()`, name + '-card-clause');
  const requireUsed = ({ runId, units, reasons }, revisionId, files, mark, name) => {
    const exact = units.every(({ skillUsage }) => skillUsage?.length === 1 && skillUsage[0].pin.taskId === runId && skillUsage[0].pin.skillId === skillId && skillUsage[0].pin.revisionId === revisionId &&
      JSON.stringify(skillUsage[0].files.map(({ path }) => path)) === JSON.stringify(files));
    const marked = reasons.every((reason) => reason.endsWith(mark) && MARKS.every((other) => other === mark || !reason.includes(other)));
    requireJourney(exact && marked, 'skill-use-' + name, { exact, marked });
  };
  const bare = ({ reasons }) => JSON.stringify(reasons.map((reason) => MARKS.reduce((text, mark) => text.replace(mark, ''), reason)));

  // The first reading range is held, so the change below is asked for, reviewed and confirmed while the Run is under way.
  let started, second;
  await writeFile(holdPath, '0', 'utf8');
  try {
    started = await startReview('^技能：体例与格式：j13-style（自动），共 \\d+ 字。$', 'first');
    await openSkill(skillId, 'change');
    await check(`document.querySelector('.skill-library-conversation [data-skill-conversation-target="this"]')?.checked===true`, 'change-this-skill');
    await say('change');
    await wait(`document.querySelector('[data-skill-conversation-disclosure="write"] [data-skill-conversation-writes="edit"]')`, 'change-disclosed');
    await check(`(() => { const shown=document.querySelector('[data-skill-conversation-disclosure]'); return shown.textContent.includes(${JSON.stringify(INTENT)}) && Array.from(shown.querySelectorAll('[data-skill-conversation-file]'), (file)=>file.dataset.skillConversationFile).join()==='SKILL.md'; })()`, 'change-disclosure');
    await click(talk('send'), 'change-send');
    await wait(`document.querySelector('[data-skill-conversation-result="drafted"][data-skill-conversation-partial="false"]')`, 'change-drafted');
    await check(`(() => { const result=document.querySelector('[data-skill-conversation-result="drafted"]'); return result.dataset.skillDraftVersion==='2' && !!result.querySelector('[data-skill-conversation-change="format.md"][data-skill-draft-changed="true"]') && !!result.querySelector('[data-skill-conversation-usage="unknown"]'); })()`, 'change-result');
    const unsaved = await inspect();
    requireJourney(unsaved.revisionId === first && unsaved.use.state === 'active', 'skill-use-change-not-adopted');
    await click(talk('open-draft'), 'change-open-draft');
    await wait(`document.querySelector('[data-skill-draft-panel="draft"][data-skill-draft-version="2"]')`, 'change-draft');
    await click('[data-skill-draft-panel="draft"] [data-skill-draft-action="review"]', 'change-review');
    await wait(`document.querySelector('[data-skill-draft-panel="review"][data-skill-verdict="compatible"] [data-skill-draft-change="format.md"][data-skill-draft-changed="true"]')`, 'change-reviewed');
    const drafted = (name, value) => name === 'more' ? '[data-skill-draft-use] [data-skill-draft-action="more-books"]' : `[data-skill-draft-use] [data-skill-draft-${name}="${value}"]`;
    await chooseUse('[data-skill-draft-use]', drafted, 'change');
    await click('[data-skill-draft-action="save-use"]', 'change-confirm');
    await wait(`window.ai7.skillLibrary({action:'inspect',skillId:${JSON.stringify(skillId)}}).then(shown=>shown.revisionId!==${JSON.stringify(first)} && shown.use.state==='active')`, 'change-confirmed');
    const saved = await inspect();
    second = saved.revisionId;
    requireJourney(saved.use.revisionId === second && saved.use.mode === 'automatic' && JSON.stringify(saved.use.scope.bookIds) === JSON.stringify([member]), 'skill-use-change-scope', saved.use.state);
    const held = readRun(databasePath, member, started.taskIntentId, started.reviewRunId);
    requireJourney(held?.state === 'executing' && held.units.length === 0, 'skill-use-change-while-running', { state: held?.state, units: held?.units.length });
  } finally { await writeFile(holdPath, 'release', 'utf8'); }
  await requireOffers([[skillId, 'automatic']], 'change-no-wider');

  await openMemberReview();
  const one = await settled(started, 'first');
  requireUsed(one, first, ['SKILL.md'], MARKS[0], 'first-keeps-its-version');
  await requireCard(one, CLAUSES.first, 'first');
  // One session, and its first range settled only after the new version was confirmed: the ranges behind it were sent after that.
  const confirmed = readUse(databasePath, skillId).findLast((event) => event.action === 'grant');
  requireJourney(confirmed?.revisionId === second && one.units[0].recordedAt > confirmed.recordedAt &&
    one.units.every((unit, index) => unit.harnessSessionId === one.units[0].harnessSessionId && (index === 0 || unit.startSeq > one.units[index - 1].endSeq)),
  'skill-use-first-sent-after-confirmation', { units: one.units.length });

  const two = await settled(await startReview('^技能：体例与格式：j13-style（自动），含参考文件 format\\.md，共 \\d+ 字。$', 'second'), 'second');
  requireUsed(two, second, ['SKILL.md', 'format.md'], MARKS[1], 'second-takes-the-new-version');
  await requireCard(two, CLAUSES.second, 'second');

  await openSkill(skillId, 'stop');
  await stop(skillId, 'stop');
  // Nothing held in memory stands for the withdrawal: the same task runs again in a fresh process.
  window = await restart('j13-skill-install');
  requireJourney((await inspect()).use.state === 'withdrawn', 'skill-use-stop-kept');
  await requireOffers([], 'stopped');
  const three = await settled(await startReview(null, 'third'), 'third');
  requireJourney(three.units.length === one.units.length && three.units.every((unit) => !Object.hasOwn(unit, 'skillUsage')) &&
    three.reasons.every((reason) => MARKS.every((mark) => !reason.includes(mark))), 'skill-use-third-without-skill', { units: three.units.length });
  await requireCard(three, CLAUSES.none, 'third');
  // The same ranges asked the same thing, with other reference text each time and then none. The same places and words were found, and
  // the same finding joined the chapters; the one clause its card names is all that followed the version.
  requireJourney(one.units.every((unit, index) => new Set([unit, two.units[index], three.units[index]].map((entry) => entry.unitMessageDigest)).size === 3) &&
    [two, three].every((run) => run.source === one.source && JSON.stringify(run.findings) === JSON.stringify(one.findings) && bare(run) === bare(one)), 'skill-use-same-task');
}
