"""打印任务的只读引用原文，只取指到的条目，省去打开整份文档。用法：python scripts/show_refs.py <TASK_ID>"""
import sys

import _gov as g


def main() -> int:
    task = g.get_task(g.load_dag(), sys.argv[1])
    for ref in task["read_only_refs"]:
        path, anchors = g.split_ref(ref)
        print(f"\n===== {ref}")
        text = (g.ROOT / path).read_text(encoding="utf-8")
        if not anchors:
            print(text if len(text) < 12000 else f"（全文 {len(text)} 字，请自行打开需要的部分）")
        for a in anchors:
            print("\n".join(g.resolve_anchor(text, a)) or f"（找不到 {a}）")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("用法：python scripts/show_refs.py <TASK_ID>")
    try:
        sys.exit(main())
    except g.GovError as e:
        sys.exit(f"[错误] {e}")
