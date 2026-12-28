import type { TargetedInputEvent } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { HiddenWhy } from "../../generated/HiddenWhy";
import type { HiddenWords } from "../../generated/HiddenWords";
import type { Mark } from "../../generated/Mark";
import type { MarkDecision } from "../../generated/MarkDecision";
import type { MarkReply } from "../../generated/MarkReply";
import type { MarkSource } from "../../generated/MarkSource";
import type { ReplyId } from "../../generated/ReplyId";
import {
  acceptable,
  decide,
  grouped,
  half,
  inTable,
  no,
  relocate,
  remove,
} from "./actions";
import { AGAIN, type Draft, hasBreaks, type Model } from "./model";

export const KINDS = {
  suggestion: "建议",
  comment: "批注",
  note: "备注",
  highlight: "高亮",
} as const;

export const STATES = {
  open: "待处理",
  accepted: "已接受",
  rejected: "已拒绝",
  resolved: "已办完",
} as const;

const TIERS = { low: "低", medium: "中", high: "高" } as const;

function sourceName(source: MarkSource): string {
  switch (source.from) {
    case "editor":
      return "编辑";
    case "author":
      return source.name;
    case "model": {
      const tier = source.tier ? `（${TIERS[source.tier]}档）` : "";
      return `${source.name}${tier}`;
    }
  }
}

const RETURNED = {
  accepted: "接受过，恢复旧版时退回了。",
  edited: "这里手改过，恢复旧版后回到了原样。手改过的字还在恢复前那一版里。",
} as const;

const HIDDEN: Record<HiddenWhy, string> = {
  hidden: "设成了隐藏",
  same_colour: "颜色和底色一样",
  too_small: "字小得看不见",
  zero_width: "夹着看不见的字符",
};

/** 换上去的字。原件里看不见的几处标出来，样子和稿件里的一样。 */
export function Words({
  text,
  hidden = [],
}: {
  text: string | null;
  hidden?: readonly HiddenWords[] | undefined;
}) {
  const words = text ?? "";
  let from = 0;
  const parts = hidden.flatMap(({ start, end, why }) => {
    const plain = words.slice(from, start);
    from = end;
    return [
      plain,
      <span
        key={start}
        class={`ai7-hidden ai7-hidden-${why}`}
        title={`在原件里看不见：${HIDDEN[why]}`}
      >
        {words.slice(start, end)}
      </span>,
    ];
  });
  return (
    <ins>
      {parts}
      {words.slice(from)}
    </ins>
  );
}

/** 这几处各是怎么藏的，一样的只说一遍。 */
const waysOf = (hidden: readonly HiddenWords[]): string =>
  [...new Set(hidden.map(({ why }) => HIDDEN[why]))].join("、");

type Box = HTMLInputElement | HTMLTextAreaElement;

/** 光标放到写好的字后面，接着写。 */
export function goOn(input: Box): void {
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

/** 记下的和框里的不一样了（见模型里的 `fitting`）：框里当场换过来，光标留在原处。 */
export function showKept(input: Box, kept: string): void {
  if (input.value === kept) return;
  const at = input.selectionStart;
  input.value = kept;
  input.setSelectionRange(at, at);
}

export function Card({
  model,
  mark,
  selected,
  open,
  onOpen,
}: {
  model: Model;
  mark: Mark;
  selected: boolean;
  /** 理由、处置记录和回复摆出来了。 */
  open: boolean;
  onOpen: () => void;
}) {
  // 卡片里点开的小表单。写到一半的记在模型里，卡片拆了再装回来还在。
  const [, redraw] = useState(0);
  const input = useRef<Box | null>(null);
  const draft = model.drafts.get(mark.id);
  const keep = (next: Pick<Draft, "form" | "value"> | undefined) => {
    model.keep(mark, next);
    redraw((times) => times + 1);
  };
  const form = draft?.form;
  const value = draft?.value ?? "";
  const show = (next: Draft["form"] | undefined, start = "") =>
    keep(next && { form: next, value: start });
  const setValue = (next: string) => keep({ form: form!, value: next });
  // 编辑说了要接着写这一条：框摆出来了就把光标放进去。
  useEffect(() => {
    if (model.state.value.resuming !== mark.id || !input.current) return;
    model.set({ resuming: undefined });
    goOn(input.current);
  });
  const submit = async () => {
    if (form === "reply" && !value.trim()) return;
    const handed = model.hand(mark.id);
    if (!handed) return model.tellBusy(AGAIN);
    const id = handed.id!;
    const change = (): Promise<boolean> => {
      if (form === "edit") {
        return decide(model, mark, "accepted", { applied: value, id });
      }
      if (form === "reply") {
        return model.change(
          () => [
            { kind: "reply", reply: id as ReplyId, mark: mark.id, body: value },
          ],
          [],
          { id },
        );
      }
      const { body } = mark;
      const to = "suggestion";
      return model.change(
        () => [
          { kind: "rewrite", mark: mark.id, to, replacement: value, body },
        ],
        [mark],
        { id },
      );
    };
    // 没做成的留着，改改再交，不用重打。
    model.heard(mark.id, handed, await change());
  };
  const waiting = mark.state === "open";
  const lost = waiting && !mark.placed && !mark.conflict;
  const can = acceptable(model, mark);
  const partly = half(mark);
  const box = {
    ref: (one: Box | null) => {
      input.current = one;
    },
    "aria-label":
      form === "edit"
        ? "改后的文字"
        : form === "reply"
          ? "回复内容"
          : "建议改成",
    value,
    onInput: ({ currentTarget }: TargetedInputEvent<Box>) => {
      setValue(currentTarget.value);
      showKept(currentTarget, model.drafts.get(mark.id)!.value);
    },
  };
  return (
    <div
      id={`ai7-card-${mark.id}`}
      role="option"
      aria-selected={selected}
      class={`ai7-card ai7-card-${mark.kind}`}
      onClick={(event) => {
        model.select(mark.id);
        // 点按钮是处置这一条，正文不用动。
        const target = event.target as Element;
        if (!target.closest("button, input, form")) {
          model.text?.show(mark.position.paragraph);
        }
      }}
    >
      <p class="ai7-card-head">
        <b>{KINDS[mark.kind]}</b>
        <span>{sourceName(mark.source)}</span>
        {!waiting && <span>{STATES[mark.state]}</span>}
        {mark.bundle && (
          <span>
            一组 {mark.bundle.size} 条，
            {partly ? `${mark.bundle.written} 条已经写进稿件` : "一起处理"}
          </span>
        )}
        {mark.replies > 0 && <span>{mark.replies} 条回复</span>}
      </p>
      {lost && <p class="ai7-card-flag">位置待确认：原来的字找不准了。</p>}
      {waiting && mark.conflict && (
        <p class="ai7-card-flag">
          冲突：这里的字已经照另一条建议改过了。可以拒绝，或者重新定位。
        </p>
      )}
      {/* 定位不上的报在附近的段上，那一段是不是表格和它没关系。 */}
      {waiting &&
        mark.kind === "suggestion" &&
        mark.placed &&
        inTable(model, mark) && (
          <p class="ai7-card-flag">
            表格里的字在这里不能改，这条建议没法接受，可以拒绝。
          </p>
        )}
      {mark.returned && (
        <p class="ai7-card-flag">
          {RETURNED[mark.returned.why]}
          {mark.returned.why === "accepted" && can && "要改就再接受一次。"}
        </p>
      )}
      {partly && waiting && (
        <p class="ai7-card-flag">
          这一组有的已经写进稿件，剩下的不能再接受。想照着改，就自己在稿件里改；拒绝只办没写进去的那几条。
        </p>
      )}
      {partly && mark.state === "rejected" && (
        <p class="ai7-card-flag">
          这一组有的已经写进稿件，重新打开只办没写进去的那几条。
        </p>
      )}
      {waiting &&
        (mark.hidden ? (
          <p class="ai7-card-flag">
            换上去的字里，标出来的在原件里看不见（{waysOf(mark.hidden)}
            ），这一条不能接受。想照着改，就自己在稿件里改，再把它拒绝掉。
          </p>
        ) : (
          grouped(model, mark).some((one) => one.hidden) && (
            <p class="ai7-card-flag">
              同一组里，有一条换上去的字里有原件里看不见的，整组不能接受。想照着改，就自己在稿件里改，再把这一组拒绝掉。
            </p>
          )
        ))}
      {mark.kind === "suggestion" ? (
        <p class="ai7-card-quote">
          <del>{mark.quote}</del> →{" "}
          <Words text={mark.replacement} hidden={mark.hidden} />
        </p>
      ) : (
        <p class="ai7-card-quote">{mark.quote}</p>
      )}
      {mark.body && <p>{mark.body}</p>}
      {open && <Thread model={model} mark={mark} />}
      {/* 按钮点了就没了，不让它拿走焦点：原来在稿件里打字的，接着打。 */}
      {form ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          {/* 单行的框会把软回车悄悄吃掉。 */}
          {form !== "reply" && hasBreaks(mark) ? (
            <textarea rows={3} {...box} />
          ) : (
            <input {...box} />
          )}
          <button type="submit" class="primary">
            {form === "edit"
              ? "照这样接受"
              : form === "reply"
                ? "回复"
                : "改成建议"}
          </button>
          <button type="button" onClick={() => show(undefined)}>
            取消
          </button>
        </form>
      ) : (
        <p
          class="ai7-card-actions"
          onMouseDown={(event) => event.preventDefault()}
        >
          {waiting ? (
            <>
              {can && (
                <>
                  <button
                    type="button"
                    class="primary"
                    onClick={() => void decide(model, mark, "accepted")}
                  >
                    接受
                  </button>
                  <button
                    type="button"
                    onClick={() => show("edit", mark.replacement!)}
                  >
                    改一改再接受
                  </button>
                </>
              )}
              {(mark.kind === "comment" || mark.kind === "note") && (
                <button
                  type="button"
                  class="primary"
                  onClick={() => void decide(model, mark, "resolved")}
                >
                  {mark.kind === "note" ? "办完了" : "已处理"}
                </button>
              )}
              {(mark.kind === "suggestion" || mark.kind === "comment") && (
                <button type="button" onClick={() => no(model, mark)}>
                  {mark.kind === "comment" ? "不处理" : "拒绝"}
                </button>
              )}
              {mark.kind === "comment" && (
                <>
                  <button type="button" onClick={() => show("reply")}>
                    回复
                  </button>
                  {mark.placed && !mark.bundle && (
                    <button type="button" onClick={() => show("rewrite")}>
                      转为建议
                    </button>
                  )}
                </>
              )}
              {!mark.placed && (
                <button
                  type="button"
                  onClick={() => void relocate(model, mark)}
                >
                  重新定位
                </button>
              )}
            </>
          ) : mark.kind === "suggestion" && mark.state === "accepted" ? (
            <span>已经写进稿件，要改回去请用撤销。</span>
          ) : (
            <button
              type="button"
              onClick={() => void decide(model, mark, "open")}
            >
              重新打开
            </button>
          )}
          {(mark.kind === "note" || mark.kind === "highlight") && (
            <button type="button" onClick={() => void remove(model, mark)}>
              删掉
            </button>
          )}
          <button type="button" aria-expanded={open} onClick={onOpen}>
            {open ? "收起" : "记录"}
          </button>
        </p>
      )}
    </div>
  );
}

/** 处置记录和回复，点开了才读。 */
function Thread({ model, mark }: { model: Model; mark: Mark }) {
  const [thread, setThread] = useState<{
    decisions: MarkDecision[];
    replies: MarkReply[];
  }>();
  useEffect(() => {
    let gone = false;
    const { session } = model;
    const { manuscript } = session.book.value;
    const params = { manuscript, mark: mark.id, after: null };
    void Promise.all([
      session.app.client.read({ name: "marks.decisions", params }),
      session.app.client.read({ name: "marks.replies", params }),
    ]).then(
      ([decisions, replies]) => {
        if (gone) return;
        setThread({
          decisions: decisions!.value.items,
          replies: replies!.value.items,
        });
      },
      (caught: unknown) => session.fail(caught),
    );
    return () => {
      gone = true;
    };
  }, [model, mark]);
  if (!thread) return <p>正在读…</p>;
  if (thread.decisions.length + thread.replies.length === 0) {
    return <p>还没有处置记录和回复。</p>;
  }
  return (
    <ul>
      {thread.decisions.map((one) => (
        <li key={one.id}>
          {STATES[one.state]}
          {one.applied !== null && `，改成了“${one.applied}”`}
          {one.reason && `：${one.reason}`}
        </li>
      ))}
      {thread.replies.map((one) => (
        <li key={one.id}>
          {one.author}：{one.body}
        </li>
      ))}
    </ul>
  );
}
