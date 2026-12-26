"""出一套待试的 Word 文件；测试机上用 Word、WPS 改过存盘以后核对。

  python tools/word-wps/run.py make --out <目录>    出稿，连同测试机上要用的脚本、说明、补试工具
  python tools/word-wps/run.py check --out <目录>   核对 <目录>/returned 里拷回来的文件，一张表
  python tools/word-wps/run.py self-test

本工具不启动 Word 或 WPS；启动它们的只有测试机上的 drive.ps1。怎么做见 steps.md。
"""
from __future__ import annotations

import argparse
import getpass
import json
import os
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


def make(program: Path, out: Path) -> str:
    out.mkdir(parents=True, exist_ok=True)
    said = run(program, "make", ".", cwd=out)
    for one in (HERE / "drive.ps1", HERE / "steps.md", program):
        shutil.copy2(one, out / one.name)
    return said + "已放好出稿、drive.ps1、steps.md 和补试用的核对程序。把整个目录拷到测试机。\n"


def check(program: Path, out: Path) -> str:
    if not all((out / f"{stem}.docx").is_file() for stem in SENT):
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
    (out / "result.md").write_text(table, encoding="utf-8")
    return table


def without_part(source: Path, target: Path, part: str) -> None:
    with zipfile.ZipFile(source) as before, zipfile.ZipFile(target, "w") as after:
        names = before.namelist()
        assert part in names, part
        for name in names:
            if name != part:
                after.writestr(name, before.read(name))


def drive_without_office(temp: Path) -> str:
    """用 powershell -File 真跑 drive.ps1 的一份拷贝，叫起 Office 的那一句换成报错，查它找不找得到出稿。"""
    script = (HERE / "drive.ps1").read_bytes()
    # Windows 自带的 PowerShell 没有这个标记就按本地编码读，中文会乱。
    assert script.startswith(b"\xef\xbb\xbf"), "drive.ps1 要带 UTF-8 标记"
    shell = shutil.which("powershell") or shutil.which("pwsh")
    if not shell:
        return "（这台机器没有 PowerShell，drive.ps1 没查）"
    text = script.decode("utf-8-sig")
    launch = "New-Object -ComObject $id"
    assert text.count(launch) == 1, "drive.ps1 叫起 Office 的写法变了，先改这里的替换"
    stub = text.replace(launch, "throw 'self-test'")
    assert "-ComObject" not in stub, "拷贝里还能叫起 Office，不能跑"
    said = ""
    for name, sent, switches, expected in (
        ("有稿", SENT, ("-TestMachine",), "叫不起"),
        ("没稿", (), ("-TestMachine",), "没有出稿"),
        ("没确认", SENT, (), "只在测试机上跑"),
    ):
        folder = temp / name
        folder.mkdir()
        (folder / "drive.ps1").write_text(stub, encoding="utf-8-sig")
        for stem in sent:
            (folder / f"{stem}.docx").write_bytes(b"x")
        done = subprocess.run(
            [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "drive.ps1", *switches, "-App", "word"],
            cwd=folder, capture_output=True, encoding="utf-8", errors="replace",
        )
        assert done.returncode == 1 and expected in done.stdout, f"drive.ps1（{name}）说的是：{done.stdout}{done.stderr}"
        said += done.stdout
    return said


def self_test(program: Path) -> str:
    # 测试机上没有这两个变量：出稿、核对、拷过去的程序都得照样能跑。
    for name in ("AI7_TASK_ID", "AI7_DATA_DIR"):
        os.environ.pop(name, None)
    with tempfile.TemporaryDirectory() as temp:
        out = Path(temp) / "出稿"
        said = make(program, out)
        for name in ("zini.docx", "yangshu.docx", "drive.ps1", "steps.md", program.name):
            assert (out / name).is_file(), name

        probed = run(out / program.name, "probe", "zini.docx", cwd=out)
        assert "| 段 |" in probed, probed
        said += probed + drive_without_office(Path(temp))

        nothing = check(program, out)
        assert "未测" in nothing and "zini.word.open.docx" in nothing, nothing

        returned = out / "returned"
        returned.mkdir()
        shutil.copy2(out / "zini.docx", returned / "zini.word.open.docx")
        without_part(out / "zini.docx", returned / "zini.word.edit.docx", "word/commentsIds.xml")
        (returned / "zini.wps.open.docx").write_bytes(b"not a zip")
        table = check(program, out)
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

    shell = shutil.which("powershell") or shutil.which("pwsh")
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
