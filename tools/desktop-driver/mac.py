"""Mac 上的那一半：传代码过去编译、检查包，约好时间以后再占用它的桌面。由 run.py 调用。

那台 Mac 是 Owner 日常用的。只在它的 `~/ai7/` 里放东西；被测的软件在 `~/Library` 里自己建的目录，
由 `mac/booking.sh` 记着账收走，不是这次占用里建的一律不删。
"""

import json
import os
import shutil
import subprocess
import time

import suite_r2
from remote import SSH, Failed

UNSEEN = ["package", "refused"]
# 要 Owner 在场的，做完就可以离开。同一次占用里做过一次就不再做。
WITH_OWNER = ["rehearse", "first-open"]
# 不用人，出了错改好可以反复跑。
ALONE = ["opened", "edit", "ime", "layout", "system", "trouble", "official"]
# 也要 Owner 在场，另外约，只在点名时跑：按锁屏；先重启那台 Mac。
ASKED = ["locked", "restarted"]
MINUTES = 15
BOOKED = "AI7_MAC_DESKTOP"


class Mac:
    def __init__(self, name, source, home):
        self.name = name
        self.source = f"$HOME/ai7/work/{source}"
        self.dir = f"$HOME/ai7/work/{home}"
        # 一次占用桌面的账本：几点开始、放行的是哪一份、Owner 在场时做过的结果。几次运行共用。
        self.book = f"$HOME/ai7/work/{source}-booking"
        self.scripts = f"{self.source}/tools/desktop-driver/mac"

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

    def put(self, files, folder):
        """把这台电脑上现造的文件放进工作目录。"""
        if files:
            to = f"{self.name}:{self.dir.replace('$HOME/', '')}/{folder}/"
            subprocess.run(["scp", "-q", *SSH, *map(str, files), to], stdin=subprocess.DEVNULL, check=True, timeout=600)

    def drive(self, group, only, out):
        """跑驱动的一组，取回结果。ssh 中途断了不要紧，驱动照跑，接着等就是。"""
        more = f'--only "{only}"' if only else ""
        # 跑着的时候不让屏幕睡着。不改系统设置，驱动一退出就失效。
        self.shell(f"""
cd "{self.dir}"
rm -rf out && mkdir out
nohup caffeinate -di ./driver {group} --dir "{self.dir}" {more} > driver.log 2>&1 < /dev/null &
""")
        minutes = suite_r2.MINUTES.get(group, MINUTES)
        until = time.time() + minutes * 60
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
            results.append(failed(f"{group} 这一组跑完", ended or f"{minutes} 分钟还没做完"))
        return results

    def booking(self, what, *more):
        return self.shell(f'bash "{self.scripts}/booking.sh" {what} "{self.book}" ' + " ".join(f'"{one}"' for one in more))

    def check_booking(self):
        """收尾只删自己的：用假目录演一遍。"""
        name = "收尾只删自己的，不碰 Owner 的稿件"
        try:
            said = self.shell(f"""
bash "{self.scripts}/booking_test.sh" "{self.dir}/假的家" "{self.dir}/dmg/AI7.app" "{self.dir}/preview/AI7 预览版.app" """)
        except Failed as why:
            return failed(name, str(why))
        return {"item": 6, "name": name, "result": "pass", "detail": said}

    def take_desk(self):
        """开始占用桌面，或者接着用没到时的那一次。"""
        until = int(self.booking("begin"))
        left = (until - time.time()) / 60
        if left < MINUTES:
            raise Failed(f"这次占用只剩 {left:.0f} 分钟，不够跑一组。先用 --finish 收尾，再重新约")
        self.shell(f'cp "{self.book}/began" "{self.dir}/began"')
        start = f'bash "{self.scripts}/hands.sh" start "{self.dir}" {until}'
        self.shell(start)
        told = False
        for _ in range(200):
            time.sleep(2)
            said = self.shell(f"""echo '{{"do":"ready"}}' | nc -U -w 1 "{self.dir}/hands.sock" || true""")
            if '"ok"' in said:
                if told:
                    # 权限是刚给的，重开一次才样样都认。
                    self.shell(start)
                    time.sleep(2)
                print(f"能输入了。这次占用到 {time.strftime('%H:%M', time.localtime(until))}。", flush=True)
                return
            why = json.loads(said)["no"] if said else ""
            # 开权限要输密码，那一会儿系统不让按键，等输完就好。
            if why and "权限" not in why and "收密码" not in why:
                raise Failed(why)
            if not told:
                print("请 Owner 在弹出的提示里点“打开系统设置”，把“AI7 测试按键”的开关打开。最多等 10 分钟。", flush=True)
                told = True
        raise Failed(why or "无法输入：替驱动按键的程序没有在桌面会话里运行")

    def show_download(self):
        """像刚从网上下载好那样打开正式版的 DMG，后面由 Owner 亲手来。"""
        self.booking("offer", f"{self.dir}/dmg/AI7.app")
        self.shell(f"""
rm -rf "{self.book}/download"
mkdir -p "{self.book}/download"
cp "{self.dir}"/packages/AI7-*-mac-arm64.dmg "{self.book}/download/"
rm -f "{self.book}"/download/*-preview.*
cd "{self.book}/download"
xattr -w com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" *.dmg
open *.dmg""")
        print("请 Owner 把 AI7 拖进“应用程序”，双击打开它，再去“系统设置 → 隐私与安全性”点“仍要打开”。", flush=True)

    def remember(self, group, results):
        self.shell(f'cat > "{self.book}/{group}.json"', data=json.dumps(results).encode())

    def remembered(self, group):
        """这次占用里做过、通过了的结果。没有是空的。"""
        found = self.shell(f'cat "{self.book}/{group}.json" 2>/dev/null || true')
        return json.loads(found) if found else []

    def clean(self, finish=False):
        """收走自己的程序和目录，返回还剩下什么。没有说结束，就留着放行过的 AI7 和不让屏幕睡着的小程序。"""
        if not self.shell(f'[ ! -d "{self.scripts}" ] || echo 在'):
            return ""
        self.shell(f"""
{f'bash "{self.scripts}/hands.sh" stop' if finish else ''}
# 只认从这个目录里跑起来的。
pkill -f "^{self.dir}/" || true
pkill -f "^\\./driver .*--dir {self.dir}" || true
sleep 1
# 只推出自己的 DMG。
hdiutil info | awk -v work="{self.dir}/" -v book="{self.book}/" '
  /^image-path/ {{ ours = index($0, work) || index($0, book) }}
  ours && $1 ~ "^/dev/disk[0-9]+$" {{ print $1; ours = 0 }}' | while read -r disk; do
  hdiutil detach "$disk" > /dev/null || true
done
if mount | grep -q " on {self.dir}/"; then echo "推不出 DMG" >&2; exit 1; fi
rm -rf "{self.dir}"
""", timeout=180)
        return self.booking("finish" if finish else "sweep")


def failed(name, why):
    return {"item": 6, "name": name, "result": "fail", "detail": why}


def run(options, root, task, books, extra, out):
    """返回逐项结果和包的摘要。"""
    source = "".join(letter for letter in task.lower() if letter.isalnum())
    mac = Mac(os.environ["AI7_MAC"], source, f"{source}-desktop")
    if left := mac.clean(options.finish):
        raise Failed(f"Mac 上还有这些，没有动，请人看过再定：\n{left}")
    if options.finish:
        return [{"item": 6, "name": "结束占用", "result": "pass", "detail": "都收走了", "machine": "Mac"}], []
    if not options.no_build:
        mac.send(root)
        mac.build()
    packages = mac.stage(books)
    mac.put(extra, "books")
    # r2 只用测试壳：没有要 Owner 放行的，也没有另外约的几组。
    r2 = options.suite == "r2"
    unseen, with_owner, asked = ([], [], []) if r2 else (UNSEEN[1:], WITH_OWNER, ASKED)
    alone = suite_r2.GROUPS["mac"] if r2 else ALONE

    def wanted(groups):
        return [one for one in groups if options.group in (None, one)]

    results = []
    try:
        # 正式包和预览版是从 DMG 里拿出来的，后面几组要用。
        results += mac.drive("package", options.only, out / "package")
        results.append(mac.check_booking())
        for group in wanted(unseen):
            results += mac.drive(group, options.only, out / group)
        desktop = wanted(with_owner + alone + asked)
        if desktop and os.environ.get(BOOKED) != "1":
            results += [unverified(one, f"没有约好占用桌面的时间。约好以后设 {BOOKED}=1 再跑") for one in desktop]
        elif desktop:
            mac.take_desk()
            on_desk(mac, options, desktop, out, results)
    except Failed as error:
        results.append(failed("跑完全部检查", str(error)))
    finally:
        if not options.keep and (left := mac.clean()):
            results.append(failed("收尾", f"Mac 上还有这些，没有动：{left}"))
    for one in results:
        one["machine"] = "Mac"
    return results, packages


def on_desk(mac, options, desktop, out, results):
    """占着桌面的几组。结果随做随记进 `results`，半路停下也不丢。"""
    def drive(group):
        found = mac.drive(group, options.only, out / group)
        results.extend(found)
        passed = bool(found) and all(one["result"] == "pass" for one in found)
        if passed and not options.only and group in WITH_OWNER + ASKED:
            mac.remember(group, found)
        return passed

    def remembered(group):
        saved = mac.remembered(group)
        results.extend({**one, "detail": f"{one['detail']}（这次占用里先前做过的）"} for one in saved)
        return bool(saved)

    waiting, stuck = False, []
    for group in [one for one in desktop if one in WITH_OWNER]:
        if remembered(group):
            continue
        waiting = True
        if group == "first-open":
            mac.show_download()
        if not drive(group):
            stuck.append(group)
    if stuck:
        raise Failed(f"{'、'.join(stuck)} 没有做成，请 Owner 先别离开")
    if waiting:
        print("Owner 可以离开了。屏幕会一直亮着、不锁，请别碰键盘和鼠标。", flush=True)

    for group in [one for one in desktop if one not in WITH_OWNER]:
        if group in ASKED and options.group != group:
            if not remembered(group):
                results.append(unverified(group, f"要 Owner 在场，另外约：--group {group}"))
            continue
        if group == "locked":
            print("请 Owner 看到 AI7 打开稿件以后按 ⌃⌘Q 锁屏，两分钟内按都算。", flush=True)
        drive(group)


def unverified(group, why):
    return {"item": 6, "name": f"{group} 这一组", "result": "unverified", "detail": why}
