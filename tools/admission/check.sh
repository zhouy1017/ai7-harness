#!/usr/bin/env bash
# 核对 tests/fixtures09/ 里每个夹具的来源和摘要。先跑反例自测，再查仓库。规则在 tools/admission/check.py。
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
py=""
for c in python3 python; do "$c" -c "" >/dev/null 2>&1 && { py="$c"; break; }; done
[ -n "$py" ] || { echo "找不到可用的 Python 3" >&2; exit 2; }
cd "$root"
export PYTHONDONTWRITEBYTECODE=1
"$py" tools/admission/check.py --selftest
exec "$py" tools/admission/check.py
