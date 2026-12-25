"""评测素材的拼稿和核对。只用标准库。用法见 README.md。"""
import bisect
import hashlib
import json
import re
import sys
import xml.parsers.expat
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PUBLIC = ["sample1", "luxun-zhaohua-xishi", "luxun-nahan", "liue-laocan-youji", "wujingzi-rulin-waishi"]
OWN = {"own-novel": "synthetic/novel.txt", "own-nonfiction": "synthetic/nonfiction.txt"}
CROSS, LOCAL = "跨章", "章内"
ENTITY_CATS = ["人名", "称呼", "年龄", "日期", "数目", "地点", "生死", "物件", "亲属", "次序", "身份", "情节", "次数"]
TEXT_CATS = ["错字", "漏字", "多字", "颠倒", "标点", "语法", "事实"]
TRAP_TYPES = ["旧时用字", "方言口语", "说谎或记错", "回忆年龄", "虚实岁", "同名", "书内交代的变化", "文言专名", "叙述者不可靠", "看似矛盾"]
MAX_VERSIONS, WINDOW, PER_WINDOW = 3, 10000, 3


def u16(text):
    return len(text.encode("utf-16-le")) // 2


def u16_slice(text, start, end):
    return text.encode("utf-16-le")[2 * start : 2 * end].decode("utf-16-le")


def docx_paragraphs(path):
    """与 ai7_docx::import::plain_paragraphs 同一套规则：返回 (段落文字, 样式名)。"""
    data = zipfile.ZipFile(path).read("word/document.xml")
    out, current, style, in_text, skip = [], None, "", False, 0

    def start(name, attrs):
        nonlocal current, style, in_text, skip
        if skip:
            skip += 1
        elif name == "w:p":
            current, style = [], ""
        elif name == "w:t":
            in_text = True
        elif name in ("w:drawing", "w:pict", "mc:AlternateContent"):
            skip = 1
        elif name == "w:pStyle":
            style = attrs.get("w:val", "")
        elif name == "w:tab" and current is not None:
            current.append("\t")
        elif name in ("w:br", "w:cr") and current is not None:
            current.append("\n")

    def end(name):
        nonlocal current, in_text, skip
        if skip:
            skip -= 1
        elif name == "w:p" and current is not None:
            out.append(("".join(current), style))
            current = None
        elif name == "w:t":
            in_text = False

    def chars(part):
        if in_text and not skip and current is not None:
            current.append(part)

    parser = xml.parsers.expat.ParserCreate()
    parser.StartElementHandler, parser.EndElementHandler, parser.CharacterDataHandler = start, end, chars
    parser.Parse(data, True)
    return out


class Base:
    def __init__(self, name):
        self.name, self.own = name, name in OWN
        if self.own:
            path = HERE / OWN[name]
            self.paras = path.read_text(encoding="utf-8").split("\n")
            if self.paras[-1] == "":
                self.paras.pop()
            self.chapters = [i for i, t in enumerate(self.paras) if re.match(r"第[一二三四五六七八九十]+章", t)]
        else:
            rows = docx_paragraphs(ROOT / "SampleBooks" / f"{name}.docx")
            self.paras = [t for t, _ in rows]
            # 样书的章：一级标题；《呐喊》里《阿Q正传》的各章另算；sample1 的“壹”“贰”是二级标题。
            self.chapters = [
                i for i, (t, s) in enumerate(rows)
                if (name != "sample1" and s in ("1", "Heading1"))
                or (name == "luxun-nahan" and s in ("2", "Heading2") and t.startswith("第"))
                or (name == "sample1" and s == "2")
            ]
        if not self.chapters or self.chapters[0] != 0:
            self.chapters.insert(0, 0)
        self.offsets, total = [], 0
        for text in self.paras:
            self.offsets.append(total)
            total += u16(text)
        self.total = total

    def chapter(self, para):
        return bisect.bisect_right(self.chapters, para) - 1


_bases = {}


def base(name):
    if name not in _bases:
        _bases[name] = Base(name)
    return _bases[name]


def read_jsonl(folder):
    rows = []
    for path in sorted((HERE / folder).glob("*.jsonl")):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if line.strip():
                try:
                    row = json.loads(line)
                except ValueError as e:
                    raise SystemExit(f"{path.name} 第 {number} 行不是 JSON：{e}")
                row["_file"] = path
                rows.append(row)
    return rows


def locate(text, needle, pre=""):
    """needle 在段里唯一（或紧跟在 pre 后面唯一）时返回 UTF-16 区间，否则 None。"""
    key = pre + needle
    first = text.find(key)
    if not needle or first < 0 or text.find(key, first + 1) >= 0:
        return None
    start = u16(text[: first + len(pre)])
    return [start, start + u16(needle)]


def resolve(row, field):
    """补上区间；对不上就返回原因。"""
    b = base(row["base"])
    if not 0 <= row["para"] < len(b.paras):
        return "段号超界"
    text = b.paras[row["para"]]
    if "range" not in row:
        found = locate(text, row[field], row.get("pre", ""))
        if not found:
            return f"第 {row['para']} 段里“{row.get('pre', '')}{row[field]}”找不到或不唯一"
        row["range"] = found
    if u16_slice(text, *row["range"]) != row[field]:
        return "区间取出来的不是原文"
    for ev in row.get("evidence", []):
        if not 0 <= ev["para"] < len(b.paras):
            return "依据段号超界"
        if "range" not in ev:
            at = b.paras[ev["para"]].find(ev["quote"])
            if at < 0 or len(ev["quote"]) < 2:
                return f"依据第 {ev['para']} 段里找不到“{ev['quote']}”"
            start = u16(b.paras[ev["para"]][:at])
            ev["range"] = [start, start + u16(ev["quote"])]
        if u16_slice(b.paras[ev["para"]], *ev["range"]) != ev["quote"]:
            return f"依据区间对不上：第 {ev['para']} 段"
    return None


def overlap(p1, r1, p2, r2):
    return p1 == p2 and r1[0] < r2[1] and r2[0] < r1[1]


def changed(e):
    """去掉两端相同的字，只留真正换掉的部分。"""
    old, new = e["old"], e["new"]
    while old and new and old[0] == new[0]:
        old, new = old[1:], new[1:]
    while old and new and old[-1] == new[-1]:
        old, new = old[:-1], new[:-1]
    return old, new


def clash(a, b):
    """两处埋错不能放进同一版：改的地方重叠、相邻，一处改掉了另一处的依据，或两处跨章改法相同（会互相印证）。"""
    if a["base"] == b["base"] and a["scope"] == b["scope"] == CROSS and changed(a) == changed(b):
        return True
    if a["para"] == b["para"] and a["range"][0] <= b["range"][1] and b["range"][0] <= a["range"][1]:
        return True
    return any(overlap(a["para"], a["range"], e["para"], e["range"]) for e in b.get("evidence", [])) or any(
        overlap(b["para"], b["range"], e["para"], e["range"]) for e in a.get("evidence", [])
    )


def position(row):
    return base(row["base"]).offsets[row["para"]] + row["range"][0]


def window_ok(positions):
    ps = sorted(positions)
    return all(ps[i + PER_WINDOW] - ps[i] >= WINDOW for i in range(len(ps) - PER_WINDOW))


def density_ok(name, members):
    b = base(name)
    return window_ok([position(m) for m in members]) and len(members) * WINDOW <= PER_WINDOW * b.total


def assign_versions(errors):
    """按底稿分版：跨章的先放，按位置先后放进附近条数最少的版。放不下的记 version 为 null。"""
    for name in {e["base"] for e in errors}:
        versions = [[] for _ in range(MAX_VERSIONS)]
        mine = sorted((e for e in errors if e["base"] == name), key=lambda e: (e["scope"] != CROSS, position(e), e["id"]))
        for e in [e for e in mine if e.get("version")]:
            i = int(e["version"][1:]) - 1
            if any(clash(e, o) for o in versions[i]) or not density_ok(name, versions[i] + [e]):
                e["version"] = None
            else:
                versions[i].append(e)
        for e in [e for e in mine if not e.get("version")]:
            e["version"] = None
            near = lambda i: sum(abs(position(o) - position(e)) < WINDOW for o in versions[i])
            for i in sorted(range(MAX_VERSIONS), key=lambda i: (near(i), len(versions[i]), i)):
                if not any(clash(e, o) for o in versions[i]) and density_ok(name, versions[i] + [e]):
                    versions[i].append(e)
                    e["version"] = f"v{i + 1}"
                    break


def derived(row):
    """由编号和位置算出的字段。"""
    b = base(row["base"])
    number = int(re.search(r"(\d+)$", row["id"]).group(1))
    out = {
        "set": "dev" if number % 5 in (1, 2, 3) else "holdout",
        "origin": "自拟" if b.own else "公开样书",
        "decile": min(10, 10 * position(row) // b.total + 1),
    }
    if row.get("scope") == CROSS:
        here = position(row)
        out["distance"] = min(abs(here - b.offsets[e["para"]] - e["range"][0]) for e in row["evidence"])
        out["gap"] = "近" if out["distance"] < 20000 else "中" if out["distance"] <= 100000 else "远"
    return out


ERROR_KEYS = ["id", "base", "version", "scope", "cat", "para", "range", "old", "new", "expect", "evidence", "decile", "distance", "gap", "set", "origin"]
TRAP_KEYS = ["id", "base", "type", "para", "range", "text", "why", "evidence", "decile", "set", "origin"]


def write_rows(rows, keys):
    files = defaultdict(list)
    for row in rows:
        files[row["_file"]].append(row)
    for path, mine in files.items():
        lines = [json.dumps({k: r[k] for k in keys if k in r}, ensure_ascii=False, separators=(",", ":")) for r in mine]
        path.write_bytes(("\n".join(lines) + "\n").encode("utf-8"))


def fill():
    errors, traps = read_jsonl("errors"), read_jsonl("traps")
    bad = []
    for row, field in [(r, "old") for r in errors] + [(r, "text") for r in traps]:
        stale = [row] + row.get("evidence", []) if "range" in row else row.get("evidence", [])
        for item in stale:
            para, want = item.get("para"), item.get("quote", item.get(field))
            if "range" in item and u16_slice(base(row["base"]).paras[para], *item["range"]) != want:
                del item["range"]
        if reason := resolve(row, field):
            bad.append(f"{row['id']}：{reason}")
    if bad:
        print("\n".join(bad))
        raise SystemExit(f"{len(bad)} 条对不上，没有写回")
    assign_versions(errors)
    for row in errors + traps:
        row.update(derived(row))
    write_rows(errors, ERROR_KEYS)
    write_rows(traps, TRAP_KEYS)
    unplaced = [e["id"] for e in errors if e["version"] is None]
    print(f"已写回：埋错 {len(errors)}，陷阱 {len(traps)}；放不进三个版本的 {len(unplaced)}：{' '.join(unplaced)}")


def apply_edits(paras, edits):
    """edits 是 (段号, 区间, 原文, 改文)，区间按底稿。返回新段落和每处在新稿里的区间。"""
    paras, moved = list(paras), {}
    by_para = defaultdict(list)
    for index, edit in enumerate(edits):
        by_para[edit[0]].append((edit[1], edit[2], edit[3], index))
    for para, items in by_para.items():
        units, shift = paras[para].encode("utf-16-le"), 0
        for (start, end), old, new, index in sorted(items):
            at, repl = 2 * (start + shift), new.encode("utf-16-le")
            assert units[at : at + 2 * (end - start)].decode("utf-16-le") == old
            units = units[:at] + repl + units[at + 2 * (end - start) :]
            moved[index] = [start + shift, start + shift + u16(new)]
            shift += u16(new) - (end - start)
        paras[para] = units.decode("utf-16-le")
    return paras, [moved[i] for i in range(len(edits))]


def build_version(name, version, errors=None, traps=None):
    """返回改稿各段和答案对象。埋错不增删段，改稿和底稿段号相同。"""
    errors = read_jsonl("errors") if errors is None else errors
    traps = read_jsonl("traps") if traps is None else traps
    b = base(name)
    mine = sorted((e for e in errors if e["base"] == name and e["version"] == version), key=lambda e: (e["para"], e["range"]))
    paras, ranges = apply_edits(b.paras, [(e["para"], e["range"], e["old"], e["new"]) for e in mine])

    def moved(item):
        """底稿里没被改到的一处，在改稿里的区间。"""
        shift = sum(u16(e["new"]) - u16(e["old"]) for e in mine if e["para"] == item["para"] and e["range"][1] <= item["range"][0])
        return [item["range"][0] + shift, item["range"][1] + shift]

    def answer(row, keys, variant_range):
        out = {k: row[k] for k in keys if k in row}
        if "evidence" in out:
            out["evidence"] = [{**ev, "variant_range": moved(ev)} for ev in out["evidence"]]
        return {**out, "variant_range": variant_range, "chapter": b.chapter(row["para"])}

    answers = {
        "base": name,
        "version": version,
        "chapters": [{"para": i} for i in b.chapters],
        "errors": [answer(e, ERROR_KEYS, r) for e, r in zip(mine, ranges)],
        "traps": [answer(t, TRAP_KEYS, moved(t)) for t in traps if t["base"] == name],
    }
    return paras, answers


def variant_text(paras):
    """一行一段；段内换行写成 \\v（长度不变）。"""
    return "\n".join(p.replace("\n", "\v") for p in paras) + "\n"


def check_build(name, version, errors, traps):
    """从拼出的文字上按 variant_range 取，逐条对。"""
    paras, answers = build_version(name, version, errors, traps)
    lines = variant_text(paras).split("\n")[:-1]
    if len(lines) != len(base(name).paras):
        return [f"{name} {version}：改稿段数和底稿不同"]
    got = lambda para, r: u16_slice(lines[para], *r).replace("\v", "\n")
    bad = []
    for row, field in [(e, "new") for e in answers["errors"]] + [(t, "text") for t in answers["traps"]]:
        if got(row["para"], row["variant_range"]) != row[field]:
            bad.append(f"{row['id']} {version}：改稿里取出来的不是 {field}")
        bad += [f"{row['id']} {version}：改稿里依据对不上" for ev in row.get("evidence", []) if got(ev["para"], ev["variant_range"]) != ev["quote"]]
    return bad


def read_pairs():
    return json.loads((HERE / "pairs.json").read_text(encoding="utf-8"))


def pair_items(pair):
    """成对改稿。段号一律指底稿。返回新稿的 [来自旧稿哪几段, 文字]。"""
    b = base(pair["base"])
    items = [[[i], text] for i, text in enumerate(b.paras)]
    find = lambda i: next(k for k, item in enumerate(items) if i in item[0])
    for op in pair["ops"]:
        kind = op["op"]
        if kind == "replace":
            k = find(op["para"])
            found = locate(items[k][1], op["old"], op.get("pre", ""))
            assert found, f"{pair['id']}：第 {op['para']} 段里“{op['old']}”找不到或不唯一"
            items[k][1] = apply_edits([items[k][1]], [(0, found, op["old"], op["new"])])[0][0]
        elif kind == "rewrite":
            a, z = find(op["paras"][0]), find(op["paras"][1])
            items[a : z + 1] = [[[], t] for t in op["with"]]
        elif kind == "move":
            a, z = find(op["paras"][0]), find(op["paras"][1])
            block = items[a : z + 1]
            del items[a : z + 1]
            k = find(op["before"]) if op["before"] < len(b.paras) else len(items)
            items[k:k] = block
        elif kind == "split":
            k = find(op["para"])
            text = items[k][1]
            at = text.find(op["at"])
            assert at > 0, f"{pair['id']}：拆分点找不到"
            items[k : k + 1] = [[[op["para"]], text[:at]], [[op["para"]], text[at:]]]
        elif kind == "merge":
            k = find(op["para"])
            items[k : k + 2] = [[items[k][0] + items[k + 1][0], items[k][1] + items[k + 1][1]]]
        else:
            raise SystemExit(f"不认识的改法 {kind}")
    return items


def build_pair(pair):
    return [t for _, t in pair_items(pair)]


def pair_expected(pair, conclusions):
    items = pair_items(pair)
    return {
        "id": pair["id"],
        "type": pair["type"],
        "base": pair["base"],
        "chapter_level": pair["chapter_level"],
        "book_level": pair["book_level"],
        "conclusions": [
            {
                "id": c["id"],
                "text": c["text"],
                "old_paras": c["paras"],
                "new_paras": [n for n, (origin, _) in enumerate(items) if set(origin) & set(c["paras"])],
                "verdict": pair["verdicts"].get(c["id"], "维持"),
                "disputed": c["id"] in pair.get("disputed", []),
            }
            for c in conclusions
        ],
        "new_to_old": [origin for origin, _ in items],
    }


def changed_share(pair):
    """改过的字占底稿的比例（按段比：新稿里原样保留的段不算）。"""
    b = base(pair["base"])
    left = Counter(build_pair(pair))
    kept = 0
    for text in b.paras:
        if left[text]:
            left[text] -= 1
            kept += u16(text)
    return 1 - kept / b.total


def expect_reason(row):
    """文字类的应判：引号里的字要在原文、改文或那一段里，且至少一处说到了改动的字。"""
    if row["cat"] not in ("错字", "漏字", "多字", "颠倒"):
        return None
    quoted = re.findall("“([^“”]+)”", row["expect"])
    if not quoted:
        return None
    text = base(row["base"]).paras[row["para"]]
    after = apply_edits([text], [(0, row["range"], row["old"], row["new"])])[0][0]
    if stray := [q for q in quoted if q not in text and q not in after]:
        return f"应判引号里的“{stray[0]}”在原段和改后段里都没有"
    old, new = changed(row)
    wanted = set(new if row["cat"] == "多字" else old if row["cat"] == "漏字" else old + new)
    if not wanted & set("".join(quoted)):
        return f"应判没说到改动的字（{old or '无'}→{new or '无'}）"
    return None


def check():
    errors, traps = read_jsonl("errors"), read_jsonl("traps")
    bad = []
    ids = Counter(r["id"] for r in errors + traps)
    bad += [f"编号重复 {i}" for i, n in ids.items() if n > 1]
    for row, field, keys in [(r, "old", ERROR_KEYS) for r in errors] + [(r, "text", TRAP_KEYS) for r in traps]:
        rid = row["id"]
        if row["base"] not in PUBLIC and row["base"] not in OWN:
            bad.append(f"{rid}：底稿不认识")
            continue
        if "range" not in row or any("range" not in e for e in row.get("evidence", [])):
            bad.append(f"{rid}：还没有 fill")
            continue
        if reason := resolve(row, field):
            bad.append(f"{rid}：{reason}")
            continue
        for key, value in derived(row).items():
            if row.get(key) != value:
                bad.append(f"{rid}：{key} 应为 {value}")
        b, evidence = base(row["base"]), row.get("evidence", [])
        if field == "text":
            if row["type"] not in TRAP_TYPES or not row.get("why"):
                bad.append(f"{rid}：陷阱类别或理由不对")
            continue
        if row["old"] == row["new"]:
            bad.append(f"{rid}：改文和原文一样")
        if row["cat"] not in ENTITY_CATS + TEXT_CATS or not row.get("expect"):
            bad.append(f"{rid}：类别或判法不对")
        elif reason := expect_reason(row):
            bad.append(f"{rid}：{reason}")
        if row["scope"] == CROSS:
            if not evidence or any(b.chapter(e["para"]) == b.chapter(row["para"]) for e in evidence):
                bad.append(f"{rid}：跨章埋错的依据必须全在别的章")
        elif row["scope"] != LOCAL or any(b.chapter(e["para"]) != b.chapter(row["para"]) for e in evidence):
            bad.append(f"{rid}：章内埋错的依据必须在同一章")
        elif row["cat"] in ENTITY_CATS and not evidence:
            bad.append(f"{rid}：矛盾类要写依据")
        if row["version"] not in (None, "v1", "v2", "v3"):
            bad.append(f"{rid}：版本不对")
        if row["version"] is None:
            bad.append(f"{rid}：没有版本")
    for i, a in enumerate(errors):
        for t in traps:
            if a["base"] == t["base"] and "range" in a and "range" in t:
                spots = [t] + t.get("evidence", [])
                if any(overlap(a["para"], a["range"], s["para"], s["range"]) for s in spots):
                    bad.append(f"{a['id']}：改到了陷阱 {t['id']} 或它的依据")
    groups = defaultdict(list)
    for e in errors:
        if e.get("version"):
            groups[e["base"], e["version"]].append(e)
    for (name, version), members in sorted(groups.items()):
        members.sort(key=position)
        for i, a in enumerate(members):
            bad += [f"{a['id']} 与 {o['id']}：同版冲突" for o in members[i + 1 :] if clash(a, o)]
        if not density_ok(name, members):
            bad.append(f"{name} {version}：超过每万字 {PER_WINDOW} 条")
    if not bad:
        for name in {e["base"] for e in errors}:
            for version in ("v1", "v2", "v3"):
                bad += check_build(name, version, errors, traps)
    doc = read_pairs()
    pairs, known = doc["pairs"], {c["id"] for c in doc["conclusions"]}
    for c in doc["conclusions"]:
        if not c["paras"] or not all(0 <= i < len(base(doc["base"]).paras) for i in c["paras"]):
            bad.append(f"{c['id']}：依据段号不对")
    for pair in pairs:
        for cid in pair.get("disputed", []):
            if cid not in known:
                bad.append(f"{pair['id']} 的 disputed 里 {cid} 不认识")
        for cid, verdict in pair["verdicts"].items():
            if cid not in known or verdict not in ("维持", "修改", "撤销", "依据不足"):
                bad.append(f"{pair['id']}：{cid} 的判定不对")
    if len(pairs) != 9:
        bad.append("成对改稿应有九种")
    for pair in pairs:
        if build_pair(pair) == base(pair["base"]).paras:
            bad.append(f"{pair['id']}：新稿和底稿一样")
        share = changed_share(pair)
        if pair["type"] == "大改两成以上" and share <= 0.20:
            bad.append(f"{pair['id']}：只改了 {share:.0%}")
    for claim in [json.loads(l) for l in (HERE / "claims.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]:
        b = base(claim["base"])
        if claim["quote"] not in b.paras[claim["para"]]:
            bad.append(f"{claim['id']}：断言原文对不上")
        if claim.get("error") and claim["error"] not in ids:
            bad.append(f"{claim['id']}：埋错编号不存在")
    listed = {f["path"]: f["sha256"] for f in json.loads((HERE / "sources.json").read_text(encoding="utf-8"))["files"]}
    for path in own_files():
        if listed.get(path) != hashlib.sha256((HERE / path).read_bytes()).hexdigest():
            bad.append(f"sources.json 里 {path} 的摘要过期（跑 manifest）")
    for name in PUBLIC + list(OWN):
        mine = [e for e in errors if e["base"] == name]
        if mine:
            per = Counter(e.get("version") for e in mine)
            print(f"{name}：{base(name).total} 字（UTF-16），埋错 {len(mine)}，各版 " + " ".join(f"{v}={per[v]}" for v in sorted(per, key=str)))
    stats(errors, traps)
    print("\n".join(bad) if bad else "核对通过")
    return 1 if bad else 0


def stats(errors, traps):
    def table(title, rows, key, cols=("dev", "holdout")):
        print(f"\n{title}（开发 / 留出 / 合计）")
        groups = defaultdict(Counter)
        for r in rows:
            groups[str(r.get(key))][r.get("set")] += 1
        for k in sorted(groups, key=lambda x: (len(x), x)):
            print(f"  {k}: {groups[k]['dev']} / {groups[k]['holdout']} / {sum(groups[k].values())}")
        total = Counter(r.get("set") for r in rows)
        print(f"  合计: {total['dev']} / {total['holdout']} / {len(rows)}")

    cross = [e for e in errors if e["scope"] == CROSS]
    table("跨章埋错 按底稿", cross, "base")
    table("跨章埋错 按来源", cross, "origin")
    table("跨章埋错 按十分之一", cross, "decile")
    table("跨章埋错 按间隔", cross, "gap")
    table("跨章埋错 按类别", cross, "cat")
    local = [e for e in errors if e["scope"] == LOCAL]
    table("章内埋错 按底稿", local, "base")
    table("章内埋错 按来源", local, "origin")
    table("章内埋错 按类别", local, "cat")
    table("章内埋错 按十分之一", local, "decile")
    table("陷阱 按底稿", traps, "base")
    table("陷阱 按类别", traps, "type")
    table("陷阱 按来源", traps, "origin")


def manifest_source(path):
    if path.startswith(("errors/", "traps/")):
        works = sorted({r["base"] for r in (json.loads(l) for l in (HERE / path).read_text(encoding="utf-8").splitlines() if l.strip()) if r["base"] in PUBLIC})
        if works:
            return {"kind": "derived", "works": works}, "公开样书的埋错或陷阱清单，改文自拟"
    return {"kind": "synthetic"}, "自拟内容、清单、脚本或说明"


def own_files():
    return sorted(p.relative_to(HERE).as_posix() for p in HERE.rglob("*") if p.is_file() and p.name != "sources.json" and "__pycache__" not in p.parts)


def manifest():
    files = []
    for path in own_files():
        source, basis = manifest_source(path)
        files.append({"path": path, "source": source, "sha256": hashlib.sha256((HERE / path).read_bytes()).hexdigest(), "basis": basis})
    text = json.dumps({"format": "ai7.fixture-sources/1", "files": files}, ensure_ascii=False, indent=2)
    (HERE / "sources.json").write_bytes((text + "\n").encode("utf-8"))
    print(f"sources.json 登记了 {len(files)} 个文件")


def main(argv):
    if argv == ["fill"]:
        fill()
    elif argv == ["manifest"]:
        manifest()
    elif argv == ["check"]:
        return check()
    elif argv[:1] == ["paras"] and len(argv) == 2:
        b = base(argv[1])
        print("".join(f"{i}|{t}\n" for i, t in enumerate(b.paras)), end="")
    elif argv[:1] == ["build"] and len(argv) == 4:
        _, name, version, outdir = argv
        out = Path(outdir)
        out.mkdir(parents=True, exist_ok=True)
        dump = lambda path, data: (out / path).write_bytes(data.encode("utf-8"))
        if name == "pair":
            doc = read_pairs()
            pair = next(p for p in doc["pairs"] if p["id"] == version)
            dump(f"{version}-old.txt", variant_text(base(pair["base"]).paras))
            dump(f"{version}-new.txt", variant_text(build_pair(pair)))
            dump(f"{version}.expected.json", json.dumps(pair_expected(pair, doc["conclusions"]), ensure_ascii=False, indent=1) + "\n")
        else:
            paras, answers = build_version(name, version)
            dump(f"{name}-{version}.txt", variant_text(paras))
            dump(f"{name}-{version}.answers.json", json.dumps(answers, ensure_ascii=False, indent=1) + "\n")
    else:
        print(__doc__)
        return 64
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
