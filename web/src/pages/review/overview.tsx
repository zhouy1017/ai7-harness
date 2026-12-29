// 批注总览：同一份数据的三种看法，切换只是在手里这份上挑。列什么、怎么合见 `entries.ts`。

import { useMemo, useState } from "preact/hooks";
import type { Finding } from "../../generated/Finding";
import type { FindingView } from "../../generated/FindingView";
import type { Mark } from "../../generated/Mark";
import type { MarkState } from "../../generated/MarkState";
import type { Page } from "../../generated/Page";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Quoted } from "../../generated/Quoted";
import { acceptable, decide } from "../../features/marks/actions";
import { KINDS, Words } from "../../features/marks/card";
import { modelOf } from "../../features/marks/model";
import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";
import type { Shown } from "../manuscript/document";
import type { Session } from "../manuscript/session";
import { batchable, BatchBox, type Taken, TakenLine } from "./batch";
import { type Chapters, titlesOf } from "./data";
import {
  type Entry,
  extraOf,
  firstFew,
  grouped,
  inView,
  isGone,
  type Same,
  useEntries,
} from "./entries";
import { ALL, type Filter, FilterBar, filtering, passes } from "./filter";
import {
  doubted,
  type Got,
  inHand,
  type List,
  useGot,
  useList,
  whole,
} from "./reads";
import { Lasting, Say } from "./say";
import {
  CATEGORIES,
  FATES,
  MARK_STATES,
  NOT_COMPARED,
  SOURCES,
  STANDINGS,
  SURENESS,
  VIEWS,
} from "./words";

/** 一次摆这么多条，点一次多摆这么多。条目一条不少，只是分批画。 */
const FEW = 200;
const NONE: readonly Finding[] = [];
const NOTHING: readonly Shown[] = [];

/** 看到哪里了。放在页面上：到“覆盖与缺口”去一趟再回来，还是离开时的样子。 */
export interface Looking {
  view: FindingView;
  shown: number;
  open: ReadonlySet<string>;
  filter: Filter;
  /** 正看着哪一章的“全部接受”。 */
  batch: string | undefined;
  taken: Taken | undefined;
}

export const FRESH: Looking = {
  view: "with_author",
  shown: FEW,
  open: new Set(),
  filter: ALL,
  batch: undefined,
  taken: undefined,
};

interface Props {
  session: Session;
  findings: Got<List<Finding>>;
  /** 全书的标记，没经过复审的不在里面。 */
  marks: Got<List<Mark>>;
  chapters: Chapters;
  looking: Looking;
  onLook: (part: Partial<Looking>) => void;
}

export function Overview({
  session,
  findings,
  marks,
  chapters,
  looking,
  onLook,
}: Props) {
  const app = useApp();
  const { id: book, manuscript } = useStore(session.book);
  const status = useStore(session.status);
  const { view, shown, open, filter, batch, taken } = looking;
  const counts = useGot({
    name: "findings.counts",
    params: { manuscript, task: null },
  });
  const counted = inHand(counts);
  const count = useGot({ name: "marks.counts", params: { manuscript } });
  const unreviewed = inHand(count)?.value.unreviewed ?? 0;
  const items = inHand(findings)?.value.items ?? NONE;
  const held = inHand(marks)?.value.items;
  // 正文还没装好的时候没有段落；清单换了一份，字也可能跟着变过。
  const paragraphs = useMemo(
    () => session.editor?.paragraphs() ?? NOTHING,
    [items, held, status === "正在打开…"],
  );
  const texts = useMemo(
    () => new Map<string, string>(paragraphs.map((one) => [one.id, one.text])),
    [paragraphs],
  );
  // 只有没有对应发现的标记，才要自己算在哪一章。
  const own = useMemo(() => extraOf(findings, marks), [findings, marks]);
  const outline = useList(
    own.length
      ? { name: "manuscript.outline", params: { manuscript, after: null } }
      : undefined,
  );
  const { all, extra, marked } = useEntries(
    findings,
    marks,
    own,
    outline,
    paragraphs,
  );
  const titles = titlesOf(chapters);
  const where = (chapter: string) =>
    chapter === "front"
      ? titles.of(null)
      : chapter === "lost"
        ? "没能定位的"
        : titles.of(chapter as Finding["chapter"]);
  // 并掉、舍弃的三种看法里都没有，在“逐章要改的”里挑了状态才摆。
  const listing = view === "by_chapter";
  const gone = listing ? items.filter(isGone).length : 0;
  const here = all.filter((one) =>
    listing && filter.state === "gone"
      ? !!one.finding && isGone(one.finding)
      : inView(view, one),
  );
  const seen = here.filter((one) => passes(filter, one));
  const narrowed = filtering(filter);
  const names = [...new Set(all.map(({ chapter }) => chapter))].map(
    (chapter) => [chapter, where(chapter)] as const,
  );
  // 选着的那一章现在一条也没有了，选单里照样写着它。
  if (filter.chapter && !names.some(([key]) => key === filter.chapter)) {
    names.push([filter.chapter, where(filter.chapter)]);
  }
  /** 这种看法里几条、几条还等着处置：服务数的是发现，没有对应发现的标记另加上。 */
  const tallyOf = (key: FindingView) => {
    const found = counted?.value.views.find((one) => one.view === key);
    if (!found || key !== "by_chapter") return found;
    if (!marked) return undefined;
    const open = extra.filter(({ state }) => state === "open").length;
    return {
      ...found,
      total: found.total + extra.length,
      open: found.open + open,
    };
  };
  const tally = tallyOf(view);
  const { shown: groups, count: laid } = firstFew(grouped(seen, texts), shown);
  const lacking = whole(findings)
    ? ""
    : doubted(findings, "stale")
      ? "这一章的清单没有核对成，先不能一次全部接受。点上面的“再试一次”。"
      : doubted(findings, "broken")
        ? "批注没有读全，说不准这一章一共几条，先不能一次全部接受。点上面的“再试一次”。"
        : "批注还没有读全，读全了才能一次全部接受。";
  return (
    <div>
      <div class="ai7-row">
        <div class="ai7-tabs" role="group" aria-label="看法">
          {VIEWS.map(([key, word]) => {
            const count = tallyOf(key);
            return (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                onClick={() =>
                  onLook({
                    view: key,
                    shown: FEW,
                    batch: undefined,
                    ...(filter.state === "gone" && {
                      filter: { ...filter, state: "" },
                    }),
                  })
                }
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
      <FilterBar
        filter={filter}
        chapters={names}
        gone={listing}
        onFilter={(filter) => onLook({ filter, shown: FEW, batch: undefined })}
      />
      {narrowed && (
        <p>
          {findings.state === "sure" ? "" : "读到的里面，"}筛出 {seen.length}{" "}
          条，另外 {here.length - seen.length} 条没有摆出来。
        </p>
      )}
      {gone > 0 && filter.state !== "gone" && (
        <p>
          另有 {gone} 条并掉、舍弃或者不成立的，没有摆在这里，也不算你拒绝的。
          <button
            type="button"
            onClick={() =>
              onLook({
                filter: { ...ALL, state: "gone" },
                shown: FEW,
                batch: undefined,
              })
            }
          >
            看这 {gone} 条
          </button>
        </p>
      )}
      {listing && unreviewed > 0 && (
        <p>
          另有 {unreviewed} 条旧版带来的检查结果，没有经过复审，没有摆在这里。
          <button
            type="button"
            onClick={async () => {
              await app.visit({ page: "manuscript", book });
              session.side.set("marks");
              modelOf(session).look("unreviewed");
            }}
          >
            到稿件的批注栏里看
          </button>
        </p>
      )}
      {taken && (
        <TakenLine
          session={session}
          taken={taken}
          onDone={() => onLook({ taken: undefined })}
        />
      )}
      <Say got={findings} of="findings" />
      {listing && <Say got={marks} of="marks" />}
      {listing && own.length > 0 && <Say got={outline} of="outline" />}
      {findings.state === "sure" &&
        (!listing || (marked && marks.state === "sure")) &&
        seen.length === 0 && (
          <p class="ai7-soon">
            {narrowed ? "照这样筛，一条也没有。" : "这一类没有了。"}
          </p>
        )}
      {groups.map(({ chapter, groups }) => (
        <section
          key={chapter}
          class="ai7-panel ai7-group"
          aria-label={where(chapter)}
        >
          <Whole
            session={session}
            title={where(chapter)}
            wanted={
              view === "batch"
                ? // 照这一章全部的算，不只算摆出来的。
                  seen.flatMap((one) =>
                    one.chapter === chapter &&
                    one.finding &&
                    batchable(one.finding)
                      ? [one.finding]
                      : [],
                  )
                : NONE
            }
            says={`${narrowed ? "这一章筛出来的" : "这一章"}${
              doubted(findings, "lost") ? "读得出来的" : narrowed ? "" : "的"
            }`}
            lacking={lacking}
            passing={doubted(findings, "changed")}
            ready={texts.size > 0}
            open={batch === chapter}
            onOpen={(on) => onLook({ batch: on ? chapter : undefined })}
            onTaken={(taken) => onLook({ taken, batch: undefined })}
          />
          <ul>
            {groups.map((one) => (
              <Sentence
                key={one.key}
                session={session}
                same={one}
                open={open.has(one.key)}
                onOpen={() => {
                  const next = new Set(open);
                  if (!next.delete(one.key)) next.add(one.key);
                  onLook({ open: next });
                }}
              />
            ))}
          </ul>
        </section>
      ))}
      {seen.length > laid && (
        <button type="button" onClick={() => onLook({ shown: laid + FEW })}>
          再看 {Math.min(FEW, seen.length - laid)} 条（还有 {seen.length - laid}{" "}
          条没摆出来）
        </button>
      )}
    </div>
  );
}

/** 一句话上的各条。不止一条的，那一句只引一次，点开看各条。 */
function Sentence({
  session,
  same: { sentence, list },
  open,
  onOpen,
}: {
  session: Session;
  same: Same;
  open: boolean;
  onOpen: () => void;
}) {
  const row = (one: Entry) =>
    one.finding ? (
      <Row key={one.key} session={session} finding={one.finding} />
    ) : (
      <MarkRow key={one.key} session={session} mark={one.mark} />
    );
  if (list.length < 2) return <>{list.map(row)}</>;
  return (
    <li>
      <button
        type="button"
        class="ai7-sentence"
        aria-expanded={open}
        onClick={onOpen}
      >
        <span class="ai7-quote">{sentence}</span>
        <span>这一句 {list.length} 条</span>
      </button>
      {open && <ul>{list.map(row)}</ul>}
    </li>
  );
}

/** 一章的篇名；机械类的，旁边是“全部接受”。 */
function Whole({
  session,
  title,
  wanted,
  says,
  lacking,
  passing,
  ready,
  open,
  onOpen,
  onTaken,
}: {
  session: Session;
  title: string;
  wanted: readonly Finding[];
  /** 按钮上“几条全部接受”前面的话。 */
  says: string;
  /** 清单没读全、没核对过的，为什么不能一次接受。 */
  lacking: string;
  /** 只是变了、正在重读：按钮留在原处，先不能点。 */
  passing: boolean;
  ready: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  onTaken: (taken: Taken) => void;
}) {
  return (
    <>
      <div class="ai7-row">
        <h3>{title}</h3>
        {wanted.length > 0 && !open && (!lacking || passing) && (
          <button
            type="button"
            disabled={!ready || !!lacking}
            onClick={() => onOpen(true)}
          >
            {says} {wanted.length} 条全部接受
          </button>
        )}
        {wanted.length > 0 && !open && lacking && (
          <Lasting>
            <span class="ai7-faint">{lacking}</span>
          </Lasting>
        )}
      </div>
      {open && (
        <BatchBox
          session={session}
          title={title}
          wanted={wanted}
          lacking={lacking}
          onTaken={onTaken}
          onClose={() => onOpen(false)}
        />
      )}
    </>
  );
}

/** 处置和在稿件页里是同一件事：读出那条批注，走批注那一套。 */
function useDispose(
  session: Session,
  mark: Mark["id"] | null,
  paragraph: ParagraphId | undefined,
) {
  const app = useApp();
  const { id: book, manuscript } = useStore(session.book);
  const [busy, setBusy] = useState(false);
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
  const dispose = async (to: MarkState) => {
    if (busy || !mark || !paragraph) return;
    setBusy(true);
    try {
      const found = await markAt(paragraph);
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
  return { busy, dispose };
}

/** 一条能怎么处置。`fixes` 是写明了改成什么的；高亮没有可处置的。 */
function Actions({
  state,
  fixes,
  plain = false,
  busy,
  dispose,
}: {
  state: MarkState;
  fixes: boolean;
  /** 备注：只有办完了，没有不处理。 */
  plain?: boolean;
  busy: boolean;
  dispose: (to: MarkState) => Promise<void>;
}) {
  const button = (to: MarkState, words: string) => (
    <button type="button" disabled={busy} onClick={() => void dispose(to)}>
      {words}
    </button>
  );
  return (
    <div class="ai7-row ai7-actions">
      {state === "open" ? (
        <>
          {button("accepted", fixes ? "接受" : plain ? "办完了" : "已处理")}
          {!plain && button("rejected", fixes ? "拒绝" : "不处理")}
        </>
      ) : state === "accepted" && fixes ? (
        <span class="ai7-faint">已经写进稿件，要改回去请到稿件里撤销。</span>
      ) : (
        button("open", "重新打开")
      )}
    </div>
  );
}

/** 没有对应发现的一条标记：作者的，编辑自己的，改这段留下的。 */
function MarkRow({ session, mark }: { session: Session; mark: Mark }) {
  const app = useApp();
  const { id: book } = useStore(session.book);
  const { kind, state, source, position, quote, bundle } = mark;
  const { busy, dispose } = useDispose(session, mark.id, position.paragraph);
  return (
    <li class="ai7-finding" data-mark={mark.id}>
      <div>
        <span class="ai7-pill">{KINDS[kind]}</span>
        {kind !== "highlight" && (
          <span class="ai7-pill" data-state={state}>
            {MARK_STATES[state]}
          </span>
        )}
        <span class="ai7-faint">
          {source.from === "editor"
            ? "编辑加的"
            : `${SOURCES[source.from]}：${source.name}`}
          {bundle ? ` · 一组 ${bundle.size} 条` : ""}
          {mark.replies > 0 ? ` · ${mark.replies} 条回复` : ""}
        </span>
        {mark.conflict ? (
          <strong> 这里的字已经照另一条改过了</strong>
        ) : (
          !mark.placed && <strong> 位置待确认</strong>
        )}
      </div>
      <button
        type="button"
        class="ai7-quote"
        title="到稿件里的这一句"
        onClick={() => void app.showPlace(book, position, quote)}
      >
        {quote || "（在这里添字）"}
      </button>
      {kind === "suggestion" && (
        <p>
          {mark.replacement ? (
            <>
              建议改为“
              <Words text={mark.replacement} hidden={mark.hidden} />
              ”。
            </>
          ) : (
            "建议删去。"
          )}
        </p>
      )}
      {mark.body && <p>{mark.body}</p>}
      {kind !== "highlight" && (
        <Actions
          state={state}
          fixes={kind === "suggestion"}
          plain={kind === "note"}
          busy={busy}
          dispose={dispose}
        />
      )}
    </li>
  );
}

export function Row({
  session,
  finding,
}: {
  session: Session;
  finding: Finding;
}) {
  const app = useApp();
  const { id: book } = useStore(session.book);
  const { seen, mark, mark_state: state } = finding;
  const { busy, dispose } = useDispose(session, mark, seen?.at.paragraph);
  const standing = finding.standing
    ? STANDINGS[finding.standing]
    : isGone(finding)
      ? ""
      : NOT_COMPARED;
  const jump = (to: Quoted) => void app.showPlace(book, to.at, to.quote);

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
        {standing && <strong> {standing}</strong>}
      </div>
      {seen ? (
        <button
          type="button"
          class="ai7-quote"
          title="到稿件里的这一句"
          onClick={() => jump(seen)}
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
      {finding.basis && <p class="ai7-faint">依据：{finding.basis}</p>}
      {finding.related.length > 0 && (
        <div>
          <span class="ai7-faint">和它对着的：</span>
          {finding.related.map((one, nth) => (
            <button
              key={nth}
              type="button"
              class="ai7-quote"
              title="到稿件里的这一句"
              onClick={() => jump(one)}
            >
              {one.quote}
            </button>
          ))}
        </div>
      )}
      {mark && state && seen && (
        <Actions
          state={state}
          fixes={finding.fix !== null}
          busy={busy}
          dispose={dispose}
        />
      )}
    </li>
  );
}
