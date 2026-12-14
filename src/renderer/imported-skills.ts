import { technicalDisclosure } from './technical-layer.js';
import { reportResult } from './notifications.js';
import type {
  ImportedSkillRevisionProjection, ImportedSkillsProjection, ImportedSkillUpdateCandidateProjection, ImportedSkillUpdateCheckProjection, RendererApi,
} from '../shared/protocol.js';
import {
  importedSkillAuthorityLine, importedSkillCeilingLines, importedSkillDisclosureLines, importedSkillHistoryLine, importedSkillIdentityLine, importedSkillRevisionLine, importedSkillRuleActiveLine, importedSkillRuleConfirmLine,
  importedSkillThreeWayLines, importedSkillUpdateCandidateLine, importedSkillUpdateCheckTitle, importedSkillUpdateDispositionLine, importedSkillUpdateFileLine,
  importedSkillUpdateRelationLine, importedSkillUpdateSourceFileLine, importedSkillUpdateSourceLines, importedSkillUpdateStatusLine, importedSkillUpdateValidatorLine, IMPORTED_SKILL_HISTORY_HEADING,
  IMPORTED_SKILL_HISTORY_NOT_RESTORED, IMPORTED_SKILL_RULE_CREATE_LABEL, IMPORTED_SKILL_RULE_HEADING, IMPORTED_SKILL_RULE_INACTIVE,
  IMPORTED_SKILL_RULE_REVOKE_LABEL, IMPORTED_SKILL_RULE_SCOPE, IMPORTED_SKILL_UPDATE_ACCEPT_LABEL, IMPORTED_SKILL_UPDATE_ACTIONS, IMPORTED_SKILL_UPDATE_BOUNDARY,
  IMPORTED_SKILL_UPDATE_CHECK_DIRECTORY_LABEL, IMPORTED_SKILL_UPDATE_CHECK_LABEL, IMPORTED_SKILL_UPDATE_CONFLICT_NOTE, IMPORTED_SKILL_UPDATE_HEADING,
  IMPORTED_SKILL_UPDATE_HEADINGS, IMPORTED_SKILL_UPDATE_NONE, IMPORTED_SKILL_UPDATE_NOT_ENABLED, IMPORTED_SKILL_UPDATE_STATUS,
} from './imported-skill-labels.js';
import { openSkillUpdateMerge, type SkillUpdateMerge } from './skill-update-merge.js';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (tag === 'button') node.className = `${node.className} btn`.trim(); return node;
}
interface Options {
  readonly root: HTMLElement;
  readonly api: Pick<RendererApi, 'inspectImportedSkills' | 'checkImportedSkillUpdate' | 'inspectImportedSkillUpdate' | 'skillLibrary' | 'dismissImportedSkillUpdate'
    | 'createImportedSkillUpdateRule' | 'revokeImportedSkillUpdateRule' | 'rollbackImportedSkill'>;
  setStatus(text: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  /** The Skill's current version, or the updates that wait beside it, changed: the page reads the Skill again. */
  changed(): void | Promise<void>;
}
/**
 * 技能库's 版本与更新 for one Skill (Issue #89; ADR 0090 §3; moved under 知识库 › 技能库 by Issue #1772): an update is read from a local
 * file, kept as an inert candidate, and adopted only by the editor's own reviewed act (or, for a clean one, the Skill's own rule);
 * every version stays on record with a way back. Adopting or returning never restores a use: that is confirmed again on the page.
 * An open candidate is adopted file by file over its reviewed three-way reading (`openSkillUpdateMerge`, K5).
 */
export function mountSkillVersions({ root, api, setStatus, errorMessage, changed }: Options): { load(revisionId: string): Promise<void> } {
  let projection: ImportedSkillsProjection = { skills: [], revision: null, nextBefore: null, history: [], candidates: [], rule: null };
  let updateCheck: ImportedSkillUpdateCheckProjection | null = null;
  let candidate: ImportedSkillUpdateCandidateProjection | null = null;
  let viewed: ImportedSkillRevisionProjection | null = null;
  let merge: SkillUpdateMerge | null = null;
  let busy = false;
  const button = (text: string, action: string, run: () => Promise<string | null | void>): HTMLButtonElement => {
    const node = el('button', text); node.type = 'button'; node.className = 'btn ' + ('quiet'); node.dataset['skillAction'] = action;
    node.disabled = busy; node.addEventListener('click', () => void act(run)); return node;
  };
  /** `run` answers the status line to show, or `null` when nothing changed (a cancelled picker, a page read). */
  async function act(run: () => Promise<string | null | void>): Promise<void> {
    if (busy) return;
    busy = true; render();
    try { const done = await run(); if (typeof done === 'string') reportResult(setStatus, done); }
    catch (error) { setStatus(errorMessage(error, '无法处理这个技能。'), 'error'); }
    finally {
      busy = false;
      if (root.isConnected) { render(); root.querySelector<HTMLElement>('[data-skill-update-check] h4, [data-skill-candidate] h4, [data-skill-revision-view] h4')?.focus(); }
    }
  }
  async function inspect(revisionId: string | null): Promise<void> {
    const next = await api.inspectImportedSkills({ revisionId, before: null });
    if (!root.isConnected) return;
    projection = next;
    // What was open about another Skill's update does not follow the editor to this one.
    if (candidate !== null && next.revision !== null && candidate.skillId !== next.revision.skillId) { candidate = null; merge = null; updateCheck = null; }
  }
  /** After a change of this Skill's versions: its records here, then the page's own reading of it. */
  async function refresh(revisionId: string | null): Promise<void> {
    await inspect(revisionId);
    await changed();
  }
  /** 查看此修订: an earlier version's own files, as text. */
  async function view(revisionId: string): Promise<null> {
    viewed = (await api.inspectImportedSkills({ revisionId, before: null })).revision;
    return null;
  }
  /** A candidate that can still be adopted is shown with its reviewed reading, read before the card is drawn. */
  async function show(read: ImportedSkillUpdateCandidateProjection): Promise<void> {
    const reading = read.status === 'open' && !read.stale ? await openSkillUpdateMerge({ api, candidateId: read.candidateId, rerender: () => { if (root.isConnected) render(); } }) : null;
    candidate = read; merge = reading;
  }
  async function openCandidate(candidateId: string): Promise<null> {
    await show(await api.inspectImportedSkillUpdate({ candidateId }));
    return null;
  }
  /** Keep a newer update the moment it is read (Issue #1410 item 27): it stays an inert candidate until adopted. */
  async function keepUpdate(read: ImportedSkillUpdateCheckProjection): Promise<string> {
    const kept = await api.checkImportedSkillUpdate({ skillId: read.skillId, keep: read.acquisition.acquisitionId });
    updateCheck = null;
    if (kept?.candidate == null || !root.isConnected) return IMPORTED_SKILL_UPDATE_STATUS.discarded;
    await show(kept.candidate);
    await refresh(kept.candidate.adoptedRevisionId ?? projection.revision?.revisionId ?? null);
    return kept.candidate.status === 'adopted' ? IMPORTED_SKILL_UPDATE_STATUS.keptAdopted : IMPORTED_SKILL_UPDATE_STATUS.keptOpen;
  }
  /** REUSE-021 for an update: the same disclosure as an import, against the Skill it would update, before anything is kept. */
  function updateCheckPanel(read: ImportedSkillUpdateCheckProjection): HTMLElement {
    const panel = el('article'); panel.className = 'imported-skill-detail'; panel.dataset['skillUpdateCheck'] = read.acquisition.acquisitionId;
    const disclosed = read.acquisition;
    const title = el('h4', importedSkillUpdateCheckTitle(read)); title.tabIndex = -1;
    panel.append(title, el('p', importedSkillUpdateRelationLine(read.relation)));
    for (const line of importedSkillUpdateSourceLines(disclosed)) if (line !== '') panel.append(el('p', line));
    const files = el('ul');
    for (const file of disclosed.files) files.append(el('li', importedSkillUpdateSourceFileLine(file)));
    panel.append(el('h5', IMPORTED_SKILL_UPDATE_HEADINGS.files), files);
    panel.append(el('h5', IMPORTED_SKILL_UPDATE_HEADINGS.conversion));
    for (const line of importedSkillDisclosureLines(disclosed)) panel.append(el('p', line));
    if (projection.rule?.active) panel.append(el('p', importedSkillRuleActiveLine(projection.rule.since)));
    for (const problem of disclosed.problems) panel.append(el('p', problem));
    for (const line of importedSkillCeilingLines(disclosed.ceiling)) panel.append(el('p', line));
    const keep = button(IMPORTED_SKILL_UPDATE_ACTIONS.keep, 'keep-update', () => keepUpdate(read));
    keep.disabled ||= read.relation !== 'newer' || !disclosed.keepable;
    panel.append(keep, button(IMPORTED_SKILL_UPDATE_ACTIONS.discard, 'discard-update', async () => { updateCheck = null; return IMPORTED_SKILL_UPDATE_STATUS.discarded; }));
    return panel;
  }
  /** The three-way reconciliation of one candidate, its findings, and the editor's choices (REUSE-033). */
  function candidatePanel(read: ImportedSkillUpdateCandidateProjection, revision: ImportedSkillRevisionProjection): HTMLElement {
    const panel = el('article'); panel.className = 'imported-skill-detail'; panel.dataset['skillCandidate'] = read.candidateId;
    panel.dataset['skillDisposition'] = read.disposition; panel.dataset['skillCandidateStatus'] = read.status;
    const title = el('h4', importedSkillUpdateCandidateLine(read)); title.tabIndex = -1;
    panel.append(title);
    const summary = el('ul'); summary.className = 'imported-skill-three-way';
    for (const line of importedSkillThreeWayLines(read)) summary.append(el('li', line));
    panel.append(el('h5', IMPORTED_SKILL_UPDATE_HEADINGS.threeWay), summary);
    const files = el('ul'); files.className = 'imported-skill-update-files';
    for (const file of read.files) {
      const item = el('li'); item.dataset['skillFile'] = file.path; item.dataset['skillFileChange'] = file.change;
      item.append(el('span', importedSkillUpdateFileLine(file.path, file.change)));
      if (merge !== null) item.append(...merge.fileNodes(file, busy));
      files.append(item);
    }
    panel.append(el('h5', IMPORTED_SKILL_UPDATE_HEADINGS.perFile), files);
    const disposition = el('p', importedSkillUpdateDispositionLine(read.disposition)); disposition.dataset['skillDispositionLine'] = read.disposition;
    panel.append(disposition, el('p', importedSkillUpdateValidatorLine(read.validator.state)));
    for (const [heading, lines] of [[IMPORTED_SKILL_UPDATE_HEADINGS.validation, read.validator.state === 'validated' ? [] : read.validator.reasons], [IMPORTED_SKILL_UPDATE_HEADINGS.authority, read.authorityChanges.map(importedSkillAuthorityLine)], [IMPORTED_SKILL_UPDATE_HEADINGS.conflicts, read.conflicts]] as const) {
      if (lines.length === 0) continue;
      const list = el('ul'); for (const line of lines) list.append(el('li', line));
      panel.append(el('h5', heading), list);
    }
    if (read.conflicts.length > 0) panel.append(el('p', IMPORTED_SKILL_UPDATE_CONFLICT_NOTE));
    panel.append(el('p', importedSkillUpdateStatusLine(read)), el('p', IMPORTED_SKILL_UPDATE_NOT_ENABLED));
    const reading = merge;
    const notice = reading?.notice() ?? null;
    if (notice !== null) panel.append(notice);
    if (read.status === 'open' && !read.stale) {
      if (reading?.open === true) {
        // The items above are what 采用 accepts (Issue #1410 item 27): said beside it, never a box to tick first.
        if (reading.acceptItems.length > 0) panel.append(el('p', IMPORTED_SKILL_UPDATE_ACCEPT_LABEL));
        panel.append(button(IMPORTED_SKILL_UPDATE_ACTIONS.adopt, 'adopt', async () => {
          const adopted = await reading.adopt();
          // Adopted or not, the candidate is read again: it may have been settled or left behind elsewhere, which the reading then says.
          candidate = await api.inspectImportedSkillUpdate({ candidateId: read.candidateId });
          if (adopted === null) return null;
          merge = null;
          await refresh(adopted.revisionId);
          return IMPORTED_SKILL_UPDATE_STATUS.adopted;
        }));
      }
      panel.append(button(IMPORTED_SKILL_UPDATE_ACTIONS.dismiss, 'dismiss', async () => { await show(await api.dismissImportedSkillUpdate({ candidateId: read.candidateId })); await refresh(revision.revisionId); return IMPORTED_SKILL_UPDATE_STATUS.dismissed; }));
    }
    panel.append(button(IMPORTED_SKILL_UPDATE_ACTIONS.close, 'close-candidate', async () => { candidate = null; merge = null; return null; }));
    return panel;
  }
  /** REUSE-034: one revocable rule per Skill, created with its confirmation line. */
  function rulePanel(revision: ImportedSkillRevisionProjection): HTMLElement {
    const rule = projection.rule;
    const section = el('section'); section.dataset['skillRule'] = rule?.active === true ? 'active' : 'inactive';
    section.append(el('h5', IMPORTED_SKILL_RULE_HEADING), el('p', IMPORTED_SKILL_RULE_SCOPE));
    if (rule === null) return section;
    if (rule.active) {
      section.append(el('p', importedSkillRuleActiveLine(rule.since)),
        button(IMPORTED_SKILL_RULE_REVOKE_LABEL, 'rule-revoke', async () => { await api.revokeImportedSkillUpdateRule({ skillId: revision.skillId }); await inspect(revision.revisionId); return IMPORTED_SKILL_UPDATE_STATUS.ruleRevoked; }));
      return section;
    }
    section.append(el('p', IMPORTED_SKILL_RULE_INACTIVE));
    // What the rule does is said beside 创建 (Issue #1410 item 27); creating it is the confirmation.
    section.append(el('p', importedSkillRuleConfirmLine(rule.confirmation)));
    const create = button(IMPORTED_SKILL_RULE_CREATE_LABEL, 'rule-create', async () => {
      await api.createImportedSkillUpdateRule({ skillId: revision.skillId, confirmation: rule.confirmation });
      await inspect(revision.revisionId); return IMPORTED_SKILL_UPDATE_STATUS.ruleCreated;
    });
    section.append(create);
    return section;
  }
  /** REUSE-035: the revisions of the Skill, the current one marked, and a way back to any earlier one. */
  function historyPanel(revision: ImportedSkillRevisionProjection): HTMLElement {
    const section = el('section'); section.append(el('h5', IMPORTED_SKILL_HISTORY_HEADING));
    const list = el('ul'); list.className = 'imported-skill-history';
    for (const entry of projection.history) {
      const item = el('li'); item.dataset['skillRevision'] = entry.revisionId; item.dataset['skillCurrent'] = String(entry.current);
      item.append(el('span', importedSkillHistoryLine(entry)));
      if (entry.revisionId !== revision.revisionId) item.append(button(IMPORTED_SKILL_UPDATE_ACTIONS.inspectRevision, 'inspect-revision', () => view(entry.revisionId)));
      if (!entry.current) {
        item.append(button(IMPORTED_SKILL_UPDATE_ACTIONS.rollback, 'rollback', async () => { const back = await api.rollbackImportedSkill({ skillId: revision.skillId, revisionId: entry.revisionId }); viewed = null; await refresh(back.revisionId); return IMPORTED_SKILL_UPDATE_STATUS.rolledBack; }));
      }
      list.append(item);
    }
    section.append(list, el('p', IMPORTED_SKILL_HISTORY_NOT_RESTORED));
    return section;
  }
  /** An earlier version's files, read as text and never as markup. */
  function revisionView(revision: ImportedSkillRevisionProjection): HTMLElement {
    const panel = el('article'); panel.className = 'imported-skill-detail'; panel.dataset['skillRevisionView'] = revision.revisionId;
    const entry = projection.history.find((row) => row.revisionId === revision.revisionId);
    const title = el('h4', entry === undefined ? importedSkillRevisionLine(revision) : importedSkillHistoryLine(entry)); title.tabIndex = -1;
    panel.append(title);
    for (const file of revision.workingFiles) {
      const member = el('details'); member.append(el('summary', file.path));
      member.append(el('pre', new TextDecoder().decode(Uint8Array.from(atob(file.base64), (value) => value.charCodeAt(0)))));
      panel.append(member);
    }
    panel.append(button(IMPORTED_SKILL_UPDATE_ACTIONS.close, 'close-revision', async () => { viewed = null; return null; }));
    return panel;
  }
  function render(): void {
    const revision = projection.revision;
    if (revision === null) { root.replaceChildren(); return; }
    // 检查更新 (Issue #89): the check, its candidates, the rule, and the way back.
    const updates = el('section'); updates.dataset['skillUpdates'] = revision.skillId;
    updates.append(el('h5', IMPORTED_SKILL_UPDATE_HEADING), el('p', IMPORTED_SKILL_UPDATE_BOUNDARY),
      button(IMPORTED_SKILL_UPDATE_CHECK_LABEL, 'check-update', async () => {
        const read = await api.checkImportedSkillUpdate({ skillId: revision.skillId, kind: 'zip' });
        if (read === null || !root.isConnected) return null;
        if (read.relation === 'newer' && read.acquisition.keepable) return keepUpdate(read);
        updateCheck = read;
        return IMPORTED_SKILL_UPDATE_STATUS.disclosed;
      }),
      button(IMPORTED_SKILL_UPDATE_CHECK_DIRECTORY_LABEL, 'check-update-directory', async () => {
        const read = await api.checkImportedSkillUpdate({ skillId: revision.skillId, kind: 'directory' });
        if (read === null || !root.isConnected) return null;
        if (read.relation === 'newer' && read.acquisition.keepable) return keepUpdate(read);
        updateCheck = read;
        return IMPORTED_SKILL_UPDATE_STATUS.disclosed;
      }));
    if (projection.candidates.length === 0) updates.append(el('p', IMPORTED_SKILL_UPDATE_NONE));
    const candidates = el('ul'); candidates.className = 'imported-skill-candidates';
    for (const summary of projection.candidates) {
      const item = el('li'); item.dataset['skillCandidateId'] = summary.candidateId; item.dataset['skillDisposition'] = summary.disposition; item.dataset['skillCandidateStatus'] = summary.status;
      item.append(el('span', importedSkillUpdateCandidateLine(summary)), button(IMPORTED_SKILL_UPDATE_ACTIONS.open, 'open-candidate', () => openCandidate(summary.candidateId)));
      candidates.append(item);
    }
    updates.append(candidates);
    if (updateCheck !== null && updateCheck.skillId === revision.skillId) updates.append(updateCheckPanel(updateCheck));
    if (candidate !== null && candidate.skillId === revision.skillId) updates.append(candidatePanel(candidate, revision));
    updates.append(rulePanel(revision), historyPanel(revision));
    if (viewed !== null && viewed.skillId === revision.skillId) updates.append(revisionView(viewed));
    // The record's own identities and the conversion report of the import: the developer layer's alone (ADR 0090 §2).
    const record = el('details'); record.append(el('summary', '查看技术详情'),
      el('p', importedSkillIdentityLine(revision)), el('p', `来源：${revision.sourcePath}`),
      el('p', `来源快照：${revision.snapshotId} · SHA-256 ${revision.snapshotSha256}`), el('p', `工作修订：${revision.revisionId} · SHA-256 ${revision.workingSha256}`));
    for (const [key, label] of [['preserved', '保留'], ['mapped', '确定性映射'], ['reviewRequired', '需要审查'], ['unsupported', '不支持']] as const) {
      record.append(el('p', `转换报告 · ${label}：${revision.conversion[key].join('；') || '无'}`));
    }
    for (const reason of revision.reasons) record.append(el('p', reason));
    root.replaceChildren(updates, technicalDisclosure(record));
  }
  return { async load(revisionId) { await inspect(revisionId); if (root.isConnected) render(); } };
}
