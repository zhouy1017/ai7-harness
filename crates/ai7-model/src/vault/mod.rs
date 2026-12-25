//! 凭据保险箱：接口密钥只存在系统的受保护存储里（Windows 凭据管理器、macOS 钥匙串）。
//!
//! 能写入、替换、删除、查状态，取出来的 [`Secret`] 只能放进请求，本包以外看不到明文。
//! 存储用不了就报错，没有任何退路，更不会落到文件里。
//!
//! 系统调用可能卡住（钥匙串弹窗、凭据服务没响应），所以都放在一条专用线程上依次做，
//! 调用方最多等 5 秒。一个进程只开一个 [`Vault`]：系统不保证同一条目被并发读写时的先后。
//! 要在开着计时器的 tokio 运行时里用。不要放在周期性的路径上。

use std::{collections::HashMap, fmt, sync::Arc, sync::mpsc, thread, time::Duration};

use keyring_core::{CredentialStore, Entry};
use tokio::{sync::oneshot, time::timeout};

use crate::http::Secret;

#[cfg(test)]
mod tests;

/// 在系统保险箱里用的服务名、条目名和文字编码，都和 0.8.2 相同：升级上来的、用
/// `tools/enroll-dev-credential.mjs` 登记的密钥，接着能用。改了任何一样，已经存着的就找不到了。
const SERVICE: &str = "io.github.zhouy1017.ai7.model-service";
const ENTRY: &str = "credential-reference:";
const LIMIT: Duration = Duration::from_secs(5);
const MAX_ACCOUNT: usize = 256;
/// Windows 一条凭据最多 2560 字节，一个字符占两字节。
const MAX_SECRET: usize = 1280;

/// 保险箱的错误。里面不带系统给的原始错误：那里面可能有密钥字节。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultError {
    /// 系统保险箱用不了，或者超时没有回应。
    Unavailable,
    /// 系统不让读写这一条。
    Denied,
    /// 条目在，内容读不成一把密钥。
    Damaged,
    /// 没有这一条。
    Missing,
    /// 已经存着另一把密钥，写入不覆盖，要换就用替换。
    Occupied,
    /// 账号引用不能用。
    BadAccount,
    /// 交来的不像接口密钥（空、太长、带空格或非英文字符、网页 Cookie）。
    BadSecret,
    /// 写入或删除交出去以后没等到结果，可能做了，也可能没做。
    Unconfirmed,
}

impl VaultError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "VAULT_UNAVAILABLE",
            Self::Denied => "VAULT_DENIED",
            Self::Damaged => "VAULT_ENTRY_DAMAGED",
            Self::Missing => "VAULT_ENTRY_MISSING",
            Self::Occupied => "VAULT_ENTRY_OCCUPIED",
            Self::BadAccount => "VAULT_BAD_ACCOUNT",
            Self::BadSecret => "VAULT_BAD_SECRET",
            Self::Unconfirmed => "VAULT_UNCONFIRMED",
        }
    }
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = match self {
            Self::Unavailable => "系统保险箱现在用不了，稍后再试",
            Self::Denied => "系统不允许读写这把密钥，检查系统的授权提示",
            Self::Damaged => "存着的密钥读不出来，重新填写",
            Self::Missing => "这台电脑上没有这把密钥，先填写",
            Self::Occupied => "已经存着另一把密钥，要换就用替换",
            Self::BadAccount => "账号引用不能用",
            Self::BadSecret => "这不像接口密钥，不收网页 Cookie",
            Self::Unconfirmed => "没等到系统保险箱的结果，查一下状态",
        };
        write!(f, "{}：{text}", self.code())
    }
}

impl std::error::Error for VaultError {}

/// 脱敏状态。给界面的只有这个。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyStatus {
    Configured,
    NotConfigured,
    /// 库里记着这个账号，这台电脑的保险箱里没有（例如换机恢复以后）。
    NotOnThisMachine,
    Unreadable(VaultError),
}

struct Backend {
    /// 空着表示这台电脑上打不开系统保险箱。
    store: Option<Arc<CredentialStore>>,
    service: String,
    /// 建条目时给适配库的选项。
    modifiers: HashMap<&'static str, &'static str>,
}

impl Backend {
    fn entry(&self, account: &str) -> Result<Entry, VaultError> {
        let store = self.store.as_ref().ok_or(VaultError::Unavailable)?;
        let name = format!("{ENTRY}{account}");
        if self.modifiers.is_empty() {
            Entry::new_in_store(store, &self.service, &name)
        } else {
            let modifiers = self.modifiers.iter().map(|(k, v)| (*k, *v)).collect();
            Entry::new_in_store_with_modifiers(store, &self.service, &name, &modifiers)
        }
        .map_err(reason)
    }
}

type Job = Box<dyn FnOnce(&Backend) + Send>;

pub struct Vault {
    jobs: mpsc::Sender<Job>,
    limit: Duration,
}

impl Vault {
    /// 本机的系统保险箱。打不开也能建出来，以后每个动作报 [`VaultError::Unavailable`]。
    pub fn system() -> Self {
        Self::system_named(SERVICE)
    }

    /// 用给定的库，测试拿内存假实现用。
    pub fn with_store(store: Arc<CredentialStore>) -> Self {
        Self::start(Backend {
            store: Some(store),
            service: SERVICE.to_owned(),
            modifiers: HashMap::new(),
        })
    }

    fn system_named(service: &str) -> Self {
        let (store, modifiers) = system_store().unzip();
        Self::start(Backend {
            store,
            service: service.to_owned(),
            modifiers: modifiers.unwrap_or_default(),
        })
    }

    fn start(backend: Backend) -> Self {
        let (jobs, queue) = mpsc::channel::<Job>();
        // 线程起不来时队列没人收，每个动作都报不可用。
        let _ = thread::Builder::new()
            .name("ai7-vault".to_owned())
            .spawn(move || queue.into_iter().for_each(|job| job(&backend)));
        Self { jobs, limit: LIMIT }
    }

    /// 写入一把新密钥。已经是同一个值就算成功，是另一个值则不动它。
    pub async fn write(&self, account: &str, secret: Secret) -> Result<(), VaultError> {
        let secret = accept(&secret.0)?;
        self.change(account, move |entry| match read(entry) {
            Ok(old) if old.0 == secret.0 => Ok(()),
            Ok(_) => Err(VaultError::Occupied),
            Err(VaultError::Missing) => put(entry, &secret),
            Err(other) => Err(other),
        })
        .await
    }

    /// 换掉已有的密钥，损坏的条目也能换。本来没有则报 [`VaultError::Missing`]。
    pub async fn replace(&self, account: &str, secret: Secret) -> Result<(), VaultError> {
        let secret = accept(&secret.0)?;
        self.change(account, move |entry| match read(entry) {
            Ok(_) | Err(VaultError::Damaged) => put(entry, &secret),
            Err(other) => Err(other),
        })
        .await
    }

    /// 删掉密钥。本来就没有也算成功。
    pub async fn delete(&self, account: &str) -> Result<(), VaultError> {
        self.change(account, |entry| match entry.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(error) => Err(reason(error)),
        })
        .await
    }

    /// `recorded`：库里是否记着这个账号填过密钥。
    pub async fn status(&self, account: &str, recorded: bool) -> KeyStatus {
        match self.secret(account).await {
            Ok(_) => KeyStatus::Configured,
            Err(VaultError::Missing) if recorded => KeyStatus::NotOnThisMachine,
            Err(VaultError::Missing) => KeyStatus::NotConfigured,
            Err(error) => KeyStatus::Unreadable(error),
        }
    }

    /// 取出来发请求用。
    pub async fn secret(&self, account: &str) -> Result<Secret, VaultError> {
        self.run(account, read, VaultError::Unavailable).await
    }

    async fn change(
        &self,
        account: &str,
        action: impl FnOnce(&Entry) -> Result<(), VaultError> + Send + 'static,
    ) -> Result<(), VaultError> {
        self.run(account, action, VaultError::Unconfirmed).await
    }

    async fn run<T: Send + 'static>(
        &self,
        account: &str,
        action: impl FnOnce(&Entry) -> Result<T, VaultError> + Send + 'static,
        late: VaultError,
    ) -> Result<T, VaultError> {
        if account.is_empty()
            || account.len() > MAX_ACCOUNT
            || account.chars().any(char::is_control)
        {
            return Err(VaultError::BadAccount);
        }
        let account = account.to_owned();
        let (reply, answer) = oneshot::channel();
        let job: Job = Box::new(move |backend| {
            // 调用方已经不等了，排队的动作就不做了。
            if !reply.is_closed() {
                let _ = reply.send(backend.entry(&account).and_then(|entry| action(&entry)));
            }
        });
        self.jobs.send(job).map_err(|_| VaultError::Unavailable)?;
        match timeout(self.limit, answer).await {
            Ok(Ok(result)) => result,
            // 保险箱线程中途没了，做到哪一步不知道。
            Ok(Err(_)) | Err(_) => Err(late),
        }
    }
}

type SystemStore = (Arc<CredentialStore>, HashMap<&'static str, &'static str>);

#[cfg(windows)]
fn system_store() -> Option<SystemStore> {
    let store: Arc<CredentialStore> = windows_native_keyring_store::Store::new().ok()?;
    // 默认会随域账号漫游到别的电脑，这里限定留在本机。
    Some((store, HashMap::from([("persistence", "Local")])))
}

#[cfg(target_os = "macos")]
fn system_store() -> Option<SystemStore> {
    let store: Arc<CredentialStore> = apple_native_keyring_store::keychain::Store::new().ok()?;
    Some((store, HashMap::new()))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn system_store() -> Option<SystemStore> {
    None
}

/// 收下用户交来的密钥：去掉粘贴带来的首尾空白，再看像不像。
fn accept(text: &str) -> Result<Secret, VaultError> {
    let text = text.trim();
    if looks_like_key(text) {
        Ok(Secret(text.to_owned()))
    } else {
        Err(VaultError::BadSecret)
    }
}

fn looks_like_key(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    // 网页 Cookie：成串的带分号，单个的是“名字=值”（密钥里的等号只会在结尾补位），
    // 另有 claude.ai 的会话值单独认一下。
    let cookie = text.contains(';')
        || text.trim_end_matches('=').contains('=')
        || lower.starts_with("cookie:")
        || lower.starts_with("sk-ant-sid");
    !text.is_empty()
        && text.len() <= MAX_SECRET
        && text.bytes().all(|byte| byte.is_ascii_graphic())
        && !cookie
}

fn read(entry: &Entry) -> Result<Secret, VaultError> {
    let text = entry.get_password().map_err(reason)?;
    if looks_like_key(&text) {
        Ok(Secret(text))
    } else {
        Err(VaultError::Damaged)
    }
}

fn put(entry: &Entry, secret: &Secret) -> Result<(), VaultError> {
    entry.set_password(&secret.0).map_err(reason)
}

/// 把适配库的错误归类。原始错误到此为止，不带出去也不打印。
fn reason(error: keyring_core::Error) -> VaultError {
    use keyring_core::Error as E;
    match error {
        E::NoEntry => VaultError::Missing,
        E::BadEncoding(_) | E::BadDataFormat(..) | E::BadStoreFormat(_) | E::Ambiguous(_) => {
            VaultError::Damaged
        }
        E::NoStorageAccess(cause) | E::PlatformFailure(cause) => {
            if cfg!(target_os = "macos") {
                mac_reason(cause.as_ref())
            } else {
                windows_reason(cause.as_ref())
            }
        }
        _ => VaultError::Unavailable,
    }
}

/// Windows 适配库的系统错误类型没有公开，只能认它的文字 `Windows error code N`。
fn windows_reason(cause: &dyn std::error::Error) -> VaultError {
    match cause.to_string().strip_prefix("Windows error code ") {
        // ERROR_ACCESS_DENIED、ERROR_CANCELLED
        Some("5" | "1223") => VaultError::Denied,
        _ => VaultError::Unavailable,
    }
}

/// Mac 适配库交来的是 `security_framework` 的错误，本包不直接依赖它，
/// 认它的调试写法 `Error { code: N, .. }`。
fn mac_reason(cause: &(dyn std::error::Error + 'static)) -> VaultError {
    let text = format!("{cause:?}");
    let code = text
        .strip_prefix("Error { code: ")
        .and_then(|rest| rest.split([',', ' ']).next())
        .and_then(|code| code.parse::<i32>().ok());
    match code {
        // 用户取消、授权失败、没有写权限、别的程序建的条目、只读钥匙串。
        Some(-128 | -61 | -25244 | -25292 | -25293 | -25299) => VaultError::Denied,
        // errSecDecode
        Some(-26275) => VaultError::Damaged,
        _ => VaultError::Unavailable,
    }
}
