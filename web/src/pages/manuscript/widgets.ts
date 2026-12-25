import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Decoration } from "prosemirror-view";
import type { NotShownWhy } from "../../generated/NotShownWhy";
import type { OriginalImage } from "../../generated/OriginalImage";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Part } from "../../generated/Part";
import type { SourceId } from "../../generated/SourceId";
import { type Anchors, eachParagraph, idOf } from "./document";
import { headsOfNotes } from "./structure";

/** 原件里的一张图。 */
export interface ImagePlace {
  original: SourceId;
  part: Part;
  source: string;
}

export interface WidgetsHost {
  image(place: ImagePlace): Promise<OriginalImage>;
  /** 点了注的号码，去看那一头。 */
  goTo(paragraph: ParagraphId): void;
}

const NOT_SHOWN: Record<NotShownWhy, string> = {
  too_large: "图太大，这里不显示",
  format: "这种格式的图，这里显示不了",
  outside: "图不在稿件文件里，只有一个链接",
  missing: "原件里找不到这张图",
};

/** 夹在字中间的图和注的号码。只是画出来，不占文字的位置，也不能改。 */
export function widgetsOf(
  doc: ProseMirrorNode,
  anchors: Anchors,
  host: WidgetsHost,
): Decoration[] {
  if (anchors.size === 0) return [];
  const all: Decoration[] = [];
  const heads = headsOfNotes(anchors);
  const parts = new Map<ParagraphId, Part>();
  eachParagraph(doc, (node) => {
    if (heads.has(idOf(node))) parts.set(idOf(node), node.attrs.part);
  });
  const numbers = new Map<ParagraphId, string>();
  const counts = new Map<Part, number>();
  const put = (position: number, key: string, draw: () => HTMLElement) =>
    all.push(
      Decoration.widget(position, draw, {
        key,
        side: -1,
        ignoreSelection: true,
      }),
    );
  eachParagraph(doc, (node, position) => {
    const id = idOf(node);
    const number = numbers.get(id);
    if (number) {
      const back = heads.get(id)!;
      put(position + 1, `head ${number}`, () =>
        noteNumber(number, "回到正文", () => host.goTo(back)),
      );
    }
    for (const one of anchors.get(id) ?? []) {
      const at = position + 1 + Math.min(one.at, node.content.size);
      if (one.what === "note") {
        const part = parts.get(one.note);
        if (!part) continue;
        const count = (counts.get(part) ?? 0) + 1;
        counts.set(part, count);
        const number = part === "endnote" ? `尾${count}` : `${count}`;
        numbers.set(one.note, number);
        put(at, `note ${number}`, () =>
          noteNumber(number, "看这条注", () => host.goTo(one.note)),
        );
      } else if (one.what === "image") {
        const { source, original } = one;
        const part = node.attrs.part as Part;
        put(at, `image ${part} ${original} ${source}`, () =>
          image({ source, original, part }, host),
        );
      }
    }
  });
  return all;
}

function noteNumber(
  number: string,
  title: string,
  go: () => void,
): HTMLElement {
  const element = document.createElement("sup");
  element.className = "ai7-note-number";
  element.textContent = number;
  element.title = title;
  element.addEventListener("mousedown", (event) => event.preventDefault());
  element.addEventListener("click", go);
  return element;
}

/** 看得见了才去取。取不到的留着位置，写明为什么。 */
function image(place: ImagePlace, host: WidgetsHost): HTMLElement {
  const element = document.createElement("span");
  element.className = "ai7-image";
  element.textContent = "图";
  const say = (why: string): void => {
    element.textContent = `〔${why}，导出时原样保留〕`;
  };
  const load = async (): Promise<void> => {
    element.textContent = "图…";
    try {
      const found = await host.image(place);
      if (found.kind === "not_shown") {
        say(NOT_SHOWN[found.why]);
        return;
      }
      const picture = document.createElement("img");
      picture.alt = "稿件里的图";
      picture.addEventListener("error", () => say(NOT_SHOWN.format));
      picture.src = `data:${found.media_type};base64,${found.data}`;
      element.replaceChildren(picture);
    } catch {
      say("图没有读出来，点一下再试");
      element.addEventListener("click", () => void load(), { once: true });
    }
  };
  const seen = new IntersectionObserver(
    (entries) => {
      if (!entries.some(({ isIntersecting }) => isIntersecting)) return;
      seen.disconnect();
      void load();
    },
    { rootMargin: "100% 0px" },
  );
  seen.observe(element);
  return element;
}
