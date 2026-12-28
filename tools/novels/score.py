"""读一份改稿的离线发现，返回无正文的统计和需要复核的序号。"""
import argparse
from collections import Counter
import json
import sys

from edition import BASE, ROOT, regular, require, sha, verify_files
from check import check_version, read_version, replace


def unique(pairs):
    require(len(dict(pairs)) == len(pairs), "发现或裁决有重复键")
    return dict(pairs)


def fingerprint(book, variant, digest, finding):
    # 裁决跟随特定稿件和发现内容，改过建议或类别不能复用。
    # 模型可能给同一个问题两套流水号或不同置信度，不能因此多记一次。
    content = {k: v for k, v in finding.items()
               if k not in ("id", "confidence", "book", "variant", "sha256")}
    for k in ("must_fix", "unsure", "check_source"):
        content.setdefault(k, False)
    content.setdefault("replacement", None)
    encoded = json.dumps([book, variant, digest, content], sort_keys=True, ensure_ascii=False)
    return sha(encoded.encode())


def count(data, base, lines, rows):
    by_para = {r["para"]: r for r in rows}
    require(isinstance(data.get("reviews", {}), dict) and all(isinstance(x, str)
            for x in data.get("reviews", {}).values()), "裁决必须是字符串字典")
    reviews = dict(data.get("reviews", {}))
    credited, seen = set(), set()
    groups = {key: [] for key in ("hit", "original_issue", "confirmed_false", "optional",
                                  "pending", "duplicate", "invalid_location")}
    for index, f in enumerate(data["findings"]):
        require(isinstance(f, dict) and all(isinstance(f.get(k), str) for k in ("quote", "category"))
                and (f.get("replacement") is None or isinstance(f["replacement"], str))
                and all(type(f.get(k, False)) is bool for k in ("must_fix", "unsure", "check_source")),
                "检查发现格式")
        require(all(f.get(k, data[k]) == data[k] for k in ("book", "variant", "sha256")),
                "单条发现和所属改稿不符")
        p = f.get("paragraph")
        left, right = f.get("start"), f.get("end")
        if type(p) is not int or not 0 <= p < len(lines):
            groups["invalid_location"].append(index)
            continue
        try:
            fixed = replace(lines[p], [left, right], f["quote"], f.get("replacement") or "")
        except ValueError:
            groups["invalid_location"].append(index)
            continue
        key = fingerprint(data["book"], data["variant"], data["sha256"], f)
        if key in seen:
            groups["duplicate"].append(index)
            continue
        seen.add(key)
        review = reviews.pop(key, None)
        row = by_para.get(p)
        touches = False
        if row:
            a, b = row["variant_range"]
            touches = (left <= a <= right) if a == b else left < b and a < right
        # 自动命中必须是同一类、明确要求修复，且按建议改完整段恰好恢复原文。
        # 两份相邻重字删任一份等价。只报范围、指向相邻问题、模糊回复均交待判。
        restores = bool(row and f.get("replacement") is not None and fixed == base[p])
        match = restores and f["category"] == row["cat"] and f.get("must_fix", False) \
            and not f.get("unsure") and not f.get("check_source")
        if review in ("original_issue", "confirmed_false", "optional"):
            groups[review].append(index)
            continue
        if review is not None:
            require(review == "pending" or (row and review == row["id"] and (touches or restores)),
                    "裁决与改动不对应")
            match = review != "pending"
        if match:
            if row["id"] in credited:
                groups["duplicate"].append(index)
            else:
                groups["hit"].append(index)
                credited.add(row["id"])
        else:
            groups["pending"].append({"index": index, "key": key,
                                      "candidate": row["id"] if touches or restores else None})
    require(not reviews, "裁决属于别的改稿或发现")
    tally = {k: len(v) for k, v in groups.items()}
    require(sum(tally.values()) == len(data["findings"]), "有发现未入账")
    report = {}
    for column in ("cat", "decile"):
        totals = Counter(r[column] for r in rows)
        hits = Counter(r[column] for r in rows if r["id"] in credited)
        report[column] = {key: {"confirmed": hits[key], "planted": n} for key, n in totals.items()}
    true = tally["hit"] + tally["original_issue"]
    judged = true + tally["confirmed_false"]
    return {"book": data["book"], "variant": data["variant"], "set": rows[0]["set"],
            "planted": len(rows), "confirmed_recall": len(credited) / len(rows),
            "precision_on_judged_only": true / judged if judged else None,
            "counts": tally, "indices": groups, "by": report,
            "unconfirmed": sorted(r["id"] for r in rows if r["id"] not in credited)}


def evaluate(data, allow_holdout=False):
    books = verify_files()
    book, v = data.get("book"), data.get("variant")
    require(book in books and v in ("v1", "v2") and isinstance(data.get("findings"), list),
            "需要已准入底本、版本和发现列表")
    require(allow_holdout or books[book]["set"] == "dev", "留出集只供定案复验")
    text, key = read_version(book, v)
    require(sha(text) == data.get("sha256"), "改稿指纹不符，请使用 text.txt 的原始摘要")
    base = (BASE / f"{book}.txt").read_text(encoding="utf8").splitlines()
    rows = check_version(book, books[book], base, v, text, key)
    result = count(data, base, text.decode().splitlines(), rows)
    if result["set"] == "holdout":
        record_view(book, v)
    return result


def record_view(book, variant, root=ROOT):
    # 一行记一次成功的留出计分请求。无原文、发现、账号或机器标识。
    from datetime import datetime, timezone
    log = root / ".runtime" / "T-308" / "holdout.jsonl"
    require(regular(log.parent.parent) and regular(log.parent) and regular(log), "留出记录路径异常")
    log.parent.mkdir(parents=True, exist_ok=True)
    require(not log.exists() or (log.is_file() and log.stat().st_nlink == 1), "留出记录文件异常")
    with log.open("a", encoding="utf-8", newline="\n") as file:
        print(json.dumps(dict(at=datetime.now(timezone.utc).isoformat(),
                              book=book, variant=variant)), file=file)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--holdout", action="store_true", help="定案时明确评测留出集并记入复验记录")
    args = parser.parse_args()
    try:
        report = evaluate(json.loads(sys.stdin.buffer.read(), object_pairs_hook=unique), args.holdout)
        print(json.dumps(report, sort_keys=True))
    except (ValueError, TypeError, KeyError, AttributeError, OSError):
        sys.exit("无法计分。核对准入、开发集、版本指纹、发现与裁决格式，详见 tools/novels/README.md。")
