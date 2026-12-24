#!/usr/bin/env bash
# 核对各包的依赖方向和少数几条只准某个包用的依赖。规则在 tools/deps/check.py。
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
py=""
for c in python3 python; do "$c" -c "" >/dev/null 2>&1 && { py="$c"; break; }; done
[ -n "$py" ] || { echo "找不到可用的 Python 3" >&2; exit 2; }
cd "$root"
exec "$py" tools/deps/check.py
