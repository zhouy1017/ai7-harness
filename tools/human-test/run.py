"""把当前提交打成预览包，放进固定文件夹。只装软件。

  python tools/human-test/run.py install --root <固定文件夹> [--preview <序号>] [--without-keys]
  python tools/human-test/run.py self-test

固定文件夹也可以写在环境变量 AI7_HUMAN_TEST_ROOT 里。里面是：

  AI7-Preview/           程序。Windows 上稿件在它里面的 data/，换程序时不动
  AI7-Preview-previous/  上一次的程序，只留一代
  AI7-Preview.txt        装的是哪个提交、版本和文件摘要（.json 是同样内容，给脚本读）
  AI7-Preview-swap.json  只在换程序的那一会儿有。还留着就是上次没换完，下次先按它放回原样

打包用的是 desktop/package.sh --preview，这里不另编一套。
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import platform
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
APP = "AI7-Preview"
PREVIOUS = f"{APP}-previous"
STAGED = f"{APP}-new"
INFO = f"{APP}.json"
NOTE = f"{APP}.txt"
JOURNAL = f"{APP}-swap.json"
MAC_APP = "AI7 预览版.app"


class Stop(Exception):
    def __init__(self, code: str, why: str, then: str):
        super().__init__(f"[{code}] {why}\n下一步：{then}")
        self.code = code


def wrong_package(why: str) -> Stop:
    return Stop("PACKAGE_WRONG", why, "固定文件夹没有动。请把这段话交给开发的人。")


def sha256(path: Path) -> str:
    with path.open("rb") as f:
        digest = hashlib.sha256()
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
        return digest.hexdigest()


# ---- 软件开着没有 ----
# 壳和服务开着时各锁住数据目录里的一个文件。这里用同一种系统锁去试。

if os.name == "nt":
    import msvcrt

    def lock(f) -> None:
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)

    def unlock(f) -> None:
        f.seek(0)
        msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)
else:
    import fcntl

    def lock(f) -> None:
        fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)

    def unlock(f) -> None:
        fcntl.flock(f.fileno(), fcntl.LOCK_UN)


def running() -> Stop:
    return Stop("APP_RUNNING", "固定文件夹里的 AI7 预览版还开着。", "请自己退出它，再运行一次。没有强行关，什么都没有换。")


@contextlib.contextmanager
def closed(programs: list[Path], data: list[Path]):
    """确认没有开着，并在换程序的这段时间占住锁，免得中途被打开。"""
    if os.name == "nt":
        # 正在运行的程序文件，Windows 不让打开来写。
        for folder in programs:
            for exe in folder.glob("*.exe"):
                try:
                    exe.open("r+b").close()
                except PermissionError:
                    raise running() from None
    held = []
    try:
        for folder in data:
            for name in ("shell.lock", "service.lock"):
                if not (folder / name).is_file():
                    continue
                try:
                    f = (folder / name).open("r+b")
                    held.append(f)
                    lock(f)
                except OSError:
                    raise running() from None
        yield
    finally:
        for f in held:
            with contextlib.suppress(OSError):
                unlock(f)
            f.close()


# ---- 把安装包拆到一个新目录里，顺便核对 ----

def unpack_windows(package: Path, staged: Path, version: str) -> dict:
    files = {}
    with zipfile.ZipFile(package) as z:
        for item in z.infolist():
            if item.is_dir():
                continue
            parts = item.filename.split("/")
            if parts[0] != APP or len(parts) < 2 or any(p in ("", ".", "..") or ":" in p or "\\" in p for p in parts):
                raise wrong_package(f"压缩包里有不该有的路径：{item.filename}")
            if parts[1].lower() == "data":
                raise wrong_package("压缩包里带着 data 文件夹，装上会盖掉稿件。")
            data = z.read(item)
            target = staged.joinpath(*parts[1:])
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            digest = hashlib.sha256(data).hexdigest()
            if sha256(target) != digest:
                raise wrong_package(f"写到磁盘上的和包里的不一样：{'/'.join(parts[1:])}")
            files["/".join(parts[1:])] = digest
    for name in (f"{APP}.exe", "ai7-backend.exe", "portable.txt"):
        if name not in files:
            raise wrong_package(f"压缩包里少了 {name}。")
    check_version(staged, version, mac=False)
    return files


@contextlib.contextmanager
def mounted(package: Path):
    with tempfile.TemporaryDirectory() as at:
        subprocess.run(
            ["hdiutil", "attach", "-nobrowse", "-readonly", "-mountpoint", at, str(package)],
            check=True, stdout=subprocess.DEVNULL,
        )
        try:
            yield Path(at)
        finally:
            subprocess.run(["hdiutil", "detach", at], check=False, stdout=subprocess.DEVNULL)


def unpack_mac(package: Path, staged: Path, version: str) -> dict:
    with mounted(package) as volume:
        app = volume / MAC_APP
        if not app.is_dir():
            raise wrong_package(f"DMG 里没有 {MAC_APP}。")
        shutil.copytree(app, staged / MAC_APP, symlinks=True)
        files = {}
        for source in app.rglob("*"):
            if source.is_file() and not source.is_symlink():
                name = f"{MAC_APP}/{source.relative_to(app).as_posix()}"
                files[name] = sha256(source)
                if sha256(staged / name) != files[name]:
                    raise wrong_package(f"拷出来的和 DMG 里的不一样：{name}")
    check_version(staged, version, mac=True)
    return files


def check_version(folder: Path, version: str, *, mac: bool) -> None:
    if mac:
        with (folder / MAC_APP / "Contents" / "Info.plist").open("rb") as f:
            found = plistlib.load(f).get("CFBundleShortVersionString")
        if found != version:
            raise wrong_package(f"程序里写的版本号是 {found}，不是 {version}。")
    # 版本号写在程序的版本资源里，是 UTF-16。
    elif version.encode("utf-16-le") not in (folder / f"{APP}.exe").read_bytes():
        raise wrong_package(f"程序里写的版本号不是 {version}。")


def check_installed(app: Path, files: dict, version: str, *, mac: bool) -> None:
    """放进固定文件夹以后再核对一次：暂存时对的文件，这时可能已经被杀毒软件收走或改掉。"""
    for name, digest in files.items():
        if not (app / name).is_file() or sha256(app / name) != digest:
            raise Stop(
                "INSTALL_CHECK_FAILED", f"装进去以后，这个文件不见了或者内容不对：{name}",
                "原来的程序已经放回去。看看是不是杀毒软件把它隔离了，再运行一次。",
            )
    check_version(app, version, mac=mac)


# ---- 换程序 ----

def remove(path: Path) -> None:
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
    else:
        path.unlink(missing_ok=True)


def write(path: Path, text: str, encoding: str = "utf-8") -> None:
    """整个换上去：断在哪一步，读到的都是完整的旧内容或新内容。"""
    partial = path.with_name(path.name + ".tmp")
    try:
        with partial.open("w", encoding=encoding) as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(partial, path)
    finally:
        partial.unlink(missing_ok=True)


def write_record(root: Path, info: dict) -> None:
    write(root / INFO, json.dumps(info, ensure_ascii=False, indent=2))
    write(root / NOTE, note(info), "utf-8-sig")


# 换程序是一串改名，哪一步都可能断（断电、被杀、Ctrl+C、文件被占）。动手之前把要做的事
# 记进 JOURNAL，记录写完才删掉它。它还在，就是没换完：按它整套退回换之前的样子。
#
# 次序保证两件事。一个文件夹里有主程序，别的就一定齐（主程序最先挪走、最后放进来），
# 否则没有 portable.txt 的半套程序会去用别处的稿件。备用的那一套只在新程序放齐以后才能打开。

def swap(root: Path, staged: Path, new: list[str], old: dict, info: dict, *, mac: bool) -> None:
    """只动程序自己的那几项，data 和别的文件原地不动。info 是换好以后要写下的记录。"""
    app, previous = root / APP, root / PREVIOUS
    main = MAC_APP if mac else f"{APP}.exe"
    order = sorted({*new, *old.get("program", [])}, key=lambda name: (name != main, name))
    # 要丢掉的和暂时拿着的都在暂存目录里，整件事做完才删。
    discarded, held = staged / ".discarded", staged / ".held"
    # 手上的不是一套程序时，不拿它顶掉留着的那一代。
    keep = (app / main).exists()
    info["previous"] = {k: old[k] for k in ("commit", "version") if k in old} if keep else old.get("previous", {})

    moves = []
    if keep:
        moves += [(previous / name, discarded / name) for name in order]
        moves.append((app / main, held / main))
    moves += [(app / name, (previous if keep else discarded) / name) for name in order if not (keep and name == main)]
    moves = [(source, target) for source, target in moves if source.exists()]
    journal = {
        "main": main,
        "keep": keep,
        "new": sorted(new, key=lambda name: (name != main, name)),
        "moves": [[p.relative_to(root).as_posix() for p in pair] for pair in moves],
        "record": old,
        "placing": False,
    }
    try:
        for folder in (app, discarded, held, *([previous] if keep else [])):
            folder.mkdir(exist_ok=True)
        write(root / JOURNAL, json.dumps(journal, ensure_ascii=False))
        for source, target in moves:
            os.replace(source, target)
        journal["placing"] = True
        write(root / JOURNAL, json.dumps(journal, ensure_ascii=False))
        for name in reversed(journal["new"]):
            os.replace(staged / name, app / name)
        check_installed(app, info["files"], info["version"], mac=mac)
        if keep:
            os.replace(held / main, previous / main)
        write_record(root, info)
        (root / JOURNAL).unlink()
    except BaseException as error:
        try:
            recover(root)
        except OSError as stuck:
            raise Stop(
                "SWAP_FAILED", f"换程序时有文件动不了，也没能全放回去：{stuck}",
                "稿件没有动。关掉占着文件的窗口或杀毒软件，再运行一次，会先接着放回原来的样子。",
            ) from stuck
        if not isinstance(error, OSError):
            raise
        raise Stop(
            "SWAP_FAILED", f"换程序时有文件动不了：{error}",
            "原来的程序已经放回去。看看是不是还有窗口或杀毒软件占着文件，再运行一次。",
        ) from error


def recover(root: Path) -> None:
    """上次没换完就退回换之前的样子。自己断在半路也不要紧，再来一次接着退。"""
    try:
        journal = json.loads((root / JOURNAL).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return
    except ValueError as error:
        raise Stop("RECORD_BROKEN", f"{JOURNAL} 读不出来。", "固定文件夹先别动，请把这段话交给开发的人。") from error
    app, previous, main = root / APP, root / PREVIOUS, journal["main"]
    if journal["placing"]:
        held = root / STAGED / ".held" / main
        if journal["keep"] and (previous / main).exists() and not held.exists():
            os.replace(previous / main, held)
        # 旧程序这时已经全挪走了，app 里叫这些名字的都是新放进来的。
        for name in journal["new"]:
            remove(app / name)
        # 先记下新的已经撤掉，免得下次又把放回来的旧程序当新的删。
        journal["placing"] = False
        write(root / JOURNAL, json.dumps(journal, ensure_ascii=False))
    for source, target in reversed(journal["moves"]):
        if (root / target).exists() and not (root / source).exists():
            os.replace(root / target, root / source)
    if journal["record"]:
        write_record(root, journal["record"])
    else:
        remove(root / INFO)
        remove(root / NOTE)
    (root / JOURNAL).unlink()


def read_info(root: Path) -> dict:
    try:
        return json.loads((root / INFO).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except ValueError as error:
        raise Stop("RECORD_BROKEN", f"{INFO} 读不出来。", f"把固定文件夹里的 {INFO} 删掉再运行一次，稿件不受影响。") from error


def mac_library() -> Path:
    conf = json.loads((ROOT / "desktop" / "tauri.preview.conf.json").read_text(encoding="utf-8"))
    return Path.home() / "Library" / "Application Support" / f"{conf['identifier']}.library"


def refresh(root: Path, commit: str, *, build, system: str, preview: int | None = None,
            mac_data: Path | None = None) -> dict:
    """`build(序号)` 打出这台电脑的安装包并返回它的位置。"""
    mac = system == "Darwin"
    app, previous, staged = root / APP, root / PREVIOUS, root / STAGED
    programs = [app, previous]
    data = [mac_data or mac_library()] if mac else [app / "data", previous / "data"]
    # 上次没换完的话先放回原样，记录和暂存目录才作得了数。
    with closed(programs, data):
        recover(root)
    old = read_info(root)
    if preview is None:
        preview = old.get("preview", 0) + (old.get("commit") != commit)
    version = f"{workspace_version()}-preview.{preview}"
    # 上面看过一次，开着就不必花时间打包；打完包换之前再占住。
    package = build(preview)
    if version not in package.name and not mac:
        raise wrong_package(f"打出来的包是 {package.name}，不是 {version}。")
    root.mkdir(parents=True, exist_ok=True)
    remove(staged)
    try:
        staged.mkdir()
        files = (unpack_mac if mac else unpack_windows)(package, staged, version)
        new = [p.name for p in staged.iterdir()]
        info = {
            "commit": commit,
            "preview": preview,
            "version": version,
            "package": package.name,
            "package_sha256": sha256(package),
            "program": sorted(new),
            "files": files,
            "open": str(app / (MAC_APP if mac else f"{APP}.exe")),
            "data": str(data[0]),
        }
        with closed(programs, data):
            swap(root, staged, new, old, info, mac=mac)
    finally:
        # 没放回去完时，旧程序还有一部分在暂存目录里。
        if not (root / JOURNAL).exists():
            shutil.rmtree(staged, ignore_errors=True)
    return info


def note(info: dict) -> str:
    lines = [
        "AI7 预览版试用包",
        f"提交：{info['commit']}",
        f"版本：{info['version']}",
        f"安装包：{info['package']}",
        f"安装包 SHA-256：{info['package_sha256']}",
        f"打开：{info['open']}",
        f"稿件放在：{info.get('data', '')}",
    ]
    if previous := info.get("previous"):
        lines.append(
            f"上一次的程序（{previous.get('version')}，提交 {previous.get('commit')}）留在 {PREVIOUS}。"
            "只是备用，不要直接打开它。"
        )
    lines.append("文件 SHA-256：")
    lines += [f"  {digest}  {name}" for name, digest in sorted(info["files"].items())]
    return "\n".join(lines) + "\n"


# ---- 当前提交和打包 ----

def git(*args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(ROOT), *args], check=True, capture_output=True, encoding="utf-8"
    ).stdout.strip()


def head_commit() -> str:
    if git("status", "--porcelain"):
        raise Stop("UNCOMMITTED", "源码里有还没提交的改动，说不清装的是哪个提交。", "提交或者撤掉这些改动，再运行一次。")
    return git("rev-parse", "HEAD")


def workspace_version() -> str:
    manifest = Path(__file__).resolve().parents[2] / "Cargo.toml"
    for line in manifest.read_text(encoding="utf-8").splitlines():
        if line.startswith('version = "'):
            return line.split('"')[1]
    raise Stop("NO_VERSION", "Cargo.toml 里找不到版本号。", "请把这段话交给开发的人。")


def bash() -> str:
    if os.name != "nt":
        return "bash"
    # 不按 PATH 找：PowerShell 里排在前面的常常是 WSL 的 bash。用 Git 自带的。
    for folder in Path(git("--exec-path")).parents:
        if (folder / "bin" / "bash.exe").is_file():
            return str(folder / "bin" / "bash.exe")
    raise Stop("NO_BASH", "找不到 Git 自带的 bash。", "装好 Git for Windows 再运行一次。")


def package_preview(preview: int, commit: str, system: str) -> Path:
    target = Path(os.environ.get("CARGO_TARGET_DIR") or ROOT / "target")
    version = f"{workspace_version()}-preview.{preview}"
    end = "mac-arm64.dmg" if system == "Darwin" else "win-x64-portable.zip"
    package = ROOT / target / "packages" / f"AI7-{version}-{end}"
    package.unlink(missing_ok=True)
    done = subprocess.run([bash(), "desktop/package.sh", "--preview", str(preview)], cwd=ROOT)
    if done.returncode or not package.is_file():
        raise Stop("BUILD_FAILED", f"打包没有成功（退出码 {done.returncode}）。", "固定文件夹没有动。看上面的报错。")
    if head_commit() != commit:
        raise Stop("COMMIT_MOVED", "打包的时候源码换了提交。", "固定文件夹没有动。再运行一次。")
    return package


def inside_repository(folder: Path) -> bool:
    return any((p / ".git").exists() for p in (folder, *folder.parents))


def install(args) -> None:
    chosen = args.root or os.environ.get("AI7_HUMAN_TEST_ROOT")
    if not chosen:
        raise Stop("NO_FOLDER", "没有说装到哪里。", "加上 --root <固定文件夹>，或者设环境变量 AI7_HUMAN_TEST_ROOT。")
    root = Path(chosen).resolve()
    if inside_repository(root):
        raise Stop("FOLDER_IN_REPOSITORY", "固定文件夹在代码仓库里面，稿件会混进源码。", "换一个仓库外面的文件夹。")
    system = platform.system()
    if system not in ("Windows", "Darwin"):
        raise Stop("NO_PACKAGE_HERE", "只有 Windows 和 Mac 能打包。", "换一台电脑运行。")
    commit = head_commit()
    info = refresh(
        root, commit, system=system, preview=args.preview,
        build=lambda preview: package_preview(preview, commit, system),
    )
    print(f"\n装好了软件。提交 {info['commit']}，版本 {info['version']}")
    print(f"安装包 SHA-256 {info['package_sha256']}")
    for name in (f"{APP}.exe", "ai7-backend.exe"):
        if name in info["files"]:
            print(f"{name} SHA-256 {info['files'][name]}")
    print(f"打开：{info['open']}\n详细记录：{root / NOTE}")
    if system == "Darwin":
        print("Mac 版没有签名公证，第一次打开要到系统设置里放行。")
    if args.without_keys:
        print("按 --without-keys 只装了软件。")
    else:
        print("登记密钥、配连接和模型：还没有这一步，这次只装了软件，请在软件里自己填。")


def self_test() -> int:
    # 自测里 import run 要拿到正在跑的这一份。
    sys.modules["run"] = sys.modules[__name__]
    suite = unittest.defaultTestLoader.loadTestsFromName("selftest")
    return 0 if unittest.TextTestRunner(verbosity=1).run(suite).wasSuccessful() else 1


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="把当前提交打成预览包，放进固定文件夹。")
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("install", help="打包并装好")
    one.add_argument("--root", help="固定文件夹，也可以用环境变量 AI7_HUMAN_TEST_ROOT")
    one.add_argument("--preview", type=int, help="预览序号；不写就接着上一次往下编")
    one.add_argument("--without-keys", action="store_true", help="只装软件")
    commands.add_parser("self-test", help="用假的安装包和临时目录自测")
    args = parser.parse_args(argv)
    if args.command == "self-test":
        return self_test()
    try:
        if args.preview is not None and args.preview < 1:
            raise Stop("BAD_NUMBER", "预览序号要从 1 开始。", "换一个正整数。")
        install(args)
    except Stop as stop:
        print(stop, file=sys.stderr)
        return 1
    except (OSError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
        print(f"[FAILED] {error}\n下一步：稿件没有动过。处理掉上面的原因再运行一次。", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main(sys.argv[1:]))
