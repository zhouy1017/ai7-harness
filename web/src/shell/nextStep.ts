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
};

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
