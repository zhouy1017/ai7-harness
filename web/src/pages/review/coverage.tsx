// 覆盖与缺口：如实分列查了什么、没查什么，每处缺口带一个下一步。

import { useState } from "preact/hooks";
import type { CoverageGap } from "../../generated/CoverageGap";
import type { Finding } from "../../generated/Finding";
import type { Span } from "../../generated/Span";
import type { StageCoverage } from "../../generated/StageCoverage";
import { COVERAGE, GAP_NEXT, gapWords } from "../../features/why/words";
import { modelOf } from "../../features/marks/model";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import type { Act } from "./act";
import {
  CHAPTER_STATES,
  type Chapters,
  chapterState,
  progressWords,
  statesOf,
  titlesOf,
  useAll,
} from "./data";
import { Row } from "./overview";
import type { Preset } from "./start";
import { ListFailed, Unread } from "./unread";
import { STAGES, UNITS, WHOLE } from "./words";

interface Props {
  session: Session;
  chapters: Chapters;
  findings: readonly Finding[];
  act: Act;
  open: (preset: Preset) => void;
}

export function CoverageTab({ session, chapters, findings, act, open }: Props) {
  const { client } = useApp();
  const { manuscript, id: book } = useStore(session.book);
  const bookOp = { name: "coverage.book", params: { manuscript } } as const;
  const whole = useRead(bookOp);
  const countsOp = {
    name: "findings.counts",
    params: { manuscript, task: null },
  } as const;
  const counts = useRead(countsOp).value;
  const gapParams = { manuscript, task: null, states: [] };
  const gapOp = {
    name: "coverage.gaps",
    params: { ...gapParams, after: null },
  } as const;
  const gaps = useAll<CoverageGap>(useRead(gapOp), (after) =>
    client.read({ name: gapOp.name, params: { ...gapParams, after } }),
  );
  const app = useApp();
  const title = titlesOf(chapters);
  const items = gaps?.items ?? [];
  const changed = items.filter((one) => one.state === "changed");
  const rest = items.filter((one) => one.state !== "changed");
  const row = (gap: CoverageGap, nth: number) => (
    <Gap
      key={nth}
      gap={gap}
      title={title(gap.chapter)}
      session={session}
      finding={findings.find((one) => one.id === gap.finding)}
      act={act}
      open={open}
      place={async (to) => {
        const [span] = to.spans;
        if (span) await app.showPlace(book, positionOf(span));
        else await app.visit({ page: "manuscript", book });
        // 指给它要在稿件里选中那几个字，再点批注栏里那一张的“重新定位”。
        session.side.set("marks");
        modelOf(session).set({ scope: "unplaced" });
      }}
    />
  );
  const value = whole.value;
  const unchecked = value?.changed ?? 0;
  // 缺口清单读全了、一处不少，总数也核对到了，才能说没有别的。
  const nothingElse =
    gaps?.whole &&
    !gaps.error &&
    gaps.unreadable === 0 &&
    value &&
    !whole.error &&
    rest.length === 0;
  return (
    <div>
      {whole.error && <ReadFailed op={bookOp} error={whole.error} />}
      {value && (
        <section class="ai7-panel" aria-label="查到了哪里">
          <p>
            全书结论：<strong>{WHOLE[value.whole]}</strong>
          </p>
          <dl class="ai7-stages">
            {value.stages.map((stage) => (
              <div key={stage.stage}>
                <dt>{STAGES[stage.stage]}</dt>
                <dd>{countsLine(stage)}</dd>
              </div>
            ))}
          </dl>
          <ul>
            {counts && counts.low > 0 && (
              <li>未复核的低把握 {counts.low} 条</li>
            )}
            {value.collate > 0 && <li>待对底本 {value.collate} 条</li>}
            {value.merged > 0 && <li>并掉的 {value.merged} 条</li>}
            {value.dropped > 0 && <li>舍弃的 {value.dropped} 条</li>}
            {counts && counts.unsourced > 0 && (
              <li>没有来源、标“未核实”的 {counts.unsourced} 条</li>
            )}
          </ul>
        </section>
      )}
      <ListFailed says="缺口没有读全。" op={gapOp} list={gaps} />
      {gaps && gaps.unreadable > 0 && (
        <p>有 {gaps.unreadable} 处缺口读不出来，没有列在这里。</p>
      )}
      {(changed.length > 0 || unchecked > 0) && (
        <section class="ai7-panel" aria-label="改动以后没查的段落">
          <h3>改动以后没查的段落{unchecked > 0 ? `：${unchecked} 段` : ""}</h3>
          <ul>{changed.map(row)}</ul>
        </section>
      )}
      <section class="ai7-panel" aria-label="还有缺口的地方">
        <div class="ai7-row">
          <h3>还有缺口的地方</h3>
          {items.length > 0 && (
            <button type="button" onClick={() => open({ range: "gaps" })}>
              补查没查到的
            </button>
          )}
        </div>
        {!gaps && <p role="status">正在读…</p>}
        {nothingElse && <p>没有别的缺口。</p>}
        <ul>{rest.map(row)}</ul>
      </section>
      <section class="ai7-panel" aria-label="各章">
        <h3>
          {chapters?.whole ? "各章：" : ""}
          {progressWords(chapters)}
        </h3>
        <Unread chapters={chapters} />
        <ul>
          {chapters?.items.map((chapter) => (
            <li key={chapter.chapter ?? "front"} class="ai7-row">
              <span>{title(chapter.chapter)}</span>
              <span class="ai7-faint">
                {chapter.open > 0 ? `${chapter.open} 条待处置` : ""}
              </span>
              <span class="ai7-pill" data-state={chapterState(chapter)}>
                {chapterState(chapter) === "gap"
                  ? statesOf(chapter)
                      .filter((one) => one !== "checked")
                      .map((one) => COVERAGE[one])
                      .join("、")
                  : CHAPTER_STATES[chapterState(chapter)]}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function countsLine({ unit, counts }: StageCoverage): string {
  if (counts.length === 0) return "没有";
  return counts
    .map(({ state, count }) => `${COVERAGE[state]} ${count} ${UNITS[unit]}`)
    .join(" · ");
}

const positionOf = ({ from, to }: Span) => ({
  paragraph: from.paragraph,
  start: from.offset,
  end: to.paragraph === from.paragraph ? to.offset : from.offset,
});

function Gap({
  gap,
  title,
  session,
  finding,
  act,
  open,
  place,
}: {
  gap: CoverageGap;
  title: string;
  session: Session;
  finding: Finding | undefined;
  act: Act;
  open: (preset: Preset) => void;
  place: (gap: CoverageGap) => Promise<void>;
}) {
  const app = useApp();
  const { id: book, manuscript } = useStore(session.book);
  const [shown, setShown] = useState(false);
  const why = gap.why && gapWords(gap.why);
  const fill = (state: CoverageGap["state"]) =>
    open({
      range: "gaps",
      chapters: gap.chapter === null ? [] : [gap.chapter],
      states: [state],
    });
  const next = {
    continue: () =>
      gap.task &&
      act.run(
        {
          name: "tasks.change",
          params: { manuscript, task: gap.task, change: { kind: "continue" } },
        },
        () => session.say("接着审了。"),
      ),
    fill: () => fill(gap.state),
    fill_low: () => fill("low"),
    place: () => void place(gap),
    see_finding: () => setShown(!shown),
    see_sends: () =>
      app.go({ page: "tasks", ...(gap.task && { task: gap.task }) }),
    set_up_model: () => app.go({ page: "settings" }),
  }[gap.next];
  const writes = gap.next === "continue";
  return (
    <li class="ai7-gap" data-next={gap.next}>
      <div class="ai7-row">
        <strong>{title}</strong>
        <span class="ai7-faint">{STAGES[gap.stage]}</span>
        <span class="ai7-pill">{COVERAGE[gap.state]}</span>
      </div>
      {why && (
        <p>
          {why.what}
          {why.action}
        </p>
      )}
      <div class="ai7-row ai7-actions">
        {gap.spans.map((span, nth) => (
          <button
            key={nth}
            type="button"
            onClick={() => void app.showPlace(book, positionOf(span))}
          >
            看原文{gap.spans.length > 1 ? ` ${nth + 1}` : ""}
          </button>
        ))}
        <button
          type="button"
          disabled={writes && act.state !== "idle"}
          aria-expanded={gap.next === "see_finding" ? shown : undefined}
          onClick={next}
        >
          {GAP_NEXT[gap.next]}
        </button>
      </div>
      {shown &&
        (finding ? (
          <ul>
            <Row session={session} finding={finding} />
          </ul>
        ) : (
          <p>这一条还没有读到。</p>
        ))}
    </li>
  );
}
