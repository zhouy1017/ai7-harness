"""从已核定版本的下载文件复核底稿。此工具没有联网功能。"""
from hashlib import sha256
from pathlib import Path
import json
import re

ROOT = Path(__file__).resolve().parents[2]
BASE = ROOT / "SampleBooks" / "novels"
FIXTURES = ROOT / "tests" / "fixtures09" / "novels"
RAW = ROOT / ".runtime" / "T-308" / "data"


def load_books(base=BASE):
    require(regular(base.parent) and regular(base), "底稿目录不能是链接")
    return json.loads(trusted(base / "catalog.json", CATALOG))["books"]


def require(ok, why):
    if not ok:
        raise ValueError(why)


def units(text):
    return len(text.encode("utf-16-le")) // 2


def sha(data):
    return sha256(data).hexdigest()


# 两个清单都由准入工具信任，不能只验证清单自己写的摘要。
CATALOG = "640770c7f49826f11e8ebcf878a62b2f8e80b5b9b1a78c94c19e7b7a1c4a62b9"
SOURCES = "4caf3accd3491c072fb1e7beb9c3a4fa5ff437207ef66bde698ff3c17cc60e41"


def regular(path):
    import os
    return not path.is_symlink() and not getattr(os.path, "isjunction", lambda _: False)(path)


def trusted(path, digest):
    require(regular(path) and path.is_file(), f"{path.name} 缺失或为链接")
    data = path.read_bytes()
    require(sha(data) == digest, f"{path.name} 与准入摘要不符")
    return data


def verify_bases(base=BASE):
    books = load_books(base)
    require({p.name for p in base.iterdir()} == {"catalog.json"} | {b + ".txt" for b in books},
            "底稿目录有未登记文件或缺件")
    for book, info in books.items():
        trusted(base / f"{book}.txt", info["sha256"])
    return books


def verify_files(base=BASE, fixtures=FIXTURES):
    books = verify_bases(base)
    for folder in (fixtures.parent.parent, fixtures.parent, fixtures):
        require(regular(folder) and folder.is_dir(), "公版小说目录缺失或为链接")
    entries = json.loads(trusted(fixtures / "sources.json", SOURCES))["files"]
    require({p.name for p in fixtures.iterdir()} == {"sources.json"} | set(books),
            "改稿目录有未登记文件或缺件")
    for book in books:
        here = fixtures / book
        require(regular(here) and here.is_dir(), f"{book} 目录缺失或为链接")
        expected = {"v1.zip", "v2.zip", "v1.jsonl", "v2.jsonl"}
        require({p.name for p in here.iterdir()} == expected, f"{book} 改稿或答案缺件、多件")
    for entry in entries:
        trusted(fixtures / entry["path"], entry["sha256"])
    return books


def normalize(raw, info):
    require(sha(raw) == info["source_sha256"], "请核对下载版本，原始文件摘要不符")
    source = raw.decode("utf-8-sig").replace("\r\n", "\n")
    parts = re.split(r"(?m)^\*{3} (?:START|END) OF .*?\*{3}", source)
    require(len(parts) == 3 and f"Title: {info['title']}\n" in parts[0], "请核对电子书名及正文边界")
    # 有的文件按约 35 字折行。空行和原排版缩进作分段线索，连续折行拼回。
    # 只清除外层排版空白、转录说明与分隔线，正文内部不做繁简或标点改写。
    paragraphs = []
    start = True
    for line in parts[1].split("\n"):
        s = line.strip()
        if not s or s.startswith(("Produced by ", "End of Project Gutenberg", "Language: ",
                                  "Title: Haishang ", "Author: HAN ")) or re.fullmatch("-{3,}", s):
            start = True
            continue
        if start or line.startswith(("　　", "  ")) or re.match(r"^第[一二三四五六七八九十百〇零0-9]{1,6}回", s):
            paragraphs.append(s)
        else:
            paragraphs[-1] += s
        start = False
    text = "\n".join(paragraphs) + "\n"
    require("gutenberg" not in text.lower() and not re.search(r"[\x00-\x08\x0b-\x1f]", text),
            "正文中还有站点说明或控制字符")
    return text.encode()


def main():
    for folder in (RAW.parent.parent, RAW.parent, RAW):
        require(regular(folder) and folder.is_dir(), "请检查下载目录及链接")
    for book, info in verify_bases().items():
        data = normalize(trusted(RAW / f"{book}.txt", info["source_sha256"]), info)
        require(sha(data) == info["sha256"] and data == (BASE / f"{book}.txt").read_bytes(),
                book + " 与已准入底稿不一致")
        print(book, "底稿一致")


if __name__ == "__main__":
    main()
