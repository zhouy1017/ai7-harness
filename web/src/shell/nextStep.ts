import type { NextStep } from "../generated/NextStep";
import type { ServiceError } from "../generated/ServiceError";
import { errorText } from "./errorText";

export type Button = [label: string, act: () => unknown];

/** 页面上方的一条提示。 */
export interface Notice {
  text: string;
  buttons: Button[];
}

/** 每一种下一步的按钮上写什么。协议里加了下一步而这里没有，就编译不过。 */
const LABELS: Record<NextStep, string> = {
  retry: "再试一次",
  reconnect: "重新连接",
  restart_app: "重新打开软件",
  split_content: "分成几次来做",
  refresh_compare: "看看现在的样子",
  check_result: "查一下结果",
  save_copy: "把文字另存成文件",
  dismiss: "知道了",
  check_status: "查一下现在的情况",
  fill_credential: "填写密钥",
  use_replace: "替换原来的密钥",
  choose_another_package: "换一份备份包",
  choose_another_file: "换一个文件",
  choose_another_place: "换个地方存",
  choose_another_book: "重新选一本书",
  set_up_model: "去设置里配模型",
  see_task: "看那个任务",
  see_sends: "看发送记录",
  set_up_search: "去设置里配联网搜索",
  start_review: "去做全面审阅",
};

type Unopened = Extract<ServiceError, { code: "STORAGE_FAILED" }>["reason"];

/**
 * 书库没能打开时，和平常说法不一样的几种：服务不会再试第二次，都要重新打开软件才算数，
 * 恢复这时也做不了。没有列的照平常的说。
 */
const UNOPENED: Partial<Record<Unopened["kind"], string>> = {
  nothing_written:
    "书库这次没有打开成，内容都还在。关掉软件，看看磁盘还有没有空间，再重新打开。",
  unreadable:
    "本机保存的内容读不出来。暂时打不开稿件，软件没有去改动它。关掉软件，重新打开；还是这样，看看本机账号能不能读写软件放书稿的文件夹。",
  unknown_format:
    "认不出这份内容是什么软件存的。为了不弄坏它，这里没有打开。关掉软件，重新打开；还是这样，先不要动那些文件，请人看一看。",
  disk_low:
    "磁盘快满了，书库没有打开，内容都还在。清理一下磁盘，再重新打开软件。",
  damaged:
    "保存的内容有损坏。软件没有去改动它。关掉软件，重新打开；打开以后只让从备份恢复的话，照着做。",
};

/** 书库打不开的原因和下一步。提示和书库页、设置页说的是这同一句。 */
export function unopened(error: ServiceError): string {
  const own =
    error.code === "STORAGE_FAILED" ? UNOPENED[error.reason.kind] : undefined;
  if (own) return own;
  const { what, impact, action } = errorText(error);
  return what + impact + action;
}

/** 各种下一步在这里怎么做。没有给的，说明这一处做不了，不出按钮，只留文案里的话。 */
export type Steps = Partial<Record<NextStep, () => unknown>>;

/** 出错的提示：文案加上做得到的那一步。 */
export function errorNotice(error: ServiceError, steps: Steps): Notice {
  const { what, impact, action } = errorText(error);
  const act = steps[error.next];
  return {
    text: what + impact + action,
    buttons: act ? [[LABELS[error.next], act]] : [],
  };
}
