//! 密钥的写入、替换、删除、查状态。只用内存假实现。

use std::{
    any::Any,
    collections::HashMap,
    fs,
    path::Path,
    sync::{Arc, Mutex, mpsc},
};

use ai7_model::vault::Vault;
use ai7_protocol::{
    error::*,
    ids::AccountId,
    message::*,
    ops::{ActData, ActOp, ReadData, ReadOp, credential::*},
};
use ai7_service::Options;
use keyring_core::{CredentialStore, Entry, api::CredentialStoreApi};

use super::{
    cancelled,
    client::{Client, options},
};

const KEY: &str = "not-a-real-key-AbC123";
const OTHER: &str = "not-a-real-key-XyZ789";

fn set(account: AccountId, key: &str) -> SetCredential {
    SetCredential {
        account,
        secret: SecretText(key.into()),
    }
}

async fn status(client: &mut Client, account: AccountId) -> Result<CredentialStatus, ServiceError> {
    match client
        .read(ReadOp::CredentialStatus(CredentialAccount { account }))
        .await?
    {
        ReadData::CredentialStatus(status) => Ok(status),
        other => panic!("{other:?}"),
    }
}

fn failed(reason: CredentialFailed) -> ServiceError {
    ErrorKind::CredentialFailed(reason).into()
}

#[tokio::test]
async fn a_key_is_written_replaced_and_deleted_but_never_read_back() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let account = AccountId::random();
    let gone = CredentialAccount { account };
    assert_eq!(
        status(&mut client, account).await,
        Ok(CredentialStatus::NotConfigured)
    );
    assert_eq!(
        client.act(ActOp::CredentialWrite(set(account, KEY))).await,
        Ok(ActData::CredentialWrite)
    );
    assert_eq!(
        status(&mut client, account).await,
        Ok(CredentialStatus::Configured)
    );
    assert_eq!(
        client
            .act(ActOp::CredentialReplace(set(account, OTHER)))
            .await,
        Ok(ActData::CredentialReplace)
    );
    assert_eq!(
        client.act(ActOp::CredentialDelete(gone)).await,
        Ok(ActData::CredentialDelete)
    );
    assert_eq!(
        status(&mut client, account).await,
        Ok(CredentialStatus::NotConfigured)
    );
    let heard = String::from_utf8_lossy(&client.heard).into_owned();
    assert!(!heard.contains(KEY) && !heard.contains(OTHER));
    client.close().await;

    let shown = format!("{:?}", ActOp::CredentialWrite(set(account, KEY)));
    assert!(!shown.contains(KEY), "{shown}");
}

/// 协议里带密钥的类型只有写入和替换的参数用到。
#[test]
fn no_message_from_the_service_can_carry_a_key() {
    let generated = Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/src/generated");
    let users: Vec<String> = fs::read_dir(generated)
        .unwrap()
        .filter_map(|entry| {
            let path = entry.unwrap().path();
            let text = fs::read_to_string(&path).unwrap();
            text.contains("from \"./SecretText\"")
                .then(|| path.file_name().unwrap().to_string_lossy().into_owned())
        })
        .collect();
    assert_eq!(users, ["SetCredential.ts"]);
}

#[tokio::test]
async fn each_refusal_says_why() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let account = AccountId::random();
    assert_eq!(
        client
            .act(ActOp::CredentialReplace(set(account, KEY)))
            .await,
        Err(failed(CredentialFailed::Missing))
    );
    assert_eq!(
        client
            .act(ActOp::CredentialWrite(set(account, "a=1; b=2")))
            .await,
        Err(failed(CredentialFailed::InvalidInput))
    );
    client
        .act(ActOp::CredentialWrite(set(account, KEY)))
        .await
        .unwrap();
    let occupied = client
        .act(ActOp::CredentialWrite(set(account, OTHER)))
        .await
        .unwrap_err();
    assert_eq!(occupied, failed(CredentialFailed::Occupied));
    assert_eq!(occupied.next, NextStep::UseReplace);
    client.close().await;

    // 系统保险箱用不了：四个操作都照实说。
    let mut client = Client::open(Options::new(dir.clone())).await;
    let unavailable = failed(CredentialFailed::Unavailable);
    assert_eq!(status(&mut client, account).await, Err(unavailable.clone()));
    for op in [
        ActOp::CredentialWrite(set(account, KEY)),
        ActOp::CredentialReplace(set(account, KEY)),
        ActOp::CredentialDelete(CredentialAccount { account }),
    ] {
        assert_eq!(client.act(op).await, Err(unavailable.clone()));
    }
    client.close().await;
}

/// 系统保险箱卡住的样子：找条目时等着放行。
struct Stuck {
    inner: Arc<CredentialStore>,
    reached: Mutex<mpsc::Sender<()>>,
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
        let _ = self.reached.lock().unwrap().send(());
        // 放行的那一头扔掉以后不再等。
        let _ = self.gate.lock().unwrap().recv();
        self.inner.build(service, user, modifiers)
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

/// 取消以后：改动类的说“不知道改没改，先查状态”，查状态的就是取消。
#[tokio::test]
async fn a_stuck_vault_can_be_given_up_on() {
    let account = AccountId::random();
    let asked = CredentialAccount { account };
    for op in [
        Some(ActOp::CredentialWrite(set(account, KEY))),
        Some(ActOp::CredentialReplace(set(account, KEY))),
        Some(ActOp::CredentialDelete(asked.clone())),
        None,
    ] {
        let (reached, at_the_vault) = mpsc::channel();
        let (open, gate) = mpsc::channel();
        let store = Arc::new(Stuck {
            inner: ai7_tests::memory_credentials(),
            reached: Mutex::new(reached),
            gate: Mutex::new(gate),
        });
        let dir = ai7_tests::new_data_dir();
        let mut start = options(&dir);
        start.vault = Some(Arc::new(Vault::with_store(store)));
        let mut client = Client::open(start).await;
        let change = op.is_some();
        let id = match op {
            Some(op) => client.send_act(op).await,
            None => {
                client
                    .send_read(ReadOp::CredentialStatus(asked.clone()))
                    .await
            }
        };
        tokio::task::spawn_blocking(move || at_the_vault.recv())
            .await
            .unwrap()
            .unwrap();
        client.cancel(CancelTarget::Request(id)).await;
        let expected = if change {
            failed(CredentialFailed::Unconfirmed)
        } else {
            cancelled()
        };
        if change {
            assert_eq!(expected.next, NextStep::CheckStatus);
        }
        assert_eq!(
            client.response(id).await,
            Outcome::Failed { error: expected }
        );
        drop(open);
        client.close().await;
    }
}
