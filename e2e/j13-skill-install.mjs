import { SIDEBAR, sidebarNavigate } from './controller.mjs';
import { pointerClick } from './dispatch-chooser.mjs';

const request = '请安装 https://github.com/synthetic/j13-skills 里的技能';
const action = name => `[data-skill-install-action="${name}"]`;

/** Continue the skill stage after the local import checks, on the same library but a fresh process. */
export async function exerciseGitHubInstall({ restart, openSkillLibrary, waitFor, requireJourney, press, member, targetBook }) {
  let window = await restart('j13-skill-install');
  const click = (selector, name) => pointerClick(window, waitFor, selector, 'github-' + name, { rest: true });
  const wait = (expression, name) => waitFor(window, expression, 'github-' + name);
  const check = async (expression, name) => requireJourney(await window.evaluate(expression), 'github-' + name);
  const untouched = name => check(`window.ai7.skillLibrary({action:'list'}).then(page=>page.counts.all===1 && page.skills[0]?.origin.kind==='local')`, name);
  const preview = async (version, commit) => {
    await wait(`(() => {
      const card=document.querySelector('[data-skill-preview]');
      return document.querySelectorAll('[data-skill-preview]').length===1 && card?.dataset.skillInstallable==='true' &&
        card.dataset.skillVerdict==='compatible' && card.querySelector('h5')?.textContent==='j13-style' &&
        card.textContent.includes('合成体例${version}') && card.textContent.includes('synthetic/j13-skills / style（提交 ${commit}）') &&
        card.textContent.includes('许可：MIT') && card.querySelector('.skill-limits li') && card.querySelector('[data-skill-install-pick]:checked');
    })()`, 'preview-' + commit);
    return window.evaluate(`document.querySelector('[data-skill-preview]').dataset.skillPreview`);
  };
  async function choose(entry) {
    await click('[data-skill-install-field="text"]:enabled', entry + '-address');
    await window.send('Input.insertText', { text: request });
    await check(`document.querySelector('[data-skill-install-field="text"]').value===${JSON.stringify(request)}`, entry + '-request');
    await wait(`document.querySelector('[data-skill-install-field="text"]:enabled')?.value===${JSON.stringify(request)} &&
      !!document.querySelector('[data-skill-install-action="find"]:enabled')`, entry + '-ready');
    await click(action('find'), entry + '-find');
    await wait(`document.querySelectorAll('[data-skill-install-choice]').length===2 && document.querySelector('[data-skill-install-question]')`, entry + '-ambiguous');
    await check(`!document.querySelector('[data-skill-install-choice]:checked') && !!document.querySelector('[data-skill-install-choice="notes"]')`, entry + '-unselected');
    await click('[data-skill-install-choice="style"]', entry + '-choose');
    await click(action('preview'), entry + '-preview');
    return preview('甲', 'aaaaaaa');
  }

  await openSkillLibrary(window, 'github-library');
  await check(`document.querySelector('.skill-library').dataset.skillGithub==='true'`, 'offline-reader');
  await choose('library');
  await click(action('discard'), 'discard');
  await wait(`!document.querySelector('[data-skill-preview]')`, 'discarded');
  await untouched('discard-no-write');

  await sidebarNavigate(window, SIDEBAR.destination('global-agent'), 'assistant');
  await click('[data-global-agent-fold="skill-install"] > summary', 'fold');
  const prior = await choose('assistant');
  await click(action('install'), 'confirm-first');
  const fresh = await preview('乙', 'bbbbbbb');
  requireJourney(prior !== fresh, 'github-new-preview');
  await check(`document.querySelector('[data-skill-install-notice="problem"]')?.textContent.includes('确认后才会安装')`, 'reconfirm');
  await untouched('changed-no-write');
  await click(action('install'), 'confirm-new');
  await wait(`document.querySelector('[data-skill-installed][data-skill-outcome="added"]')`, 'added');
  const id = await window.evaluate(`document.querySelector('[data-skill-installed]').dataset.skillInstalled`);
  await click(action('open'), 'assistant-open');
  const detail = `[data-skill-owner="${id}"][data-skill-origin="github"]`;
  await wait(`document.querySelector('${detail}')?.dataset.skillUse==='never'`, 'installed-inactive');
  const revision = await window.evaluate(`document.querySelector('${detail}').dataset.skillDetail`);
  await click('[data-skill-file="SKILL.md"] [data-skill-action="read"]', 'read');
  await wait(`document.querySelector('[data-skill-file-text="SKILL.md"]')?.textContent.includes('合成体例乙')`, 'bytes');

  async function verify(state) {
    await check(`(async () => {
      const skillId=${JSON.stringify(id)}, book=${JSON.stringify(member)};
      const shown=await window.ai7.skillLibrary({action:'inspect',skillId});
      const options=bookId=>window.ai7.skillLibrary({action:'task-options',bookId,task:{kind:'baseline-analysis'}});
      const here=await options(book), elsewhere=await options(${JSON.stringify(targetBook)});
      const offered=here.skills.find(skill=>skill.skillId===skillId);
      const active='${state}'==='active';
      return shown.use.state==='${state}' && shown.revisionId===${JSON.stringify(revision)} &&
        shown.origin.repository==='synthetic/j13-skills' && shown.origin.directory==='style' && shown.origin.commit==='b'.repeat(40) &&
        here.available && elsewhere.available && !elsewhere.skills.some(skill=>skill.skillId===skillId) &&
        (active ? offered?.mode==='automatic' && shown.use.revisionId===shown.revisionId && shown.use.scope.kind==='books' &&
          shown.use.scope.bookIds.length===1 && shown.use.scope.bookIds[0]===book : !offered);
    })()`, 'service-' + state);
  }
  await verify('never');
  await click('[data-skill-use-form] [data-skill-value="automatic"]', 'automatic');
  await click('[data-skill-use-form] [data-skill-value="books"]', 'scope');
  const book = `[data-skill-use-form] [data-skill-book="${member}"]`;
  for (let page = 0; page < 10 && !await window.evaluate(`!!document.querySelector('${book}')`); page++) {
    const count = `document.querySelectorAll('[data-skill-use-form] [data-skill-book]').length`;
    const before = await window.evaluate(count);
    await click('[data-skill-action="more-books"]', 'more');
    await wait(`${count}>${before}`, 'more-listed');
  }
  await click(book, 'book');
  await click('[data-skill-action="opt-in"]', 'enable');
  await wait(`document.querySelector('${detail}')?.dataset.skillUse==='active'`, 'enabled');
  await verify('active');

  window = await restart();
  await openSkillLibrary(window, 'github-reopen');
  await check(`document.querySelector('.skill-library').dataset.skillGithub==='false'`, 'ordinary-unavailable');
  await click(`.skill-library-entry[data-skill-id="${id}"] [data-skill-action="inspect"]`, 'library-open');
  await wait(`document.querySelector('${detail}')?.dataset.skillUse==='active'`, 'still-enabled');
  await verify('active');
  await check(`(() => { const stop=document.querySelector('[data-skill-action="withdraw"]:enabled'); stop?.focus(); return document.activeElement===stop; })()`, 'stop-focus');
  await press(window, 'Enter');
  await wait(`document.querySelector('${detail}')?.dataset.skillUse==='withdrawn'`, 'stopped');
  await verify('withdrawn');
  return { window, skillId: id, revisionId: revision };
}
