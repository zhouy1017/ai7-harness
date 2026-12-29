"""核对依赖方向。由 scripts/check_deps.sh 调用。规则来自 docs/0.9/architecture.md 第 4 节。"""

import copy
import json
import re
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[2]

L0 = ["ai7-protocol", "ai7-text"]
L01 = [*L0, "ai7-store"]
CONTENT = ["ai7-manuscript", "ai7-docx", "ai7-marks", "ai7-rules", "ai7-library", "ai7-skills"]
L03 = [*L01, *CONTENT, "ai7-runtime", "ai7-model", "ai7-search", "ai7-tasks"]
WORK = ["ai7-archive", "ai7-documents", "ai7-factcheck", "ai7-reading", "ai7-series", "ai7-learning", "ai7-agent"]
L04 = [*L03, *WORK]

# 每个包准许依赖谁。只能依赖排在自己前面的，所以不会成环。
ALLOWED = {
    "ai7-protocol": [],
    "ai7-text": [],
    "ai7-store": L0,
    "ai7-manuscript": L01,
    "ai7-docx": L0,
    "ai7-marks": [*L01, "ai7-manuscript"],
    "ai7-rules": L01,
    "ai7-library": L01,
    "ai7-skills": L01,
    "ai7-runtime": [*L01, "ai7-skills"],
    "ai7-model": [*L01, "ai7-runtime"],
    "ai7-search": [*L01, "ai7-runtime"],
    "ai7-tasks": [*L01, "ai7-model", "ai7-runtime"],
    "ai7-replay": [*L0, "ai7-model", "ai7-runtime"],
    "ai7-archive": L03,
    "ai7-documents": [*L03, "ai7-archive"],
    "ai7-factcheck": L03,
    "ai7-reading": [*L03, "ai7-archive", "ai7-documents", "ai7-factcheck"],
    "ai7-series": [*L03, "ai7-archive", "ai7-reading"],
    "ai7-learning": L03,
    "ai7-agent": [*L03, "ai7-archive", "ai7-documents"],
    "ai7-legacy-import": L04,
    "ai7-service": [*L04, "ai7-legacy-import"],
    "ai7-lab": [*L04, "ai7-replay"],
    "ai7-desktop": ["ai7-protocol"],
    "ai7-tests": [],
}

# 只准这几个包直接用。
ONLY = {
    **dict.fromkeys(["curl", "hyper", "hyper-util", "isahc", "reqwest", "ureq"], ["ai7-model", "ai7-search"]),
    **dict.fromkeys(
        ["keyring-core", "windows-native-keyring-store", "apple-native-keyring-store"], ["ai7-model", "ai7-tests"]
    ),
}
# 不准碰数据库。
NO_SQLITE = [*L0, "ai7-docx", "ai7-desktop"]


def problems(meta):
    found = []
    members = set(meta["workspace_members"])
    packages = {p["name"]: p for p in meta["packages"] if p["id"] in members}
    if packages.keys() != ALLOWED.keys():
        found.append(f"包与架构第 4 节不一致：{sorted(packages.keys() ^ ALLOWED.keys())}")
    for name, package in packages.items():
        # 只在测试里用的依赖不进产品，不受方向限制。
        uses = {d["name"] for d in package["dependencies"] if d["kind"] != "dev"}
        for used in sorted(uses):
            if used in ALLOWED and used not in ALLOWED.get(name, []):
                found.append(f"{name} 不准依赖 {used}")
            if used in ONLY and name not in ONLY[used]:
                found.append(f"{name} 不准直接用 {used}，只有 {'、'.join(ONLY[used])} 可以")
            if used in ("rusqlite", "libsqlite3-sys") and name in NO_SQLITE:
                found.append(f"{name} 不准依赖数据库")
    for node in meta["resolve"]["nodes"]:
        if node["id"] == packages["ai7-legacy-import"]["id"] and "default-locations" in node["features"]:
            found.append("测试构建里打开了 ai7-legacy-import 的 default-locations，会去扫旧版书库的默认位置")
    for package, tree in meta.get("production", {}).items():
        if re.search(r"^ai7-model \S+ .*\blab-raw-cli\b", tree, re.MULTILINE):
            found.append(f"{package} 带上了实验台的 lab-raw-cli 发送入口")
    for path, source in meta.get("automatic", {}).items():
        if re.search(r"\b(UsageEntry|QuotaSnapshot|quota_snapshots|usage_journal|query_quota|QuotaReading)\b", source):
            found.append(f"{path} 自动路径碰到了只读用量或额度")
    return found


def counterexamples(meta):
    """故意弄坏的副本。每一份都必须查得出来，否则这个检查本身坏了。"""

    def broken(package, dependency):
        copied = copy.deepcopy(meta)
        target = next(p for p in copied["packages"] if p["name"] == package)
        target["dependencies"].append({"name": dependency, "kind": None})
        return copied

    yield "逆向依赖", broken("ai7-store", "ai7-tasks")
    yield "回放进了产品", broken("ai7-service", "ai7-replay")
    yield "测试基座进了产品", broken("ai7-text", "ai7-tests")
    yield "多出一个联网出口", broken("ai7-documents", "reqwest")
    yield "Word 包碰数据库", broken("ai7-docx", "rusqlite")
    scanning = copy.deepcopy(meta)
    for node in scanning["resolve"]["nodes"]:
        if "ai7-legacy-import" in node["id"]:
            node["features"].append("default-locations")
    yield "测试扫旧库默认位置", scanning
    leaked = copy.deepcopy(meta)
    # 保留这台机器 cargo tree 的版本、路径、重复标记和其他功能，只加上要抓的功能。
    leaked["production"]["ai7-service"] = re.sub(
        r"^ai7-model [^\n]+", lambda m: m[0].removesuffix(" (*)").rstrip() + " default,lab-raw-cli",
        meta["production"]["ai7-service"], flags=re.MULTILINE,
    )
    yield "实验台发送入口进了产品", leaked
    for word in ("QuotaSnapshot", "UsageEntry", "usage_journal", "quota_snapshots"):
        yield f"自动派发读取 {word}", {**meta, "automatic": {"engine.rs": word}}


def forbidden_names():
    """放行凭证只能由 ai7-runtime 产生，协议和前端里不得有同名的东西。"""
    files = [*(ROOT / "crates/ai7-protocol/src").rglob("*.rs"), *(ROOT / "web/src/generated").glob("*.ts")]
    assert files, "没找到协议源码"
    return [
        f"{path.relative_to(ROOT).as_posix()} 里出现了 {match[0]}"
        for path in files
        if (match := re.search(r"ValidatedRecipe|\bPermit\b", path.read_text(encoding="utf-8")))
    ]


def main():
    names = list(ALLOWED)
    assert all(names.index(d) < names.index(n) for n in names for d in ALLOWED[n]), "准许表里有环"
    command = ["cargo", "metadata", "--locked", "--format-version", "1"]
    result = subprocess.run(command, cwd=ROOT, stdout=subprocess.PIPE)
    if result.returncode:
        sys.exit("cargo metadata 失败，见上面的输出")
    meta = json.loads(result.stdout)
    # metadata 会统一实验台与产品的功能。按每个产品实际的非测试依赖分别解析。
    meta["production"] = {
        name: subprocess.check_output(
            ["cargo", "tree", "--locked", "-p", name, "-e", "normal,build",
             "--prefix", "none", "--format", "{p} {f}"],
            cwd=ROOT, encoding="utf-8",
        ) for name in ("ai7-service", "ai7-desktop")
    }
    meta["automatic"] = {
        str(path.relative_to(ROOT)): path.read_text(encoding="utf-8")
        for folder in ("engine", "recovery")
        for path in (ROOT / "crates/ai7-tasks/src" / folder).rglob("*.rs")
        if path.name != "tests.rs"
    }
    found = problems(meta) + forbidden_names()
    if found:
        sys.exit("\n".join(["依赖检查不通过：", *found]))
    missed = [what for what, bad in counterexamples(meta) if not problems(bad)]
    if missed:
        sys.exit(f"检查本身坏了，这些故意弄坏的情形没查出来：{'、'.join(missed)}")
    print(f"依赖检查通过：{len(ALLOWED)} 个包")


main()
