"""两版公版改稿。每一处只动指定范围，记录原稿和改稿各自的 UTF-16 坐标。"""
from bisect import bisect_right
import json
import re
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from edition import BASE, FIXTURES, regular, require, sha, units, verify_bases

# 一人一错写，原书若也有这个错写就不用。依据必须在另一段。
NAMES = {
    "pg23818": {"唐敖": "唐熬", "多九公": "多玖公", "林之洋": "林之祥"},
    "pg23950": {"曹操": "曹澡", "劉備": "劉憊", "孔明": "孔朋"},
    "pg23962": {"悟空": "悟窄", "八戒": "八戎", "唐僧": "唐憎"},
    "pg24042": {"祥林嫂": "祥林搜", "子君": "孑君", "涓生": "捐生"},
    "pg24099": {"繼之": "繼乏", "述農": "術農", "苟才": "苟材"},
    "pg24141": {"王安石": "王安右", "蘇東坡": "蘇東波", "呂洞賓": "呂桐賓"},
    "pg24264": {"寶玉": "寶王", "黛玉": "黛王", "寶釵": "寶鈔"},
    "pg25327": {"安老爺": "安老耶", "十三妹": "十三昧", "安公子": "安公孑"},
    "pg25376": {"展昭": "展招", "包公": "包功", "白玉堂": "白玉棠"},
    "pg26872": {"洪善卿": "洪善即", "趙樸齋": "趙樸齊", "沈小紅": "沈小虹"},
}
TYPOS = {"時候": "時侯", "自己": "自已", "已經": "己經", "甚麼": "甚磨",
         "什麼": "什磨", "如今": "如令", "原來": "原萊", "這個": "這固",
         "忽然": "勿然", "這裡": "這理", "今日": "今曰"}
IDIOMS = "不知不覺 自言自語 莫名其妙 不約而同 恍然大悟 大吃一驚 大驚失色 原來如此 不由自主 不知所措 目瞪口呆 千方百計 不慌不忙 異口同聲".split()
TRANSPOSE = "如何 因為 便是 原來 知道 為何 只見 說道 雖然 既然 正在 這時 並不 不敢 一面 卻說 究竟 怎麼 那裡".split()
KINDS = ("人名异写", "漏字", "错别字", "颠倒", "漏引号", "重字", "标点重复")
EXPECT = {
    "人名异写": "与另一段相同人名的写法对照，核实是否误录。",
    "错别字": "核实词中的错字，按底稿恢复。",
    "漏字": "词语中间少了一个字，核对上下文后补入。",
    "颠倒": "相邻两字次序颠倒，按底稿还原。",
    "漏引号": "本段原本成对的引号少了右半边。",
    "重字": "相邻两份同样的文字有一份是后来多打的。",
    "标点重复": "同一标点多打了一次。",
}
PATTERNS = {
    "错别字": "|".join(TYPOS),
    "漏字": "|".join(IDIOMS),
    "颠倒": "|".join(TRANSPOSE),
    "漏引号": "[」”]",
    "重字": r"(?<=[一-鿿])[一-鿿]{3}(?=[一-鿿])",
    "标点重复": r"(?<=[一-鿿])[，。；](?=[一-鿿])",
}


def edit(kind, match, names):
    word = match[0]
    if kind == "人名异写":
        return 0, word, names[word]
    if kind == "错别字":
        return 0, word, TYPOS[word]
    if kind == "漏字":
        return 1, word[1], ""
    if kind == "漏引号":
        return 0, word, ""
    if kind == "颠倒":
        return 0, word, word[::-1]
    # 定位人为插入的那一份。评分也接受删除紧挨着的另一份，效果相同。
    return len(word), "", word


def paired(p, mark):
    opening = {"」": "「", "”": "“"}[mark]
    depth = 0
    for c in p:
        depth += int(c == opening) - int(c == mark)
        if depth not in (0, 1):
            return False
    return depth == 0


def proposals(base, paragraphs, version):
    full = "\n".join(paragraphs)
    names = {n: bad for n, bad in NAMES[base].items()
             if bad not in full and full.count(n) > 2}
    patterns = {kind: re.compile(p) for kind, p in PATTERNS.items()}
    if names:
        patterns["人名异写"] = re.compile("|".join(names))
    offsets = [0]
    for p in paragraphs:
        offsets.append(offsets[-1] + len(p) + 1)
    # 两版窗口互斥，固定次序挑中心附近的一处。不靠随机库或机器速度。
    used = set()
    for k, center in enumerate(range(1800 + 3600 * version, len(full), 7200)):
        window = (center - 1580, min(len(full), center + 1580))
        first = bisect_right(offsets, window[0]) - 1
        last = min(len(paragraphs), bisect_right(offsets, window[1]))
        for delta in range(len(KINDS)):
            kind = KINDS[(k + delta + 3 * version) % len(KINDS)]
            if kind not in patterns:
                continue
            options = []
            for n in range(first, last):
                p = paragraphs[n]
                if len(p) < 24 or n in used:
                    continue
                for m in patterns[kind].finditer(p):
                    pos = offsets[n] + m.start()
                    if not window[0] <= pos < window[1] or m.start() < 3 or m.end() > len(p) - 3:
                        continue
                    if kind == "漏引号" and not paired(p, m[0]):
                        continue
                    if kind == "重字" and (len(set(m[0])) != 3 or p.count(m[0]) != 1):
                        continue
                    off, old, new = edit(kind, m, names)
                    options.append((abs(pos - center), n, m.start() + off, old, new))
            if options:
                _, n, at, old, new = min(options)
                used.add(n)
                yield n, at, old, new, kind, min(10, 1 + 10 * (offsets[n] + at) // len(full))
                break


def mutate(book, info, paragraphs, version):
    changed = paragraphs.copy()
    rows = []
    for n, at, old, new, kind, decile in proposals(book, paragraphs, version):
        p = paragraphs[n]
        require(p[at:at + len(old)] == old and old != new, "生成位置不对")
        changed[n] = p[:at] + new + p[at + len(old):]
        start = units(p[:at])
        row = dict(id=f"{book}-v{version + 1}-{n}", base=book, version=f"v{version + 1}",
                   set=info["set"], origin="公开样书", decile=decile, cat=kind,
                   para=n, range=[start, start + units(old)], variant_range=[start, start + units(new)],
                   old=old, new=new, expect=EXPECT[kind], evidence=[])
        rows.append(row)
    # 只有没有其它改动的段落可以当人名依据，位置对两稿都成立。
    for row in rows:
        if row["cat"] == "人名异写":
            name = row["old"]
            options = [n for n, p in enumerate(paragraphs) if p == changed[n] and name in p]
            if not options:
                changed[row["para"]] = paragraphs[row["para"]]
                continue
            n = min(options, key=lambda n: abs(n - row["para"]))
            p = paragraphs[n]
            off = units(p[:p.index(name)])
            row["evidence"].append(dict(para=n, range=[off, off + units(name)], quote=name))
    return changed, [r for r in rows if r["cat"] != "人名异写" or r["evidence"]]


def body(lines):
    return ("\n".join(lines) + "\n").encode("utf-8")


def answers(rows):
    return body([json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in rows])


def ensure_output(path):
    require(regular(path) and (not path.exists() or
            (path.is_file() and path.stat().st_nlink == 1)), "输出不得为链接或特殊文件")


def write():
    manifest = []
    books = verify_bases()
    for folder in (FIXTURES.parent.parent, FIXTURES.parent, FIXTURES):
        require(regular(folder), "输出目录不得为链接")
    ensure_output(FIXTURES / "sources.json")
    for book in books:
        require(regular(FIXTURES / book), "改稿目录不得为链接")
        for name in ("v1.zip", "v2.zip", "v1.jsonl", "v2.jsonl"):
            ensure_output(FIXTURES / book / name)
    for book, info in books.items():
        data = (BASE / f"{book}.txt").read_bytes()
        require(sha(data) == info["sha256"], f"{book} 底稿不符")
        folder = FIXTURES / book
        folder.mkdir(parents=True, exist_ok=True)
        for version in range(2):
            paragraphs, rows = mutate(book, info, data.decode().splitlines(), version)
            stem = f"v{version + 1}"
            archive, key = folder / f"{stem}.zip", folder / f"{stem}.jsonl"
            # 固定文件名、权限、时间；一包只有一份正文，无答案。
            member = ZipInfo("text.txt")
            member.create_system = 3
            with ZipFile(archive, "w") as z:
                z.writestr(member, body(paragraphs), compress_type=ZIP_DEFLATED, compresslevel=9)
            key.write_bytes(answers(rows))
            for path, purpose in [(archive, "完整改稿"), (key, "改动答案")]:
                manifest.append(dict(path=path.relative_to(FIXTURES).as_posix(),
                                     source=dict(kind="derived", works=[book]),
                                     sha256=sha(path.read_bytes()),
                                     basis=f"ADR 0023 第 9 条。用 tools/novels/mutate.py 从 {book} 生成 {stem} {purpose}，仅供离线测试。"))
    (FIXTURES / "sources.json").write_bytes((json.dumps(
        {"format": "ai7.fixture-sources/1", "files": manifest},
        indent=2, ensure_ascii=False) + "\n").encode())


if __name__ == "__main__":
    write()
