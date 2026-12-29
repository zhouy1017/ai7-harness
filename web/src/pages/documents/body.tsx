// 文档的正文和评分。正文能直接改；引的稿件原文是程序取回来的，只能看、能跳过去。

import type { Block } from "../../generated/Block";
import type { DocumentBody } from "../../generated/DocumentBody";
import type { Position } from "../../generated/Position";
import type { ScoreItem } from "../../generated/ScoreItem";
import type { ScoreSheet } from "../../generated/ScoreSheet";
import { Field } from "./field";
import { changeBlock, changeSection } from "./model";
import { CONCLUSIONS, GRADES, points, RISKS } from "./words";

/** 到稿件里那一处。`quote` 是当时那几个字：现在不是它了，要说一声。 */
export type Jump = (at: Position, quote?: string) => void;

interface Props {
  body: DocumentBody;
  /** 没有给的是只能看。 */
  onChange?: (body: DocumentBody) => void;
  onJump: Jump;
}

export function Body({ body, onChange, onJump }: Props) {
  return (
    <div class="ai7-doc-text">
      {body.sections.map((section, s) => (
        <section key={section.key}>
          {section.title !== null &&
            (onChange ? (
              <Field
                class="ai7-doc-heading"
                aria-label="小节标题"
                value={section.title}
                onChange={(title) =>
                  onChange(changeSection(body, s, (one) => ({ ...one, title })))
                }
              />
            ) : (
              <h3>{section.title}</h3>
            ))}
          {section.blocks.map((block, b) => (
            <One
              key={b}
              name={section.title ?? "正文"}
              block={block}
              onJump={onJump}
              onChange={
                onChange && ((next) => onChange(changeBlock(body, s, b, next)))
              }
            />
          ))}
        </section>
      ))}
    </div>
  );
}

function One({
  name,
  block,
  onChange,
  onJump,
}: {
  name: string;
  block: Block;
  onChange: ((next: Block) => void) | undefined;
  onJump: Jump;
}) {
  const text = (value: string, label: string, set: (next: string) => void) =>
    onChange ? (
      <Field
        class="ai7-doc-para"
        aria-label={label}
        value={value}
        onChange={set}
      />
    ) : (
      <p class="ai7-doc-para">{value}</p>
    );
  const jump = (at: Position | null | undefined, quote?: string) =>
    at && (
      <button
        type="button"
        class="ai7-doc-jump"
        onClick={() => onJump(at, quote)}
      >
        跳到原文
      </button>
    );
  switch (block.kind) {
    case "paragraph":
      return text(block.text, `${name}的一段`, (next) =>
        onChange!({ ...block, text: next }),
      );
    case "list":
      return (
        <ul>
          {block.items.map((item, nth) => (
            <li key={nth}>
              {text(item, `${name}的第 ${nth + 1} 条`, (next) =>
                onChange!({
                  ...block,
                  items: block.items.map((old, at) =>
                    at === nth ? next : old,
                  ),
                }),
              )}
            </li>
          ))}
        </ul>
      );
    case "quote":
      return (
        <blockquote>
          <q>{block.text}</q>
          {!block.verified && (
            <strong class="ai7-doc-unverified">▲ 未核实</strong>
          )}
          {/* 没有核实的，写的本来就不是稿件里的原话。 */}
          {jump(block.at, block.verified ? block.text : undefined)}
        </blockquote>
      );
    case "item":
      return (
        <div class="ai7-doc-item">
          {block.seen && (
            <p>
              <q>{block.seen.quote}</q>
              {jump(block.seen.at, block.seen.quote)}
            </p>
          )}
          {text(block.text, `${name}的一条`, (next) =>
            onChange!({ ...block, text: next }),
          )}
        </div>
      );
    case "table":
      return (
        <table>
          <thead>
            <tr>
              {block.columns.map((column, c) => (
                <th key={c}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>
                    {text(cell, `表里第 ${r + 1} 行第 ${c + 1} 格`, (next) =>
                      onChange!({
                        ...block,
                        rows: block.rows.map((one, at) =>
                          at === r
                            ? one.map((old, col) => (col === c ? next : old))
                            : one,
                        ),
                      }),
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
  }
}

/** 编辑定过的照编辑的。 */
const scoreOf = ({ edited, computed }: ScoreItem): string => {
  const score = edited ?? computed;
  return score === null ? "还没有分" : points(score);
};

/** 审稿报告的评分。这一页只给看。 */
export function Scores({ sheet, onJump }: { sheet: ScoreSheet; onJump: Jump }) {
  return (
    <section class="ai7-doc-scores" aria-label="评分">
      <h3>评分</h3>
      <p>
        总分 {sheet.total === null ? "还没有算出来" : points(sheet.total)}
        {sheet.grade && ` · ${GRADES[sheet.grade]}`}
        {sheet.conclusion && ` · ${CONCLUSIONS[sheet.conclusion]}`}
      </p>
      {sheet.items.map((item) => (
        <details key={item.key}>
          <summary>
            {item.name}：{scoreOf(item)} / {points(item.full)}
            {item.grade && ` · ${GRADES[item.grade]}`}
            {item.edited !== null && " · 编辑定的分"}
          </summary>
          <p>{item.comment}</p>
          {item.evidence.map((one) => (
            <div key={one.number}>
              <p>
                {one.good ? "长处" : "扣分"}：{one.says}
                {one.overruled && "（已推翻）"}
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
          ))}
        </details>
      ))}
      {sheet.risks.length > 0 && (
        <ul>
          {sheet.risks.map((risk) => (
            <li key={risk.key}>
              {risk.name}（{RISKS[risk.level]}风险，
              {risk.reviewed ? "已复核" : "未复核"}）：{risk.note}
            </li>
          ))}
        </ul>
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
    </section>
  );
}
