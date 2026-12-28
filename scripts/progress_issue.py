"""把 tasks/dag.json 变成 GitHub 上那张进度清单。

python scripts/progress_issue.py            打印正文
python scripts/progress_issue.py --push N   写进第 N 号 issue（要有 gh 和权限）

平时由 .github/workflows/progress.yml 在 0.9 有新提交时自动跑。
issue 的正文每次整篇重写，不要在网页上手改；欠着的真机检查写在 tasks/progress-notes.md。
"""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STAGES = [
    ("R0 打底：外壳、服务与真机验证", ["phase0_skeleton", "r0_shell"]),
    ("R1 存储与旧数据", ["r1_storage"]),
    ("E 审稿做法实验", ["e_trials"]),
    ("R2 稿件编辑（完成后出第一个试用包）", ["r2_manuscript"]),
    ("R3 审阅与任务", ["r3_core"]),
    (
        "R4 文档、知识、学习、返稿、模型与工作区",
        [
            "r4_contract",
            "r4a_documents",
            "r4b_knowledge",
            "r4c_learning_series",
            "r4d_returned_factcheck",
            "r4e_models_settings",
            "r4f_workspace",
            "r4_integration",
        ],
    ),
    ("Q 录制回放与评测", ["q_replay"]),
    ("R5 终验与发布", ["r5_release"]),
]


def body() -> str:
    tasks = json.loads((ROOT / "tasks/dag.json").read_text(encoding="utf-8"))["tasks"]
    known = {phase for _, phases in STAGES for phase in phases}
    missing = {task["phase"] for task in tasks} - known
    if missing:
        raise SystemExit(f"这些阶段没有写进 STAGES：{sorted(missing)}")

    done = sum(task["status"] == "done" for task in tasks)
    now = [task for task in tasks if task["status"] == "in_progress"]
    held = [task for task in tasks if task["status"] == "blocked"]
    left = len(tasks) - done
    out = [
        f"**已完成 {done} / {len(tasks)} 个任务，还剩 {left} 个："
        f"正在做 {len(now)} 个，做了一半先停下的 {len(held)} 个，"
        f"没开始的 {left - len(now) - len(held)} 个。**",
        "",
        "任务有大有小，个数不等于工作量。打勾表示代码已合入 `0.9` 分支并通过检查。",
        "",
        "## 正在做",
        "",
        *([f"- {task['id']} {task['title']}" for task in now] or ["- 暂无"]),
    ]
    if held:
        out += ["", "## 做了一半先停下的（原因见最后一节）", ""]
        out += [f"- {task['id']} {task['title']}" for task in held]
    for title, phases in STAGES:
        mine = [task for task in tasks if task["phase"] in phases]
        finished = sum(task["status"] == "done" for task in mine)
        out += ["", f"## {title}（{finished}/{len(mine)}）", ""]
        for task in mine:
            tick = "x" if task["status"] == "done" else " "
            tail = {"in_progress": " · **进行中**", "blocked": " · **先停下**"}.get(
                task["status"], ""
            )
            out.append(f"- [{tick}] {task['id']} {task['title']}{tail}")
    notes = (ROOT / "tasks/progress-notes.md").read_text(encoding="utf-8").strip()
    if notes:
        out += ["", "## 还欠着的", "", notes]
    out += [
        "",
        "---",
        "这份清单由 `scripts/progress_issue.py` 从 `tasks/dag.json` 自动生成，请不要手改正文；有意见请留言。",
        "",
    ]
    return "\n".join(out)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    text = body()
    if len(sys.argv) == 3 and sys.argv[1] == "--push" and sys.argv[2].isdigit():
        subprocess.run(
            ["gh", "issue", "edit", sys.argv[2], "--body-file", "-"],
            input=text.encode("utf-8"),
            check=True,
        )
    elif len(sys.argv) == 1:
        print(text, end="")
    else:
        raise SystemExit(__doc__)


if __name__ == "__main__":
    main()
