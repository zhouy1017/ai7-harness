"""量快慢和内存，和预算比。退出码：0 都在预算内，1 有超出的，2 没量成，64 用法不对。

    bash tools/perf/run.sh --suite r0 [--rounds <几轮>] [--no-build]

窗口里的数字请 tools/desktop-driver 去量，测试机的环境变量照它的写法设（AI7_TESTBED_*、AI7_MAC、
AI7_MAC_DESKTOP）。一轮约 2 分半，默认一轮；定预算或者有一项忽高忽低时，用 --rounds 多量几轮。
服务的数字在这台电脑上直接量，不开窗口，几秒钟。

Mac 要占用桌面，没有约好时间就不量，写明“没有重量”，不影响退出码。
原始数字放在 .runtime/<任务号>/perf/。
"""

import argparse
import ctypes
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

import service

sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
sys.stderr.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[2]
CHECK = "快慢和内存"
BUDGETS = json.loads((Path(__file__).parent / "budgets.json").read_text(encoding="utf-8"))

# 驱动把每本书写成一句话。认不出来就算没量成，不能当成没超。
NUMBER = r"([\d.]+)"
SPREAD = rf"中位 {NUMBER}、95% {NUMBER}、最长 {NUMBER} 毫秒"
SENTENCE = re.compile(
    rf"段 (?P<size>\d+) 字：头一次打开 (?P<first>\d+) 毫秒、再打开 (?P<again>\d+) 毫秒；(?P<page>.*?)"
    rf"按键到画出 {SPREAD}.*?；组字 {SPREAD}.*?；滚轮每帧 {SPREAD}.*?；内存 (?P<memory>\d+) MB"
)


class NotMeasured(Exception):
    pass


def window_numbers(detail):
    """驱动的一轮结果，拆成 {字数: {名字: 数字}}。"""
    books = {}
    for found in SENTENCE.finditer(detail):
        spread = [float(one) for one in found.groups()[4:13]]
        books[int(found["size"])] = {
            "first": int(found["first"]), "again": int(found["again"]), "memory": int(found["memory"]),
            # 驱动接得晚时赶不上看，那几次没有数。
            "shown": [int(one) for one in re.findall(r"稿件 (\d+) 毫秒出来", found["page"])],
            **{f"{kind}_{part}": spread[3 * at + place] for at, kind in enumerate(["key", "pinyin", "frame"])
               for place, part in enumerate(["mid", "p95", "max"])},
        }
    if len(books) != 2:
        raise NotMeasured(f"驱动的结果应当有两本书，认出 {len(books)} 本")
    return books


class Load:
    """这台电脑有多忙。测试机可能就跑在它上面，数字忽高忽低时要看它。"""

    def __init__(self):
        self.before = self.read()

    @staticmethod
    def read():
        if os.name != "nt":
            return None
        idle, kernel, user = (ctypes.c_uint64() for _ in range(3))
        ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
        return idle.value, kernel.value + user.value

    def busy(self):
        if self.before is None:
            return f"负载 {os.getloadavg()[0]:.1f}"
        idle, whole = (now - then for now, then in zip(self.read(), self.before))
        return f"处理器平均用了 {100 * (1 - idle / whole):.0f}%"


def drive(platform, no_build, out):
    """请桌面驱动开窗口量一轮。它的话照样打出来，失败时看得到原因。"""
    command = [shutil.which("bash"), "tools/desktop-driver/run.sh", "--platform", platform, "--suite", "r0", "--group", "layout", "--only", CHECK]
    results = ROOT / ".runtime" / os.environ["AI7_TASK_ID"] / "desktop" / ("Mac" if platform == "mac" else "") / "results.json"
    results.unlink(missing_ok=True)
    load = Load()
    code = subprocess.run(command + ["--no-build"] * no_build, cwd=ROOT).returncode
    if code == 64:
        raise SystemExit(64)
    if not results.exists():
        raise NotMeasured("驱动没有跑起来")
    found = json.loads(results.read_text(encoding="utf-8"))
    one = next((one for one in found if one["name"] == CHECK), None)
    if code or not one or one["result"] != "pass":
        raise NotMeasured("驱动没有量成，原因见上面")
    books = window_numbers(one["detail"])
    out.append({"platform": platform, "busy": load.busy(), "books": books})
    return books


def together(rounds, longest):
    """各轮放在一起：打开和内存每轮一个数，按键等每轮一个数，是那一轮 60 多次的 95%。"""
    lines = []
    sizes = sorted(rounds[0])
    for size, book in zip(sizes, ["short", "long"]):
        for name in ("first", "again", "key_p95", "pinyin_p95", "frame_p95", "memory"):
            lines.append((f"{book}.{name}", [one[size][name] for one in rounds]))
        lines.append((f"{book}.shown", [each for one in rounds for each in one[size]["shown"]]))
        worst = [f"{title} {max(one[size][name] for one in rounds)}" for name, title in [("key_max", "按键"), ("pinyin_max", "组字"), ("frame_max", "滚轮")]]
        longest.append(f"{size} 字：{'、'.join(worst)} 毫秒")
    return lines


def services(out):
    """公版长篇，和两份只差长短的合成稿。"""
    # 打包用的那一份，优化过的。
    target = ROOT / os.environ.get("CARGO_TARGET_DIR", "target")
    program, maker = (target / kind / f"ai7-service{'.exe' if os.name == 'nt' else ''}" for kind in ("release", "debug"))
    for one in (program, maker):
        if not one.exists():
            raise NotMeasured(f"没有 {one.parent.name} 的 {one.name}，去掉 --no-build 再跑")
    folder = ROOT / ".runtime" / os.environ["AI7_TASK_ID"] / "perf"
    books = [ROOT / "SampleBooks/wujingzi-rulin-waishi.docx"]
    for size in (100_000, 1_000_000):
        books.append(folder / f"synthetic-{size}.docx")
        service.synthetic(books[-1], size)
    all_seen = {}
    for book in books:
        paragraphs, characters, seen = service.measure(program, maker, folder / "work", book)
        out.append({"book": book.stem, "paragraphs": paragraphs, "characters": characters, "seen": seen})
        all_seen[characters] = seen
    every = {name: [one for seen in all_seen.values() for one in seen[name]] for name in ("start", "page", "bytes", "save", "ping")}
    every["bytes"] = [one / 1024 for one in every["bytes"]]
    small, large = all_seen[100_000], all_seen[1_000_000]
    growth = {f"{name}_growth": [statistics.median(large[name]) - statistics.median(small[name])] for name in ("start", "save")}
    return [(f"service.{name}", numbers) for name, numbers in (every | growth).items()]


def p95(numbers):
    ordered = sorted(numbers)
    return ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))]


def compare(platform, lines):
    """打出一张表，返回超出预算的几项。拿最差的那一个去比。"""
    over = []
    print(f"\n{BUDGETS[platform]['title']}")
    for name, numbers in lines:
        budget = BUDGETS[platform]["limits"][name]
        if not numbers:
            print(f"[没有数] {budget['name']}：驱动都没赶上看")
            continue
        worst, limit, unit = max(numbers), budget["limit"], budget["unit"]
        mark = "通过" if worst <= limit else "超出"
        # 次数太少时，95% 就是最差的那一个，写出来反而像是另有依据。
        tail = f"、95% {p95(numbers):.1f}" if len(numbers) >= 20 else ""
        print(f"[{mark}] {budget['name']}：中位 {statistics.median(numbers):.1f}{tail}、最差 {worst:.1f}，预算 {limit} {unit}（{len(numbers)} 次）")
        if worst > limit:
            over.append(f"{BUDGETS[platform]['title']} {budget['name']}")
    return over


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--suite", required=True, choices=["r0"])
    parser.add_argument("--rounds", type=int, default=1)
    parser.add_argument("--no-build", action="store_true", help="用上一次编好的包")
    options = parser.parse_args()
    if not os.environ.get("AI7_TASK_ID"):
        print("没有设 AI7_TASK_ID。", file=sys.stderr)
        return 64
    if options.rounds < 1:
        parser.error("--rounds 至少是 1")
    folder = ROOT / ".runtime" / os.environ["AI7_TASK_ID"] / "perf"
    folder.mkdir(parents=True, exist_ok=True)
    began, raw, over, longest = time.time(), [], [], []
    try:
        if not options.no_build:
            # 新克隆里没有页面和服务，驱动自己编会停在这一步。
            subprocess.run([shutil.which("bash"), "desktop/prepare.sh", "--release"], cwd=ROOT, check=True)
            subprocess.run(["cargo", "build", "--locked", "-q", "-p", "ai7-service"], cwd=ROOT, check=True)
        platforms = ["windows"] + ["mac"] * (os.environ.get("AI7_MAC_DESKTOP") == "1")
        for platform in platforms:
            rounds = [drive(platform, options.no_build or number > 0, raw) for number in range(options.rounds)]
            over += compare(platform, together(rounds, longest))
        over += compare("service", services(raw))
    except (NotMeasured, RuntimeError, OSError, subprocess.SubprocessError) as why:
        print(f"没有量成：{why}", file=sys.stderr)
        return 2
    finally:
        (folder / "results.json").write_text(json.dumps(raw, ensure_ascii=False, indent=1), encoding="utf-8")
    print("\n最慢的单次，只记不判：" + "；".join(longest))
    print("量的时候这台电脑：" + "；".join(one["busy"] for one in raw if "busy" in one))
    if "mac" not in platforms:
        print("Mac：这一次没有重量。要占用桌面，约好时间再设 AI7_MAC 和 AI7_MAC_DESKTOP=1。预算出自 docs/0.9/trials/r0-gate.md 列的那几轮。")
    print(f"\n{'超出预算：' + '、'.join(over) if over else '量过的都在预算内'}，用了 {time.time() - began:.0f} 秒")
    return 1 if over else 0


if __name__ == "__main__":
    sys.exit(main())
