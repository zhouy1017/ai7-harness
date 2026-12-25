#!/usr/bin/env bash
# 替驱动按键的“AI7 测试按键”。只在 Mac 上用，由 run.py 经 ssh 调用。
#
#   bash hands.sh build           编好放进 ~/ai7/hands/。源码没变就不动它：重编过，辅助功能权限要重开一次
#   bash hands.sh start <目录> <时刻>
#                                 在图形会话里重新启动，到这时自己退出。没有权限时系统会弹出提示。**会占用桌面**
#   bash hands.sh stop            收走
#
# 启动用的说明文件也在 ~/ai7/hands/，不放进 ~/Library/LaunchAgents，注销以后就没有了。
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="$HOME/ai7/hands"
app="$home/AI7 测试按键.app"
program="$app/Contents/MacOS/hands"
label="app.ai7.testhands"
# 不写明的话，编译工具可能标成比这台 Mac 还新的系统，系统就不让打开。和 hands.plist 里的一致。
oldest=14.0

case "${1:-}" in
build)
  digest="$(cat "$here/hands.swift" "$here/hands.plist" "$here/hands.sh" | shasum -a 256 | cut -d' ' -f1)"
  if [ -x "$program" ] && [ "$(cat "$home/digest" 2>/dev/null)" = "$digest" ]; then exit; fi
  mkdir -p "$home"
  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS"
  cp "$here/hands.plist" "$app/Contents/Info.plist"
  swiftc -O -target "$(uname -m)-apple-macosx$oldest" -module-cache-path "$home/cache" "$here/hands.swift" -o "$program"
  codesign --force --sign - "$app"
  echo "$digest" > "$home/digest"
  echo "重编了“AI7 测试按键”，要在“辅助功能”里重新打开它的开关"
  ;;
start)
  dir="$(cd "$2" && pwd)" until="$3"
  bash "$0" stop
  cat > "$home/agent.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array><string>$program</string><string>$dir</string><string>--until</string><string>$until</string></array>
  <key>RunAtLoad</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
PLIST
  launchctl bootstrap "gui/$(id -u)" "$home/agent.plist"
  ;;
stop)
  launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
  # 换回输入法要一点时间。
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1 || exit 0
    sleep 0.5
  done
  echo "“AI7 测试按键”收不走" >&2
  exit 1
  ;;
*)
  echo "用法：hands.sh build | start <目录> | stop" >&2
  exit 64
  ;;
esac
