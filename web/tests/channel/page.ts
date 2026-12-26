// 正式的页面，只把壳换成测试进程里的那一个。不进产品。

import { mountPage } from "../../src/shell/page";
import { type Host, type Picked, toFailure } from "../../src/transport/host";
import type { FromPage, ToPage } from "../support/shell";

declare global {
  interface Window {
    /** 测试进程给的，见 `tests/support/shell.ts`。 */
    toShell: FromPage;
    fromShell: ToPage;
  }
}

const connections = new Map<number, (frame: Uint8Array) => void>();
let closeAsked = () => {};
window.fromShell = {
  frame: (connection, frame) =>
    connections.get(connection)?.(Uint8Array.from(frame)),
  askToClose: () => closeAsked(),
};

async function call<T>(message: Parameters<FromPage>[0]): Promise<T> {
  const { error, value } = await window.toShell(message);
  if (error) throw toFailure(error);
  return value as T;
}

const host: Host = {
  connect(onFrame, onCloseAsked) {
    const connection = connections.size + 1;
    connections.set(connection, onFrame);
    closeAsked = onCloseAsked;
    return call({ command: "connect", connection });
  },
  send: (frame) => call({ command: "send", frame: Array.from(frame) }),
  saveCopy: (name, text) => call({ command: "save_copy", name, text }),
  // 没有真的对话框，选哪个文件由测试说了算，见 `Shell.choose`。
  pickFile: (kind) => call<Picked | undefined>({ command: "pick_file", kind }),
  pickSave: (kind, name) =>
    call<Picked | undefined>({ command: "pick_save", kind, name }),
  answerClose: (close) => call({ command: "answer_close", close }),
};

mountPage(document.querySelector<HTMLElement>("#app")!, host);
