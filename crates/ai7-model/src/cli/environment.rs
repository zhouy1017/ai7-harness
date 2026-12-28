//! 交给客户端的环境变量。

use std::{
    env,
    ffi::{OsStr, OsString},
    path::Path,
};

use super::OfficialClient;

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

/// 这家客户端启动时拿到的全部环境变量。
pub(super) fn for_client(
    client: OfficialClient,
    program: &Path,
    all: &[(OsString, OsString)],
) -> Option<Vec<(OsString, OsString)>> {
    let mut kept = normalize(all)?;
    also_look_beside(program, &mut kept);
    let fixed = client.extra_environment().iter();
    kept.extend(fixed.map(|(name, value)| (name.into(), value.into())));
    Some(kept)
}

/// 把程序自己的目录加在 `PATH` 末尾。npm 装的那种要用旁边的 `node`，
/// 而 Mac 上从图标打开的程序，`PATH` 里没有那个目录。
fn also_look_beside(program: &Path, kept: &mut [(OsString, OsString)]) {
    let path = kept.iter_mut().find(|(name, _)| is(name, "PATH"));
    if let (Some((_, path)), Some(beside)) = (path, program.parent())
        && env::split_paths(path).all(|one| one != beside)
        && let Ok(longer) = env::join_paths(
            env::split_paths(path)
                .chain([beside.to_owned()])
                .collect::<Vec<_>>(),
        )
    {
        *path = longer;
    }
}

pub(super) fn value<'a>(all: &'a [(OsString, OsString)], wanted: &str) -> Option<&'a OsStr> {
    all.iter()
        .find(|(name, value)| is(name, wanted) && !value.is_empty())
        .map(|(_, value)| value.as_os_str())
}

/// 换掉一个，原来有几个都去掉。
pub(super) fn replace(all: &mut Vec<(OsString, OsString)>, wanted: &str, value: &OsStr) {
    all.retain(|(name, _)| !is(name, wanted));
    all.push((wanted.into(), value.into()));
}

fn is(name: &OsStr, wanted: &str) -> bool {
    name.eq_ignore_ascii_case(wanted)
}

/// 锁和进程只用同一份大写键。不同系统对同名变量的取舍不同，值冲突时不猜。
pub(super) fn normalize(all: &[(OsString, OsString)]) -> Option<Vec<(OsString, OsString)>> {
    let mut kept = Vec::new();
    for &name in ALLOWED {
        if name.ends_with("_API_KEY") || name.ends_with("_BASE_URL") {
            continue;
        }
        let mut values = all.iter().filter(|(key, _)| is(key, name)).map(|(_, v)| v);
        if let Some(first) = values.next() {
            if values.any(|other| other != first) {
                return None;
            }
            if !first.is_empty() {
                kept.push((name.into(), first.clone()));
            }
        }
    }
    Some(kept)
}
