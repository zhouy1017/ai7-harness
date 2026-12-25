// 调用方指定要导进哪本书时的导入页：假服务的整个界面照常装上（收起来），上面单放一个导入页。

import "../support/app";
import { render } from "preact";
import { ImportPage } from "../../src/pages/import";
import { AppContext } from "../../src/shell/context";

document.querySelector<HTMLElement>("#app")!.hidden = true;
render(
  <AppContext.Provider value={window.app}>
    <ImportPage into={window.fake.books[1]!.summary} />
  </AppContext.Provider>,
  document.querySelector("#target")!,
);
