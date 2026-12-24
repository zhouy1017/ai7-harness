#!/usr/bin/env bash
# 收尾只删自己的。用假的家来演，不碰真的 ~/Library。
#
#   booking_test.sh <空目录> <请 Owner 放行的 AI7.app> <另一份 AI7>
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$1" ours="$2" other="$3"
support="Library/Application Support"
checks=0

fresh() {
  rm -rf "$root"
  mkdir -p "$root/home/$support" "$root/home/Library/WebKit" "$root/home/Applications"
}
run() { AI7_PLACES="$root/home" AI7_NOW="${at:-}" bash "$here/booking.sh" "$1" "$root/book" "${@:2}"; }
make() { mkdir -p "$root/home/$1"; echo 稿件 > "$root/home/$1/字"; }
wrong() { echo "错：$*" >&2; exit 1; }
there() { [ -s "$root/home/$1/字" ] || wrong "$1 应当还在"; checks=$((checks + 1)); }
gone() { [ ! -e "$root/home/$1" ] || wrong "$1 应当收走"; checks=$((checks + 1)); }
says() { case "$1" in *"$2"*) checks=$((checks + 1)) ;; *) wrong "应当说“$2”，却说“$1”" ;; esac; }
quiet() { [ -z "$1" ] || wrong "应当收干净了，却说“$1”"; checks=$((checks + 1)); }
install() { rm -rf "$root/home/Applications/AI7.app"; ditto "$1" "$root/home/Applications/AI7.app"; }
unset at

# 平常的一次：中间收尾留着放行过的软件，结束时全收走，稿件目录挪开不删。
fresh
end="$(run begin)"
[ "$end" -gt "$(($(date +%s) + 10000))" ] || wrong "占用期应当是 3 小时"
run offer "$ours"
install "$ours"
make "$support/app.ai7.desktop.library"
make "Library/WebKit/app.ai7.desktop.testshell"
quiet "$(run sweep)"
gone "$support/app.ai7.desktop.library"
gone "Library/WebKit/app.ai7.desktop.testshell"
[ -d "$root/home/Applications/AI7.app" ] || wrong "放行过的应当留着"
[ "$(cat "$root"/book-moved/*/字)" = 稿件 ] || wrong "稿件目录应当挪开，不是删掉"
[ "$(run begin)" = "$end" ] || wrong "没到时应当接着用同一次，不延长"
quiet "$(run finish)"
gone "Applications/AI7.app"
[ ! -e "$root/book" ] || wrong "账本应当收走"

# 中断以后没有收尾，过了 3 小时 Owner 装了真的：一样都不删，也不能开始新的一次。
fresh
run begin > /dev/null
run offer "$ours"
make "$support/app.ai7.desktop.library"
make "$support/app.ai7.desktop.preview.library"
make "Library/WebKit/app.ai7.desktop"
at=$(($(date +%s) + 10801))
for how in sweep finish; do says "$(run $how)" "占用期已过，不敢删"; done
if run begin 2> /dev/null; then wrong "有别人的东西，不该开始"; fi
there "$support/app.ai7.desktop.library"
there "$support/app.ai7.desktop.preview.library"
there "Library/WebKit/app.ai7.desktop"
unset at

# 占用期里 Owner 装了预览版，或者换上了另一份正式版：不删。
fresh
run begin > /dev/null
run offer "$ours"
install "$other"
make "$support/app.ai7.desktop.preview.library"
said="$(run finish)"
says "$said" "测试不会在这里放稿件"
says "$said" "不是请 Owner 放行的那一份"
there "$support/app.ai7.desktop.preview.library"
[ -d "$root/home/Applications/AI7.app" ] || wrong "别的一份不能删"

# 目录比占用还早：不删。
fresh
make "$support/app.ai7.desktop.library"
if run begin 2> /dev/null; then wrong "本来就有稿件，不该开始"; fi
mkdir -p "$root/book"
echo "$(($(date +%s) + 2))" > "$root/book/began"
at=$(($(date +%s) + 5))
says "$(run finish)" "占用以前就有，不敢删"
there "$support/app.ai7.desktop.library"
unset at

# 没有账本：什么都不碰，也不管那里有什么。
rm -rf "$root/book"
quiet "$(run sweep)"
there "$support/app.ai7.desktop.library"

rm -rf "$root"
echo "核对了 $checks 处：过期的、占用以前就有的、预览版的稿件、别的一份 AI7 都没有动"
