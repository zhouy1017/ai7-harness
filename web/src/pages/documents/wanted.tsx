// 要新写的一篇：写哪一种、给谁看、发到哪。“新建”和说话的框用的是同一份。
//
// 发到哪从不替编辑猜：一开始总是对外（要先筛掉内部意见，FR-DOC-024），别的要自己点。

import type { DocumentKind } from "../../generated/DocumentKind";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { Wanted } from "./desk";
import { CHANNELS, KINDS, WRITABLE } from "./words";

/** 话里说了写哪一种就先选上，没说就和开着的这篇一样。写着什么，编辑开始以前都看得见。 */
export function wantedFor(said: string, here: DocumentSummary): Wanted {
  const what =
    WRITABLE.find((kind) => said.includes(KINDS[kind])) ??
    WRITABLE.find((kind) => kind === here.kind) ??
    "press";
  return { what, audience: null, channel: "external" };
}

export const tidy = (wanted: Wanted): Wanted => ({
  ...wanted,
  audience: wanted.audience?.trim() || null,
});

/** “新闻稿，给书店看，对外用”。 */
export function wantedWords(wanted: Wanted): string {
  const { what, audience, channel } = tidy(wanted);
  const who = audience ? `给${audience}看，` : "";
  return `${KINDS[what]}，${who}${CHANNELS[channel]}用`;
}

/** 叫写过这一种，有没有开始还没查清，怎么跟编辑说。 */
export const unsureWords = (what: DocumentKind): string =>
  `刚才叫写的${KINDS[what]}有没有开始还没查清，先不能再写一篇${KINDS[what]}，免得写两遍、花两份钱。左边写着那一件，点“查一下”。`;

export function WantedFields({
  name,
  value,
  onChange,
}: {
  /** 同一页上可能有两份，单选钮不能串。 */
  name: string;
  value: Wanted;
  onChange: (value: Wanted) => void;
}) {
  return (
    <div class="ai7-doc-wanted">
      <fieldset>
        <legend>写什么</legend>
        {WRITABLE.map((kind) => (
          <label key={kind}>
            <input
              type="radio"
              name={`${name}-kind`}
              checked={value.what === kind}
              onChange={() => onChange({ ...value, what: kind })}
            />
            {KINDS[kind]}
          </label>
        ))}
      </fieldset>
      <label>
        给谁看
        <input
          value={value.audience ?? ""}
          placeholder="可以不填。比如：书店"
          // 填到一半的回车不当成“开始”。
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
          onInput={(event) =>
            onChange({ ...value, audience: event.currentTarget.value })
          }
        />
      </label>
      <fieldset>
        <legend>发到哪</legend>
        {(["external", "internal", "author"] as const).map((one) => (
          <label key={one}>
            <input
              type="radio"
              name={`${name}-channel`}
              checked={value.channel === one}
              onChange={() => onChange({ ...value, channel: one })}
            />
            {CHANNELS[one]}
          </label>
        ))}
      </fieldset>
    </div>
  );
}
