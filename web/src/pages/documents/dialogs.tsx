// 两个确认框：新建一篇，和点按钮让 AI 改之前看一眼（FR-TSK-002）。
// 另外只问两种：上次发过、结果不明的要不要重发，模型没有配（FR-TSK-003）。

import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AttemptId } from "../../generated/AttemptId";
import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { TaskPreview } from "../../generated/TaskPreview";
import type { TaskRequest } from "../../generated/TaskRequest";
import { TASK_ACTIONS } from "../../features/why/words";
import { useApp, useShown } from "../../shell/context";
import { randomId } from "../../transport/id";
import { useRenewed } from "../tasks/dialogs";
import { useNow } from "../tasks/now";
import { type Saw, useSawRestored } from "../tasks/sawRestored";
import { Blocked, useAgreed, useSameLibrary, useStarts } from "../tasks/starts";
import type { Filling, Written } from "./desk";
import { WantedFields } from "./wanted";

const TIERS = { low: "低", medium: "中", high: "高" } as const;

function Dialog({
  label,
  onClose,
  onLeave = onClose,
  children,
}: {
  label: string;
  /** 编辑收起来的。 */
  onClose: () => void;
  /** 编辑去了别的页，框跟着收。 */
  onLeave?: () => void;
  children: ComponentChildren;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const shown = useShown();
  useLayoutEffect(() => {
    if (!shown) return onLeave();
    if (!box.current!.open) box.current!.showModal();
  }, [shown]);
  return (
    <dialog
      ref={box}
      class="ai7-doc-dialog"
      aria-label={label}
      onClose={onClose}
    >
      <h2>{label}</h2>
      {children}
    </dialog>
  );
}

/** 开始以前编辑认过的：同意重发哪几次，知道里面有从备份恢复的。 */
export type Consent = { resend: AttemptId[] } & Saw;

/**
 * 用哪个模型、缺什么、以前发过没有、有没有从备份恢复的，同样的一件（`job`）是不是还占着。`ready` 是能不能
 * 开始，`consent` 是编辑认过什么，跟着交出去。`refused` 是刚交过一次，服务说有恢复回来的、编辑没有认过。
 */
function useCheck(
  manuscript: ManuscriptId,
  request: TaskRequest,
  job: string,
  refused = false,
) {
  const op = {
    name: "tasks.preview",
    params: { manuscript, request },
  } as const;
  const seen = useNow(op);
  const { value } = seen;
  const { sure, says } = useRenewed([[op, seen]]);
  const attempts: AttemptId[] =
    value?.unknown.map(({ attempt }) => attempt) ?? [];
  const before = useStarts().blocking(job, attempts);
  // 同意的是看到的这几次、这一件事。名单变了，换了写哪一种，都要重新同意。
  const [agreed, agree] = useAgreed(job, attempts, JSON.stringify(request));
  const restored = useSawRestored(
    !!value && (refused || !!value.restored),
    `${value?.restored} ${JSON.stringify(request)}`,
  );
  const none = !!value?.routes.some(({ route }) => !route);
  const short = none || !!value?.missing.length;
  const ready =
    sure &&
    !short &&
    !before &&
    restored.ready &&
    (attempts.length === 0 || agreed);
  const consent: Consent = { resend: attempts, ...restored.saw };
  return {
    ready,
    consent,
    node: (
      <>
        <Seen
          preview={value}
          short={short}
          agreed={agreed}
          onAgree={agree}
          failed={!!seen.error}
        />
        {restored.box}
        {says}
        {before && <Blocked key={before.task} start={before} />}
      </>
    ),
  };
}

function Seen({
  preview,
  short,
  agreed,
  onAgree,
  failed,
}: {
  preview: TaskPreview | undefined;
  short: boolean;
  agreed: boolean;
  onAgree: (agreed: boolean) => void;
  /** 没读成：缘由另外说。 */
  failed: boolean;
}) {
  const app = useApp();
  if (!preview) return failed ? null : <p>正在看用哪个模型…</p>;
  return (
    <>
      <ul aria-label="用的模型">
        {preview.routes.map(({ tier, route }) => (
          <li key={tier}>
            {TIERS[tier]}档：{route ? route.model : "还没有配"}
          </li>
        ))}
      </ul>
      {short && (
        <p>
          要用的模型还没有配好，或者缺这件事要用的能力。
          <button type="button" onClick={() => app.go({ page: "settings" })}>
            {TASK_ACTIONS.set_up_model}
          </button>
        </p>
      )}
      {preview.unknown.length > 0 && (
        <label>
          <input
            type="checkbox"
            checked={agreed}
            onChange={(event) => onAgree(event.currentTarget.checked)}
          />
          这件事以前发出去过 {preview.unknown.length}{" "}
          次，不知道对方收到没有。再发可能重复收费，我同意重发这{" "}
          {preview.unknown.length} 次。
        </label>
      )}
    </>
  );
}

export function ConfirmRevise({
  manuscript,
  name,
  whole,
  request,
  job,
  refused,
  onClose,
  onStart,
}: {
  manuscript: ManuscriptId;
  /** 做什么：按改动更新另起一版、整篇重写…… */
  name: string;
  /** 哪一篇哪一版。 */
  whole: string;
  request: TaskRequest;
  /** 见 `jobOf`。 */
  job: string;
  /** 见 `useCheck`。 */
  refused: boolean;
  onClose: () => void;
  onStart: (consent: Consent) => void;
}) {
  const check = useCheck(manuscript, request, job, refused);
  return (
    <Dialog label={name} onClose={onClose}>
      <p>范围：{whole}。写完另起一版，原来的各版不动。</p>
      {check.node}
      <footer>
        <button type="button" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          class="primary"
          disabled={!check.ready}
          onClick={() => {
            onClose();
            onStart(check.consent);
          }}
        >
          开始
        </button>
      </footer>
    </Dialog>
  );
}

/** “新建”。填的放在桌上（`desk.ts`），这一页拆掉再装、切走再回来都还在。 */
export function NewDocument({
  manuscript,
  filling,
  job,
  onChange,
  onClose,
  onLeave,
  onStart,
}: {
  manuscript: ManuscriptId;
  filling: Filling;
  /** 见 `jobOf`。 */
  job: string;
  onChange: (filling: Filling) => void;
  onClose: () => void;
  onLeave: () => void;
  onStart: (written: Written, consent: Consent) => void;
}) {
  const { wanted, asked, again, unsure, refused } = filling;
  // 看模型用不着那几个字：打一个字就问一次服务不值得。
  const [document] = useState(() => randomId<DocumentId>());
  const request = {
    kind: "write",
    document,
    ...wanted,
    audience: null,
    asked: null,
  } as const;
  const check = useCheck(manuscript, request, job, refused);
  const { same, why } = useSameLibrary();
  return (
    <Dialog label="新建文档" onClose={onClose} onLeave={onLeave}>
      {again && (
        <p>
          {unsure
            ? "填的都还在。上回照它叫写的那一次，有没有开始没查清，可能已经开始写了；再写可能写两遍、花两份钱。"
            : "上回没有开始写，填的都还在。"}
        </p>
      )}
      <WantedFields
        name="new"
        value={wanted}
        onChange={(wanted) => onChange({ ...filling, wanted })}
      />
      <label>
        要求
        <textarea
          // 填过的又摆出来，光标到这里，接着写。
          autofocus={again || !!asked}
          rows={2}
          value={asked}
          placeholder="可以不写。比如：短一点"
          onInput={(event) =>
            onChange({ ...filling, asked: event.currentTarget.value })
          }
        />
      </label>
      {check.node}
      {why && <p role="alert">{why}</p>}
      <footer>
        <button type="button" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          class="primary"
          disabled={!check.ready}
          onClick={() =>
            same() && onStart({ wanted, asked: asked.trim() }, check.consent)
          }
        >
          开始写
        </button>
      </footer>
    </Dialog>
  );
}
