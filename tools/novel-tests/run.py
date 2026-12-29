"""公版小说回放入口，日常仅抽查开发集，大规模对照由主指挥单独运行。"""
import argparse
from contextlib import contextmanager, nullcontext
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/novels"))
from edition import BASE, FIXTURES, SOURCES, load_books, regular, require, trusted, verify_files

TASK = os.environ.get("AI7_TASK_ID", "T-446")
require(TASK in {"T-446", "T-450", "T-451", "T-452"}, "请指定公版小说验收任务号")
WORK = ROOT / ".runtime" / TASK


def development_files():
    """第二阶段不打开留出书和改稿。仍核两份固定清单、目录和开发集的每个文件。"""
    books = load_books()
    require({p.name for p in BASE.iterdir()} == {"catalog.json"} | {b + ".txt" for b in books},
            "底稿目录多件或缺件")
    for folder in (FIXTURES.parent.parent, FIXTURES.parent, FIXTURES):
        require(regular(folder) and folder.is_dir(), "改稿目录缺失或为链接")
    entries = json.loads(trusted(FIXTURES / "sources.json", SOURCES))["files"]
    require({p.name for p in FIXTURES.iterdir()} == {"sources.json"} | set(books),
            "改稿目录多件或缺件")
    for book, meta in books.items():
        folder = FIXTURES / book
        require(regular(folder) and folder.is_dir(), "改稿目录缺失或为链接")
        require({p.name for p in folder.iterdir()} == {"v1.zip", "v2.zip", "v1.jsonl", "v2.jsonl"},
                "改稿文件多件或缺件")
        if meta["set"] == "dev":
            trusted(BASE / (book + ".txt"), meta["sha256"])
    for file in entries:
        if books[file["path"].split("/")[0]]["set"] == "dev":
            trusted(FIXTURES / file["path"], file["sha256"])
    return books


def prepare():
    os.chdir(ROOT)
    sys.dont_write_bytecode = True
    os.environ["CARGO_NET_OFFLINE"] = "true"
    os.environ["AI7_TASK_ID"] = TASK
    os.environ.setdefault("CARGO_BUILD_JOBS", "4")
    require(regular(WORK.parent) and regular(WORK), "任务目录不能是链接")
    for subdir in ["data", "tmp"]:
        folder = WORK / subdir
        require(regular(folder), "运行目录不能是链接")
        folder.mkdir(parents=True, exist_ok=True)
    os.environ["AI7_DATA_DIR"] = str(WORK / "data")
    for key in ["TMP", "TMPDIR", "TEMP"]:
        os.environ[key] = str(WORK / "tmp")
    return verify_files() if TASK == "T-446" else development_files()


def clean_version():
    require(not subprocess.check_output(["git","status","--porcelain","--untracked-files=all"]),
            "留出验收须使用已提交的干净工作区")
    return subprocess.check_output(["git","rev-parse","HEAD"], encoding="ascii").strip()


@contextmanager
def register_holdout(books):
    """仅本次调用有效，登记时间、版本及清单，失败也保留登记。"""
    from datetime import datetime, timezone
    path = WORK / "holdout.jsonl"
    require(regular(path) and (not path.exists() or path.is_file() and path.stat().st_nlink == 1),
            "留出记录路径异常")
    revision = clean_version()
    at = datetime.now(timezone.utc).isoformat()
    row = json.dumps({"at": at, "commit": revision, "versions": sorted(versions(books, "holdout"))})
    active = WORK / "tmp/active-view.json"
    with active.open("x", encoding="utf-8") as current:
        current.write(row)
    try:
        with path.open("a", encoding="utf-8", newline="\n") as out:
            out.write(row + "\n")
        os.environ["AI7_NOVEL_VIEW"] = at
        os.environ["AI7_NOVEL_COMMIT"] = revision
        yield
        require(clean_version() == revision, "验收中版本发生变化")
    finally:
        os.environ.pop("AI7_NOVEL_VIEW", None)
        os.environ.pop("AI7_NOVEL_COMMIT", None)
        active.unlink()


def versions(books, group):
    return {f"{k}-{v}" for k, book in books.items() if book["set"] == group
            for v in ("v1", "v2")}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("level", choices=["daily", "algorithm", "four", "performance"])
    parser.add_argument("--holdout", action="store_true", help="算法定案后看留出集，自动登记")
    args = parser.parse_args()
    if args.holdout and args.level != "algorithm":
        parser.error("仅 algorithm 支持 --holdout")
    if args.holdout and TASK != "T-446":
        parser.error("第二阶段不使用第一阶段的留出集")
    books = prepare()
    if args.level in {"performance", "four"}:
        from benchmark import run
        return run(WORK, args.level)
    suite = "holdout" if args.holdout else "dev" if args.level == "algorithm" else "daily"
    expected = versions(books, "holdout" if args.holdout else "dev")
    with register_holdout(books) if args.holdout else nullcontext():
        check_suite(suite, expected)


def check_suite(suite, expected):
    os.environ["AI7_NOVEL_SUITE"] = suite
    # 每次只跑明确列出的模块。日常检查保留反例和真挪动对照。
    cmd = ["cargo", "test", "--locked", "-p", "ai7-tests", "--test", "fast", "--",
           "text::identity::", "returned_calc::identity::", "text::reflow::", "text::novels::",
           "returned_calc::novels::", "--nocapture"]
    columns = {
        "paragraphs": ["marks"],
        "structure": ["structural_groups", "seams"],
        "breaks": ["locate_ms", "all_seams", "break_groups"],
        "copies": ["copy_confirmed", "copy_pending"],
        "rivals": ["rival_rows", "rival_groups"],
        "returned": [],
        "chapters": ["explicit_chapters"],
        "handling": ["held", "relocate", "gone", "response_windows"],
    }
    # 第二阶段只在公版开发集上比较。保留第一阶段各栏原有单位和分母。
    reviews = {}
    if suite != "holdout":
        cmd.insert(-1, "returned_calc::preview::novels::")
        columns.update({
            "ordinary": ["questions", "operations", "remaining", "reused", "unreviewed",
                         "recommended", "return_wrong", "return_missing"],
            "column": ["column_marks", "column_questions", "column_operations",
                       "column_remaining", "column_wrong", "column_missing"],
            "disputes": ["manual_notes", "open_notes", "version_offered",
                         "note_wrong", "note_missing"],
        })
    if suite == "dev":
        columns["mixed"] = ["mixed_questions", "mixed_operations", "mixed_remaining",
                            "mixed_notes", "mixed_wrong", "mixed_missing"]
    seen = {key: set() for key in columns}
    totals = {k: 0 for k in [*seen, *(name for fields in columns.values() for name in fields)]}
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, encoding="utf-8") as child:
        for line in child.stdout:
            print(line, end="")
            if "NOVEL " in line:
                kind, book, count, *more = line.partition("NOVEL ")[2].split()
                require(book not in seen[kind], "同一版本重复计数")
                seen[kind].add(book)
                totals[kind] += int(count)
                for col, value in zip(columns[kind], more, strict=True):
                    totals[col] += int(value)
                if kind in {"ordinary", "column", "disputes", "mixed"}:
                    row = dict(zip([kind, *columns[kind]], map(int, [count, *more]), strict=True))
                    reviews.setdefault(book, {}).update(row)
        if child.wait():
            raise SystemExit(child.returncode)
    require(all(ids == expected for ids in seen.values()), "验收版本缺失或与登记不一致")
    # 六段原件齐全和真搬走每例核六组，缺原件每例只核一组。
    # 成功运行才有汇总。单条判错或漏掉去向时，Rust 断言会直接中止。
    require(6 * (totals["copies"] - totals["copy_pending"]) == totals["copy_confirmed"]
            and totals["handling"] == totals["held"] + totals["relocate"] + totals["gone"],
            "实书分项计数不一致")
    groups = dict(
        confirmed=(totals["paragraphs"] + totals["structural_groups"] +
                   totals["break_groups"] + totals["copy_confirmed"]),
        pending=totals["copy_pending"] + totals["rival_groups"], wrong=0, missing=0)
    for row in reviews.values():
        require(row["ordinary"] == row["reused"] + row["unreviewed"]
                and row["operations"] <= 10
                and not any(row[key] for key in ("remaining", "recommended", "return_wrong",
                                                  "return_missing")), "普通返稿漏项、错认或操作超限")
        if suite == "dev":
            require(row["mixed"] == row["ordinary"]
                    and 1 + row["mixed_notes"] == row["mixed_questions"]
                    == row["mixed_operations"] <= 10
                    and not any(row[key] for key in ("mixed_remaining", "mixed_wrong",
                                                      "mixed_missing")), "整本混合返稿核销不符")
        require(row["column_marks"] == row["column"] * 3
                and row["column_operations"] == row["column_questions"] == 1
                and not any(row[key] for key in ("column_remaining", "column_wrong",
                                                  "column_missing")), "副本成列对照不符")
        require(row["disputes"] == row["manual_notes"] + row["open_notes"]
                and row["version_offered"] == int(row["disputes"] > 10)
                and not row["note_wrong"] and not row["note_missing"], "独立批注数或推荐不符")
    if reviews:
        for book in sorted(reviews):
            print("REVIEW", book, json.dumps(reviews[book], sort_keys=True))
    print(json.dumps({"suite": suite, **totals, "groups": groups}))


if __name__ == "__main__":
    main()
