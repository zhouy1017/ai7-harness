//! 交给客户端的环境变量。

use std::ffi::OsString;

/// 只有这些能传下去，比较时不分大小写。其余全部不传。
const ALLOWED: &[&str] = &[
    // 系统运行要用的。
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    // 客户端找自己登录状态要用的。
    "HOME",
    "USER",
    "LOGNAME",
    "USERNAME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "PROGRAMFILES",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    // 本机代理和证书。
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "NODE_EXTRA_CA_CERTS",
];

pub(super) fn keep_allowed(all: Vec<(OsString, OsString)>) -> Vec<(OsString, OsString)> {
    all.into_iter()
        .filter(|(name, _)| {
            name.to_str().is_some_and(|name| {
                let name = name.to_ascii_uppercase();
                // 白名单以后不管怎么加，这两类都不放行。
                !name.ends_with("_API_KEY")
                    && !name.ends_with("_BASE_URL")
                    && ALLOWED.contains(&name.as_str())
            })
        })
        .collect()
}
