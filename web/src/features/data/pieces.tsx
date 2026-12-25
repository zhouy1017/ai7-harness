import { useEffect, useState } from "preact/hooks";
import type { OperationId } from "../../generated/OperationId";
import { useApp } from "../../shell/context";
import type { Shown } from "../../shell/operations";
import { useStore } from "../../shell/store";
import { dataSession } from "./session";

/** 多久没有动静就换一句话，和角落里的长操作一样。 */
const QUIET_MS = 2000;

export function useData() {
  const app = useApp();
  const session = dataSession(app);
  const state = useStore(session.state);
  const link = useStore(app.link);
  return { app, session, state, ready: link.state === "ready" };
}

/** 正在做。总数不知道的只显示还在做。 */
export function Running({
  words,
  one,
}: {
  words: string;
  one: Shown | undefined;
}) {
  const app = useApp();
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    setQuiet(false);
    const timer = setTimeout(() => setQuiet(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [one?.movedAt]);
  const operation = one?.operation;
  const stopping = operation?.status.state === "cancelling";
  const { done, total } = operation?.progress ?? { done: 0, total: null };
  const id: OperationId | undefined =
    operation?.status.state === "running" ? operation.id : undefined;
  return (
    <div>
      <p>
        {stopping ? "正在停下" : words}
        {quiet ? "，还在做，没有停住…" : "…"}
      </p>
      <progress {...(total ? { value: done, max: total } : {})} />
      {id && (
        <button type="button" onClick={() => dataSession(app).stop(id)}>
          停下
        </button>
      )}
    </div>
  );
}

export function size(bytes: number): string {
  const mb = Math.max(1, Math.ceil(bytes / 1024 ** 2));
  return mb < 1024 ? `${mb} MB` : `${(mb / 1024).toFixed(1)} GB`;
}
