import { REVIEW_FINDING_SEVERITIES, REVIEW_FINDING_SEVERITY_LABELS, REVIEW_FINDING_STATUSES, REVIEW_FINDING_STATUS_LABELS,
  type ReviewFindingPageRequest, type ReviewFindingProjection, type ReviewRunCategoryProjection, type ReviewRunProjection, type ReviewWorkspaceProjection,
} from '../shared/protocol.js';
import { reviewExcludedHeading, REVIEW_FILTER_ALL, REVIEW_FILTER_LABELS, REVIEW_NO_FILTERED_FINDINGS, reviewNoFindingsLine, earlierFindings,
  REVIEW_RESULTS_HEADING, reviewFilteredLine, reviewShownLine, reviewTotalLine, type ReviewAction } from './review-labels.js';
import { TASK_SELECTED_CHAPTER_NOT_LOADED, taskPageMore } from './analysis-paging-labels.js';
import { technicalWords } from './technical-layer.js';
import { filterChoices, enhanceSelect } from './components/controls.js';

export type Filters = Omit<ReviewFindingPageRequest, 'findingsAfterOrdinal' | 'excludedAfterOrdinal'>;
type FilterName = 'category' | 'severity' | 'status' | 'chapter';
const FILTER_KEYS: Readonly<Record<FilterName, keyof Filters>> = {
  category: 'categoryId',
  severity: 'severity',
  status: 'status',
  chapter: 'chapterBlockId',
};
export const CHAPTER_PAGE_PATH = 'scopeOptions.chapters.chapters';

/** A draw owns only the list and its controls. The workspace owns the query, reads and decisions. */
interface ListHost {
  el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K];
  headingId: string;
  query: { filters: Filters; pages: number };
  holdForWork(...controls: Array<HTMLButtonElement | HTMLSelectElement>): void;
  actionButton(action: ReviewAction, tone: 'secondary' | 'quiet', run: () => void, label?: string): HTMLButtonElement;
  refresh(force: boolean): void;
  pagesReading: ReadonlySet<string>;
  pageFailures: ReadonlyMap<string, string>;
  readPartPage(path: string, focus: string): void;
  pageFailedNode(reason: string): HTMLElement;
  excludedOpen: boolean;
  setExcludedOpen(value: boolean): void;
  moreExcluded(): void;
  openRun(id: string): void;
  renderGroup(run: ReviewRunProjection, category: ReviewRunCategoryProjection, findings: readonly ReviewFindingProjection[]): HTMLElement;
  batch: string | undefined;
  applied: string | undefined;
}

export function findingList(next: ReviewWorkspaceProjection, run: ReviewRunProjection, host: ListHost): HTMLElement {
  const { el, headingId, query, holdForWork, actionButton, refresh, pagesReading, pageFailures, readPartPage, pageFailedNode,
    excludedOpen, openRun, renderGroup } = host;
  const section = el('section', 'review-results review-findings-first');
  const heading = el('h5', undefined, `${REVIEW_RESULTS_HEADING} · ${reviewTotalLine(run.findingCounts)}`);
  heading.id = headingId;
  section.setAttribute('aria-labelledby', headingId);
  heading.classList.add('visually-hidden');
  section.append(heading);
  const filters = el('div', 'review-filters');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', '筛选发现');
  const filterSelect = (name: FilterName, choices: ReadonlyArray<readonly [string, string]>): HTMLElement => {
    const label = el('div', 'review-filter');
    label.append(el('span', undefined, REVIEW_FILTER_LABELS[name]));
    if (name === 'chapter') {
      const native = document.createElement('select');
      native.setAttribute('aria-label', REVIEW_FILTER_LABELS[name]);
      for (const [value, text] of [['', REVIEW_FILTER_ALL], ...choices]) native.append(new Option(text, value));
      native.value = query.filters.chapterBlockId ?? '';
      holdForWork(native);
      native.dataset['reviewFilter'] = name;
      native.addEventListener('change', () => { query.filters = { ...query.filters, chapterBlockId: native.value || null }; query.pages = 1; refresh(true); });
      label.append(native);
      enhanceSelect(native);
    } else {
      const choicesWithCounts = choices.map(([value, label]) => [value, `${label} ${name === 'severity' ? run.findingCounts[value as 'must' | 'should' | 'note'] : name === 'status' ? run.findingCounts[value as 'pending' | 'handled' | 'ignored'] : ''}`.trim()] as const);
      const select = filterChoices({ label: REVIEW_FILTER_LABELS[name], choices: [['', `${REVIEW_FILTER_ALL} ${run.findingCounts.pending + run.findingCounts.handled + run.findingCounts.ignored}`], ...choicesWithCounts],
        value: query.filters[FILTER_KEYS[name]] ?? '', disabled: false,
        change: (value) => {
          query.filters = { ...query.filters, [FILTER_KEYS[name]]: value === '' ? null : value } as Filters;
          query.pages = 1;
          refresh(true);
        },
      });
      select.dataset['reviewFilter'] = name;
      holdForWork(...select.querySelectorAll('button'));
      label.append(select);
    }
    return label;
  };
  const chapterPage = next.listPages?.[CHAPTER_PAGE_PATH];
  const chapterChoices: Array<readonly [string, string]> = next.scopeOptions.chapters.chapters.map((chapter) => [chapter.blockId, chapter.title] as const);
  // A chapter chosen from a later page stays chosen while the choices here are read only in part (Issue #996).
  const chosenChapter = query.filters.chapterBlockId;
  if (chapterPage?.nextOrdinal != null && chosenChapter !== null && !chapterChoices.some(([blockId]) => blockId === chosenChapter)) {
    chapterChoices.push([chosenChapter, TASK_SELECTED_CHAPTER_NOT_LOADED]);
  }
  filters.append(
    filterSelect('severity', REVIEW_FINDING_SEVERITIES.map((severity) => [severity, REVIEW_FINDING_SEVERITY_LABELS[severity]] as const)),
    filterSelect('status', REVIEW_FINDING_STATUSES.map((status) => [status, REVIEW_FINDING_STATUS_LABELS[status]] as const)),
    filterSelect('chapter', chapterChoices),
  );
  if (chapterPage !== undefined && chapterPage.nextOrdinal !== null) {
    const more = el('button', 'secondary', taskPageMore('章节', chapterPage.shown, chapterPage.total));
    more.type = 'button';
    more.dataset['reviewFilter'] = 'chapter-page';
    more.disabled = pagesReading.has(CHAPTER_PAGE_PATH);
    holdForWork(more);
    more.addEventListener('click', () => readPartPage(CHAPTER_PAGE_PATH, '[data-review-filter="chapter"]'));
    // The control is found by its list, as every list's 显示更多 is.
    const holder = el('span', 'review-chapter-page');
    holder.dataset['reviewPage'] = CHAPTER_PAGE_PATH;
    holder.append(more);
    const failure = pageFailures.get(CHAPTER_PAGE_PATH);
    if (failure !== undefined) holder.append(pageFailedNode(failure));
    filters.append(holder);
  }
  if (query.filters.categoryId !== null) {
    const all = actionButton('all-categories', 'quiet', () => { query.filters.categoryId = null; query.pages = 1; refresh(true); }, '全部类别');
    filters.prepend(all);
  }
  section.append(filters);
  if ((run.excludedTotal ?? 0) > 0) {
    const details = el('details', 'review-excluded');
    details.open = excludedOpen;
    details.addEventListener('toggle', () => { host.setExcludedOpen(details.open); });
    details.append(el('summary', '', reviewExcludedHeading(run.excludedTotal ?? 0)));
    for (const finding of run.excluded ?? []) {
      const item = el('div', 'review-excluded-entry');
      item.style.overflowWrap = 'anywhere';
      item.append(el('strong', undefined, `${finding.categoryLabel} · ${finding.reasonLabel}${technicalWords(` · 单元 ${finding.unitOrdinal}${finding.textPart === undefined ? '' : ` · 原文 ${finding.textPart.index}/${finding.textPart.total}`} · ${finding.reasonCode}`)}`),
        el('blockquote', undefined, finding.text));
      details.append(item);
    }
    if (run.excludedTruncated) {
      const more = el('button', 'secondary', '显示更多未列为发现的条目');
      more.type = 'button';
      more.addEventListener('click', host.moreExcluded);
      details.append(more);
    }
    section.append(details);
  }
  const filtered = Object.values(query.filters).some((value) => value !== null);
  if (filtered || run.findings.length === 0) {
    const empty = run.findings.length === 0 ? (filtered ? REVIEW_NO_FILTERED_FINDINGS : reviewNoFindingsLine(run)) : null;
    const filter = filtered ? reviewFilteredLine(run.findingsTotal) : null;
    const status = [filter, empty].filter((line): line is string => line !== null).map((line) => line.replace(/。$/u, '')).join('；');
    // Unfiltered, an empty Run says only that it has no findings: 「已显示 0 / 0 条」 would say nothing more.
    filters.append(el('span', `${filtered ? 'review-filtered' : ''}${empty === null ? '' : ' review-no-findings'}`.trim(), `${filtered ? `${reviewShownLine(run.findings.length, run.findingsTotal)} ` : ''}${status}。`));
  }
  for (const entry of earlierFindings(run)) {
    const earlier = el('p', 'attention-note review-earlier-findings', entry.line);
    earlier.append(' ', actionButton('open-earlier', 'quiet', () => openRun(entry.reviewRunId), entry.open));
    section.append(earlier);
  }
  for (const category of run.categories) {
    const findings = run.findings.filter((finding) => finding.categoryId === category.categoryId);
    // A category with nothing on show draws no heading: none found, or none matching the filters with every page read.
    const nothingShown = category.findingsCount === 0 || findings.length === 0 && !run.findingsTruncated;
    if (nothingShown && host.batch !== category.categoryId && host.applied !== category.categoryId) continue;
    section.append(renderGroup(run, category, findings));
  }
  if (run.findingsTruncated) {
    const more = el('div', 'button-row review-more');
    const button = actionButton('more-findings', 'secondary', () => {
      query.pages += 1;
      refresh(true);
    });
    holdForWork(button);
    button.append(` · ${reviewShownLine(run.findings.length, run.findingsTotal)}`);
    more.append(button);
    section.append(more);
  }
  return section;
}
