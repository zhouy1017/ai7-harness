import { randomUUID } from 'node:crypto';

/**
 * What a Run without the model's own web tools must not claim (#1771 W5, ADR 0110), on the settled 事实核查 of J-04's
 * provider-free route. That route never has such tools, so this is the negative half alone: no 未能联网核实, no switch and no
 * page to open. With no button on screen, the refusals are asked of the window's bridge directly. A real failed search, its
 * notice and the editor's press are proven by tests/service/native-web-acceptance.test.ts, not here.
 */
export async function checkNoNativeWeb({ renderer, waitFor, assertRenderer, requireJourney }, { bookId, reviewRunId, result }, browserRecord) {
  const { runRecordId, resultId } = result;
  // `code` is the refusal's own; an answer keeps its value, so neither can be read as the other.
  const ask = (method, input) => renderer.evaluate(`window.ai7.${method}(${JSON.stringify(input)}).then((value)=>({value}),(error)=>({code:error?.code ?? null}))`);
  const runs = async () => {
    const page = await renderer.evaluate(`window.ai7.inspectReviewWorkspace(${JSON.stringify({ reviewRunId })})`);
    return { page, kept: JSON.stringify([page?.runs, page?.run?.state, page?.run?.categories?.map((entry) => [entry.categoryId, entry.state, entry.taskIntentId])]) };
  };

  // The Run, its Book and the ordinary page that would show the record are all there first: nothing below passes for want of them.
  const before = await runs();
  const factual = before.page?.run?.categories?.find((entry) => entry.categoryId === 'factual-review');
  requireJourney(before.page?.bookId === bookId && before.page.run?.reviewRunId === reviewRunId && before.page.runs.some((entry) => entry.reviewRunId === reviewRunId) &&
    factual?.state === 'settled' && typeof factual.taskIntentId === 'string' && factual.taskIntentId === result.taskIntentId, 'factual-native-web-none-run');
  const lens = `.review-workspace-card[data-review-state="settled"][data-review-run-id=${JSON.stringify(reviewRunId)}] section.review-group[data-review-category="factual-review"]`;
  await waitFor(renderer, `document.documentElement.dataset.technicalLayerVisible==='false' && document.querySelector('[data-review-book-id=${JSON.stringify(bookId)}]') &&
    document.querySelector(${JSON.stringify(`${lens} .fact-lens-row[data-fact-result-id=${JSON.stringify(resultId)}] article.fact-card`)})?.getClientRects().length>0`, 'factual-native-web-none-page');
  requireJourney(!('nativeWebRunRecordId' in factual), 'factual-native-web-none-unnamed');
  await assertRenderer(renderer, `(() => { const page=document.querySelector('[data-review-book-id=${JSON.stringify(bookId)}]');
    return page.querySelectorAll('[data-native-web-run], .review-native-web, .review-web-unverified, [data-native-web-action]').length===0 && !page.innerText.includes('未能联网核实'); })()`, 'factual-native-web-none-shown');

  // Read for this exact Run: it has no account of web tools and nothing to switch. A Run the Book never had is another answer.
  const read = await ask('inspectNativeWebSwitch', { runRecordId });
  requireJourney(read.value?.bookId === bookId && read.value.runRecordId === runRecordId && read.value.report === null && read.value.offers?.length === 0, 'factual-native-web-none-read');
  const unknown = randomUUID();
  const digest = 'ab'.repeat(32);
  const press = (run) => ask('switchFailedNativeWeb', { runRecordId: run, ability: 'search', digest, clientCommandId: randomUUID() });
  const [refused, absent] = [await press(runRecordId), await press(unknown)];
  requireJourney(refused.value?.outcome === 'not-permitted' && absent.code === 'NATIVE_WEB_SWITCH_RUN_NOT_FOUND', 'factual-native-web-none-switch', { refused, absent });

  // A page is opened by its place in one sealed report. Each wrong name is refused where it belongs, and no address is handed over.
  const opened = await browserRecord();
  const page = { bookId, runRecordId, reportDigest: digest, step: 0, source: 0 };
  const codes = [];
  for (const input of [page, { ...page, runRecordId: unknown }, { ...page, bookId: unknown }, { ...page, address: 'https://example.org/' }]) codes.push((await ask('openSourceInBrowser', input)).code);
  requireJourney(JSON.stringify(codes) === JSON.stringify(['NATIVE_WEB_REPORT_STALE', 'NATIVE_WEB_REPORT_NOT_FOUND', 'AI7_SOURCE_NOT_IN_WINDOW', 'DESKTOP_REQUEST_FAILED']), 'factual-native-web-none-open', { codes });
  // Google's Search Suggestions are named the same way (W6): no picture for a report that is not this Run's, an unknown Run or
  // another Book; and a link nothing was drawn for opens nothing.
  const place = { bookId, runRecordId, reportDigest: digest, step: 0 };
  const size = { width: 600, scale: 1 };
  const drawn = [];
  for (const input of [{ ...place, ...size }, { ...place, ...size, runRecordId: unknown }, { ...place, ...size, bookId: unknown }]) drawn.push((await ask('renderSearchSuggestions', input)).code);
  drawn.push((await ask('openSourceInBrowser', { ...place, link: 0 })).code);
  requireJourney(JSON.stringify(drawn) === JSON.stringify(['NATIVE_WEB_REPORT_STALE', 'NATIVE_WEB_REPORT_NOT_FOUND', 'AI7_SOURCE_NOT_IN_WINDOW', 'AI7_SUGGESTIONS_LINK_UNKNOWN']), 'factual-native-web-none-suggestions', { drawn });
  requireJourney(await browserRecord() === opened, 'factual-native-web-none-record');
  requireJourney((await runs()).kept === before.kept, 'factual-native-web-none-no-start');
}
