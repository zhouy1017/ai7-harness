// 会一下改好几处的，先一条条列出来，看过了才做。一次写，能一步撤销。

import { useLayoutEffect, useState } from "preact/hooks";
import type { BundleId } from "../../generated/BundleId";
import type { Mark } from "../../generated/Mark";
import { useShown } from "../../shell/context";
import { randomId } from "../../transport/id";
import { inTable } from "./actions";
import { Words } from "./card";
import type { Model, Review } from "./model";

export type Verb = "accepted" | "rejected";

interface Plan {
  take: readonly Mark[];
  left: number;
  /** 没放进来的里头，换上去的字有原件里看不见的有几条。 */
  unseen: number;
  /** 读不出来、所以没有列的有几条。 */
  lost: number;
}

/** 位置认不准的、表格里的、换上去的字里有原件里看不见的，接受不了。 */
const blocked = (model: Model, mark: Mark): boolean =>
  !mark.placed || !!mark.conflict || !!mark.hidden || inTable(model, mark);

/**
 * 接受时，接受不了的、和别的建议抢同一处的不放进来；同一组的有一条进不来，整组不进，没有列全的也一样：
 * 写进稿件的不能有编辑没看到的。拒绝不改字，全部都行。
 */
function plan(
  model: Model,
  all: readonly Mark[],
  verb: Verb,
): Omit<Plan, "lost"> {
  if (verb === "rejected") return { take: all, left: 0, unseen: 0 };
  const out = new Set<Mark>(all.filter((one) => blocked(model, one)));
  // 读回来是按稿件顺序的：抢同一处的挨在一起。
  let reach: Mark | undefined;
  for (const one of all) {
    if (out.has(one)) continue;
    const { paragraph, start, end } = one.position;
    const last = reach?.position;
    if (
      last?.paragraph === paragraph &&
      (start < last.end || start === last.start)
    ) {
      out.add(one).add(reach!);
      if (end > last.end) reach = one;
    } else reach = one;
  }
  const groups = new Set([...out].flatMap((one) => one.bundle?.id ?? []));
  const listed = new Map<BundleId, number>();
  for (const { bundle } of all) {
    if (bundle) listed.set(bundle.id, (listed.get(bundle.id) ?? 0) + 1);
  }
  for (const { bundle } of all) {
    if (bundle && listed.get(bundle.id)! < bundle.size) groups.add(bundle.id);
  }
  const take = all.filter(
    (one) => !out.has(one) && !(one.bundle && groups.has(one.bundle.id)),
  );
  const unseen = all.filter((one) => one.hidden).length;
  return { take, left: all.length - take.length, unseen };
}

/** 这几条各在第几段、改什么。段号从 1 数起。 */
function Lines({
  model,
  marks,
  written = (one) => one.replacement,
}: {
  model: Model;
  marks: readonly Mark[];
  /** 实际要写进去的字。 */
  written?: (mark: Mark) => string | null;
}) {
  const paragraphs = model.session.editor?.paragraphs() ?? [];
  const at = new Map(paragraphs.map((one, nth) => [one.id, nth + 1]));
  return (
    <ul>
      {marks.map((one) => (
        <li key={one.id}>
          第 {at.get(one.position.paragraph)} 段：
          <del>{one.quote}</del> →{" "}
          <Words
            text={written(one)}
            hidden={written(one) === one.replacement ? one.hidden : undefined}
          />
        </li>
      ))}
    </ul>
  );
}

const decisions = (
  marks: readonly Mark[],
  state: Verb,
  applied: (mark: Mark) => string | null = () => null,
) =>
  marks.map((mark) => ({
    kind: "decide" as const,
    decision: randomId<never>(),
    mark: mark.id,
    state,
    reason: null,
    applied: applied(mark),
  }));

export function Batch({
  model,
  verb,
  onDone,
}: {
  model: Model;
  verb: Verb;
  onDone: () => void;
}) {
  const [found, setFound] = useState<Plan>();
  // 做没做成都可能是列表旧了，再读一次。
  const [round, setRound] = useState(0);
  const { counts } = model.state.value;
  const shown = useShown();
  useLayoutEffect(() => {
    // 切走了不发请求，回来再读一遍。读回来以前，走时列的那份不给按。要赶在画出来以前停：等画完才收，
    // 刚到的答复还会追问下一页。
    if (!shown) return setFound(undefined);
    let gone = false;
    let lost = 0;
    const { origins } = model.state.value.filter;
    void model
      .everyMatching(
        { states: ["open"], kinds: ["suggestion"], origins },
        { lost: (ids) => (lost = ids.length), wanted: () => !gone },
      )
      .then(
        (all) => {
          if (all && !gone) setFound({ ...plan(model, all, verb), lost });
        },
        (caught: unknown) => {
          if (!gone) model.session.fail(caught);
        },
      );
    return () => {
      gone = true;
    };
  }, [model, verb, counts, round, shown]);
  const word = verb === "accepted" ? "接受" : "拒绝";
  const run = async (take: readonly Mark[]) => {
    const changes = () => decisions(take, verb);
    const done = await model.change(changes, take, { verb, listed: true });
    if (done) onDone();
    else setRound(round + 1);
  };
  return (
    <section class="ai7-batch" aria-label="批量处理">
      {!found ? (
        <p>正在读…</p>
      ) : (
        <>
          <p>
            下面这 {found.take.length} 条
            {verb === "accepted" ? "会写进稿件" : "会记成拒绝，稿件不动"}
            ，撤销一次整批退回。
            {found.left > 0 &&
              `另有 ${found.left} 条不在里面：位置认不准、在表格里、和别的建议改同一处，或者同一组的没有列全，请一条条看。`}
            {found.unseen > 0 &&
              `其中 ${found.unseen} 条换上去的字里有原件里看不见的，要单独看。`}
            {found.lost > 0 &&
              `还有 ${found.lost} 条读不出来，也不在里面，这次不会动它们。`}
          </p>
          <Lines model={model} marks={found.take} />
          <button
            type="button"
            class="primary"
            disabled={found.take.length === 0}
            onClick={() => void run(found.take)}
          >
            {word}这 {found.take.length} 条
          </button>
        </>
      )}
      <button type="button" onClick={onDone}>
        先不做
      </button>
    </section>
  );
}

/** 整组接受前的一眼：看不见的成员也在里面。 */
export function Group({ model, review }: { model: Model; review: Review }) {
  const { mark, members, applied } = review;
  const close = () => model.set({ review: undefined });
  const open = members.filter((one) => one.state === "open");
  const cannot = open.some((one) => blocked(model, one));
  const unseen = open.some((one) => one.hidden);
  const { size } = mark.bundle!;
  // 一组要么一起办，列不全就不让办：写进去的不能有没看到的。
  const short = open.length !== size;
  const handled = members.length - open.length;
  // 改过的那一条照改的摆。
  const written = (one: Mark) =>
    one.id === mark.id && applied !== null ? applied : one.replacement;
  const run = async () => {
    const done = await model.change(
      () => decisions([mark], "accepted", () => applied),
      open,
      { verb: "accepted" },
    );
    if (!done) return model.review(mark, applied);
    // 写成了，卡片里那份写好的才用不着了。
    const draft = model.drafts.get(mark.id);
    if (draft?.form === "edit" && draft.value === applied) {
      model.drop(mark.id, true);
    }
    close();
  };
  return (
    <section class="ai7-batch" aria-label="整组接受">
      {open.length === 0 ? (
        <p class="ai7-card-flag">这一组已经处理过了，或者删掉了。</p>
      ) : short ? (
        <p class="ai7-card-flag">
          这一组应有 {size} 条，
          {handled > 0
            ? `其中${handled === 1 ? "一条" : ` ${handled} 条`}已经处理过了`
            : `只列出 ${open.length} 条`}
          ，现在不能整组接受。
          {handled > 0 && "想照剩下的改，就自己在稿件里改，再把剩下的拒绝掉。"}
        </p>
      ) : (
        <p>这一组有 {size} 条，会一起写进稿件，撤销一次整组退回。</p>
      )}
      {cannot && (
        <p class="ai7-card-flag">
          {unseen
            ? "换上去的字里有原件里看不见的，下面标出来了，整组接受不了。想照着改，就自己在稿件里改，再把这一组拒绝掉。"
            : "其中有位置认不准或在表格里的，整组接受不了。"}
        </p>
      )}
      <Lines model={model} marks={open} written={written} />
      <button
        type="button"
        class="primary"
        disabled={cannot || short}
        onClick={() => void run()}
      >
        接受整组 {open.length} 条
      </button>
      <button type="button" onClick={close}>
        先不做
      </button>
    </section>
  );
}
