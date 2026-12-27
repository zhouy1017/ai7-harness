"""由 Unicode 官方的 Unihan 数据生成 table.rs（繁简折叠表）。换 Unicode 版本时才需要跑。

用法：python make_table.py <Unihan_Variants.txt> > table.rs
数据在 https://www.unicode.org/Public/17.0.0/ucd/Unihan.zip 里。

只取 kSimplifiedVariant 和 kTraditionalVariant，互为繁简的归成一类，类里统一折成码位最小的那个。
归类宁可多并：多并只会让检索词的过检更严。
"""

import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", newline="\n")
parent = {}


def find(c):
    while parent.setdefault(c, c) != c:
        parent[c] = parent[parent[c]]
        c = parent[c]
    return c


for line in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():
    if not line.startswith("U+"):
        continue
    code, field, value = line.split("\t")
    if field not in ("kSimplifiedVariant", "kTraditionalVariant"):
        continue
    for other in value.split():
        a, b = find(int(code[2:], 16)), find(int(other.split("<")[0][2:], 16))
        parent[max(a, b)] = min(a, b)

# 基本平面以外的字极少见，不收。
pairs = sorted((c, find(c)) for c in list(parent) if find(c) != c and c < 0x10000)
print("//! 由 `make_table.py` 按 Unicode 17.0.0 的 Unihan 数据生成，不手改。")
print("//! © Unicode, Inc.，按 Unicode License V3 使用。")
print()
print("/// 左边的字折成右边的字，按左边从小到大排。")
print("#[rustfmt::skip]")
print("pub(super) const VARIANTS: &[(char, char)] = &[")
for at in range(0, len(pairs), 6):
    row = " ".join(f"('\\u{{{a:X}}}', '\\u{{{b:X}}}')," for a, b in pairs[at : at + 6])
    print(f"    {row}")
print("];")
