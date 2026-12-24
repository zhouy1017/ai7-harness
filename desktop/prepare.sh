#!/usr/bin/env bash
# 备齐编译壳要用的两样东西：前端页面（web/dist/）和服务程序（desktop/dist/，按平台带后缀）。
# 新克隆里先跑它，再编译壳。改了前端或服务以后也要重跑。加 --release 就用优化过的服务。
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

profile=debug
flags=()
if [ "${1:-}" = "--release" ]; then
  profile=release
  flags=(--release)
fi

pnpm --dir web install --frozen-lockfile
pnpm --dir web build
target="$(rustc -vV | sed -n 's/^host: //p')"
# 交付的服务把微软 C++ 运行库编进自己里面。新装的 Windows 没有它，服务会打不开。
if [ "$profile" = release ]; then
  case "$target" in *windows-msvc) export RUSTFLAGS="${RUSTFLAGS:-} -C target-feature=+crt-static" ;; esac
fi
cargo build --locked -p ai7-service ${flags[@]+"${flags[@]}"}

suffix=""
case "$target" in *windows*) suffix=".exe" ;; esac
built="${CARGO_TARGET_DIR:-target}/$profile/ai7-service$suffix"

# 不叫 ai7-service：壳编译时会把它复制到同一个输出目录，重名就会互相覆盖。
mkdir -p desktop/dist
cp -f "$built" "desktop/dist/ai7-backend-$target$suffix"
if [ "$profile" = release ] && [ "$(uname -s)" = Darwin ]; then
  # 打包时会按 ai7-backend 这个名字再签一次。先照样签好，几种包里的服务才逐字节相同。
  signed="$(dirname "$built")/signed/ai7-backend"
  mkdir -p "$(dirname "$signed")"
  cp -f "$built" "$signed"
  codesign --force --sign - --options runtime "$signed"
  cp -f "$signed" "desktop/dist/ai7-backend-$target"
fi
echo "备好了：web/dist/ 和 desktop/dist/ai7-backend-$target$suffix"
