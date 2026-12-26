import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Decoration } from "prosemirror-view";
import type { Anchor } from "../../generated/Anchor";
import type { HiddenWhy } from "../../generated/HiddenWhy";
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
  /** 画好的图。换到光标另一边时要重新摆一次，不能重新取。 */
  images: Map<string, HTMLElement>;
  /** 点了注的号码，去看那一头。 */
  goTo(paragraph: ParagraphId): void;
}

const NOT_SHOWN: Record<NotShownWhy, string> = {
  too_large: "图太大，这里不显示",
  format: "这种格式的图，这里显示不了",
  outside: "图不在稿件文件里，只有一个链接",
  missing: "原件里找不到这张图",
};

/** 原件里看不见的字，鼠标停上去说为什么。 */
const HIDDEN: Record<HiddenWhy, string> = {
  hidden: "这些字在原件里看不见：设成了隐藏",
  same_colour: "这些字在原件里看不见：颜色和底色一样",
  too_small: "这些字在原件里看不见：字太小",
  zero_width: "这里夹着看不见的字符",
};

/** 每条注是几号，号码在正文的哪一段。改字不会动它，段落有增减才重新排。 */
export interface Numbers {
  labels: Map<ParagraphId, string>;
  heads: Map<ParagraphId, ParagraphId>;
}

export function numbersOf(doc: ProseMirrorNode, anchors: Anchors): Numbers {
  const labels = new Map<ParagraphId, string>();
  const heads = headsOfNotes(anchors);
  if (heads.size === 0) return { labels, heads };
  const parts = new Map<ParagraphId, Part>();
  eachParagraph(doc, (node) => {
    if (heads.has(idOf(node))) parts.set(idOf(node), node.attrs.part);
  });
  const counts = new Map<Part, number>();
  eachParagraph(doc, (node) => {
    for (const one of anchors.get(idOf(node)) ?? []) {
      const part = one.what === "note" && parts.get(one.note);
      if (one.what !== "note" || !part) continue;
      const count = (counts.get(part) ?? 0) + 1;
      counts.set(part, count);
      labels.set(one.note, part === "endnote" ? `尾${count}` : `${count}`);
    }
  });
  return { labels, heads };
}

/** 是标在字上的，不是夹在字中间的。它旁边的字照平常删。 */
export const isOnWords = (spec: { onWords?: boolean }): boolean =>
  !!spec.onWords;

/**
 * 一段里夹在字中间的图和注的号码，和标出来的看不见的字。只是画出来，不占文字的位置，也不能改。
 * `ahead` 那一处的画在光标后面：光标在它们前面，接着打的字也在前面。
 */
export function widgetsIn(
  node: ProseMirrorNode,
  position: number,
  anchors: readonly Anchor[],
  { labels, heads }: Numbers,
  host: WidgetsHost,
  ahead: number | undefined,
): Decoration[] {
  const all: Decoration[] = [];
  const put = (
    position: number,
    key: string,
    draw: () => HTMLElement,
    after = false,
  ) =>
    all.push(
      Decoration.widget(position, draw, {
        key: after ? `${key} after` : key,
        side: after ? 1 : -1,
        ignoreSelection: true,
      }),
    );
  const id = idOf(node);
  const number = labels.get(id);
  if (number) {
    const back = heads.get(id)!;
    put(position + 1, `head ${number}`, () =>
      noteNumber(number, "回到正文", () => host.goTo(back)),
    );
  }
  const same = new Map<string, number>();
  for (const one of anchors) {
    const at = position + 1 + Math.min(one.at, node.content.size);
    const after = one.at === ahead;
    if (one.what === "note") {
      const label = labels.get(one.note);
      if (!label) continue;
      const draw = () =>
        noteNumber(label, "看这条注", () => host.goTo(one.note));
      put(at, `note ${label}`, draw, after);
    } else if (one.what === "image") {
      const { source, original } = one;
      const part = node.attrs.part as Part;
      const key = `image ${id} ${original} ${source}`;
      const nth = (same.get(key) ?? 0) + 1;
      same.set(key, nth);
      const draw = (): HTMLElement => {
        const known = host.images.get(`${key} ${nth}`);
        if (known) return known;
        const fresh = image({ source, original, part }, host);
        host.images.set(`${key} ${nth}`, fresh);
        return fresh;
      };
      put(at, `${key} ${nth}`, draw, after);
    } else if (one.what === "hidden") {
      const { why } = one;
      const end = position + 1 + Math.min(one.end, node.content.size);
      // 一个字也不剩了的不标。
      if (at === end) continue;
      const look = {
        class: `ai7-hidden ai7-hidden-${why}`,
        title: HIDDEN[why],
      };
      all.push(Decoration.inline(at, end, look, { onWords: true }));
    }
  }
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
