import { useState } from "preact/hooks";
import type { ChapterDifference } from "../../generated/ChapterDifference";
import type { Cursor } from "../../generated/Cursor";
import type { ParagraphDifference } from "../../generated/ParagraphDifference";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useWhole } from "./reading";
import type { Looking, Versions } from "./state";

type Two = Extract<Looking, { what: "compare" }>;

/** 只有几章变了的，直接摊开。 */
const OPEN = 3;

/** 两版哪里不一样：按章列，点开一章看每一段。 */
export function Comparing({
  versions,
  looking: two,
}: {
  versions: Versions;
  looking: Two;
}) {
  const { client } = useApp();
  const op = {
    name: "versions.compare",
    params: {
      manuscript: versions.manuscript,
      old: two.old.side,
      new: two.now.side,
      after: null,
    },
  } as const;
  const { whole, error, again } = useWhole(
    useRead(op),
    (after) => client.read({ name: op.name, params: { ...op.params, after } }),
    JSON.stringify(op),
  );
  const failed = error && <ReadFailed op={op} error={error} again={again} />;
  if (!whole) {
    if (failed) return failed;
    return <p class="ai7-soon">正在比较…</p>;
  }
  const changed = whole.items.filter(({ change }) => change !== "same");
  return (
    <div class="ai7-editor ai7-differences">
      {failed}
      <p class="ai7-cover-when">
        {changed.length === 0
          ? "这两版一模一样。"
          : `从“${two.old.name}”到“${two.now.name}”，有 ${changed.length} 章不一样。画了线的是去掉的，底色深的是加上的。`}
        {whole.unreadable > 0 && `有 ${whole.unreadable} 处读不出来，没有比。`}
      </p>
      {changed.map((one) => (
        <Chapter
          key={one.chapter ?? ""}
          versions={versions}
          two={two}
          one={one}
          unfolded={changed.length <= OPEN}
        />
      ))}
    </div>
  );
}

function Chapter({
  versions,
  two,
  one,
  unfolded,
}: {
  versions: Versions;
  two: Two;
  one: ChapterDifference;
  unfolded: boolean;
}) {
  const [open, setOpen] = useState(unfolded);
  const title =
    one.chapter === null ? "第一章以前" : one.title.trim() || "（没有名字）";
  return (
    <section>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <b>{title}</b> <small>{howMuch(one)}</small>
      </button>
      {open && (
        <Paragraphs
          versions={versions}
          two={two}
          chapter={one.chapter}
          after={null}
        />
      )}
    </section>
  );
}

function howMuch({
  change,
  added,
  removed,
  changed,
}: ChapterDifference): string {
  const counts = [
    changed > 0 && `改了 ${changed} 段`,
    added > 0 && `加了 ${added} 段`,
    removed > 0 && `去掉 ${removed} 段`,
  ].filter((one) => one);
  const same = counts.length === 0;
  if (change === "added") {
    counts.unshift(same ? "新分出来的一章，段落原来就有" : "新加的一章");
  }
  if (change === "removed") {
    counts.unshift(same ? "不再是一章，段落并到了别的章" : "去掉的一章");
  }
  if (change === "moved") counts.unshift("整章挪了地方");
  // 段数都没有变的，服务没有说是哪一样，这里也不猜。
  return counts.join("，") || "章名、分章或者段落的先后变了";
}

/** 一页一页地列。没有变的几段并成一句。 */
function Paragraphs({
  versions,
  two,
  chapter,
  after,
}: {
  versions: Versions;
  two: Two;
  chapter: ChapterDifference["chapter"];
  after: Cursor | null;
}) {
  const [more, setMore] = useState(false);
  const op = {
    name: "versions.compare_chapter",
    params: {
      manuscript: versions.manuscript,
      old: two.old.side,
      new: two.now.side,
      chapter,
      after,
    },
  } as const;
  const { value, error } = useRead(op);
  if (!value) return error ? <ReadFailed op={op} error={error} /> : null;
  const all = [];
  let same = 0;
  const skipped = () => {
    if (same > 0) all.push(<small>（这里有 {same} 段没有变）</small>);
    same = 0;
  };
  for (const one of value.items) {
    if (one.change === "same") same += 1;
    else {
      skipped();
      all.push(<Difference key={one.paragraph} one={one} />);
    }
  }
  skipped();
  if (value.unreadable.length > 0) {
    all.push(<small>（这里有 {value.unreadable.length} 段读不出来）</small>);
  }
  return (
    <>
      {all}
      {value.next &&
        (more ? (
          <Paragraphs
            versions={versions}
            two={two}
            chapter={chapter}
            after={value.next}
          />
        ) : (
          <button type="button" onClick={() => setMore(true)}>
            这一章后面还有，接着列
          </button>
        ))}
    </>
  );
}

function Difference({ one }: { one: ParagraphDifference }) {
  switch (one.change) {
    case "added":
      return (
        <p>
          <ins>{one.new?.text || "（空的一段）"}</ins>
        </p>
      );
    case "removed":
      return (
        <p>
          <del>{one.old?.text || "（空的一段）"}</del>
        </p>
      );
    case "moved":
      return (
        <p>
          <small>内容没有变，挪了地方：</small>
          {one.new?.text}
        </p>
      );
    default: {
      const words = one.pieces.some(({ kind }) => kind !== "same");
      return (
        <p>
          {!words && <small>字没有变，标题层级、分章、注或者图变了：</small>}
          {one.pieces.length === 0 && one.new?.text}
          {one.pieces.map(({ kind, text }, nth) =>
            kind === "removed" ? (
              <del key={nth}>{text}</del>
            ) : kind === "added" ? (
              <ins key={nth}>{text}</ins>
            ) : (
              <span key={nth}>{text}</span>
            ),
          )}
        </p>
      );
    }
  }
}
