// 版本：存为版本、清单、看旧版。

import { useState } from "preact/hooks";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useWhole } from "../versions/reading";
import { timeOf } from "../versions/state";
import { useSteady } from "./fresh";
import { SOURCES } from "./words";

/** 各稿的号。看旧版时，它依据的是第几稿，也从这里认。 */
export const roundsOf = (manuscript: ManuscriptId) =>
  ({ name: "versions.rounds", params: { manuscript, after: null } }) as const;

export function VersionsRail({
  manuscript,
  doc,
  looking,
  canSave,
  onSave,
  onLook,
}: {
  manuscript: ManuscriptId;
  doc: DocumentSummary;
  /** 正看着第几版。没有的是现在的样子。 */
  looking: number | undefined;
  canSave: boolean;
  onSave: (name: string) => Promise<boolean>;
  onLook: (version: number | undefined) => void;
}) {
  const { client } = useApp();
  const op = {
    name: "documents.versions",
    params: { manuscript, document: doc.id, after: null },
  } as const;
  const versions = useWhole(useRead(op), (after) =>
    client.read({ name: op.name, params: { ...op.params, after } }),
  );
  const whole = useSteady(versions.whole, doc.id);
  const rounds = useRead(roundsOf(manuscript));
  const [name, setName] = useState("");
  const save = async () => {
    const wanted = name.trim();
    if (!wanted) return;
    // 存的途中又改了名字的，不清掉。
    if (await onSave(wanted)) {
      setName((now) => (now.trim() === wanted ? "" : now));
    }
  };
  return (
    <div class="ai7-doc-versions">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <input
          aria-label="版本的名字"
          placeholder="起个名，比如：送营销前"
          maxLength={20}
          value={name}
          onInput={(event) => setName(event.currentTarget.value)}
        />
        <button type="submit" class="primary" disabled={!canSave}>
          存为版本
        </button>
      </form>
      {versions.error && <ReadFailed op={op} error={versions.error} />}
      <ul aria-label="全部版本">
        <li>
          <button
            type="button"
            aria-current={looking === undefined ? "true" : undefined}
            onClick={() => onLook(undefined)}
          >
            <span>现在的样子</span>
          </button>
        </li>
        {whole?.items.map((one) => {
          const round = rounds.value?.items.find(({ id }) => id === one.round);
          return (
            <li key={one.number}>
              <button
                type="button"
                aria-current={looking === one.number ? "true" : undefined}
                onClick={() => onLook(one.number)}
              >
                <span>
                  第 {one.number} 版 ·{" "}
                  {one.name ??
                    (one.restored_from
                      ? `恢复自第 ${one.restored_from} 版`
                      : SOURCES[one.source])}
                </span>
                <small>
                  {SOURCES[one.source]} · {timeOf(one.at)}
                  {round && ` · 依据第 ${round.number} 稿`}
                </small>
              </button>
            </li>
          );
        })}
      </ul>
      {!!whole?.unreadable && (
        <p>有 {whole.unreadable} 版读不出来，别的照常。</p>
      )}
    </div>
  );
}
