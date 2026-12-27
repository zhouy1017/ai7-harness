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
# 会把两个常用简体字并到一起的不收，如“閤”会并掉“合”和“阁”。
EXTRA = """
游遊 净淨 占佔 周週 布佈 托託 叹歎 叹嘆 卧臥 凶兇 岩巖 吃喫 秘祕 雇僱 唇脣 涌湧 侄姪 泄洩 幸倖 炮砲 烟菸 床牀 群羣 峰峯 念唸 背揹 羡羨 只祇
梁樑 局侷 果菓 弦絃 杯盃 雕彫 佛彿 喻喩 遍徧 迹蹟 勋勳 你妳 它牠 疏疎 沉沈 坤堃 教敎 清淸 青靑 户戸 吴呉 尚尙 真眞 慎愼 兔兎 赞讚 升昇 痴癡
迭叠 麻蔴 席蓆 欲慾 扎紮 扎紥 蜡臘 仿倣 仿彷 协恊 参蔘 回廻 塚冢 搜蒐 捂摀 核覈 淡澹 凄淒 凄悽 冰氷 鹅鵞 略畧 够彀 鉴鑑 铺舖 馆舘 窗窻 窗牕
磷燐 蚓螾 耀燿 晃晄 喧諠 鸦鵶 玩翫 鼓皷 棋碁 棋棊 概槩 梅楳 蝶蜨 叫呌 吊弔 同仝 考攷 奔犇 粗麤 灾烖 昆崑 岳嶽 婿壻 妆粧 腼靦 剿勦 效効 勤懃
卫衞 艳豔 面麪 湿溼 污汙 碱鹼 叙敍 棱稜 杠槓 巨鉅 台枱 咨諮 檐簷 皂皁 炼鍊 链鍊 瓮甕 熏燻 熏薰 蝎蠍 彩綵 袅嫋 虱蝨 啮齧 腌醃 扣釦 炖燉 哗譁
痹痺 尝嚐 仑崙 亘亙 戚慼 喂餵 娴嫺 曲麴 针鍼 溪谿 夫伕 铲剷 哄鬨 咽嚥 毁譭 毁燬 抬擡 酸痠 愈癒 昵暱 挨捱 雕鵰 荫廕 个箇 凌淩 拐柺 苏甦 僵殭
并幷 沾霑 泛氾 胄冑 恤卹 抵牴 牦犛 修脩 暗闇 宁甯 俊儁 即卽 既旣 庵菴 升陞 查査 娘孃 术朮 拐枴 埙壎 跖蹠 膻羶 汇滙 糊餬 苔薹 鲇鯰 噪譟 睾睪
腭顎 粽糉 侭儘 浚濬 录彔 蚝蠔 裥襉 谥諡 镢钁 糍餈 咒呪 璇璿 皋皐 私俬 滟灩 堤隄 碰掽 郎郞 暖煖 窑窰 琅瑯 妒妬 妊姙 雁鴈 并竝 遁遯 厩廏 胸胷
胁脇 仙僊 俯俛 俯頫 偷偸 剑劒 劫刼 劫刧 券劵 卮巵 吝悋 吟唫 哲喆 址阯 坑阬 垛垜 姊姉 孽孼 寓庽 岛嶋 岛嶌 峨峩 崖厓 帆颿 愧媿 憩憇 懒嬾 扯撦
拿拏 捆綑 捶搥 掩揜 携擕 斗鬬 斗鬭 旗旂 村邨 柏栢 柿柹 梨棃 棹櫂 楠柟 楠枏 款欵 歌謌 法灋 焊銲 焰燄 煮煑 熔鎔 燕鷰 狸貍 猿猨 猿蝯 瓶缾 砖甎
碗盌 碗椀 秋秌 稿稾 窥闚 管筦 箸筯 翻飜 翻繙 耕畊 船舩 蕊蘂 蕊蕋 辉煇 辞辤 邻隣 酬酧 酬醻 霓蜺 霸覇 鞋鞵 麟麐 坛壜 历厤 克尅 岩嵒 雕琱 凭凴
剩賸 吞呑 喂餧 回囘 圆圎 塔墖 墩墪 寇冦 实寔 宝寳 岁嵗 庄荘 强彊 彝彜 德悳 德惪 怪恠 总縂 总摠 拓搨 拖拕 拗抝 挪挼 朵朶 杯桮 桌槕 梅槑 概槪
橹艣 浙淛 溯泝 溯遡 漆桼 炉鑪 熙煕 熙熈 珍珎 琴琹 璃琍 甜甛 留畱 盖葢 盘槃 睹覩 祀禩 稚穉 稚稺 笑咲 策筞 粘黏 绪緖 绵緜 羹羮 翠翆 莓苺 蓑簑
虎乕 蛇虵 蚊蚉 蜂蠭 裤袴 视眎 躬躳 躲躱 采寀 野埜 铁銕 镇鎭 阔濶 阴隂 韭韮 飘飃 鳖鼈 冤寃 吻脗 呆獃 凡凢 丘坵 乃迺 乃廼 俞兪 傲慠 函凾
厄戹 厄阨 叟叜 和龢 和咊 善譱 器噐 妙玅 姻婣 宴讌 宴醼 富冨 察詧 廉亷 往徃 救捄 敕勅 时旹 昆崐 映暎 最冣 松枀 柳桺 欣訢 洛雒 照炤 犁犂 皓皜
皓暠 盏琖 筒筩 绸紬 罪辠 腿骽 舞儛 草艸 蛙鼃 裸躶 裸臝 褒襃 迫廹 逃迯 锁鏁 雍雝 雷靁 额頟 娱娯 屏屛 巡廵 幕幙 彷徬 捏揑 收収 明朙 暂蹔 构搆
枪鎗 棕椶 氓甿 洁絜 涩澁 眯瞇 筋觔 罐鑵 膝厀 葬塟 衔啣 裙帬 诉愬 踩跴 辣辢 逼偪 锄耡 锤鎚 闹閙 颓穨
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
