import {
  gapWords,
  stateWords,
  stoppedWords,
  TASK_ACTIONS,
  WORKS,
} from "../../features/why/words";
import { HOUSE_BOOK } from "../../generated/constants";
import type { Product } from "../../generated/Product";
import type { TaskAction } from "../../generated/TaskAction";
import type { TaskSummary } from "../../generated/TaskSummary";
import { useRead } from "../../shell/context";
import { ReadFailed } from "../../shell/pieces";
import { useLatest } from "../../shell/tasks";
import { timeOf } from "../versions/state";
import { Usage } from "./usage";

/** 自动继续排到了哪里，写成一句话。 */
function planLine({ plan }: TaskSummary): string | undefined {
  if (!plan) return;
  switch (plan.state) {
    case "scheduled":
      return `额度恢复后，${timeOf(plan.continue_at)} 自动继续。${
        plan.rescheduled ? `（时间改过 ${plan.rescheduled} 次）` : ""
      }`;
    case "triggering":
      return "到时间了，正在试着接着做…";
    case "cancelled":
      return plan.resets_at * 1000 > Date.now()
        ? `不会自动继续。${timeOf(plan.resets_at)} 额度恢复后，要你自己回来点。`
        : "不会自动继续，要你自己回来点。";
    case "stopped": {
      // 停下的原因里有时间的，是上一次说的，不拿出来。
      const { what, action } = stoppedWords(plan.why!);
      return `没有自动继续：${what}${action}`;
    }
    case "done":
      return;
  }
}

export interface RowProps {
  read: TaskSummary;
  /** 这个任务有一步正在办，或者清单上刚办完一步。 */
  busy: boolean;
  offline: boolean;
  /** 同样的一步还占着，不能再来一次：补查、重发。 */
  blocked: (action: TaskAction) => boolean;
  open: boolean;
  onToggle: () => void;
  onAct: (task: TaskSummary, action: TaskAction) => void;
  onVisit: (task: TaskSummary) => void;
}

export function Row({
  read,
  busy,
  offline,
  blocked,
  open,
  onToggle,
  onAct,
  onVisit,
}: RowProps) {
  const task = useLatest(read);
  const { why, plan, steps, now, gaps, unknown, actions, state } = task;
  const words = why && gapWords(why);
  const line = planLine(task);
  // 停下的也看得见做到了哪里；做完的、取消的不用。
  const going = state !== "cancelled" && task.group !== "finished";
  // 不属于哪本书的，写“本社”，没有稿件可去。
  const house = task.book === HOUSE_BOOK;
  const where = house ? "本社" : `《${task.book_title}》`;
  const title = `${task.title} · ${where}`;
  return (
    <article
      class="ai7-task"
      aria-label={title}
      tabIndex={-1}
      data-task={task.task}
    >
      <h4>
        {task.title}
        <small>{where}</small>
      </h4>
      <span class="ai7-pill" data-state={state}>
        {stateWords(task)}
      </span>
      <div class="ai7-task-what">
        {words && (
          <p>
            {words.what}
            {/* 排着或停着自动继续的，下一步照那一句说。 */}
            {!plan && words.action}
          </p>
        )}
        {line && <p>{line}</p>}
        <p>
          {steps.total === null
            ? `做了 ${steps.done} 步`
            : `${steps.done} / ${steps.total} 步`}
          {now &&
            ` · ${WORKS[now.work]}${now.number === null ? "" : ` · 第 ${now.number} 章`}`}
          {gaps > 0 && ` · 有 ${gaps} 处没查到`}
          {unknown > 0 && ` · 有 ${unknown} 次发出去的不知道结果`}
        </p>
        {going && steps.total !== null && steps.total > 0 && (
          <progress
            aria-label={`${title}的进度`}
            value={steps.done}
            max={steps.total}
          />
        )}
      </div>
      <div class="ai7-task-acts">
        {actions
          .filter((action) => !house || action !== "see_result")
          .map((action) => (
            <button
              key={action}
              type="button"
              disabled={
                action === "set_up_model" || action === "see_result"
                  ? false
                  : busy || offline || blocked(action)
              }
              onClick={() => onAct(task, action)}
            >
              {TASK_ACTIONS[action]}
            </button>
          ))}
        {!house && (
          <button type="button" onClick={() => onVisit(task)}>
            去这本书
          </button>
        )}
        <button type="button" aria-expanded={open} onClick={onToggle}>
          详情和用量
        </button>
      </div>
      {open && <Detail task={task} />}
    </article>
  );
}

const productLine = (product: Product): string => {
  switch (product.kind) {
    case "findings":
      return `查出 ${product.found} 条，其中 ${product.unsourced} 条没有来源、标了“未核实”。`;
    case "document":
      return `写出一篇文档的第 ${product.version} 版。`;
    case "score":
      return `给文档第 ${product.version} 版打了分。`;
    case "standard":
      return "定了审阅标准。";
    case "archive":
      return `整理了 ${product.chapters.length} 章的全书资料。`;
    case "aside":
      return "给了一份回答或改写草稿。";
    case "checked":
      return `把文档第 ${product.version} 版和稿件核对过：${product.differs} 条不一样，${product.not_found} 条在稿件里找不到。`;
    case "claims":
      return `核实了 ${product.checked} 条，其中 ${product.wrong} 条有误，${product.undecided} 条没有定论。`;
    case "translation":
      return "译好了一份资料。";
    case "skill_draft":
      return "写好了一份技能草稿，还没有存，也没有启用。";
    case "word_draft":
      return "整理好了一张字表，等你确认。";
    case "sample_review":
      return `抽样复核了 ${product.reviewed} 条。`;
    case "conversation":
      return "在工作区里答了一句。";
    case "comparison":
      return "出了一份新旧对照。";
    case "series_archive":
      return "把这一卷并进了书系资料。";
    case "series_conflicts":
      return `和书系里别的卷核对过，新找出 ${product.found} 处对不上的。`;
    case "learned":
      return `归纳出 ${product.suggestions} 条规则建议、${product.habits} 条习惯。`;
  }
};

function Detail({ task }: { task: TaskSummary }) {
  const op = {
    name: "tasks.one",
    params: { book: task.book, task: task.task },
  } as const;
  const { value, error } = useRead(op);
  return (
    <div class="ai7-task-detail">
      {error && <ReadFailed op={op} error={error} />}
      {value?.missing.map((need) => (
        <p key={need}>{gapWords({ kind: "tool_missing", need }).what}</p>
      ))}
      {value && value.said.length > 0 && (
        <>
          <h5>你说过的要求</h5>
          <ul>
            {value.said.map((one, nth) => (
              <li key={nth}>{one}</li>
            ))}
          </ul>
        </>
      )}
      {value && value.open.length > 0 && (
        <>
          <h5>还没有定下来的</h5>
          <ul>
            {value.open.map((one, nth) => (
              <li key={nth}>{one}</li>
            ))}
          </ul>
        </>
      )}
      {value?.products.map((one, nth) => (
        <p key={nth}>{productLine(one)}</p>
      ))}
      <h5>用了多少</h5>
      <Usage
        book={task.book}
        task={task.task}
        step={`${task.state} ${task.steps.done} ${task.changed_at}`}
      />
    </div>
  );
}
