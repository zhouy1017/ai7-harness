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
import { useApp, useRead, useShown } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { randomId } from "../../transport/id";
import type { Filling, Written } from "./desk";
import { unsureWords, WantedFields } from "./wanted";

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

/** 用哪个模型、缺什么、以前发过没有。`ready` 是能不能开始。 */
function useCheck(manuscript: ManuscriptId, request: TaskRequest) {
  const op = {
    name: "tasks.preview",
    params: { manuscript, request },
  } as const;
  const { value, error } = useRead(op);
  const attempts: AttemptId[] =
    value?.unknown.map(({ attempt }) => attempt) ?? [];
  // 同意的是看到的这几次、这一件事。名单变了，换了写哪一种，都要重新同意。
  const asked = JSON.stringify([request, attempts]);
  const [agreedTo, setAgreedTo] = useState<string>();
  const agreed = agreedTo === asked;
  const none = !!value?.routes.some(({ route }) => !route);
  const short = none || !!value?.missing.length;
  const ready = !!value && !short && (attempts.length === 0 || agreed);
  return {
    ready,
    resend: attempts,
    node: (
      <Seen
        preview={value}
        short={short}
        agreed={agreed}
        onAgree={(yes) => setAgreedTo(yes ? asked : undefined)}
        failed={error && <ReadFailed op={op} error={error} />}
      />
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
  failed: ComponentChildren;
}) {
  const app = useApp();
  if (!preview) return <>{failed || <p>正在看用哪个模型…</p>}</>;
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
  onClose,
  onStart,
}: {
  manuscript: ManuscriptId;
  /** 做什么：按改动更新另起一版、整篇重写…… */
  name: string;
  /** 哪一篇哪一版。 */
  whole: string;
  request: TaskRequest;
  onClose: () => void;
  onStart: (resend: AttemptId[]) => void;
}) {
  const check = useCheck(manuscript, request);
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
            onStart(check.resend);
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
  unsure,
  onChange,
  onClose,
  onLeave,
  onStart,
}: {
  manuscript: ManuscriptId;
  filling: Filling;
  /** 叫写过这一种，有没有开始还没查清。 */
  unsure: boolean;
  onChange: (filling: Filling) => void;
  onClose: () => void;
  onLeave: () => void;
  onStart: (written: Written, resend: AttemptId[]) => void;
}) {
  const { wanted, asked, again } = filling;
  // 看模型用不着那几个字：打一个字就问一次服务不值得。
  const [document] = useState(() => randomId<DocumentId>());
  const check = useCheck(manuscript, {
    kind: "write",
    document,
    ...wanted,
    audience: null,
    asked: null,
  });
  return (
    <Dialog label="新建文档" onClose={onClose} onLeave={onLeave}>
      {again && <p>上回没有开始写，填的都还在。</p>}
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
      {unsure && <p role="status">{unsureWords(wanted.what)}</p>}
      <footer>
        <button type="button" onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          class="primary"
          disabled={!check.ready || unsure}
          onClick={() => onStart({ wanted, asked: asked.trim() }, check.resend)}
        >
          开始写
        </button>
      </footer>
    </Dialog>
  );
}
