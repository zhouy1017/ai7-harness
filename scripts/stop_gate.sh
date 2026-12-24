#!/usr/bin/env bash
# 用法：scripts/stop_gate.sh，由 Claude Code 的 Stop 钩子调用
set -euo pipefail
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
py=""
for c in python3 python; do "$c" -c "" >/dev/null 2>&1 && { py="$c"; break; }; done
[ -n "$py" ] || { echo "找不到可用的 Python 3" >&2; exit 2; }
exec "$py" "$dir/stop_gate.py" "$@"
