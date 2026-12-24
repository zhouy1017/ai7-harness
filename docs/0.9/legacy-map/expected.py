"""按 tables.tsv 数出每份样本每一行去向各有多少条，写成 expected.tsv。改了去向表或样本之后重跑：

    python docs/0.9/legacy-map/expected.py
"""

import io
import json
import sqlite3
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SAMPLES = HERE.parents[2] / "tests/fixtures09/legacy"

rows = [line.split("\t") for line in (HERE / "tables.tsv").read_text(encoding="utf-8").splitlines()[1:]]
samples = json.loads((SAMPLES / "manifest.json").read_text(encoding="utf-8"))["samples"]
columns = []
for sample in samples:
    archive = zipfile.ZipFile(io.BytesIO((SAMPLES / sample["archive"]).read_bytes()))
    with tempfile.TemporaryDirectory() as folder:
        archive.extractall(folder)
        db = sqlite3.connect(Path(folder) / "store/ai7.sqlite")
        db.executescript((HERE / "views.sql").read_text(encoding="utf-8"))
        columns.append([
            "-" if table not in sample["tables"]
            else str(db.execute(f'SELECT count(*) FROM main."{table}"' + ("" if which == "全部" else f" WHERE {which}")).fetchone()[0])
            for table, _, _, _, _, which, *_ in rows
        ])
        db.close()
lines = ["\t".join(["旧表", "去向", "阶段", *(s["archive"].removesuffix(".zip") for s in samples)])]
lines += ["\t".join([row[0], row[3], row[4], *counts]) for row, counts in zip(rows, zip(*columns))]
(HERE / "expected.tsv").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
