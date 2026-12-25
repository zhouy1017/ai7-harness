#!/usr/bin/env bash
# 占用 Owner 的 Mac 桌面这段时间的账：几点开始、放行的是哪一份 AI7，以及收尾时哪些能删。
#
#   booking.sh begin <账本>              开始占用，或者接着用没到时的那一次。打出到几点（1970 年起的秒数）
#   booking.sh offer <账本> <AI7.app>    记下要请 Owner 放行的是哪一份
#   booking.sh sweep <账本>              收走测试在 ~/Library 里留下的，放行过的 AI7 留着
#   booking.sh finish <账本>             全部收走，结束这次占用
#
# 后两个打出不敢删或者删不掉的，什么都没打出才算收干净。
#
# 那台 Mac 上以后会装给 Owner 用的 AI7，应用标识和测试的一样，里面是真稿件。所以只删同时满足这些的：
#   - 开始占用时那里什么都没有（`begin` 核对过）；
#   - 占用还没有超过 3 小时；
#   - 目录是占用以后才建的；“应用程序”里的 AI7 则要和请 Owner 放行的那一份签名摘要相同。
# 稿件目录就算都满足也不删，挪到 `<账本>-moved/`。预览版的稿件目录测试从来不在正式的位置建，见到就停下。
#
# 测试时用 AI7_PLACES 指一个假的家，AI7_NOW 指一个假的时刻。
set -euo pipefail
LASTS=10800
what="$1" book="$2"
now="${AI7_NOW:-$(date +%s)}"
library="${AI7_PLACES:-$HOME}/Library"
applications="${AI7_PLACES:-}/Applications"
app="$applications/AI7.app"
began="$(cat "$book/began" 2>/dev/null || true)"

places() {
  local id one
  for id in app.ai7.desktop app.ai7.desktop.preview app.ai7.desktop.testshell; do
    for one in "Application Support/$id" "Application Support/$id.library" "WebKit/$id" "Caches/$id" \
      "HTTPStorages/$id" "Saved Application State/$id.savedState" "Preferences/$id.plist"; do
      if [ -e "$library/$one" ]; then echo "$library/$one"; fi
    done
  done
  if [ -e "$app" ]; then echo "$app"; fi
}

current() { [ -n "$began" ] && [ "$began" -le "$now" ] && [ "$now" -lt $((began + LASTS)) ]; }

mark() { codesign --display --verbose=4 "$1" 2>&1 | sed -n 's/^CDHash=//p'; }

approved() {
  local found
  found="$(mark "$app")"
  [ -n "$found" ] && grep -qx "$found" "$book/offered" 2>/dev/null
}

sweep() {
  [ -n "$began" ] || return 0
  local one
  places | while IFS= read -r one; do
    if ! current; then
      echo "占用期已过，不敢删：$one"
    elif [ "$one" = "$app" ]; then
      if ! approved; then
        echo "不是请 Owner 放行的那一份，不敢删：$one"
      elif [ "$1" = all ]; then
        pkill -f "^$app/" || true
        rm -rf "$one" 2>/dev/null || true
        if [ -e "$one" ]; then echo "系统不让删，请拖进废纸篓：$one"; fi
      fi
    elif [ "$(stat -f %B "$one")" -lt "$began" ]; then
      echo "占用以前就有，不敢删：$one"
    else
      case "$one" in
        */app.ai7.desktop.library)
          mkdir -p "$book-moved"
          mv "$one" "$book-moved/$(date +%Y%m%d-%H%M%S)-$RANDOM"
          ;;
        *.library) echo "测试不会在这里放稿件，不敢删：$one" ;;
        *) rm -rf "$one" 2>/dev/null || true ;;
      esac
      if [ -e "$one" ]; then echo "删不掉：$one"; fi
    fi
  done | awk '!seen[$0]++'
}

case "$what" in
begin)
  if current; then
    # 上一轮收过了，除了放行过的那一份，不该还有别的。
    had="$(places | grep -vxF "$app" || true)"
    if [ -e "$app" ] && ! approved; then had="$had $app"; fi
  else
    had="$(places)"
  fi
  if [ -n "$had" ]; then
    echo "这台 Mac 上本来就有这些，不敢动，没有开始占用：$had" >&2
    exit 1
  fi
  if ! current; then
    rm -rf "$book"
    mkdir -p "$book"
    echo "$now" > "$book/began"
    began="$now"
  fi
  echo $((began + LASTS))
  ;;
offer)
  mark "$3" >> "$book/offered"
  ;;
sweep)
  sweep some
  ;;
finish)
  left="$(sweep all)"
  if [ -n "$left" ]; then echo "$left"; else rm -rf "$book"; fi
  ;;
*)
  echo "用法见文件开头" >&2
  exit 64
  ;;
esac
