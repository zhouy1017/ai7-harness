"""越界检查：改动必须全部落在任务的 allowed_write_paths 内。"""
import sys

import _gov as g


def own_entry(allowed: list[str], path: str) -> bool:
    """整个包或整个 `src` 都归这个任务时，包的入口 `lib.rs` 不算热点：并发任务的写路径零交集，没有别人会改它。"""
    parts = path.split("/")
    if len(parts) != 4 or parts[0] != "crates" or parts[2:] != ["src", "lib.rs"]:
        return False
    return f"crates/{parts[1]}/**" in allowed or f"crates/{parts[1]}/src/**" in allowed


def main() -> int:
    if len(sys.argv) != 2:
        print("用法：scripts/check_scope.sh <TASK_ID>", file=sys.stderr)
        return 64
    dag = g.load_dag_at_base()
    task = g.get_task(dag, sys.argv[1])
    allowed = task["allowed_write_paths"]
    bad: list[str] = []
    for path in sorted(g.changed_files()):
        if not any(g.covers(a, path) for a in allowed):
            bad.append(f"  {path}  （不在白名单）")
        elif g.is_hot(dag, path) and task["execution_mode"] == "parallel_worktree" and not own_entry(allowed, path):
            bad.append(f"  {path}  （共享热点文件，并行任务不得改）")
    hidden = [p for p in g.ignored_deliverables() if any(g.covers(a, p) for a in allowed)]
    if bad:
        print(f"[越界] {task['id']} 改了 {len(bad)} 个不该改的文件：", file=sys.stderr)
        print("\n".join(bad), file=sys.stderr)
        print("请还原这些改动；确实需要改，就停止编码并提交 CONTRACT_CHANGE_REQUEST。", file=sys.stderr)
    if hidden:
        print("[漏交] 下列文件被 .gitignore 挡住，不会随提交进入仓库：", file=sys.stderr)
        print("\n".join(f"  {p}" for p in hidden), file=sys.stderr)
        print("请提交 CONTRACT_CHANGE_REQUEST 申请忽略规则例外，不要用 git add -f。", file=sys.stderr)
    if bad or hidden:
        return 1
    print(f"[通过] {task['id']} 没有越界")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except g.GovError as e:
        print(f"[错误] {e}", file=sys.stderr)
        sys.exit(2)
