"""Claude Code 的 Stop 钩子：验收没过不许收工。两种退出单可以放行。

钩子从标准输入给 JSON；退出码 0 放行，2 挡回，标准错误的文字会回给模型。
没设 AI7_TASK_ID 的会话（主指挥、复核、答疑）不受影响。
"""
import json
import os
import re
import subprocess
import sys

import _gov as g


def main() -> int:
    event = json.loads(sys.stdin.buffer.read().decode("utf-8") or "{}")
    task_id = os.environ.get("AI7_TASK_ID")
    if not task_id:
        return 0
    said = event.get("last_assistant_message") or ""
    if re.search(rf"^CONTRACT_CHANGE_REQUEST\b.*{re.escape(task_id)}", said, re.M):
        return 0
    state = g.runtime_dir(task_id) / "failures.json"
    fused = state.exists() and any(n >= 2 for n in json.loads(state.read_text(encoding="utf-8")).values())
    if fused and re.search(rf"^CIRCUIT_BREAKER\b.*{re.escape(task_id)}", said, re.M):
        return 0
    p = subprocess.run(
        [sys.executable, str(g.ROOT / "scripts" / "verify_task.py"), task_id],
        capture_output=True, encoding="utf-8", errors="replace",
    )
    if p.returncode == 0:
        return 0
    print(p.stderr.strip()[-4000:], file=sys.stderr)
    if p.returncode == 3:
        print(f"已熔断。不要再改代码，按 AGENTS.md 的格式输出 CIRCUIT_BREAKER {task_id} 后结束。", file=sys.stderr)
    else:
        print(f"{task_id} 还没通过 scripts/verify_task.sh，修好再结束；要越出白名单就输出 CONTRACT_CHANGE_REQUEST {task_id} 后结束。", file=sys.stderr)
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except g.GovError as e:
        print(f"[错误] {e}", file=sys.stderr)
        sys.exit(2)
