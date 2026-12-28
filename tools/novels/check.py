"""离线复验实书改稿。只报编号与计数，不打印原文。"""
from collections import Counter
import json
from zipfile import ZipFile

from edition import BASE, FIXTURES, require, units, verify_files
from mutate import KINDS, body, answers, mutate


def replace(s, span, old, new):
    """区间是 UTF-16 码元。截断代理对、负数或越界都不是有效引文。"""
    a, b = span
    data = s.encode("utf-16-le")
    require(type(a) is int and type(b) is int and 0 <= a <= b <= len(data) // 2,
            "区间越界")
    left = data[:2*a].decode("utf-16-le")
    right = data[2*b:].decode("utf-16-le")
    require(data[2*a:2*b].decode("utf-16-le") == old, "区间与引文不符")
    return left + new + right


def read_version(book, variant):
    folder = FIXTURES / book
    with ZipFile(folder / f"{variant}.zip") as z:
        require(z.namelist() == ["text.txt"] and z.getinfo("text.txt").file_size < 4_000_000,
                "改稿压缩包成员异常")
        text = z.read("text.txt")
    key = (folder / f"{variant}.jsonl").read_bytes()
    return text, key


def check_version(book, info, original, variant, text, key):
    lines = text.decode().splitlines()
    rows = [json.loads(r) for r in key.splitlines()]
    require(rows and len(lines) == len(original) and body(lines) == text, "段数或行尾不符")
    offsets = [0]
    for p in original:
        offsets.append(offsets[-1] + units(p))
    # 每个版本每段至多一处。分别按前后两套坐标执行，再核整本，包括未标处。
    before, after = original.copy(), lines.copy()
    seen = set()
    starts = []
    for r in rows:
        n, old, new = r["para"], r["old"], r["new"]
        require(type(n) is int and 0 <= n < len(lines) and n not in seen and old != new,
                "段号、重叠或空改动")
        seen.add(n)
        require(r["id"] == f"{book}-{variant}-{n}" and r["base"] == book
                and r["version"] == variant and r["set"] == info["set"]
                and r["cat"] in KINDS and r["expect"], "错书、错版、混集或缺少依据")
        before[n] = replace(original[n], r["range"], old, new)
        after[n] = replace(lines[n], r["variant_range"], new, old)
        starts.append(offsets[n] + r["range"][0])
        require(bool(r["evidence"]) == (r["cat"] == "人名异写"), "人名依据缺失或多余")
        for e in r["evidence"]:
            j = e["para"]
            require(0 <= j < len(lines) and j != n and original[j] == lines[j]
                    and e["quote"] == old, "人名依据必须在另一段未修改正文")
            replace(lines[j], e["range"], old, old)
    require(before == lines and after == original, "全文存在答案外改动")
    # 同时核对原版和改稿中的任意一万字窗口，忽略段分隔符。
    for version in (original, lines):
        start = 0
        indices = []
        at = {r["para"]: r["range" if version is original else "variant_range"][0] for r in rows}
        for n, line in enumerate(version):
            if n in at:
                indices.append(start + len(line.encode("utf-16-le")[:2*at[n]].decode("utf-16-le")))
            start += len(line)
        require(all(b - a >= 10000 for a, b in zip(indices, indices[3:])), "植错过密")
    require(starts == sorted(starts), "答案顺序不符")
    return rows


def main():
    books = verify_files()
    require(Counter(b["set"] for b in books.values()) == {"dev": 6, "holdout": 4}, "分集错误")
    counts = {key: Counter() for key in ("dev", "holdout")}
    for book, info in books.items():
        raw = (BASE / f"{book}.txt").read_bytes()
        original = raw.decode().splitlines()
        require(body(original) == raw and len(original) == info["paragraphs"]
                and sum(map(len, original)) == info["characters"], f"{book} 原版统计不符")
        previous = set()
        for i, variant in enumerate(("v1", "v2")):
            text, key = read_version(book, variant)
            rows = check_version(book, info, original, variant, text, key)
            current = {(r["para"], r["range"][0]) for r in rows}
            require(not previous & current, f"{book} 两版在同处植错")
            previous.update(current)
            regenerated, regenerated_key = mutate(book, info, original, i)
            require(body(regenerated) == text and answers(regenerated_key) == key,
                    f"{book} {variant} 改稿或答案无法复现")
            counts[info["set"]].update(r["cat"] for r in rows)
    for part, results in counts.items():
        print(part, sum(results.values()), dict(results))
    print(f"已逐字核对 {len(books)} 本底稿、{2*len(books)} 份完整改稿及其答案")


if __name__ == "__main__":
    main()
