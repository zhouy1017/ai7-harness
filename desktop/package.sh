#!/usr/bin/env bash
# 打出这台电脑能打的包，放进 target/packages/：Windows 上是安装包和便携 ZIP，Mac 上是 DMG。
#
#   bash desktop/package.sh              正式版
#   bash desktop/package.sh --preview 3  预览版 0.9.0-preview.3，和正式版各装各的、各放各的稿件
#   bash desktop/package.sh --test-shell 只有 Mac：带着驱动的测试壳，只供自动测试，不能交付
#
# Windows 上后面再加 --without-runtime，安装包就不带 WebView2 运行库。只供自动测试省时间，不能交付。
#
# 要先装好 tauri-cli。Windows 上第一次打包会下载 NSIS 和 WebView2 离线安装程序，Mac 上什么都不下载。
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
py=""
for c in python3 python; do "$c" -c "" >/dev/null 2>&1 && { py="$c"; break; }; done
[ -n "$py" ] || { echo "找不到可用的 Python 3" >&2; exit 2; }

version="$(sed -n 's/^version = "\(.*\)"$/\1/p' "$root/Cargo.toml" | head -1)"
name="AI7"
config=()
if [ "${1:-}" = "--preview" ]; then
  [[ "${2:-}" =~ ^[1-9][0-9]*$ ]] || { echo "用法：desktop/package.sh [--preview <序号>]" >&2; exit 64; }
  version="$version-preview.$2"
  name="AI7-Preview"
  config=(--config tauri.preview.conf.json --config "{\"version\":\"$version\"}")
fi

if [ "$(uname -s)" = "Darwin" ]; then
  # 不让打包工具控制访达去摆窗口。
  export CI=true
  target="${CARGO_TARGET_DIR:-$root/target}"
  bash "$root/desktop/prepare.sh" --release
  cd "$root/desktop"
  mkdir -p "$target/packages"
  if [ "${1:-}" = "--test-shell" ]; then
    # 编在另一个目录里，驱动不会混进正式包。
    cargo tauri build --ci --bundles app --features test-shell --config tauri.test-shell.conf.json \
      -- --locked --target-dir "$target/test-shell"
    rm -rf "$target/packages/AI7 测试壳.app"
    cp -Rp "$target/test-shell/release/bundle/macos/AI7 测试壳.app" "$target/packages/"
  else
    cargo tauri build --ci --bundles dmg ${config[@]+"${config[@]}"} -- --locked
    cp -f "$target"/release/bundle/dmg/*.dmg "$target/packages/AI7-$version-mac-arm64.dmg"
    cd "$target/packages"
    shasum -a 256 "AI7-$version-mac-arm64.dmg"
  fi
  exit
fi

if [ "${!#}" = "--without-runtime" ]; then
  config+=(--config '{"bundle":{"windows":{"webviewInstallMode":{"type":"skip","silent":null}}}}')
fi

bash "$root/desktop/prepare.sh" --release
target="${CARGO_TARGET_DIR:-$root/target}"
bundled="$target/release/bundle/nsis"
rm -rf "$bundled"
cd "$root/desktop"
cargo tauri build --ci --bundles nsis ${config[@]+"${config[@]}"} -- --locked

mkdir -p "$target/packages"
cp -f "$bundled"/*-setup.exe "$target/packages/AI7-$version-win-x64-setup.exe"
"$py" - "$target/packages/AI7-$version-win-x64-portable.zip" "$target/release" "$name" windows/portable.txt ../assets/fonts <<'PY'
import sys
import zipfile
from pathlib import Path

package, built, name, note, fonts = sys.argv[1:]
with zipfile.ZipFile(package, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    z.write(Path(built, f"{name}.exe"), f"{name}/{name}.exe")
    z.write(Path(built, "ai7-backend.exe"), f"{name}/ai7-backend.exe")
    for font in ("Sans", "Serif"):
        z.write(Path(fonts, f"OFL-{font}.txt"), f"{name}/licenses/Noto{font}SC-OFL.txt")
    # 记事本要认得出是 UTF-8，换行也要是 Windows 的。
    text = Path(note).read_text(encoding="utf-8").replace("AI7.exe", f"{name}.exe")
    z.writestr(f"{name}/portable.txt", text.replace("\n", "\r\n").encode("utf-8-sig"))
PY
cd "$target/packages"
sha256sum "AI7-$version-win-x64-setup.exe" "AI7-$version-win-x64-portable.zip"
