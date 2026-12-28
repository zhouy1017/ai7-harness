"""核对 tests/fixtures09/ 下每个夹具的来源和摘要。由 tools/admission/check.sh 调用。

放什么：tests/fixtures09/<夹具名>/sources.json 加它登记的文件。根目录下不直接放文件。
sources.json 的格式（字段一个不多、一个不少）：

    {
      "format": "ai7.fixture-sources/1",
      "files": [
        {
          "path": "相对本夹具目录的路径，用 /",
          "source": {"kind": "sample", "works": ["luxun-nahan"]},
          "sha256": "64 位小写十六进制",
          "basis": "准入依据，写一句话"
        }
      ]
    }

source.kind 只有三种：
    sample     公开样书原件，works 恰好一本，摘要必须等于那本样书
    derived    公开样书的派生物，works 至少一本
    synthetic  自拟的合成内容，不写 works

工具核得了清单、摘要和原件；“确实是派生物”“确实是自拟”靠登记人声明和评审。
"""

import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[2]

FORMAT = "ai7.fixture-sources/1"
MANIFEST = "sources.json"

# 原五本可作实调输入。新增的书只能在专属离线目录下作为派生来源。
sys.path.insert(0, str(ROOT / "tools" / "novels"))
from edition import verify_files

# ADR 0023 第 9 条。原件摘要固定，不能只信登记文件。
SAMPLES = {
    "sample1": ("sample1.docx", "b8a3dbde0aa8a1ec7265f9ae3fe47877759e7947c5ab69682cd0a8f424a8d483"),
    "luxun-zhaohua-xishi": ("luxun-zhaohua-xishi.docx", "9d515a2245a158bbbcbdb8139e3877d5ee36437ce25a0924b92516c90f973cc7"),
    "luxun-nahan": ("luxun-nahan.docx", "13afe4783cd2c82f77c99582c62df0fcf13e3aa72ef562fe1d023bf11f1182d3"),
    "liue-laocan-youji": ("liue-laocan-youji.docx", "db25d1a9afe8d3672a789ae8d37a84bc1f8464b014d8621f2403795814cacb8f"),
    "wujingzi-rulin-waishi": ("wujingzi-rulin-waishi.docx", "2d59edf22ecdb3dbcb7a62c0d7b56daadd066c3349dbeee78bf92f7d59074581"),
}


def digest(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(1 << 20):
            h.update(block)
    return h.hexdigest()


def is_link(path: Path) -> bool:
    return path.is_symlink() or getattr(os.path, "isjunction", lambda _: False)(path)


def blank(value) -> bool:
    return not isinstance(value, str) or not value.strip()


def unique_keys(pairs):
    keys = [k for k, _ in pairs]
    if len(keys) != len(set(keys)):
        raise ValueError("有重复的键")
    return dict(pairs)


def files_under(folder: Path) -> list[str]:
    """夹具目录里的全部文件和链接，相对路径，用 /。链接本身算一项，不跟进去。"""
    found = []
    for here, dirs, names in os.walk(folder, onerror=raise_error):
        links = [d for d in dirs if is_link(Path(here, d))]
        dirs[:] = [d for d in dirs if d not in links]
        found += [Path(here, n).relative_to(folder).as_posix() for n in [*names, *links]]
    return sorted(found)


def raise_error(error: OSError):
    raise error


def read_manifest(path: Path) -> list:
    """读出 files 列表；清单本身不对就抛 ValueError。"""
    if is_link(path) or not path.is_file():
        raise ValueError(f"缺 {MANIFEST}")
    try:
        data = json.loads(path.read_bytes().decode("utf-8"), object_pairs_hook=unique_keys)
    except (UnicodeDecodeError, ValueError) as e:
        raise ValueError(f"{MANIFEST} 读不出来（要 UTF-8 的 JSON）：{e}") from e
    if not isinstance(data, dict) or set(data) != {"format", "files"} or data["format"] != FORMAT:
        raise ValueError(f"{MANIFEST} 顶层只能有 format（值为 {FORMAT}）和 files")
    if not isinstance(data["files"], list):
        raise ValueError(f"{MANIFEST} 的 files 必须是列表")
    return data["files"]


def entry_reasons(entry: dict, offline=()) -> list[str]:
    """登记的内容本身对不对（不看文件）。"""
    reasons = [f"多了不认识的字段 {k}" for k in sorted(set(entry) - {"path", "source", "sha256", "basis"})]
    if blank(entry.get("basis")):
        reasons.append("准入依据空白")
    sha = entry.get("sha256")
    if not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha):
        reasons.append("摘要缺失或格式不对（要 64 位小写十六进制的 sha256）")
    source = entry.get("source")
    if not isinstance(source, dict) or blank(source.get("kind")):
        return [*reasons, "来源空白"]
    kind, works = source["kind"], source.get("works")
    if kind not in ("sample", "derived", "synthetic"):
        return [*reasons, f"来源种类不认识：{kind}（只认 sample、derived、synthetic）"]
    if extra := sorted(set(source) - ({"kind"} if kind == "synthetic" else {"kind", "works"})):
        reasons.append(f"{kind} 的 source 里不该有 {'、'.join(extra)}")
    if kind == "synthetic":
        return reasons
    if not isinstance(works, list) or not works or not all(isinstance(w, str) for w in works):
        return [*reasons, "没写出自哪本公开样书（source.works）"]
    if offline:
        book = entry["path"].split("/", 1)[0]
        if kind != "derived" or works != [book] or book not in offline:
            reasons.append("离线改稿必须逐本声明派生来源")
        return reasons
    if unknown := [w for w in works if w not in SAMPLES]:
        reasons.append(f"清单外的书：{'、'.join(unknown)}")
    elif kind == "sample":
        if len(works) != 1:
            reasons.append("样书原件只能写一本")
        elif sha != SAMPLES[works[0]][1]:
            reasons.append(f"不是 {SAMPLES[works[0]][0]} 的原件（摘要和样书对不上）")
    return reasons


def check_fixture(folder: Path, offline=()) -> list[tuple[str, list[str]]]:
    present = files_under(folder)
    if not present:
        return []  # 空目录进不了仓库，不算数
    try:
        entries = read_manifest(folder / MANIFEST)
    except ValueError as e:
        return [(folder.name, [str(e)])]
    results, listed = [], set()
    for number, entry in enumerate(entries, 1):
        name = entry.get("path") if isinstance(entry, dict) else None
        if blank(name):
            results.append((f"{folder.name}/{MANIFEST} 第 {number} 条", ["没写 path"]))
            continue
        reasons = entry_reasons(entry, offline)
        # 只和实际走到的文件名逐字比，所以 ..、绝对路径、反斜杠、大小写不一致都对不上。
        if name == MANIFEST or name not in present:
            reasons.append("登记的文件不在本夹具目录里（相对路径，用 /，大小写要一致）")
        elif name in listed:
            reasons.append("同一文件登记了两次")
        elif is_link(folder / name):
            reasons.append("不准用链接")
        elif (actual := digest(folder / name)) != entry.get("sha256"):
            reasons.append(f"摘要不符（实际是 {actual}）")
        listed.add(name)
        results.append((f"{folder.name}/{name}", reasons))
    unlisted = [n for n in present if n != MANIFEST and n not in listed]
    return results + [(f"{folder.name}/{n}", [f"来源不明：{MANIFEST} 里没有登记"]) for n in unlisted]


def check(fixtures: Path, samples: Path, offline=()) -> list[tuple[str, list[str]]]:
    """返回 (项目, 拒绝原因)；原因为空表示通过。只读，不写任何文件。"""
    results = [
        (f"SampleBooks/{name}", ["样书文件和认定的摘要不一致，被改过"])
        for name, sha in SAMPLES.values()
        if (samples / name).is_file() and digest(samples / name) != sha
    ]
    if not fixtures.exists() and not is_link(fixtures):
        return results
    if is_link(fixtures) or not fixtures.is_dir():
        return [*results, ("tests/fixtures09", ["必须是一个普通目录"])]
    for child in sorted(fixtures.iterdir()):
        if is_link(child) or not child.is_dir():
            results.append((child.name, ["根目录下只放夹具目录，不直接放文件或链接"]))
        else:
            results += check_fixture(child, offline if child.name == "novels" else ())
    return results


# ── 反例自测 ──────────────────────────────────────────────


def selftest() -> int:
    """在临时目录里造故意弄坏的情形，逐个确认被拒绝；再造几个好的，确认放行。"""
    sample_file, sample_sha = SAMPLES["sample1"]
    original = (ROOT / "SampleBooks" / sample_file).read_bytes()
    text = "自拟的合成内容。\n".encode()
    sha = lambda data: hashlib.sha256(data).hexdigest()

    def entry(path="a.txt", kind="synthetic", works=None, digest=None, basis="自测"):
        source = {"kind": kind} if works is None else {"kind": kind, "works": works}
        return {"path": path, "source": source, "sha256": digest or sha(text), "basis": basis}

    def manifest(*entries):
        return json.dumps({"format": FORMAT, "files": list(entries)}, ensure_ascii=False).encode()

    def fixture(entries, **files):
        return {f"f/{MANIFEST}": manifest(*entries), "f/a.txt": text, **{f"f/{k}": v for k, v in files.items()}}

    def drop(key):
        item = entry()
        del item[key]
        return item

    good = entry()
    accept = {
        "空目录": {},
        "自拟合成内容": fixture([good]),
        "样书原件": {f"f/{MANIFEST}": manifest(entry("s.docx", "sample", ["sample1"], sample_sha)), "f/s.docx": original},
        "派生物，子目录": {
            f"f/{MANIFEST}": manifest(entry("d/a.txt", "derived", ["luxun-nahan", "sample1"])),
            "f/d/a.txt": text,
        },
    }
    reject = {
        "来源不明的文件": fixture([good], **{"unknown.docx": "来历不明".encode()}),
        "根目录下直接放文件": {"stray.txt": text},
        "没有 sources.json": {"f/a.txt": text},
        "子目录里藏了另一份清单和文件": fixture([good], **{f"d/{MANIFEST}": manifest(good), "d/a.txt": text}),
        "摘要不符": fixture([entry(digest="0" * 64)]),
        "文件被改过": fixture([good], **{"a.txt": text + b"x"}),
        "登记了但文件不在": fixture([good, entry("gone.txt")]),
        "同一文件登记两次": fixture([good, good]),
        "来源缺失": fixture([drop("source")]),
        "来源为空": fixture([{**good, "source": ""}]),
        "来源种类空白": fixture([entry(kind="  ")]),
        "来源种类不认识": fixture([entry(kind="internet")]),
        "准入依据空白": fixture([entry(basis="  ")]),
        "准入依据缺失": fixture([drop("basis")]),
        "摘要缺失": fixture([drop("sha256")]),
        "清单外的书": fixture([entry(kind="derived", works=["some-novel"])]),
        "派生物没写出自哪本": fixture([entry(kind="derived", works=[])]),
        "合成内容又写了出自哪本": fixture([entry(works=["sample1"])]),
        "冒充样书原件": fixture([entry(kind="sample", works=["sample1"])]),
        "样书原件写了两本": {
            f"f/{MANIFEST}": manifest(entry("s.docx", "sample", ["sample1", "luxun-nahan"], sample_sha)),
            "f/s.docx": original,
        },
        "路径跳出夹具目录": {**fixture([good, entry("../out.txt")]), "out.txt": text},
        "清单多了字段": fixture([{**good, "note": "x"}]),
        "清单格式号不对": {f"f/{MANIFEST}": json.dumps({"format": "x", "files": []}).encode()},
        "清单不是 JSON": {f"f/{MANIFEST}": b"{"},
        "清单里有重复的键": {
            f"f/{MANIFEST}": manifest(good).replace(b'"basis"', b'"basis": "", "basis"'),
            "f/a.txt": text,
        },
    }

    parent = ROOT / ".runtime" / (os.environ.get("AI7_TASK_ID") or "admission")
    made = not parent.exists()
    parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="admission-", dir=parent))
    failed, count = [], 0

    def run(files, book=original):
        nonlocal count
        count += 1
        case = tmp / str(count)
        for name, data in {**{f"fixtures/{k}": v for k, v in files.items()}, f"samples/{sample_file}": book}.items():
            (case / name).parent.mkdir(parents=True, exist_ok=True)
            (case / name).write_bytes(data)
        return [r for _, reasons in check(case / "fixtures", case / "samples") for r in reasons]

    try:
        for name, files in accept.items():
            if reasons := run(files):
                failed.append(f"该放行却拒绝了：{name}：{reasons}")
        for name, files in reject.items():
            if not run(files):
                failed.append(f"该拒绝却放行了：{name}")
        if not run(accept["样书原件"], book=original + b"x"):
            failed.append("该拒绝却放行了：样书文件本身被改过")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        if made and not any(parent.iterdir()):
            parent.rmdir()
    for line in failed:
        print(f"[自测失败] {line}", file=sys.stderr)
    if not failed:
        print(f"反例自测通过：{len(reject) + 1} 个坏情形都被拒绝，{len(accept)} 个好情形都放行")
    return 1 if failed else 0


def main() -> int:
    if sys.argv[1:] == ["--selftest"]:
        return selftest()
    try:
        offline = verify_files()
    except (OSError, ValueError) as error:
        print(f"离线公版小说拒绝准入：{error}", file=sys.stderr)
        return 1
    results = check(ROOT / "tests" / "fixtures09", ROOT / "SampleBooks", offline)
    bad = 0
    for item, reasons in results:
        if reasons:
            bad += 1
            print(f"拒绝 {item}：{'；'.join(reasons)}", file=sys.stderr)
        else:
            print(f"通过 {item}")
    if bad:
        print(f"夹具准入不通过：{bad} 项被拒绝", file=sys.stderr)
        return 1
    print(f"夹具准入通过：{len(results)} 项" if results else "夹具准入通过：tests/fixtures09/ 里还没有夹具")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except OSError as e:
        print(f"[错误] 读不了文件：{e}", file=sys.stderr)
        sys.exit(2)
