//! 开机：换格式、坏了的总库、没有列出来的书。

use std::{fs, path::Path};

use ai7_protocol::{
    error::{ErrorKind, StorageFailed},
    exit,
    handshake::LastExit,
    ids::{AccountId, ImportId, PackageId, ServiceEpoch, WriteId},
    message::{DataVersion, EventBody, ServerMessage, ServiceEvent},
    operation::OperationKind,
    ops::{
        ActData, ActOp, ReadData, ReadOp, WriteOp,
        backup::BackupScope,
        credential::CredentialAccount,
        import::CloseImport,
        legacy::LegacyFolder,
        library::{BookShelf, ReadBooks, ShelveBook},
        restore::{ClosePackage, OpenMerge, ReadMerge},
        system::{DataState, UnlistedBooks},
    },
};
use rusqlite::Connection;

use super::{
    recovery::{back_up, backup_to, open, restarted, restore, texts},
    support::{Client, hold, options, seed, status},
};

/// 换新格式的时候说正在准备，换完就能用；没有数过的书，第几稿是空的，不编数。
#[tokio::test]
async fn an_older_library_says_what_state_it_is_in() {
    let dir = ai7_tests::new_data_dir();
    crate::r1::old_format(&dir);
    let busy = hold(&dir.join("library.sqlite"));
    let mut client = Client::open(options(&dir)).await;
    assert_eq!(status(&mut client).await.data, DataState::Preparing);
    drop(busy);
    let books = ReadOp::Books(ReadBooks::default());
    let Ok(ReadData::Books(all)) = client.read(books.clone()).await else {
        panic!("应当读到书目");
    };
    assert_eq!(all.items, []);
    let now = status(&mut client).await;
    assert_eq!((now.data, now.unlisted), (DataState::Ready, None));
    client.close().await;

    seed(&dir, &[("自拟", "秋夜")]);
    let mut client = Client::open(options(&dir)).await;
    let Ok(ReadData::Books(all)) = client.read(books).await else {
        panic!("应当读到书目");
    };
    assert_eq!(all.items[0].round, None);
    client.close().await;
}

/// 换了库、请壳重新启动的，是都关好了才走的，不当成意外退出，不用从头核对一遍。出了错才没的照样核对。
#[tokio::test]
async fn a_restart_it_asked_for_needs_no_check() {
    for (code, unresponsive, checked) in [
        (exit::RESTART, false, false),
        (exit::RESTART, true, true),
        (exit::UNHANDLED_ERROR, false, true),
    ] {
        let dir = ai7_tests::new_data_dir();
        seed(&dir, &[("自拟", "秋夜")]);
        // 库换过就写不了“正常关闭”，留下的是没有写完的一行。
        let epoch = ServiceEpoch::random();
        Connection::open(dir.join("library.sqlite"))
            .unwrap()
            .execute(
                "INSERT INTO service_runs (epoch) VALUES (?1)",
                [epoch.to_string()],
            )
            .unwrap();
        let last = LastExit {
            epoch,
            unresponsive,
            code: Some(code),
        };
        let mut client = Client::open_after(options(&dir), Some(last)).await;
        let books = ReadOp::Books(ReadBooks::default());
        assert!(client.read(books).await.is_ok());
        let checks = client.close().await.into_iter().filter(|message| {
            matches!(message, ServerMessage::Event(ServiceEvent {
                body: EventBody::Operation(operation), ..
            }) if matches!(operation.kind(), OperationKind::CheckStore { .. }))
        });
        assert_eq!(checks.count() > 0, checked, "{code}");
    }
}

fn books() -> ReadOp {
    ReadOp::Books(ReadBooks::default())
}

/// 总库坏了：还打得开软件，说清楚只能从备份恢复，别的一概不做；恢复完重新启动，书和字都在。
async fn brought_back(spoil: impl Fn(&Path)) {
    let dir = ai7_tests::new_data_dir();
    let ids = seed(&dir, &[("秋夜", "秋夜的字"), ("渡口", "渡口的字")]);
    let to = ai7_tests::new_data_dir().join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    back_up(&mut client, &to).await;
    client.close().await;
    spoil(&dir.join("library.sqlite"));

    // 只是打开看看又关掉，下次还是这样。
    for _ in 0..2 {
        let mut client = Client::open(options(&dir)).await;
        let unreadable = ErrorKind::StorageFailed(StorageFailed::Unreadable);
        assert_eq!(client.read(books()).await.unwrap_err().kind, unreadable);
        let now = status(&mut client).await;
        assert_eq!((now.data, now.unlisted), (DataState::RestoreOnly, None));

        let (package, account) = (PackageId::random(), AccountId::random());
        let after = None;
        for op in [
            ReadOp::MergeBooks(ReadMerge { package, after }),
            ReadOp::CredentialStatus(CredentialAccount { account }),
        ] {
            let name = op.name();
            let error = client.read(op).await.unwrap_err();
            assert_eq!(error.kind, unreadable, "{name}");
        }
        let shelve = WriteOp::ShelveBook(ShelveBook {
            base: DataVersion(0),
            book: ids[0],
            shelf: BookShelf::Removed,
        });
        let error = client.write(WriteId::random(), shelve).await.unwrap_err();
        assert_eq!(error.kind, unreadable);
        let other = ai7_tests::new_data_dir().join("不该有.zip");
        for op in [
            backup_to(&other, true),
            ActOp::LegacyPreview(LegacyFolder {
                folder: dir.to_str().unwrap().into(),
            }),
            ActOp::ImportClose(CloseImport {
                import: ImportId::random(),
            }),
            ActOp::CredentialDelete(CredentialAccount { account }),
            ActOp::MergeOpen(OpenMerge { package }),
        ] {
            let name = op.name();
            let error = client.act(op).await.unwrap_err();
            assert_eq!(error.kind, unreadable, "{name}");
        }

        let preview = open(&mut client, &to).await.unwrap();
        assert!(preview.library_unreadable);
        let package = preview.package;
        let one = restore(package, BackupScope::Book { book: ids[0] });
        assert_eq!(client.act(one).await.unwrap_err().kind, unreadable);
        let close = ActOp::BackupClose(ClosePackage { package });
        assert_eq!(client.act(close).await, Ok(ActData::BackupClose));
        client.close().await;
    }

    let mut client = Client::open(options(&dir)).await;
    let package = open(&mut client, &to).await.unwrap().package;
    let asked = restore(package, BackupScope::Library);
    assert!(client.act(asked).await.is_ok());
    let mut client = restarted(client, &dir).await;
    let now = [("渡口", "渡口的字"), ("秋夜", "秋夜的字")];
    let now = now.map(|(title, text)| (title.into(), text.into()));
    assert_eq!(texts(&mut client).await, now);
    assert_eq!(status(&mut client).await.data, DataState::Ready);
    client.edit("秋夜", "还能改，").await;
    client.close().await;
}

#[tokio::test]
async fn a_broken_library_only_takes_a_whole_restore() {
    brought_back(|library| fs::write(library, "坏了".repeat(3000)).unwrap()).await;
}

/// 文件不见了，打开时会建一个空的，不能就此当成“书库是空的”。
#[tokio::test]
async fn a_vanished_library_only_takes_a_whole_restore() {
    brought_back(|library| fs::remove_file(library).unwrap()).await;
}

/// 总库正被别的程序占着：请编辑关掉那个程序再重开，不引到恢复，连备份包也不收。那边放开了、还没有重开的时候
/// 也一样，不能拿旧备份换掉一份好的；重开以后一切照旧。
#[tokio::test]
async fn a_library_in_use_elsewhere_is_not_a_broken_one() {
    /// 丢掉它就是放开。
    type Held = Box<dyn Send>;
    fn written_to(library: &Path) -> Held {
        let busy = Connection::open(library).unwrap();
        let all = "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE held (a)";
        busy.execute_batch(all).unwrap();
        Box::new(busy)
    }
    /// 读得了，写不进去。
    fn being_written(library: &Path) -> Held {
        let busy = Connection::open(library).unwrap();
        busy.execute_batch("BEGIN IMMEDIATE").unwrap();
        Box::new(busy)
    }
    /// Windows 上加了锁的，别人一个字节也读不了，数据库只说读不了，不说被占着。
    #[cfg(windows)]
    fn all_locked(library: &Path) -> Held {
        let file = fs::File::open(library).unwrap();
        file.try_lock().unwrap();
        Box::new(file)
    }
    let ways: &[fn(&Path) -> Held] = &[
        written_to,
        being_written,
        #[cfg(windows)]
        all_locked,
    ];
    for hold in ways {
        let dir = ai7_tests::new_data_dir();
        seed(&dir, &[("秋夜", "秋夜的字")]);
        let to = ai7_tests::new_data_dir().join("整库.zip");
        let mut client = Client::open(options(&dir)).await;
        back_up(&mut client, &to).await;
        client.edit("秋夜", "备份以后，").await;
        client.close().await;

        let busy = hold(&dir.join("library.sqlite"));
        let mut client = Client::open(options(&dir)).await;
        let in_use = ErrorKind::StorageFailed(StorageFailed::InUse);
        assert_eq!(client.read(books()).await.unwrap_err().kind, in_use);
        drop(busy);
        assert_eq!(status(&mut client).await.data, DataState::Unavailable);
        let opened = open(&mut client, &to).await;
        assert_eq!(opened.unwrap_err().kind, in_use);
        client.close().await;

        let mut client = Client::open(options(&dir)).await;
        assert_eq!(
            status_when_open(&mut client).await,
            (DataState::Ready, None)
        );
        let now = [("秋夜".into(), "备份以后，秋夜的字".into())];
        assert_eq!(texts(&mut client).await, now);
        client.close().await;
    }
}

async fn status_when_open(client: &mut Client) -> (DataState, Option<UnlistedBooks>) {
    client.read(books()).await.unwrap();
    let now = status(client).await;
    (now.data, now.unlisted)
}

/// 更新的软件存的库不是坏了：照原因说，不收备份包。
#[tokio::test]
async fn a_newer_library_is_not_offered_a_restore() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("秋夜", "秋夜的字")]);
    let library = Connection::open(dir.join("library.sqlite")).unwrap();
    library.pragma_update(None, "user_version", 999).unwrap();
    drop(library);
    let mut client = Client::open(options(&dir)).await;
    let error = client.read(books()).await.unwrap_err();
    assert!(
        matches!(
            error.kind,
            ErrorKind::StorageFailed(StorageFailed::NewerFormat { found: 999, .. })
        ),
        "{error:?}"
    );
    assert_eq!(status(&mut client).await.data, DataState::Unavailable);
    let restored = client.act(restore(PackageId::random(), BackupScope::Library));
    assert_eq!(restored.await.unwrap_err().kind, error.kind);
    client.close().await;
}

/// 有几本书的文件没有登记：照常打开，说有几本、在哪里。上次没用完的临时文件收走，收不走也照常打开。
#[tokio::test]
async fn unlisted_books_are_told_and_scraps_are_cleared() {
    let dir = ai7_tests::new_data_dir();
    let ids = seed(&dir, &[("秋夜", "秋夜的字")]);
    let folder = dir.join("books");
    let stray = folder.join("00000000-0000-4000-8000-000000000009.sqlite");
    fs::copy(folder.join(format!("{}.sqlite", ids[0])), &stray).unwrap();
    for scrap in ["packages/旧的", "incoming/books"] {
        fs::create_dir_all(dir.join(scrap)).unwrap();
    }
    for blocked in [false, true] {
        if blocked {
            // 不是文件夹，收不走。
            fs::write(dir.join("packages"), "").unwrap();
        }
        let mut client = Client::open(options(&dir)).await;
        let unlisted = UnlistedBooks {
            count: 1,
            folder: folder.to_str().unwrap().into(),
        };
        let now = status_when_open(&mut client).await;
        assert_eq!(now, (DataState::Ready, Some(unlisted)));
        assert_eq!(texts(&mut client).await.len(), 1);
        client.close().await;
        assert!(stray.exists());
        assert!(!dir.join("incoming").exists());
        assert_eq!(dir.join("packages").exists(), blocked);
    }
}

/// 上次导入到一半没了，留下的半份原件开机时收走；放好了的不动。有一样收不走，别的照样收，软件也照常打开。
#[tokio::test]
async fn what_an_import_left_half_written_is_cleared() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("秋夜", "秋夜的字")]);
    let originals = dir.join("originals");
    fs::create_dir_all(&originals).unwrap();
    let part = dir.join("import.part");
    let half = originals.join(format!("{}.new", "ab".repeat(32)));
    let kept = originals.join("cd".repeat(32));
    fs::write(&kept, "自拟的原件").unwrap();
    for blocked in [false, true] {
        fs::write(&half, "半份").unwrap();
        if blocked {
            // 是个文件夹，当成文件删不掉。
            fs::create_dir(&part).unwrap();
        } else {
            fs::write(&part, "半份").unwrap();
        }
        let mut client = Client::open(options(&dir)).await;
        assert_eq!(texts(&mut client).await.len(), 1);
        client.close().await;
        assert!(!half.exists() && kept.exists());
        assert_eq!(part.exists(), blocked);
    }
}
