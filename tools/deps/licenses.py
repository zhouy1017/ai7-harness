"""把第三方库的版本和许可记到 rust.tsv（锁文件里全部）和 web.tsv（本机装到的）。改了锁文件后运行：

    python tools/deps/licenses.py

先装好 web/ 的依赖。遇到名单外的许可会列出来，要交主指挥定夺。
"""

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
PERMISSIVE = {
    "0BSD", "Apache-2.0", "Apache-2.0 WITH LLVM-exception", "BSD-2-Clause", "BSD-3-Clause", "BSL-1.0",
    "CC0-1.0", "ISC", "MIT", "MIT-0", "Unicode-3.0", "Unlicense", "Zlib",
    # 原样使用、不改它的源码就行；安装包里要附许可全文和源码地址（T-900）。
    "MPL-2.0",
}


def output(*command):
    program = shutil.which(command[0])
    return json.loads(subprocess.run([program, *command[1:]], cwd=ROOT, check=True, stdout=subprocess.PIPE).stdout)


def rust():
    for package in output("cargo", "metadata", "--locked", "--all-features", "--format-version", "1")["packages"]:
        if package["source"]:
            yield package["name"], package["version"], package["license"] or "未写明"


def web():
    """package.json 的 `dependencies` 带来的进产品，其余只在构建时用。"""
    tree = output("pnpm", "--dir", "web", "list", "--depth", "Infinity", "--json")[0]
    shipped = set(below(tree.get("dependencies", {})))
    for license, packages in output("pnpm", "--dir", "web", "licenses", "list", "--json").items():
        for package in packages:
            for version in package["versions"]:
                use = "进产品" if (package["name"], version) in shipped else "只在构建时用"
                yield package["name"], version, license, use


def below(dependencies):
    for name, package in dependencies.items():
        yield name, package["version"]
        for kind in ("dependencies", "optionalDependencies"):
            yield from below(package.get(kind, {}))


def permissive(expression):
    """`OR` 里有一个可用就行，`AND` 要全部可用。"""
    expression = expression.replace("/", " OR ")
    while (inner := re.sub(r"\(([^()]*)\)", lambda m: "MIT" if permissive(m[1]) else "不可用", expression)) != expression:
        expression = inner
    return any(all(part.strip() in PERMISSIVE for part in option.split(" AND ")) for option in expression.split(" OR "))


for name, header, found in [
    ("rust.tsv", ("库", "版本", "许可"), rust()),
    ("web.tsv", ("库", "版本", "许可", "用途"), web()),
]:
    rows = sorted(set(found))
    lines = ["\t".join(row) + "\n" for row in [header, *rows]]
    (HERE / name).write_text("".join(lines), encoding="utf-8", newline="\n")
    others = [row for row in rows if not permissive(row[2])]
    print(f"{name}：{len(rows)} 个；名单外的许可 {len(others)} 个")
    for row in others:
        print("  " + "  ".join(row))
