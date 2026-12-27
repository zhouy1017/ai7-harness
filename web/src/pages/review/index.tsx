import { useMemo, useState } from "preact/hooks";
import type { ChapterCoverage } from "../../generated/ChapterCoverage";
import type { Finding } from "../../generated/Finding";
import type { TaskSummary } from "../../generated/TaskSummary";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import { useAct } from "./act";
import { CoverageTab } from "./coverage";
import { useAll } from "./data";
import { Head } from "./head";
import { Overview } from "./overview";
import { type Preset, StartBox } from "./start";
import "./review.css";

type Tab = "overview" | "coverage";

const TABS: [Tab, string][] = [
  ["overview", "批注总览"],
  ["coverage", "覆盖与缺口"],
];

/** 审阅：发起、进度、批注总览、覆盖与缺口。 */
export function Page({ session }: { session: Session }) {
  const { client } = useApp();
  const { id: book, manuscript } = useStore(session.book);
  const act = useAct();
  const [tab, setTab] = useState<Tab>("overview");
  const [start, setStart] = useState<Preset>();

  const chapterOp = {
    name: "coverage.chapters",
    params: { manuscript, after: null },
  } as const;
  const chapters = useAll<ChapterCoverage>(useRead(chapterOp), (after) =>
    client.read({ name: chapterOp.name, params: { manuscript, after } }),
  );

  const findingParams = {
    manuscript,
    view: null,
    filter: {
      ids: [],
      chapters: [],
      categories: [],
      sureness: [],
      fates: [],
      states: [],
      origins: [],
      task: null,
      low: null,
    },
  };
  const findingOp = {
    name: "findings.page",
    params: { ...findingParams, after: null },
  } as const;
  const findings = useAll<Finding>(useRead(findingOp), (after) =>
    client.read({
      name: findingOp.name,
      params: { ...findingParams, after },
    }),
  );

  const running = useReviews(book, manuscript, "running");
  const needs = useReviews(book, manuscript, "needs_editor");
  const finished = useReviews(book, manuscript, "finished");
  const task: TaskSummary | undefined =
    running.task ?? needs.task ?? finished.task;
  // 三组都读到了，才能说“还没有审过”。
  const asked = running.read && needs.read && finished.read;

  const list = useMemo(() => chapters?.items ?? [], [chapters]);

  return (
    <div class="ai7-sheet ai7-review">
      <Head
        session={session}
        task={task}
        asked={asked}
        chapters={list}
        act={act}
        open={(preset) => setStart(preset)}
        see={() => setTab("overview")}
      />
      {chapters?.error && <ReadFailed op={chapterOp} error={chapters.error} />}
      {act.state === "unsure" && (
        <p role="alert">
          刚才那一步还不知道办成没有。上面的提示里可以查一下结果。
          <button type="button" onClick={() => act.drop()}>
            不查了
          </button>
        </p>
      )}
      {start && (
        <StartBox
          key={JSON.stringify(start)}
          session={session}
          preset={start}
          chapters={list}
          task={task}
          act={act}
          close={() => {
            if (act.state === "unsure") act.drop();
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
        <>
          {findings?.error && (
            <ReadFailed op={findingOp} error={findings.error} />
          )}
          <Overview session={session} findings={findings} chapters={list} />
        </>
      ) : (
        <CoverageTab
          session={session}
          chapters={list}
          findings={findings?.items ?? []}
          act={act}
          open={(preset) => setStart(preset)}
        />
      )}
    </div>
  );
}

/** 这一组里最近动过的那个审阅。清单新动过的在前，只看头一页。 */
function useReviews(
  book: TaskSummary["book"],
  manuscript: TaskSummary["manuscript"],
  group: TaskSummary["group"],
) {
  const { value } = useRead({
    name: "tasks.page",
    params: { book, group, after: null },
  });
  const task = value?.items.find(
    (one) => one.kind === "review" && one.manuscript === manuscript,
  );
  return { task, read: value !== undefined };
}
