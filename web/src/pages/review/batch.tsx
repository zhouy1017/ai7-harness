// 一章里机械类的建议，看过以后一次接受；不满意，一步整批退回。

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import type { Finding } from "../../generated/Finding";
import type { IntentId } from "../../generated/IntentId";
import type { Mark } from "../../generated/Mark";
import { half, inTable } from "../../features/marks/actions";
import { type Model, modelOf } from "../../features/marks/model";
import { useApp, useShown } from "../../shell/context";
import { useStore } from "../../shell/store";
import { randomId } from "../../transport/id";
import type { Session } from "../manuscript/session";

/** 刚接受的那一批。`intent` 是稿件里的那一步，接受时自己定的号。 */
export interface Taken {
  title: string;
  count: number;
  intent: IntentId;
}

/** 能放进一批里的：还等着处置，也写明了改成什么。 */
export const batchable = (one: Finding): boolean =>
  one.views.includes("batch") &&
  one.mark !== null &&
  one.mark_state === "open" &&
  one.fix !== null;

interface Plan {
  take: readonly Mark[];
  /** 原句已经变了的。 */
  changed: number;
  /** 别的不能闷着写进去的。 */
  left: number;
  /** 这一批里标记读不出来的。 */
  lost: number;
  /** 已经处置过，或者找不到了的。 */
  gone: number;
}

const overlaps = ({ position: a }: Mark, { position: b }: Mark) =>
  a.paragraph === b.paragraph &&
  (a.start === b.start || (a.start < b.end && b.start < a.end));

/**
 * `all` 是全书还等着处置的修改建议：和这一批以外的抢同一处，也不闷着替编辑挑。`unreadable` 是全书里读不出来的
 * 那几条的号，不在这一批里的不用说。
 */
function plan(
  model: Model,
  all: readonly Mark[],
  unreadable: readonly string[],
  wanted: readonly Finding[],
) {
  const ids = new Set(wanted.map(({ mark }) => mark));
  const mine = all.filter(({ id }) => ids.has(id));
  const texts = new Map(
    model.session.editor?.paragraphs().map((one) => [one.id, one.text]),
  );
  const changed = new Set(
    mine.filter((one) => {
      const { paragraph, start, end } = one.position;
      const now = texts.get(paragraph)?.slice(start, end);
      return !one.placed || !!one.conflict || now !== one.quote;
    }),
  );
  const near = new Map<string, Mark[]>();
  for (const one of all) {
    const { paragraph } = one.position;
    const here = near.get(paragraph);
    if (here) here.push(one);
    else near.set(paragraph, [one]);
  }
  const fine = (one: Mark) =>
    !changed.has(one) &&
    !one.hidden &&
    !half(one) &&
    !inTable(model, one) &&
    !near
      .get(one.position.paragraph)!
      .some((other) => other !== one && other.placed && overlaps(one, other));
  const good = mine.filter(fine);
  // 一组的要一起写进去：有一条进不来，或者不在这一批里，整组不进。
  const listed = new Map<string, number>();
  for (const { bundle } of good) {
    if (bundle) listed.set(bundle.id, (listed.get(bundle.id) ?? 0) + 1);
  }
  const take = good.filter(
    ({ bundle }) => !bundle || listed.get(bundle.id) === bundle.size,
  );
  const bad = new Set(unreadable);
  const lost = wanted.filter(({ mark }) => bad.has(mark!)).length;
  return {
    take,
    changed: changed.size,
    left: mine.length - changed.size - take.length,
    lost,
    gone: wanted.length - mine.length - lost,
  } satisfies Plan;
}

export function BatchBox({
  session,
  title,
  wanted,
  lacking,
  onTaken,
  onClose,
}: {
  session: Session;
  title: string;
  wanted: readonly Finding[];
  /** 这一章的清单说不准，为什么。空的是读全了、核对过了。 */
  lacking: string;
  onTaken: (taken: Taken) => void;
  onClose: () => void;
}) {
  const model = modelOf(session);
  // 没做成可能是清单旧了，再读一次。
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLElement>(null);
  const key = JSON.stringify(
    wanted.map(({ id, mark, seen }) => [id, mark, seen?.at]),
  );
  const shown = useShown();
  // 要接受的换了、换了标记或者位置、重读了、切走又回来，就换一个。对不上现在这一次的，看过的也不算。
  const turn = useMemo(() => ({}), [key, round, lacking, shown]);
  const [read, setRead] = useState<{ turn: object; plan?: Plan }>();
  const now = read?.turn === turn ? read : undefined;
  const found = now?.plan;
  const failed = !!now && !found;
  useEffect(() => box.current!.focus(), []);
  useLayoutEffect(() => {
    // 切走了不发请求，回来再读一遍。要赶在画出来以前停：等画完才收，刚到的答复还会追问下一页。
    if (lacking || !shown) return;
    let current = true;
    let unreadable: readonly string[] = [];
    model
      .everyMatching(
        { states: ["open"], kinds: ["suggestion"], origins: [] },
        { lost: (ids) => (unreadable = ids), wanted: () => current },
      )
      .then(
        (all) => {
          if (!all || !current) return;
          setRead({ turn, plan: plan(model, all, unreadable, wanted) });
        },
        (caught: unknown) => {
          if (!current) return;
          setRead({ turn });
          session.fail(caught);
        },
      );
    return () => {
      current = false;
    };
  }, [turn]);
  const paragraphs = session.editor?.paragraphs() ?? [];
  const nth = new Map(paragraphs.map(({ id }, at) => [id, at + 1]));

  const run = async (take: readonly Mark[]) => {
    setBusy(true);
    let intent: string | undefined;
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
      // 照列出来的做，换了地方的不写。重交过的，以最后一次的号为准。
      { verb: "accepted", listed: true, sent: (now) => (intent = now) },
    );
    if (!done) {
      setBusy(false);
      setRound(round + 1);
      return;
    }
    onTaken({ title, count: take.length, intent: intent as IntentId });
  };

  const { take, changed, left, lost, gone } = found ?? {
    take: [],
    changed: 0,
    left: 0,
    lost: 0,
    gone: 0,
  };
  return (
    <section
      ref={box}
      class="ai7-accept"
      aria-label={`${title}：全部接受`}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing || busy) return;
        event.preventDefault();
        onClose();
      }}
    >
      {lacking && <p>{lacking}</p>}
      {!lacking && !now && <p>正在看这几条能不能接受…</p>}
      {failed && (
        <p>
          这几条没有读出来。
          <button type="button" onClick={() => setRound(round + 1)}>
            再试一次
          </button>
        </p>
      )}
      {found && (
        <>
          <p>
            下面这 {take.length} 条会写进稿件，撤销一次整批退回。
            {changed > 0 && `另有 ${changed} 条的原句已经变了，跳过不接受。`}
            {left > 0 &&
              `有 ${left} 条要一条条看，不在里面：在表格里、和别的建议改同一处、同一组的没有列全，或者换上去的字里有原件里看不见的。`}
            {gone > 0 && `有 ${gone} 条已经处置过，或者找不到了。`}
          </p>
          {lost > 0 && (
            <p>这一批里有 {lost} 条读不出来，不会接受。别的不受影响。</p>
          )}
          <ul>
            {take.map((one) => (
              <li key={one.id}>
                第 {nth.get(one.position.paragraph)} 段：
                {one.quote ? <del>{one.quote}</del> : "（添上）"} →{" "}
                {one.replacement ? <ins>{one.replacement}</ins> : "（删去）"}
              </li>
            ))}
          </ul>
        </>
      )}
      <div class="ai7-row ai7-actions">
        <button type="button" disabled={busy} onClick={onClose}>
          先不接受
        </button>
        {found && (
          <button
            type="button"
            class="primary"
            disabled={busy || take.length === 0}
            onClick={() => void run(take)}
          >
            接受这 {take.length} 条
          </button>
        )}
      </div>
    </section>
  );
}

/** 接受了几条，和一步退回。 */
export function TakenLine({
  session,
  taken,
  onDone,
}: {
  session: Session;
  taken: Taken;
  onDone: () => void;
}) {
  const app = useApp();
  const { manuscript } = useStore(session.book);
  const [busy, setBusy] = useState(false);
  const undo = async () => {
    setBusy(true);
    const step = session.begin("撤销", { rewrites: true });
    let later = false;
    try {
      const receipt = await session.perform(
        async () => {
          const read = await app.client.read({
            name: "manuscript.history",
            params: { manuscript },
          });
          const { value, version: base } = read!;
          // 只退这一批。后来又做过别的，头一步就不是它，不替编辑把别的退掉。
          later = value.undo?.intent !== taken.intent;
          if (later) return undefined;
          return {
            name: "manuscript.undo",
            params: {
              manuscript,
              base,
              intent: randomId(),
              undoes: taken.intent,
            },
          };
        },
        { toChange: true, step },
      );
      if (later) app.gaveUp();
      session.end(step, { refused: !receipt && !later });
      if (receipt) onDone();
      else if (later) {
        session.say(
          "接受这一批以后，稿件又改过别的，不能单退这一批。到稿件里按“撤销”，一步一步往回退。",
        );
      }
    } catch (caught) {
      session.end(step, { refused: true });
      session.fail(caught);
    } finally {
      setBusy(false);
    }
  };
  return (
    <p class="ai7-row" role="status">
      {taken.title}：接受了 {taken.count} 条，已经写进稿件。
      <button type="button" disabled={busy} onClick={() => void undo()}>
        撤销这一批
      </button>
      <button type="button" disabled={busy} onClick={onDone}>
        知道了
      </button>
    </p>
  );
}
