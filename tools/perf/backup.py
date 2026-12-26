"""整库备份实测：备份途中保存一次要等多久、一共多久、磁盘多用多少。数字写进 docs/0.9/trials/r2-long-manuscript.md。

    python tools/perf/backup.py [--characters 1000000]

真的服务，不开窗口。稿子是自拟的句子拼的。备份途中一边不停地往书稿里存字，记每次从交出去到收到回执多久；一边每毫秒
去要一次本社库的写锁，看多久要不到。服务还没有接上改书目的操作，所以本社库只能这样量。先要有正式版、开发版的 ai7-service。
"""

import argparse
import os
import shutil
import sqlite3
import statistics
import sys
import threading
import time
import uuid
from pathlib import Path

import service

ROOT = Path(__file__).resolve().parents[2]


def size_of(path):
    """这个目录或文件占多少 MB。边量边有文件出来、没了，没了的不算。"""
    total = 0
    for one in [path] if path.is_file() else path.rglob("*"):
        try:
            total += one.stat().st_size if one.is_file() else 0
        except OSError:
            pass
    return total / 1024 / 1024


class Busy(service.Service):
    """能同时有几个请求在办。"""

    def __init__(self, *args):
        super().__init__(*args)
        self.answers, self.ready = {}, threading.Condition()
        self.reader = threading.Thread(target=self.listen, daemon=True)
        self.reader.start()

    def listen(self):
        try:
            while True:
                message, _ = self.receive()
                if message["type"] == "response":
                    with self.ready:
                        self.answers[message["id"]] = message["outcome"], time.perf_counter()
                        self.ready.notify_all()
        except (RuntimeError, ValueError, OSError):
            pass

    def ask(self, call):
        asked = str(uuid.uuid4())
        self.send({"type": "request", "id": asked, "timeout_ms": 0 if call["mode"] == "act" else 60_000, "call": call})
        return asked

    def wait(self, asked, limit=600):
        with self.ready:
            if not self.ready.wait_for(lambda: asked in self.answers, limit):
                raise RuntimeError("服务一直没有回话")
            outcome, at = self.answers.pop(asked)
        if outcome["status"] not in ("read", "written", "done"):
            raise RuntimeError(f"服务没有做成：{outcome['error']}")
        return outcome, at

    def timed(self, call):
        began = time.perf_counter()
        outcome, at = self.wait(self.ask(call))
        return outcome, (at - began) * 1000

    def read(self, name, params=None):
        return self.wait(self.ask({"mode": "read", "op": {"name": name, "params": params}}))[0]

    def close(self):
        self.process.stdin.close()
        if self.process.wait(30):
            raise RuntimeError("服务没有正常退出")


def write(name, params):
    return {"mode": "write", "op": {"name": name, "params": params}, "write_id": str(uuid.uuid4())}


BOOKS = {"search": None, "filter": {}, "order": "recent", "shelf": "in_use", "after": None}


class Typing:
    """往书稿里存字，一次一个。"""

    def __init__(self, running, summary):
        self.running, self.manuscript = running, summary["manuscript"]
        page = running.read("manuscript.paragraphs", {"manuscript": self.manuscript, "part": "body", "skip": 0})
        self.version, self.first = page["version"], page["data"]["value"]["paragraphs"][0]["id"]

    def save(self):
        change = {"kind": "text", "paragraph": self.first, "start": 0, "end": 0, "text": "字", "before_anchors": False}
        op = {"name": "manuscript.commit_edit", "params": {
            "manuscript": self.manuscript, "base": self.version, "intent": str(uuid.uuid4()), "changes": [change]}}
        outcome, taken = self.running.timed({"mode": "write", "op": op, "write_id": str(uuid.uuid4())})
        self.version = next(one["version"] for one in outcome["receipt"]["changed"] if one["area"] == "text")
        return taken


def longest_wait(library, stop):
    """本社库最久多少毫秒要不到写锁。要到马上放开。"""
    database = sqlite3.connect(library, timeout=0, isolation_level=None)
    longest, since = 0.0, None
    while not stop.is_set():
        try:
            database.execute("BEGIN IMMEDIATE")
            database.execute("ROLLBACK")
            since = None
        except sqlite3.OperationalError:
            since = since or time.perf_counter()
            longest = max(longest, (time.perf_counter() - since) * 1000)
        time.sleep(0.001)
    database.close()
    return longest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--characters", type=int, default=1_000_000)
    options = parser.parse_args()
    if not os.environ.get("AI7_TASK_ID"):
        print("没有设 AI7_TASK_ID。", file=sys.stderr)
        return 64
    sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    folder = ROOT / ".runtime" / os.environ["AI7_TASK_ID"] / "backup"
    shutil.rmtree(folder, ignore_errors=True)
    data = folder / "data"
    data.mkdir(parents=True)
    target = ROOT / os.environ.get("CARGO_TARGET_DIR", "target")
    program, maker = (target / kind / f"ai7-service{'.exe' if os.name == 'nt' else ''}" for kind in ("release", "debug"))
    book = folder / f"synthetic-{options.characters}.docx"
    service.synthetic(book, options.characters)
    making = service.Service(maker, data, book)
    making.usable()
    making.close()

    running = Busy(program, data)
    typing = Typing(running, running.read("library.books", BOOKS)["data"]["value"]["items"][0])
    idle, busy = [typing.save() for _ in range(40)], []
    package = folder / "整库.zip"
    before, most, blocked, stop = size_of(folder), [0.0], [0.0], threading.Event()

    def disk():
        while not stop.wait(0.05):
            most[0] = max(most[0], size_of(folder) - before)

    def library():
        blocked[0] = longest_wait(data / "library.sqlite", stop)

    watching = [threading.Thread(target=one) for one in (disk, library)]
    for one in watching:
        one.start()
    began = time.perf_counter()
    asked = running.ask({"mode": "act", "op": {"name": "backup.write", "params": {
        "scope": {"kind": "library"}, "to": str(package), "back_up_damaged": False}}})
    while asked not in running.answers:
        busy.append(typing.save())
    outcome, ended = running.wait(asked)
    stop.set()
    for one in watching:
        one.join()
    result = outcome["data"]["value"]["result"]
    running.close()

    print(f"一本 {options.characters} 字；库 {size_of(data):.0f} MB，包 {size_of(package):.1f} MB，结果 {result}")
    print(f"  一共 {ended - began:.2f} 秒；途中磁盘最多多用 {most[0]:.0f} MB")
    print(f"  本社库最久 {blocked[0]:.0f} 毫秒写不进去")
    print(f"  存一次字：平时中位 {statistics.median(idle):.1f}、最久 {max(idle):.1f} 毫秒；途中 {len(busy)} 次，中位 {statistics.median(busy):.1f}、最久 {max(busy):.1f} 毫秒")
    shutil.rmtree(folder, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
