#!/usr/bin/env bash
# 量快慢和内存，和预算比，超出就失败。用法和要设的环境变量见 run.py。
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
py=""
for c in python3 python; do "$c" -c "" >/dev/null 2>&1 && { py="$c"; break; }; done
[ -n "$py" ] || { echo "找不到可用的 Python 3" >&2; exit 2; }
exec "$py" "$here/run.py" "$@"
