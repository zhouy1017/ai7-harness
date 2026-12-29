// 覆盖与缺口：如实分列查了什么、没查什么，每处缺口带一个下一步。

import type { CoverageGap } from "../../generated/CoverageGap";
import type { Finding } from "../../generated/Finding";
import type { FindingCounts } from "../../generated/FindingCounts";
import type { Span } from "../../generated/Span";
import type { StageCoverage } from "../../generated/StageCoverage";
import { COVERAGE, GAP_NEXT, gapWords } from "../../features/why/words";
import { modelOf } from "../../features/marks/model";
import { useApp } from "../../shell/context";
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
} from "./data";
import { useAskRestored } from "../tasks/restored";
import { Row } from "./overview";
import { doubted, type Got, inHand, type List, useGot, useList } from "./reads";
import { Say } from "./say";
import type { Preset } from "./start";
import { STAGES, UNITS, WHOLE } from "./words";

interface Props {
  session: Session;
  chapters: Chapters;
  findings: Got<List<Finding>>;
  act: Act;
  open: (preset: Preset) => void;
  /** 点开看着那一条的几处缺口。放在页面上，换到总览再回来还开着。 */
  opened: ReadonlySet<string>;
  onOpened: (opened: ReadonlySet<string>) => void;
}

/** 清单换了，点开着的还是那一处，不会挪到顶上来的另一处去。 */
const keyOf = (gap: CoverageGap) =>
  JSON.stringify([gap.stage, gap.state, gap.chapter, gap.finding, gap.spans]);

export function CoverageTab({
  session,
  chapters,
  findings,
  act,
  open,
  opened,
  onOpened,
}: Props) {
  const app = useApp();
  const { manuscript, id: book } = useStore(session.book);
  const whole = useGot({ name: "coverage.book", params: { manuscript } });
  const counts = useGot({
    name: "findings.counts",
    params: { manuscript, task: null },
  });
  const gaps = useList({
    name: "coverage.gaps",
    params: { manuscript, task: null, states: [], after: null },
  });
  const goingOn = useAskRestored();
  const read = inHand(gaps);
  const titles = titlesOf(chapters);
  const items = read?.value.items ?? [];
  const changed = items.filter((one) => one.state === "changed");
  const rest = items.filter((one) => one.state !== "changed");
  const row = (gap: CoverageGap) => (
    <Gap
      key={keyOf(gap)}
      gap={gap}
      title={whereOf(gap) ?? titles.of(gap.chapter)}
      session={session}
      findings={findings}
      act={act}
      open={open}
      ask={goingOn.ask}
      shown={opened.has(keyOf(gap))}
      onShow={() => {
        const next = new Set(opened);
        if (!next.delete(keyOf(gap))) next.add(keyOf(gap));
        onOpened(next);
      }}
      place={async (to) => {
        const [span] = to.spans;
        if (span) await app.showPlace(book, positionOf(session, span));
        else await app.visit({ page: "manuscript", book });
        // 指给它要在稿件里选中那几个字，再点批注栏里那一张的“重新定位”。
        session.side.set("marks");
        const marks = modelOf(session);
        marks.look("unplaced");
        if (to.mark) marks.select(to.mark);
      }}
    />
  );
  const account = inHand(whole);
  const value = account?.value;
  const unchecked = value?.changed ?? 0;
  // 缺口清单读全了、一处不少，总数也核对到了，才能说没有别的。
  const nothingElse =
    gaps.state === "sure" && whole.state === "sure" && rest.length === 0;
  return (
    <div>
      {goingOn.box}
      <section class="ai7-panel" aria-label="查到了哪里">
        <Say got={whole} of="whole" />
        {value && (
          <>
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
          </>
        )}
        <Say got={counts} of="counts" />
        <ul>
          <Count of="low" says="未复核的低把握" counts={counts} />
          <Count of="unsourced" says="没有来源、标“未核实”的" counts={counts} />
          {value && value.collate > 0 && <li>待对底本 {value.collate} 条</li>}
          {value && value.merged > 0 && <li>并掉的 {value.merged} 条</li>}
          {value && value.dropped > 0 && <li>舍弃的 {value.dropped} 条</li>}
        </ul>
        {(inHand(counts)?.value.low ?? 0) > 0 && (
          <button
            type="button"
            onClick={() =>
              open({ range: "gaps", chapters: [], states: ["low"] })
            }
          >
            一键补查没复核的低把握
          </button>
        )}
      </section>
      <Say got={gaps} of="gaps" />
      {(changed.length > 0 || unchecked > 0) && (
        <section class="ai7-panel" aria-label="改动以后没查的段落">
          <h3>
            改动以后没查的段落
            {unchecked > 0 &&
              `：${account!.sure ? "" : "上一次读到 "}${unchecked} 段`}
          </h3>
          <ul>{changed.map(row)}</ul>
        </section>
      )}
      <section class="ai7-panel" aria-label="还有缺口的地方">
        <div class="ai7-row">
          <h3>还有缺口的地方</h3>
          {(items.length > 0 || doubted(gaps, "lost")) && (
            <button type="button" onClick={() => open({ range: "gaps" })}>
              补查没查到的
            </button>
          )}
        </div>
        {nothingElse && <p>没有别的缺口。</p>}
        <ul>{rest.map(row)}</ul>
      </section>
      <section class="ai7-panel" aria-label="各章">
        <h3>
          {chapters.state === "sure" ? "各章：" : ""}
          {progressWords(chapters)}
        </h3>
        <ul>
          {inHand(chapters)?.value.items.map((chapter) => (
            <li key={chapter.chapter ?? "front"} class="ai7-row">
              <span>{titles.of(chapter.chapter)}</span>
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

/** 条数里的一项。零条的不摆；没读到、没核对成的照样摆着，说清楚，不当成没有。 */
function Count({
  of,
  says,
  counts,
}: {
  of: "low" | "unsourced";
  says: string;
  counts: Got<FindingCounts>;
}) {
  const read = inHand(counts);
  if (!read) return <li>{says}：还不知道有几条</li>;
  const count = read.value[of];
  if (count === 0 && read.sure) return null;
  return (
    <li>
      {says} {count} 条{!read.sure && "（上一次读到的）"}
    </li>
  );
}

/** 没有章号、又不在第一章以前的那几种缺口，说清是哪里的。 */
function whereOf(gap: CoverageGap): string | undefined {
  if (gap.chapter !== null) return undefined;
  if (gap.stage === "cross_check") return "各卷之间";
  if (gap.stage === "reconcile") return "全书";
  return gap.spans.length === 0 ? "没能定位的" : undefined;
}

/** 跨了几段的，选到头一段的末尾。 */
function positionOf(session: Session, { from, to }: Span) {
  const { paragraph, offset: start } = from;
  if (to.paragraph === paragraph) return { paragraph, start, end: to.offset };
  const first = session.editor?.paragraphs().find(({ id }) => id === paragraph);
  return { paragraph, start, end: Math.max(start, first?.text.length ?? 0) };
}

function Gap({
  gap,
  title,
  session,
  findings,
  act,
  open,
  ask,
  shown,
  onShow,
  place,
}: {
  gap: CoverageGap;
  title: string;
  session: Session;
  findings: Got<List<Finding>>;
  act: Act;
  open: (preset: Preset) => void;
  /** 接着做以前，要不要先问一句。 */
  ask: ReturnType<typeof useAskRestored>["ask"];
  shown: boolean;
  onShow: () => void;
  place: (gap: CoverageGap) => Promise<void>;
}) {
  const app = useApp();
  const { id: book, manuscript } = useStore(session.book);
  const why = gap.why && gapWords(gap.why);
  const finding =
    shown &&
    inHand(findings)?.value.items.find((one) => one.id === gap.finding);
  const fill = (state: CoverageGap["state"]) =>
    open({
      range: "gaps",
      chapters: gap.chapter === null ? [] : [gap.chapter],
      states: [state],
    });
  const next = {
    continue: () => {
      const { task } = gap;
      if (!task) return;
      const change = { kind: "continue" } as const;
      const params = { manuscript, task, change };
      // 缺口自己说不出任务是不是恢复回来的，先读任务。
      ask({ book, task }, () =>
        act.run({ name: "tasks.change", params }, () =>
          session.say("接着审了。"),
        ),
      );
    },
    fill: () => fill(gap.state),
    fill_low: () => fill("low"),
    place: () => void place(gap),
    see_finding: onShow,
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
            onClick={() => void app.showPlace(book, positionOf(session, span))}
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
      {shown && (
        <>
          <Say got={findings} of="findings" />
          {finding ? (
            <ul>
              <Row session={session} finding={finding} findings={findings} />
            </ul>
          ) : (
            <p>
              {findings.state === "sure"
                ? "这一条已经不在了。"
                : "这一条还没有读到。"}
            </p>
          )}
        </>
      )}
    </li>
  );
}
