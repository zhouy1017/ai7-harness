import type { Plugin } from "prosemirror-state";
import type { Session } from "../../pages/manuscript/session";
import { Soon } from "../../shell/pieces";

// 标记栏和稿件里的底色，由 T-205 做。稿件页只用下面这两样，名字和参数不变就不用动稿件页。

/**
 * 装进稿件编辑器的插件，稿件打开时叫一次。底色用装饰画，只画视野附近的；
 * 位置用 `pages/manuscript/editor` 的 `placeOf` 换算。
 */
export function marksPlugins(_session: Session): Plugin[] {
  return [];
}

/** 右栏。`session` 不变时一直是同一个组件，收起来再打开会重新装。 */
export function MarksRail(_: { session: Session }) {
  return <Soon />;
}
