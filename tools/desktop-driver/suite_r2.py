"""`--suite r2` 的清单：长稿、文件、中断。照 docs/0.9/trials/r2-long-manuscript.md 末尾“欠着的”那几张表。

每一项写清量什么、怎么算过；做不了自动的，写清要人做什么、看什么，报告里记“没能验证”。
自动的几项，名字和驱动里 `bench.check` 写的一字不差，self-test 会对。
"""

import re
import sys
import tempfile
from collections import namedtuple
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.append(str(ROOT / "tools/perf"))
import budgets  # noqa: E402
import service  # noqa: E402

CHECKLIST = ROOT / "docs/0.9/trials/r2-long-manuscript.md"
NUMBERS = {"长稿": 1, "文件": 2, "中断": 3, "Mac": 4, "输入法": 5}
# 合成稿：10 万字和 100 万字，长段、短段各一份。每段约多少字和 tools/perf/long.py 一样。
SHAPES = {"long": 370, "short": 45}
SIZES = (100_000, 1_000_000)
# 换书看内存时另放进库里的三本公版样书。
SMALL_BOOKS = ["sample1", "luxun-nahan", "wujingzi-rulin-waishi"]

# 占桌面的几组，按这个顺序。`mac-own` 只有 Mac。
GROUPS = {"windows": ["long", "files", "interrupt", "ime-long"],
          "mac": ["long", "files", "interrupt", "mac-own", "ime-long"]}
# 一组最多跑几分钟。长稿要造库、开很多次，比别的久得多。
#
# 量时间的几项先等电脑闲下来，一次驱动一共最多等 30 分钟（`idle.rs`），`long` 和 `layout` 算在里面。
MINUTES = {"long": 75 + 30, "layout": 12 + 30, "files": 15, "interrupt": 20, "mac-own": 15, "ime-long": 20}

BOTH = ("windows", "mac")
# `row` 是清单表里“项”那一栏。`group` 是空的，就是要人做的。
Item = namedtuple("Item", "kind row name on group measure passes")


def auto(kind, row, group, name, measure, passes, on=BOTH):
    return Item(kind, row, name, on, group, measure, passes)


def hand(kind, row, name, do, look, on=BOTH):
    return Item(kind, row, name, on, None, do, look)


def both(name, scale=1):
    """这一项在 Windows、Mac 上的预算。"""
    return [f"{budgets.limit(platform, name) / scale:g}" for platform in ("windows", "mac")]


CALM = "先量 10 秒，盘队列小于 3、处理器低于 90% 才开始，Mac 上只看处理器；一共最多等 30 分钟，还忙或者量不出来，记“没能验证”"
KEYS = "短段或长段 100 万字稿，在开头、中间、末尾各按 60 下，三轮，每轮取按下到画出的 95%，记下量到几下。" + CALM
BUDGET = "每轮量到 60 下才算数，最差一轮不超过 Windows {} 毫秒、Mac {} 毫秒"
LONG_BUDGET = BUDGET.format(*both("long.key_p95"))
# 只有 Windows 另定过（assumptions 第 147 条）。
SHORT_BUDGET = BUDGET.format(f"{budgets.limit('windows', 'million_short.key_p95'):g}", both("long.key_p95")[1])
FIRST, AGAIN, SHOWN, GROWTH = (both(f"long.{name}", 1000) for name in ("first", "again", "shown", "shown_growth"))
OPENED = (f"从启动到能编辑：Windows 头一次不超过 {FIRST[0]} 秒、再打开 {AGAIN[0]} 秒，Mac {FIRST[1]} 秒、{AGAIN[1]} 秒；"
          f"重新载入（不含开窗口和启动服务）不超过 {SHOWN[0]} 秒；两样 100 万字比 10 万字都最多多用 {GROWTH[0]} 秒")
PLACES = ("开头", "中间", "末尾")
MEMORY = ("库里只有百万字稿时，记刚打开、打过字滚过；关掉放进三本样书，重开点到百万字稿，"
          "记再开两本换来换去、换到第四本；第四本每 5 秒量一次，到回落为止，最多等 60 秒，等了几秒写进结果。记的都是整组进程")
MEMORY_PASSES = "记下数字，问 Owner 预算怎么定；换到第四本时比换着三本时少"

ITEMS = [
    auto("长稿", "按键", "long", "按键：长段 100 万字", KEYS + "。长段三处", LONG_BUDGET),
    *(auto("长稿", "按键", "long", f"按键：短段 100 万字{place}", f"{KEYS}。短段{place}，单列（assumptions 第 147 条）", SHORT_BUDGET)
      for place in PLACES),
    auto("长稿", "内存", "long", "内存：长段 100 万字打开、打字滚动、换书", "长段。" + MEMORY, MEMORY_PASSES),
    auto("长稿", "内存", "long", "内存：短段 100 万字打开、打字滚动、换书", "短段。" + MEMORY, MEMORY_PASSES),
    auto("长稿", "打开", "long", "打开：10 万字和 100 万字，头一次和再打开",
         "长段、短段各两种长度，各打开两次（头一次、再打开）：记从启动到能编辑，接着记页面重新载入到能编辑。" + CALM,
         OPENED),
    auto("长稿", "位置", "long", "位置：100 万字稿末尾，重开还是那一行",
         "滚到 100 万字稿末尾（长段、短段），核对光标在最后一段的最后面，关掉重开",
         "读着的还是同一段同一个字，高低差不超过 2 像素，过一秒不跳"),
    auto("文件", "选稿件", "files", "选稿件：对话框、过滤、取消和选中",
         "“导入新书”里点“选择文件”，取消一次，再选一个公版样书",
         "对话框挡在窗口前面，只列 Word 文件（Mac 上过滤要人看）；取消了页面不变；选了以后列出章节"),
    hand("文件", "选稿件", "选稿件：Mac 上只列 Word 文件", "“导入新书”里点“选择文件”，看对话框里别的文件", "非 Word 文件点不动", on=("mac",)),
    auto("文件", "存备份、选备份包", "files", "备份：写备份和核对备份包",
         "设置页写备份，只换到自己的文件夹、不改建议的名字，再选它核对；旧版默认位置指到一个空目录",
         "只写出一个文件，名字以 AI7备份- 开头、后缀 zip（建议名显示扩展名的也是 zip）；是完整的 zip；"
         "核对的结果里列出这本书"),
    auto("文件", "选文件夹", "files", "旧版导入：选文件夹",
         "“从旧版导入”点“选文件夹”，取消一次，再选自拟的空文件夹；旧版默认位置指到另一个空文件夹",
         "路径填进框里，马上开始看，看完说的和服务对这个文件夹的答复一致；取消了页面不变"),
    hand("文件", "拖进来", "拖进来", "从资源管理器、访达拖一个 .docx；再试两个一起、一张图片、一个文件夹、带中文和空格的长路径",
         "一个稿件直接到导入页；其余只说一句，留在原处"),
    auto("文件", "拖字", "files", "拖字：松手不当成拖文件", "稿件里选中三个字，拖到下面松手",
         "真的拖起来了；还在这本书上，稿件里的字没有变；页面没有收到落下的事件时什么提示都没有", on=("windows",)),
    hand("文件", "拖字", "拖字（Mac）", "在稿件里选中几个字，拖到别处松手", "不出“只能拖 Word 文件”，稿件里的字没有变", on=("mac",)),
    auto("中断", "页面进程没了", "interrupt", "页面进程没了",
         "打几个字马上结束渲染进程；Windows 上 10 秒内再结束一次",
         "自己重新装入，字一个不少，只存一次；第二次不再装，点关闭关得掉"),
    auto("中断", "浏览器主进程没了", "interrupt", "浏览器主进程没了",
         "结束 msedgewebview2.exe 的主进程，关掉重开", "关得掉，重开后字在", on=("windows",)),
    auto("中断", "服务没了", "interrupt", "服务没了",
         "打字途中结束 ai7-backend，接上后再结束一次", "照样能打，接上后只存一次；第二次停下，能另存，能直接关"),
    auto("中断", "关窗口", "interrupt", "关窗口：批注写到一半",
         "新加的批注写到一半点关闭，三个按钮各走一次",
         "先问；“回去接着写”落在那一条上；“先关，下次接着写”重开还在；“不要这些字，直接关”重开没有了"),
    auto("中断", "关窗口", "interrupt", "关窗口：回复写到一半", "卡片里的回复写到一半点关闭，三个按钮各走一次", "同上"),
    auto("中断", "关窗口", "interrupt", "关窗口：⌘Q 同样先问", "批注写到一半按 ⌘Q", "先问，不直接退出", on=("mac",)),
    auto("中断", "关到一半页面崩了", "interrupt", "关到一半页面崩了",
         "打几个字点关闭，马上结束渲染进程；装好后过 5 秒打几个字再点关闭",
         "第二次还是先问页面、先存字，字都在"),
    auto("Mac", "打印", "mac-own", "打印：按钮和 ⌘P 各存一份 PDF", "“打印”按钮和 ⌘P 各把长稿存成 PDF",
         "两份页数相同、嵌的是随包字体（边距和断字另有人看）", on=("mac",)),
    hand("Mac", "打印", "打印：边距和断字", "翻一遍上一项存出来的两份 PDF（在结果目录里）", "四边有页边距，每一页都有字，没有断在字中间的", on=("mac",)),
    auto("Mac", "快捷键", "mac-own", "快捷键：只认 ⌘", "⌘Z、⌘S、⌘F 各按一次，再按 Ctrl 加这几个键",
         "⌘ 的起作用，Ctrl 的没有反应", on=("mac",)),
    auto("输入法", "真的输入法", "ime-long", "真实拼音：两截交界和百万字稿开头",
         "短段 100 万字稿的开头和第 128、129 段：组字选词、组字中退格、中途切走再回来", "字不丢、不重"),
    hand("输入法", "真的输入法", "真的输入法：候选框", "在开头和第 128、129 段用拼音组字，看候选框", "候选框跟着光标"),
]

# 量时间的几行：驱动里要用 `check_timed`，电脑忙时不量。
TIMED = {"按键", "打开"}


def books():
    """合成稿的名字、每段字数、总字数。"""
    return [(f"synthetic-{shape}-{size}", length, size) for shape, length in SHAPES.items() for size in SIZES]


def make_books(folder):
    """造四份合成稿放进 `folder`，返回路径。用完由调用的人连目录删掉。"""
    made = []
    for name, length, size in books():
        path = Path(folder) / f"{name}.docx"
        service.synthetic(path, size, length)
        made.append(path)
    return made


def by_hand(platform):
    """要人做的几项，记“没能验证”，写明做什么、看什么。"""
    return [{"item": NUMBERS[one.kind], "name": one.name, "result": "unverified",
             "detail": f"要人做：{one.measure}。看：{one.passes}"}
            for one in ITEMS if one.group is None and platform in one.on]


# 驱动里登记一项检查的写法：行首，前面至多一个 cfg。
CHECK = re.compile(r'^[ \t]*(?:#\[cfg\(([^\]]*)\)\]\s*)?bench\.(check|check_timed)\(\s*\d+,\s*"([^"]+)"', re.M)
CFG = {"": BOTH, "windows": ("windows",), 'target_os = "macos"': ("mac",)}
# `main.rs` 里两个平台各有一张分组表。
TABLES = {"windows": "#[cfg(windows)]\nfn run(", "mac": '#[cfg(target_os = "macos")]\nfn run('}


def registered(sources, group, platform):
    """驱动的这一组在这个平台上会做哪几项。"""
    table = re.search(re.escape(TABLES[platform]) + r".*?^\}", sources["main.rs"], re.M | re.S)
    assert table, f"main.rs 里找不到 {platform} 的分组表"
    called = re.search(rf'^\s*"{group}" => (\w+)::(\w+)\(bench\)', table[0], re.M)
    assert called and group in MINUTES, f"驱动 {platform} 的分组表里没有这一组：{group}"
    module, function = called.groups()
    body = re.search(rf"^pub fn {function}\(bench: &mut Bench\) \{{\n(.*?)^\}}", sources[f"{module}.rs"], re.M | re.S)
    assert body, f"{module}.rs 里找不到 {function}"
    found = []
    for cfg, how, name in CHECK.findall(body[1]):
        assert cfg in CFG, f"{name} 的 cfg 看不懂：{cfg}"
        timed = any(one.name == name and one.row in TIMED for one in ITEMS)
        assert (how == "check_timed") == timed, f"{name}：量时间的才先等电脑闲，用 check_timed"
        if platform in CFG[cfg]:
            found.append(name)
    return found


def check_driver(sources):
    """驱动里写的和清单对得上：每个平台、每一组，一项不少，一项不多。"""
    for platform in BOTH:
        for group in GROUPS[platform]:
            found = set(registered(sources, group, platform))
            wanted = {one.name for one in ITEMS if one.group == group and platform in one.on}
            assert found == wanted, f"{platform} 的 {group} 组：驱动里少了 {wanted - found}，多了 {found - wanted}"


WEB = ROOT / "web/src"
SHELL = ROOT / "desktop/src"
# 驱动里拿页面上的话去等、去点的几种写法：函数名、话是第几个参数、要不要整句一样（按钮和状态要）。
CALLS = {"click_button": (1, True), "click_when_there": (2, True), "wait_status": (0, True),
         "type_into": (2, True), "wait_notice": (0, False), "wait_text": (1, False), "shows": (1, False)}
TEXT = r'"((?:[^"\\\n]|\\.)*)"'
# 别的写法：在读屏或页面全文里找一句、整行比一句、按页面里的状态比、把页面上的名字存进 `label`。
ELSEWHERE = [
    (rf'(?:words\((?:app\.window|window|to)\)|body\([^()]*\))[^;{{}}]*?\.contains\(\s*({TEXT}|[A-Z_]+\b)', False),
    (rf'line == ({TEXT})', True),
    (r"textContent === ('[^'{]+')", True),
    (r"getAttribute\('aria-label'\) === ('[^'{]+')", True),
]
# 弹框里的话写在壳里，不在页面上。
DIALOG = ("refused", 3)


def code_of(source):
    """去掉注释行和测试模块。"""
    source = re.split(r"\n#\[cfg\((?:all\()?test[^\n]*\n(?:pub )?mod tests \{", source)[0]
    return re.sub(r"(?m)^\s*//.*$", "", source)


def arguments(source, at):
    """从 `at` 这个左括号起，最外一层的各个参数。"""
    found, depth, begun = [], 0, at + 1
    for one in re.finditer(rf"{TEXT}|[(\[{{)\]}},]", source[at:]):
        here, mark = at + one.start(), one[0]
        if mark in ("(", "[", "{"):
            depth += 1
        elif mark in (")", "]", "}"):
            depth -= 1
            if depth == 0:
                return found + [source[begun:here].strip()]
        elif mark == "," and depth == 1:
            found.append(source[begun:here].strip())
            begun = here + 1
    return found


def wanted_words(sources):
    """驱动等的话和选择器：(种类, 那一句, 在哪个文件)。参数是变量的是通用的小函数，话在叫它的地方。"""
    codes = {name: code_of(source) for name, source in sources.items()}
    consts = {}
    for code in codes.values():
        consts.update(re.findall(rf"const ([A-Z_]+): &str = {TEXT};", code))
    found = set()

    def add(kind, said, where):
        if said[:1] in ('"', "'"):
            said = said[1:-1]
        elif re.fullmatch(r"[A-Z_]+", said):
            assert said in consts, f"{where} 用了认不出的常量 {said}"
            said = consts[said]
        else:
            return
        if said and "{" not in said:
            found.add((kind, said, where))

    for name, code in codes.items():
        for call, (nth, whole) in CALLS.items():
            for one in re.finditer(rf"(?<![\w])(?<!fn ){call}\(", code):
                given = arguments(code, one.end() - 1)
                assert len(given) > nth, f"{name} 的 {call} 认不出参数"
                add("整句" if whole else "话", given[nth], name)
        for one in re.finditer(rf"(?<![\w])(?<!fn ){DIALOG[0]}\(", code):
            given = arguments(code, one.end() - 1)
            if len(given) > DIALOG[1]:
                add("弹框", given[DIALOG[1]], name)
        for pattern, whole in ELSEWHERE:
            for one in re.finditer(pattern, code):
                add("整句" if whole else "话", one[1], name)
        for one in re.finditer(r"let label = [^;]*;", code):
            for said in re.findall(TEXT, one[0]):
                add("整句", f'"{said}"', name)
        # 选择器写在 Rust 的字符串里，引号前面可能带反斜杠。
        plain = code.replace('\\"', '"')
        for said in re.findall(r"(?<=\.)ai7-[a-z0-9-]+(?![\w-])", " ".join(re.findall(r"(?:querySelector(?:All)?|closest)\('[^']*'\)", plain))):
            found.add(("类名", said, name))
        for attribute, said in re.findall(r'\[(role|aria-label|aria-labelledby)="?([^"\]{}]+)"?\]', plain):
            found.add((attribute, said, name))
    return found


def missing_words(sources, web, shell):
    """页面（弹框的话看壳）里找不到的。"""
    missing = []
    for kind, said, where in sorted(wanted_words(sources)):
        quoted = re.escape(said)
        if kind == "话":
            there = said in web
        elif kind == "弹框":
            there = said in shell
        elif kind == "整句":
            there = re.search(rf"""["'`>}}]\s*{quoted}\s*["'`<{{]""", web)
        elif kind == "类名":
            there = re.search(rf"(?<![\w-]){quoted}(?![\w-])", web)
        elif kind == "aria-label":
            there = re.search(rf"""["'`]{quoted}["'`]""", web)
        else:
            there = f'{kind}="{said}"' in web
        if not there:
            missing.append(f"{where} 等的{kind}“{said}”")
    return missing


def read_all(folder, *endings):
    """这个目录里的源码连在一起，不要生成的那些。"""
    return "\n".join(path.read_text(encoding="utf-8") for path in sorted(folder.rglob("*"))
                     if path.suffix in endings and "generated" not in path.parts)


def check_words(sources):
    """页面上改了话、换了选择器，工具没有跟上，这里就红。"""
    web, shell = read_all(WEB, ".ts", ".tsx"), read_all(SHELL, ".rs")
    missing = missing_words(sources, web, shell)
    assert not missing, "页面上已经没有了：" + "；".join(missing)
    wanted = wanted_words(sources)
    # 认写法的规则坏了，会变成什么都没查。
    kinds = {kind for kind, _, _ in wanted}
    assert kinds == {"整句", "话", "弹框", "类名", "role", "aria-label", "aria-labelledby"}, kinds
    assert len(wanted) > 60, f"只认出 {len(wanted)} 处"
    for old, new in (("先关，下次接着写", "先关上，下回再写"), ('"回复内容"', '"回复的话"'), ("后台服务接连中断", "后台服务老是断"),
                     ('aria-labelledby="ai7-legacy"', 'aria-labelledby="ai7-old"'), ('"查找内容"', '"要找的字"'),
                     ("ai7-editor", "ai7-manuscript"), ('"已保存"', '"存好了"'), ("还没有书", "书库是空的")):
        assert old in web, f"这条自检要跟着页面改：{old}"
        assert missing_words(sources, web.replace(old, new), shell), f"页面上“{old}”改了，应当查得出来"


def not_run(platform, results, group=None, only=None):
    """该跑的几项里没有交回来结果的。整组没有做的（没有约好桌面），记“没能验证”，别的记失败。"""
    back = {one["name"] for one in results}
    skipped = {one["name"]: one["detail"] for one in results if one["result"] == "unverified"}
    lost = []
    for one in ITEMS:
        asked = group in (None, one.group) and (not only or only in one.name)
        if one.group is None or platform not in one.on or not asked or one.name in back:
            continue
        why = skipped.get(f"{one.group} 这一组")
        lost.append({"item": NUMBERS[one.kind], "name": one.name, "result": "unverified" if why else "fail",
                     "detail": f"没有跑：{why}" if why else "没有跑"})
    return lost


def rows():
    """清单里要做的几行，加上表外面的“真的输入法”。"""
    text = CHECKLIST.read_text(encoding="utf-8").split("## 欠着的", 1)[1]
    found = [line.split("|")[1].strip() for line in text.splitlines()
             if line.startswith("|") and not line.startswith("|-") and line.split("|")[1].strip() not in ("项", "")]
    return set(found) | set(re.findall(r"^\*\*(真的输入法)\*\*", text, re.M))


def self_test():
    """不连测试机：清单和文档、驱动对得上，四份合成稿字数对、解得开。"""
    missing, extra = rows() - {one.row for one in ITEMS}, {one.row for one in ITEMS} - rows()
    assert not missing and not extra, f"清单和文档对不上：漏了 {missing}，多了 {extra}"
    assert len({one.name for one in ITEMS}) == len(ITEMS), "名字重了"
    for one in ITEMS:
        assert one.measure and one.passes and set(one.on) <= set(BOTH), one.name
        assert one.group is None or all(one.group in GROUPS[platform] for platform in one.on), one.name

    src = ROOT / "tools/desktop-driver/src"
    sources = {path.relative_to(src).as_posix(): path.read_text(encoding="utf-8") for path in src.rglob("*.rs")}
    check_driver(sources)
    check_words(sources)
    budgets.self_test()
    # 两张分组表分开看：只从一边拿掉一组，只有那一边查得出来。
    main = sources["main.rs"]
    for platform, group in (("windows", "files"), ("mac", "files")):
        head = main.index(TABLES[platform])
        line = f'"{group}" => files::run(bench),'
        at = main.index(line, head)
        broken = sources | {"main.rs": main[:at] + main[at + len(line):]}
        other = "mac" if platform == "windows" else "windows"
        registered(broken, group, other)
        try:
            registered(broken, group, platform)
        except AssertionError:
            continue
        raise AssertionError(f"{platform} 的分组表里拿掉 {group}，应当查得出来")
    # 驱动里少了、多了、只在一个平台编的，都要查得出来。
    service_check = 'bench.check(3, "服务没了", service_gone);'
    for what, broken in (
        ("改了名", service_check.replace('"服务没了"', '"服务没啦"')),
        ("只在 Mac 上编", '#[cfg(target_os = "macos")]\n    ' + service_check),
        ("多了一项", service_check + '\n    bench.check(3, "清单里没有的", service_gone);'),
        ("注释掉了", "// " + service_check),
        ("当成量时间的", service_check.replace("check(", "check_timed(")),
    ):
        assert service_check in sources["interrupt.rs"], "这条自检要跟着驱动改"
        try:
            check_driver(sources | {"interrupt.rs": sources["interrupt.rs"].replace(service_check, broken)})
        except AssertionError:
            continue
        raise AssertionError(f"驱动里“服务没了”{what}，应当查得出来")

    # 一组只交回一项，其余的要记失败。
    back = [{"name": "按键：长段 100 万字", "result": "pass"}]
    lost = not_run("windows", back, "long")
    assert [one["result"] for one in lost] == ["fail"] * 7, lost
    assert len(not_run("windows", [], "long", "内存")) == 2
    unbooked = not_run("mac", [{"name": "long 这一组", "result": "unverified", "detail": "没有约"}], "long")
    assert unbooked and {one["result"] for one in unbooked} == {"unverified"}, unbooked

    for place in PLACES:
        assert [one.on for one in ITEMS if one.name == f"按键：短段 100 万字{place}"] == [BOTH], f"短段百万字稿的{place}要单列"
    assert "Windows 25 毫秒、Mac 16.7 毫秒" in SHORT_BUDGET and "Windows 12 毫秒" in LONG_BUDGET, (SHORT_BUDGET, LONG_BUDGET)
    calm = "bench.check_timed(1, \"打开：10 万字"
    assert calm in sources["long.rs"], "这条自检要跟着驱动改"
    try:
        check_driver(sources | {"long.rs": sources["long.rs"].replace(calm, calm.replace("check_timed", "check"))})
    except AssertionError:
        pass
    else:
        raise AssertionError("量时间的一项不先等电脑闲，应当查得出来")
    assert [size for _, _, size in books()] == [100_000, 1_000_000] * 2

    with tempfile.TemporaryDirectory() as folder:
        for path, (name, length, size) in zip(make_books(folder), books()):
            paragraphs = service.unpack(path)
            assert path.stem == name and sum(map(len, paragraphs)) == size, (name, "字数不对")
            # 驱动要在第 128、129 段组字。
            assert length > 45 or len(paragraphs) > 129, (name, "段数太少")
    print(f"清单 {len(ITEMS)} 项（要人做的 {sum(one.group is None for one in ITEMS)} 项），四份合成稿解得开")
