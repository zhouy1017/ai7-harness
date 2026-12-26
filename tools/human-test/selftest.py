"""run.py 的自测：假的安装包和临时目录，不打包、不开软件、不读密钥。"""
from __future__ import annotations

import contextlib
import io
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import run

A, B, C = "a" * 40, "b" * 40, "c" * 40


def fake_zip(folder: Path, version: str, mark: str, extra: dict | None = None, drop: str = "") -> Path:
    files = {
        "AI7-Preview.exe": b"MZ" + mark.encode() + version.encode("utf-16-le"),
        "ai7-backend.exe": b"MZ backend " + mark.encode(),
        "portable.txt": b"portable",
        "licenses/OFL.txt": b"license",
        **(extra or {}),
    }
    files.pop(drop, None)
    folder.mkdir(parents=True, exist_ok=True)
    package = folder / f"AI7-{version}-win-x64-portable.zip"
    with zipfile.ZipFile(package, "w") as z:
        for name, data in files.items():
            z.writestr(name if name.startswith("..") else f"AI7-Preview/{name}", data)
    return package


def builder(folder: Path, mark: str, **kw):
    return lambda preview: fake_zip(folder, f"0.9.0-preview.{preview}", mark, **kw)


def tree(folder: Path) -> dict:
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


class Case(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.tmp = Path(temp.name)
        self.root = self.tmp / "固定 文件夹"
        self.app = self.root / "AI7-Preview"
        self.old = self.root / "AI7-Preview-previous"

    def refresh(self, commit: str, mark: str, **kw):
        return run.refresh(self.root, commit, build=builder(self.tmp / "built", mark, **kw), system="Windows")

    def exe(self, folder: Path) -> bytes:
        return (folder / "AI7-Preview.exe").read_bytes()

    def write_data(self) -> dict:
        data = self.app / "data"
        (data / "books").mkdir(parents=True, exist_ok=True)
        (data / "books" / "one.txt").write_text("自拟的一段", encoding="utf-8")
        (data / "shell.lock").write_bytes(b"")
        (data / "service.lock").write_bytes(b"")
        return tree(data)


def die_at(root: str, package: str, commit: str, point: int) -> None:
    """在子进程里装一次，走到第 point 个断点时整个进程直接没掉，像断电。

    每一次改名的前面和后面、每一次直接写文件的前面各算一个断点。
    """
    reached = 0

    def cut():
        nonlocal reached
        reached += 1
        if reached == point:
            os._exit(9)

    replace, write_text = os.replace, Path.write_text

    def cut_replace(source, target):
        cut()
        replace(source, target)
        cut()

    def cut_write(*args, **kw):
        cut()
        return write_text(*args, **kw)

    def build(preview):
        # 打包在换程序之前，从这里开始数。
        return Path(package)

    with mock.patch.object(os, "replace", cut_replace), mock.patch.object(Path, "write_text", cut_write):
        run.refresh(Path(root), commit, build=build, system="Windows")


class Refresh(Case):
    def test_twice_keeps_data_and_one_old_program(self):
        first = self.refresh(A, "one")
        self.assertEqual((first["commit"], first["version"]), (A, "0.9.0-preview.1"))
        data = self.write_data()
        (self.app / "owner-note.txt").write_text("自己放的", encoding="utf-8")

        second = self.refresh(B, "two")
        self.assertEqual(second["version"], "0.9.0-preview.2")
        self.assertIn(b"two", self.exe(self.app))
        self.assertIn(b"one", self.exe(self.old))
        self.assertEqual(tree(self.app / "data"), data)
        self.assertFalse((self.old / "data").exists())
        self.assertTrue((self.app / "owner-note.txt").is_file())
        self.assertEqual(second["previous"]["commit"], A)

        third = self.refresh(C, "three")
        self.assertIn(b"two", self.exe(self.old))
        self.assertEqual(third["previous"]["commit"], B)
        self.assertEqual(tree(self.app / "data"), data)
        self.assertEqual(
            sorted(p.name for p in self.root.iterdir()),
            ["AI7-Preview", "AI7-Preview-previous", "AI7-Preview.json", "AI7-Preview.txt"],
        )
        note = (self.root / "AI7-Preview.txt").read_text(encoding="utf-8-sig")
        self.assertIn(C, note)
        self.assertIn(third["package_sha256"], note)
        self.assertEqual(third["files"]["AI7-Preview.exe"], run.sha256(self.app / "AI7-Preview.exe"))

    def test_same_commit_keeps_its_number(self):
        self.refresh(A, "one")
        self.assertEqual(self.refresh(A, "one")["version"], "0.9.0-preview.1")

    def test_old_program_opened_by_mistake_keeps_what_it_wrote(self):
        self.refresh(A, "one")
        self.refresh(B, "two")
        (self.old / "data").mkdir()
        (self.old / "data" / "typed.txt").write_text("x", encoding="utf-8")
        self.refresh(C, "three")
        self.assertTrue((self.old / "data" / "typed.txt").is_file())

    def test_stops_while_open(self):
        self.refresh(A, "one")
        self.write_data()
        before = tree(self.root)
        for name in ("shell.lock", "service.lock"):
            with self.subTest(name), (self.app / "data" / name).open("r+b") as held:
                run.lock(held)
                built = []
                with self.assertRaises(run.Stop) as stopped:
                    run.refresh(self.root, B, build=built.append, system="Windows")
                self.assertEqual(stopped.exception.code, "APP_RUNNING")
                self.assertEqual(built, [], "开着就别花时间打包")
                run.unlock(held)
            self.assertEqual(tree(self.root), before)

    def test_stops_when_opened_during_the_build(self):
        self.refresh(A, "one")
        self.write_data()
        before = tree(self.app)
        held = (self.app / "data" / "shell.lock").open("r+b")
        self.addCleanup(held.close)

        def build(preview):
            run.lock(held)
            return builder(self.tmp / "built", "two")(preview)

        with self.assertRaises(run.Stop):
            run.refresh(self.root, B, build=build, system="Windows")
        run.unlock(held)
        self.assertEqual(tree(self.app), before)

    @unittest.skipUnless(os.name == "nt", "只有 Windows 拦得住改写正在运行的程序")
    def test_stops_while_a_program_is_running(self):
        self.refresh(A, "one")
        shutil.copy(Path(os.environ["SystemRoot"], "System32", "PING.EXE"), self.app / "ai7-backend.exe")
        child = subprocess.Popen(
            [str(self.app / "ai7-backend.exe"), "-n", "30", "127.0.0.1"], stdout=subprocess.DEVNULL
        )
        try:
            time.sleep(0.3)
            with self.assertRaises(run.Stop) as stopped:
                self.refresh(B, "two")
            self.assertEqual(stopped.exception.code, "APP_RUNNING")
            self.assertIsNone(child.poll(), "不强行关")
            self.assertIn(b"one", self.exe(self.app))
        finally:
            child.kill()
            child.wait()

    def test_bad_package_changes_nothing(self):
        self.refresh(A, "one")
        self.write_data()
        before = tree(self.app)
        built = self.tmp / "bad"
        cases = {
            "没有便携标记": builder(built, "x", drop="portable.txt"),
            "带着 data": builder(built, "x", extra={"Data/library.db": b"x"}),
            "跑到外面": builder(built, "x", extra={"../escape.txt": b"x"}),
            "文件名里的版本不对": lambda preview: fake_zip(built, "0.9.0-preview.77", "x"),
        }
        for label, build in cases.items():
            with self.subTest(label), self.assertRaises(run.Stop) as stopped:
                run.refresh(self.root, B, build=build, system="Windows")
            self.assertEqual(stopped.exception.code, "PACKAGE_WRONG")
            self.assertEqual(tree(self.app), before)
        self.assertFalse((self.root / "escape.txt").exists())

    def test_a_program_of_another_version_under_the_right_name_is_refused(self):
        self.refresh(A, "one")
        self.write_data()
        before = tree(self.root)
        other = {"AI7-Preview.exe": b"MZ" + "0.9.0-preview.77".encode("utf-16-le")}
        with self.assertRaises(run.Stop) as stopped:
            self.refresh(B, "two", extra=other)
        self.assertEqual(stopped.exception.code, "PACKAGE_WRONG")
        self.assertIn("程序里写的版本号", str(stopped.exception))
        self.assertEqual(tree(self.root), before)

    def test_failure_while_swapping_puts_the_old_program_back(self):
        self.refresh(A, "zero")
        self.refresh(B, "one")
        self.write_data()
        before = tree(self.root)
        real = os.replace
        # 一次改名一次改名地往下试，直到试过了最后一次。Ctrl+C 和文件被占着一样要放回去。
        for error, expected in ((PermissionError, run.Stop), (KeyboardInterrupt, KeyboardInterrupt)):
            for failing in range(1, 100):
                calls = []

                def replace(source, target):
                    calls.append(source)
                    if len(calls) == failing:
                        raise error("被打断")
                    real(source, target)

                with self.subTest(error=error.__name__, failing=failing):
                    with mock.patch.object(run.os, "replace", replace):
                        try:
                            self.refresh(C, "two")
                        except expected as stopped:
                            if expected is run.Stop:
                                self.assertEqual(stopped.code, "SWAP_FAILED")
                        else:
                            self.assertLess(len(calls), failing, "出了错却报装好了")
                            break
                    self.assertEqual(tree(self.root), before)
            self.assertGreater(failing, 12)
            shutil.rmtree(self.root)
            self.refresh(A, "zero")
            self.refresh(B, "one")
            self.write_data()
            before = tree(self.root)

    def test_what_could_not_be_put_back_is_put_back_next_time(self):
        self.refresh(A, "zero")
        self.refresh(B, "one")
        data = self.write_data()
        before = tree(self.root)
        real = os.replace
        for failing in (3, 8, 12, 14):
            calls = []

            def replace(source, target):
                calls.append(source)
                if len(calls) >= failing:
                    raise PermissionError("一直被占着")
                real(source, target)

            with self.subTest(failing):
                with mock.patch.object(run.os, "replace", replace), self.assertRaises(run.Stop):
                    self.refresh(C, "two")
                self.assertEqual(tree(self.app / "data"), data)
                # 打包这一步就停下，看下一次开头有没有先放回原样。
                with self.assertRaises(LookupError):
                    run.refresh(self.root, C, build=mock.Mock(side_effect=LookupError), system="Windows")
                shutil.rmtree(self.root / "AI7-Preview-new", ignore_errors=True)
                self.assertEqual(tree(self.root), before)

    def test_the_main_program_is_never_there_without_its_portable_mark(self):
        self.refresh(A, "one")
        self.refresh(B, "two")
        real = os.replace

        def replace(source, target):
            real(source, target)
            for folder in (self.app, self.old):
                if (folder / "AI7-Preview.exe").exists():
                    self.assertTrue((folder / "portable.txt").exists(), source)

        with mock.patch.object(run.os, "replace", replace):
            self.refresh(C, "three")

    def assert_refused_and_unchanged(self, replace):
        data = self.write_data()
        before = tree(self.root)
        with mock.patch.object(run.os, "replace", replace), self.assertRaises(run.Stop):
            self.refresh(C, "three")
        self.assertEqual(tree(self.root), before)
        self.assertEqual(tree(self.app / "data"), data)

    def test_a_file_that_vanishes_before_it_is_placed_is_an_error(self):
        self.refresh(A, "one")
        self.refresh(B, "two")
        real = os.replace
        for name in ("ai7-backend.exe", "licenses/OFL.txt"):
            with self.subTest(name):
                def replace(source, target):
                    # 杀毒软件晚一步把刚拆出来的文件收走了。
                    (self.root / "AI7-Preview-new" / name).unlink(missing_ok=True)
                    real(source, target)

                self.assert_refused_and_unchanged(replace)

    def test_a_file_changed_after_it_is_placed_is_an_error(self):
        self.refresh(A, "one")
        self.refresh(B, "two")
        real = os.replace
        for name in ("ai7-backend.exe", "AI7-Preview.exe"):
            for change in (lambda f: f.write_bytes(b"changed"), lambda f: f.unlink()):
                with self.subTest(name):
                    def replace(source, target):
                        real(source, target)
                        if Path(source) == self.root / "AI7-Preview-new" / name:
                            change(Path(target))

                    self.assert_refused_and_unchanged(replace)

    def test_half_installed_program_does_not_replace_the_old_copy(self):
        self.refresh(A, "one")
        self.refresh(B, "two")
        (self.app / "AI7-Preview.exe").unlink()
        self.refresh(C, "three")
        self.assertIn(b"one", self.exe(self.old))
        self.assertIn(b"three", self.exe(self.app))


class PowerCut(Case):
    """进程在任意一步直接没掉。except 和 finally 都不会跑，只能靠下一次收拾。"""

    def child(self, package: Path, commit: str, point: int) -> bool:
        code = "import sys, selftest; selftest.die_at(sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4]))"
        done = subprocess.run(
            [sys.executable, "-B", "-c", code, str(self.root), str(package), commit, str(point)],
            cwd=Path(__file__).parent, capture_output=True,
        )
        self.assertIn(done.returncode, (0, 9), done.stderr.decode("utf-8", "replace"))
        return done.returncode == 9

    def assert_openable_programs_are_safe(self):
        for folder in (self.app, self.old):
            if (folder / "AI7-Preview.exe").exists():
                self.assertTrue((folder / "portable.txt").exists(), f"{folder.name} 会去用别处的稿件")
        if (self.old / "AI7-Preview.exe").exists():
            self.assertTrue((self.app / "AI7-Preview.exe").exists(), "只剩备用的那一套能打开")

    def assert_complete(self, folder: Path, mark: str, version: str):
        with zipfile.ZipFile(self.tmp / mark / f"AI7-{version}-win-x64-portable.zip") as z:
            wanted = {n.split("/", 1)[1]: z.read(n) for n in z.namelist()}
        found = {n: d for n, d in tree(folder).items() if not n.startswith("data/")}
        self.assertEqual(found, wanted, folder.name)

    def install(self, commit: str, mark: str) -> Path:
        built = []

        def build(preview):
            built.append(builder(self.tmp / mark, mark)(preview))
            return built[0]

        run.refresh(self.root, commit, build=build, system="Windows")
        return built[0]

    def names(self) -> list:
        return sorted(p.name for p in self.root.iterdir())

    def cut_everywhere(self, installed: list, commit: str, mark: str, again: int = 0):
        """先装好 installed，再装 commit 并在每个断点上断一次，然后照常再跑一次。"""
        for one in installed:
            self.install(*one)
        data = self.write_data() if installed else {}
        if not installed:
            self.root.mkdir()
        start = self.tmp / "start"
        shutil.copytree(self.root, start)
        number = len(installed) + 1
        version = f"0.9.0-preview.{number}"
        package = builder(self.tmp / mark, mark)(number)
        for point in range(1, 200):
            shutil.rmtree(self.root)
            shutil.copytree(start, self.root)
            if not self.child(package, commit, point):
                break
            with self.subTest(point=point, again=again):
                self.assert_openable_programs_are_safe()
                if data:
                    self.assertEqual(tree(self.app / "data"), data)
                # 收拾到一半又断一次，再下一次照样收拾得好。
                if again:
                    self.child(package, commit, again)
                    self.assert_openable_programs_are_safe()
                info = run.refresh(self.root, commit, build=lambda _: package, system="Windows")
                self.assert_complete(self.app, mark, version)
                if data:
                    self.assertEqual(tree(self.app / "data"), data)
                expected = ["AI7-Preview", "AI7-Preview.json", "AI7-Preview.txt"]
                if installed:
                    last, mark_before = installed[-1]
                    self.assert_complete(self.old, mark_before, f"0.9.0-preview.{number - 1}")
                    self.assertEqual(info["previous"]["commit"], last)
                    expected.insert(1, "AI7-Preview-previous")
                else:
                    self.assertEqual(info["previous"], {})
                self.assertEqual(self.names(), expected)
        self.assertGreater(point, 8, "断点没有踩到")

    def test_cut_while_updating(self):
        self.cut_everywhere([(A, "one"), (B, "two")], C, "three")

    def test_cut_during_the_first_install(self):
        self.cut_everywhere([], A, "one")

    def test_cut_again_while_cleaning_up(self):
        # 第一次断在很靠后的地方，收拾的步数最多；第二次断在收拾的每一步上。
        self.install(A, "one")
        self.install(B, "two")
        data = self.write_data()
        start = self.tmp / "start"
        shutil.copytree(self.root, start)
        package = builder(self.tmp / "three", "three")(3)
        points = 1
        while self.child(package, C, points):
            points += 1
            shutil.rmtree(self.root)
            shutil.copytree(start, self.root)
        for first in (points // 2, points - 1):
            for second in range(1, 14):
                with self.subTest(first=first, second=second):
                    shutil.rmtree(self.root)
                    shutil.copytree(start, self.root)
                    self.assertTrue(self.child(package, C, first))
                    self.child(package, C, second)
                    self.assert_openable_programs_are_safe()
                    info = run.refresh(self.root, C, build=lambda _: package, system="Windows")
                    self.assert_complete(self.app, "three", "0.9.0-preview.3")
                    self.assertEqual(tree(self.app / "data"), data)
                    if info["previous"]["commit"] == B:
                        self.assert_complete(self.old, "two", "0.9.0-preview.2")
                    else:
                        # 第二次已经走过了最后一步，这一次就是同一个提交再装一遍。
                        self.assert_complete(self.old, "three", "0.9.0-preview.3")


class Mac(Case):
    """挂 DMG 这一步换成假的，别的和真的一样。"""

    def refresh(self, commit: str, mark: str, inside: str = ""):
        """inside 是 Info.plist 里写的版本号，不给就和要装的一样。"""
        def build(preview):
            volume = self.tmp / f"volume-{mark}"
            macos = volume / "AI7 预览版.app" / "Contents" / "MacOS"
            macos.mkdir(parents=True)
            (macos / "AI7-Preview").write_text(mark, encoding="utf-8")
            (macos.parent / "Info.plist").write_bytes(
                plistlib.dumps({"CFBundleShortVersionString": inside or f"0.9.0-preview.{preview}"})
            )
            package = self.tmp / f"{mark}.dmg"
            package.write_text(str(volume), encoding="utf-8")
            return package

        @contextlib.contextmanager
        def mount(package):
            yield Path(package.read_text(encoding="utf-8"))

        with mock.patch.object(run, "mounted", mount):
            return run.refresh(self.root, commit, build=build, system="Darwin", mac_data=self.tmp / "library")

    def test_replaces_the_app_and_leaves_the_library_alone(self):
        library = self.tmp / "library"
        self.refresh(A, "one")
        library.mkdir()
        (library / "shell.lock").write_bytes(b"")
        self.refresh(B, "two")
        program = "AI7 预览版.app/Contents/MacOS/AI7-Preview"
        self.assertEqual((self.root / "AI7-Preview" / program).read_text(encoding="utf-8"), "two")
        self.assertEqual((self.old / program).read_text(encoding="utf-8"), "one")
        with (library / "shell.lock").open("r+b") as held:
            run.lock(held)
            with self.assertRaises(run.Stop):
                self.refresh(C, "three")
            run.unlock(held)
        self.assertEqual([p.name for p in library.iterdir()], ["shell.lock"])

    def test_an_app_of_another_version_is_refused(self):
        self.refresh(A, "one")
        before = tree(self.root)
        with self.assertRaises(run.Stop) as stopped:
            self.refresh(B, "two", inside="0.9.0-preview.77")
        self.assertEqual(stopped.exception.code, "PACKAGE_WRONG")
        self.assertIn("程序里写的版本号", str(stopped.exception))
        self.assertEqual(tree(self.root), before)


class Command(Case):
    def main(self, *args: str, env: dict | None = None):
        out = io.StringIO()
        with mock.patch.dict(os.environ, env or {}), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            if not env:
                os.environ.pop("AI7_HUMAN_TEST_ROOT", None)
            code = run.main(list(args))
        return code, out.getvalue()

    def test_needs_a_folder(self):
        code, said = self.main("install")
        self.assertNotEqual(code, 0)
        self.assertIn("NO_FOLDER", said)

    def test_refuses_a_folder_inside_a_repository(self):
        code, said = self.main("install", "--root", str(Path(run.ROOT, "out")))
        self.assertNotEqual(code, 0)
        self.assertIn("FOLDER_IN_REPOSITORY", said)

    def test_says_keys_are_not_done(self):
        info = {"commit": A, "version": "0.9.0-preview.1", "package_sha256": "0", "files": {}, "open": "x"}
        outside = mock.patch.object(run, "inside_repository", lambda _: False)
        head = mock.patch.object(run, "head_commit", lambda: A)
        with outside, head, mock.patch.object(run, "refresh", lambda *a, **k: info):
            code, said = self.main("install", env={"AI7_HUMAN_TEST_ROOT": str(self.root)})
            self.assertEqual(code, 0)
            self.assertIn("还没有这一步", said)
            code, said = self.main("install", "--without-keys", env={"AI7_HUMAN_TEST_ROOT": str(self.root)})
            self.assertEqual(code, 0)
            self.assertNotIn("还没有这一步", said)
            self.assertIn(A, said)

    def test_uncommitted_changes_are_refused(self):
        def git(*args):
            subprocess.run(["git", "-C", str(self.tmp), *args], check=True, capture_output=True)

        git("init", "-q")
        (self.tmp / "file").write_text("1", encoding="utf-8")
        with mock.patch.object(run, "ROOT", self.tmp):
            with self.assertRaises(run.Stop) as stopped:
                run.head_commit()
            self.assertEqual(stopped.exception.code, "UNCOMMITTED")
            git("add", "file")
            git("-c", "user.name=t", "-c", "user.email=t@invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "t")
            self.assertEqual(len(run.head_commit()), 40)
