import { legacy081 } from './editorial-version.mjs';
import { loadSeed } from './finding-feedback.mjs';
import { pointerClick } from './dispatch-chooser.mjs';
import { pressEscape } from './ordinary-pages.mjs';

/**
 * 换模型试读 (#1937; editor-surfaces §13.9) for J-04, on the finding the feedback stages already reviewed.
 *
 * REAL: the entry in the card's 「⋯」, the refusal under a launch that sends to no model, what stays unwritten, the panel's places at
 * the window's own size, and 用这一条 opening the card's own writing step without writing. SEEDED: one finished comparison, written
 * once into the closed disposable root through the service's own writers (`tests/support/model-comparison-fixture.ts`), because a
 * trial is sent only on an ordinary-production connection. That a real one is sent once and recorded is proven at the service layer.
 */
const REFUSED = '这次打开的方式不发送到模型服务，不能换模型试读。';
const TRIAL = '合成试读改法', NOTE = '合成试读理由。';
const PANEL = 'dialog.model-comparison';
const TECHNICAL = String.raw`/[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{16,}|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|ordinary-production|development-ci|ai7-local/u`;

export function modelComparisonJourney(io, context) {
  const { requireJourney, waitFor } = io, page = () => io.page();
  const { identity, card, blockText } = context;
  const press = (selector, name) => pointerClick(page(), waitFor, selector, name);
  const inspect = () => page().evaluate(`window.ai7.inspectModelComparison(${JSON.stringify(identity())})`);
  const part = (action) => `${PANEL} [data-model-comparison="${action}"]`;
  const open = async (name) => {
    if (legacy081) {
      await press(`${card()} .review-card-more > summary`, `${name}-more`);
      await press(`${card()} [data-model-comparison="entry"]`, `${name}-entry`);
    } else {
      await press(`${card()} .review-finding-actions > [data-model-comparison="entry"]`, `${name}-entry`);
    }
    await waitFor(page(), `document.querySelector('${PANEL}')?.open===true && document.querySelector('${part('loading')}')===null`, `${name}-open`);
  };
  /** The panel stands at the right edge inside the window, scrolls only within itself and shows no internal word. */
  const placed = () => page().evaluate(`(() => { const panel=document.querySelector('${PANEL}'), box=panel.getBoundingClientRect(), body=panel.querySelector('.sheet-body'), foot=panel.querySelector('.sheet-foot').getBoundingClientRect();
    const sides=Array.from(panel.querySelectorAll('.model-comparison-side'), node=>node.getBoundingClientRect());
    return { width: innerWidth, height: innerHeight, inside: box.left>=0 && box.top>=0 && box.right<=innerWidth && box.bottom<=innerHeight && foot.bottom<=innerHeight, right: Math.round(document.documentElement.clientWidth-box.right),
      modal: panel.matches(':modal'), wraps: body.scrollWidth<=body.clientWidth+1, pageFits: document.documentElement.scrollWidth<=innerWidth,
      columns: sides.length<2 ? sides.length : Math.abs(sides[0].top-sides[1].top)<1 ? 2 : 1, technical: ${TECHNICAL}.test(panel.innerText), text: panel.innerText }; })()`);

  return {
    /** A launch without a model service: the panel says so, offers no start, and nothing is recorded by looking. */
    async refused() {
      await open('comparison-refused');
      const shown = await placed();
      requireJourney(shown.text.includes('只读这几处，不代表全书') && shown.text.includes(REFUSED) && shown.text.includes(await blockText()), 'comparison-refused-says-why');
      requireJourney(await page().evaluate(`document.querySelector('${part('start')}').disabled`) === true && (await inspect()).comparison === null, 'comparison-refused-starts-nothing');
      requireJourney(shown.inside && !shown.modal && shown.wraps && shown.pageFits && !shown.technical, 'comparison-refused-panel-placed', { width: shown.width, right: shown.right });
      await pressEscape(page());
      await waitFor(page(), `document.querySelector('${PANEL}').open===false`, 'comparison-refused-closed');
    },

    /** With the product closed. */
    async seed(dataRoot, runRoot, codeRoot, authoredPassage) {
      const { seedModelComparison } = await loadSeed(codeRoot, runRoot, 'model-comparison-fixture');
      seedModelComparison({ dataRoot, finding: identity(), authoredPassage, replacement: TRIAL, note: NOTE });
    },

    /** Both results beside each other, every further difference named, and the trial's words taken only as far as the card's own step. */
    async result() {
      const text = await blockText();
      await open('comparison-result');
      const shown = await placed();
      for (const words of ['第一次 · 合成模型甲', '这次 · 合成模型乙', '不可直接比较', '思考强度', '待核对', TRIAL, NOTE, '两次改法不同的有 1 处']) requireJourney(shown.text.includes(words), 'comparison-result-says', { word: words.length });
      requireJourney(!shown.technical, 'comparison-result-no-internal-words');
      // 用量 keeps the trial as its own sent entry; this record reports no figures, so it is said to be unconfirmed and adds no tokens.
      const usage = await page().evaluate(`window.ai7.inspectUsage({range:'all',groupBy:'taskKind'})`), trial = usage.rows.find((row) => row.key === 'model-comparison');
      requireJourney(usage.unconfirmedTrials === 1 && trial?.runCount === 1 && trial.inputTokens === 0 && trial.runs[0]?.usageUnconfirmed === true, 'comparison-result-in-usage');
      requireJourney(shown.inside && !shown.modal && shown.pageFits, 'comparison-result-inside-window', { width: shown.width, height: shown.height });
      requireJourney(shown.right >= 0 && shown.right <= 24, 'comparison-result-on-the-right', { right: shown.right });
      requireJourney(shown.wraps && shown.columns === (shown.width > 720 ? 2 : 1), 'comparison-result-beside-each-other', { columns: shown.columns });
      requireJourney(await page().evaluate(`document.querySelectorAll('${PANEL} .model-comparison-replacement del').length > 0 && document.querySelectorAll('${PANEL} .model-comparison-replacement ins').length > 0`), 'comparison-result-marks-both-ways');
      // The pressed control goes with the results it stood under; the focus stays in the panel (#1958).
      await press(part('again'), 'comparison-again');
      await waitFor(page(), `document.querySelector('${part('start')}')!==null && document.querySelector('${part('loading')}')===null`, 'comparison-again-open');
      requireJourney(await page().evaluate(`document.querySelector('${PANEL}').contains(document.activeElement)`), 'comparison-focus-stays-in-panel');
      await press(part('cancel'), 'comparison-again-cancel');
      await waitFor(page(), `document.querySelector('${PANEL}').open===false`, 'comparison-again-closed');
      requireJourney(await page().evaluate(`document.activeElement!==document.body && document.querySelector(${JSON.stringify(card())}).contains(document.activeElement)`), 'comparison-focus-returns-to-card');
      await open('comparison-result-back');
      await press(part('use'), 'comparison-use');
      await waitFor(page(), `document.querySelector('${PANEL}').open===false && document.activeElement===document.querySelector(${JSON.stringify(`${card()} [data-review-field="trial-text"]`)})`, 'comparison-use-opens-card-step');
      requireJourney(await page().evaluate(`document.activeElement.value`) === TRIAL && await blockText() === text, 'comparison-use-writes-nothing');
      await press(`${card()} [data-review-action="trial-cancel"]`, 'comparison-use-cancel');
      await waitFor(page(), `document.querySelector(${JSON.stringify(`${card()} .review-trial-form`)})===null && document.querySelector(${JSON.stringify(card())}).dataset.status==='pending'`, 'comparison-use-cancelled');
      requireJourney(await blockText() === text && (await inspect()).comparison?.usable.length === 1, 'comparison-record-kept');
    },
  };
}
