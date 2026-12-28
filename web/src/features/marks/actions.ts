// 一张卡片能做什么，做完选中哪一张。按钮和快捷键走同一处。

import type { Mark } from "../../generated/Mark";
import type { MarkState } from "../../generated/MarkState";
import { randomId } from "../../transport/id";
import type { Model } from "./model";
import { hasText } from "./places";

/** 这一条在表格里：稿件里的表格只能看，不能改。 */
export const inTable = (model: Model, mark: Mark): boolean =>
  !!model.session.element
    .querySelector(`p[data-id="${mark.position.paragraph}"]`)
    ?.closest("table");

/** 只写进去了半组：恢复旧版以后，一组里有的已经写进稿件，有的又开着。 */
export const half = ({ bundle }: Mark): boolean =>
  !!bundle && bundle.written > 0 && bundle.written < bundle.size;

/** 能接受的修改建议：还等着处置，位置认得准，写得进去。一组的要一起接受，看得到的有一条不行就都不行。 */
export const acceptable = (model: Model, mark: Mark): boolean =>
  mark.kind === "suggestion" &&
  mark.state === "open" &&
  mark.placed &&
  !mark.conflict &&
  !half(mark) &&
  !grouped(model, mark).some((one) => one.hidden) &&
  !inTable(model, mark);

/** 这一组现在手里有的几条。 */
export function grouped(model: Model, mark: Mark): Mark[] {
  if (!mark.bundle) return [mark];
  const { near, listed } = model.state.value;
  const all = new Map(
    [...near, ...listed]
      .filter((one) => one.bundle?.id === mark.bundle!.id)
      .map((one) => [one.id, one]),
  );
  return [...all.values()];
}

/** 这几条处置完了，选中接下来的那一张。做完时才挑：连着点的，排在前面的几下已经办掉了几张。 */
function onward(model: Model, gone: readonly Mark[]): () => void {
  const cards = model.listing().all;
  const ids = new Set(gone.map((one) => one.id));
  const at = cards.findIndex((one) => ids.has(one.id));
  const next = [
    ...cards.slice(at + 1),
    ...cards.slice(0, Math.max(0, at)).reverse(),
  ];
  return () => {
    for (const id of ids) model.handled.add(id);
    const left = new Set(model.listing().all.map((one) => one.id));
    const to = next.find(({ id }) => left.has(id) && !model.handled.has(id));
    model.select(to?.id);
  };
}

/** 写成了返回 `true`。没写成的，包括转成先看一遍整组的，返回 `false`：写的字要留着。 */
export async function decide(
  model: Model,
  mark: Mark,
  state: MarkState,
  { applied = null as string | null, id = "" } = {},
): Promise<boolean> {
  // 整组里有看不到的，或者有已经单独处理过的，不能闷着写进去：先全列出来。
  if (state === "accepted" && mark.bundle) {
    const near = model.state.value.near.filter(
      (one) => one.bundle?.id === mark.bundle!.id && one.state === "open",
    );
    if (near.length < mark.bundle.size) {
      await model.review(mark, applied);
      return false;
    }
  }
  const group = grouped(model, mark);
  const move = state === "open" ? undefined : onward(model, group);
  const done = await model.change(
    () => [
      {
        kind: "decide",
        decision: randomId(),
        mark: mark.id,
        state,
        reason: null,
        applied,
      },
    ],
    group,
    { id, verb: state },
  );
  if (done) move?.();
  return done;
}

export async function remove(model: Model, mark: Mark): Promise<void> {
  const group = grouped(model, mark);
  const move = onward(model, group);
  const done = await model.change(
    () => [{ kind: "remove", mark: mark.id }],
    group,
    { verb: "remove" },
  );
  if (done) move();
}

/** 快捷键 A：接受、已处理、办完了。没有可做的就什么也不做。 */
export function yes(model: Model, mark: Mark): void {
  if (mark.state !== "open") return;
  if (acceptable(model, mark)) void decide(model, mark, "accepted");
  else if (mark.kind === "comment" || mark.kind === "note") {
    void decide(model, mark, "resolved");
  }
}

/** 快捷键 R：拒绝、不处理、删掉。 */
export function no(model: Model, mark: Mark): void {
  if (mark.state !== "open") return;
  if (mark.kind === "suggestion" || mark.kind === "comment") {
    void decide(model, mark, "rejected");
  } else void remove(model, mark);
}

/** 重新定位到点下去时选中的地方。 */
export async function relocate(model: Model, mark: Mark): Promise<void> {
  const places = model.picked();
  const [place, more] = places;
  if (!place || more || (!hasText(place) && mark.quote !== "")) {
    return model.session.say(
      "先在稿件里选中这一条现在该指的那几个字，要在一段里面。",
    );
  }
  await model.change(
    ([now]) => [{ kind: "place", mark: mark.id, position: now!.position }],
    [mark],
    { places, verb: "place" },
  );
}
