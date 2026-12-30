// 两个确认框：新建一篇，和点按钮让 AI 改之前看一眼（FR-TSK-002）。
// 另外只问两种：上次发过、结果不明的要不要重发，模型没有配（FR-TSK-003）。

import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AttemptId } from "../../generated/AttemptId";
import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { Route } from "../../generated/Route";
import type { TaskPreview } from "../../generated/TaskPreview";
import type { TaskRequest } from "../../generated/TaskRequest";
import { TASK_ACTIONS } from "../../features/why/words";
import { useApp, useShown } from "../../shell/context";
import { randomId } from "../../transport/id";
import { useRenewed } from "../tasks/dialogs";
import { lookOf, useLibrary, useNow, usePreview } from "../tasks/now";
import { nameOf, useRoutesMoved } from "../tasks/routes";
import { type Saw, useSawRestored } from "../tasks/sawRestored";
import {
  Blocked,
  useAgreed,
  useLook,
  useSameLibrary,
  useStarts,
} from "../tasks/starts";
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

/**
 * 开始以前编辑认过的：同意重发哪几次，知道里面有从备份恢复的。`seen` 是点开始时框里的那
 * 一份预览，不交出去：点了以后还要等的，交以前拿它和现在的比，见 `askAgain`。没有经过框的，没有它。
 */
export type Consent = {
  resend: AttemptId[];
  seen?: TaskPreview | undefined;
} & Saw;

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
  const seen = usePreview(op);
  const { value } = seen;
  const { library } = useLibrary();
  const settingsOp = { name: "settings.read" } as const;
  const providersOp = { name: "settings.providers" } as const;
  const settings = useNow(settingsOp);
  const providers = useNow(providersOp);
  // 换过书库的，算谁的钱也要照现在的说。没有换过的，名字没读到也照样能开始，走哪条通道总写着。
  const { sure, says } = useRenewed([
    [op, seen],
    ...(library > 0
      ? ([
          [settingsOp, settings],
          [providersOp, providers],
        ] as const)
      : []),
  ]);
  const attempts: AttemptId[] =
    value?.unknown.map(({ attempt }) => attempt) ?? [];
  const before = useStarts().blocking(job, attempts);
  // 同意的是看到的这一份、这一件事。有一样变了，换了写哪一种，都要重新同意。
  const choice = JSON.stringify(request);
  const look = useLook({ job, manuscript, attempts }, [choice, lookOf(value)]);
  const [agreed, agree] = useAgreed(look);
  const routesMoved = useRoutesMoved(choice, value?.routes);
  const restored = useSawRestored(
    !!value && (refused || !!value.restored),
    look,
    !sure,
  );
  const none = !!value?.routes.some(({ route }) => !route);
  const short = none || !!value?.missing.length;
  const ready =
    sure &&
    !short &&
    !before &&
    restored.ready &&
    (attempts.length === 0 || agreed);
  const consent: Consent = {
    resend: attempts,
    seen: value,
    ...restored.saw,
  };
  return {
    ready,
    consent,
    node: (
      <>
        <Seen
          preview={value}
          name={(route) => nameOf(route, settings.value, providers.value)}
          short={short}
          sure={sure}
          agreed={agreed}
          onAgree={agree}
          failed={!!seen.error}
          moved={routesMoved}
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
  name,
  short,
  sure,
  agreed,
  onAgree,
  failed,
  moved,
}: {
  preview: TaskPreview | undefined;
  name: (route: Route) => string;
  short: boolean;
  /** 读准了。没有读准的不能勾。 */
  sure: boolean;
  agreed: boolean;
  onAgree: (agreed: boolean) => void;
  /** 没读成：缘由另外说。 */
  failed: boolean;
  /** 线路自己变了，见 `useRoutesMoved`。 */
  moved: ComponentChildren;
}) {
  const app = useApp();
  if (!preview) return failed ? null : <p>正在看用哪个模型…</p>;
  return (
    <>
      <ul aria-label="用的模型">
        {preview.routes.map(({ tier, route }) => (
          <li key={tier}>
            {TIERS[tier]}档：{route ? name(route) : "还没有配"}
          </li>
        ))}
      </ul>
      {moved}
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
            disabled={!sure}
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
  const { same, says } = useSameLibrary();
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
      {says}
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
