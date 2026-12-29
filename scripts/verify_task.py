"""完工闸门：越界 → 变更文件静态检查 → 验收命令。同一验收命令连续失败两次即熔断。"""
import json
import os
import re
import shlex
import shutil
import subprocess
import sys

import _gov as g

TAIL = 80
KEY = re.compile(r"(^error|error\[|error TS|FAILED|panicked at|assertion|✘|^\s+\d+\) |failed$|Error:)", re.I)


def env_for(task_id: str) -> dict:
    d = g.runtime_dir(task_id)
    (d / "tmp").mkdir(exist_ok=True)
    env = dict(os.environ)
    env.update(
        AI7_TASK_ID=task_id,
        AI7_DATA_DIR=str(d / "data"),
        TMP=str(d / "tmp"), TEMP=str(d / "tmp"), TMPDIR=str(d / "tmp"),
        CARGO_TERM_COLOR="never", NO_COLOR="1",
    )
    env.setdefault("CARGO_BUILD_JOBS", str(max(2, (os.cpu_count() or 6) // 3)))
    return env


def stamp() -> str:
    """现在是哪个提交、工作区干不干净。日志首尾各写一次，不用人手补。"""
    dirty = g.git("status", "--porcelain").splitlines()
    return f"提交 {g.git('rev-parse', 'HEAD').strip()}，工作区" + (f"有 {len(dirty)} 处没提交" if dirty else "干净")


def run(cmd: str, env: dict, log) -> tuple[int, str]:
    bash = shutil.which("bash")
    if not bash:
        raise g.GovError("找不到 bash")
    p = subprocess.run(
        [bash, "-c", cmd], cwd=g.ROOT, env=env, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8", errors="replace",
    )
    log.write(f"$ {cmd}\n{p.stdout}\n[退出码 {p.returncode}]\n")
    return p.returncode, p.stdout


def summary(out: str) -> str:
    lines = out.splitlines()
    picked: list[str] = []
    for i, line in enumerate(lines):
        if KEY.search(line):
            picked += [l for l in lines[i:i + 3] if l not in picked]
        if len(picked) >= 30:
            break
    return "\n".join(picked[:30] or lines[-30:])


def static_checks(files: list[str]) -> list[str]:
    exist = [f for f in files if (g.ROOT / f).is_file()]
    q = shlex.quote
    cmds: list[str] = []
    rs = [f for f in exist if f.endswith(".rs")]
    if rs:
        cmds.append("rustfmt --check --edition 2024 " + " ".join(map(q, rs)))
        packages = set()
        for f in rs:
            for parent in (g.ROOT / f).parents:
                manifest = parent / "Cargo.toml"
                if manifest.is_file():
                    m = re.search(r'^\[package\][^\[]*?^name\s*=\s*"([^"]+)"', manifest.read_text(encoding="utf-8"), re.M | re.S)
                    if m:
                        packages.add(m.group(1))
                    break
        if packages:
            cmds.append("cargo clippy --locked --all-targets " + " ".join(f"-p {p}" for p in sorted(packages)) + " -- -D warnings")
    web = [f.removeprefix("web/") for f in exist if f.startswith("web/") and f.endswith((".ts", ".tsx", ".css"))]
    # 生成的文件写在 web/.prettierignore 里，传了也不查；一多，命令行就超过 Windows 的长度上限。
    shown = [f for f in web if not f.startswith("src/generated/")]
    if shown:
        cmds.append("pnpm --dir web exec prettier --check " + " ".join(map(q, shown)))
    if web:
        if any(f.endswith((".ts", ".tsx")) for f in web):
            cmds.append("pnpm --dir web exec tsc --noEmit")
    cmds += [f"bash -n {q(f)}" for f in exist if f.endswith(".sh")]
    py = [f for f in exist if f.endswith(".py")]
    if py:
        code = "import ast,sys;[ast.parse(open(f,encoding='utf-8').read(),f) for f in sys.argv[1:]]"
        cmds.append(f"{q(sys.executable.replace(chr(92), '/'))} -c {q(code)} " + " ".join(map(q, py)))
    if any(f.startswith("tests/fixtures09/") for f in files):
        cmds.append("bash tools/admission/check.sh")
    for f in exist:
        if f.endswith(".json"):
            json.loads((g.ROOT / f).read_text(encoding="utf-8"))
    return cmds


SKIPPED = re.compile(r"#\[ignore|\b(?:test|describe)\.(?:skip|fixme|only)\(")


def skipped_tests(files: list[str]) -> list[str]:
    """标成跳过的测试在本机显示通过，托管检查却会照跑，所以交付前就拦下。"""
    found = []
    for f in files:
        if f.startswith("tests/extended/") or not f.endswith((".rs", ".ts", ".tsx")) or not (g.ROOT / f).is_file():
            continue
        lines = (g.ROOT / f).read_text(encoding="utf-8").splitlines()
        found += [f"{f}:{n}" for n, line in enumerate(lines, 1) if SKIPPED.search(line)]
    return found


def no_tests_ran(cmd: str, out: str) -> bool:
    """cargo 的筛选名写错时会“0 条通过”并返回成功，这里按失败处理。"""
    return "cargo test" in cmd and sum(map(int, re.findall(r"test result: ok\. (\d+) passed", out))) == 0


def fuse(task: dict, cmd: str, out: str) -> None:
    d = g.runtime_dir(task["id"])
    diff = g.git("diff", g.base_commit())
    untracked = g.git("ls-files", "--others", "--exclude-standard")
    card = (g.ROOT / task["card_path"]).read_text(encoding="utf-8")
    tail = "\n".join(out.splitlines()[-TAIL:])
    (d / "escalation.md").write_text(
        f"# ESCALATE_T1 {task['id']}\n\n失败的验收命令：`{cmd}`\n\n## 任务卡\n\n{card}\n\n"
        f"## 报错尾部（{TAIL} 行内）\n\n```text\n{tail}\n```\n\n## 未跟踪的新文件\n\n{untracked or '无'}\n\n"
        f"## git diff（相对基线）\n\n```diff\n{diff}\n```\n",
        encoding="utf-8",
    )
    print(f"[熔断] 同一验收命令已连续失败 2 次。停止修补，升级包在 .runtime/{task['id']}/escalation.md", file=sys.stderr)


def main() -> int:
    if len(sys.argv) != 2:
        print("用法：scripts/verify_task.sh <TASK_ID>", file=sys.stderr)
        return 64
    dag = g.load_dag_at_base()
    task = g.get_task(dag, sys.argv[1])
    d = g.runtime_dir(task["id"])
    state_file = d / "failures.json"
    fails = json.loads(state_file.read_text(encoding="utf-8")) if state_file.exists() else {}
    if any(n >= 2 for n in fails.values()) and os.environ.get("AI7_TIER") != "T1_FLAGSHIP":
        print(f"[熔断] {task['id']} 已熔断，只有 T1 接管（AI7_TIER=T1_FLAGSHIP）才能继续。", file=sys.stderr)
        return 3
    if subprocess.run([sys.executable, str(g.ROOT / "scripts" / "check_scope.py"), task["id"]]).returncode:
        return 1
    if skipped := skipped_tests(sorted(g.changed_files())):
        print("[静态检查失败] 测试不能标成跳过：" + "、".join(skipped), file=sys.stderr)
        return 1
    env = env_for(task["id"])
    log_path = d / "verify.log"
    with log_path.open("w", encoding="utf-8") as log:
        log.write(f"开始：{stamp()}\n")
        for cmd in static_checks(sorted(g.changed_files())):
            code, out = run(cmd, env, log)
            if code:
                print(f"[静态检查失败] {cmd}\n{summary(out)}\n完整日志：.runtime/{task['id']}/verify.log", file=sys.stderr)
                return 1
        for cmd in task["acceptance_cmd"].split(" && "):
            code, out = run(cmd, env, log)
            empty = code == 0 and no_tests_ran(cmd, out)
            if code or empty:
                fails[cmd] = fails.get(cmd, 0) + 1
                state_file.write_text(json.dumps(fails, ensure_ascii=False), encoding="utf-8")
                why = "没有跑到任何测试，筛选名可能写错" if empty else f"退出码 {code}"
                print(f"[验收失败 第 {fails[cmd]} 次] {cmd}（{why}）\n{summary(out)}\n完整日志：.runtime/{task['id']}/verify.log", file=sys.stderr)
                if fails[cmd] >= 2:
                    fuse(task, cmd, out)
                    return 3
                return 1
            fails.pop(cmd, None)
        log.write(f"全部通过：{stamp()}\n")
    state_file.write_text("{}", encoding="utf-8")
    print(f"[通过] {task['id']} 越界、静态检查、验收全部通过")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except g.GovError as e:
        print(f"[错误] {e}", file=sys.stderr)
        sys.exit(2)
