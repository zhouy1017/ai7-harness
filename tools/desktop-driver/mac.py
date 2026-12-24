"""Mac 上的那一半：传代码过去编译、检查包，约好时间以后再占用它的桌面。由 run.py 调用。

那台 Mac 是 Owner 日常用的。只在它的 `~/ai7/` 里放东西；被测的软件在 `~/Library` 里自己建的目录，
开跑前核对过原来没有，跑完收走。
"""

import json
import os
import shutil
import subprocess
import time

from remote import SSH, Failed

# 编辑拿到的正式版、预览版，和只供测试的壳。
IDENTIFIERS = ["app.ai7.desktop", "app.ai7.desktop.preview", "app.ai7.desktop.testshell"]
UNSEEN = ["package", "refused"]
# 要 Owner 在场的放在两头：先放行，最后锁屏。中间不用人。
DESKTOP = ["first-open", "edit", "ime", "layout", "system", "trouble", "official", "locked"]
# 要先重启那台 Mac，只在点名时跑。
ASKED = ["restarted"]
MINUTES = 15
BOOKED = "AI7_MAC_DESKTOP"

LEFT = f"""
left() {{
  for id in {' '.join(IDENTIFIERS)}; do
    for place in "Application Support/$id" "Application Support/$id.library" "WebKit/$id" "Caches/$id" \\
      "HTTPStorages/$id" "Saved Application State/$id.savedState" "Preferences/$id.plist"; do
      [ -e "$HOME/Library/$place" ] && echo "$HOME/Library/$place"
    done
  done
  [ -e /Applications/AI7.app ] && echo /Applications/AI7.app
  return 0
}}
"""


class Mac:
    def __init__(self, name, source, home):
        self.name = name
        self.source = f"$HOME/ai7/work/{source}"
        self.dir = f"$HOME/ai7/work/{home}"

    def shell(self, script, timeout=120, check=True, data=None):
        """执行一段 bash，返回它写出来的字。`data` 给了就从标准输入送过去。"""
        head = "set -euo pipefail\nsource ~/ai7/env.sh\nexport CI=true CARGO_BUILD_JOBS=6\n"
        script = head + script
        # 有东西要送的，脚本就放在命令里。
        command = ["ssh", *SSH, self.name, script if data else "bash -s"]
        done = subprocess.run(command, input=data or script.encode(), capture_output=True, timeout=timeout)
        said = done.stdout.decode("utf-8", "replace").strip()
        if check and done.returncode:
            raise Failed(f"Mac 上的命令没成：{(done.stderr.decode('utf-8', 'replace').strip() or said)[-1500:]}")
        return said

    def send(self, root):
        """把这份代码送过去。只改动有变化的文件，编过的不用重来。"""
        # 改了还没提交的也带上。只造一个提交对象，不动工作区，也不动 stash 列表。
        git = lambda *what: subprocess.run(["git", *what], cwd=root, check=True, capture_output=True).stdout
        if new := git("ls-files", "--others", "--exclude-standard").decode().strip():
            raise Failed(f"有新文件还没有 git add，传不过去：{new}")
        which = git("stash", "create").decode().strip() or "HEAD"
        packed = git("-c", "core.autocrlf=false", "archive", "--format=tar", which)
        self.shell(f"""
rm -rf "{self.source}.new" && mkdir -p "{self.source}.new" "{self.source}"
tar xf - -C "{self.source}.new"
rsync -rlpc --delete --exclude=/target --exclude=/.runtime --exclude=/web/node_modules --exclude=/web/dist \\
  --exclude=/desktop/dist --exclude=/desktop/gen "{self.source}.new/" "{self.source}/"
rm -rf "{self.source}.new"
""", timeout=600, data=packed)

    def build(self):
        # 三种包都要重编壳，排着队来。
        self.shell(f"""
cd "{self.source}"
rm -rf target/packages
{{
  bash desktop/package.sh
  bash desktop/package.sh --preview 1
  bash desktop/package.sh --test-shell
  cargo build --locked -p ai7-desktop --example driver --example faulty_service
  cargo build --locked -p ai7-service
  bash tools/desktop-driver/mac/hands.sh build
}} >&2
""", timeout=3600)

    def stage(self, books):
        """要用的程序和包放进一个目录，每次都从空的开始。"""
        self.shell(f"""
rm -rf "{self.dir}"
mkdir -p "{self.dir}/out" "{self.dir}/books"
cd "{self.source}"
cp target/debug/examples/driver target/debug/examples/faulty_service "{self.dir}/"
cp target/debug/ai7-service "{self.dir}/service"
ln -s "$HOME/ai7/hands/AI7 测试按键.app/Contents/MacOS/hands" "{self.dir}/hands"
cp -Rp target/packages "{self.dir}/packages"
for book in {' '.join(books)}; do cp "SampleBooks/$book.docx" "{self.dir}/books/"; done
""", timeout=300)
        return self.shell(f"""
cd "{self.dir}/packages"
for one in *.dmg; do echo "$(shasum -a 256 "$one" | cut -d' ' -f1) $(stat -f %z "$one") 字节 $one"; done""").splitlines()

    def drive(self, group, only, out):
        """跑驱动的一组，取回结果。ssh 中途断了不要紧，驱动照跑，接着等就是。"""
        more = f'--only "{only}"' if only else ""
        # 跑着的时候不让屏幕睡着。不改系统设置，驱动一退出就失效。
        self.shell(f"""
cd "{self.dir}"
rm -rf out && mkdir out
nohup caffeinate -di ./driver {group} --dir "{self.dir}" {more} > driver.log 2>&1 < /dev/null &
""")
        until = time.time() + MINUTES * 60
        ended = ""
        while time.time() < until and not ended:
            try:
                ended = self.shell(f"""
cd "{self.dir}/out"
for _ in $(seq 50); do
  if [ -e done ]; then echo done; exit; fi
  if [ -e panic.txt ]; then cat panic.txt; exit; fi
  sleep 0.5
done""", timeout=60)
            except (Failed, subprocess.TimeoutExpired):
                time.sleep(3)
        shutil.rmtree(out, ignore_errors=True)
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["scp", "-rq", *SSH, f"{self.name}:{self.dir.replace('$HOME/', '')}/out", str(out)],
                       stdin=subprocess.DEVNULL, check=True, timeout=300)
        found = out / "results.json"
        results = json.loads(found.read_text(encoding="utf-8")) if found.exists() else []
        if ended != "done":
            results.append(failed(f"{group} 这一组跑完", ended or f"{MINUTES} 分钟还没做完"))
        return results

    def take_desk(self):
        """开始占用桌面。原来就有 AI7 的话不敢动它。"""
        if had := self.shell(LEFT + "left"):
            raise Failed(f"这台 Mac 上本来就有这些，不敢动：{had}")
        # 从这里起，这些地方出现的都是自己的，断在半路下次也敢收。
        self.shell(f'touch "{self.dir}/mine"; bash "{self.source}/tools/desktop-driver/mac/hands.sh" start "{self.dir}"')
        print("请在弹出的提示里点“打开系统设置”，把“AI7 测试按键”的开关打开。最多等 10 分钟。", flush=True)
        said = ""
        for _ in range(200):
            said = self.shell(f"""echo '{{"do":"ready"}}' | nc -U -w 1 "{self.dir}/hands.sock" || true""")
            if '"ok"' in said:
                return
            time.sleep(2)
        raise Failed(json.loads(said)["no"] if said else "无法输入：替驱动按键的程序没有在桌面会话里运行")

    def show_download(self):
        """像刚从网上下载好那样打开正式版的 DMG，后面由 Owner 亲手来。"""
        self.shell(f"""
mkdir -p "{self.dir}/download"
cp "{self.dir}"/packages/AI7-*-mac-arm64.dmg "{self.dir}/download/"
rm -f "{self.dir}"/download/*-preview.*
cd "{self.dir}/download"
xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" *.dmg
open *.dmg""")
        print("请把 AI7 拖进“应用程序”，打开它，再去“系统设置 → 隐私与安全性”点“仍要打开”。", flush=True)

    def clean(self):
        """收走自己的程序和目录，返回还剩下什么。"""
        return self.shell(LEFT + f"""
[ -d "{self.dir}" ] || exit 0
if [ -e "{self.dir}/mine" ]; then
  bash "{self.source}/tools/desktop-driver/mac/hands.sh" stop 2>&1 || true
fi
# 只认从这个目录里跑起来的。
pkill -f "^{self.dir}/" || true
pkill -f "^\\./driver .*--dir {self.dir}" || true
sleep 1
for place in "/Volumes/AI7" "{self.dir}/disk"; do
  if hdiutil info | grep -q "{self.dir}/.*dmg" && mount | grep -q " on $place "; then hdiutil detach "$place" >/dev/null || true; fi
done
if [ -e "{self.dir}/mine" ]; then
  pkill -f '^/Applications/AI7.app/' || true
  sleep 1
  left | while IFS= read -r one; do rm -rf "$one" 2>/dev/null || true; done
  left
fi
if mount | grep -q " on {self.dir}/"; then echo "还挂着 DMG"; exit; fi
rm -rf "{self.dir}"
""", timeout=180)


def failed(name, why):
    return {"item": 6, "name": name, "result": "fail", "detail": why}


def run(options, root, task, books):
    """返回逐项结果和包的摘要。"""
    source = "".join(letter for letter in task.lower() if letter.isalnum())
    mac = Mac(os.environ["AI7_MAC"], source, f"{source}-desktop")
    out = root / ".runtime" / task / "desktop" / "Mac"
    wanted = [one for one in UNSEEN + DESKTOP if options.group in (None, one)]
    if options.group in ASKED:
        wanted = [options.group]
    if left := mac.clean():
        raise Failed(f"Mac 上清不掉上一次的：{left}")
    if not options.no_build:
        mac.send(root)
        mac.build()
    packages = mac.stage(books)

    results = []
    try:
        # 正式包和预览版是从 DMG 里拿出来的，后面几组要用。
        for group in ["package", *(one for one in wanted if one in UNSEEN and one != "package")]:
            results += mac.drive(group, options.only, out / group)
        desktop = [one for one in wanted if one not in UNSEEN]
        if desktop and os.environ.get(BOOKED) != "1":
            results += [
                {"item": 6, "name": f"{one} 这一组", "result": "unverified",
                 "detail": f"没有约好占用桌面的时间。约好以后设 {BOOKED}=1 再跑"} for one in desktop
            ]
            desktop = []
        if desktop:
            mac.take_desk()
        for group in desktop:
            if group == "first-open":
                mac.show_download()
            if group == "locked":
                print("看到 AI7 打开稿件以后，请按 ⌃⌘Q 锁屏。提示出现后两分钟内按都算。", flush=True)
            results += mac.drive(group, options.only, out / group)
    except Failed as error:
        results.append(failed("跑完全部检查", str(error)))
    finally:
        if not options.keep and (left := mac.clean()):
            results.append(failed("收尾", f"Mac 上还剩：{left}"))
    for one in results:
        one["machine"] = "Mac"
    return results, packages
