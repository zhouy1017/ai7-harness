import type { ComponentChildren, VNode } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Cursor } from "../../generated/Cursor";
import type { Paragraph } from "../../generated/Paragraph";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { ServiceError } from "../../generated/ServiceError";
import { useApp, useShown } from "../../shell/context";
import { errorNotice } from "../../shell/nextStep";
import { toFailure } from "../../transport/host";
import { docOf, idOf } from "../manuscript/document";
import { type Looking, timeOf, type Versions } from "./state";

/**
 * 盖在稿件上面的一层，只读。按 Esc，或者到别的页去过再回来，都回到现在。
 */
export function Cover({
  versions,
  label,
  buttons,
  children,
}: {
  versions: Versions;
  label: string;
  /** 下面那一条上，“回到现在”左边的。 */
  buttons?: ComponentChildren;
  children: ComponentChildren;
}) {
  const shown = useShown();
  const place = useRef<HTMLElement>(null);
  const away = useRef(false);
  useLayoutEffect(() => {
    if (!shown) away.current = true;
    // 收起来的时候不能退：稿件页一退就要滚动，会滚到别的页上。
    else if (away.current) versions.leave();
    else place.current!.focus({ preventScroll: true });
  }, [shown]);
  useLayoutEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      if (event.defaultPrevented) return;
      if (versions.asking.value) versions.cancel();
      else versions.leave();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [shown, versions]);
  return (
    <article ref={place} class="ai7-cover" tabIndex={-1} aria-label={label}>
      {children}
      <div class="ai7-cover-bar">
        <b>{label}</b>
        {buttons}
        <button type="button" onClick={() => versions.leave()}>
          回到现在
        </button>
      </div>
    </article>
  );
}

/** 离底下还有这么远，就先读下一页。 */
const AHEAD = "1500px";

/** 只读地看一版。一页一页地读，看到哪里读到哪里。 */
export function OldVersion({
  versions,
  looking: { version, near },
}: {
  versions: Versions;
  looking: Extract<Looking, { what: "version" }>;
}) {
  const { client } = useApp();
  const [pages, setPages] = useState<VNode[]>([]);
  const [error, setError] = useState<ServiceError | undefined>(undefined);
  const end = useRef<HTMLDivElement>(null);
  /** 接着从哪里读。`undefined` 是读完了。 */
  const next = useRef<Cursor | null | undefined>(null);
  const reading = useRef(false);
  const notes = useRef(new Notes());
  /** 还没有找到正读着的那一段：先一直往后读。 */
  const seeking = useRef(near.length > 0);

  const readOn = async (): Promise<void> => {
    if (reading.current || next.current === undefined) return;
    reading.current = true;
    setError(undefined);
    try {
      const { manuscript } = versions;
      const page = await client.read({
        name: "versions.text",
        params: { manuscript, version: version.id, after: next.current },
      });
      const { items, unreadable, next: after } = page!.value;
      next.current = after ?? undefined;
      const lines = drawn(items, notes.current, unreadable.length);
      setPages((all) => [...all, <div key={all.length}>{lines}</div>]);
    } catch (caught) {
      setError(toFailure(caught).error);
    } finally {
      reading.current = false;
    }
  };
  useLayoutEffect(() => {
    if (pages.length === 0) scrollTo(0, 0);
    if (seeking.current && pages.length > 0) {
      const all = end.current!.parentElement!;
      const found = near
        .map((id) => all.querySelector(`[data-id="${id}"]`))
        .find((one) => one);
      if (found || next.current === undefined) seeking.current = false;
      found?.scrollIntoView({ block: "start" });
    }
    if (seeking.current || pages.length === 0) {
      void readOn();
      return;
    }
    const watcher = new IntersectionObserver(
      ([last]) => last!.isIntersecting && void readOn(),
      { rootMargin: AHEAD },
    );
    watcher.observe(end.current!);
    return () => watcher.disconnect();
  }, [pages]);
  return (
    <div class="ai7-editor">
      <p class="ai7-cover-when">
        {timeOf(version.created_at)} 留下的样子，只能看，不能改。
      </p>
      {pages}
      {error && (
        <div class="ai7-failed">
          <p>{errorNotice(error, {}).text}</p>
          <button type="button" onClick={() => void readOn()}>
            再试一次
          </button>
        </div>
      )}
      <div ref={end} />
    </div>
  );
}

/** 正文里数到了第几个注号。注文排在正文后面，头一条被指到的注文起，后面都是注。 */
class Notes {
  readonly numbers = new Map<ParagraphId, number>();
  started = false;
}

function drawn(
  items: readonly Paragraph[],
  notes: Notes,
  unreadable: number,
): ComponentChildren[] {
  const all: ComponentChildren[] = [];
  for (let at = 0; at < items.length; at += 1) {
    const one = items[at]!;
    const number = notes.numbers.get(one.id);
    if (number !== undefined && !notes.started) {
      notes.started = true;
      all.push(<h2>注</h2>);
    }
    if (one.cell) {
      const from = at;
      const nth = one.cell.table;
      while (items[at + 1]?.cell?.table === nth) at += 1;
      all.push(table(items.slice(from, at + 1), notes));
      continue;
    }
    all.push(
      <p key={one.id} data-id={one.id} data-level={one.level || undefined}>
        {number !== undefined && <sup class="ai7-note-number">{number}</sup>}
        {inside(one, notes)}
      </p>,
    );
  }
  if (unreadable > 0) all.push(<p>（这里有 {unreadable} 段读不出来）</p>);
  return all;
}

/** 一段里的字，注号和图放在原来的地方。 */
function inside(one: Paragraph, notes: Notes): ComponentChildren[] {
  const all: ComponentChildren[] = [];
  let from = 0;
  for (const anchor of one.anchors) {
    let mark: ComponentChildren;
    if (anchor.what === "note") {
      const { numbers } = notes;
      const number = numbers.get(anchor.note) ?? numbers.size + 1;
      numbers.set(anchor.note, number);
      mark = <sup class="ai7-note-number">{number}</sup>;
    } else if (anchor.what === "image") {
      mark = <span class="ai7-image">〔图〕</span>;
    } else continue;
    all.push(one.text.slice(from, anchor.at), mark);
    from = anchor.at;
  }
  all.push(one.text.slice(from));
  return all;
}

/** 表格照编辑器里的排法，空格子也补上。 */
function table(cells: readonly Paragraph[], notes: Notes): VNode {
  const { doc } = docOf(cells.map((one) => ({ ...one, part: "body" })));
  const known = new Map(cells.map((one) => [one.id, one]));
  return (
    <table class="ai7-table">
      <tbody>
        {doc.firstChild!.children.map((row, nth) => (
          <tr key={nth}>
            {row.children.map((cell, nth) => (
              <td
                key={nth}
                rowSpan={cell.attrs.rowspan}
                colSpan={cell.attrs.colspan}
              >
                {cell.children.map((one) => (
                  <p key={idOf(one)} data-id={idOf(one)}>
                    {inside(known.get(idOf(one))!, notes)}
                  </p>
                ))}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
