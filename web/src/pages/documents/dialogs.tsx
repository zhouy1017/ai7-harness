// 两个确认框：新建一篇，和点按钮让 AI 改之前看一眼（FR-TSK-002）。
// 另外只问两种：上次发过、结果不明的要不要重发，模型没有配（FR-TSK-003）。

import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AttemptId } from "../../generated/AttemptId";
import type { Channel } from "../../generated/Channel";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentKind } from "../../generated/DocumentKind";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { TaskPreview } from "../../generated/TaskPreview";
import type { TaskRequest } from "../../generated/TaskRequest";
import { TASK_ACTIONS } from "../../features/why/words";
import { useApp, useRead, useShown } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { randomId } from "../../transport/id";
import { CHANNELS, KINDS, WRITABLE } from "./words";

const TIERS = { low: "低", medium: "中", high: "高" } as const;

function Dialog({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ComponentChildren;
}) {
  const box = useRef<HTMLDialogElement>(null);
  const shown = useShown();
  useLayoutEffect(() => {
    if (!shown) return onClose();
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
  const [agreed, setAgreed] = useState(false);
  const none = !!value?.routes.some(({ route }) => !route);
  const short = none || !!value?.missing.length;
  const ready = !!value && !short && (value.unknown.length === 0 || agreed);
  const resend: AttemptId[] = agreed
    ? (value?.unknown.map(({ attempt }) => attempt) ?? [])
    : [];
  return {
    ready,
    resend,
    node: (
      <Seen
        preview={value}
        short={short}
        agreed={agreed}
        onAgree={setAgreed}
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
          这件事以前发出去过，不知道对方收到没有。再发一次可能重复收费，我同意重发。
        </label>
      )}
    </>
  );
}

export function ConfirmRevise({
  manuscript,
  name,
  title,
  request,
  onClose,
  onStart,
}: {
  manuscript: ManuscriptId;
  /** 做什么：按改动更新另起一版、整篇重写…… */
  name: string;
  /** 哪一篇。 */
  title: string;
  request: TaskRequest;
  onClose: () => void;
  onStart: (resend: AttemptId[]) => void;
}) {
  const check = useCheck(manuscript, request);
  return (
    <Dialog label={name} onClose={onClose}>
      <p>范围：“{title}”这一篇。写完另起一版，原来的各版不动。</p>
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

export interface Wanted {
  what: DocumentKind;
  audience: string | null;
  channel: Channel;
  asked: string | null;
}

export function NewDocument({
  manuscript,
  onClose,
  onStart,
}: {
  manuscript: ManuscriptId;
  onClose: () => void;
  onStart: (wanted: Wanted, resend: AttemptId[]) => void;
}) {
  const [what, setWhat] = useState<DocumentKind>("press");
  const [audience, setAudience] = useState("");
  const [channel, setChannel] = useState<Channel>("external");
  const [asked, setAsked] = useState("");
  // 看模型用不着那几个字：打一个字就问一次服务不值得。
  const [document] = useState(() => randomId<DocumentId>());
  const check = useCheck(manuscript, {
    kind: "write",
    document,
    what,
    audience: null,
    channel,
    asked: null,
  });
  return (
    <Dialog label="新建文档" onClose={onClose}>
      <fieldset>
        <legend>写什么</legend>
        {WRITABLE.map((kind) => (
          <label key={kind}>
            <input
              type="radio"
              name="kind"
              checked={what === kind}
              onChange={() => setWhat(kind)}
            />
            {KINDS[kind]}
          </label>
        ))}
      </fieldset>
      <label>
        给谁看
        <input
          value={audience}
          placeholder="可以不填，不填按对外写"
          onInput={(event) => setAudience(event.currentTarget.value)}
        />
      </label>
      <fieldset>
        <legend>发到哪</legend>
        {(["external", "internal", "author"] as const).map((one) => (
          <label key={one}>
            <input
              type="radio"
              name="channel"
              checked={channel === one}
              onChange={() => setChannel(one)}
            />
            {CHANNELS[one]}
          </label>
        ))}
      </fieldset>
      <label>
        要求
        <textarea
          rows={2}
          value={asked}
          placeholder="可以不写。比如：短一点"
          onInput={(event) => setAsked(event.currentTarget.value)}
        />
      </label>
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
            const wanted = {
              what,
              audience: audience.trim() || null,
              channel,
              asked: asked.trim() || null,
            };
            onStart(wanted, check.resend);
          }}
        >
          开始写
        </button>
      </footer>
    </Dialog>
  );
}
