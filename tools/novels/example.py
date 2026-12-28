"""仅用于演示计分的最低限度检测。只读已准入的开发集改稿，结果用管道交计分器。"""
import hashlib
import json
import re
import zipfile

from edition import FIXTURES, verify_files

verify_files()
with zipfile.ZipFile(FIXTURES / "pg23818" / "v1.zip") as z:
    text = z.read("text.txt")
findings = []
for i, line in enumerate(text.decode().splitlines()):
    for m in re.finditer(r"([，。；])\1", line):
        start = len(line[:m.start()].encode("utf-16-le")) // 2
        findings.append(dict(paragraph=i, start=start, end=start+1, quote=m[1],
                             category="标点重复", replacement="", must_fix=True))
print(json.dumps(dict(book="pg23818", variant="v1",
                      sha256=hashlib.sha256(text).hexdigest(), findings=findings)))
