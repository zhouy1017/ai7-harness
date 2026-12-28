import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { ServiceError } from "../../generated/ServiceError";
import { errorNotice } from "../../shell/nextStep";
import type { Doubt, Got } from "./reads";
import { READS } from "./words";

/** 重读一般一下就回来，过了这么久（毫秒）还没回来才说。不然任务每走一步，页面都要跳一下。 */
const SOON_MS = 500;

/**
 * 一份读取现在是什么情形：还在读、没读成、没核对成、没读全、有几条读不出来，都在这里说，能重试的给按钮。
 * 用到哪一份，就在旁边摆一个。`quiet` 是旁边的标题已经说了还在读，这里不再说一遍。
 */
export function Say({
  got,
  of,
  quiet = false,
}: {
  got: Got<unknown>;
  of: keyof typeof READS;
  quiet?: boolean;
}) {
  const { name, reading, failed, lost } = READS[of];
  if (got.state === "sure") return null;
  if (got.state === "reading") {
    return quiet ? null : <p role="status">{reading}</p>;
  }
  if (got.state === "failed") return <Failed says={failed} {...got} />;
  const one = (doubt: Doubt) => {
    switch (doubt.why) {
      case "stale":
        return (
          <Failed
            says={`${name}没有核对成，这里是上一次读到的，可能已经变了。`}
            {...doubt}
          />
        );
      case "broken":
        return <Failed says={`${name}没有读全，这里只是读到的。`} {...doubt} />;
      case "more":
        return quiet ? null : <p role="status">{name}还在往下读…</p>;
      case "changed":
        return (
          <Lasting>
            <p role="status">{name}有变化，正在重新读…</p>
          </Lasting>
        );
      case "beyond":
        return <p>这本书的任务很多，只看了最近动过的，更早的没有看。</p>;
      case "lost":
        return <p>{lost(doubt.count)}</p>;
    }
  };
  return <>{got.doubts.map(one)}</>;
}

function Failed({
  says,
  error,
  again,
}: {
  says: string;
  error: ServiceError;
  again: () => void;
}) {
  return (
    <div class="ai7-failed">
      <p>
        {says}
        {errorNotice(error, {}).text}
      </p>
      <button type="button" onClick={again}>
        再试一次
      </button>
    </div>
  );
}

/** 半秒还没过去的不摆。 */
export function Lasting({ children }: { children: ComponentChildren }) {
  const [due, setDue] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), SOON_MS);
    return () => clearTimeout(timer);
  }, []);
  return due ? <>{children}</> : null;
}
