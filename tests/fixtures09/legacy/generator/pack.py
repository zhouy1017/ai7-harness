"""把 run.sh 生成并重新打开过的库封成 zip，写 manifest.json。用法：python pack.py <工作目录>

关系检查（relations）沿用 manifest.json 里现有的查询，只重算每份样本的结果。
封存之后还要改 sources.json 里的摘要，并重跑 docs/0.9/legacy-map/expected.py。
"""

import hashlib
import json
import os
import sqlite3
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
WORK = Path(sys.argv[1])
COMMITS = {
    "0.7.0": "2026a9ee952133e8927649419d3f537d6117d798",
    "0.7.3": "3031f87a1b7cf01899ff25e99fba94867d4ad31c",
    "0.7.9": "80e21ec698d0a9e3d762d4ab7b668fda6d3dd2da",
    "0.8.1": "145af0c8477c5e35df60bd40a6c4c35db10805df",
    "0.8.2": "4d00908f5373e9a09a095c4c0be91277cc91f4ae",
}
# (压缩包, 版本, 数据目录, 重新打开的结果)
SAMPLES = [(f"{v}.zip", v, "work/data", "reopen-work.json") for v in COMMITS]
SAMPLES.append(("0.8.2-interrupted.zip", "0.8.2", "crash/data", "reopen-crash.json"))


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def entry(name: str, mode: int) -> zipfile.ZipInfo:
    info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
    info.create_system, info.external_attr, info.compress_type = 3, mode << 16, zipfile.ZIP_DEFLATED
    return info


def pack(source: Path, target: Path) -> list[dict]:
    files = []
    with zipfile.ZipFile(target, "w") as archive:
        for folder, folders, names in os.walk(source):
            folders.sort()
            here = Path(folder).relative_to(source)
            if folder != str(source) and not folders and not names:
                archive.writestr(entry(here.as_posix() + "/", 0o40755), b"")
            for name in sorted(names):
                data, path = (Path(folder) / name).read_bytes(), (here / name).as_posix()
                archive.writestr(entry(path, 0o100644), data, compresslevel=9)
                files.append({"path": path, "bytes": len(data), "sha256": digest(data)})
    return files


def value(db: sqlite3.Connection, sql: str) -> int:
    return db.execute(sql).fetchone()[0]


manifest = json.loads((HERE / "manifest.json").read_text(encoding="utf-8"))
manifest["samples"] = []
for archive, version, data, reopened in SAMPLES:
    files = pack(WORK / version / data, HERE / archive)
    books = json.loads((WORK / version / reopened).read_text(encoding="utf-8"))["books"]
    with tempfile.TemporaryDirectory() as folder:
        zipfile.ZipFile(HERE / archive).extractall(folder)
        store = Path(folder) / "store"
        db = sqlite3.connect(store / "ai7.sqlite")
        tables = [t for (t,) in db.execute("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")]
        manifest["samples"].append({
            "archive": archive,
            "sha256": digest((HERE / archive).read_bytes()),
            "version": version,
            "commit": COMMITS[version],
            "userVersion": value(db, "PRAGMA user_version"),
            "dataVersion": json.loads((store / "ai7-data-version.json").read_text(encoding="utf-8"))["dataVersion"],
            "files": files,
            "reopened": [{key: book[key] for key in ("title", "paragraphs", "textSha256")} for book in sorted(books, key=lambda b: b["title"])],
            "tables": {t: value(db, f'SELECT count(*) FROM "{t}"') for t in tables},
            "relations": {r["name"]: value(db, r["sql"]) if all(t in tables for t in r.get("needs", [])) else None for r in manifest["relations"]},
        })
        db.close()
(HERE / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
