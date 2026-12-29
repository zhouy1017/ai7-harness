// 说话的框旁边一直写着：这句话会改哪一篇哪一版，或者会另写怎样的一篇。发出去的就是写着的。
//
// 换成别的篇，就是打开那一篇：写着的、开着的、会改的，永远是同一篇。

import { useState } from "preact/hooks";
import type { DocumentId } from "../../generated/DocumentId";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { Wanted } from "./desk";
import { WantedFields, wantedWords } from "./wanted";
import type { Called } from "./words";

/** 这一篇现在不能改的，写明为什么。 */
export const stuckWords = (one: DocumentSummary): string =>
  one.read_only
    ? "（只能看）"
    : one.writing
      ? "（正在写）"
      : one.at.version === 0
        ? "（还没有写成）"
        : "";

export function Aim({
  doc,
  docs,
  called,
  dirty,
  looking,
  draft,
  onDraft,
  onSwitch,
}: {
  doc: DocumentSummary;
  docs: readonly DocumentSummary[];
  called: ReadonlyMap<DocumentId, Called>;
  /** 有还没存成版的手改。 */
  dirty: boolean;
  /** 正看着的旧版。 */
  looking: number | undefined;
  draft: Wanted | undefined;
  /** 换成另写一篇、改要写的是什么；空着是改回开着的这一篇。`moved` 是换了做什么，光标要跟过去。 */
  onDraft: (draft: Wanted | "start" | undefined, moved: boolean) => void;
  onSwitch: (document: DocumentId) => void;
}) {
  const [open, setOpen] = useState(false);
  if (draft) {
    return (
      <div class="ai7-doc-aim" role="group" aria-label="这句话会做什么">
        <p>
          会<strong>另写一篇</strong>：{wantedWords(draft)}。不动已有的。
        </p>
        <WantedFields
          name="box"
          value={draft}
          onChange={(next) => onDraft(next, false)}
        />
        <button type="button" onClick={() => onDraft(undefined, true)}>
          不另写了，改开着的这篇
        </button>
      </div>
    );
  }
  return (
    <div class="ai7-doc-aim" role="group" aria-label="这句话会做什么">
      <p>
        会改：<strong>{called.get(doc.id)?.whole}</strong>
        {dirty && "，连同你的手改"}
        {looking !== undefined &&
          `（现在的样子，不是正看着的第 ${looking} 版）`}
      </p>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        换一篇，或者另写
      </button>
      {open && (
        <ul aria-label="这句话对哪一篇做">
          <li>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onDraft("start", true);
              }}
            >
              另写一篇
            </button>
          </li>
          {docs
            .filter(({ id }) => id !== doc.id)
            .map((one) => (
              <li key={one.id}>
                <button
                  type="button"
                  disabled={!!stuckWords(one)}
                  onClick={() => onSwitch(one.id)}
                >
                  {called.get(one.id)?.whole}
                  {stuckWords(one)}
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
