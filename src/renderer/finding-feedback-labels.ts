/**
 * The words of the review card's feedback region (#1770 C2; editor-surfaces §4). Editor language only: no model, route,
 * version or record identity is said here, in ordinary or developer mode.
 */
export const FEEDBACK_ENTRY = '反馈';
/** The entry of a finding already decided: its dialogue stays readable, nothing more can be sent. */
export const FEEDBACK_ENTRY_SETTLED = '反馈记录';
export const FEEDBACK_HEADING = '反馈与修正';
export const FEEDBACK_CLOSE = '收起';
export const FEEDBACK_LOADING = '正在读取反馈记录…';
export const FEEDBACK_LOAD_FAILED = '无法读取反馈记录。';
export const FEEDBACK_REREAD = '重新读取';
export const FEEDBACK_EMPTY = '还没有反馈。可以追问原因，或指出哪里不对。';
export const FEEDBACK_EMPTY_SETTLED = '这条发现没有反馈记录。';

export const FEEDBACK_STALE = '原文已变：不能再发送反馈，也不能应用这些版本。请重新审阅这一段。';
export const FEEDBACK_SETTLED = '这条发现已处理，下面的反馈记录只供查看。';
export const feedbackAdoptedLine = (version: string): string => `已采纳${version}。不能再应用其他版本，记录保留。`;
/** The adoption stands in the record after its Apply was undone: the card is pending again, and this region stays closed to more. */
/**
 * The Apply was undone on the manuscript and the card is pending again, but the adoption is the finding's one and stays: 原建议
 * can be applied again by the card's own 接受并应用; an adopted 修正 cannot, and that button is refused for it as well.
 */
export const FEEDBACK_ORIGINAL_UNDONE = '这次应用后来已撤销。这条发现不再接收反馈；要再次应用原建议，请用卡片上的「接受并应用」。';
export const feedbackRevisionUndone = (version: string): string =>
  `对${version}的这次应用后来已撤销。这条发现不再接收反馈，也不能再次应用；卡片上的「接受并应用」同样会被拒绝。`;

export const FEEDBACK_HISTORY_NAME = '反馈记录';
/** Said to a screen reader on the record: it is one Tab stop however long it is. */
export const FEEDBACK_HISTORY_KEYS = '用上下方向键在各条之间移动';
export const FEEDBACK_QUESTION = '你的反馈';
export const FEEDBACK_ANSWER = 'AI 回复';
export const FEEDBACK_WAITING = '已发送，正在等待回复…';
export const FEEDBACK_UNKNOWN = '这次发送的结果不确定，可能没有收到回复。不会自动重发。';
export const FEEDBACK_RESEND = '重新发送这条';
export const feedbackAboutLine = (version: string): string => `针对：${version}`;
export const feedbackRevisedLine = (version: string): string => `给出了${version}`;

export const FEEDBACK_COMPOSER_LABEL = '追问原因，或指出哪里不对';
export const FEEDBACK_COMPOSER_HINT = 'Ctrl+Enter 发送';
export const FEEDBACK_SEND = '发送';
export const FEEDBACK_SEND_FAILED = '没有发送成功，请稍后再试。';
/** Neither the send nor a reread of the record succeeded: nothing is assumed and nothing is sent again. */
export const FEEDBACK_UNCONFIRMED = '无法确认这次操作的结果。请重新读取后再决定，不会自动重发。';
export const FEEDBACK_ANSWERED = '已收到回复。';
export const feedbackRevisedNotice = (version: string): string => `已收到回复，并给出${version}。`;

export const FEEDBACK_VERSIONS_HEADING = '版本对比';
export const FEEDBACK_VERSIONS_NAME = '选用版本，可退回任一版';
export const FEEDBACK_ORIGINAL = '原建议';
export const feedbackRevisionName = (ordinal: number): string => `修正 ${ordinal}`;
export const FEEDBACK_CURRENT = '当前';
export const FEEDBACK_ADOPTED_MARK = '已采纳';
export const FEEDBACK_OBSERVATION = '判断';
export const FEEDBACK_REPLACEMENT = '改为';
export const FEEDBACK_REPLACEMENT_DELETE = '建议删去这段文字';
export const FEEDBACK_REPLACEMENT_NONE = '没有给出替换文字';
export const FEEDBACK_ORIGINAL_IN_USE = '当前选用原建议。';
export const feedbackApplyLabel = (version: string): string => `接受并应用${version}`;
export const FEEDBACK_APPLYING = '正在应用…';
export const feedbackAppliedLine = (version: string): string => `已应用${version}，稿件已更新。`;
export const FEEDBACK_APPLY_FAILED = '没有应用成功，稿件没有改动。';
export const FEEDBACK_NOT_APPLICABLE = '这一版只有判断，没有可直接写入稿件的文字。';
export const FEEDBACK_ANNOTATION_ONLY = '这条是批注，版本只供对照；需要改稿时请先「转为修改建议」。';
export const FEEDBACK_APPLY_STALE = '原文已变，无法应用。';
export const FEEDBACK_BUSY_ELSEWHERE = '另一项操作正在进行，请稍后再试。';

export const FEEDBACK_REMEMBER = '记为长期偏好';
export const FEEDBACK_REMEMBERED = '已记为长期偏好';
export const FEEDBACK_REMEMBER_INELIGIBLE = '这条反馈暂不能用于学习。';
export const FEEDBACK_REMEMBER_FAILED = '没有记下，请稍后再试。';
