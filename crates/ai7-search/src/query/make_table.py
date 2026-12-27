"""由 Unicode 官方的 Unihan 数据生成 table.rs（繁简折叠表）。换 Unicode 版本时才需要跑。

用法：python make_table.py <Unihan_Variants.txt> > table.rs
数据在 https://www.unicode.org/Public/17.0.0/ucd/Unihan.zip 里。

取 kSimplifiedVariant、kTraditionalVariant，加上下面手写的常用异体字，归成一类，类里统一折成码位最小的那个。
归类宁可多并：多并只会让检索词的过检更严。
"""

import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", newline="\n")

# 通行繁体和旧字形里常见、上面两个字段却没有配上的字。每两个字一对。
# 整个并进 kSemanticVariant 会把意思不同的字也并掉，所以只列常用的。
EXTRA = """
游遊 净淨 占佔 周週 布佈 托託 叹歎 叹嘆 卧臥 凶兇 岩巖 吃喫 秘祕 雇僱 唇脣 涌湧 侄姪 泄洩 幸倖 炮砲
烟菸 床牀 群羣 峰峯 念唸 背揹 羡羨 只祇 梁樑 局侷 果菓 弦絃 杯盃 雕彫 佛彿 喻喩 遍徧 迹蹟 勋勳 你妳
它牠 疏疎 沉沈 坤堃 教敎 清淸 青靑 户戸 吴呉 尚尙 真眞 慎愼 兔兎 赞讚 升昇 痴癡 迭叠 麻蔴 席蓆 欲慾
扎紮 扎紥 蜡臘 仿倣 仿彷 协恊 参蔘 回廻 塚冢 搜蒐 捂摀 核覈 淡澹 凄淒 凄悽 冰氷 鹅鵞 略畧 够彀 鉴鑑
铺舖 馆舘 窗窻 窗牕 磷燐 蚓螾 耀燿 晃晄 喧諠 鸦鵶 玩翫 鼓皷 棋碁 棋棊 概槩 梅楳 蝶蜨 叫呌 吊弔 同仝
考攷 奔犇 粗麤 灾烖 昆崑 岳嶽 婿壻 妆粧 腼靦 剿勦 效効 勤懃
""".split()
parent = {}


def find(c):
    while parent.setdefault(c, c) != c:
        parent[c] = parent[parent[c]]
        c = parent[c]
    return c


def join(a, b):
    a, b = find(a), find(b)
    parent[max(a, b)] = min(a, b)


for a, b in EXTRA:
    join(ord(a), ord(b))

for line in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():
    if not line.startswith("U+"):
        continue
    code, field, value = line.split("\t")
    if field not in ("kSimplifiedVariant", "kTraditionalVariant"):
        continue
    for other in value.split():
        join(int(code[2:], 16), int(other.split("<")[0][2:], 16))

# 基本平面以外的字极少见，不收。
pairs = sorted((c, find(c)) for c in list(parent) if find(c) != c and c < 0x10000)
print("//! 由 `make_table.py` 按 Unicode 17.0.0 的 Unihan 数据和脚本里手写的异体字生成，不手改。")
print("//! © Unicode, Inc.，按 Unicode License V3 使用。")
print()
print("/// 左边的字折成右边的字，按左边从小到大排。")
print("#[rustfmt::skip]")
print("pub(super) const VARIANTS: &[(char, char)] = &[")
for at in range(0, len(pairs), 6):
    row = " ".join(f"('\\u{{{a:X}}}', '\\u{{{b:X}}}')," for a, b in pairs[at : at + 6])
    print(f"    {row}")
print("];")
