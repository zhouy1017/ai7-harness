/**
 * The words of 换模型试读 (#1937; editor-surfaces §13.9). They speak of this one time, never of a better model, and name no route,
 * version or record identity.
 */
export const COMPARISON_ENTRY = '换模型试读…';
export const COMPARISON_HEADING = '换模型试读';
export const COMPARISON_SCOPE = '只读这几处，不代表全书。原来的结果保留，不会重跑。';
export const COMPARISON_PASSAGES = '要读的原文';
export const COMPARISON_PASSAGES_READ = '读过的原文';
export const comparisonPassageName = (position: number, related: boolean): string => `第 ${position} 段 · ${related ? '相关段落' : '有分歧的段落'}`;
export const comparisonOmitted = (count: number): string => `另有 ${count} 段相关文字没有带上。`;
export const COMPARISON_MODEL = '换用的模型';
export const COMPARISON_EFFORT = '思考强度';
export const COMPARISON_MODEL_PLACEHOLDER = '请选择';
export const COMPARISON_NO_MODEL = '没有别的可用模型。请在「设置 › 模型服务」连接后再来。';
export const COMPARISON_HIDE_NAMES = '先隐藏模型名再比较';
export const COMPARISON_LOADING = '正在读取…';
export const COMPARISON_LOAD_FAILED = '没有读到试读所需的信息。没有发送任何内容。';
export const COMPARISON_REREAD = '重新读取';
export const COMPARISON_START = '开始试读';
export const COMPARISON_CANCEL = '取消';
export const comparisonRecipientLine = (provider: string, model: string): string => `以上原文和原来的审阅要求会发给「${provider}」的 ${model}。`;
export const comparisonUsageLine = (amount: string | null): string => `预计用量：${amount === null ? '未知' : `估算上限 ${amount} Token`}。Token 是模型计算用量的单位，包含读入和回答，不能直接换算成字数。`;
export const COMPARISON_RUNNING = '正在试读。可以先收起，读完后在这条意见的「⋯」里查看。';
export const COMPARISON_STOP_NOTE = '停止后不会重发；已经发出的内容收不回来，仍可能产生用量。';
export const COMPARISON_STOP = '停止试读';
export const COMPARISON_STOPPING = '正在停止…';
export const COMPARISON_STOPPED = '已停止试读。';
export const COMPARISON_STOPPED_UNSENT = '已停止，没有发送任何内容。';
export const COMPARISON_STOP_FAILED = '没能停止试读。请重新打开查看。';
export const COMPARISON_READY = '试读读完了，可以在这条意见的「⋯」里查看。';
export const COMPARISON_UNKNOWN = '结果不明：内容可能已经发出，但没有收到完整回答。请先核对服务商记录，避免重复计费。';
export const COMPARISON_UNREADABLE = '这次的回答读不出结果。原来的结果没有变化。';
export const comparisonFailed = (reason: string | null): string => `这次没有读完：${reason ?? '模型服务没有说明原因。'}原来的结果没有变化。`;
export const comparisonModelOption = (model: string, channel: string): string => `${model} · ${channel}`;
/** On the card itself while the panel is put away. */
export const COMPARISON_CARD_RUNNING = '正在换模型试读。';
export const COMPARISON_CARD_READY = '换模型试读已经读完。';
export const COMPARISON_CARD_OPEN = '查看试读';
export const COMPARISON_CARD_CONCEALED = '正在隐藏模型名比较，先不显示原来的改法。';
export const COMPARISON_START_FAILED = '试读没有开始，没有发送任何内容。';
export const COMPARISON_AGAIN = '再试读一次…';
export const COMPARISON_STALE = '原文在这之后改过。结果可以看，不能用到现在的文字上。';

export const COMPARISON_VERDICTS = {
  'same-conditions': '只换了模型，其他条件相同。',
  'to-check': '有条件还没有可靠记录，标为「待核对」。',
  'not-comparable': '不可直接比较',
} as const;
export const COMPARISON_NOT_COMPARABLE_WHY = '除了模型，还有这些不同或待核对：';
export const COMPARISON_CONDITIONS = '两次的条件';
export const COMPARISON_CONDITION_STATES = { same: '相同', stated: '已说明', different: '不同', 'to-check': '待核对' } as const;
export const COMPARISON_FIRST = '第一次';
export const COMPARISON_SECOND = '这次';
/** With the names hidden neither column says which reading it is. */
export const COMPARISON_HIDDEN_NAMES = ['结果甲', '结果乙'] as const;
export const COMPARISON_SHOW_NAMES = '显示模型名';
export const COMPARISON_QUOTE = '原文';
export const COMPARISON_NOT_MENTIONED = '没有提到这一处。';
export const COMPARISON_NO_REPLACEMENT = '只说明问题，没有给出改法。';
export const COMPARISON_DELETE = '（删去这段文字）';
export const COMPARISON_SAME_WORDING = '两次改法相同。';
export const COMPARISON_NOTHING_FOUND = '两次都没有提出意见。';
export const COMPARISON_KEPT_ALONE = '两次都没有动到你保留或锁定的地方。';
export const comparisonTouches = (reason: string): string => `动到了你保留的地方：${reason}`;
export const COMPARISON_MANUAL = '还要你来做的';
export const COMPARISON_USE = '用这一条';
export const COMPARISON_NOT_USABLE = '这一条不能直接放进卡片，请对照原文处理。';
export const COMPARISON_USE_MOVED = '原文或这条意见刚有变化，没有采用。请重新查看。';
export const COMPARISON_REDO = '对所选章节重做…';
export const COMPARISON_REDO_OPENED = '已按这一章打开新建审阅。请在那里选择模型，并重新看用量。';
export const COMPARISON_END = '结束';
export const COMPARISON_CLOSE = '收起';

/** The card's own writing step, opened with the words of a trial for the editor to change or confirm. */
export const COMPARISON_APPLY_LABEL = '改成';
export const COMPARISON_APPLY_HINT = '可以先改一改。确认后写进稿件，能撤销。';
