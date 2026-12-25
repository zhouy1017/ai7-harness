// 批量接受：先把会改的一条条列出来，看过了才做。一次写，能一步撤销。

import { useEffect, useState } from "preact/hooks";
import type { Mark } from "../../generated/Mark";
import { randomId } from "../../transport/id";
import type { Model } from "./model";

interface Plan {
  take: Mark[];
  left: number;
  /** 段号，从 1 数起。 */
  at: ReadonlyMap<string, number>;
}

/** 位置认不准的、表格里的、和别的建议抢同一处的不放进来；同一组的有一条进不来，整组不进。 */
function plan(model: Model, all: readonly Mark[]): Plan {
  const paragraphs = model.session.editor?.paragraphs() ?? [];
  const at = new Map<string, number>(
    paragraphs.map((one, nth) => [one.id, nth + 1]),
  );
  const cells = new Set<string>(
    paragraphs.filter((one) => one.cell).map((one) => one.id),
  );
  const out = new Set<Mark>(
    all.filter(
      (one) => !one.placed || one.conflict || cells.has(one.position.paragraph),
    ),
  );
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
  const take = all.filter(
    (one) => !out.has(one) && !(one.bundle && groups.has(one.bundle.id)),
  );
  return { take, left: all.length - take.length, at };
}

export function Batch({ model, onDone }: { model: Model; onDone: () => void }) {
  const [found, setFound] = useState<Plan>();
  useEffect(() => {
    const { origins } = model.state.value.filter;
    void model
      .everyMatching({ states: ["open"], kinds: ["suggestion"], origins })
      .then(
        (all) => setFound(plan(model, all)),
        (caught: unknown) => model.session.fail(caught),
      );
  }, [model]);
  const accept = async (take: readonly Mark[]) => {
    const done = await model.change(
      () =>
        take.map((mark) => ({
          kind: "decide",
          decision: randomId(),
          mark: mark.id,
          state: "accepted",
          reason: null,
          applied: null,
        })),
      take,
    );
    if (done) onDone();
  };
  return (
    <section class="ai7-batch" aria-label="批量接受">
      {!found ? (
        <p>正在读…</p>
      ) : (
        <>
          <p>
            下面这 {found.take.length} 条会写进稿件，撤销一次整批退回。
            {found.left > 0 &&
              `另有 ${found.left} 条不在里面：位置认不准、在表格里，或者和别的建议改同一处，请一条条看。`}
          </p>
          <ul>
            {found.take.map((one) => (
              <li key={one.id}>
                第 {found.at.get(one.position.paragraph)} 段：
                <del>{one.quote}</del> → <ins>{one.replacement}</ins>
              </li>
            ))}
          </ul>
          <button
            type="button"
            class="primary"
            disabled={found.take.length === 0}
            onClick={() => void accept(found.take)}
          >
            接受这 {found.take.length} 条
          </button>
        </>
      )}
      <button type="button" onClick={onDone}>
        先不做
      </button>
    </section>
  );
}
