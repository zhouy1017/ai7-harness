import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Cursor } from "../../generated/Cursor";
import type { DataVersion } from "../../generated/DataVersion";
import type { FindText } from "../../generated/FindText";
import type { FoundText } from "../../generated/FoundText";
import { useApp, useRead } from "../../shell/context";
import { useStore } from "../../shell/store";
import { toFailure } from "../../transport/host";
import { randomId } from "../../transport/id";
import type { Session } from "./session";

/** 停手多久才去找，免得每打一个字都把全书找一遍。 */
const PAUSE_MS = 250;

/** 一直翻到的结果。`version` 变了就作废，从头再来。 */
interface Pages {
  version: DataVersion;
  items: FoundText[];
  next: Cursor | null;
  /** 正看着第几处，从 0 起。 */
  at: number | undefined;
}

/** 查找替换：全书一共几处，一处一处看，换一处或者全部换。 */
export function FindBar({ session }: { session: Session }) {
  const app = useApp();
  const { id, manuscript } = useStore(session.book);
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [asked, setAsked] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [replacement, setReplacement] = useState("");
  /** 正看着第几处，从 0 起。 */
  const [at, setAt] = useState<number | undefined>(undefined);
  const [sure, setSure] = useState(false);
  const pages = useRef<Pages | undefined>(undefined);
  /** 上一步还没走完就又按了：排着，走完了再走。同时去翻，会把同一页接上两遍。 */
  const turn = useRef<Promise<void>>(Promise.resolve());
  /** 还没找完就按了回车：找到以后去第一处。 */
  const wanted = useRef(false);

  // 栏一出来就在这里，不等画完：马上打的字不能落到稿件里。
  useLayoutEffect(() => field.current!.focus(), []);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(text), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  useEffect(() => () => session.editor?.highlight(undefined), [session]);

  const find: FindText = { text: asked, match_case: matchCase };
  const op = {
    name: "manuscript.find",
    params: { manuscript, find, after: null },
  } as const;
  const { value, version, error } = useRead(asked ? op : undefined);
  const total = value?.total ?? 0;
  // 和处数一起换好，不等画完：编辑看见处数就按，按的时候这里得已经是新的。
  useLayoutEffect(() => {
    session.editor?.highlight(undefined);
    setAt(undefined);
    setSure(false);
    pages.current = value && {
      version: version!,
      items: value.page.items,
      next: value.page.next,
      at: undefined,
    };
    if (!value || !wanted.current) return;
    wanted.current = false;
    go(1);
  }, [value]);

  /** 第几处。后面的页没读到就接着读；中途稿件变了、换了词，就没有。 */
  const itemAt = async (
    read: Pages,
    nth: number,
  ): Promise<FoundText | undefined> => {
    while (read === pages.current && nth >= read.items.length) {
      if (!read.next) return undefined;
      const page = await app.client.read({
        name: "manuscript.find",
        params: { ...op.params, after: read.next },
      });
      if (page?.version !== read.version) return undefined;
      read.items.push(...page.value.page.items);
      read.next = page.value.page.next;
    }
    return read === pages.current ? read.items[nth] : undefined;
  };
  /** 头一次从光标往后找，后面没有了就回到第一处。结果按先后排，一页一页跳过去，不逐处比。 */
  const firstAfterCaret = async (read: Pages): Promise<number> => {
    const isBefore = session.editor!.beforeCaret();
    for (let from = 0; await itemAt(read, from);) {
      const { items } = read;
      let end = items.length;
      if (isBefore(items[end - 1]!.position)) {
        from = end;
        continue;
      }
      while (from < end) {
        const middle = (from + end) >> 1;
        if (isBefore(items[middle]!.position)) from = middle + 1;
        else end = middle;
      }
      return from;
    }
    return 0;
  };
  const go = (step: 1 | -1): void => {
    const read = pages.current;
    if (!read || total === 0) return;
    turn.current = turn.current.then(async () => {
      if (!session.editor) return;
      try {
        const nth =
          read.at === undefined
            ? await firstAfterCaret(read)
            : (read.at + step + total) % total;
        const one = await itemAt(read, nth);
        if (!one || !session.editor?.reveal(one.position)) return;
        session.editor.highlight(one.position);
        read.at = nth;
        setAt(nth);
      } catch (caught) {
        session.fail(caught);
      }
    });
  };
  /** 换眼前这一处。它和找到时不一样了，就不换。 */
  const replaceOne = (): void => {
    const { editor } = session;
    const one = at === undefined ? undefined : pages.current?.items[at];
    if (!editor || !one || editor.textAt(one.position) !== one.text) return;
    editor.highlight(undefined);
    editor.replace(one.position, replacement);
  };
  const replaceAll = async (): Promise<void> => {
    setSure(false);
    const base = version!;
    const step = session.begin("全部替换", { rewrites: true });
    try {
      const receipt = await session.perform(
        async () => ({
          name: "manuscript.replace_all",
          params: {
            manuscript,
            base,
            intent: randomId(),
            find,
            with: replacement,
          },
        }),
        { step },
      );
      session.end(step, { refused: !receipt });
      if (receipt) session.status.set("全部换好了，可以一步撤销");
    } catch (caught) {
      session.end(step, { refused: true });
      if (toFailure(caught).error.code === "EDIT_STALE") {
        session.say(
          "稿件刚刚又改过，处数可能变了。没有替换，看过新的处数再换。",
        );
      } else session.fail(caught);
    }
  };
  const close = (): void => {
    session.finding.set(false);
    session.focus();
  };
  const count = !asked
    ? ""
    : error && !value
      ? "没有找成"
      : !value
        ? "正在找…"
        : total === 0
          ? "没有找到"
          : at === undefined
            ? `一共 ${total} 处`
            : `第 ${at + 1} 处，一共 ${total} 处`;
  return (
    <form
      key={id}
      class="ai7-find"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        go(1);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.isComposing) close();
      }}
    >
      <input
        ref={field}
        aria-label="查找内容"
        placeholder="查找"
        value={text}
        onInput={(event) => {
          wanted.current = false;
          setText(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          // 选字时的回车归输入法；Mac 的窗口里，它来时组字已经算结束了，只认得出 229。
          if (event.key !== "Enter" || event.isComposing) return;
          if (event.keyCode === 229) return;
          // 眼前的处数就是这个词的，照常去下一处；还没找、还在找的先记着。
          if (!text || (asked === text && value)) return;
          event.preventDefault();
          wanted.current = true;
          setAsked(text);
        }}
      />
      <label>
        <input
          type="checkbox"
          checked={matchCase}
          onChange={(event) => setMatchCase(event.currentTarget.checked)}
        />
        分大小写
      </label>
      <button type="button" disabled={total === 0} onClick={() => go(-1)}>
        上一处
      </button>
      <button type="submit" disabled={total === 0}>
        下一处
      </button>
      <span aria-live="polite">{count}</span>
      {error && !value && (
        <button type="button" onClick={() => app.cache.check(op)}>
          再找一次
        </button>
      )}
      <input
        aria-label="替换成"
        placeholder="替换成"
        value={replacement}
        onInput={(event) => setReplacement(event.currentTarget.value)}
      />
      <button type="button" disabled={at === undefined} onClick={replaceOne}>
        替换这一处
      </button>
      <button
        type="button"
        disabled={total === 0}
        onClick={() => setSure(true)}
      >
        全部替换
      </button>
      <button type="button" onClick={close}>
        关闭查找
      </button>
      {sure && (
        <p role="group" aria-label="确认全部替换">
          找到 {total} 处，都
          {replacement ? `换成“${replacement}”` : "删掉"}
          。表格里的只能看，不会换。换以前自动留一版，换完也可以一步撤销。
          <button type="button" class="primary" onClick={replaceAll}>
            换掉这 {total} 处
          </button>
          <button type="button" onClick={() => setSure(false)}>
            先不换
          </button>
        </p>
      )}
    </form>
  );
}
