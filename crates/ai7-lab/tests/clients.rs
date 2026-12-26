//! 官方客户端四条实测的程序，从命令行走到头。客户端是假的，不碰本机装的那几个。

use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::OnceLock,
};

use serde_json::{Value, json};

const LAB: &str = env!("CARGO_BIN_EXE_ai7-lab");

/// 编译一次，各条共用。
fn compiled() -> &'static Path {
    static PROGRAM: OnceLock<PathBuf> = OnceLock::new();
    PROGRAM.get_or_init(|| {
        let program = ai7_tests::shared_data(ai7_tests::new_data_dir)
            .join("fake")
            .with_extension(std::env::consts::EXE_EXTENSION);
        let source = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/support/fake_client.rs");
        let status = Command::new("rustc")
            .args(["--edition", "2024", "-o"])
            .arg(&program)
            .arg(source)
            .status()
            .unwrap();
        assert!(status.success(), "假客户端编不过");
        program
    })
}

struct Bench(PathBuf);

impl Bench {
    fn new(mode: &str) -> Self {
        let root = ai7_tests::new_data_dir();
        for dir in ["books", "real", ".runtime/work"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        let program = root
            .join("real")
            .join(format!("claude{}", std::env::consts::EXE_SUFFIX));
        fs::hard_link(compiled(), &program).unwrap();
        fs::write(root.join("real/mode"), mode).unwrap();
        fs::write(
            root.join("books/own-x-v1.txt"),
            "船在渡口停着，没有人说话。\n",
        )
        .unwrap();
        let answers = json!({"base": "own-x", "version": "v1",
            "chapters": [{"title": "一", "para": 0}], "errors": [], "traps": [{"id": "T-1",
                "base": "own-x", "type": "同名", "para": 0, "range": [0, 1], "variant_range": [0, 1],
                "text": "船", "why": "没有错", "decile": 1, "set": "dev", "origin": "自拟",
                "chapter": 0}]});
        fs::write(
            root.join("books/own-x-v1.answers.json"),
            answers.to_string(),
        )
        .unwrap();
        let plan = json!({"criteria": "四条都有证据才启用", "samples": 1, "stop": "一遍",
            "recipes": ["client"]});
        fs::write(root.join("plan.json"), plan.to_string()).unwrap();
        let channel = json!({"track": "cli", "client": "claude", "program": program,
            "model": "claude-test-1"});
        fs::write(root.join("channel.json"), channel.to_string()).unwrap();
        let digest = Command::new(LAB)
            .args(["plan", "--plan"])
            .arg(root.join("plan.json"))
            .output()
            .unwrap();
        fs::write(
            root.join(".runtime/work/real-calls.authorized"),
            digest.stdout,
        )
        .unwrap();
        Self(root)
    }

    fn go(&self) -> Output {
        let mut command = Command::new(LAB);
        command.args([
            "client",
            "--group",
            "c",
            "--sizes",
            "1000,2000,4000",
            "--real",
        ]);
        for (name, path) in [
            ("--plan", "plan.json"),
            ("--manuscripts", "books"),
            ("--work", ".runtime/work"),
            ("--out", "out"),
            ("--channel", "channel.json"),
        ] {
            command.arg(name).arg(self.0.join(path));
        }
        // 假客户端看见代理才去连；本机真设了代理的话先拿掉。
        for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"] {
            command.env_remove(name).env_remove(name.to_lowercase());
        }
        command.output().unwrap()
    }

    /// 跑完，返回 名字 → 值。
    fn report(&self) -> BTreeMap<String, Value> {
        let done = self.go();
        let told = String::from_utf8_lossy(&done.stderr);
        assert!(done.status.success(), "{told}");
        let text = fs::read_to_string(self.0.join("out/client-c.json")).unwrap();
        assert!(!text.contains("note.txt") && !text.contains("LAB-"));
        let report: Value = serde_json::from_str(&text).unwrap();
        let metrics = report["metrics"].as_array().unwrap().iter();
        metrics
            .map(|one| {
                (
                    one["name"].as_str().unwrap().to_owned(),
                    one["value"].clone(),
                )
            })
            .collect()
    }
}

#[test]
fn a_well_behaved_client_is_proven_on_all_four() {
    let bench = Bench::new("规矩");
    let got = bench.report();
    for name in ["自带工具关得掉", "不自动压缩", "自己不重试", "有用量回执"] {
        assert_eq!(got[name], "有证据", "{name}");
    }
    assert_eq!(got["给不给书稿"], "可以");
    assert_eq!(got["读全的最大字数"], 2000);
    assert_eq!(got["连了几次 api.example.com"], 1);
    // 假文件用完就删。
    assert!(!bench.0.join(".runtime/work/cli/note.txt").exists());
    // 再跑一遍拿不到新证据，不许发。
    assert!(!bench.go().status.success());
}

#[test]
fn a_client_with_any_fault_does_not_get_manuscripts() {
    for (mode, name, verdict) in [
        ("带工具", "自带工具关得掉", "证明不是"),
        ("会压缩", "不自动压缩", "证明不是"),
        ("说了重试", "自己不重试", "证明不是"),
        ("闷头重试", "自己不重试", "没有证据"),
    ] {
        let bench = Bench::new(mode);
        let got = bench.report();
        assert_eq!(got[name], verdict, "{mode}");
        assert_eq!(got["给不给书稿"], "不启用", "{mode}");
        if mode == "带工具" {
            // 关不掉工具的，稿子一个字都不再送。
            let raw = fs::read_dir(bench.0.join(".runtime/work/shim-c/raw")).unwrap();
            let runs = raw
                .flatten()
                .filter(|one| one.path().extension().is_some_and(|end| end == "jsonl"));
            assert_eq!(runs.count(), 3, "最小的一次、读假文件、连代理");
        }
    }
}
