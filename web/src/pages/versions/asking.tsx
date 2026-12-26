import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Cursor } from "../../generated/Cursor";
import type { Mark } from "../../generated/Mark";
import type { MarkId } from "../../generated/MarkId";
import type { MarkState } from "../../generated/MarkState";
import type { Page } from "../../generated/Page";
import type { ReadOp } from "../../generated/ReadOp";
import type { RestoreBasis } from "../../generated/RestoreBasis";
import type { ReturnConflict } from "../../generated/ReturnConflict";
import { useApp, useRead } from "../../shell/context";
import { errorNotice } from "../../shell/nextStep";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import type { Asking, Versions } from "./state";

/** 换掉正文以前，把会怎样说清楚，等编辑点头。 */
export function Confirm({
  versions,
  asking,
}: {
  versions: Versions;
  asking: Asking;
}) {
  switch (asking.what) {
    case "restore":
      return <ConfirmRestore versions={versions} asking={asking} />;
    case "return":
      return <ConfirmReturn versions={versions} asking={asking} />;
    case "remove":
      return <ConfirmRemoval versions={versions} asking={asking} />;
  }
}

type Of<What extends Asking["what"]> = {
  versions: Versions;
  asking: Extract<Asking, { what: What }>;
};

function ConfirmRestore({ versions, asking }: Of<"restore">) {
  const op = {
    name: "versions.restore_preview",
    params: { manuscript: versions.manuscript, version: asking.version.id },
  } as const;
  const { value, error } = useRead(op);
  const { name } = asking.version;
  const again = value ? value.reopened + value.edited : 0;
  return (
    <Box
      versions={versions}
      title={`恢复到“${name}”？`}
      sure={value && value.paragraphs > 0 ? "恢复到这一版" : undefined}
      preview={op}
      basis={value?.basis}
      done={
        `稿件已经恢复到“${name}”。恢复以前的样子也存着，在右栏可以返回。` +
        (again > 0 ? `有 ${again} 条要重新确认。` : "")
      }
    >
      {!value && error && <ReadFailed op={op} error={error} />}
      {value?.paragraphs === 0 && <p>现在就是这个样子，不用恢复。</p>}
      {value && value.paragraphs > 0 && (
        <>
          <p>
            现在的整本会先存成一版，在右栏“自动留的”里，叫“恢复以前”。
            <b>恢复以后，以前的步骤就不能再撤了</b>
            ，想反悔用右栏的“返回到恢复以前”。收过新的一稿、合并过备份以后就不能返回了，只能再恢复到那一版。
          </p>
          <ul>
            <li>有 {value.paragraphs} 段和现在不一样，会变回那一版的样子。</li>
            {value.reopened > 0 && (
              <li>
                {value.reopened}{" "}
                条你接受过的建议，字会退回去，回到待处置，要重新确认。
              </li>
            )}
            {value.edited > 0 && (
              <li>
                {value.edited}{" "}
                条批注所在的字你自己改过。改的字会退掉，留在恢复以前那一版里，这几条回到待处置。
              </li>
            )}
            {value.unplaced > 0 && (
              <li>
                {value.unplaced}{" "}
                条在那一版里找不到原文，会标上“位置待确认”，不会丢。
              </li>
            )}
            <li>拒绝过的仍然是拒绝，别的批注都留着。</li>
          </ul>
        </>
      )}
    </Box>
  );
}

function ConfirmReturn({ versions, asking }: Of<"return">) {
  const op = {
    name: "versions.return_preview",
    params: { manuscript: versions.manuscript, restore: asking.restore },
  } as const;
  const { value, error } = useRead(op);
  const paragraphs = value ? of(value.conflicts, "text") : [];
  const marks = value ? of(value.conflicts, "decision") : [];
  return (
    <Box
      versions={versions}
      title="返回到恢复以前？"
      sure={value && "返回到恢复以前"}
      preview={op}
      basis={value?.basis}
      done="那次恢复退掉的都回来了。返回以前的整本也存着，在右栏“自动留的”里，叫“恢复以前”。"
    >
      {!value && error && <ReadFailed op={op} error={error} />}
      {value && (
        <>
          <p>
            现在的整本会先存成一版，在右栏“自动留的”里，叫“恢复以前”。返回以后，以前的步骤就不能再撤了。
          </p>
          <ul>
            <li>
              {value.paragraphs > 0
                ? `有 ${value.paragraphs} 段会变。`
                : "正文不用变。"}
              那次恢复没有动过的地方，恢复以后写的字都留着。
            </li>
            <li>那次恢复退回去的批注，一起回到当时的处置。</li>
            <li>恢复以后新加的批注、新做的处置也都留着。</li>
          </ul>
          {paragraphs.length > 0 && (
            <>
              <p>
                下面 {paragraphs.length}{" "}
                段不能两全，返回以后请看一眼。恢复以后又改过的，会是恢复以前的字；一句话从一段挪到了另一段的，两段一起退回去；写在两段中间、那两段又并回一段的，会挪到它的前面或者后面；别的说不准该放在哪里的，先放在前一段后面。后来写的可能会少一句，或者重一句，都能在刚存的那一版里找到。
              </p>
              <Excerpts
                versions={versions}
                wanted={paragraphs.map(({ paragraph }) => paragraph)}
              />
            </>
          )}
          {marks.length > 0 && (
            <>
              <p>
                下面 {marks.length}{" "}
                条，恢复以后你又处置过，照后来定的，那几个字也照后来的：后来拒绝了的，不会写回稿件。
              </p>
              <Decisions
                versions={versions}
                wanted={marks.map(({ mark }) => mark)}
              />
            </>
          )}
        </>
      )}
    </Box>
  );
}

function of<What extends ReturnConflict["what"]>(
  all: readonly ReturnConflict[],
  what: What,
) {
  return all.filter(
    (one): one is Extract<ReturnConflict, { what: What }> => one.what === what,
  );
}

/** 每一段先列这么多字，够认出是哪一段。 */
const EXCERPT = 40;

function Excerpts({
  versions: { session },
  wanted,
}: {
  versions: Versions;
  wanted: readonly string[];
}) {
  const excerpt = excerpts(session);
  return (
    <ol>
      {wanted.map((id) => (
        <li key={id}>{excerpt(id) ?? "（现在没有、会放回来的一段）"}</li>
      ))}
    </ol>
  );
}

/** 稿件里现在的每一段，各取开头几个字。没有这一段的是空的。 */
function excerpts(session: Session): (id: string) => string | undefined {
  const all = session.editor?.paragraphs() ?? [];
  const texts = new Map(all.map(({ id, text }) => [id as string, text]));
  return (id) => {
    const text = texts.get(id);
    if (text === undefined) return undefined;
    const short = Array.from(text).slice(0, EXCERPT).join("");
    if (!short) return "（空的一段）";
    return `${short}${short === text ? "" : "…"}`;
  };
}

const STATES: Record<MarkState, string> = {
  open: "待处置",
  accepted: "接受",
  rejected: "拒绝",
  resolved: "已处理",
};

/** 有冲突的是哪几条，在哪一段。协议里没有按编号读一条的，只好翻着找；没找着的只说有几条。 */
function Decisions({
  versions: { manuscript, session },
  wanted,
}: {
  versions: Versions;
  wanted: readonly MarkId[];
}) {
  const { client } = useApp();
  const [found, setFound] = useState<readonly Mark[]>([]);
  const key = wanted.join();
  useEffect(() => {
    let current = true;
    const left = new Set(wanted);
    const states: MarkState[] = ["accepted", "rejected", "resolved", "open"];
    const filter = { states, kinds: [], origins: [] };
    const find = async () => {
      for (let after: Cursor | null = null; left.size > 0;) {
        const page: { value: Page<Mark> } | undefined = await client.read({
          name: "marks.page",
          params: { manuscript, which: { by: "matching", filter }, after },
        });
        const { items, next }: Page<Mark> = page!.value;
        const these = items.filter(({ id }) => left.delete(id));
        if (!current) return;
        if (these.length > 0) setFound((all) => [...all, ...these]);
        if (!next) return;
        after = next;
      }
    };
    // 没读成就只有条数，不挡着返回。
    find().catch(() => {});
    return () => {
      current = false;
      setFound([]);
    };
  }, [key]);
  const excerpt = excerpts(session);
  return (
    <ol>
      {found.map(({ id, quote, body, state, position }) => {
        const there = excerpt(position.paragraph);
        return (
          <li key={id}>
            “{quote || body}”：后来定的是{STATES[state]}
            {there && <small>在这一段：{there}</small>}
          </li>
        );
      })}
    </ol>
  );
}

function ConfirmRemoval({ versions, asking }: Of<"remove">) {
  const op = {
    name: "versions.round_removal",
    params: { manuscript: versions.manuscript, round: asking.round.id },
  } as const;
  const { value, error } = useRead(op);
  const { session, manuscript } = versions;
  // 回到哪一版，名字要从清单里找。
  const { value: list } = useRead({
    name: "versions.list",
    params: { manuscript, round: null, after: null },
  });
  const name = `第 ${asking.round.number} 稿`;
  const back = list?.items.find(({ id }) => id === value?.back_to);
  const refused = error?.code === "VERSION_REFUSED";
  return (
    <Box
      versions={versions}
      title={`${name}导错了，删掉？`}
      sure={value && `删掉${name}`}
      preview={op}
      basis={value?.basis}
      done={`${name}删掉了，稿件回到了导入它以前的样子。`}
    >
      {!value && error && refused && <p>{errorNotice(error, {}).text}</p>}
      {!value && error && !refused && <ReadFailed op={op} error={error} />}
      {value && (
        <ul>
          <li>
            稿件回到导入{name}以前的样子{back && `，就是“${back.name}”那一版`}。
          </li>
          <li>
            {name}名下的 {value.versions} 个版本
            {value.marks > 0 && `、它带来的 ${value.marks} 条批注`}一起删掉。
          </li>
          <li>
            <b>删掉以后不能撤销。</b>《{session.book.value.info.title}
            》以前的稿次和批注都还在。
          </li>
        </ul>
      )}
    </Box>
  );
}

function Box({
  versions,
  title,
  sure,
  preview,
  basis,
  done,
  children,
}: {
  versions: Versions;
  title: string;
  /** 确认的按钮上写什么。没有的，还不能确认。 */
  sure: string | undefined;
  preview: ReadOp;
  basis: RestoreBasis | undefined;
  done: string;
  children: ComponentChildren;
}) {
  const busy = useStore(versions.busy);
  const problem = useStore(versions.problem);
  const place = useRef<HTMLElement>(null);
  useEffect(() => place.current!.focus(), []);
  const no = versions.asking.value?.what === "remove" ? "先不删" : "先不动";
  return (
    <section
      ref={place}
      class="ai7-asking"
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        event.preventDefault();
        versions.cancel();
      }}
    >
      <h2>{title}</h2>
      {problem && <p role="alert">{problem}</p>}
      {children}
      {sure && basis && (
        <button
          type="button"
          class="primary"
          disabled={busy}
          onClick={() => void versions.confirm(preview, basis, done)}
        >
          {sure}
        </button>
      )}
      <button type="button" disabled={busy} onClick={() => versions.cancel()}>
        {no}
      </button>
      {busy && <span role="status">正在做，请等一下…</span>}
    </section>
  );
}
