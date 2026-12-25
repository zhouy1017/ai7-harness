use std::{
    any::Any,
    collections::HashMap,
    sync::{Mutex, mpsc},
};

use ai7_tests::memory_credentials;
use keyring_core::{api::CredentialStoreApi, mock};

use super::*;

const ACCOUNT: &str = "00000000-0000-4000-8000-000000000000";
const NAME: &str = "credential-reference:00000000-0000-4000-8000-000000000000";
const KEY: &str = "fake-key-AbC123";
const OTHER: &str = "fake-key-XyZ789";

fn key(text: &str) -> Secret {
    Secret(text.to_owned())
}

fn fake() -> (Vault, Arc<CredentialStore>) {
    let store = memory_credentials();
    (Vault::with_store(store.clone()), store)
}

fn entry(store: &Arc<CredentialStore>) -> Entry {
    Entry::new_in_store(store, SERVICE, NAME).unwrap()
}

/// 让内存库的下一次调用失败。
fn fail_next(store: &Arc<CredentialStore>, error: keyring_core::Error) {
    let entry = entry(store);
    let cred: &mock::Cred = entry.as_any().downcast_ref().unwrap();
    cred.set_error(error);
}

async fn stored(vault: &Vault) -> String {
    vault.secret(ACCOUNT).await.unwrap().0
}

#[tokio::test]
async fn write_replace_delete_and_status() {
    let (vault, _) = fake();
    let status = async |recorded| vault.status(ACCOUNT, recorded).await;
    assert_eq!(status(false).await, KeyStatus::NotConfigured);
    assert_eq!(status(true).await, KeyStatus::NotOnThisMachine);
    assert_eq!(
        vault.replace(ACCOUNT, key(KEY)).await,
        Err(VaultError::Missing)
    );
    assert_eq!(status(false).await, KeyStatus::NotConfigured);

    vault.write(ACCOUNT, key(KEY)).await.unwrap();
    assert_eq!(status(false).await, KeyStatus::Configured);
    assert_eq!(stored(&vault).await, KEY);

    vault.replace(ACCOUNT, key(OTHER)).await.unwrap();
    assert_eq!(stored(&vault).await, OTHER);

    vault.delete(ACCOUNT).await.unwrap();
    vault.delete(ACCOUNT).await.unwrap();
    assert_eq!(status(false).await, KeyStatus::NotConfigured);
    assert_eq!(vault.secret(ACCOUNT).await.err(), Some(VaultError::Missing));
}

#[tokio::test]
async fn writing_the_same_value_again_succeeds_and_never_overwrites_another() {
    let (vault, _) = fake();
    vault.write(ACCOUNT, key(KEY)).await.unwrap();
    vault.write(ACCOUNT, key(KEY)).await.unwrap();
    // 粘贴时带上的首尾空白不算另一个值。
    vault
        .write(ACCOUNT, key(&format!(" {KEY}\r\n")))
        .await
        .unwrap();
    assert_eq!(
        vault.write(ACCOUNT, key(OTHER)).await,
        Err(VaultError::Occupied)
    );
    assert_eq!(stored(&vault).await, KEY);
}

#[tokio::test]
async fn cookies_and_unusable_text_are_refused_and_nothing_is_stored() {
    let (vault, _) = fake();
    let long = "k".repeat(MAX_SECRET + 1);
    for bad in [
        "",
        "   ",
        "a=1; b=2",
        "sessionKey=abc123",
        "__Secure-next-auth.session-token=abc",
        "sk-ant-sid01-abcdef",
        "Cookie:abc",
        "Bearer abc",
        "abc;",
        "abc\ndef",
        "密钥",
        &long,
    ] {
        assert_eq!(
            vault.write(ACCOUNT, key(bad)).await,
            Err(VaultError::BadSecret),
            "{bad:?}"
        );
    }
    assert_eq!(vault.status(ACCOUNT, false).await, KeyStatus::NotConfigured);
    // 结尾的等号是编码补位，不是 Cookie。
    vault.write(ACCOUNT, key("abc+/def==")).await.unwrap();
}

#[tokio::test]
async fn bad_account_references_are_refused() {
    let (vault, _) = fake();
    for bad in ["", "a\0b", &"a".repeat(MAX_ACCOUNT + 1)] {
        assert_eq!(
            vault.write(bad, key(KEY)).await,
            Err(VaultError::BadAccount)
        );
        assert_eq!(vault.delete(bad).await, Err(VaultError::BadAccount));
        assert_eq!(
            vault.status(bad, true).await,
            KeyStatus::Unreadable(VaultError::BadAccount)
        );
    }
}

#[tokio::test]
async fn a_damaged_entry_is_reported_and_can_be_replaced() {
    let (vault, store) = fake();
    for damaged in [&b""[..], b"\xff\xfe", b"two words"] {
        entry(&store).set_secret(damaged).unwrap();
        assert_eq!(
            vault.status(ACCOUNT, true).await,
            KeyStatus::Unreadable(VaultError::Damaged)
        );
        assert_eq!(vault.secret(ACCOUNT).await.err(), Some(VaultError::Damaged));
        assert_eq!(
            vault.write(ACCOUNT, key(KEY)).await,
            Err(VaultError::Damaged)
        );
        vault.replace(ACCOUNT, key(KEY)).await.unwrap();
        assert_eq!(stored(&vault).await, KEY);
    }
}

#[tokio::test]
async fn platform_errors_keep_their_own_code_and_drop_the_bytes_they_carry() {
    use keyring_core::Error as E;
    let (vault, store) = fake();
    vault.write(ACCOUNT, key(KEY)).await.unwrap();
    let cause = || "没有细节".into();
    for (error, expected) in [
        (E::NoStorageAccess(cause()), VaultError::Unavailable),
        (E::PlatformFailure(cause()), VaultError::Unavailable),
        (E::BadEncoding(KEY.into()), VaultError::Damaged),
        (E::BadDataFormat(KEY.into(), cause()), VaultError::Damaged),
    ] {
        fail_next(&store, error);
        let got = vault.secret(ACCOUNT).await.err().unwrap();
        assert_eq!(got, expected);
        assert!(!format!("{got:?} {got}").contains(KEY));
    }
    // 读不到原值时，写入、替换、删除都要报错，不能当成没有。
    for _ in 0..3 {
        fail_next(&store, E::NoStorageAccess(cause()));
        assert_eq!(
            vault.write(ACCOUNT, key(OTHER)).await,
            Err(VaultError::Unavailable)
        );
        fail_next(&store, E::NoStorageAccess(cause()));
        assert_eq!(
            vault.replace(ACCOUNT, key(OTHER)).await,
            Err(VaultError::Unavailable)
        );
        fail_next(&store, E::NoStorageAccess(cause()));
        assert_eq!(vault.delete(ACCOUNT).await, Err(VaultError::Unavailable));
    }
    assert_eq!(stored(&vault).await, KEY);
}

/// 照两个适配库里系统错误的写法造出来的假错误。
struct Coded(&'static str);

impl std::fmt::Debug for Coded {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::fmt::Display for Coded {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Coded {}

#[test]
fn system_error_codes_separate_refused_from_unavailable() {
    use VaultError::{Damaged, Denied, Unavailable};
    let windows = |text| windows_reason(&Coded(text));
    assert_eq!(windows("Windows error code 5"), Denied);
    assert_eq!(windows("Windows error code 1223"), Denied);
    assert_eq!(windows("Windows error code 50"), Unavailable);
    assert_eq!(windows("Windows ERROR_NO_SUCH_LOGON_SESSION"), Unavailable);
    let mac = |text| mac_reason(&Coded(text));
    for code in [-128, -61, -25244, -25292, -25293, -25299] {
        let text = format!("Error {{ code: {code}, message: \"x\" }}");
        assert_eq!(mac(text.leak()), Denied, "{code}");
    }
    assert_eq!(mac("Error { code: -26275 }"), Damaged);
    assert_eq!(mac("Error { code: -25291 }"), Unavailable);
    assert_eq!(mac("Error { code: -25308 }"), Unavailable);
    assert_eq!(mac("认不出的写法"), Unavailable);
}

#[test]
fn each_error_has_its_own_code() {
    use VaultError::*;
    let all = [
        Unavailable,
        Denied,
        Damaged,
        Missing,
        Occupied,
        BadAccount,
        BadSecret,
        Unconfirmed,
    ];
    let codes: std::collections::HashSet<_> = all.iter().map(|e| e.code()).collect();
    assert_eq!(codes.len(), all.len());
}

#[tokio::test]
async fn a_fetched_secret_cannot_be_formatted() {
    let (vault, _) = fake();
    vault.write(ACCOUNT, key(KEY)).await.unwrap();
    let secret = vault.secret(ACCOUNT).await.unwrap();
    assert!(!format!("{secret:?} {secret:#?}").contains(KEY));
    let status = vault.status(ACCOUNT, true).await;
    assert!(!format!("{status:?}").contains(KEY));
}

/// 0.8.2 存着的密钥要接着能用，所以服务名和条目名一个字也不能变。
#[tokio::test]
async fn a_key_saved_by_the_old_version_is_found() {
    let (vault, store) = fake();
    let old = "io.github.zhouy1017.ai7.model-service";
    let entry = Entry::new_in_store(&store, old, NAME).unwrap();
    entry.set_password(KEY).unwrap();
    assert_eq!(stored(&vault).await, KEY);
}

/// 可以卡住的内存库：每次取条目前等一个放行。
struct Stuck {
    inner: Arc<CredentialStore>,
    gate: Mutex<mpsc::Receiver<()>>,
}

impl CredentialStoreApi for Stuck {
    fn vendor(&self) -> String {
        "stuck".into()
    }
    fn id(&self) -> String {
        "stuck".into()
    }
    fn build(
        &self,
        service: &str,
        user: &str,
        modifiers: Option<&HashMap<&str, &str>>,
    ) -> keyring_core::Result<Entry> {
        // 放行端关掉以后不再卡。
        let _ = self.gate.lock().unwrap().recv();
        self.inner.build(service, user, modifiers)
    }
    fn as_any(&self) -> &dyn Any {
        self
    }
}

#[tokio::test]
async fn a_stuck_store_times_out_and_abandoned_writes_never_run() {
    let (open, gate) = mpsc::channel();
    let store = memory_credentials();
    let mut vault = Vault::with_store(Arc::new(Stuck {
        inner: store.clone(),
        gate: Mutex::new(gate),
    }));
    vault.limit = Duration::from_millis(50);
    // 第一个卡在系统调用里，后两个在排队。
    assert_eq!(
        vault.status(ACCOUNT, false).await,
        KeyStatus::Unreadable(VaultError::Unavailable)
    );
    assert_eq!(
        vault.write(ACCOUNT, key(KEY)).await,
        Err(VaultError::Unconfirmed)
    );
    assert_eq!(vault.delete(ACCOUNT).await, Err(VaultError::Unconfirmed));
    drop(open);
    vault.limit = LIMIT;
    // 已经告诉调用方没确认的排队写入，事后不能再偷偷做。
    assert_eq!(vault.status(ACCOUNT, false).await, KeyStatus::NotConfigured);
}

/// 真实系统保险箱。只碰本次自己的条目：服务名带任务号和随机后缀。
#[cfg(any(windows, target_os = "macos"))]
#[tokio::test]
async fn the_system_store_round_trips_and_leaves_nothing_behind() {
    use std::hash::{BuildHasher, RandomState};

    /// 中途失败也要把条目删掉。
    struct Cleanup(String);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let (store, _) = system_store().expect("系统保险箱打不开，清不掉测试条目");
            let entry = Entry::new_in_store(&store, &self.0, NAME).unwrap();
            let _ = entry.delete_credential();
        }
    }

    let task = ai7_tests::task_id().unwrap();
    let suffix = RandomState::new().hash_one(std::process::id());
    let service = format!("ai7-test-{task}-{suffix:016x}");
    let _cleanup = Cleanup(service.clone());
    let vault = Vault::system_named(&service);

    assert_eq!(vault.status(ACCOUNT, false).await, KeyStatus::NotConfigured);
    vault.write(ACCOUNT, key(KEY)).await.unwrap();
    vault.write(ACCOUNT, key(KEY)).await.unwrap();
    assert_eq!(stored(&vault).await, KEY);
    vault.replace(ACCOUNT, key(OTHER)).await.unwrap();
    assert_eq!(stored(&vault).await, OTHER);

    // 密钥只留在这台电脑上，不随域账号漫游。
    #[cfg(windows)]
    {
        let (store, _) = system_store().unwrap();
        let entry = Entry::new_in_store(&store, &service, NAME).unwrap();
        assert_eq!(entry.get_attributes().unwrap()["persistence"], "Local");
    }

    vault.delete(ACCOUNT).await.unwrap();
    vault.delete(ACCOUNT).await.unwrap();
    assert_eq!(vault.status(ACCOUNT, false).await, KeyStatus::NotConfigured);
}
