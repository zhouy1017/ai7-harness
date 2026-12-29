import { useState } from "preact/hooks";
import type { ParagraphId } from "../../generated/ParagraphId";
import type { Restored } from "../../generated/Restored";
import type { Round } from "../../generated/Round";
import type { Version } from "../../generated/Version";
import { useApp, useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import type { Session } from "../manuscript/session";
import { Confirm } from "./asking";
import { Comparing } from "./comparing";
import { Cover, OldVersion } from "./old";
import { useWhole } from "./reading";
import {
  type Looking,
  NOW,
  type Side,
  sideOf,
  timeOf,
  type Versions,
  versionsOf,
} from "./state";
import "./versions.css";

/**
 * 稿次与版本，在稿件页的右栏里：存一版、看旧版、比较、恢复和返回、删掉导错的稿次。
 *
 * 旧版盖在稿件上面看（`session.cover`），编辑器收在下面不拆；正看着什么、正问着什么在 `Versions` 里，
 * 右栏换成别的也不丢。
 */
export function VersionsPanel({ session }: { session: Session }) {
  const { client } = useApp();
  const versions = versionsOf(session);
  const { manuscript } = useStore(session.book);
  const asking = useStore(versions.asking);
  const problem = useStore(versions.problem);
  const roundsOp = {
    name: "versions.rounds",
    params: { manuscript, after: null },
  } as const;
  const rounds = useWhole(
    useRead(roundsOp),
    (after) =>
      client.read({ name: roundsOp.name, params: { manuscript, after } }),
    manuscript,
  );
  // 存版要带上看到的清单是第几版。头一页就够：变了哪一页，都是同一个版本号。
  const listOp = {
    name: "versions.list",
    params: { manuscript, round: null, after: null },
  } as const;
  const list = useRead(listOp);
  const numbers = [...(rounds.whole?.items ?? [])].reverse();
  // 没有稿次的，下面摆的就是这一份清单，没读成由那里说。
  const empty = !!rounds.whole && numbers.length === 0;
  return (
    <div class="ai7-versions">
      <SaveForm versions={versions} base={list.version} />
      {list.error && list.version === undefined && !empty && (
        <ReadFailed op={listOp} error={list.error} />
      )}
      {problem && !asking && <p role="alert">{problem}</p>}
      {asking ? (
        <Confirm
          key={JSON.stringify(asking)}
          versions={versions}
          asking={asking}
        />
      ) : (
        <Returning versions={versions} />
      )}
      <NowRow versions={versions} />
      {rounds.error && (
        <ReadFailed op={roundsOp} error={rounds.error} again={rounds.again} />
      )}
      {empty && (
        <Group
          versions={versions}
          round={undefined}
          current
          removable={false}
        />
      )}
      {numbers.map((round, nth) => (
        <Group
          key={round.id}
          versions={versions}
          round={round}
          current={nth === 0}
          removable={nth === 0 && numbers.length > 1}
        />
      ))}
      <CompareBar versions={versions} />
    </div>
  );
}

function SaveForm({
  versions,
  base,
}: {
  versions: Versions;
  base: Version["created_at"] | undefined;
}) {
  const busy = useStore(versions.busy);
  const [name, setName] = useState("");
  const save = async () => {
    const wanted = name.trim();
    if (!wanted || base === undefined) return;
    // 存的途中又改了名字的，不清掉。
    if (await versions.save(wanted, base)) {
      setName((now) => (now.trim() === wanted ? "" : now));
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <input
        aria-label="版本的名字"
        placeholder="起个名，比如：送作者前"
        maxLength={40}
        value={name}
        onInput={(event) => setName(event.currentTarget.value)}
      />
      {/* 清单读回来以前不知道依据哪一版，存不了。 */}
      <button
        type="submit"
        class="primary"
        disabled={busy || base === undefined}
      >
        存为版本
      </button>
    </form>
  );
}

/** 恢复过的，可以返回。套着恢复过几次的，从最后一次开始。 */
function Returning({ versions }: { versions: Versions }) {
  const { manuscript } = versions;
  const busy = useStore(versions.busy);
  const { value } = useRead({
    name: "versions.restores",
    params: { manuscript },
  });
  const [last] = (value ?? []) as readonly Restored[];
  if (!last) return null;
  const many = value!.length > 1;
  return (
    <section class="ai7-restored">
      <p>
        {many
          ? `恢复过 ${value!.length} 次旧版，最后一次在 ${timeOf(last.at)}。返回要从最后一次开始。`
          : `${timeOf(last.at)} 恢复过一次旧版。`}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          void versions.ask({ what: "return", restore: last.restore })
        }
      >
        返回到恢复以前
      </button>
    </section>
  );
}

function NowRow({ versions }: { versions: Versions }) {
  const looking = useStore(versions.looking);
  return (
    <ul>
      <li>
        <Pick versions={versions} side={NOW} />
        <button
          type="button"
          aria-current={looking ? undefined : "true"}
          onClick={() => versions.leave()}
        >
          <span>{NOW.name}</span>
          <small>自动保存着</small>
        </button>
      </li>
    </ul>
  );
}

/** 编辑自己起名的、收到的和定为发稿的逐条列，别的是自动留的。 */
const listed = ({ kind, is_final }: Version): boolean =>
  is_final || kind === "milestone" || kind === "received";

function Group({
  versions,
  round,
  current,
  removable,
}: {
  versions: Versions;
  /** 没有的，是还没有分稿次的稿件。 */
  round: Round | undefined;
  current: boolean;
  removable: boolean;
}) {
  const { client } = useApp();
  const { manuscript } = versions;
  const busy = useStore(versions.busy);
  const [open, setOpen] = useState(false);
  const op = {
    name: "versions.list",
    params: { manuscript, round: round?.id ?? null, after: null },
  } as const;
  const { whole, error, again } = useWhole(
    useRead(op),
    (after) => client.read({ name: op.name, params: { ...op.params, after } }),
    JSON.stringify(op),
  );
  const title = round
    ? `第 ${round.number} 稿${round.name ? `　${round.name}` : ""}（${current ? "现在这一稿" : "只读"}）`
    : "全部版本";
  const all = whole?.items ?? [];
  const own = all.filter(listed);
  const automatic = all.filter((one) => !listed(one));
  const row = (version: Version) => (
    <Row
      key={version.id}
      versions={versions}
      version={version}
      restorable={current}
    />
  );
  return (
    <section aria-label={title}>
      <h2>{title}</h2>
      {error && <ReadFailed op={op} error={error} again={again} />}
      {whole && all.length === 0 && <p class="ai7-soon">还没有存过版本。</p>}
      <ul>{own.map(row)}</ul>
      {automatic.length > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            title="批量接受、全部替换、导出、恢复以前各留一版"
            onClick={() => setOpen(!open)}
          >
            自动留的 {automatic.length} 个
          </button>
          {open && <ul>{automatic.map(row)}</ul>}
        </>
      )}
      {whole && whole.unreadable > 0 && (
        <p>有 {whole.unreadable} 个版本读不出来，没有列在这里。</p>
      )}
      {round && removable && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void versions.ask({ what: "remove", round })}
        >
          这一稿导错了
        </button>
      )}
    </section>
  );
}

function Row({
  versions,
  version,
  restorable,
}: {
  versions: Versions;
  version: Version;
  restorable: boolean;
}) {
  const looking = useStore(versions.looking);
  const here = looking?.what === "version" && looking.version.id === version.id;
  return (
    <li>
      <Pick versions={versions} side={sideOf(version)} />
      <button
        type="button"
        aria-current={here ? "true" : undefined}
        onClick={() => {
          const near = reading();
          look(versions, { what: "version", version, restorable, near });
        }}
      >
        <span>
          {version.name}
          {version.is_final && <em>发稿</em>}
        </span>
        <small>
          {timeOf(version.created_at)}　{version.characters} 字
        </small>
      </button>
    </li>
  );
}

function Pick({ versions, side }: { versions: Versions; side: Side }) {
  const picked = useStore(versions.picked);
  const key = keyOf(side);
  const on = picked.some((one) => keyOf(one) === key);
  return (
    <input
      type="checkbox"
      aria-label={`勾上“${side.name}”，用来比较`}
      title="勾两版来比较"
      checked={on}
      disabled={!on && picked.length === 2}
      onChange={() =>
        versions.picked.set(
          on ? picked.filter((one) => keyOf(one) !== key) : [...picked, side],
        )
      }
    />
  );
}

const keyOf = ({ side }: Side): string =>
  side.at === "now" ? side.at : side.version;

function CompareBar({ versions }: { versions: Versions }) {
  const picked = useStore(versions.picked);
  const two = picked.length === 2;
  return (
    <footer>
      <span>
        {two ? "" : picked.length === 1 ? "再勾一版" : "勾两版可以比较"}
      </span>
      <button
        type="button"
        disabled={!two}
        onClick={() => compare(versions, picked[0]!, picked[1]!)}
      >
        比较勾上的两版
      </button>
    </footer>
  );
}

/** 旧的一边在前。同一秒里的，照勾的先后。 */
function compare(versions: Versions, one: Side, other: Side): void {
  const [old, now] = one.at <= other.at ? [one, other] : [other, one];
  look(versions, { what: "compare", old, now });
}

function look(versions: Versions, looking: Looking): void {
  const { session } = versions;
  versions.looking.set(looking);
  session.cover.set(
    looking.what === "version" ? (
      <Cover
        key={looking.version.id}
        versions={versions}
        label={`看旧版“${looking.version.name}”，只读`}
        buttons={
          <>
            <button
              type="button"
              onClick={() => compare(versions, sideOf(looking.version), NOW)}
            >
              和现在比较
            </button>
            {looking.restorable && (
              <button
                type="button"
                class="primary"
                onClick={() =>
                  void versions.ask({
                    what: "restore",
                    version: looking.version,
                  })
                }
              >
                恢复到这一版
              </button>
            )}
          </>
        }
      >
        <OldVersion versions={versions} looking={looking} />
      </Cover>
    ) : (
      <Cover
        key={`${keyOf(looking.old)} ${keyOf(looking.now)}`}
        versions={versions}
        label={`比较“${looking.old.name}”和“${looking.now.name}”`}
      >
        <Comparing versions={versions} looking={looking} />
      </Cover>
    ),
  );
}

/** 最多往前找这么多段。 */
const NEAR = 50;

/** 眼前最上面的那一段，和它前面的几段。看着旧版换另一版时，看的就是旧版的。 */
function reading(): ParagraphId[] {
  const all = [...document.querySelectorAll<HTMLElement>("main")];
  const main = all.find((one) => one.offsetHeight > 0);
  if (!main || scrollY === 0) return [];
  const { left, width } = main.getBoundingClientRect();
  const tools = document.querySelector(".ai7-tools")?.getBoundingClientRect();
  for (let top = (tools?.bottom ?? 0) + 8; top < innerHeight; top += 12) {
    const there = document.elementFromPoint(left + width / 2, top);
    let one: Element | null | undefined = there?.closest("[data-id]");
    if (!one || !main.contains(one)) continue;
    const near: ParagraphId[] = [];
    for (; one && near.length < NEAR; one = one.previousElementSibling) {
      const { id } = (one as HTMLElement).dataset;
      if (id) near.push(id as ParagraphId);
    }
    return near;
  }
  return [];
}
