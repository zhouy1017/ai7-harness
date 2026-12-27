"""在测试机上跑桌面验证，用退出码说结果：0 全部通过，1 有失败，2 没跑起来，3 没有失败但有要人做的、没能验证的，
64 用法不对。

    bash tools/desktop-driver/run.sh --platform windows|mac --suite r0|r2 [--only <检查名里的几个字>] [--group <组>]
    python tools/desktop-driver/run.py self-test      不连测试机，核对 r2 的清单和合成稿

r2 是长稿、文件、中断，清单在 `suite_r2.py`。Windows 上只用 AI7_TESTBED_MAIN。合成稿跑时现造，传完就删。

测试机的 ssh 名字从环境变量取，不写进仓库：

    AI7_TESTBED_MAIN     桌面 1920×1080
    AI7_TESTBED_RESTART  可以锁屏、注销、重启、装卸软件
    AI7_TESTBED_SMALL    桌面 1024×768

    AI7_MAC              那台 Mac
    AI7_MAC_DESKTOP=1    已经和 Owner 约好时间，可以占用它的桌面。没有设就只跑不占桌面的，其余写“没能验证”

截图和逐项结果放在 .runtime/<任务号>/desktop/。
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import mac
import suite_r2
from remote import Failed, Machine

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[2]
ROLES = {"MAIN": "主", "RESTART": "重启", "SMALL": "小屏"}
BOOKS = ["sample1", "luxun-nahan", "wujingzi-rulin-waishi"]
# 点名才跑：会卸掉那台机器的 WebView2，跑之前要 Owner 留好快照。
ASKED = {"RESTART": ["no-runtime"]}
GROUPS = {"MAIN": ["edit", "ime", "system", "layout"], "RESTART": ["locked", "restarted", "install", "offline"], "SMALL": ["small", "trouble"]}


def build(previews=True):
    """要用的程序和包，编好放进一个目录。`previews` 是装卸软件那几组才要的预览版。"""
    def run(*command, **more):
        subprocess.run([*map(str, command)], cwd=ROOT, check=True, **more)

    bash = shutil.which("bash")
    run("cargo", "build", "--locked", "-p", "ai7-desktop", "--example", "driver", "--example", "faulty_service")
    run("cargo", "build", "--locked", "-p", "ai7-service")
    shutil.rmtree(target() / "packages", ignore_errors=True)
    run(bash, "desktop/package.sh")
    for number in (1, 2) if previews else ():
        run(bash, "desktop/package.sh", "--preview", number, "--without-runtime")


def target():
    return Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target"))


def files():
    return {
        "": [target() / "debug/examples/driver.exe", target() / "debug/examples/faulty_service.exe"],
        "service": target() / "debug/ai7-service.exe",
        "packages": sorted((target() / "packages").iterdir()),
        "books": [ROOT / f"SampleBooks/{name}.docx" for name in BOOKS],
    }


def digest(file):
    with file.open("rb") as opened:
        return hashlib.file_digest(opened, "sha256").hexdigest()


def deploy(machine, extra=()):
    if machine.shell("(Get-ScheduledTask 'ai7-e2e' -ErrorAction SilentlyContinue).State") == "Running":
        raise Failed(f"{machine.role}机上正在跑别的测试（ai7-e2e），等它跑完再来")
    left = machine.clean()
    if left:
        raise Failed(f"{machine.role}机上清不掉上一次的：{left}")
    machine.shell(f"New-Item -ItemType Directory -Force '{machine.dir}/packages','{machine.dir}/books' | Out-Null")
    all_files = files()
    machine.put(all_files[""])
    machine.put([all_files["service"]], "service.exe")
    # 安装包有三百兆，只有装卸软件的那台用得到。
    packages = [one for one in all_files["packages"] if machine.role == ROLES["RESTART"] or "setup" not in one.name]
    machine.put(packages, "packages")
    # 和从网上下载的一样，带上“来自互联网”的标记。
    machine.shell(f"""Get-ChildItem '{machine.dir}/packages' | ForEach-Object {{
  Set-Content -LiteralPath $_.FullName -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3"
  if (-not ((Get-Content -LiteralPath $_.FullName -Stream Zone.Identifier) -contains 'ZoneId=3')) {{ throw '标记没有加上' }}
}}""")
    # 加了标记以后内容不能变，测的就是打出来的那一份。
    there = machine.shell(f"Get-FileHash '{machine.dir}/packages/*' | ForEach-Object {{ $_.Hash.ToLower() }}").split()
    if sorted(there) != sorted(digest(one) for one in packages):
        raise Failed(f"{machine.role}机上的包和打出来的不是同一份")
    machine.put([*all_files["books"], *extra], "books")


def no_one_logged_in(machine):
    """注销以后，驱动应当说输入不了，不能当成做完了。"""
    about = {"item": 6, "name": "没有人登录时拒绝输入"}
    machine.log_off()
    try:
        machine.start(f"{machine.dir}/driver.exe", f'edit --dir "{machine.dir}"')
    except Failed as why:
        if str(why).startswith("无法输入"):
            return {**about, "result": "pass", "detail": str(why)}
        return {**about, "result": "fail", "detail": str(why)}
    return {**about, "result": "fail", "detail": "没有人登录，驱动却照常启动了"}


def on_machine(machine, groups, only, out, keep, extra=()):
    results = []
    try:
        deploy(machine, extra)
        for group in groups:
            here = out / machine.role / group
            shutil.rmtree(here, ignore_errors=True)
            here.parent.mkdir(parents=True, exist_ok=True)
            try:
                if group == "restarted":
                    results.append(no_one_logged_in(machine))
                    machine.restart()
                if group == "offline":
                    machine.cut_off()
                if group == "no-runtime":
                    machine.drop_runtime()
                machine.drive(group, only, suite_r2.MINUTES.get(group, 12))
            except Failed as error:
                results.append({"item": 6, "name": f"{group} 这一组跑完", "result": "fail", "detail": str(error)})
            machine.get("out", here)
            found = here / "results.json"
            if found.exists():
                results += json.loads(found.read_text(encoding="utf-8"))
    except Failed as error:
        results.append({"item": 6, "name": "跑完全部检查", "result": "fail", "detail": str(error)})
    finally:
        if "no-runtime" in groups:
            machine.net_back()
        if not keep and (left := machine.clean()):
            results.append({"item": 6, "name": "收尾", "result": "fail", "detail": f"测试机上还剩：{left}"})
    for one in results:
        one["machine"] = machine.role
    return results


def main():
    if sys.argv[1:] == ["self-test"]:
        self_test()
        return 0
    parser = argparse.ArgumentParser()
    parser.add_argument("--platform", required=True, choices=["windows", "mac"])
    parser.add_argument("--suite", required=True, choices=["r0", "r2"])
    parser.add_argument("--only")
    parser.add_argument("--group")
    parser.add_argument("--no-build", action="store_true", help="用上一次编好的")
    parser.add_argument("--finish", action="store_true", help="只有 Mac：结束这次占用，把测试留下的都收走")
    parser.add_argument("--keep", action="store_true", help="不收尾，留着看")
    options = parser.parse_args()
    task = os.environ.get("AI7_TASK_ID")
    if not task:
        print("没有设 AI7_TASK_ID。", file=sys.stderr)
        return 64
    roles = ["MAIN"] if options.suite == "r2" else list(ROLES)
    names = [f"AI7_TESTBED_{role}" for role in roles] if options.platform == "windows" else ["AI7_MAC"]
    missing = [name for name in names if not os.environ.get(name)]
    if missing:
        print(f"没有给测试机的 ssh 名字，先设好：{'、'.join(missing)}", file=sys.stderr)
        return 64
    begun = time.time()
    run_folder = ROOT / ".runtime" / task
    out = run_folder / "desktop" / ("r2" if options.suite == "r2" else "")
    run_folder.mkdir(parents=True, exist_ok=True)
    # 百万字的合成稿只在跑的时候有，出了这一层就删掉。
    with tempfile.TemporaryDirectory(dir=run_folder) as made:
        extra = suite_r2.make_books(made) if options.suite == "r2" and not options.finish else []
        return run_suite(options, task, roles, extra, out, begun)


def run_suite(options, task, roles, extra, out, begun):
    # r2 里做不了自动的几项也要出现在报告里，点名只跑某一项时除外。
    by_hand = []
    if options.suite == "r2" and not (options.only or options.group or options.finish):
        by_hand = suite_r2.by_hand(options.platform)
    if options.platform == "mac":
        try:
            results, packages = mac.run(options, ROOT, task, BOOKS, extra, out / "Mac")
        except (Failed, subprocess.SubprocessError) as error:
            print(f"没有跑起来：{error}", file=sys.stderr)
            return 2
        # 和 Windows 的分开放，两边可以同时跑。
        lost = suite_r2.not_run("mac", results, options.group, options.only) if options.suite == "r2" and not options.finish else []
        results += [{**one, "machine": "Mac"} for one in lost + by_hand]
        return report(results, packages, out / "Mac", begun)

    if not options.no_build:
        try:
            build(previews=options.suite == "r0")
        except subprocess.CalledProcessError as error:
            print(f"没有编出来：{error}", file=sys.stderr)
            return 2

    home = f"{re.sub(r'[^a-z0-9]', '', task.lower())}-desktop"
    jobs = []
    for role, name in ROLES.items():
        if role not in roles:
            continue
        in_suite = suite_r2.GROUPS["windows"] if options.suite == "r2" else GROUPS[role]
        groups = [one for one in in_suite if options.group in (None, one)]
        groups += [one for one in ASKED.get(role, []) if options.suite == "r0" and options.group == one]
        if groups:
            jobs.append((Machine(name, os.environ[f"AI7_TESTBED_{role}"], home), groups))
    with ThreadPoolExecutor() as pool:
        running = [pool.submit(on_machine, *job, options.only, out, options.keep, extra) for job in jobs]
        results = [one for job in running for one in job.result()]
    packages = [f"{digest(one)} {one.stat().st_size} 字节 {one.name}" for one in files()["packages"]]
    # 驱动没有交回来的，不能从报告里悄悄少掉。
    lost = suite_r2.not_run("windows", results, options.group, options.only) if options.suite == "r2" else []
    results += [{**one, "machine": ROLES["MAIN"]} for one in lost + by_hand]
    return report(results, packages, out, begun)


def report(results, packages, out, begun):
    results.sort(key=lambda one: one["item"])
    marks = {"pass": "通过", "fail": "失败", "unverified": "没能验证"}
    for one in results:
        print(f"[{marks[one['result']]}] {one['item']} {one['name']}（{one['machine']}{'机' if one['machine'] in ROLES.values() else ''}，{one.get('seconds', 0)} 秒）：{one['detail']}")
    print(*packages, sep="\n")
    out.mkdir(parents=True, exist_ok=True)
    (out / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    failed = sum(one["result"] == "fail" for one in results)
    passed = sum(one["result"] == "pass" for one in results)
    print(f"通过 {passed} 项，失败 {failed} 项，没能验证 {len(results) - passed - failed} 项，用了 {time.time() - begun:.0f} 秒")
    return exit_code(results)


def exit_code(results):
    """有失败、要人做和一项都没有，各是各的退出码。"""
    seen = {one["result"] for one in results}
    if "fail" in seen:
        return 1
    if not results:
        return 2
    return 3 if seen != {"pass"} else 0


def self_test():
    for results, code in (([], 2), (["pass"], 0), (["pass", "unverified"], 3), (["unverified"], 3),
                          (["pass", "unverified", "fail"], 1)):
        assert exit_code([{"result": one} for one in results]) == code, results
    # 要人做的几项混在全部通过里，不能说成失败，也不能说成通过。
    by_hand = suite_r2.by_hand("windows")
    assert by_hand and exit_code([{"result": "pass"}, *by_hand]) == 3
    suite_r2.self_test()


if __name__ == "__main__":
    sys.exit(main())
