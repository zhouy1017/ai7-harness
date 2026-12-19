import type { ModelFavourites } from '../shared/preferences.js';
import type { ModelServiceSettingsProjection } from '../shared/protocol.js';
import { REVIEW_TIERS, REVIEW_TIER_LABELS, type ReviewModelTiers, type ReviewTier, type RuntimeExecutionConfig } from '../shared/runtime-execution-config.js';
import { createDispatchChooser } from './components/dispatch-chooser.js';

/** A deliberate Settings save is the only writer of the three review tiers. */
export function reviewTierSettings(settings: ModelServiceSettingsProjection, favourites: ModelFavourites, initial: ReviewModelTiers,
  save: (tiers: ReviewModelTiers) => Promise<void>): HTMLElement {
  const panel = document.createElement('section');
  const title = document.createElement('h3'); title.textContent = '审阅智能分配';
  const note = document.createElement('p'); note.textContent = '先选服务商，再选模型。智能分配按项目使用这些档位，缺少资料或未设置时会请你重新选择。';
  panel.append(title, note);
  const draft: Partial<Record<ReviewTier, Required<RuntimeExecutionConfig>>> = { ...initial };
  const purpose = { low: '错别字、体例与格式', medium: '事实核查、引用与书系一致性', high: '文学性与表达、按章通读与出版风险' };
  const status = document.createElement('p'); status.setAttribute('role', 'status');
  const choices = REVIEW_TIERS.map(tier => {
    const label = REVIEW_TIER_LABELS[tier];
    const row = document.createElement('div'); row.className = 'button-row';
    const purposeLabel = document.createElement('span'); purposeLabel.textContent = `${label}档 · ${purpose[tier]}`;
    const chooser = createDispatchChooser({ role: 'main-editorial', tierLabel: label, changed(config) {
      const { modelConnectionId, modelId, reasoningEffort } = config;
      if (modelConnectionId && modelId) draft[tier] = { modelConnectionId, modelId, reasoningEffort: reasoningEffort ?? 'off' };
      else delete draft[tier];
      status.textContent = '有未保存的选择。';
    } });
    chooser.render(settings, favourites, initial[tier] ?? {});
    row.append(purposeLabel, chooser.element); panel.append(row);
    return chooser;
  });
  const submit = document.createElement('button'); submit.type = 'button'; submit.textContent = '保存审阅档位';
  submit.addEventListener('click', () => {
    const problem = choices.map(choice => choice.problem()).find(Boolean);
    if (problem) { status.textContent = problem; return; }
    submit.disabled = true;
    const value = { ...draft };
    void save(value).then(() => {
      if (REVIEW_TIERS.every(tier => draft[tier] === value[tier])) status.textContent = '审阅档位已保存。';
    }, () => { status.textContent = '审阅档位未保存，请重试。'; }).finally(() => { submit.disabled = false; });
  });
  panel.append(submit, status);
  return panel;
}
