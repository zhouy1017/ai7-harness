"""预算数字只写在 budgets.json 一处，工具都从那里读。这里读它，并和 docs/0.9/srs/quality.md 对。

quality.md 是给人看的那一份，工具不改它；两边对不上，自检报出来。
"""

import copy
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
QUALITY = HERE.parents[1] / "docs/0.9/srs/quality.md"
BUDGETS = json.loads((HERE / "budgets.json").read_text(encoding="utf-8"))
BOOKS = ("short", "long")
NUMBER = r"([\d.]+)"

# quality.md 预算表的一行对 budgets.json 的哪几项，和换算到它那个单位要乘多少。
ROWS = {
    "从启动到能编辑": (("first", "again"), 1000),
    "页面打开到稿件出来": (("shown",), 1000),
    "按键到画出": (("key_p95",), 1),
    "组字到画出": (("pinyin_p95",), 1),
    "滚轮每帧": (("frame_p95",), 1),
    "整组进程的内存": (("memory",), 1),
}
# 服务的几项写在一段话里。
SERVICE = {
    "start": rf"启动到读得出稿件清单 {NUMBER} 毫秒",
    "page": rf"读一页正文 {NUMBER} 毫秒",
    "bytes": rf"不超过 {NUMBER} KB",
    "save": rf"保存一个字 {NUMBER} 毫秒",
    "ping": rf"心跳 {NUMBER} 毫秒",
    "start_growth": rf"启动最多多用 {NUMBER} 毫秒",
    "save_growth": rf"保存最多多用 {NUMBER} 毫秒",
}


def limit(platform, name, budgets=BUDGETS):
    return budgets[platform]["limits"][name]["limit"]


def mismatches(budgets=BUDGETS, text=None):
    """两边对不上的几处。quality.md 里认不出来的也算，不能当成对上了。"""
    text = QUALITY.read_text(encoding="utf-8") if text is None else text
    found = []

    def held(platform, name, said):
        ours = budgets[platform]["limits"].get(name, {}).get("limit")
        if ours != said:
            found.append(f"{platform} 的 {name}：budgets.json 是 {ours}，quality.md 是 {said:g}")

    # 预算表只认这一节里的：别处也有提到同一样东西的表。
    table = re.search(r"^### R0 定下的预算.*?(?=^##)", text, re.M | re.S)
    for row, (names, scale) in ROWS.items():
        line = table and re.search(rf"^\| {row}[^|]*\|([^|]*)\|([^|]*)\|", table[0], re.M)
        cells = [re.findall(NUMBER, cell) for cell in line.groups()] if line else []
        if len(cells) != 2 or any(len(cell) != len(names) for cell in cells):
            found.append(f"quality.md 的预算表里认不出“{row}”")
            continue
        for platform, cell in zip(("windows", "mac"), cells):
            for name, said in zip(names, cell):
                for book in BOOKS:
                    held(platform, f"{book}.{name}", float(said) * scale)
    for name, wording in SERVICE.items():
        if said := re.search(wording, text):
            held("service", f"service.{name}", float(said[1]))
        else:
            found.append(f"quality.md 里认不出服务的 {name}")
    if said := re.search(rf"100 万字比 10 万字最多多用 {NUMBER} 秒", text):
        for platform in ("windows", "mac"):
            held(platform, "long.shown_growth", float(said[1]) * 1000)
    else:
        found.append("quality.md 里认不出 100 万字比 10 万字最多多用几秒")
    # 100 万字又全是短段的单列，只有 Windows 另定过，Mac 照预算表的那一行。
    if said := re.search(rf"100 万字又全是短段（[^）]*）的稿子单列：Windows 按键 {NUMBER} 毫秒", text):
        held("windows", "million_short.key_p95", float(said[1]))
    else:
        found.append("quality.md 里认不出 100 万字短段稿的按键")
    return found


def self_test():
    assert not (wrong := mismatches()), "预算对不上：" + "；".join(wrong)
    text = QUALITY.read_text(encoding="utf-8")
    for platform, name in (("windows", "long.first"), ("mac", "long.key_p95"), ("service", "service.save"),
                           ("mac", "long.shown_growth"), ("windows", "million_short.key_p95")):
        changed = copy.deepcopy(BUDGETS)
        changed[platform]["limits"][name]["limit"] += 1
        assert any(name in one for one in mismatches(changed, text)), f"{platform} 的 {name} 改了，应当报出来"
    for old, new in (("| 3 秒 / 2.5 秒 |", "| 4 秒 / 2.5 秒 |"), ("最多多用 0.3 秒", "最多多用 0.4 秒"),
                     ("| 按键到画出", "| 按键的事"), ("Windows 按键 25 毫秒", "Windows 按键 26 毫秒"),
                     ("的稿子单列：Windows", "的稿子：Windows")):
        assert old in text and mismatches(BUDGETS, text.replace(old, new)), f"quality.md 的“{old}”改了，应当报出来"
