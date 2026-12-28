//! 能不能把书稿给它：先要证明过它没有任何自带工具（读文件、运行命令、上网、外接工具）。
//!
//! 只读模式不算证明，它照样看得到本机的文件。证据来自真客户端的实测（`docs/0.9/trials/e` 的“官方客户端四条”），
//! 登记在同目录的 `proven.json`，随软件一起发。一条登记写明：
//!
//! - `client`、`version`、`fingerprint`：验的是哪家、哪个版本、哪个程序。后两个照 [`super::find`] 交回的写。
//! - `launch`：验的时候用的参数和环境变量，见 [`launch_mark`]。这里改了一个参数，以前的证据就不算数。
//! - `checked_on`、`evidence`：哪天验的，记录在仓库的哪个文件。
//!
//! 四样有一样对不上，就是没有证明。现在三家都没有实测过，登记是空的。

use ai7_store::digest::Digest;
use serde::Deserialize;

use super::{Installed, OfficialClient};

pub(super) const SHIPPED: &str = include_str!("proven.json");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Register {
    pub(super) format: String,
    pub(super) proven: Vec<Proof>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Proof {
    client: String,
    version: String,
    fingerprint: String,
    launch: String,
    checked_on: String,
    evidence: String,
}

/// 为什么不能给书稿。越靠后，离对得上越近。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum NotProven {
    /// 这家从来没有实测过。
    NeverTested,
    /// 实测过别的版本，没测过这个。
    OtherVersion,
    /// 版本对得上，程序却不是实测过的那个。
    OtherProgram,
    /// 程序没变，启动它的参数变了。
    OtherLaunch,
    /// 看不出版本，或者看不出真正的程序是哪个。
    CannotTell,
}

impl NotProven {
    pub fn for_editor(self, client: OfficialClient) -> String {
        let name = client.for_editor();
        let why = match self {
            Self::NeverTested => "还没有实测过，不能保证它不会去读这台电脑上别的文件",
            Self::OtherVersion => "这个版本还没有实测过，不能保证它不会去读这台电脑上别的文件",
            Self::OtherProgram => "程序和实测过的不一样，不能保证它不会去读这台电脑上别的文件",
            Self::OtherLaunch => "启动它的办法改过，改过以后还没有实测",
            Self::CannotTell => "看不出装的是哪个版本、哪个程序",
        };
        format!("{name}{why}，所以不把书稿给它。请改用密钥接入的模型。")
    }
}

/// 能不能把书稿给装着的这一个。
///
/// 只看 `installed` 里记着的指纹。找到它以后程序可能自己升级过，真要给书稿时
/// [`super::SignedIn::prepare_manuscript`] 会重算一遍。
pub fn may_receive_manuscript(installed: &Installed) -> Result<(), NotProven> {
    judge(SHIPPED, installed)
}

/// 登记读不懂，就当作谁都没证明过。
pub(super) fn judge(register: &str, installed: &Installed) -> Result<(), NotProven> {
    let proofs = read(register).map_or_else(Vec::new, |register| register.proven);
    let name = installed.client.program_name();
    let of_client: Vec<_> = proofs.iter().filter(|one| one.client == name).collect();
    if of_client.is_empty() {
        return Err(NotProven::NeverTested);
    }
    let (Ok(version), Some(fingerprint)) = (&installed.version, &installed.fingerprint) else {
        return Err(NotProven::CannotTell);
    };
    let mut why = NotProven::OtherVersion;
    for proof in of_client {
        if proof.version != version.text {
            continue;
        }
        // 同一个版本按系统分好几条，有一条对得上就行。
        why = if proof.fingerprint != fingerprint.as_str() {
            why.max(NotProven::OtherProgram)
        } else if proof.launch != launch_mark(installed.client) {
            why.max(NotProven::OtherLaunch)
        } else {
            return Ok(());
        };
    }
    Err(why)
}

pub(super) fn read(register: &str) -> Option<Register> {
    let register: Register = serde_json::from_str(register).ok()?;
    // 说不出哪天验的、记录在哪的，不算证据。
    let backed = |proof: &Proof| !proof.checked_on.is_empty() && !proof.evidence.is_empty();
    (register.format == "ai7.no_tools/1" && register.proven.iter().all(backed)).then_some(register)
}

/// 写死的参数和环境变量的摘要，不含模型名。
pub(super) fn launch_mark(client: OfficialClient) -> String {
    let mut digest = Digest::default();
    for argument in client.arguments("") {
        digest = digest.text(&argument);
    }
    for (name, value) in client.extra_environment() {
        digest = digest.text(name).text(value);
    }
    let hash = digest.done();
    hash.iter().map(|byte| format!("{byte:02x}")).collect()
}
