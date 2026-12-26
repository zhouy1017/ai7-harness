// 正式的整个界面，接真的服务：中间只有 `measure.ts` 的一条本机连接，没有壳和窗口。不进产品。

import type { App } from "../../../src/shell/app";
import { mountPage } from "../../../src/shell/page";
import type { Host } from "../../../src/transport/host";

declare global {
  interface Window {
    app: App;
    taken: {
      start(): void;
      frames(): void;
      stop(): number[];
    };
  }
}

const host: Host = {
  async connect(onFrame) {
    const { body } = await fetch("/frames");
    const reader = body!.getReader();
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        onFrame(value);
      }
      onFrame(new Uint8Array());
    })();
  },
  async send(frame) {
    await fetch("/send", { method: "POST", body: frame as never });
  },
  saveCopy: async () => false,
  pickFile: async () => undefined,
  pickSave: async () => undefined,
  answerClose: async () => {},
};

// 和 `tools/desktop-driver/src/layout.rs` 的 `MEASURE` 同一种量法，数字才能放在一起比。
let taken: number[] = [];
let frames = false;
addEventListener(
  "input",
  ({ timeStamp }) => {
    const list = taken;
    requestAnimationFrame(() => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => list.push(performance.now() - timeStamp);
      port2.postMessage(0);
    });
  },
  true,
);
window.taken = {
  start() {
    taken = [];
    frames = false;
  },
  frames() {
    const list: number[] = [];
    taken = list;
    frames = true;
    let last: number | undefined;
    const next = (now: number): void => {
      if (last !== undefined) list.push(now - last);
      last = now;
      if (frames && taken === list) requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
  },
  stop() {
    frames = false;
    return taken;
  },
};

window.app = mountPage(document.querySelector<HTMLElement>("#app")!, host);
