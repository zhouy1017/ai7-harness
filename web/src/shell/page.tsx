import { type ComponentChildren, render } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { RestoreOnly } from "../pages/library/restoreOnly";
import type { Difference, Notice, Session } from "../pages/manuscript/session";
import { VersionsEntry } from "../pages/versions/entry";
import { wearLast } from "../theme/theme";
import type { Host } from "../transport/host";
import { App } from "./app";
import { AppContext, ShownContext, useApp, useRead } from "./context";
import { OperationsCorner } from "./corner";
import "./page.css";
import {
  BOOK_PAGES,
  type BookPage,
  GLOBAL_PAGES,
  type GlobalPage,
  keyOf,
  type Route,
} from "./routes";
import { Store, useStore } from "./store";

export function mountPage(root: HTMLElement, host: Host): App {
  wearLast();
  // 回到哪里由各页自己定，不要浏览器在重新装入时插一手。
  history.scrollRestoration = "manual";
  const app = new App(host);
  render(<Shell app={app} />, root);
  return app;
}

/** 外框：左边是全局的入口，上面是书名、书内的工作区和保存状态，下面是现在这一页。 */
export function Shell({ app }: { app: App }) {
  return (
    <AppContext.Provider value={app}>
      <Frame />
      <OperationsCorner />
    </AppContext.Provider>
  );
}

function Frame() {
  const app = useApp();
  // 总库坏了，别的页面一样都读不出来，整个换成恢复的画面。
  // 没有左边的导航，也就不用那两列：套着两列的话，内容会落进导航那么窄的第一列。
  if (useStore(app.operations.system)?.data === "restore_only") {
    return (
      <div class="ai7-main">
        <header class="ai7-bar">
          <h1>AI7</h1>
        </header>
        <NoticePlace />
        <RestoreOnly />
      </div>
    );
  }
  return (
    <div class="ai7-shell">
      <GlobalNav />
      <div class="ai7-main">
        <Bar />
        <NoticePlace />
        <Pages />
      </div>
    </div>
  );
}

/** 开发者模式开着。那一块还收着时（`showsUnfinished`）不算开，也不去问。 */
function useDeveloper(asked: boolean) {
  const enabled = useStore(useApp().showsUnfinished) && asked;
  const settings = useRead<"settings.read">(
    enabled ? { name: "settings.read" } : undefined,
  );
  return enabled && !settings.error && settings.value?.developer === true;
}

function GlobalNav() {
  const app = useApp();
  const route = useStore(app.route);
  useStore(app.showsUnfinished);
  const page = route && !("book" in route) ? route.page : undefined;
  const developer = useDeveloper(page === "settings" || page === "developer");
  return (
    <nav class="ai7-nav" aria-label="全局">
      {(Object.keys(GLOBAL_PAGES) as GlobalPage[])
        .map((name) => [name, GLOBAL_PAGES[name]] as const)
        .filter(([, one]) => !one.under && app.offers(one))
        .map(([name, { title }]) => (
          <button
            key={name}
            type="button"
            aria-current={
              page && (page === name || GLOBAL_PAGES[page].under === name)
                ? "page"
                : undefined
            }
            onClick={() => app.go({ page: name })}
          >
            {title}
          </button>
        ))}
      {developer && app.offers(GLOBAL_PAGES.developer) && (
        <div role="group" aria-label="设置子页">
          <button
            type="button"
            aria-current={page === "developer" ? "page" : undefined}
            onClick={() => app.go({ page: "developer" })}
          >
            {GLOBAL_PAGES.developer.title}
          </button>
        </div>
      )}
    </nav>
  );
}

/** 标题栏。 */
export function Bar() {
  const app = useApp();
  const route = useStore(app.route);
  const session = app.current;
  const developer = useDeveloper(route?.page === "developer");
  if (route && "book" in route && session) {
    return <BookBar session={session} page={route.page} />;
  }
  const title =
    route &&
    !("book" in route) &&
    GLOBAL_PAGES[
      route.page === "developer" && !developer ? "settings" : route.page
    ].title;
  return (
    <header class="ai7-bar">
      <h1>{title || "AI7"}</h1>
      <LinkStatus />
    </header>
  );
}

function BookBar({ session, page }: { session: Session; page: BookPage }) {
  const app = useApp();
  const book = useStore(session.book);
  const status = useStore(session.status);
  const reopening = useStore(app.reopening);
  useStore(app.showsUnfinished);
  return (
    <header class="ai7-bar">
      <h1>{book.info.title}</h1>
      <VersionsEntry session={session} />
      <nav aria-label="书内">
        {(Object.keys(BOOK_PAGES) as BookPage[])
          .filter(
            (name) => !BOOK_PAGES[name].under && app.offers(BOOK_PAGES[name]),
          )
          .map((name) => (
            <button
              key={name}
              type="button"
              aria-current={
                name === (BOOK_PAGES[page].under ?? page) ? "page" : undefined
              }
              onClick={() => app.go({ page: name, book: book.id })}
            >
              {BOOK_PAGES[name].title}
            </button>
          ))}
      </nav>
      <span role="status">{reopening ? "正在重新打开…" : status}</span>
    </header>
  );
}

function LinkStatus() {
  const app = useApp();
  const { state } = useStore(app.link);
  const opened = useStore(app.route);
  const reopening = useStore(app.reopening);
  // 打不开书库的（比如被别的软件占着），一本书都不会读来，不能一直说正在打开。
  // 换过服务、还没说准的不算：手里的是上一个服务说的。
  const judged = useStore(app.operations.judged);
  const data = useStore(app.operations.system)?.data;
  const shut = judged && data === "unavailable";
  const words = {
    connecting: "正在打开…",
    ready: shut ? "书库打不开" : opened ? "" : "正在打开…",
    interrupted: "后台服务断开了，正在重新连接…",
    stopped: "后台服务已停下",
  };
  return (
    <span role="status">{reopening ? "正在重新打开…" : words[state]}</span>
  );
}

const NOTHING = new Store<Notice | undefined>(undefined);
const UNCOVERED = new Store<ComponentChildren>(undefined);

/**
 * 提示：整个窗口的在前，然后是后台服务断开的，最后是这本书的。关掉以后，光标回到稿件。
 *
 * 收起来以后原处留着空，下面的不往上挪。空处跟着页面滚走，换一页、来了新的提示才收。
 * 点一下收掉了、换掉了哪一条，紧跟着的第二下不算，见 `useOnce`。
 */
export function NoticePlace() {
  const app = useApp();
  const route = useStore(app.route);
  const { current } = app;
  const ours = useStore(app.notice);
  const outage = useStore(app.outage);
  const theirs = useStore(current?.notice ?? NOTHING);
  const covered = !!useStore(current?.cover ?? UNCOVERED);
  const doubts = useStore(app.doubts);
  const first: Notice | undefined = ours ?? outage ?? theirs;
  const all = first ? [first, ...doubts] : doubts;
  const place = useRef<HTMLElement>(null);
  const page = route ? keyOf(route) : "";
  const had = useRef({ count: 0, page });
  // 这时画面还没有换，量的是原来多高。
  const before = heightOf(place.current);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const { count, page: last } = had.current;
    had.current = { count: all.length, page };
    // 按钮跟着提示没了，焦点就掉在页面上。编辑正在别处打字的，不去抢。
    const lost = document.activeElement === document.body;
    if (count > 0 && all.length === 0 && lost && current?.shown) {
      current.focus();
    }
    const fresh = count === 0 && all.length > 0;
    const kept = last === page ? room : 0;
    setRoom(fresh ? 0 : Math.max(0, kept + before - heightOf(place.current)));
  });
  useOnce(place);
  return (
    <>
      <section
        class="ai7-notice"
        role="alert"
        hidden={all.length === 0}
        ref={place}
      >
        {all.map((one, nth) => (
          <NoticeBody key={nth} {...one} covered={covered} />
        ))}
      </section>
      {room > 0 && (
        <div class="ai7-notice-room" style={{ height: `${room}px` }} />
      )}
    </>
  );
}

/** 连点的第二下最晚隔多久，最多偏开多远。 */
const TWICE_MS = 500;
const TWICE_PX = 24;
/** 鼠标移过去、按一下，先后来的这几样；键盘按下。 */
const PRESS = [
  "keydown",
  "pointermove",
  "pointerdown",
  "mousedown",
  "pointerup",
  "mouseup",
  "click",
  "dblclick",
] as const;

/**
 * 提示上的按钮只算一下。点了以后提示收掉了、换成别的了，原处露出来的可能是工具栏，可能是后一条提示：
 * 紧跟着落在同一处的第二下是连点，不是要点它们，拦下来。提示没有变的不拦。
 *
 * 用键盘的也一样：没换过按钮又按一下的拦，按住不放的一直拦。用 Tab 换过按钮的，是看过了再按，照做。
 */
function useOnce(place: { readonly current: HTMLElement | null }): void {
  const app = useApp();
  useLayoutEffect(() => {
    /** 这时摆着哪几条。看手里的，不看画面：画面晚一步才换。 */
    const shown = () =>
      [
        app.notice.value,
        app.outage.value,
        app.current?.notice.value,
        ...app.doubts.value,
      ].map((one) => one?.buttons);
    let last:
      { at: number; x: number; y: number; shown: unknown[] } | undefined;
    /** 正拦着的这一下，从按下到松开都算。 */
    let stopping = false;
    const repeats = (): boolean => {
      if (!last || performance.now() - last.at > TWICE_MS) return false;
      const [then, now] = [last.shown, shown()];
      return (
        now.length !== then.length || now.some((one, nth) => one !== then[nth])
      );
    };
    const isOurs = (target: EventTarget | null): boolean =>
      target instanceof Element &&
      !!target.closest("button") &&
      !!place.current?.contains(target);
    const look = (event: MouseEvent | KeyboardEvent): void => {
      const { type, target } = event;
      if (event instanceof KeyboardEvent) {
        if (event.key === "Tab") last = undefined;
        else if (event.repeat && event.key === "Enter" && isOurs(target)) {
          event.preventDefault();
        }
        return;
      }
      const { clientX: x, clientY: y } = event;
      const keyed = type === "click" && event.detail === 0;
      // 鼠标离开过那一处的，再点就不是连点了。
      const away =
        last &&
        !keyed &&
        Math.max(Math.abs(x - last.x), Math.abs(y - last.y)) > TWICE_PX;
      if (away) last = undefined;
      if (type === "pointermove") return;
      const ours = isOurs(target);
      // 键盘按的没有鼠标按下那几样，只在提示里面算连着的。
      if (type === "pointerdown") stopping = repeats();
      else if (keyed) stopping = ours && repeats();
      if (stopping) {
        event.preventDefault();
        event.stopImmediatePropagation();
      } else if (type === "click" && ours) {
        last = { at: performance.now(), x, y, shown: shown() };
      }
    };
    // 抢在编辑器和各页自己的前面。
    for (const type of PRESS) addEventListener(type, look, { capture: true });
    return () => {
      for (const type of PRESS) {
        removeEventListener(type, look, { capture: true });
      }
    };
  }, []);
}

/** 收着的是 0。 */
const heightOf = (place: HTMLElement | null): number =>
  place?.getBoundingClientRect().height ?? 0;

function NoticeBody({
  text,
  buttons,
  differences,
  changing = [],
  covered,
}: Notice & { covered: boolean }) {
  const waits = (label: string) => covered && changing.includes(label);
  return (
    <div>
      <p>
        {text}
        {buttons.some(([label]) => waits(label)) &&
          "（正看着旧版。会改稿件的按钮，先回到现在再点。）"}
      </p>
      {buttons.map(([label, act]) => (
        <button
          key={label}
          type="button"
          disabled={waits(label)}
          onClick={() => void act()}
        >
          {label}
        </button>
      ))}
      {differences && <Differences all={differences} />}
    </div>
  );
}

function Differences({ all }: { all: Difference[] }) {
  return (
    <dl class="ai7-compare">
      {all.length === 0 && <dt>两边文字一样。</dt>}
      {all.map(({ paragraph, saved, draft }) => (
        <div key={paragraph}>
          <dt>已保存的</dt>
          <dd>{saved ?? "（这一段已经不在了）"}</dd>
          <dt>你的草稿</dt>
          <dd>{draft}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * 去过的页都在，只看得见现在这一页。
 *
 * 滚的是整个窗口，不是每页自己一个滚动框：打印、系统的滚动和触控板都照常。
 * 所以换页时由这里把各页滚到的地方放回去。
 */
function Pages() {
  const app = useApp();
  const visited = useStore(app.visited);
  const route = useStore(app.route);
  const key = route && keyOf(route);
  useLayoutEffect(() => {
    if (route) scrollTo(0, app.scrollOf(route));
  }, [key]);
  return (
    <>
      {visited.map((one) => (
        <ShownContext.Provider
          key={`${keyOf(one)} ${"turn" in one ? one.turn : ""}`}
          value={keyOf(one) === key}
        >
          <div class="ai7-page" hidden={keyOf(one) !== key}>
            <Content route={one} />
          </div>
        </ShownContext.Provider>
      ))}
    </>
  );
}

function Content({ route }: { route: Route }) {
  const app = useApp();
  const developer = useDeveloper(route.page === "developer");
  if (!("book" in route)) {
    if (route.page === "developer" && !developer) return null;
    const { Page } = GLOBAL_PAGES[route.page];
    return <Page />;
  }
  const session = app.session(route.book);
  const { Page } = BOOK_PAGES[route.page];
  return session ? <Page session={session} /> : null;
}
