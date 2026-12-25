// 正式的整个界面，服务是假的，测试里用 `window.fake` 吩咐它。不进产品。
// 书有两本：“桂花巷”300 段，最近处理过，一打开就是它；“渡口”两段。
//
// 打开以前要吩咐的（比如头一次就读不成），用 `page.addInitScript` 放一个 `window.beforeOpen`。

import type { App } from "../../src/shell/app";
import { mountPage } from "../../src/shell/page";
import { FakeService, failure, madeUpBook } from "./fakeService";

declare global {
  interface Window {
    app: App;
    fake: FakeService;
    failure: typeof failure;
    beforeOpen?: (fake: FakeService) => void;
  }
}

const SENTENCES = [
  "院子里的桂花开了一半，风一过就落在石阶上。",
  "他把信又看了一遍，折好，放回抽屉最里面。",
  "“明天还来吗？”她站在门口问。",
  "河水比去年浅，船要绕到对岸才能靠。",
];
const texts = Array.from({ length: 300 }, (_, index) =>
  SENTENCES.slice(index % 3).join(""),
);

window.failure = failure;
window.fake = new FakeService([
  madeUpBook("first", "桂花巷", texts),
  madeUpBook("second", "渡口", ["渡口的灯还亮着。", "船来了。"]),
]);
window.beforeOpen?.(window.fake);
window.app = mountPage(
  document.querySelector<HTMLElement>("#app")!,
  window.fake,
);
