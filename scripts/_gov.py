"""治理脚本的共用逻辑。只用标准库；Windows 与 macOS 通用。"""
from __future__ import annotations

import fnmatch
import json
import os
import re
import subprocess
import sys
from pathlib import Path

for _s in (sys.stdout, sys.stderr):
    _s.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
DAG = ROOT / "tasks" / "dag.json"

# 被忽略规则挡住、但工人可能以为已经提交的素材类型（审计 C6）。
FIXTURE_SUFFIXES = (".docx", ".doc", ".sqlite", ".db", ".pdf")
SOURCE_SUFFIXES = (".rs", ".toml", ".sql", ".ts", ".tsx", ".css", ".html", ".json", ".sh", ".py", ".md", ".yml")
BUILD_DIRS = ("node_modules/", "target/", "dist/", ".runtime/", ".cache/", "web/node_modules/")


class GovError(Exception):
    pass


def git(*args: str) -> str:
    p = subprocess.run(
        ["git", "-C", str(ROOT), *args], capture_output=True, encoding="utf-8", errors="replace"
    )
    if p.returncode:
        raise GovError(f"git {' '.join(args)} 失败：{p.stderr.strip()}")
    return p.stdout


def load_dag() -> dict:
    return json.loads(DAG.read_text(encoding="utf-8"))


def load_dag_at_base() -> dict:
    """权限和验收命令一律取自基线提交，工人改自己工作区里的 dag.json 不起作用。"""
    return json.loads(git("show", f"{base_commit()}:tasks/dag.json"))


def get_task(dag: dict, task_id: str) -> dict:
    for t in dag["tasks"]:
        if t["id"] == task_id:
            return t
    raise GovError(f"tasks/dag.json 里没有任务 {task_id}")


def covers(pattern: str, path: str) -> bool:
    """写权限只有两种写法：`目录/**` 覆盖整个目录，其余是确切文件。"""
    if pattern.endswith("/**"):
        return path.startswith(pattern[:-2])
    return path == pattern


def overlaps(a: str, b: str) -> bool:
    pa, pb = a.removesuffix("**"), b.removesuffix("**")
    if a.endswith("/**") and b.endswith("/**"):
        return pa.startswith(pb) or pb.startswith(pa)
    if a.endswith("/**"):
        return b.startswith(pa)
    if b.endswith("/**"):
        return a.startswith(pb)
    return a == b


def is_hot(dag: dict, path: str) -> bool:
    return any(
        covers(h, path) if h.endswith("/**") else fnmatch.fnmatchcase(path, h)
        for h in dag["hot_files_locked_after_phase0"]
    )


def base_commit() -> str:
    """任务基线：AI7_BASE_REF 指定的分支，否则集成分支 0.9。找不到就报错，不放行。"""
    refs = [os.environ["AI7_BASE_REF"]] if os.environ.get("AI7_BASE_REF") else ["0.9", "origin/0.9"]
    for ref in refs:
        p = subprocess.run(
            ["git", "-C", str(ROOT), "merge-base", "HEAD", ref], capture_output=True, encoding="utf-8"
        )
        if p.returncode == 0:
            return p.stdout.strip()
    raise GovError(f"找不到基线分支（试过 {', '.join(refs)}）。请设 AI7_BASE_REF 后重跑。")


def _z(out: str) -> list[str]:
    return [p for p in out.split("\0") if p]


def changed_files() -> set[str]:
    """相对基线的全部改动：已提交、已暂存、未暂存、未跟踪；改名两侧都算。"""
    files: set[str] = set()
    entries = _z(git("status", "--porcelain=v1", "-z", "-uall"))
    i = 0
    while i < len(entries):
        code, path = entries[i][:2], entries[i][3:]
        files.add(path)
        if "R" in code or "C" in code:
            i += 1
            files.add(entries[i])
        i += 1
    files.update(_z(git("diff", "--name-only", "--no-renames", "-z", "HEAD")))
    files.update(_z(git("diff", "--name-only", "--no-renames", "-z", base_commit(), "HEAD")))
    return files


def ignored_deliverables() -> list[str]:
    out = _z(git("ls-files", "--others", "--ignored", "--exclude-standard", "-z"))
    return sorted(
        p for p in out
        if p.lower().endswith(FIXTURE_SUFFIXES + SOURCE_SUFFIXES) and not any(d in f"/{p}" for d in ("/" + b for b in BUILD_DIRS))
    )


def runtime_dir(task_id: str) -> Path:
    d = ROOT / ".runtime" / task_id
    d.mkdir(parents=True, exist_ok=True)
    return d


# ---- 只读引用：`文件` 或 `文件#锚点,锚点`。锚点可以是条目号、`A..B` 区间、`§标题`、`@决定序号`、`~行内文字` ----

ID_RE = re.compile(r"^((?:FR|NFR)-[A-Z]+-|OQ-|[A-Z]\d?[a-z]?-?)(\d+)$")


def split_ref(ref: str) -> tuple[str, list[str]]:
    path, _, anchors = ref.partition("#")
    return path, [a for a in anchors.split(",") if a]


def _section(lines: list[str], title: str) -> list[str]:
    for i, line in enumerate(lines):
        m = re.match(r"^(#+)\s+(.*)$", line)
        if m and title in m.group(2):
            level = len(m.group(1))
            out = [line]
            for nxt in lines[i + 1:]:
                n = re.match(r"^(#+)\s", nxt)
                if n and len(n.group(1)) <= level:
                    break
                out.append(nxt)
            return out
    return []


def _numbered(lines: list[str], number: str) -> list[str]:
    """取“决定”一节里的第 N 条，连同它的缩进内容。"""
    start = next((i for i, l in enumerate(lines) if l.startswith("## 决定")), 0)
    for i in range(start, len(lines)):
        if lines[i].startswith(f"{number}. "):
            out = [lines[i]]
            for nxt in lines[i + 1:]:
                if re.match(r"^(\d+\. |#|\*\*)", nxt):
                    break
                out.append(nxt)
            return out
    return []


def _defines(line: str, token: str) -> bool:
    return bool(re.match(rf"^(\|\s*|#+\s+|- |\*\*)\**`?{re.escape(token)}`?(?![0-9A-Za-z-])", line))


def resolve_anchor(text: str, anchor: str) -> list[str]:
    lines = text.splitlines()
    if anchor.startswith("§"):
        return _section(lines, anchor[1:])
    if anchor.startswith("~"):
        return [l for l in lines if anchor[1:] in l]
    if anchor.startswith("@"):
        return _numbered(lines, anchor[1:])
    if ".." in anchor:
        first, last = anchor.split("..")
        a, b = re.match(r"^(.*?)(\d+)$", first), re.match(r"^(.*?)(\d+)$", last)
        if not (a and b and a.group(1) == b.group(1) and int(a.group(2)) < int(b.group(2))):
            return []
        width = len(a.group(2))
        wanted = [f"{a.group(1)}{n:0{width}d}" for n in range(int(a.group(2)), int(b.group(2)) + 1)]
        found = {w: [l for l in lines if _defines(l, w)] for w in wanted}
        if not found[wanted[0]] or not found[wanted[-1]]:
            return []
        return [l for w in wanted for l in found[w]]
    out: list[str] = []
    for i, line in enumerate(lines):
        if _defines(line, anchor):
            out += _section(lines[i:], anchor) if line.startswith("#") else [line]
    return out
