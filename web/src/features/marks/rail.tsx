import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Mark } from "../../generated/Mark";
import type { MarkId } from "../../generated/MarkId";
import type { MarkKind } from "../../generated/MarkKind";
import type { MarkOrigin } from "../../generated/MarkOrigin";
import type { MarkState } from "../../generated/MarkState";
import { beginning } from "../../pages/manuscript/document";
import type { HalfPlace } from "../../pages/manuscript/localDrafts";
import type { Session } from "../../pages/manuscript/session";
import { withCommand } from "../../shell/keys";
import { useStore } from "../../shell/store";
import { randomId } from "../../transport/id";
import { no, yes } from "./actions";
import { Batch, Group, type Verb } from "./batch";
import { Card, goOn, KINDS, showKept, STATES } from "./card";
import {
  type Adding,
  AGAIN,
  CHANGED,
  type Model,
  MORE,
  modelOf,
  partOf,
  type Scope,
} from "./model";
import { hasText } from "./places";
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
      <Strays model={model} />
      {state.review && <Group model={model} review={state.review} />}
      {scope === "all" &&
        (batching ? (
          <Batch
            // 换了来源就是另一批，照旧来源列的那份不能再按。
            key={`${batching} ${filter.origins[0] ?? ""}`}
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

/** 这几处加不了这一种，为什么。 */
function refusal(
  kind: MarkKind,
  places: readonly HalfPlace[] | undefined,
): string | undefined {
  if (!places) return CHANGED;
  const suggests = kind === "suggestion";
  const [first] = places;
  if (!first || (!suggests && !places.some(hasText))) {
    return "先在稿件里选中要加的文字。";
  }
  if (suggests && places.length > 1) return "建议只能写在一段里面。";
  if (suggests && first.cell) return "表格里的字在这里不能改，可以加批注。";
  return undefined;
}

/** 告诉编辑会加在哪里。 */
function whereOf(model: Model, { kind, places }: Adding): string {
  const now = model.placesNow(places);
  if (!now) return "原来选的那一处，文字变过了。请在稿件里重新选一下。";
  const [first] = now;
  const { paragraph, start } = first!.position;
  const place = `第 ${model.session.editor?.nthOf(paragraph)} 段`;
  if (now.some(hasText)) {
    return `加在${place}“${beginning(now.map(({ text }) => text).join(""))}”`;
  }
  if (kind !== "suggestion") return "先在稿件里选中要加的文字。";
  const before = first!.whole.slice(0, start);
  return before
    ? `加在${place}“${before.length > 8 ? "…" : ""}${before.slice(-8)}”后面`
    : `加在${place}开头`;
}

/** 给选中的文字加一条。点按钮不抢走稿件里的选区。写到一半的记在模型里，拆了再装回来还在。 */
function Add({ model }: { model: Model }) {
  const adding = useStore(model.adding);
  const { resuming } = useStore(model.state);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (resuming !== null || !input.current) return;
    model.set({ resuming: undefined });
    goOn(input.current);
  }, [resuming]);
  /** 点下去时就定了加在哪里，等的时候编辑又选了别处，不跟着走。 */
  const add = async (kind: MarkKind, places: readonly HalfPlace[]) => {
    const now = model.placesNow(places);
    const why = refusal(kind, now);
    if (why) return model.session.say(why);
    const suggests = kind === "suggestion";
    const handed = kind === "highlight" ? undefined : model.handNew();
    if (kind !== "highlight" && !handed) {
      return model.tellBusy(AGAIN);
    }
    const text = handed?.value ?? null;
    const first = handed?.id ?? randomId<MarkId>();
    const done = await model.add(
      now!,
      (all) =>
        all.map(({ position }, nth) => ({
          id: partOf(first, nth),
          kind,
          position,
          replacement: suggests ? text : null,
          body: suggests ? null : text,
        })),
      handed?.id,
    );
    if (handed) model.heardNew(handed, done);
  };
  return (
    <div class="ai7-marks-add">
      {(Object.keys(ADDS) as MarkKind[]).map((one) => (
        <button
          key={one}
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (one === "highlight") return void add(one, model.picked());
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
            void add(adding.kind, adding.places);
          }}
        >
          <input
            ref={input}
            aria-label={ADDS[adding.kind][1]}
            value={adding.value}
            onInput={({ currentTarget }) => {
              model.write({ kind: adding.kind, value: currentTarget.value });
              showKept(currentTarget, model.adding.value!.value);
            }}
          />
          <button type="submit" class="primary">
            记下
          </button>
          <button type="button" onClick={() => model.write(undefined)}>
            取消
          </button>
          <p>{whereOf(model, adding)}</p>
        </form>
      )}
    </div>
  );
}

/** 写了字、卡片却已经不在了的：全文摆出来，让编辑拿走或者丢掉。 */
function Strays({ model }: { model: Model }) {
  const { resuming } = model.state.value;
  const [copied, setCopied] = useState<MarkId>();
  const section = useRef<HTMLElement>(null);
  const { strays } = model;
  const wanted = strays.some(({ mark }) => mark === resuming);
  useEffect(() => {
    if (!wanted) return;
    model.set({ resuming: undefined });
    section.current!.querySelector("button")!.focus();
  }, [wanted]);
  if (strays.length === 0) return null;
  return (
    <section class="ai7-batch" aria-label="没处放的字" ref={section}>
      <p>
        下面的字写了还没交上去，原来的卡片现在找不到了，多半是办完了，或者删掉了。要用就复制下来，不要就丢掉。
      </p>
      {strays.map(({ mark, value }) => (
        <Fragment key={mark}>
          <p class="ai7-stray" id={`ai7-stray-${mark}`}>
            {value}
          </p>
          <p class="ai7-card-actions">
            <button
              type="button"
              onClick={() => {
                const text = document.getElementById(`ai7-stray-${mark}`)!;
                getSelection()!.selectAllChildren(text);
                if (document.execCommand("copy")) setCopied(mark);
                else {
                  model.session.say(
                    "没有复制成。字已经选中，请按复制的快捷键。",
                  );
                }
              }}
            >
              {copied === mark ? "已复制" : "复制"}
            </button>
            <button type="button" onClick={() => model.drop(mark)}>
              丢掉
            </button>
          </p>
        </Fragment>
      ))}
    </section>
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
