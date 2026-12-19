import { AUTHOR_CHANNEL_LABELS as channels } from '../shared/protocol/returned-agreement.js';
import type { AgreementAction, AgreementRef, AgreementSource, AgreementView, AuthorCommunication, RecordAgreementInput } from '../shared/protocol/returned-agreement.js';
import type { ReplySource, ReturnedFile, ReturnedReply, SentOutline } from '../shared/protocol/returned-threads.js';
import { returnTime, button, choice, field, node, note, problem, row, section, type ReturnPane } from './returned-workspace-controls.js';

const actions: Record<AgreementAction, string> = {
  propose: '登记提议', object: '记录异议', agree: '确认双方共识', retain: '尊重作者保留', escalate: '升级终审', reopen: '重开协商',
};

export function exchanges() {
  let outline: SentOutline | undefined;
  let replies: ReturnedReply[] = [];
  let agreement: AgreementView | undefined;
  let received: ReturnedFile | undefined;

  async function read(pane: ReturnPane) {
    const { api, key: { bookId, exportId } } = pane;
    const sent = await api.listSentOutlines({ bookId });
    if (!pane.current()) return;
    const match = sent.find(item => item.key.bookId === bookId && item.exportId === exportId && item.deliveredAt);
    if (!match) throw new Error('没有找到这次送达，请核对提纲记录。');
    const saved = await api.listReturnedReplies({ bookId, exportId });
    if (!pane.current()) return;
    outline = match;
    replies = saved.filter(item => item.exportId === exportId);
    if (agreement) agreement = await api.readAgreement(agreement.ref);
  }

  function view(pane: ReturnPane) {
    const { api, key: { bookId, exportId }, run } = pane;
    const area = section('作者回复与协商', note('按送达的批注核对。Word 署名只供参考，认领回复不代表同意。'));
    area.append(row(button('exchanges', '查看往来记录', () => run(() => read(pane))),
      button('receive', '取回 Word 回复…', () => run(async () => {
        const result = await api.chooseReturnedOutline({ bookId, exportId });
        if (!pane.current()) return;
        if ('outcome' in result) return '已取消取回，往来记录不变。';
        if (result.exportId !== exportId) throw new Error('文件与送达记录不符，请核对后重新选择。');
        received = result;
        await read(pane);
        return result.known ? '这份文件已读过，回复没有重复记录。' : '已取回回复，请核对来源。';
      }), outline?.threads === null)));
    if (!outline) return area;
    if (!outline.threads) area.append(note('这份提纲没有可回复批注，不能据此认领。请核对原送达。'));
    if (received) area.append(note(returnTime(received.receivedAt) + ' · 这次读到 ' + received.replies.length + ' 条回复'));
    if (replies.length === 0) area.append(note('尚未读到回复。'));
    const shown = new Set<string>();
    for (const thread of outline.threads ?? []) {
      const card = node('article');
      const { revisionId, runId } = outline.key;
      const ref: AgreementRef = { scope: { bookId, revisionId, runId }, exportId, threadId: thread.threadId };
      card.append(node('strong', thread.members.map(m => m.location).join('、')), node('blockquote', thread.words.join('\n')));
      if (received?.missingThreadIds.includes(thread.threadId)) card.append(problem('这次取回的文件缺少这处批注，原记录保留。'));
      const answers = replies.filter(r => r.threadId === thread.threadId);
      for (const reply of answers) {
        shown.add(reply.replyId);
        card.append(replyCard(pane, reply));
      }
      card.append(button('agreement', '核对协商记录', () => run(async () => { agreement = await api.readAgreement(ref); })));
      if (agreement?.ref.threadId === thread.threadId) card.append(agreementCard(pane, agreement, answers));
      area.append(card);
    }
    for (const reply of replies) if (!shown.has(reply.replyId)) area.append(replyCard(pane, reply));
    return area;
  }

  function replyCard(pane: ReturnPane, reply: ReturnedReply) {
    const { api, key: { bookId }, run, store } = pane;
    const card = node('article');
    const { replyId, revision, source } = reply;
    const by = source?.kind === 'author' ? '作者' : source?.label;
    card.append(node('strong', reply.state === 'held' ? '未对上 · 待认领' : by ? '已认领 · ' + by : '待认领'),
      note(['Word 署名 ' + (reply.authorLabel || '未署名'), returnTime(reply.writtenAt)].filter(Boolean).join(' · ')), node('blockquote', reply.body));
    for (const issue of reply.problems) card.append(problem(issue.message + issue.next));
    if (reply.incomplete) card.append(problem('回复含有未能显示的内容，请核对原文件。'));
    const other = field(store, 'writer:' + replyId, '其他回复人', source?.kind === 'other' ? source.label : '');
    const distinct = node('input');
    distinct.type = 'checkbox';
    function claim(next: ReplySource | null) {
      run(async () => {
        if (next?.kind === 'other' && !next.label) return '请写明其他回复人。';
        await api.confirmReturnedReply({ bookId, replyId, revision, source: next, ...(distinct.checked ? { distinct: true } : {}) });
        if (!pane.current()) return;
        other.clear();
        await read(pane);
        return next ? '已记录回复来源，协商结论不变。' : '已撤回认领，原回复仍在。';
      });
    }
    if (reply.state !== 'held') {
      if (reply.repeats.length && !source) {
        const check = node('label');
        check.append(distinct, ' 已核实这是文字相同的另一条回复');
        card.append(check);
      }
      if (source?.kind !== 'author') card.append(button('author', source ? '更正为作者' : '认领为作者回复', () => claim({ kind: 'author' })));
      card.append(other.el, button('other', source ? '更正为其他人' : '认领为其他人回复', () => claim({ kind: 'other', label: other.read() })));
    }
    if (source) card.append(button('unclaim', '撤回认领', () => claim(null)));
    return card;
  }

  function agreementCard(pane: ReturnPane, item: AgreementView, answers: ReturnedReply[]) {
    const { api, run, store } = pane;
    const { ref, revision: expectedRevision } = item;
    const card = node('div', '', 'workbench-surface');
    for (const event of item.history) {
      const source = event.source;
      const origin = source.kind === 'delivery' ? '已送达提纲' : source.kind === 'editor' ? '重开原因 · ' + source.reason
        : source.kind === 'reply' ? ['作者回复', returnTime(source.writtenAt), source.body].filter(Boolean).join(' · ')
        : [channels[source.channel], source.date, source.reference, source.words].join(' · ');
      card.append(node('strong', actions[event.action] + ' · ' + returnTime(event.recordedAt)), note(event.appliesTo + ' · 例外 ' + (event.exceptions || '无')), note(origin));
      if (event.sourceProblem) card.append(problem(event.sourceProblem));
    }
    if (item.lockedBy) card.append(problem('另一份提纲已谈定此项。请回到原送达的协商记录重开。' + item.lockedBy.appliesTo));
    else if (item.locked) card.append(note('已锁定。只有主动重开后才能更改。'));
    for (const changeId of item.reminders) {
      const evidence = item.premises.find(p => p.changeId === changeId);
      card.append(problem('依据变化，原约定仍在。' + (evidence?.changes.map(c => c.detail).join('') ?? '')),
        button('acknowledge', '知道了，不再提醒这次变化', () => run(async () => {
          agreement = await api.acknowledgeAgreement({ ref, expectedRevision, changeId });
        })));
    }
    if (!item.actions.length) return card;
    const id = ref.exportId + ':' + ref.threadId + ':';
    const reason = field(store, id + 'reason', '重开原因');
    const last = item.history.at(-1);
    const scope = field(store, id + 'scope', '约定适用范围', last?.appliesTo);
    const except = field(store, id + 'exceptions', '例外（没有可留空）', last?.exceptions);
    const author = answers.filter(r => r.state === 'claimed' && r.source?.kind === 'author' && !r.incomplete);
    const options = Object.keys(channels) as AuthorCommunication['channel'][];
    const source = choice('依据哪次沟通', [...author.map(r => '作者回复 · ' + returnTime(r.writtenAt) + ' ' + r.body), ...Object.values(channels)]);
    const date = field(store, id + 'date', '沟通日期（年-月-日）');
    const reference = field(store, id + 'reference', '可核对的出处');
    const words = field(store, id + 'words', '作者原话');
    if (item.actions.includes('reopen')) card.append(reason.el);
    else {
      card.append(scope.el, except.el);
      if (!item.actions.includes('propose')) {
        const details = node('details');
        details.append(node('summary', '另行沟通时填写'), date.el, reference.el, words.el);
        card.append(source.el, details);
      }
    }
    function record(action: AgreementAction) {
      run(async () => {
        const base = { ref, expectedRevision, clientCommandId: crypto.randomUUID() };
        const terms = { appliesTo: scope.read(), exceptions: except.read() };
        let input: RecordAgreementInput;
        if (action === 'reopen') input = { ...base, action, reason: reason.read() };
        else if (action === 'propose') input = { ...base, action, ...terms };
        else {
          const at = source.index(), reply = author[at], channel = options[at - author.length];
          if (!reply && !channel) throw new Error('请选择已认领的作者回复或另行沟通的方式。');
          const evidence: AgreementSource = reply ? { kind: 'reply', replyId: reply.replyId, revision: reply.revision }
            : { kind: 'communication', channel: channel!, date: date.read(), reference: reference.read(), words: words.read() };
          input = { ...base, action, ...terms, source: evidence };
        }
        agreement = await api.recordAgreement(input);
        if (!pane.current()) return;
        pane.invalidate();
        for (const entry of [scope, except, date, reference, words, reason]) entry.clear();
        return '已记录协商。请重新核对受影响的决定和提纲。';
      });
    }
    card.append(row(...item.actions.map(action => button(action, actions[action], () => record(action)))));
    return card;
  }
  return { view };
}
