// #1768 E. Keep content in the renderer comparisons and return only identity or pass/fail.
function syntheticRule(label, count) {
  const clause = '统一合成示例中的标点。';
  return `${label}开头。${clause.repeat(count)}${label}中段。${clause.repeat(count)}${label}结尾。`;
}
export const longCandidate = syntheticRule('候选', 10);
const original = syntheticRule('初稿', 64);
const edited = syntheticRule('修订', 65);

// Browser insertion honours maxlength even when setting .value would bypass it.
export async function enterRule(renderer, assertRenderer, selector, text, name) {
  const field = `document.querySelector(${JSON.stringify(selector)})`;
  await assertRenderer(renderer, `(() => {
    const input = ${field};
    if (!input || input.disabled || input.readOnly || input.maxLength !== -1) return false;
    input.focus();
    input.select();
    return document.activeElement === input;
  })()`, `${name}-focus`);
  await renderer.send('Input.insertText', { text });
  await assertRenderer(renderer, `${field}?.value === ${JSON.stringify(text)}`, name);
}

export async function editLongPreference(renderer, { assertRenderer, waitFor, choose, clickSelector }) {
  const form = '[data-preference-editor="new"]';
  await assertRenderer(renderer, `document.documentElement.dataset.technicalLayerVisible === 'false' &&
    !document.querySelector('[data-memory-candidate-form]') &&
    ${longCandidate.length} > 160 && ${original.length} > 1200 && ${edited.length} > 1200`, 'long-rule-ordinary');
  await choose(renderer, `${form} select[aria-label="适用范围"]`, '', 'long-rule-house');
  await enterRule(renderer, assertRenderer, `${form} textarea`, original, 'long-rule-create');
  await clickSelector(renderer, `${form} button[type="submit"]`, 'long-rule-add');
  const created = `Array.from(document.querySelectorAll('[data-memory-preferences] [data-review-preference]'))
    .find(row => row.querySelector('p')?.textContent === ${JSON.stringify(original)})`;
  await waitFor(renderer, `${created} && document.querySelector('[data-learning-enabled]')?.disabled === false`, 'long-rule-created');
  const id = await renderer.evaluate(`${created}.dataset.reviewPreference`);
  const row = `[data-review-preference="${id}"]`;
  await clickSelector(renderer, `${row} [data-preference-edit]`, 'long-rule-edit');
  const editor = `[data-preference-editor="${id}"]`;
  await assertRenderer(renderer, `document.querySelector('${editor} textarea')?.value === ${JSON.stringify(original)} &&
    document.querySelector('${editor} select[aria-label="适用范围"]')?.value === ''`, 'long-rule-original');
  await enterRule(renderer, assertRenderer, `${editor} textarea`, edited, 'long-rule-replace');
  await clickSelector(renderer, `${editor} button[type="submit"]`, 'long-rule-save');
  await waitFor(renderer, `document.querySelector('[data-memory-preferences] ${row} p')?.textContent === ${JSON.stringify(edited)} &&
    document.querySelector('[data-learning-enabled]')?.disabled === false`, 'long-rule-edited');
  await assertRenderer(renderer, `(() => {
    const stop = Array.from(document.querySelectorAll('${row} button')).find(button => button.textContent === '停用');
    if (!stop || stop.disabled) return false;
    stop.click();
    return true;
  })()`, 'long-rule-stop');
  await waitFor(renderer, `document.querySelector('[data-disabled-preferences] ${row} p')?.textContent === ${JSON.stringify(edited)} &&
    document.querySelector('[data-learning-enabled]')?.disabled === false`, 'long-rule-disabled');
  return id;
}

export async function checkLongPreferences(renderer, assertRenderer, memoryId, ruleId, name) {
  await assertRenderer(renderer, `(async () => {
    const page = await window.ai7.inspectEditorialLearning({signalOffset:0,itemOffset:0});
    const memory = page.items.find(item => item.current.itemId === ${JSON.stringify(memoryId)})?.current;
    const global = await window.ai7.inspectGlobalAgent();
    const rule = global.items.find(item => item.itemId === ${JSON.stringify(ruleId)});
    return memory?.applicability.kind === 'house' && memory.state === 'inactive' && memory.title === ${JSON.stringify(longCandidate)} &&
      rule?.kind === 'preference' && rule.bookId === null && rule.state === 'inactive' && rule.text === ${JSON.stringify(edited)};
  })()`, name);
}
