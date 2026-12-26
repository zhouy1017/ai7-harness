import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Mark } from "../../generated/Mark";
import type { MarkKind } from "../../generated/MarkKind";
import type { MarkOrigin } from "../../generated/MarkOrigin";
import type { MarkState } from "../../generated/MarkState";
import { beginning } from "../../pages/manuscript/document";
import type { Session } from "../../pages/manuscript/session";
import { withCommand } from "../../shell/keys";
import { useStore } from "../../shell/store";
import { randomId } from "../../transport/id";
import { no, yes } from "./actions";
import { Batch, Group, type Verb } from "./batch";
import { Card, KINDS, STATES } from "./card";
import { hasText, type Model, MORE, modelOf, type Scope } from "./model";
import { topParagraph } from "./plugin";

const ORIGINS = { editor: "编辑", model: "模型", author: "作者" } as const;

/** 右栏。 */
export function Rail({ session }: { session: Session }) {
  const model = modelOf(session);
  const state = useStore(model.state);
  const { counts, scope, filter, current, listed, pages, next } = state;
  const [opened, setOpened] = useState<string>();
  const [batching, setBatching] = useState<Verb>();
  const root = useRef<HTMLDivElement>(null);
  const { cards, all, folds } = model.listing(state);
  useFollowText(model, root);

  // 只在换了选中的、或者它刚读出来时滚过去；别的重画不动右栏。
  const present = cards.some((one) => one.id === current);
  useEffect(() => {
    if (current) scrollRail(`ai7-card-${current}`);
  }, [current, present]);

  const waiting = (counts?.marks ?? [])
    .filter((one) => one.state === "open")
    .reduce((sum, one) => sum + one.count, 0);

  const walk = (backwards: boolean) => {
    const at = all.findIndex((one) => one.id === current);
    // 选中的那一张稿件和右栏里都看不到了：从眼前的地方接着走。
    if (at < 0) {
      // 刚往视野外走了一步，那一张还没读出来：等它，别退回眼前。
      if (current && current === model.going) return;
      return select(fromHere(session, cards));
    }
    const to = all[at + (backwards ? -1 : 1)];
    if (!to) {
      if (scope === "follow") void model.beyond(all[at]!, backwards);
      return;
    }
    // 走到收着的那几条，先多摆一些。往上走只在这一处还没展开过时摆：很大的一堆，
    // 再往上靠“选中的那一张总摆着”一条条露出来。
    if (!cards.includes(to)) {
      const { paragraph } = to.position;
      const fold = [...folds.values()].find(
        (one) => one.paragraph === paragraph,
      );
      if (fold && !(backwards && state.unfolded.has(paragraph))) {
        model.unfold(fold);
      }
    }
    select(to);
  };
  const select = (mark: Mark | undefined) => {
    if (!mark) return;
    model.select(mark.id);
    model.text?.show(mark.position.paragraph);
  };

  const onKey = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.isComposing || event.altKey) return;
    if (target.matches("input, textarea, select")) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      // 别的平台的修饰键不算，也不能当成单按的“接受”“拒绝”。
      if (!withCommand(event) || (key !== "z" && key !== "y")) return;
      event.preventDefault();
      const redo = key === "y" || event.shiftKey;
      void session.history(redo ? "redo" : "undo");
      return;
    }
    // 按住不放只算一下：一路接受下去收不住。
    if (event.repeat && (key === "a" || key === "r")) {
      event.preventDefault();
      return;
    }
    const mark = cards.find((one) => one.id === current);
    if (key === "arrowdown" || key === "j") walk(false);
    else if (key === "arrowup" || key === "k") walk(true);
    else if (key === "a" && mark) yes(model, mark);
    else if (key === "r" && mark) no(model, mark);
    else if (key === "enter" && mark && target.matches("[role=listbox]")) {
      setOpened(opened === mark.id ? undefined : mark.id);
    } else return;
    event.preventDefault();
  };

  const scopes: [Scope, string][] = [
    ["follow", "跟着正文"],
    ["all", "全书"],
  ];
  if (counts?.unplaced || scope === "unplaced") {
    scopes.push(["unplaced", `位置待确认 ${counts?.unplaced ?? 0}`]);
  }
  if (counts?.conflicts || scope === "conflicts") {
    scopes.push(["conflicts", `冲突 ${counts?.conflicts ?? 0}`]);
  }
  if (counts?.unreviewed || scope === "unreviewed") {
    scopes.push(["unreviewed", `旧版检查结果 ${counts?.unreviewed ?? 0}`]);
  }

  return (
    <div class="ai7-marks" ref={root}>
      {counts && <p class="ai7-marks-count">待处理 {waiting}</p>}
      <div class="ai7-marks-scopes">
        {scopes.map(([one, label]) => (
          <button
            key={one}
            type="button"
            aria-pressed={scope === one}
            onClick={() => {
              setBatching(undefined);
              model.look(one);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {(scope === "follow" || scope === "all") && (
        <div class="ai7-marks-filters">
          <Choice
            label="状态"
            names={STATES}
            value={filter.states[0]}
            onChoose={(one) =>
              model.filterBy({ ...filter, states: one ? [one] : [] })
            }
          />
          <Choice<MarkKind>
            label="类别"
            names={KINDS}
            value={filter.kinds[0]}
            onChoose={(one) =>
              model.filterBy({ ...filter, kinds: one ? [one] : [] })
            }
          />
          <Choice<MarkOrigin>
            label="来源"
            names={ORIGINS}
            value={filter.origins[0]}
            onChoose={(one) =>
              model.filterBy({ ...filter, origins: one ? [one] : [] })
            }
          />
        </div>
      )}
      <Add model={model} />
      {state.review && <Group model={model} review={state.review} />}
      {scope === "all" &&
        (batching ? (
          <Batch
            key={batching}
            model={model}
            verb={batching}
            onDone={() => setBatching(undefined)}
          />
        ) : (
          <div class="ai7-marks-add">
            <button type="button" onClick={() => setBatching("accepted")}>
              批量接受建议
            </button>
            <button type="button" onClick={() => setBatching("rejected")}>
              批量拒绝建议
            </button>
          </div>
        ))}
      {(state.failed || state.countsFailed) && (
        <p class="ai7-failed">
          标记没有读出来，稿件不受影响。
          <button type="button" onClick={() => model.retry()}>
            再试一次
          </button>
        </p>
      )}
      {state.waiting && (
        <p class="ai7-marks-waiting">
          输入法里还有没选定的字，选好以后这一步接着做。
        </p>
      )}
      <div
        class="ai7-marks-list"
        role="listbox"
        tabIndex={0}
        aria-label="标记"
        aria-busy={state.busy}
        aria-activedescendant={current ? `ai7-card-${current}` : undefined}
        onKeyDown={onKey}
      >
        {cards.map((mark) => {
          const fold = folds.get(mark.id);
          return (
            <Fragment key={mark.id}>
              <Card
                model={model}
                mark={mark}
                selected={mark.id === current}
                open={opened === mark.id}
                onOpen={() =>
                  setOpened(opened === mark.id ? undefined : mark.id)
                }
              />
              {fold && (
                <p class="ai7-marks-more">
                  这一处还有 {fold.hidden} 条位置待确认的没摆出来。
                  <button type="button" onClick={() => model.unfold(fold)}>
                    再看 {Math.min(fold.hidden, MORE)} 条
                  </button>
                </p>
              )}
            </Fragment>
          );
        })}
      </div>
      {cards.length === 0 && (
        <p class="ai7-soon">
          {scope === "follow" ? "这附近没有符合的标记。" : "没有符合的标记。"}
        </p>
      )}
      {scope !== "follow" && (pages.length > 1 || next !== null) && (
        <p class="ai7-marks-pages">
          <button
            type="button"
            disabled={pages.length === 1}
            onClick={() => model.turn(false)}
          >
            上一页
          </button>
          <button
            type="button"
            disabled={next === null}
            onClick={() => model.turn(true)}
          >
            下一页
          </button>
          <span>这一页 {listed.length} 条</span>
        </p>
      )}
      <p class="ai7-marks-keys">
        在列表里：↑↓ 或 J K 走查，A 接受或办完，R 拒绝或删掉，回车看记录
      </p>
    </div>
  );
}

function Choice<Value extends string = MarkState>({
  label,
  names,
  value,
  onChoose,
}: {
  label: string;
  names: Record<Value, string>;
  value: Value | undefined;
  onChoose: (value: Value | undefined) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value ?? ""}
      onChange={(event) =>
        onChoose((event.currentTarget.value || undefined) as Value | undefined)
      }
    >
      <option value="">{label}：全部</option>
      {Object.entries<string>(names).map(([one, name]) => (
        <option key={one} value={one}>
          {name}
        </option>
      ))}
    </select>
  );
}

const ADDS = {
  comment: ["加批注", "批注内容"],
  suggestion: ["加建议", "建议改成"],
  note: ["加备注", "备注内容"],
  highlight: ["高亮", ""],
} as const;

/** 给选中的文字加一条。点按钮不抢走稿件里的选区。写到一半的记在模型里，拆了再装回来还在。 */
function Add({ model }: { model: Model }) {
  const adding = useStore(model.adding);
  const { asked } = useStore(model.state);
  const input = useRef<HTMLInputElement>(null);
  // 只在新说了一次时放光标，右栏收起来再打开不抢。
  const heard = useRef(asked);
  useEffect(() => {
    if (asked !== heard.current) input.current?.focus();
    heard.current = asked;
  }, [asked]);
  const add = async (what: MarkKind, written: string) => {
    // 写完以后可能又改选了别处，本机跟着记下，重开时才找得到它。
    if (what !== "highlight") model.write({ kind: what, value: written });
    const id = model.adding.value?.id;
    const done = await model.add(() => {
      const chosen = model.chosen();
      const found = what !== "highlight" && !!model.adding.value?.found;
      const parts =
        found && !chosen.some(hasText) ? model.foundPlaces() : chosen;
      if (!parts) {
        return refuse(
          "原来要加的那一处，文字变过了。请在稿件里重新选一下，写好的字还在。",
        );
      }
      const suggests = what === "suggestion";
      const [first] = parts;
      const nothing = !first || (!suggests && !hasText(first));
      if (nothing) return refuse("先在稿件里选中要加的文字。");
      if (suggests && parts.length > 1) return refuse("建议只能写在一段里面。");
      if (suggests && first.cell) {
        return refuse("表格里的字在这里不能改，可以加批注。");
      }
      return parts.map(({ position }, nth) => ({
        id: (nth === 0 && what !== "highlight" && id) || randomId(),
        kind: what,
        position,
        replacement: suggests ? written : null,
        body: suggests || what === "highlight" ? null : written,
      }));
    });
    // 等的时候又写了的，是下一条。
    if (!done || what === "highlight") return;
    const now = model.adding.value;
    model.write(undefined);
    if (now && now.value !== written) model.write(now);
  };
  const refuse = (why: string): undefined => {
    model.session.say(why);
    return undefined;
  };
  const place = adding?.found && adding.places.map(({ text }) => text).join("");
  return (
    <div class="ai7-marks-add">
      {(Object.keys(ADDS) as MarkKind[]).map((one) => (
        <button
          key={one}
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (one === "highlight") return void add(one, "");
            model.write({ kind: one, value: adding?.value ?? "" });
          }}
        >
          {ADDS[one][0]}
        </button>
      ))}
      {adding && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void add(adding.kind, adding.value);
          }}
        >
          <input
            ref={input}
            aria-label={ADDS[adding.kind][1]}
            value={adding.value}
            onInput={(event) =>
              model.write({
                kind: adding.kind,
                value: event.currentTarget.value,
              })
            }
          />
          <button type="submit" class="primary">
            记下
          </button>
          <button type="button" onClick={() => model.write(undefined)}>
            取消
          </button>
          {place && <p>加在“{beginning(place)}”</p>}
        </form>
      )}
    </div>
  );
}

/** 眼前往后的第一张。 */
function fromHere(session: Session, cards: readonly Mark[]): Mark | undefined {
  const { element } = session;
  return (
    cards.find((one) => {
      const found = element.querySelector(
        `p[data-id="${one.position.paragraph}"]`,
      );
      return !!found && found.getBoundingClientRect().bottom > 110;
    }) ?? cards[0]
  );
}

/** 把这一张卡片滚进右栏看得见的地方；`top` 是滚到最上面。只动右栏。 */
function scrollRail(id: string, top = false): void {
  const card = document.getElementById(id);
  const side = card?.closest(".ai7-side");
  if (!card || !side) return;
  const box = card.getBoundingClientRect();
  const around = side.getBoundingClientRect();
  if (top) side.scrollTop += box.top - around.top - 8;
  else if (box.top < around.top) side.scrollTop += box.top - around.top - 8;
  else if (box.bottom > around.bottom) {
    side.scrollTop += Math.min(
      box.bottom - around.bottom + 8,
      box.top - around.top - 8,
    );
  }
}

/** 正文滚到哪里，右栏跟到哪里。编辑的指针或者焦点在右栏里时不动。 */
function useFollowText(model: Model, root: { current: HTMLElement | null }) {
  useEffect(() => {
    let frame = 0;
    let top: string | undefined;
    const follow = () => {
      frame = 0;
      const side = root.current?.closest(".ai7-side");
      const state = model.state.value;
      if (!side || state.scope !== "follow") return;
      if (side.matches(":hover") || side.contains(document.activeElement)) {
        return;
      }
      const now = topParagraph(model.session.element);
      if (now === top) return;
      top = now;
      const first = fromHere(model.session, model.cards());
      if (first) scrollRail(`ai7-card-${first.id}`, true);
    };
    const later = () => {
      frame ||= requestAnimationFrame(follow);
    };
    addEventListener("scroll", later, { passive: true });
    // 滚到的地方的标记是后来才读到的：读到了再跟一次。
    let near = model.state.value.near;
    const stop = model.state.subscribe((state) => {
      if (state.near === near) return;
      near = state.near;
      top = undefined;
      // 等卡片画出来。
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(follow);
    });
    return () => {
      stop();
      removeEventListener("scroll", later);
      cancelAnimationFrame(frame);
    };
  }, [model]);
}
