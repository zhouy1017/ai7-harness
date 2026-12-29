import type { BookId } from "../../generated/BookId";
import type { App } from "../../shell/app";

/**
 * 这本书打开着的那一页里还有东西没落定（`Session.holds`），就说出来，返回真：导进去以后那一页要放掉
 * 重装，会跟着没了。
 * `sofar` 说现在做到了哪一步。
 */
export function askAboutUnsaved(
  app: App,
  book: BookId,
  sofar: string,
): boolean {
  const session = app.session(book);
  if (!session?.holds) return false;
  const close = (): void => app.notice.set(undefined);
  const { title } = session.book.value.info;
  app.notice.set({
    text: `《${title}》还有没存好的文字、批注或还没做完的一步，${sofar}先去看看那些要不要留。`,
    buttons: [
      [
        "去看那些字",
        () => {
          close();
          app.open(session.book.value, "manuscript");
        },
      ],
      ["知道了", close],
    ],
  });
  return true;
}
