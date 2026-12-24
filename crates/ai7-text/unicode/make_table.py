"""由 Unicode 官方数据生成 src/grapheme/table.rs。换 Unicode 版本时才需要跑。

用法：python make_table.py <数据目录> > ../src/grapheme/table.rs
数据目录里要有 https://www.unicode.org/Public/17.0.0/ucd/ 下的四个文件：
auxiliary/GraphemeBreakProperty.txt、auxiliary/GraphemeBreakTest.txt、
emoji/emoji-data.txt、DerivedCoreProperties.txt。
换版本后要用 GraphemeBreakTest.txt 全量核对：
AI7_GRAPHEME_TEST=<该文件的绝对路径> cargo test -p ai7-text -- --ignored official
"""

import re
import sys
from pathlib import Path

folder = Path(sys.argv[1])
sys.stdout.reconfigure(encoding="utf-8", newline="\n")


def read(name, wanted):
    """{码位: 类别}。wanted 把文件里的属性名换成表里的类别。"""
    found = {}
    for line in (folder / name).read_text(encoding="utf-8").splitlines():
        fields = [f.strip() for f in line.split("#")[0].split(";")]
        if len(fields) < 2 or (kind := wanted.get("=".join(fields[1:]))) is None:
            continue
        first, _, last = fields[0].partition("..")
        for code in range(int(first, 16), int(last or first, 16) + 1):
            found[code] = kind
    return found


classes = read(
    "GraphemeBreakProperty.txt",
    {
        "CR": "Cr",
        "LF": "Lf",
        "Control": "Control",
        "Extend": "Extend",
        "ZWJ": "Joiner",
        "Regional_Indicator": "Regional",
        "Prepend": "Prepend",
        "SpacingMark": "Spacing",
        "L": "HangulL",
        "V": "HangulV",
        "T": "HangulT",
    },
)
linkers = read("DerivedCoreProperties.txt", {"InCB=Linker": 1})
extends = read("DerivedCoreProperties.txt", {"InCB=Extend": 1})
consonants = read("DerivedCoreProperties.txt", {"InCB=Consonant": "Consonant"})
pictures = read("emoji-data.txt", {"Extended_Pictographic": "Picture"})

# 代码靠这三条省掉一张表，数据变了要在这里停下。
assert all(classes[c] == "Extend" for c in linkers)
assert {c for c, k in classes.items() if k in ("Extend", "Joiner")} - set(linkers) - {0x200C} == set(extends)
assert not (set(classes) & set(consonants) or set(classes) & set(pictures) or set(consonants) & set(pictures))
table = {**classes, **consonants, **pictures, **{c: "Linker" for c in linkers}}

ranges = []
for code in sorted(table):
    if ranges and ranges[-1][1] == code - 1 and ranges[-1][2] == table[code]:
        ranges[-1][1] = code
    else:
        ranges.append([code, code, table[code]])

version = re.search(r"-(\d+\.\d+\.\d+)\.txt", (folder / "GraphemeBreakProperty.txt").read_text(encoding="utf-8"))[1]
print(f"""//! 由 `unicode/make_table.py` 生成，不要手改。
//!
//! 数据取自 Unicode {version} 的 GraphemeBreakProperty、emoji-data 和 DerivedCoreProperties，
//! © Unicode, Inc.，许可见 <https://www.unicode.org/terms_of_use.html>。

use super::Class::{{self, *}};

/// 首码位、末码位、类别，按码位升序，互不重叠。没列到的都是普通字。
#[rustfmt::skip]
pub(super) const TABLE: &[(u32, u32, Class)] = &[""")
row = "   "
for first, last, kind in ranges:
    item = f" (0x{first:X}, 0x{last:X}, {kind}),"
    if len(row) + len(item) > 100:
        print(row)
        row = "   "
    row += item
print(row)
print("];")
