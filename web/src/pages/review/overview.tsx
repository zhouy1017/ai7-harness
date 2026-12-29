// 批注总览：同一份数据的三种看法，切换只是在手里这份上挑。

import { useMemo, useState } from "preact/hooks";
import type { Finding } from "../../generated/Finding";
import type { FindingView } from "../../generated/FindingView";
import type { Mark } from "../../generated/Mark";
import type { MarkState } from "../../generated/MarkState";
import type { Page } from "../../generated/Page";
import type { ParagraphId } from "../../generated/ParagraphId";
import { acceptable, decide } from "../../features/marks/actions";
import { modelOf } from "../../features/marks/model";
import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import { type Chapters, titlesOf } from "./data";
import { type Got, inHand, type List, useGot } from "./reads";
import { Say } from "./say";
import { CATEGORIES, FATES, MARK_STATES, SURENESS, VIEWS } from "./words";

/** 一次摆这么多条，点一次多摆这么多。条目一条不少，只是分批画。 */
const FEW = 200;
const NONE: readonly Finding[] = [];

interface Props {
  session: Session;
  findings: Got<List<Finding>>;
  chapters: Chapters;
}

export function Overview({ session, findings, chapters }: Props) {
  const { manuscript } = useStore(session.book);
  const status = useStore(session.status);
  const [view, setView] = useState<FindingView>("with_author");
  const [shown, setShown] = useState(FEW);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const counts = useGot({
    name: "findings.counts",
    params: { manuscript, task: null },
  });
  const counted = inHand(counts);
  const items = inHand(findings)?.value.items ?? NONE;
  const texts = useMemo(
    () =>
      new Map<string, string>(
        session.editor?.paragraphs().map((one) => [one.id, one.text]) ?? [],
      ),
    [items, status === "正在打开…"],
  );
  const titles = titlesOf(chapters);
  /** 没有章号的：定住了位置的在第一章以前，没定住的说不上在哪里。 */
  const where = (chapter: Finding["chapter"], [one]: readonly Finding[]) =>
    chapter === null && !one!.seen ? "没能定位的" : titles.of(chapter);
  const seen = items.filter((one) => one.views.includes(view));
  const tally = counted?.value.views.find((one) => one.view === view);
  return (
    <div>
      <div class="ai7-row">
        <div class="ai7-tabs" role="group" aria-label="看法">
          {VIEWS.map(([key, word]) => {
            const count = counted?.value.views.find((one) => one.view === key);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                onClick={() => {
                  setView(key);
                  setShown(FEW);
                }}
              >
                {word}
                {count && <span class="ai7-count">{count.open}</span>}
              </button>
            );
          })}
        </div>
        <span class="ai7-faint">
          页签上是还等着处置的条数。三种看法有重叠，条数不相加。
        </span>
      </div>
      <Say got={counts} of="counts" />
      {tally && (
        <p>
          {!counted!.sure && "上一次读到："}
          这种看法里共 {tally.total} 条，还等着处置的 {tally.open} 条。
        </p>
      )}
      <Say got={findings} of="findings" />
      {findings.state === "sure" && seen.length === 0 && (
        <p class="ai7-soon">这一类没有了。</p>
      )}
      {chaptersIn(seen.slice(0, shown)).map(([chapter, all]) => (
        <section
          key={chapter ?? where(chapter, all)}
          class="ai7-panel ai7-group"
          aria-label={where(chapter, all)}
        >
          <h3>{where(chapter, all)}</h3>
          <ul>
            {sentences(all, texts).map(({ key, sentence, list }) =>
              list.length < 2 ? (
                <Row key={list[0]!.id} session={session} finding={list[0]!} />
              ) : (
                <li key={key}>
                  <button
                    type="button"
                    class="ai7-sentence"
                    aria-expanded={open.has(key)}
                    onClick={() => {
                      const next = new Set(open);
                      if (!next.delete(key)) next.add(key);
                      setOpen(next);
                    }}
                  >
                    <span class="ai7-quote">{sentence}</span>
                    <span>这一句 {list.length} 条</span>
                  </button>
                  {open.has(key) && (
                    <ul>
                      {list.map((one) => (
                        <Row key={one.id} session={session} finding={one} />
                      ))}
                    </ul>
                  )}
                </li>
              ),
            )}
          </ul>
        </section>
      ))}
      {seen.length > shown && (
        <button type="button" onClick={() => setShown(shown + FEW)}>
          再看 {Math.min(FEW, seen.length - shown)} 条（还有{" "}
          {seen.length - shown} 条没摆出来）
        </button>
      )}
    </div>
  );
}

/** 按章分组，章和条都照服务给的稿件先后。 */
function chaptersIn(all: readonly Finding[]) {
  const groups = new Map<string, [Finding["chapter"], Finding[]]>();
  for (const one of all) {
    // 没有章号的分两种：第一章以前的，和没能定位的。
    const key = one.chapter ?? (one.seen ? "front" : "lost");
    const group = groups.get(key);
    if (group) group[1].push(one);
    else groups.set(key, [one.chapter, [one]]);
  }
  return [...groups.values()];
}

const ENDS = /[。！？]/;

/** 挨着的、落在同一句里的合成一组，那一句只引一次。正文还没装好的，各是各的。 */
function sentences(
  all: readonly Finding[],
  texts: ReadonlyMap<string, string>,
) {
  const groups: { key: string; sentence: string; list: Finding[] }[] = [];
  for (const one of all) {
    let key: string = one.id;
    let sentence = "";
    const text = one.seen && texts.get(one.seen.at.paragraph);
    if (one.seen && text) {
      const { paragraph, start } = one.seen.at;
      let from = Math.min(start, text.length);
      while (from > 0 && !ENDS.test(text[from - 1]!)) from -= 1;
      let to = start;
      while (to < text.length && !ENDS.test(text[to]!)) to += 1;
      key = `${paragraph}:${from}`;
      sentence = text.slice(from, to + 1);
    }
    const last = groups.at(-1);
    if (last?.key === key) last.list.push(one);
    else groups.push({ key, sentence, list: [one] });
  }
  return groups;
}

export function Row({
  session,
  finding,
}: {
  session: Session;
  finding: Finding;
}) {
  const app = useApp();
  const { id: book, manuscript } = useStore(session.book);
  const [busy, setBusy] = useState(false);
  const { seen, mark, mark_state: state } = finding;
  const jump = () => seen && void app.showPlace(book, seen.at, seen.quote);

  /** 处置和在稿件页里是同一件事：读出那条批注，走批注那一套。 */
  const dispose = async (to: MarkState) => {
    if (busy || !mark || !seen) return;
    setBusy(true);
    try {
      const found = await markAt(seen.at.paragraph);
      const model = modelOf(session);
      if (!found) {
        session.say("这一条换了地方或者读不到了，到稿件里看一下再处置。");
        return;
      }
      let target = to;
      if (to === "accepted" && found.kind !== "suggestion") target = "resolved";
      if (target === "accepted" && !acceptable(model, found)) {
        session.say("这一条现在不能直接接受，到稿件里看一下。");
        return;
      }
      const done = await decide(model, found, target);
      // 整组里有看不到的，要到批注栏里先看一遍。
      if (!done && model.state.value.review) {
        session.side.set("marks");
        app.go({ page: "manuscript", book });
      }
    } catch (caught) {
      session.fail(caught);
    } finally {
      setBusy(false);
    }
  };
  const markAt = async (paragraph: ParagraphId) => {
    let after: string | null = null;
    do {
      const read: { value: Page<Mark> } | undefined = await app.client.read({
        name: "marks.page",
        params: {
          manuscript,
          which: { by: "paragraphs", paragraphs: [paragraph] },
          after,
        },
      });
      const page: Page<Mark> = read!.value;
      const one = page.items.find(({ id }) => id === mark);
      if (one) return one;
      after = page.next;
    } while (after);
    return undefined;
  };

  return (
    <li class="ai7-finding" data-finding={finding.id}>
      <div>
        <span class="ai7-pill">{CATEGORIES[finding.category]}</span>
        <span class="ai7-pill" data-state={state ?? finding.fate}>
          {state ? MARK_STATES[state] : FATES[finding.fate]}
        </span>
        <span class="ai7-faint">
          {SURENESS[finding.sureness]}
          {finding.low ? " · 把握不大" : ""}
          {finding.basis ? "" : " · 未核实"}
        </span>
      </div>
      {seen ? (
        <button
          type="button"
          class="ai7-quote"
          title="到稿件里的这一句"
          onClick={jump}
        >
          {seen.quote}
        </button>
      ) : (
        <p class="ai7-faint">在稿件里没有定住位置。</p>
      )}
      <p>
        {finding.reason}
        {finding.fix !== null && <> 建议改为“{finding.fix}”。</>}
        {finding.fate_reason && <> {finding.fate_reason}</>}
      </p>
      {mark && state && seen && (
        <div class="ai7-row ai7-actions">
          {state === "open" ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => void dispose("accepted")}
              >
                {finding.fix !== null ? "接受" : "已处理"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void dispose("rejected")}
              >
                {finding.fix !== null ? "拒绝" : "不处理"}
              </button>
            </>
          ) : state === "accepted" && finding.fix !== null ? (
            <span class="ai7-faint">
              已经写进稿件，要改回去请到稿件里撤销。
            </span>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void dispose("open")}
            >
              重新打开
            </button>
          )}
        </div>
      )}
    </li>
  );
}
