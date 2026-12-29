// 第三阶段四页都要用、眼下还没有页面在用的两样，单独挂出来测：清单里的一行跟上推来的进度，
// 按目录取页面。外面是正式的应用状态和假服务。不进产品。
import { render } from "preact";
import type { TaskSummary } from "../../src/generated/TaskSummary";
import { App } from "../../src/shell/app";
import { AppContext, useRead } from "../../src/shell/context";
import { MADE, pagesIn } from "../../src/shell/routes";
import { useLatest } from "../../src/shell/tasks";
import { FakeService, failure } from "../support/fakeService";

declare global {
  interface Window {
    app: App;
    fake: FakeService;
    pages: { MADE: typeof MADE; pagesIn: typeof pagesIn };
    /** 哪几页被叫去补交了草稿，按先后。 */
    resent: string[];
  }
}

window.pages = { MADE, pagesIn };
window.resent = [];
window.failure = failure;
for (const name of ["documents", "library"]) {
  const file = `../pages/${name}/index.tsx`;
  MADE[file] = { ...MADE[file], resend: () => window.resent.push(name) };
}
window.fake = new FakeService([]);
window.fake.on("tasks.page", () => {
  const page = window.fake.reply("tasks.page", "running");
  return { ...page, items: page.items.slice(0, 1) };
});
window.app = new App(window.fake);

function Row({ read }: { read: TaskSummary }) {
  const { title, steps } = useLatest(read);
  return (
    <li>
      {title}：{steps.done} / {steps.total}
    </li>
  );
}

function List() {
  const params = { book: null, group: "running" as const, after: null };
  const { value } = useRead({ name: "tasks.page", params });
  return (
    <ul>
      {value?.items.map((one) => (
        <Row key={one.task} read={one} />
      ))}
    </ul>
  );
}

render(
  <AppContext.Provider value={window.app}>
    <List />
  </AppContext.Provider>,
  document.querySelector<HTMLElement>("#app")!,
);
