// 只挂书库页在没有书时用的那一块，外面是正式的应用状态和假服务。不进产品。
import { render } from "preact";
import { LegacyOffer } from "../../src/features/data";
import { App } from "../../src/shell/app";
import { AppContext } from "../../src/shell/context";
import { useStore } from "../../src/shell/store";
import { FakeService } from "../support/fakeService";

declare global {
  interface Window {
    app: App;
    fake: FakeService;
    found: string | null;
  }
}

window.fake = new FakeService([]);
window.fake.on("legacy.find", () => ({
  found: window.found ?? null,
  unfinished: null,
}));
window.app = new App(window.fake);

function Page() {
  const route = useStore(window.app.route);
  return (
    <AppContext.Provider value={window.app}>
      <LegacyOffer />
      <p>现在在：{route?.page}</p>
    </AppContext.Provider>
  );
}
render(<Page />, document.querySelector<HTMLElement>("#app")!);
