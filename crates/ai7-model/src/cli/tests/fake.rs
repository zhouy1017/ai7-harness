//! 假客户端：编译一次，改成哪家的名字就当哪家用。`tests/fast/cli_track` 也用这一份。

use std::{
    ffi::OsString,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
};

/// 编译一次，各条测试共用。
fn compiled() -> &'static Path {
    static PROGRAM: OnceLock<PathBuf> = OnceLock::new();
    PROGRAM.get_or_init(|| {
        let directory = ai7_tests::shared_data(ai7_tests::new_data_dir);
        let source = directory.join("fake.rs");
        fs::write(&source, include_str!("../fake_client.rs")).unwrap();
        let program = directory
            .join("fake")
            .with_extension(std::env::consts::EXE_EXTENSION);
        let status = Command::new("rustc")
            .args(["--edition", "2024", "-o"])
            .arg(&program)
            .arg(&source)
            .status()
            .unwrap();
        assert!(status.success(), "假客户端编不过");
        program
    })
}

/// 把假客户端放到这里。
pub fn put(program: &Path) {
    fs::create_dir_all(program.parent().unwrap()).unwrap();
    // 用硬链接，不重新写一遍程序文件：刚写完就运行，在 Linux 上偶尔会报“文件正忙”。
    fs::hard_link(compiled(), program).unwrap();
}

/// 一家假客户端，和它自己的一台“电脑”：用户目录、`PATH` 都在测试目录里，看不见本机真的那几家。
pub struct Fake {
    pub home: PathBuf,
    pub program: PathBuf,
}

impl Fake {
    pub fn new(name: &str) -> Self {
        let home = ai7_tests::new_data_dir();
        let program = home.join(name.to_owned() + std::env::consts::EXE_SUFFIX);
        put(&program);
        let fake = Self { home, program };
        fake.set("output", "");
        fake.set("code", "0");
        fake.set("then", "");
        fake
    }

    pub fn set(&self, name: &str, value: &str) {
        let script = self.home.join("script").join(name);
        fs::create_dir_all(script.parent().unwrap()).unwrap();
        fs::write(script, value).unwrap();
    }

    /// 问这几个参数时怎么答。
    pub fn answers(&self, question: &str, output: &str, aside: &str, code: i32) {
        self.set(&format!("short/{question}/output"), output);
        self.set(&format!("short/{question}/aside"), aside);
        self.set(&format!("short/{question}/code"), &code.to_string());
    }

    pub fn started(&self) -> bool {
        self.home.join("seen").exists()
    }

    pub fn seen(&self, name: &str) -> String {
        fs::read_to_string(self.home.join("seen").join(name)).unwrap()
    }

    /// 只有测试自己的目录。
    pub fn environment(&self) -> Vec<(OsString, OsString)> {
        let user = self.home.join("user");
        [
            ("PATH", self.home.clone()),
            ("HOME", user.clone()),
            ("USERPROFILE", user.clone()),
            ("APPDATA", user.join("roaming")),
            ("LOCALAPPDATA", user.join("local")),
            ("PROGRAMFILES", user.join("programs")),
        ]
        .map(|(name, value)| (name.into(), value.into()))
        .to_vec()
    }
}
