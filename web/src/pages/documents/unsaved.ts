// 给外壳接的出口：文档页里还有哪些手改没有存上，这台电脑上记下了没有。
//
// 断开时的提示、关窗以前问一声，都可以照它说。哪一篇存上了、又打了字、记下了，这份清单跟着换；
// 空的就是全存上了。文档页没有打开过也算：上次没存上的，头一次叫它时读回来，接着交给服务。

import type { DocumentId } from "../../generated/DocumentId";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { App } from "../../shell/app";
import type { Store } from "../../shell/store";
import { deskOf } from "./desk";

export interface UnsavedEdit {
  /** 哪本书的稿件。 */
  manuscript: ManuscriptId;
  document: DocumentId;
  /** 篇名，照编辑眼前的。 */
  title: string;
  /** 连最后打的那个字都在这台电脑上记下了：窗口没了，重开还在。没记下的，关了窗口就没了。 */
  stored: boolean;
}

export const unsavedEdits = (app: App): Store<readonly UnsavedEdit[]> =>
  deskOf(app).edits.left;
