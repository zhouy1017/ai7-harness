"""出一套待试的 Word 文件；测试机上用 Word、WPS 改过存盘以后核对。

  python tools/word-wps/run.py make --out <目录>    出稿，连同测试机上要用的脚本、说明、补试工具；不覆盖已有的出稿
  python tools/word-wps/run.py check --out <目录>   核对 <目录>/returned 里拷回来的文件，一张表
  python tools/word-wps/run.py self-test

本工具不启动 Word 或 WPS；启动它们的只有测试机上的 drive.ps1。怎么做见 steps.md。
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SENT = ("zini", "yangshu")
# 每份出稿该拿回这几份。
ROUNDS = ("word.open", "word.edit", "wps.open", "wps.edit")
# 出稿时一起写出的清单：文件名和里头有什么。
LIST = "drafts.tsv"
# drive.ps1 只认这个标记文件；它要在测试机上手工建，出稿工具不生成。
MARKER = "test-machine.txt"


class Stop(Exception):
    pass


def example() -> Path:
    """编出核对程序，返回它在哪儿。"""
    done = subprocess.run(
        ["cargo", "build", "-q", "--locked", "-p", "ai7-docx", "--example", "word_wps", "--message-format=json-render-diagnostics"],
        cwd=ROOT, stdout=subprocess.PIPE, encoding="utf-8",
    )
    if done.returncode:
        raise Stop("核对程序编不出来，原因见上面的编译输出。")
    for line in done.stdout.splitlines():
        message = json.loads(line)
        if message.get("reason") == "compiler-artifact" and message["target"]["name"] == "word_wps":
            return Path(message["executable"])
    raise Stop("编译过了却没找到核对程序。")


def run(program: Path, *arguments: str, cwd: Path) -> str:
    done = subprocess.run([str(program), *arguments], cwd=cwd, capture_output=True, encoding="utf-8", errors="replace")
    if done.returncode:
        raise Stop(done.stderr.strip() or "核对程序没跑成。")
    return done.stdout


def private_places() -> list[str]:
    """编出来的程序里可能写着的本机目录：依赖和本仓库的源码、调试符号都在这几处底下。"""
    home = Path.home()
    places = [ROOT, Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")).resolve(),
              Path(os.environ.get("CARGO_HOME", home / ".cargo")), home]
    # 长的先换，免得家目录先把它里面的换掉一半。
    return sorted({str(one) for one in places}, key=len, reverse=True)


def place_pattern(place: str) -> bytes:
    """这个目录的两种斜杠写法。"""
    return rb"[\\/]".join(re.escape(part.encode()) for part in re.split(r"[\\/]", place))


def without_private_places(program: bytes) -> bytes:
    """换成一样长的下划线：长度不变，程序照样能跑。"""
    for place in private_places():
        program = re.sub(place_pattern(place), lambda found: b"_" * len(found[0]), program, flags=re.IGNORECASE)
    return program


def make(program: Path, out: Path) -> str:
    out.mkdir(parents=True, exist_ok=True)
    said = run(program, "make", ".", cwd=out)
    for one in (HERE / "drive.ps1", HERE / "steps.md", program):
        shutil.copy2(one, out / one.name)
    # 要拷去测试机的程序里不带开发机的路径。
    (out / program.name).write_bytes(without_private_places(program.read_bytes()))
    return said + "已放好出稿、drive.ps1、steps.md 和补试用的核对程序。把整个目录拷到测试机。\n"


def opens_table(out: Path) -> str:
    """drive.ps1 只打开不存那一遍记下的：哪份打得开。"""
    said: dict[str, dict[str, str]] = {}
    for app in ("word", "wps"):
        log = out / "returned" / f"opens.{app}.txt"
        if not log.is_file():
            continue
        for line in log.read_text(encoding="utf-8-sig", errors="replace").splitlines():
            name, _, rest = line.partition("\t")
            verdict, _, words = rest.partition("\t")
            cell = f"{verdict}：{words}" if words else verdict
            said.setdefault(name, {})[app] = cell.replace("|", " ")
    table = "哪份打得开（只打开、不存、关掉）：\n\n| 文件 | 里头有什么 | Word | WPS |\n|---|---|---|---|\n"
    for line in (out / LIST).read_text(encoding="utf-8").splitlines():
        name, _, about = line.partition("\t")
        found = said.get(name, {})
        table += f"| {name} | {about} | {found.get('word', '未测')} | {found.get('wps', '未测')} |\n"
    return table


def check(program: Path, out: Path) -> str:
    if not all((out / name).is_file() for name in (*(f"{stem}.docx" for stem in SENT), LIST)):
        raise Stop("这个目录里没有出稿。下一步：先对它跑 make。")
    pairs, missing = [], []
    for stem in SENT:
        for round_ in ROUNDS:
            back = f"returned/{stem}.{round_}.docx"
            if (out / back).is_file():
                pairs += [f"{stem}.docx", back]
            else:
                missing.append(f"{stem}.{round_}.docx")
    table = run(program, "check", *pairs, cwd=out) if pairs else ""
    if missing:
        table += "\n没拿回来的（未测）：" + "、".join(missing) + "\n"
    table += "\n" + opens_table(out)
    (out / "result.md").write_text(table, encoding="utf-8")
    return table


def without_part(source: Path, target: Path, part: str) -> None:
    with zipfile.ZipFile(source) as before, zipfile.ZipFile(target, "w") as after:
        names = before.namelist()
        assert part in names, part
        for name in names:
            if name != part:
                after.writestr(name, before.read(name))


def powershell() -> str | None:
    return shutil.which("powershell") or shutil.which("pwsh")


def require(true: bool, why: str) -> None:
    """不用 assert：加 -O 跑时它会被整句跳过，而这里拦的是“在开发机上启动 Word”。"""
    if not true:
        raise AssertionError(why)


def stubbed_script(instead: str = "throw 'self-test'") -> str:
    """drive.ps1 的拷贝，叫起 Office 的那一句换成别的。换没换成当场查清，没成就停，什么都不跑。"""
    script = (HERE / "drive.ps1").read_bytes()
    # Windows 自带的 PowerShell 没有这个标记就按本地编码读，中文会乱。
    require(script.startswith(b"\xef\xbb\xbf"), "drive.ps1 要带 UTF-8 标记")
    text = script.decode("utf-8-sig")
    launch = "New-Object -ComObject $id"
    require(text.count(launch) == 1, "drive.ps1 叫起 Office 的写法变了，先改这里的替换")
    stub = text.replace(launch, instead)
    require(launch not in stub and instead in stub, "替换没成，不能跑")
    require(not can_launch(stub), "拷贝里还能启动别的程序，不能跑")
    return stub


# 叫起或接上别的程序的几种写法。`-com` 连 `-ComObject` 的简写一起认。
LAUNCHERS = ("-com", "activator]", "start-process", "invoke-item", "getactiveobject", "gettypefromprogid")


def can_launch(script: str) -> bool:
    lowered = script.lower()
    return any(word in lowered for word in LAUNCHERS)


def run_shell(shell: str, folder: Path, *arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", *arguments],
        cwd=folder, capture_output=True, encoding="utf-8", errors="replace",
    )


def machine_name(shell: str, folder: Path) -> str:
    done = run_shell(shell, folder, "-Command",
                     "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::MachineName")
    require(bool(done.stdout.strip()), "读不到这台机器的名字")
    return done.stdout.strip()


def drive_without_office(temp: Path) -> str:
    """用 powershell -File 真跑换过的拷贝：没有标记、标记不对、参数不对都不往下走。"""
    shell = powershell()
    if not shell:
        return ""
    stub = stubbed_script()
    machine = machine_name(shell, temp)
    drafts = "".join(f"{stem}.docx\t自测\n" for stem in SENT)
    go = ("-TestMachine", "-App", "word")
    nowhere = str(temp / "有 空格 (1)" / "没有的文件.docx")
    said = ""
    for name, mark, sent, switches, expected in (
        ("有稿", machine, SENT, go, "叫不起"),
        ("标记大小写不同", f"  {machine.swapcase()}\r\n", SENT, go, "叫不起"),
        ("没有标记", None, SENT, go, "手工执行"),
        ("别的机器名", machine + "-other", SENT, go, "手工执行"),
        ("空标记", "", SENT, go, "手工执行"),
        ("没稿", machine, (), go, "没有出稿清单"),
        ("少一份稿", machine, SENT[:1], go, "没有出稿 yangshu.docx"),
        ("没确认", machine, SENT, ("-App", "word"), "只在测试机上跑"),
        ("软件名写错", machine, SENT, ("-TestMachine", "-App", nowhere), "-App word"),
        ("少了值", machine, SENT, ("-TestMachine", "-App"), "后面少了值"),
        ("多余的参数", machine, SENT, (*go, nowhere), "认不出的参数"),
        ("补试文件不在", machine, SENT, (*go, "-File", nowhere, "-To", "out"), "指的文件不在"),
        ("只给了一半", machine, SENT, (*go, "-File", nowhere), "一起给"),
    ):
        folder = temp / name
        folder.mkdir()
        (folder / "drive.ps1").write_text(stub, encoding="utf-8-sig")
        if mark is not None:
            (folder / MARKER).write_text(mark, encoding="utf-8-sig")
        if sent:
            (folder / LIST).write_text(drafts, encoding="utf-8")
        for stem in sent:
            (folder / f"{stem}.docx").write_bytes(b"x")
        done = run_shell(shell, folder, "-File", "drive.ps1", *switches)
        require(done.returncode == 1 and expected in done.stdout and not done.stderr.strip(),
                f"drive.ps1（{name}）退出码 {done.returncode}，说的是：{done.stdout}{done.stderr}")
        said += done.stdout.replace(machine, "")
    return said


# 只从 drive.ps1 里取出这几个函数来跑，脚本本身不执行；里头没有叫起 Office 的那一个。
FUNCTIONS = ("Hide-Private", "Move-Aside", "Test-Open", "Invoke-Round")
HARNESS = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ast = [System.Management.Automation.Language.Parser]::ParseFile($env:AI7_SCRIPT, [ref]$null, [ref]$null)
$wanted = $env:AI7_FUNCTIONS.Split(',')
$found = @($ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) |
    Where-Object { $wanted -contains $_.Name })
if ($found.Count -ne $wanted.Count) { throw '函数没取全' }
foreach ($one in $found) {
    if ($one.Extent.Text -match 'ComObject') { throw '取出来的函数里有叫起程序的话' }
    Invoke-Expression $one.Extent.Text
}
$script:failed = 0
# 假的办公软件：内容是 bad 的打不开；是 same 的“存”了等于没存。
$documents = New-Object psobject
$documents | Add-Member ScriptMethod Open {
    param($path, $a, $readOnly, $c)
    $text = [IO.File]::ReadAllText($path)
    if ($text -eq 'bad') { throw '文件可能已经损坏。 (C:\Users\someone\有 空格 (1)\x.docx)' }
    $doc = [pscustomobject]@{ Path = $path; Same = ($text -eq 'same'); Saved = $true }
    $doc | Add-Member ScriptMethod Close { param($save) }
    $doc | Add-Member ScriptMethod Save { if (-not $this.Same) { [IO.File]::AppendAllText($this.Path, '+') } }
    return $doc
}
$office = [pscustomobject]@{ Documents = $documents }
$log = Join-Path $PWD 'returned/opens.word.txt'
foreach ($name in @('bad.docx', 'good.docx')) { "$(Test-Open $office (Join-Path $PWD $name) $log)" }
"failed=$script:failed"
foreach ($name in @('good', 'same', 'bad')) {
    Invoke-Round $office (Join-Path $PWD "$name.docx") (Join-Path $PWD "returned/$name.word.open.docx") $false
}
"failed=$script:failed"
Move-Aside (Join-Path $PWD 'returned/good.word.open.docx')
"""


def drive_rounds(temp: Path) -> str:
    """打开、存、记日志、挪旧结果这几步，拿假对象跑。"""
    shell = powershell()
    if not shell:
        return ""
    folder = temp / "假对象"
    (folder / "returned").mkdir(parents=True)
    for name in ("good", "same", "bad"):
        (folder / f"{name}.docx").write_text(name, encoding="ascii")
    (folder / "harness.ps1").write_text(HARNESS, encoding="utf-8-sig")
    done = subprocess.run(
        [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "harness.ps1"],
        cwd=folder, capture_output=True, encoding="utf-8", errors="replace",
        env={**os.environ, "AI7_SCRIPT": str(HERE / "drive.ps1"), "AI7_FUNCTIONS": ",".join(FUNCTIONS)},
    )
    said = done.stdout
    require(done.returncode == 0 and not done.stderr.strip(), f"假对象那一遍没跑成：{said}{done.stderr}")
    for words in ("bad.docx：打不开 文件可能已经损坏。 (…", "False", "good.docx：打得开", "True", "failed=1",
                  "good.word.open.docx：已存", "same.word.open.docx：没做成（没有真的存盘）",
                  "bad.word.open.docx：没做成（文件可能已经损坏", "failed=3"):
        require(words in said, f"假对象那一遍少了“{words}”：{said}")
    require("someone" not in said, "原话里的路径没遮掉")
    log = (folder / "returned" / "opens.word.txt").read_text(encoding="utf-8").splitlines()
    require([line.split("\t")[:2] for line in log] == [["bad.docx", "打不开"], ["good.docx", "打得开"]], str(log))
    left = sorted(one.relative_to(folder / "returned").as_posix() for one in (folder / "returned").rglob("*"))
    require(left == ["opens.word.txt", "previous", "previous/good.word.open.docx"], str(left))
    require((folder / "good.docx").read_text(encoding="ascii") == "good", "原件动了")
    return said


# 整份脚本从头跑到尾时顶替 Word、WPS 的假对象。稿子里的字决定它怎么出毛病：
# bad 打不开；same 存了等于没存；locked 开了修订改过以后存不进去。
# fake-mode.txt 决定软件怎么出毛病：nostart 叫不起；busy 里头开着别的文档；kingsoft 叫起来的是 WPS；
# noreply 回复加不了。做过的每一步记在 calls.txt。
FAKE_OFFICE = r"""
$global:ai7Calls = Join-Path $PSScriptRoot 'calls.txt'
function global:Add-Call([string]$what) { [IO.File]::AppendAllText($global:ai7Calls, "$what`n") }
$global:ai7Mode = ''
$modeFile = Join-Path $PSScriptRoot 'fake-mode.txt'
if (Test-Path -LiteralPath $modeFile) { $global:ai7Mode = [IO.File]::ReadAllText($modeFile).Trim() }
Add-Call "叫起 $id"
# WPS 的头一个名字在这台假机器上没有登记，脚本要接着试下一个。
if ($global:ai7Mode -eq 'nostart' -or $id -eq 'KWPS.Application') { throw '没有登记这个名字。' }
$documents = [pscustomobject]@{ Count = [int]($global:ai7Mode -eq 'busy') }
$documents | Add-Member ScriptMethod Open {
    param($path, $a, $readOnly, $c)
    Add-Call "打开 $(Split-Path $path -Leaf) 只读=$readOnly"
    $text = [IO.File]::ReadAllText($path)
    if ($text -eq 'bad') { throw '文件可能已经损坏。' }
    $doc = [pscustomobject]@{ Path = $path; Text = $text; Added = ''; TrackRevisions = $false; Saved = $true }
    $scope = [pscustomobject]@{ Paragraphs = (New-Object psobject) }
    $scope.Paragraphs | Add-Member ScriptMethod Item { param($n) [pscustomobject]@{ Range = [pscustomobject]@{ End = 9 } } }
    $replies = [pscustomobject]@{ Doc = $doc }
    $replies | Add-Member ScriptMethod Add {
        param($at, $words)
        Add-Call '回复'
        if ($global:ai7Mode -eq 'noreply') { throw '不支持。' }
        $this.Doc.Added += "[回复 $words]"
    }
    $comments = [pscustomobject]@{ Comment = [pscustomobject]@{ Scope = $scope; Replies = $replies } }
    $comments | Add-Member ScriptMethod Item { param($n) $this.Comment }
    $doc | Add-Member NoteProperty Comments $comments
    $doc | Add-Member ScriptMethod Range {
        param($start, $end)
        $range = [pscustomobject]@{ Doc = $this }
        $range | Add-Member ScriptMethod InsertAfter {
            param($words)
            Add-Call '插入'
            $how = if ($this.Doc.TrackRevisions) { '修订' } else { '直接改' }
            $this.Doc.Added += "[$how $words]"
        }
        $range
    }
    $doc | Add-Member ScriptMethod Save {
        Add-Call '存'
        if ($this.Text -eq 'same') { return }
        if ($this.Text -eq 'locked' -and $this.TrackRevisions) { throw '磁盘拒绝写入。' }
        [IO.File]::AppendAllText($this.Path, "+存$($this.Added)")
    }
    $doc | Add-Member ScriptMethod Close { param($save) Add-Call '关' }
    return $doc
}
$where = 'fake'
if ($App -eq 'wps' -or $global:ai7Mode -eq 'kingsoft') { $where = 'fake\Kingsoft\WPS Office' }
$office = [pscustomobject]@{ Documents = $documents; Path = $where; Visible = $false; DisplayAlerts = 1; Version = '0'; Build = '0' }
$office | Add-Member ScriptMethod Quit { Add-Call '退出' }
return $office
"""


def drive_whole_script(temp: Path, drafts: str, app: str) -> str:
    """叫起 Office 之后的整段主流程：整份 drive.ps1 从头跑到尾，Word、WPS 是假的。"""
    shell = powershell()
    if not shell:
        return ""
    stub = stubbed_script("& (Join-Path $PSScriptRoot 'fake-office.ps1')")
    folder = temp / f"整份-{app}"
    returned = folder / "returned"
    folder.mkdir()
    (folder / "drive.ps1").write_text(stub, encoding="utf-8-sig")
    (folder / "fake-office.ps1").write_text(FAKE_OFFICE, encoding="utf-8-sig")
    (folder / MARKER).write_text(machine_name(shell, temp), encoding="utf-8-sig")
    (folder / LIST).write_text(drafts, encoding="utf-8")
    names = [line.partition("\t")[0] for line in drafts.splitlines()]
    for name in names:
        (folder / name).write_text("good", encoding="ascii")
    said = ""

    def drive(code: int, *arguments: str, mode: str = "") -> str:
        nonlocal said
        (folder / "fake-mode.txt").write_text(mode, encoding="ascii")
        (folder / "calls.txt").unlink(missing_ok=True)
        done = run_shell(shell, folder, "-File", "drive.ps1", "-TestMachine", "-App", app, *arguments)
        require(done.returncode == code and not done.stderr.strip(),
                f"假 {app} 跑整份脚本，该退 {code}，退了 {done.returncode}：{done.stdout}{done.stderr}")
        said += done.stdout
        return done.stdout

    def read(path: Path) -> str:
        require(path.is_file(), f"少了 {path.name}")
        return path.read_text(encoding="utf-8")

    def files(root: Path) -> list[str]:
        return sorted(one.relative_to(root).as_posix() for one in root.rglob("*") if one.is_file())

    def calls() -> list[str]:
        return read(folder / "calls.txt").splitlines()

    started = {"word": ["叫起 Word.Application"], "wps": ["叫起 KWPS.Application", "叫起 WPS.Application"]}[app]
    results = [f"{stem}.{app}.{round_}.docx" for stem in SENT for round_ in ("open", "edit")]
    every = sorted([*results, f"opens.{app}.txt"])

    drive(0)
    # 每一步都走到，按这个先后：叫起、逐份只打开、两份各只存和改一处再存、退出。
    opened = [line for name in names for line in (f"打开 tmp-open-{name} 只读=True", "关")]
    rounds = [line for stem in SENT for line in (
        f"打开 tmp-{stem}.{app}.open.docx 只读=False", "存", "关",
        f"打开 tmp-{stem}.{app}.edit.docx 只读=False", "插入", "回复", "存", "关")]
    require(calls() == [*started, *opened, *rounds, "退出"], f"{app} 走过的步骤不对：{calls()}")
    require(files(returned) == every, f"全做成时 returned 里应是这几份：{files(returned)}")
    opens = [line.split("\t")[:2] for line in read(returned / f"opens.{app}.txt").splitlines()]
    require(opens == [[name, "打得开"] for name in names], f"每份出稿要记一行：{opens}")
    for stem in SENT:
        require(read(returned / f"{stem}.{app}.open.docx") == "good+存", "“只存”那份不该改过")
        edited = read(returned / f"{stem}.{app}.edit.docx")
        require(edited == "good+存[修订 （试改）][回复 试回复]", f"“改一处再存”那份没有按修订改：{edited}")

    require("要人点" in drive(1, mode="noreply"), "回复加不了要说出来")
    for stem in SENT:
        require(read(returned / f"{stem}.{app}.edit.docx") == "good+存[修订 （试改）]", "回复加不了时别的照做")

    require(f"叫不起 {app}" in drive(1, mode="nostart") and calls() == started, "叫不起要说出来")
    require("还开着别的文档" in drive(1, mode="busy") and calls() == started, "开着别的文档时不能碰它")
    if app == "word":
        require("叫起来的是 WPS" in drive(1, mode="kingsoft") and calls() == [*started, "退出"],
                "冒名的 WPS 要认出来")

    # 重跑时有一份存不进去：这份的上一次结果不能留在原名下冒充这一次的。
    drive(0)
    earlier = (returned / f"zini.{app}.edit.docx").read_bytes()
    (folder / "zini.docx").write_text("locked", encoding="ascii")
    drive(1)
    require(not (returned / f"zini.{app}.edit.docx").exists(), "没做成的那份，上一次的结果还在原名下")
    require((returned / "previous" / f"zini.{app}.edit.docx").read_bytes() == earlier, "上一次的结果没挪到 previous")

    # 打不开的稿子：记下来，不对它做改和存，别的照做。
    (folder / "zini.docx").write_text("bad", encoding="ascii")
    out = drive(1)
    require("zini.docx 打不开，不做改和存" in out and f"zini.{app}." not in out, f"打不开的稿子还在往下做：{out}")
    require([name for name in files(returned) if "/" not in name] == [n for n in every if not n.startswith("zini.")],
            f"打不开时 returned 里应只剩另一份的结果：{files(returned)}")

    # 补试文件走另一条路：只打开再存到 -To 里。
    one = ("-File", "yangshu.docx", "-To", "补试")
    drive(0, *one)
    require(calls() == [*started, f"打开 tmp-{app}.docx 只读=False", "存", "关", "退出"], f"补试的步骤不对：{calls()}")
    require(read(folder / "补试" / f"{app}.docx") == "good+存", "补试文件没存出来")
    (folder / "yangshu.docx").write_text("same", encoding="ascii")
    require("没有真的存盘" in drive(1, *one), "没存进去要说出来")
    require(files(folder / "补试") == [f"previous/{app}.docx"], f"上一次的补试结果没挪开：{files(folder / '补试')}")
    require(read(folder / "yangshu.docx") == "same", "原件动了")
    return said


def self_test_checks() -> None:
    """拦“叫起别的程序”和换掉本机目录的两条规则自己先查一遍。"""
    safe = stubbed_script()
    for one in ("New-Object -Com Word.Application", "New-Object -ComObject Word.Application",
                "[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')",
                "[type]::GetTypeFromProgID('Word.Application')", "Start-Process winword"):
        assert not can_launch(safe) and can_launch(safe + "\n" + one), one
    home = str(Path.home())
    for written in (home, home.replace("\\", "/"), home.upper()):
        carried = without_private_places(b"\0" + written.encode() + b"\\x.rs\0")
        assert carried == b"\0" + b"_" * len(written.encode()) + b"\\x.rs\0", "本机目录没有换掉"


def self_test(program: Path) -> str:
    self_test_checks()
    # 测试机上没有这两个变量：出稿、核对、拷过去的程序都得照样能跑。
    for name in ("AI7_TASK_ID", "AI7_DATA_DIR"):
        os.environ.pop(name, None)
    with tempfile.TemporaryDirectory() as temp:
        out = Path(temp) / "出稿"
        said = make(program, out)
        for name in ("zini.docx", "yangshu.docx", "zini-a.docx", "zini-e.docx", LIST, "drive.ps1", "steps.md",
                     program.name):
            assert (out / name).is_file(), name
        assert not (out / MARKER).exists() and not (HERE / MARKER).exists(), "出稿工具不许带出标记文件"
        sent_bytes = (out / "zini.docx").read_bytes()
        try:
            make(program, out)
        except Stop as why:
            assert "没有覆盖" in str(why), why
            said += str(why)
        else:
            raise AssertionError("已有出稿的目录要拒绝覆盖")
        assert (out / "zini.docx").read_bytes() == sent_bytes

        # 拷去测试机的那一份不带本机目录，换过以后照样能跑（下面就跑它）。
        carried = (out / program.name).read_bytes()
        assert len(carried) == program.stat().st_size
        for place in private_places():
            assert not re.search(place_pattern(place), carried, re.IGNORECASE), "拷去测试机的程序里带着本机目录"
        # 编出来的那一份里本来有，换得掉才说明上面查得出来。
        assert without_private_places(program.read_bytes()) != program.read_bytes(), "这条自检什么都没有查到"

        probed = run(out / program.name, "probe", "zini.docx", cwd=out)
        assert "| 段 |" in probed, probed
        said += probed + drive_without_office(Path(temp)) + drive_rounds(Path(temp))
        for app in ("word", "wps"):
            said += drive_whole_script(Path(temp), (out / LIST).read_text(encoding="utf-8"), app)

        nothing = check(program, out)
        assert "未测" in nothing and "zini.word.open.docx" in nothing, nothing

        returned = out / "returned"
        returned.mkdir()
        shutil.copy2(out / "zini.docx", returned / "zini.word.open.docx")
        without_part(out / "zini.docx", returned / "zini.word.edit.docx", "word/commentsIds.xml")
        (returned / "zini.wps.open.docx").write_bytes(b"not a zip")
        (returned / "opens.word.txt").write_text(
            "zini-a.docx\t打得开\t\nzini.docx\t打不开\t文件可能已经损坏。\n", encoding="utf-8")
        table = check(program, out)
        rows = {line.split("|")[1].strip(): [cell.strip() for cell in line.split("|")[3:5]]
                for line in table.split("哪份打得开")[1].splitlines() if line.startswith("| z")}
        assert rows["zini-a.docx"] == ["打得开", "未测"], table
        assert rows["zini.docx"] == ["打不开：文件可能已经损坏。", "未测"], table
        assert rows["zini-c.docx"] == ["未测", "未测"], table
        said += table
        assert table.count("| 返回的文件 |") == 1, "结果要是一张表"
        assert "zini.word.open.docx | 无效" in table, table
        assert "zini.wps.open.docx | 读不了" in table, table
        lost = next(line for line in table.splitlines() if "zini.word.edit.docx | 批注 durableId" in line)
        assert lost.split("|")[3:7] == [" 6 ", " 0 ", " 0 ", " 6 "], lost

        try:
            check(program, Path(temp) / "空的")
        except Stop as why:
            said += str(why)
        else:
            raise AssertionError("没出稿的目录要报错")
        for secret in (temp, temp.replace("\\", "/"), str(ROOT), getpass.getuser()):
            assert secret not in said, "输出里带了本机路径或用户名"

    shell = powershell()
    if not shell:
        return "self-test 通过（这台机器没有 PowerShell，drive.ps1 没查）"
    # 只读进来查语法，不运行。
    parse = ("$e=$null; $null=[System.Management.Automation.Language.Parser]::ParseFile($env:AI7_SCRIPT,[ref]$null,[ref]$e); "
             "$e.Count")
    found = subprocess.run([shell, "-NoProfile", "-Command", parse], capture_output=True, text=True,
                           env={**os.environ, "AI7_SCRIPT": str(HERE / "drive.ps1")})
    assert found.stdout.strip() == "0", "drive.ps1 有语法错"
    return "self-test 通过"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("make", "check", "self-test"))
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    if args.command != "self-test" and args.out is None:
        parser.error("make 和 check 要给 --out")
    try:
        program = example()
        if args.command == "self-test":
            print(self_test(program))
        else:
            print((make if args.command == "make" else check)(program, args.out.resolve()), end="")
    except Stop as why:
        print(why, file=sys.stderr)
        return 1
    except OSError as why:
        # 默认的报错带完整路径，只留原因。
        print(f"读写文件没成：{why.strerror}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
