// 有书的文件在、书目里却没有列出来的：说几本、在哪里。

import type { UnlistedBooks } from "../../generated/UnlistedBooks";
import { useApp } from "../../shell/context";
import { useStore } from "../../shell/store";

export const unlistedWords = ({ count, folder }: UnlistedBooks): string =>
  `有 ${count} 本书没有列在书库里。文件还在“${folder}”，没有动过，别的书照常用。`;

export function Unlisted() {
  const unlisted = useStore(useApp().operations.system)?.unlisted;
  if (!unlisted) return null;
  return <p class="ai7-attention">{unlistedWords(unlisted)}</p>;
}
