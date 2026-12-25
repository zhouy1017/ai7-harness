import type { Plugin } from "prosemirror-state";
import type { Session } from "../../pages/manuscript/session";
import "./marks.css";
import { modelOf } from "./model";
import { plugin } from "./plugin";
import { Rail } from "./rail";

// 标记栏和稿件里的底色。稿件页只用下面这两样。

/** 装进稿件编辑器的插件，稿件打开时叫一次。底色用装饰画，只画视野附近的。 */
export function marksPlugins(session: Session): Plugin[] {
  return [plugin(modelOf(session))];
}

/** 右栏。`session` 不变时一直是同一个组件，收起来再打开会重新装。 */
export function MarksRail({ session }: { session: Session }) {
  return <Rail session={session} />;
}
