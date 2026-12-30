// 开着的那一篇：标题一行、稿件改过的提醒、手改存得怎么样、正文。旧版盖在原处只读地看。

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { BookId } from "../../generated/BookId";
import type { DocumentDetail } from "../../generated/DocumentDetail";
import type { DocumentSummary } from "../../generated/DocumentSummary";
import type { ManuscriptId } from "../../generated/ManuscriptId";
import type { DocumentAt } from "../../generated/DocumentAt";
import type { Revision } from "../../generated/Revision";
import type { ScoreChange } from "../../generated/ScoreChange";
import { TASK_ACTIONS } from "../../features/why/words";
import { useApp, useRead } from "../../shell/context";
import { errorNotice } from "../../shell/nextStep";
import { ReadFailed } from "../../shell/pieces";
import { useStore } from "../../shell/store";
import { useWhole } from "../versions/reading";
import { Body, type Jump } from "./body";
import type { Desk } from "./desk";
import { MISSED, unsaved } from "./edits";
import { Field } from "./field";
import { useFresh } from "./fresh";
import { atOf, compare, type Content, contentOf, lines } from "./model";
import { Scores, type Scoring, StrayScores } from "./scores";
import { roundsOf } from "./versions";
import {
  AFFECTED,
  CHANNELS,
  KINDS,
  roundWords,
  standingFlag,
  titleOf,
} from "./words";

export interface ReaderProps {
  manuscript: ManuscriptId;
  book: BookId;
  desk: Desk;
  doc: DocumentSummary;
  /** 只读地看着的那一版。没有的是现在的样子。 */
  version: number | undefined;
  rail: "ai" | "versions" | undefined;
  onRail: (rail: "ai" | "versions" | undefined) => void;
  onLook: (version: number | undefined) => void;
  onRevise: (name: string, how: Revision) => void;
  /** 改评分里的一样。`at` 是编辑看着的那一份，`later` 是改成了。 */
  onScore: (
    at: DocumentAt,
    change: ScoreChange,
    what: string,
    later: () => void,
  ) => void;
  onRestore: (version: number) => void;
  onStop: () => void;
  onJump: Jump;
}

export function Reader(props: ReaderProps) {
  const { manuscript, desk, doc } = props;
  // 头一版还在写，没有可读的。
  const nothing = doc.at.version === 0;
  const op = {
    name: "documents.one",
    params: { manuscript, document: doc.id, version: props.version ?? null },
  } as const;
  const { value, error } = useRead(nothing ? undefined : op);
  useStore(desk.edits.tick);
  const current = props.version === undefined ? value : undefined;
  const fresh = useFresh(desk.edits, op, current, error);
  const entry = desk.edits.entry(manuscript, doc.id);
  // 正在写的时候没存上的，写完了再交一次，多半要编辑来定。
  useEffect(() => {
    if (!doc.writing && entry?.status === "held") {
      desk.edits.retry(manuscript, doc.id);
    }
  }, [doc.writing]);

  if (nothing) return <Writing {...props} />;
  return (
    <>
      {error && <ReadFailed op={op} error={error} />}
      {!value && !error && <p class="ai7-doc-in">正在读…</p>}
      {value && <Loaded {...props} detail={value} fresh={fresh} />}
    </>
  );
}

/** 正在写它的那个任务上能做的。停下了、要重发，都在任务那里办。 */
function OnTask({ doc, onStop }: ReaderProps) {
  const app = useApp();
  return (
    <>
      <button type="button" onClick={onStop}>
        {TASK_ACTIONS.cancel}
      </button>{" "}
      <button
        type="button"
        onClick={() => app.go({ page: "tasks", task: doc.writing! })}
      >
        看那个任务
      </button>
    </>
  );
}

function Writing(props: ReaderProps) {
  const { doc } = props;
  return (
    <div class="ai7-doc-in">
      <h2>{titleOf(doc)}</h2>
      {doc.writing ? (
        <p role="status">
          在写…
          <OnTask {...props} />
        </p>
      ) : (
        <p role="status">这一篇还没有写成任何一版。</p>
      )}
    </div>
  );
}

/** 光标在正文里。这时把框换成只能看的，会打断输入法。 */
const typingHere = (): boolean =>
  !!document.activeElement?.matches(".ai7-doc-in textarea");

function Loaded(
  props: ReaderProps & { detail: DocumentDetail; fresh: boolean },
) {
  const { manuscript, desk, doc, fresh, version, rail } = props;
  // 正组着字的时候，画面照开始组字那一刻的摆，新到的等组完再换：框不拆，组完的字也还是照那一份改的，
  // 交的时候服务才说得出它过期了。
  const composing = useRef(false);
  const [, settle] = useState({});
  const drawn = useRef(props.detail);
  if (!composing.current) drawn.current = props.detail;
  const detail = drawn.current;
  const [asking, setAsking] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    setAsking(false);
    setComparing(false);
  }, [version]);
  // 键盘点了“恢复到这一版”，光标跟到“确认恢复”上；说不恢复，再回来。
  const confirm = useRef<HTMLButtonElement>(null);
  const restore = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useLayoutEffect(() => {
    if (asking) confirm.current?.focus();
    else if (asked.current) restore.current?.focus();
    asked.current = asking;
  }, [asking]);

  const old = version !== undefined;
  // 每一版各记各的依据：旧版依据的稿次，不是最新一版的。
  const rounds = useRead(old ? roundsOf(manuscript) : undefined);
  const round = old
    ? (rounds.value?.items.find(({ id }) => id === detail.version.round)
        ?.number ?? null)
    : doc.round_number;
  const read = {
    at: atOf(detail),
    content: contentOf(detail),
    // 新的已经到了，还照旧画面打的：版本号一样也不能信，交以前先对一次。
    fresh: fresh && detail === props.detail,
  };
  const content = old
    ? read.content
    : desk.edits.shown(manuscript, doc.id, read);
  const entry = desk.edits.entry(manuscript, doc.id);
  const at = entry && desk.edits.ahead(entry, read) ? entry.base : read.at;
  const writing = !!doc.writing;
  const editable =
    composing.current ||
    (!old &&
      !doc.read_only &&
      !writing &&
      !desk.busy(doc.id) &&
      desk.edits.loaded &&
      // 刚换过服务、还没有重读：先不让改。正打着的不拦，交以前会再对一次。
      (fresh || (!!entry && unsaved(entry)) || typingHere()));
  const change = (now: Content) =>
    desk.edits.change(manuscript, doc.id, read, now);
  const revisable = !doc.read_only && !writing && !desk.busy(doc.id);
  const changed = doc.standing === "changed" || doc.standing === "needs_update";
  const flag = standingFlag(doc);
  const typedScores = desk.typedScores(doc.id);
  const typeScore: Scoring["onType"] = (item, text) =>
    desk.typeScore(props.book, doc.id, item, text);

  return (
    <>
      {old && (
        <div class="ai7-doc-bar" role="region" aria-label="正在看旧版">
          <strong>正在看：第 {version} 版（只读）</strong>
          <button type="button" onClick={() => setComparing(!comparing)}>
            {comparing ? "不比了" : "和现在比较"}
          </button>
          {!doc.read_only && !asking && (
            <button
              ref={restore}
              type="button"
              class="primary"
              disabled={writing || desk.busy(doc.id)}
              onClick={() => setAsking(true)}
            >
              恢复到这一版
            </button>
          )}
          <button type="button" onClick={() => props.onLook(undefined)}>
            回到现在
          </button>
          {asking && (
            <p>
              照第 {version} 版另起一版。现在没存成版的手改先存成一版，不丢。
              <button
                ref={confirm}
                type="button"
                class="primary"
                onClick={() => {
                  setAsking(false);
                  props.onRestore(version);
                }}
              >
                确认恢复
              </button>
              <button type="button" onClick={() => setAsking(false)}>
                不恢复
              </button>
            </p>
          )}
        </div>
      )}
      {changed && (
        <div class="ai7-doc-bar stale" role="region" aria-label="稿件改过了">
          <span>▲ 这一篇写成以后，稿件又改过。不会自动重写。</span>
          <button type="button" onClick={() => setChecking(!checking)}>
            {checking ? "收起" : "核对引文"}
          </button>
          {!doc.read_only && (
            <>
              <button
                type="button"
                disabled={!revisable}
                onClick={() =>
                  props.onRevise("按改动更新另起一版", { kind: "update" })
                }
              >
                按改动更新另起一版
              </button>
              <button
                type="button"
                disabled={!revisable}
                onClick={() =>
                  props.onRevise("整篇重写", { kind: "rewrite", asked: null })
                }
              >
                整篇重写
              </button>
            </>
          )}
          {checking && <Affected {...props} />}
        </div>
      )}
      <div
        class="ai7-doc-in"
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          // 框自己先把组完的字交了，才轮到这里。
          composing.current = false;
          settle({});
        }}
      >
        {!old && !doc.read_only ? (
          <Field
            class="ai7-doc-title"
            aria-label="标题"
            readOnly={!editable}
            value={content.title}
            onChange={(title) => change({ ...content, title })}
          />
        ) : (
          <h2>{titleOf(content)}</h2>
        )}
        <div class="ai7-doc-meta">
          <span>
            {KINDS[doc.kind]}
            {doc.audience && ` · 给${doc.audience}看`} · {CHANNELS[doc.channel]}
          </span>
          <button
            type="button"
            aria-pressed={rail === "versions"}
            onClick={() =>
              props.onRail(rail === "versions" ? undefined : "versions")
            }
          >
            第 {old ? version : at.version} 版 · 版本
          </button>
          {(!old || rounds.value) && <span>{roundWords(round)}</span>}
          {flag && !changed && <span class="ai7-doc-flag">{flag}</span>}
          {!old && !doc.read_only && (
            <button
              type="button"
              aria-pressed={rail === "ai"}
              onClick={() => props.onRail(rail === "ai" ? undefined : "ai")}
            >
              和 AI 改这一篇
            </button>
          )}
        </div>
        {doc.read_only && <p>旧版带来的，只能看和导出。</p>}
        {writing && (
          <p>
            这一篇正在写，写完以前不能改。
            <OnTask {...props} />
          </p>
        )}
        {!old && <Saving {...props} edits={at.edits} fresh={fresh} />}
        {old && comparing ? (
          <Compared {...props} before={content} />
        ) : (
          <>
            <Body
              body={content.body}
              onJump={props.onJump}
              onChange={
                editable ? (body) => change({ ...content, body }) : undefined
              }
            />
            {detail.score && (
              <Scores
                sheet={detail.score}
                onJump={props.onJump}
                scoring={
                  old || doc.read_only
                    ? undefined
                    : {
                        typed: typedScores,
                        ready: revisable && read.fresh,
                        onType: typeScore,
                        onChange: (change, what, text) =>
                          props.onScore(read.at, change, what, () => {
                            if (change.kind === "score" && text !== undefined) {
                              desk.scored(doc.id, change.item, text);
                            }
                          }),
                        onComments: () =>
                          props.onRevise("只重写评语", { kind: "comments" }),
                      }
                }
              />
            )}
            {!old && (
              <StrayScores
                sheet={detail.score}
                typed={typedScores}
                onType={typeScore}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}

/** 手改存得怎么样。没有收到回执的，不说存上了。 */
function Saving({
  manuscript,
  desk,
  doc,
  edits,
  fresh,
}: ReaderProps & { edits: number; fresh: boolean }) {
  const app = useApp();
  const entry = desk.edits.entry(manuscript, doc.id);
  const copy = () =>
    void app.host
      .saveCopy(`${titleOf(entry!.now)}.txt`, lines(entry!.now).join("\n\n"))
      .catch((caught) => app.fail(caught));
  const unstored = entry && unsaved(entry) && !entry.stored && (
    <p role="alert">
      这台电脑上没有记下这些字，关了窗口就没了。
      <button type="button" onClick={copy}>
        把我写的另存成文件
      </button>
    </p>
  );
  if (entry?.status === "conflict") {
    return (
      <div class="ai7-doc-conflict" role="alert">
        <p>
          这一篇在别处改过了，你写的这一份还没有存进去。上面正摆着你写的，两份都在。
        </p>
        <button
          type="button"
          onClick={() => void desk.edits.overwrite(manuscript, doc.id)}
        >
          用我写的这一份
        </button>
        <button type="button" onClick={copy}>
          把我写的另存成文件
        </button>
        <button
          type="button"
          onClick={() => desk.edits.drop(manuscript, doc.id)}
        >
          不要我写的，看现在的
        </button>
        {unstored}
      </div>
    );
  }
  const words =
    entry?.status === "saving"
      ? "正在保存手改…"
      : entry?.status === "held"
        ? ""
        : !fresh || !desk.edits.loaded
          ? "正在重新读这一篇…"
          : edits > 0
            ? "手改已自动保存，还没存成版本"
            : "已保存";
  return (
    <>
      <p role="status" class="ai7-doc-saved">
        {words}
      </p>
      {entry?.status === "held" && (
        <p role="alert">
          手改还没有存上。{errorNotice(entry.error!, {}).text}
          <button
            type="button"
            onClick={() => desk.edits.retry(manuscript, doc.id)}
          >
            再存一次
          </button>
        </p>
      )}
      {unstored}
      {desk.edits.missed && <p role="alert">{MISSED}</p>}
    </>
  );
}

/** 稿件改过、牵涉到的地方。 */
function Affected({ manuscript, doc, onJump }: ReaderProps) {
  const { client } = useApp();
  const op = {
    name: "documents.affected",
    params: { manuscript, document: doc.id, after: null },
  } as const;
  const { whole, error, again } = useWhole(
    useRead(op),
    (after) => client.read({ name: op.name, params: { ...op.params, after } }),
    doc.id,
  );
  // 重新核对没读成的，上一次的清单照旧摆着，两样都说。
  const failed = error && (
    <>
      {whole && <p>没有核对成新的，下面是上一次读到的，可能已经变了。</p>}
      <ReadFailed op={op} error={error} again={again} />
    </>
  );
  if (!whole) return failed || <p>正在核对…</p>;
  if (whole.items.length === 0) {
    return failed || <p>没有列出牵涉的地方。</p>;
  }
  return (
    <>
      {failed}
      <ul aria-label="牵涉的地方" class="ai7-doc-affected">
        {whole.items.map((one, nth) => (
          <li key={nth}>
            <strong>{AFFECTED[one.why]}</strong>
            {one.then && (
              <p>
                当时：<q>{one.then}</q>
              </p>
            )}
            {one.now && (
              <p>
                现在：<q>{one.now.quote}</q>
                <button
                  type="button"
                  onClick={() => onJump(one.now!.at, one.now!.quote)}
                >
                  跳到原文
                </button>
              </p>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

function Compared({
  manuscript,
  doc,
  before,
}: ReaderProps & { before: Content }) {
  const op = {
    name: "documents.one",
    params: { manuscript, document: doc.id, version: null },
  } as const;
  const { value, error } = useRead(op);
  if (error) return <ReadFailed op={op} error={error} />;
  if (!value) return <p>正在读现在的样子…</p>;
  const changes = compare(lines(before), lines(contentOf(value)));
  return (
    <div class="ai7-doc-compare">
      <p>
        {changes.every(([how]) => how === "same")
          ? "这一版和现在一模一样。"
          : "红的是现在去掉的，绿的是现在加上的。"}
      </p>
      {changes.map(([how, text], nth) =>
        how === "gone" ? (
          <del key={nth}>{text}</del>
        ) : how === "new" ? (
          <ins key={nth}>{text}</ins>
        ) : (
          <p key={nth}>{text}</p>
        ),
      )}
    </div>
  );
}
