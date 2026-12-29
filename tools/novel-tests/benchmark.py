"""主指挥离线复验。所有输入由明确的准入清单和旧四本样书给出。"""
import ctypes
import io
import json
import os
from pathlib import Path
import statistics
import struct
import subprocess as sp
import sys
import tempfile
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from edition import ROOT, regular, require, trusted

sys.path.insert(0, str(ROOT / "tools"))
from admission.check import SAMPLES

BASELINE = "48239281636accd2a4eaeade84c1ef09671cf445"
FIRST = "c46334c4cd7687389b7870bb1900233dd38a66e8"
TITLES = ("wujingzi-rulin-waishi", "liue-laocan-youji", "luxun-nahan", "luxun-zhaohua-xishi")
METRICS = ("ms old new exact partial wrong pending removed missed_delete ghost outside "
           "incomplete added missed_add blank max_new max_old sources_off groups legacy_wrong right_groups off_groups "
           "legacy_exact legacy_missed_delete legacy_ghost legacy_outside copies inherited_copy").split()


def export_books(folder):
    folder.mkdir()
    w = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    for title in TITLES:
        name, digest = SAMPLES[title]
        path = ROOT / "SampleBooks" / name
        require(regular(path.parent), "旧样书目录不能是链接")
        with ZipFile(io.BytesIO(trusted(path, digest))) as z:
            root = ET.fromstring(z.read("word/document.xml"))
        # 与 T-425 的原始回放相同，段落的顺序和空段也要保留。
        text = "\n".join("".join(x.text or "" for x in p.iter(w + "t")).replace("\n", " ")
                         for p in root.iter(w + "p"))
        (folder / (title + ".txt")).write_bytes(text.encode())


def compile_tools(folder, compare):
    # Cargo 新旧目录布局不同，直接使用本次构建列出的库及其依赖目录。
    lines = sp.check_output(["cargo", "build", "--locked", "--offline", "--release",
                             "-p", "ai7-text", "--message-format=json"], encoding="utf-8")
    locations, libraries = set(), {}
    for event in map(json.loads, lines.splitlines()):
        if event["reason"] != "compiler-artifact":
            continue
        for file in event["filenames"]:
            if file.endswith((".rlib", ".dll", ".dylib", ".so")):
                locations.add(Path(file).parent)
            if file.endswith(".rlib"):
                libraries[event["target"]["name"]] = file
    flags = [v for path in sorted(locations) for v in ("-L", "dependency=" + str(path))]
    rust = ["rustc", "--edition=2024", "-C", "opt-level=3", *flags]
    suffix = ".exe" if os.name == "nt" else ""
    bins = []
    for label in (["base", "first", "current"] if compare else ["current"]):
        lib = libraries["ai7_text"]
        if label != "current":
            revision = BASELINE if label == "base" else FIRST
            source = folder / ("src-" + label)
            # 旧版只取文字包源码，依赖、工具链和测量程序完全共用。
            prefix = "crates/ai7-text/src/"
            buf = sp.check_output(["git", "archive", "--format=zip", revision, "--", prefix])
            with ZipFile(io.BytesIO(buf)) as z:
                for name in z.namelist():
                    if not name.startswith(prefix) or not name.endswith(".rs"):
                        continue
                    path = (source / name).resolve()
                    require(path.is_relative_to(source), "基线源码路径越界")
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(z.read(name))
            lib = str(source / "libai7_text.rlib")
            deps = [x for k in ("aho_corasick", "jieba_rs", "similar")
                    for x in ("--extern", k + "=" + libraries[k])]
            sp.run([*rust, "--crate-name", "ai7_text", "--crate-type", "rlib",
                    *deps, source / prefix / "lib.rs", "-o", lib], check=True)
        if label == "current":
            test = folder / ("answers" + suffix)
            sp.run([*rust, "--test", "--extern", "ai7_text=" + lib,
                    "tools/novel-tests/probe.rs", "-o", test], check=True)
            sp.run([test], check=True)
        output = folder / (label + suffix)
        sp.run([*rust, "-D", "warnings", "--extern", "ai7_text=" + lib,
                "tools/novel-tests/probe.rs", "-o", output], check=True)
        bins.append(output)
    return bins


def read_row(line):
    name, *cols = line.split()
    data = dict(zip(METRICS, map(int, cols), strict=True))
    counts = ("exact", "partial", "wrong", "pending", "removed", "missed_delete", "ghost", "blank")
    require(sum(data[k] for k in counts) == data["old"], "旧段分类不守恒")
    return name, data


def read_links(raw):
    at = 0
    while at < len(raw):
        kind, moved = struct.unpack_from("<BB", raw, at)
        at += 2
        ends = []
        for _ in range(2):
            length = struct.unpack_from("<I", raw, at)[0]
            at += 4
            ends.append(struct.unpack_from(f"<{length}I", raw, at))
            at += 4 * length
        yield kind, moved, *ends


def difference(before, after):
    left, right = set(read_links(before)), set(read_links(after))
    prev, now = sorted(left - right), sorted(right - left)
    require(all(k > 0 for k, _, _, _ in prev + now), "新旧回放未使用同一份答案")
    home = {ids[0]: v for k, flag, ids, v in left if k == 0 and flag in (0, 2)}
    blank = {ids[0] for k, flag, ids, _ in left if k == 0 and flag == 2}
    copied = {v[0]: ids for k, flag, ids, v in left if k == 0 and flag == 1}
    affected = sorted({i for _, _, ids, _ in prev + now for i in ids})
    moved = {j for _, _, _, ids in prev + now for j in ids}
    # 合段还要查变化范围外的来源，不能只看这次改判的旧段。
    sources = {j: [] for j in sorted(moved)}
    for i in sorted(home):
        for j in home[i]:
            if j in sources:
                sources[j].append(i)
    return {"before": prev, "after": now, "truth": {i: home[i] for i in affected},
            "blank": sorted(blank.intersection(affected)), "sources": sources,
            "copies": {j: copied[j] for j in sorted(moved) if j in copied}}


def audit(changes):
    """逐边核对两版的所有差异。候选里原先找对的边不能丢，不能增加错误的自动继承。"""
    from collections import Counter

    def index(rows):
        return {i: (kind, set(js)) for kind, _, ids, js in rows for i in ids}

    def verdict(kind, places, truth):
        if kind == 5:
            if truth and not places & truth:
                return "outside"
            return "pending" if truth <= places else "incomplete"
        if kind == 6:
            return "missed" if truth else "removed"
        if not truth:
            return "ghost"
        if places - truth:
            return "wrong"
        return "exact" if truth == places else "partial"

    edges = dict(recovered=0, lost=0, new_wrong=0, new_incomplete_auto=0, blank=0)
    transitions = Counter()
    for row in changes:
        before, after = index(row["before"]), index(row["after"])
        truth = {int(i): tuple(js) for i, js in row["truth"].items()}
        sources = {int(j): tuple(ids) for j, ids in row["sources"].items()}
        blank = set(row["blank"])
        require(before.keys() == after.keys() == truth.keys(), "新旧差异漏段")
        auto = {(tuple(ids), tuple(js)) for k, _, ids, js in row["before"] if 1 <= k <= 4}
        for k, _, ids, js in row["after"]:
            group = tuple(ids), tuple(js)
            if not 1 <= k <= 4 or group in auto or blank.issuperset(ids):
                continue
            # 正确的一部分也不能独自继承段号。双向完整核对，含首片、首个来源。
            if any(truth[i] != tuple(js) for i in ids) or any(sources[j] != tuple(ids) for j in js):
                edges["new_incomplete_auto"] += 1
        for i, (kind, start) in before.items():
            if i in blank:
                edges["blank"] += 1
                continue
            k, end = after[i]
            actual = set(truth[i])
            a = verdict(kind, start, actual)
            b = verdict(k, end, actual)
            transitions[f"{a}->{b}"] += 1
            edges["recovered"] += len((end - start) & actual)
            edges["lost"] += len((start - end) & actual)
            if k < 5:
                prior = start if kind < 5 else set()
                edges["new_wrong"] += len(end - actual - prior)
    return dict(edges, affected=sum(transitions.values()), transitions=transitions)


def copy_errors(raw):
    """按旧段计，拆到几处仍只算一次。重抄错接和真身已删分开。"""
    links = list(read_links(raw))
    home = {ids[0]: js for k, flag, ids, js in links if k == 0 and flag == 0}
    copied = {js[0]: ids for k, flag, ids, js in links if k == 0 and flag == 1}
    errors = {"deleted": [], "surviving": []}
    for k, _, ids, js in links:
        if 1 <= k <= 4:
            for i in ids:
                if i in home and any(j not in home[i] and i in copied.get(j, ()) for j in js):
                    errors["surviving" if home[i] else "deleted"].append(i)
    return errors


def offers(rows):
    """另存提示的近似。待核组不等于编辑操作数，删稿与 Preview 同一门槛，空段不计。"""
    count = dict.fromkeys(("questions", "cut_only", "neither"), 0)
    wrong = dict(count)
    for row in rows:
        gone = row["removed"] + row["missed_delete"]
        cut = gone >= 10 and gone * 5 >= row["old"] - row["blank"]
        key = "questions" if row["groups"] > 10 else "cut_only" if cut else "neither"
        count[key] += 1
        wrong[key] += row["wrong"] + row["ghost"]
    return {"rounds": count, "wrong": wrong}


def four(folder, bins):
    scores, ledgers = [], []
    for exe in bins:
        directory = folder / (exe.stem + "-links")
        directory.mkdir()
        env = dict(os.environ, PAIR_LEDGER=str(directory))
        output = sp.check_output([exe, "four", "4"], encoding="utf-8", env=env)
        rows = dict(read_row(line) for line in output.splitlines())
        require(set(rows) == set(map(str, range(1200))), "四书回放缺轮次")
        scores.append(rows)
        ledgers.append(directory)
    old, first, current = scores
    changed, incremental = [], []
    copies = {key: {} for key in ("first", "current")}
    for i in range(1200):
        a, b, c = [(d / f"{i}.bin").read_bytes() for d in ledgers]
        trial = {"title": TITLES[i // 300], "seed": i % 300}
        if a != c:
            changed.append({**trial, **difference(a, c)})
        if b != c:
            incremental.append({**trial, **difference(b, c)})
        for key, raw, row in (("first", b, first[str(i)]), ("current", c, current[str(i)])):
            if row["copies"]:
                errors = copy_errors(raw)
                if any(errors.values()):
                    copies[key][i] = errors
    totals = {key: {field: sum(len(row[field]) for row in table.values())
                    for field in ("deleted", "surviving")} for key, table in copies.items()}
    require(totals["first"] == {"deleted": 94, "surviving": 80}, "第一阶段重抄错认数与冻结记录不符")
    summary, second = audit(changed), audit(incremental)
    print(f"四书 1200 轮对旧版，{len(changed)} 轮有逐条差异", summary)
    print(f"四书 1200 轮对第一阶段，{len(incremental)} 轮有逐条差异", second)
    print("四书重抄错认，按原件已删和原件还在的旧段数分别统计", totals)
    for name, scores in (("第一阶段", first), ("本次", current)):
        print("四书" + name, {k: sum(v[k] for v in scores.values()) for k in
                           ("exact", "partial", "wrong", "ghost", "missed_delete",
                            "pending", "groups", "outside", "incomplete")})
    offered = offers(current.values())
    print("四书推荐另存的轮数和其中认错的旧段，按待核组多、仅删稿多、都不推荐分列", offered)
    return {"offers": offered, "baseline": BASELINE, "books": TITLES, "changes": changed, "audit": summary,
            "before": old, "current": current, "first_commit": FIRST, "first": first,
            "incremental": incremental, "second": second, "copy_errors": copies, "copy_totals": totals}


def sample(exe, scenario, seed):
    """独立进程测峰值，计时只含 pair，不含读书、造稿和判分。"""
    with sp.Popen([exe, scenario, str(seed)], stdout=sp.PIPE, encoding="utf-8") as proc:
        if os.name == "nt":
            class Counters(ctypes.Structure):
                _fields_ = [("size", ctypes.c_uint32), ("faults", ctypes.c_uint32),
                            ("peak", ctypes.c_size_t), ("other", ctypes.c_size_t * 7)]
            stats = Counters()
            stats.size = ctypes.sizeof(stats)
            handle = ctypes.c_void_p(int(proc._handle))
            peak = 0
            while True:
                if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(stats), stats.size):
                    peak = max(peak, stats.peak)
                if proc.poll() is not None:
                    break
                try:
                    proc.wait(timeout=0.005)
                except sp.TimeoutExpired:
                    pass
            line = proc.stdout.read()
        else:
            line = proc.stdout.read()
            _, status, usage = os.wait4(proc.pid, 0)
            proc.returncode = os.waitstatus_to_exitcode(status)
            peak = usage.ru_maxrss * (1 if sys.platform == "darwin" else 1024)
        require(proc.returncode == 0 and peak > 0, "测量失败")
    name, row = read_row(line)
    require(name == scenario, "场景不一致")
    return dict(row, bytes=peak, seed=seed)


def performance(exe):
    results = {}
    for scenario in ["ordinary", "clauses", "rotation", "crowded", "swap", "slide"]:
        # 沿用一号种子的三次计时，混合稿另外换 29 种拆并位置和移动次序。
        seeds = [1] * 3 if scenario in {"ordinary", "rotation"} else list(range(1, 31))
        if scenario == "clauses":
            seeds = [1, 1, *seeds]
        rows = [sample(exe, scenario, seed) for seed in seeds]
        results[scenario] = rows
        elapsed = [r["ms"] for r in rows]
        peak = max(r["bytes"] for r in rows)
        print(scenario, len(rows), "median_ms", statistics.median(elapsed),
              "max_ms", max(elapsed), "max_bytes", peak, "min_exact", min(r["exact"] for r in rows),
              "max_pending", max(r["pending"] for r in rows),
              "max_groups", max(r["groups"] for r in rows),
              "max_group", max(max(r["max_old"], r["max_new"]) for r in rows),
              "off_groups", sum(r["off_groups"] for r in rows),
              "missing_destinations", sum(r["incomplete"] for r in rows), flush=True)
        require(max(elapsed) <= (8000 if scenario in {"ordinary", "rotation"} else 5000)
                and peak <= 500_000_000, f"{scenario} 超出时间或内存预算")
        for r in rows:
            require(r["wrong"] == r["ghost"] == r["outside"] == 0,
                    f"{scenario} 种子 {r['seed']} 出现错配或丢了全部真去向")
            require(all(r[k] == 0 for k in ["partial", "missed_delete", "missed_add",
                                           "incomplete", "sources_off", "off_groups"]),
                    f"{scenario} 种子 {r['seed']} 未保留真实对应")
            floor = {"rotation": 100, "ordinary": 99, "clauses": 60}.get(scenario, 75)
            require(100 * r["exact"] >= floor * r["old"], "可直接确认的段数不足")
            require(max(r["max_new"], r["max_old"]) <= 128, "疑问合并范围过大")
    return results


def run(work, level):
    result = work / (level + ".json")
    require(regular(result) and (not result.exists() or
            result.is_file() and result.stat().st_nlink == 1), "结果路径异常")
    with tempfile.TemporaryDirectory(prefix="novel-", dir=work / "data") as temp:
        folder = Path(temp)
        bins = compile_tools(folder, level == "four")
        export_books(folder / "books")
        os.environ["BOOKS"] = str(folder / "books")
        os.environ.pop("PAIR_LEDGER", None)
        if level == "four":
            sp.run([sys.executable, "-B", "-m", "unittest", "discover", "-s", "tools/novel-tests"],
                   check=True)
        data = four(folder, bins) if level == "four" else performance(bins[0])
        result.write_text(json.dumps(data, separators=(",", ":")) + "\n", encoding="utf-8")
        if level == "four":
            require(all(data[stage][k] == 0 for stage in ("audit", "second")
                        for k in ("lost", "new_wrong", "new_incomplete_auto")),
                    "新增错误或不完整的继承，或漏掉原先找到的真实位置，请逐条核实 four.json")
