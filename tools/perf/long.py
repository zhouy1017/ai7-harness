"""长稿实测：整本载入以后，打开多久、按键多快、占多少内存。数字写进 docs/0.9/trials/r2-long-manuscript.md。

    python tools/perf/long.py [--rounds 3] [--only 1000000] [--engine chromium]
    python tools/perf/long.py --memory <进程号> …    只答这些进程一共占多少 MB

真的服务、真的页面、不显示窗口的浏览器，不占桌面。先要有：`bash desktop/prepare.sh`，和正式版、开发版的
ai7-service。稿子是自拟的句子拼的，两种样子：一段三四百字的（和《儒林外史》差不多），一段四五十字的
（对话多的小说，段数多七八倍）。原始数字放在 .runtime/<任务号>/long/。
"""

import argparse
import ctypes
import json
import os
import shutil
import statistics
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SIZES = (100_000, 330_000, 1_000_000)
SHAPES = {"长段": 370, "短段": 45}


def memory_mb(pids):
    """和“任务管理器”“活动监视器”里的“内存”一栏同一个口径，也和桌面驱动的一样。"""
    if os.name != "nt":
        total = 0
        libc = ctypes.CDLL(None)
        for pid in pids:
            # `rusage_info_v0`：16 字节的编号，然后都是 8 字节的数，第八个是 `ri_phys_footprint`。
            info = (ctypes.c_uint64 * 32)()
            if libc.proc_pid_rusage(pid, 0, ctypes.byref(info)) == 0:
                total += info[2 + 7]
        return total / 1024 / 1024

    class Counters(ctypes.Structure):
        _fields_ = [("cb", ctypes.c_uint32), ("faults", ctypes.c_uint32)] + [
            (name, ctypes.c_size_t) for name in (
                "peak_working", "working", "peak_paged", "paged", "peak_nonpaged", "nonpaged", "pagefile",
                "peak_pagefile", "private", "private_working")] + [("shared_commit", ctypes.c_uint64)]

    kernel, total = ctypes.windll.kernel32, 0
    kernel.OpenProcess.restype = ctypes.c_void_p
    for pid in pids:
        process = kernel.OpenProcess(0x1000, False, pid)
        if not process:
            continue
        counters = Counters()
        counters.cb = ctypes.sizeof(counters)
        if kernel.K32GetProcessMemoryInfo(ctypes.c_void_p(process), ctypes.byref(counters), counters.cb):
            total += counters.private_working
        kernel.CloseHandle(ctypes.c_void_p(process))
    return total / 1024 / 1024


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--memory", nargs="+", type=int)
    parser.add_argument("--rounds", type=int, default=1)
    parser.add_argument("--only", type=int, choices=SIZES)
    parser.add_argument("--shape", choices=SHAPES)
    parser.add_argument("--engine", default="chromium", choices=["chromium", "webkit"])
    options = parser.parse_args()
    if options.memory:
        print(round(memory_mb(options.memory)))
        return 0
    if not os.environ.get("AI7_TASK_ID"):
        print("没有设 AI7_TASK_ID。", file=sys.stderr)
        return 64

    import service

    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    folder = ROOT / ".runtime" / os.environ["AI7_TASK_ID"] / "long"
    target = ROOT / os.environ.get("CARGO_TARGET_DIR", "target")
    program, maker = (target / kind / f"ai7-service{'.exe' if os.name == 'nt' else ''}" for kind in ("release", "debug"))
    pnpm = shutil.which("pnpm")
    dist = folder / "dist"
    folder.mkdir(parents=True, exist_ok=True)
    subprocess.run([pnpm, "--dir", "web", "exec", "vite", "build", "--config", "tests/keepalive/long/vite.config.ts",
                    "--outDir", str(dist), "--emptyOutDir", "--logLevel", "error"], cwd=ROOT, check=True)
    for shape, length in SHAPES.items():
        if options.shape not in (None, shape):
            continue
        for size in SIZES:
            if options.only not in (None, size):
                continue
            data = folder / f"{length}-{size}"
            shutil.rmtree(data, ignore_errors=True)
            data.mkdir()
            book = folder / f"synthetic-{length}-{size}.docx"
            service.synthetic(book, size, length)
            seeding = service.Service(maker, data, book)
            seeding.usable()
            seeding.close()
            # 服务说的话另放一处：没做的操作每问一次它就记一行。
            with open(folder / "service.log", "w", encoding="utf-8") as log:
                found = subprocess.run(
                    ["node", "web/tests/keepalive/long/measure.ts", str(program), str(data), str(dist), str(options.rounds), options.engine],
                    cwd=ROOT, stdout=subprocess.PIPE, stderr=log)
            if found.returncode:
                print(f"没有量成，见 {folder / 'service.log'}", file=sys.stderr)
                return 2
            rounds = json.loads(found.stdout)
            (folder / f"{options.engine}-{length}-{size}.json").write_text(json.dumps(rounds, ensure_ascii=False, indent=1), "utf-8")
            shutil.rmtree(data, ignore_errors=True)
            report(shape, rounds)
    return 0


def report(shape, rounds):
    """每项写中位那一轮和最差那一轮。"""
    def two(numbers, digits=0):
        return f"{statistics.median(numbers):.{digits}f} / {max(numbers):.{digits}f}"

    size = rounds[0]["size"]
    print(f"\n{shape}，{size['characters']} 字、{size['paragraphs']} 段，{len(rounds)} 轮（中位 / 最差）")
    print(f"  页面打开到能编辑：头一次 {two([one['first'] for one in rounds])}，再打开 {two([one['again'] for one in rounds])} 毫秒")
    for name, title in (("start", "开头"), ("middle", "中间"), ("end", "末尾")):
        keys = [one["keys"][name] for one in rounds]
        busy = f"；页面忙 {two([one['each']['task'] for one in keys], 1)}（脚本 {two([one['each']['script'] for one in keys], 1)}，排版 {two([one['each']['layout'] for one in keys], 1)}）" if "each" in keys[0] else ""
        print(f"  {title}按键到画出：中位 {two([one['mid'] for one in keys], 1)}，95% {two([one['p95'] for one in keys], 1)}，最长 {two([one['max'] for one in keys], 1)} 毫秒{busy}")
    enters = [one["enter"] for one in rounds]
    if "each" in enters[0]:
        print(f"  回车：页面忙 {two([one['each']['task'] for one in enters], 1)} 毫秒")
    print(f"  滚轮每帧 95%：{two([one['wheel']['p95'] for one in rounds], 1)} 毫秒")
    for name, title in (("opened", "刚打开"), ("settled", "回收以后"), ("typed", "打过字、滚过")):
        if used := [one["memory"][name] for one in rounds if name in one["memory"]]:
            print(f"  内存，{title}：全部 {two([one['all'] for one in used])}，其中页面 {two([one['page'] for one in used])} MB")


if __name__ == "__main__":
    sys.exit(main())
