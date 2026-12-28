"""校验 tasks/dag.json：字段、依赖、无环、引用存在、可并发任务写路径零交集。"""
import itertools
import re
import sys

import _gov as g
from progress_issue import STAGES

FIELDS = {"id", "title", "phase", "execution_mode", "model_tier", "depends_on",
          "allowed_write_paths", "read_only_refs", "acceptance_cmd", "card_path", "status"}
MODES = {"serial_main", "serial_chain", "parallel_worktree", "serial_integration"}
TIERS = {"T0_SCRIPT", "T1_FLAGSHIP", "T2_STANDARD", "T3_FAST"}
STATUS = {"pending", "in_progress", "blocked", "done"}
# 进度清单认不出的阶段会让整张清单停更
PHASES = {phase for _, phases in STAGES for phase in phases}
SECTIONS = ["目标与非目标", "写权限白名单", "只读引用", "硬契约与边界条件", "验收命令", "交付自检"]


def analyse(dag: dict) -> tuple[list[str], dict]:
    err: list[str] = []
    tasks = {}
    for t in dag["tasks"]:
        tid = t.get("id", "?")
        if set(t) != FIELDS:
            err.append(f"{tid}: 字段不符，差异 {sorted(set(t) ^ FIELDS)}")
            continue
        if tid in tasks:
            err.append(f"{tid}: 编号重复")
        tasks[tid] = t
        for key, legal in (("execution_mode", MODES), ("model_tier", TIERS), ("status", STATUS), ("phase", PHASES)):
            if t[key] not in legal:
                err.append(f"{tid}: {key} 取值非法 {t[key]}")
        if not t["allowed_write_paths"] or not t["acceptance_cmd"].strip():
            err.append(f"{tid}: 缺写权限或验收命令")
        for p in t["allowed_write_paths"]:
            if "*" in p.removesuffix("/**") or p.startswith("/") or "\\" in p or ".." in p or p == "**":
                err.append(f"{tid}: 写路径只能是确切文件或 目录/**：{p}")
        if t["execution_mode"] == "parallel_worktree":
            if t["model_tier"] not in ("T2_STANDARD", "T3_FAST", "T0_SCRIPT"):
                err.append(f"{tid}: 并行叶节点不应分配 {t['model_tier']}")
            for p in t["allowed_write_paths"]:
                hot = [h for h in dag["hot_files_locked_after_phase0"] if g.overlaps(p, h)] if p.endswith("/**") else []
                if any(h.endswith("/**") for h in hot) or (not p.endswith("/**") and g.is_hot(dag, p)):
                    err.append(f"{tid}: 并行任务声明了热点文件 {p}")
        elif t["execution_mode"] == "serial_chain" and t["model_tier"] != "T1_FLAGSHIP":
            err.append(f"{tid}: 紧耦合串行链应分配 T1_FLAGSHIP")

    phase0 = [t["id"] for t in tasks.values() if t["phase"] == "phase0_skeleton"]
    if phase0 != ["T-000"] or tasks["T-000"]["execution_mode"] != "serial_main":
        err.append(f"Phase 0 必须只有串行的 T-000，现为 {phase0}")

    for t in tasks.values():
        err += [f"{t['id']}: 依赖不存在 {d}" for d in t["depends_on"] if d not in tasks]
        done = t["status"] in ("done", "in_progress")
        if done and any(d in tasks and tasks[d]["status"] != "done" for d in t["depends_on"]):
            err.append(f"{t['id']}: 状态为 {t['status']}，但有依赖未完成")
    if err:
        return err, {}

    # 拓扑排序，同时求传递依赖、关键路径
    anc: dict[str, set[str]] = {}
    path: dict[str, list[str]] = {}
    left = dict(tasks)
    while left:
        ready = [i for i, t in left.items() if all(d in anc for d in t["depends_on"])]
        if not ready:
            return [f"存在循环依赖，涉及 {sorted(left)}"], {}
        for i in ready:
            deps = left.pop(i)["depends_on"]
            anc[i] = set(deps).union(*(anc[d] for d in deps))
            path[i] = max((path[d] for d in deps), key=len, default=[]) + [i]
    for i in tasks:
        if i != "T-000" and "T-000" not in anc[i]:
            err.append(f"{i}: 没有依赖 T-000")

    # 可并发任务对：写路径零交集
    free: dict[str, set[str]] = {i: set() for i in tasks}
    for a, b in itertools.combinations(tasks, 2):
        if a in anc[b] or b in anc[a]:
            continue
        free[a].add(b)
        free[b].add(a)
        for x in tasks[a]["allowed_write_paths"]:
            for y in tasks[b]["allowed_write_paths"]:
                if g.overlaps(x, y):
                    err.append(f"{a} 与 {b} 可并发，但写路径重叠：{x} / {y}")

    # 引用与任务卡
    for t in tasks.values():
        for ref in t["read_only_refs"]:
            p, anchors = g.split_ref(ref)
            if not (g.ROOT / p).is_file():
                err.append(f"{t['id']}: 引用文件不存在 {p}")
                continue
            text = (g.ROOT / p).read_text(encoding="utf-8")
            err += [f"{t['id']}: {p} 里找不到 {a}" for a in anchors if not g.resolve_anchor(text, a)]
        card = g.ROOT / t["card_path"]
        if not card.is_file():
            err.append(f"{t['id']}: 任务卡不存在 {t['card_path']}")
            continue
        body = card.read_text(encoding="utf-8")
        if len(body.splitlines()) > 80:
            err.append(f"{t['id']}: 任务卡超过 80 行")
        heads = re.findall(r"^## \d\. (.+)$", body, re.M)
        if heads != SECTIONS:
            err.append(f"{t['id']}: 任务卡区块不符 {heads}")
        for item in [*t["allowed_write_paths"], *t["read_only_refs"], *t["acceptance_cmd"].split(" && ")]:
            if item not in body:
                err.append(f"{t['id']}: 任务卡与 dag.json 不一致，缺 {item}")
    known = {t["card_path"] for t in tasks.values()}
    for f in (g.ROOT / "tasks" / "cards").glob("*.md"):
        if f"tasks/cards/{f.name}" not in known:
            err.append(f"多余的任务卡 {f.name}")

    # 最大可并发宽度：先后关系是偏序，互不相干的最大一组等于总数减去二分图最大匹配（Dilworth）
    after = {i: [j for j in tasks if i in anc[j]] for i in tasks}
    to_left: dict[str, str] = {}

    def match(i: str, seen: set[str]) -> bool:
        for j in after[i]:
            if j not in seen:
                seen.add(j)
                if j not in to_left or match(to_left[j], seen):
                    to_left[j] = i
                    return True
        return False

    matched = {i for i in tasks if match(i, set())}
    # 从没配上的一侧交替走，走得到的左点和走不到的右点合起来就是那一组（König）
    left_seen, right_seen, stack = set(), set(), [i for i in tasks if i not in set(to_left.values())]
    while stack:
        i = stack.pop()
        if i in left_seen:
            continue
        left_seen.add(i)
        for j in after[i]:
            if j not in right_seen:
                right_seen.add(j)
                if j in to_left:
                    stack.append(to_left[j])
    best = [i for i in tasks if i in left_seen and i not in right_seen]
    if len(best) != len(tasks) - len(matched) or any(b not in free[a] for a, b in itertools.combinations(best, 2)):
        err.append("最大可并发宽度算错了，查 scripts/validate_dag.py")
    tiers: dict[str, int] = {}
    for t in tasks.values():
        tiers[t["model_tier"]] = tiers.get(t["model_tier"], 0) + 1
    return err, {"total": len(tasks), "critical": max(path.values(), key=len), "width": sorted(best), "tiers": tiers}


def main() -> int:
    dag = g.load_dag()
    err, info = analyse(dag)
    if err:
        print(f"[不通过] {len(err)} 处：", file=sys.stderr)
        print("\n".join(f"  {e}" for e in err), file=sys.stderr)
        return 1
    n = info["total"]
    print(f"[通过] {n} 个任务，无环，可并发任务写路径零交集")
    print(f"关键路径 {len(info['critical'])} 步：{' → '.join(info['critical'])}")
    print(f"依赖允许的最大并发 {len(info['width'])}：{'、'.join(info['width'])}；实际上限 {dag['max_parallel_writers']}")
    print("档位：" + "，".join(f"{k} {v} 个（{v * 100 // n}%）" for k, v in sorted(info["tiers"].items())))
    ready = [t["id"] for t in dag["tasks"] if t["status"] == "pending"
             and all(g.get_task(dag, d)["status"] == "done" for d in t["depends_on"])]
    print(f"现在可派：{'、'.join(ready) or '无'}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except g.GovError as e:
        print(f"[错误] {e}", file=sys.stderr)
        sys.exit(2)
