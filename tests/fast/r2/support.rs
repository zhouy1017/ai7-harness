//! 各块共用的：隔着内存管道和服务说话，和几句常问的。

use std::path::Path;

use ai7_protocol::{
    error::{ErrorKind, NotFound},
    ids::{FileToken, WriteId},
    message::{FileAccess, FileGrant},
    ops::{ActOp, ReadData, ReadOp, WriteOp, system::SystemStatus},
};

pub use crate::r1::client::{Client, hold, options, seed};

pub async fn status(client: &mut Client) -> SystemStatus {
    let Ok(ReadData::SystemStatus(status)) = client.read(ReadOp::SystemStatus).await else {
        panic!("状态什么时候都读得到");
    };
    status
}

/// 扮成壳，选好一个文件。
pub async fn choose(client: &mut Client, path: &Path, access: FileAccess) -> FileToken {
    let grant = FileGrant {
        token: FileToken::random(),
        path: path.to_str().unwrap().into(),
        access,
    };
    let token = grant.token;
    client.choose(grant).await;
    token
}

/// 问的是一部不存在的稿件：每一种读写都说找不到它，不说成别的，也不去建一个空库出来。
pub async fn no_such_manuscript(reads: Vec<ReadOp>, writes: Vec<WriteOp>) {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let missing = ErrorKind::NotFound(NotFound::Manuscript);
    for op in reads {
        let name = op.name();
        let error = client.read(op).await.unwrap_err();
        assert_eq!(error.kind, missing, "{name}");
    }
    for op in writes {
        let name = op.name();
        let error = client.write(WriteId::random(), op).await.unwrap_err();
        assert_eq!(error.kind, missing, "{name}");
    }
    client.close().await;
    assert!(!dir.join("books").exists());
}

/// 要用编辑选好的文件的事：不认得的令牌、选来做别的用的，都当场说没有这个文件。不等库打开，也不留下
/// 一件没做成的事。
pub async fn only_a_chosen_file(access: FileAccess, act: impl Fn(FileToken) -> ActOp) {
    let dir = ai7_tests::new_data_dir();
    crate::r1::old_format(&dir);
    let busy = hold(&dir.join("library.sqlite"));
    let mut client = Client::open(options(&dir)).await;
    let other = match access {
        FileAccess::Read => FileAccess::Write,
        FileAccess::Write => FileAccess::Read,
    };
    let wrong = choose(&mut client, &dir.join("library.sqlite"), other).await;
    for token in [FileToken::random(), wrong] {
        let error = client.act(act(token)).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::NotFound(NotFound::File));
    }
    let kinds = status(&mut client).await.operations;
    let kinds: Vec<_> = kinds.iter().map(|one| one.operation.kind()).collect();
    let name = act(FileToken::random()).name();
    assert!(!kinds.iter().any(|kind| kind.name() == name), "{kinds:?}");
    drop(busy);
    client.close().await;
}
