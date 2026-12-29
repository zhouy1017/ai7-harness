import { useState } from "preact/hooks";
import type { FindingFilter } from "../../generated/FindingFilter";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import { Blocked, Drop, jobOf, useStarts } from "../tasks/starts";
import { useAct } from "./act";
import { CoverageTab } from "./coverage";
import { EVERY_MARK } from "./entries";
import { Head } from "./head";
import { FRESH, type Looking, Overview } from "./overview";
import { useGot, useList, useReviews } from "./reads";
import { type Preset, StartBox } from "./start";
import "./review.css";

type Tab = "overview" | "coverage";

const TABS: [Tab, string][] = [
  ["overview", "批注总览"],
  ["coverage", "覆盖与缺口"],
];

/** 三种看法是在手里这一份上挑，所以一次读全部，不筛。 */
const EVERYTHING: FindingFilter = {
  ids: [],
  chapters: [],
  categories: [],
  sureness: [],
  fates: [],
  states: [],
  origins: [],
  task: null,
  low: null,
};

/** 审阅：发起、进度、批注总览、覆盖与缺口。 */
export function Page({ session }: { session: Session }) {
  const { id: book, manuscript } = useStore(session.book);
  const act = useAct(book);
  const [tab, setTab] = useState<Tab>("overview");
  const [start, setStart] = useState<Preset>();
  const [looking, setLooking] = useState<Looking>(FRESH);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());

  const reviews = useReviews(book, manuscript);
  const brief = useGot({ name: "brief.read", params: { manuscript } });
  const chapters = useList({
    name: "coverage.chapters",
    params: { manuscript, after: null },
  });
  const findings = useList({
    name: "findings.page",
    params: { manuscript, view: null, filter: EVERYTHING, after: null },
  });

  const marks = useList({
    name: "marks.page",
    params: {
      manuscript,
      which: { by: "matching", filter: EVERY_MARK },
      after: null,
    },
  });

  /** 上一次开始还占着：可能是在任务页补查的，也可能是换书以前交的。 */
  const before = useStarts().blocking(jobOf.review(manuscript));
  const costs = act.costs();

  return (
    <div class="ai7-sheet ai7-review">
      <Head
        session={session}
        reviews={reviews}
        chapters={chapters}
        brief={brief}
        act={act}
        open={(preset) => setStart(preset)}
        see={() => setTab("overview")}
      />
      {act.state === "unsure" && (
        <p role="alert">
          刚才那一步还不知道办成没有。
          <button type="button" onClick={() => act.check()}>
            查一下
          </button>
          {costs ? (
            <Drop start={costs} />
          ) : (
            <button type="button" onClick={() => act.drop()}>
              不查了
            </button>
          )}
        </p>
      )}
      {act.state === "idle" && before && (
        <Blocked key={before.task} start={before} />
      )}
      {start && (
        <StartBox
          key={JSON.stringify(start)}
          session={session}
          preset={start}
          chapters={chapters}
          reviews={reviews}
          brief={brief}
          act={act}
          blocked={!!before}
          close={() => {
            // 开始了没有还不知道的，收了框也不放开，上面一直写着。
            if (act.state === "unsure" && !costs) act.drop();
            setStart(undefined);
          }}
        />
      )}
      <nav class="ai7-tabs" aria-label="审阅">
        {TABS.map(([name, title]) => (
          <button
            key={name}
            type="button"
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {title}
          </button>
        ))}
      </nav>
      {tab === "overview" ? (
        <Overview
          session={session}
          findings={findings}
          marks={marks}
          chapters={chapters}
          looking={looking}
          onLook={(part) => setLooking((now) => ({ ...now, ...part }))}
        />
      ) : (
        <CoverageTab
          session={session}
          chapters={chapters}
          findings={findings}
          act={act}
          open={(preset) => setStart(preset)}
          opened={opened}
          onOpened={setOpened}
        />
      )}
    </div>
  );
}
