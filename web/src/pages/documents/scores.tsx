// 审稿报告的评分。能定每一项的分、推翻扣分的依据、标风险复核过、选结论；总分、程序的分、结论许不许这样选，
// 都由服务算，这里照读到的摆。

import { useState } from "preact/hooks";
import type { Conclusion } from "../../generated/Conclusion";
import type { ScoreChange } from "../../generated/ScoreChange";
import type { ScoreEvidence } from "../../generated/ScoreEvidence";
import type { ScoreItem } from "../../generated/ScoreItem";
import type { ScoreSheet } from "../../generated/ScoreSheet";
import type { Jump } from "./body";
import type { TypedScores } from "./desk";
import { CONCLUSIONS, GRADES, points, RISKS, tenths } from "./words";

/** 怎么改。 */
export interface Scoring {
  /** 填了、还没有定下的。 */
  typed: TypedScores;
  /** 正忙着、正在写、还没有读到新的：填的照样能打，先不收。 */
  ready: boolean;
  onType: (item: { key: string; name: string }, text: string) => void;
  /** `what` 是怎么跟编辑说这一样，前面接“没有把”。`text` 是照框里填的定的分。 */
  onChange: (change: ScoreChange, what: string, text?: string) => void;
  /** 只重写评语。 */
  onComments: () => void;
}

/** 编辑定过的照编辑的。 */
const scoreOf = ({ edited, computed }: ScoreItem): string => {
  const score = edited ?? computed;
  return score === null ? "还没有分" : points(score);
};

/** 没有给 `scoring` 的只能看。 */
export function Scores({
  sheet,
  onJump,
  scoring,
}: {
  sheet: ScoreSheet;
  onJump: Jump;
  scoring: Scoring | undefined;
}) {
  const half = scoring && Object.keys(scoring.typed).length > 0;
  return (
    <section class="ai7-doc-scores" aria-label="评分">
      <h3>评分</h3>
      <p>
        总分 {sheet.total === null ? "还没有算出来" : points(sheet.total)}
        {sheet.grade && ` · ${GRADES[sheet.grade]}`}
        {sheet.conclusion &&
          ` · ${CONCLUSIONS[sheet.conclusion]}${sheet.concluded_by === "editor" ? "（你定的）" : ""}`}
      </p>
      {sheet.items.map((item) => (
        <div key={item.key} role="group" aria-label={item.name}>
          <details>
            <summary>
              {item.name}：{scoreOf(item)} / {points(item.full)}
              {item.grade && ` · ${GRADES[item.grade]}`}
              {item.edited !== null && " · 编辑定的分"}
            </summary>
            <p>{item.comment}</p>
            {item.evidence.map((one) => (
              <Evidence
                key={one.number}
                item={item}
                one={one}
                onJump={onJump}
                scoring={scoring}
              />
            ))}
          </details>
          {scoring && <Mine item={item} scoring={scoring} />}
        </div>
      ))}
      {sheet.risks.length > 0 && (
        <ul aria-label="风险">
          {sheet.risks.map((risk) => (
            <li key={risk.key}>
              {risk.name}（{RISKS[risk.level]}风险，
              {risk.reviewed ? "已人工复核" : "未复核"}）：{risk.note}
              {scoring && (
                <button
                  type="button"
                  disabled={!scoring.ready}
                  onClick={() =>
                    scoring.onChange(
                      {
                        kind: "risk",
                        risk: risk.key,
                        reviewed: !risk.reviewed,
                      },
                      `“${risk.name}”标成${risk.reviewed ? "未复核" : "已人工复核"}`,
                    )
                  }
                >
                  {risk.reviewed ? "其实还没有复核" : "标成已人工复核"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {scoring && (
        <div role="group" aria-label="结论">
          <span>结论定成：</span>
          {(Object.keys(CONCLUSIONS) as Conclusion[]).map((conclusion) => (
            <button
              key={conclusion}
              type="button"
              aria-pressed={sheet.conclusion === conclusion}
              disabled={!scoring.ready}
              onClick={() =>
                scoring.onChange(
                  { kind: "conclude", conclusion },
                  `结论定成“${CONCLUSIONS[conclusion]}”`,
                )
              }
            >
              {CONCLUSIONS[conclusion]}
            </button>
          ))}
        </div>
      )}
      {sheet.unmatched.length > 0 && (
        <>
          <p>旧版带来、和现在的项目对不上的：</p>
          <ul>
            {sheet.unmatched.map((one, nth) => (
              <li key={nth}>
                {one.name} {one.score} {one.comment}
              </li>
            ))}
          </ul>
        </>
      )}
      {scoring && (
        <div>
          <button
            type="button"
            disabled={!scoring.ready || half}
            onClick={scoring.onComments}
          >
            只重写评语
          </button>{" "}
          {half
            ? "有填了还没有定下的分，先定下，或者清空，再重写。"
            : "照现在的分和依据另起一版，只改评语，不重新打分。稿件没有改过也能用。"}
        </div>
      )}
    </section>
  );
}

function Evidence({
  item,
  one,
  onJump,
  scoring,
}: {
  item: ScoreItem;
  one: ScoreEvidence;
  onJump: Jump;
  scoring: Scoring | undefined;
}) {
  const { number, overruled } = one;
  return (
    <div>
      <p>
        {one.good ? "长处" : "扣分"}：{one.says}
        {overruled && "（已推翻）"}
        {scoring && (!one.good || overruled) && (
          <button
            type="button"
            disabled={!scoring.ready}
            aria-label={`${overruled ? "恢复" : "推翻"}“${item.name}”的第 ${number} 条依据`}
            onClick={() =>
              scoring.onChange(
                {
                  kind: "evidence",
                  item: item.key,
                  number,
                  overruled: !overruled,
                },
                `“${item.name}”的第 ${number} 条依据${overruled ? "恢复" : "推翻"}`,
              )
            }
          >
            {overruled ? "恢复这一条" : "推翻这一条"}
          </button>
        )}
      </p>
      {one.seen.map(({ at, quote }, nth) => (
        <blockquote key={nth}>
          <q>{quote}</q>
          <button
            type="button"
            class="ai7-doc-jump"
            onClick={() => onJump(at, quote)}
          >
            跳到原文
          </button>
        </blockquote>
      ))}
    </div>
  );
}

/** 编辑定这一项的分。 */
function Mine({ item, scoring }: { item: ScoreItem; scoring: Scoring }) {
  const { key, name, full, edited, computed } = item;
  const [wrong, setWrong] = useState(false);
  const text = scoring.typed[key]?.text ?? "";
  const change = (score: number | null, what: string, text?: string) =>
    scoring.onChange({ kind: "score", item: key, score }, what, text);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!scoring.ready || !text.trim()) return;
        const score = tenths(text);
        if (score === undefined || score > full) return setWrong(true);
        change(score, `“${name}”定成 ${points(score)} 分`, text);
      }}
    >
      <label>
        你定的分
        <input
          aria-label={`“${name}”定几分`}
          inputMode="decimal"
          size={5}
          value={text}
          placeholder={edited === null ? "" : points(edited)}
          onInput={(event) => {
            setWrong(false);
            scoring.onType({ key, name }, event.currentTarget.value);
          }}
        />
      </label>
      <button type="submit" disabled={!scoring.ready || !text.trim()}>
        定下
      </button>
      {edited !== null && (
        <button
          type="button"
          disabled={!scoring.ready}
          onClick={() => change(null, `“${name}”退回程序算的分`)}
        >
          退回程序算的{computed !== null && ` ${points(computed)} 分`}
        </button>
      )}
      {wrong && (
        <span role="alert">
          没有定下：要填 0 到 {points(full)} 之间的数，最多一位小数，比如 14.5。
        </span>
      )}
    </form>
  );
}

/** 填了分，现在这一版里却没有那一项了：照样说出来，由编辑来清。 */
export function StrayScores({
  sheet,
  typed,
  onType,
}: {
  sheet: ScoreSheet | null;
  typed: TypedScores;
  onType: Scoring["onType"];
}) {
  const stray = Object.entries(typed).filter(
    ([key]) => !sheet?.items.some((item) => item.key === key),
  );
  return (
    <>
      {stray.map(([key, { name, text }]) => (
        <p key={key} role="alert">
          这一版里没有“{name}”这一项了，你填的 {text} 没有定下。
          <button type="button" onClick={() => onType({ key, name }, "")}>
            不要了
          </button>
        </p>
      ))}
    </>
  );
}
