#!/usr/bin/env bash
# 用旧版本自己的服务代码生成和核对样本。在 Windows 的 Git Bash 里、从仓库内运行：
#
#   run.sh <版本> prepare <提交>        从仓库历史展开旧代码并装依赖（这一步要联网）
#   run.sh <版本> generate              生成一份样本库到 <工作目录>/<版本>/work/data
#   run.sh <版本> crash                 生成“分析做到一半被强行结束”的库到 <版本>/crash/data
#   run.sh <版本> reopen [数据目录]      复制一份，用同一代程序重新打开并读出内容
#   run.sh <版本> upgrade <数据目录>     复制一份，用这一代程序做应用内升级，结果在 <版本>/upgraded/data
#   run.sh <版本> word                  逐个导入 tests/fixtures09/word 的 Word 样例，读法写到 <版本>/word.json
#
# 工作目录默认是仓库的 .runtime/T-002，可用 LEGACY_WORK 指到别处；数据目录写绝对路径。
# 旧程序只在这里面读写：用户目录变量全部改到 <工作目录>/home，node --permission 限死文件范围，
# guard.cjs 再拦网络和库文件。它看到的位置是编出来的 D:\样例，所以库里没有本机路径。
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
work=${LEGACY_WORK:-$repo/.runtime/T-002}
version=$1 action=$2
mkdir -p "$work/$version" "$work/home/AppData/Roaming" "$work/home/AppData/Local" "$work/home/tmp" "$work/gen"
work=$(cd "$work" && pwd)
mixed=$(cygpath -m "$work") windows=$(cygpath -w "$work")
cp "$here"/*.ts "$here"/*.mjs "$here"/*.cjs "$work/gen/"

isolated() {
  env -i PATH="$PATH" SystemRoot="$SYSTEMROOT" WINDIR="$WINDIR" ComSpec="$COMSPEC" PATHEXT="$PATHEXT" \
    HOME="$windows\\home" USERPROFILE="$windows\\home" APPDATA="$windows\\home\\AppData\\Roaming" \
    LOCALAPPDATA="$windows\\home\\AppData\\Local" TEMP="$windows\\home\\tmp" TMP="$windows\\home\\tmp" \
    CI=1 ELECTRON_SKIP_BINARY_DOWNLOAD=1 TRACE="${TRACE:-}" AI7_LEGACY_REAL="$windows\\$version" "$@"
}
# old <脚本名> 参数…：把脚本和旧代码打成一个文件，在隔离环境里跑
old() {
  local script=$1
  shift
  node "$mixed/gen/build.mjs" "$version" "$mixed/gen/$script.ts" "$script.mjs"
  (cd "$work/$version/tree" && isolated node --permission --allow-fs-read="$mixed/*" --allow-fs-write="$mixed/*" \
    --require "$mixed/gen/guard.cjs" --no-warnings "$mixed/$version/tree/$script.mjs" "$@")
}
# fresh <目录名> [来源]：清空并重建一个目录，有来源就复制进去
fresh() {
  rm -rf "${work:?}/$version/$1"
  mkdir -p "$work/$version/$1"
  if [ $# -gt 1 ]; then cp -r "$2" "$work/$version/$1/data"; fi
}

case $action in
  prepare)
    fresh tree
    git -C "$repo" archive "$3" | tar -x -C "$work/$version/tree"
    (cd "$work/$version/tree" && isolated pnpm install --frozen-lockfile --store-dir "$mixed/pnpm-store")
    ;;
  generate)
    fresh work
    for script in library factual; do
      old "$script" 'D:\样例\work\data' 'D:\样例\tree' 'D:\样例\work\input' "$version"
    done
    ;;
  crash)
    fresh crash
    old library 'D:\样例\crash\data' 'D:\样例\tree' 'D:\样例\crash\input' "$version" crash || echo "进程已被强行结束（退出码 $?）"
    ;;
  reopen)
    fresh check "${3:-$work/$version/work/data}"
    old reopen 'D:\样例\check\data' 'D:\样例\tree' 'D:\样例\reopen.json'
    ;;
  upgrade)
    fresh upgraded "$3"
    old upgrade 'D:\样例\upgraded\data' 'D:\样例\tree' "$version"
    ;;
  word)
    fresh word "$repo/tests/fixtures09/word"
    old word 'D:\样例\word\store' 'D:\样例\tree' 'D:\样例\word\data' 'D:\样例\word.json'
    ;;
  *)
    echo "不认识的动作：$action" >&2
    exit 2
    ;;
esac
