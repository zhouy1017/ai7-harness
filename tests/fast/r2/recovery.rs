//! 从备份恢复和合并。

use std::{fs, path::Path, sync::Arc, time::Duration};

use ai7_protocol::{
    error::{Cancelled, ErrorKind, NotFound, PackageRefused, ServiceError, StorageFailed},
    exit,
    frame::FrameDecoder,
    handshake::LastExit,
    ids::{BookId, PackageId},
    message::{Area, CancelTarget, EventBody, FileAccess, ServerMessage, ServiceEvent},
    operation::{Operation, OperationEnd, OperationKind, OperationStatus},
    ops::{
        ActData, ActOp, ReadData, ReadOp,
        backup::{BackupResult, BackupScope, WriteBackup},
        library::ReadBooks,
        restore::*,
        system::OperationReport,
    },
};
use ai7_service::Options;
use ai7_store::{
    not_written,
    queue::{DataDir, Store},
    shelf::Shelf,
};

use super::support::{Client, choose, options, seed, status};

/// 写一份整库备份。
pub async fn back_up(client: &mut Client, to: &Path) {
    let done = client.act(backup_to(to, false)).await;
    assert!(
        matches!(
            done,
            Ok(ActData::BackupWrite(BackupResult::Written { ref missing, .. })) if missing.is_empty()
        ),
        "{done:?}"
    );
}

pub fn backup_to(to: &Path, back_up_damaged: bool) -> ActOp {
    ActOp::BackupWrite(WriteBackup {
        scope: BackupScope::Library,
        to: to.to_str().unwrap().into(),
        back_up_damaged,
    })
}

/// 编辑选了一份备份包，打开它。
pub async fn open(client: &mut Client, package: &Path) -> Result<BackupPreview, ServiceError> {
    let file = choose(client, package, FileAccess::Read).await;
    let package = PackageId::random();
    let asked = OpenBackup { package, file };
    match client.act(ActOp::BackupOpen(asked)).await? {
        ActData::BackupOpen(preview) => {
            assert_eq!(preview.package, package);
            Ok(preview)
        }
        other => panic!("应当是预览：{other:?}"),
    }
}

pub fn restore(package: PackageId, scope: BackupScope) -> ActOp {
    ActOp::BackupRestore(RestoreBackup { package, scope })
}

/// 库换过以后服务自己收尾，壳再启动一次，把上一个是怎么走的告诉它。
pub async fn restarted(client: Client, dir: &Path) -> Client {
    let mut heard = FrameDecoder::default();
    heard.push(&client.heard);
    let Ok(Some(ServerMessage::Welcome(welcome))) = heard.next_message() else {
        panic!("最先收到的是握手");
    };
    drop(client);
    let mut tries = 0;
    while DataDir::lock(dir).is_err() {
        tries += 1;
        assert!(tries < 3000, "服务一直没有走");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let last = LastExit {
        epoch: welcome.epoch,
        unresponsive: false,
        code: Some(exit::RESTART),
    };
    Client::open_after(options(dir), Some(last)).await
}

/// 每本书的书名和第一段。
pub async fn texts(client: &mut Client) -> Vec<(String, String)> {
    let Ok(ReadData::Books(all)) = client.read(ReadOp::Books(ReadBooks::default())).await else {
        panic!("应当读到书目");
    };
    let mut texts = Vec::new();
    for book in all.items {
        let title = book.info.title;
        let (_, page, _) = client.open_book(&title).await;
        texts.push((title, page.paragraphs[0].text.clone()));
    }
    texts.sort();
    texts
}

fn owned(texts: &[(&str, &str)]) -> Vec<(String, String)> {
    let one = |(title, text): &(&str, &str)| (title.to_string(), text.to_string());
    texts.iter().map(one).collect()
}

/// 放慢了走，好在中间插一手。
fn slowly(dir: &Path) -> Options {
    let mut slow = options(dir);
    slow.trial.slow_steps = Some(Duration::from_millis(60));
    slow
}

async fn report(client: &mut Client, kind: OperationKind) -> OperationReport {
    let all = status(client).await.operations;
    let one = all.into_iter().rfind(|one| one.operation.kind() == kind);
    one.expect("状态里应当有它")
}

#[tokio::test]
async fn only_a_package_chosen_for_reading_is_opened() {
    let open = |file| {
        ActOp::BackupOpen(OpenBackup {
            package: PackageId::random(),
            file,
        })
    };
    super::support::only_a_chosen_file(FileAccess::Read, open).await;
}

/// 只恢复一本：别的书后来改的还在，服务不用重启；界面得知这本书要全部重读，书目上的字数也跟着变。
#[tokio::test]
async fn one_book_is_restored_without_a_restart() {
    let dir = ai7_tests::new_data_dir();
    let books = seed(&dir, &[("秋夜", "秋夜的字"), ("渡口", "渡口的字")]);
    let package = ai7_tests::new_data_dir().join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    back_up(&mut client, &package).await;
    client.edit("秋夜", "后来改的，").await;
    client.edit("渡口", "也改了，").await;

    let preview = open(&mut client, &package).await.unwrap();
    assert_eq!(preview.scope, BackupScope::Library);
    assert!(!preview.library_unreadable && preview.missing.is_empty());
    let here: Vec<_> = preview.books.iter().map(|one| one.here).collect();
    assert_eq!(here, [BookHere::NewerHere; 2]);

    let scope = BackupScope::Book { book: books[0] };
    let id = client.send_act(restore(preview.package, scope)).await;
    let done = client.done(id).await;
    let Ok(ActData::BackupRestore(done)) = done else {
        panic!("应当恢复成了：{done:?}");
    };
    assert_eq!((done.books, done.restarting), (1, false));
    assert!(Path::new(&done.replaced).starts_with(dir.join("backups")));
    let end = client.ended(OperationKind::BackupRestore).await;
    assert_eq!(end, OperationEnd::Succeeded);
    let now = texts(&mut client).await;
    assert_eq!(
        now,
        owned(&[("渡口", "也改了，渡口的字"), ("秋夜", "秋夜的字")])
    );
    let Ok(ReadData::Books(all)) = client.read(ReadOp::Books(ReadBooks::default())).await else {
        panic!("应当读到书目");
    };
    let one = all.items.iter().find(|one| one.id == books[0]).unwrap();
    assert_eq!(one.characters, Some(4));
    // 还能接着改。
    client.edit("秋夜", "再改，").await;

    let close = ActOp::BackupClose(ClosePackage {
        package: preview.package,
    });
    // 关过的再关一次也算成。
    for _ in 0..2 {
        assert_eq!(client.act(close.clone()).await, Ok(ActData::BackupClose));
    }
    assert_eq!(fs::read_dir(dir.join("packages")).unwrap().count(), 0);
    let gone = client.act(restore(preview.package, scope)).await;
    let missing = ErrorKind::NotFound(NotFound::Package);
    assert_eq!(gone.unwrap_err().kind, missing);

    let mut changed: Vec<_> = client.close().await.into_iter().collect();
    changed.retain(|message| told(message, books[0], Area::Text));
    assert!(changed.len() >= 3, "两次编辑、一次恢复：{changed:?}");
}

fn told(message: &ServerMessage, book: BookId, area: Area) -> bool {
    matches!(
        message,
        ServerMessage::Event(ServiceEvent { body: EventBody::DataChanged(changed), .. })
            if changed.book == Some(book) && changed.area == area
    )
}

/// 恢复整个书库：做完服务自己收尾，重新启动以后书和字都在，不当成上次出了错、从头核对一遍。
#[tokio::test]
async fn a_whole_restore_restarts_and_everything_is_back() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("秋夜", "秋夜的字"), ("渡口", "渡口的字")]);
    let package = ai7_tests::new_data_dir().join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    back_up(&mut client, &package).await;
    client.edit("秋夜", "后来改的，").await;

    let preview = open(&mut client, &package).await.unwrap();
    let asked = restore(preview.package, BackupScope::Library);
    let done = client.act(asked).await;
    let Ok(ActData::BackupRestore(done)) = done else {
        panic!("应当恢复成了：{done:?}");
    };
    assert_eq!((done.books, done.restarting), (2, true));
    assert!(Path::new(&done.replaced).exists());

    let mut client = restarted(client, &dir).await;
    assert_eq!(
        texts(&mut client).await,
        owned(&[("渡口", "渡口的字"), ("秋夜", "秋夜的字")])
    );
    let checks = client.close().await.into_iter().any(|message| {
        matches!(message, ServerMessage::Event(ServiceEvent {
            body: EventBody::Operation(operation), ..
        }) if matches!(operation.kind(), OperationKind::CheckStore { .. }))
    });
    assert!(!checks, "请壳重新启动的，都关好了才走");
    for scrap in ["packages", "incoming", "switching"] {
        assert!(!dir.join(scrap).exists(), "{scrap}");
    }
}

/// 换以前叫停：什么都没有变，照常能改。做的时候刷新页面，从状态里看得到做到哪里，做完看得到结局。
#[tokio::test]
async fn a_restore_can_be_followed_and_stopped() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("秋夜", "秋夜的字")]);
    let package = ai7_tests::new_data_dir().join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    back_up(&mut client, &package).await;
    client.edit("秋夜", "后来改的，").await;
    client.close().await;

    let mut client = Client::open(slowly(&dir)).await;
    let preview = open(&mut client, &package).await.unwrap();
    assert_eq!(
        client.ended(OperationKind::BackupOpen).await,
        OperationEnd::Succeeded
    );
    let opened = report(&mut client, OperationKind::BackupOpen).await;
    assert_eq!(opened.result, Some(ActData::BackupOpen(preview.clone())));

    let kind = OperationKind::BackupRestore;
    let asked = restore(preview.package, BackupScope::Library);
    let id = client.send_act(asked.clone()).await;
    let running = loop {
        let operation = client.operation(kind).await;
        if operation.progress().done > 0 {
            break operation;
        }
    };
    let seen = report(&mut client, kind).await;
    assert_eq!(seen.operation.id(), running.id());
    assert_eq!(seen.operation.status(), &OperationStatus::Running);
    assert!(seen.operation.progress().done > 0 && seen.operation.progress().total.is_some());
    client.cancel(CancelTarget::Operation(running.id())).await;
    let stopped = client.done(id).await.unwrap_err();
    assert_eq!(
        stopped.kind,
        ErrorKind::Cancelled(Cancelled::NothingWritten)
    );
    assert_eq!(client.ended(kind).await, OperationEnd::Cancelled);
    client.edit("秋夜", "停下以后，").await;
    let now = owned(&[("秋夜", "停下以后，后来改的，秋夜的字")]);
    assert_eq!(texts(&mut client).await, now);
    assert!(!dir.join("incoming").exists());

    // 包还开着，可以再来。前面正写着备份也一样，做得成。要等备份真的动了手：只是报了到的，恢复可能先
    // 轮到，换完库就重新启动，还在等的备份算停下。
    let again = ai7_tests::new_data_dir().join("再来.zip");
    let writing = client.send_act(backup_to(&again, false)).await;
    while !at_work(&client.operation(OperationKind::BackupWrite).await) {}
    let id = client.send_act(asked).await;
    assert!(client.done(writing).await.is_ok());
    assert!(client.done(id).await.is_ok());
    let mut client = restarted(client, &dir).await;
    assert_eq!(texts(&mut client).await, owned(&[("秋夜", "秋夜的字")]));
    client.close().await;
}

/// 备份（连同写好以后清来历）和恢复不能同时做：清掉的来历，恢复以前留的那份副本正要用。后来的等前一件
/// 做完才动手，谁先谁后都一样。
#[tokio::test]
async fn a_backup_and_a_restore_never_work_at_the_same_time() {
    let dir = ai7_tests::new_data_dir();
    let titles = ["秋夜", "渡口", "山路", "雪天"];
    let books = seed(&dir, &titles.map(|title| (title, "几个字")));
    let out = ai7_tests::new_data_dir();
    let package = out.join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    back_up(&mut client, &package).await;
    client.close().await;

    let mut slow = options(&dir);
    slow.trial.slow_steps = Some(Duration::from_millis(25));
    let mut client = Client::open(slow).await;
    let package = open(&mut client, &package).await.unwrap().package;
    let backup = || backup_to(&out.join("再来.zip"), false);
    let restore = || restore(package, BackupScope::Book { book: books[0] });
    let (backing_up, restoring) = (OperationKind::BackupWrite, OperationKind::BackupRestore);
    for (first, second, kinds) in [
        (backup(), restore(), [backing_up, restoring]),
        (restore(), backup(), [restoring, backing_up]),
    ] {
        // 上一轮的通知还有没取走的，不能当成这一轮已经动手了。
        let earlier = all_told(&client);
        let first = client.send_act(first).await;
        loop {
            let now = client.operation(kinds[0]).await;
            if at_work(&now) && earlier.iter().all(|one| one.id() != now.id()) {
                break;
            }
        }
        let second = client.send_act(second).await;
        client.done(first).await.unwrap();
        client.done(second).await.unwrap();

        // 两件事的通知，照送来的先后。同一种的只看最近那一件。
        let told = all_told(&client);
        let [first, second] = kinds.map(|kind| {
            let last = told.iter().rfind(|one| one.kind() == kind).unwrap().id();
            let its = |at: &usize| told[*at].id() == last;
            (0..told.len()).filter(its).collect::<Vec<_>>()
        });
        // 做完以后才说结束，那时已经轮到后一件了，所以看它最后一次报进度。
        let [.., done, _ended] = first[..] else {
            panic!("前一件没有报过进度：{first:?}");
        };
        assert!(second[0] < done, "{kinds:?}：来的时候前一件应当还在做");
        let began = second.iter().find(|at| at_work(&told[**at]));
        assert!(*began.unwrap() > done, "{kinds:?} 撞在一起了");
    }
    client.close().await;
}

/// 到现在为止收到的长操作通知，照送来的先后。
fn all_told(client: &Client) -> Vec<Operation> {
    let mut heard = FrameDecoder::default();
    heard.push(&client.heard);
    let mut told = Vec::new();
    while let Some(message) = heard.next_message().unwrap() {
        if let ServerMessage::Event(ServiceEvent {
            body: EventBody::Operation(operation),
            ..
        }) = message
        {
            told.push(operation);
        }
    }
    told
}

/// 动手了才说得出一共有多少。还在等的说不出来。
fn at_work(operation: &Operation) -> bool {
    operation.progress().total.is_some()
}

/// 同一次打开重发一遍，给的还是那一份；没打开过的、没比过的，说找不到，不去动库。
#[tokio::test]
async fn a_package_is_opened_once_and_used_only_after_it_is_opened() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("秋夜", "秋夜的字")]);
    let to = ai7_tests::new_data_dir().join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    back_up(&mut client, &to).await;

    let package = PackageId::random();
    let mut both = Vec::new();
    for _ in 0..2 {
        let file = choose(&mut client, &to, FileAccess::Read).await;
        let asked = ActOp::BackupOpen(OpenBackup { package, file });
        both.push(client.send_act(asked).await);
    }
    let first = client.done(both[0]).await.unwrap();
    assert_eq!(client.done(both[1]).await.unwrap(), first);
    assert_eq!(fs::read_dir(dir.join("packages")).unwrap().count(), 1);

    let missing = ErrorKind::NotFound(NotFound::Package);
    let apply = |package| {
        ActOp::MergeApply(ApplyMerge {
            package,
            choices: vec![],
            others: None,
        })
    };
    let never = PackageId::random();
    for op in [
        restore(never, BackupScope::Library),
        ActOp::MergeOpen(OpenMerge { package: never }),
        apply(never),
        // 打开了，还没有比过。
        apply(package),
    ] {
        let name = op.name();
        let error = client.act(op).await.unwrap_err();
        assert_eq!(error.kind, missing, "{name}");
    }
    let after = None;
    for op in [
        ReadOp::MergeBooks(ReadMerge { package, after }),
        ReadOp::MergeConflicts(ReadMerge {
            package,
            after: None,
        }),
    ] {
        assert_eq!(client.read(op).await.unwrap_err().kind, missing);
    }
    client.close().await;
}

/// 一本书的库，服务没有开着的时候。
fn in_book<T>(dir: &Path, book: BookId, read: impl FnOnce(&Store) -> T) -> T {
    let shelf = Shelf::open(Arc::new(DataDir::lock(dir).unwrap()), |_| Ok(()));
    let done = read(&shelf.book(book));
    shelf.close(|_| Ok(())).unwrap();
    done
}

/// 两台电脑各改各的：合并以前看得到哪本会怎样、哪几处要选，照选的合，做完重新启动，两边的字都在。没有选上的
/// 正文存成一个版本；合完以后，原文对不上的标记记成位置待确认。
#[tokio::test]
async fn two_machines_are_merged_the_way_the_editor_chose() {
    let here = ai7_tests::new_data_dir();
    let ids = seed(
        &here,
        &[
            ("秋夜", "秋夜的字"),
            ("渡口", "渡口的字"),
            ("山路", "山路的字"),
        ],
    );
    let out = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&here)).await;
    back_up(&mut client, &out.join("甲.zip")).await;

    // 第二台从第一台的备份起步。
    let there = ai7_tests::new_data_dir();
    let mut other = Client::open(options(&there)).await;
    let preview = open(&mut other, &out.join("甲.zip")).await.unwrap();
    let asked = restore(preview.package, BackupScope::Library);
    other.act(asked).await.unwrap();
    let mut other = restarted(other, &there).await;
    other.edit("秋夜", "那边改的，").await;
    other.edit("渡口", "那边也改，").await;
    other.close().await;
    // 位置还是改以前的，那边没有重新算过。
    in_book(&there, ids[0], |book| {
        book.run(|write| {
            write
                .execute_batch(
                    "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end,
                                        quote, body)
                     SELECT '00000000-0000-4000-8000-000000000001', manuscript, 'comment', id,
                            0, 2, '秋夜', '那边的批注' FROM paragraphs",
                )
                .map_err(not_written)
        })
        .unwrap();
    });
    let mut other = Client::open(options(&there)).await;
    back_up(&mut other, &out.join("乙.zip")).await;
    other.close().await;

    client.edit("渡口", "这边改的，").await;
    client.edit("山路", "只有这边改，").await;
    let package = open(&mut client, &out.join("乙.zip"))
        .await
        .unwrap()
        .package;
    let compared = client.act(ActOp::MergeOpen(OpenMerge { package })).await;
    let Ok(ActData::MergeOpen(preview)) = compared else {
        panic!("应当比出来了：{compared:?}");
    };
    assert_eq!(preview.conflicts, 1);
    let read = ReadMerge {
        package,
        after: None,
    };
    let op = ReadOp::MergeBooks(read.clone());
    let Ok(ReadData::MergeBooks(books)) = client.read(op).await else {
        panic!("应当有逐本的");
    };
    let mut results: Vec<_> = books
        .items
        .into_iter()
        .map(|one| (one.book.title, one.result))
        .collect();
    results.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        results,
        [
            ("山路".into(), MergeBookResult::Kept),
            ("渡口".into(), MergeBookResult::Conflicts { count: 1 }),
            ("秋夜".into(), MergeBookResult::Updated),
        ]
    );
    let op = ReadOp::MergeConflicts(read);
    let Ok(ReadData::MergeConflicts(conflicts)) = client.read(op).await else {
        panic!("应当有要选的");
    };
    let [conflict] = &conflicts.items[..] else {
        panic!("应当只有一处：{conflicts:?}");
    };

    // 没有选全就不做。
    let mut asked = ApplyMerge {
        package,
        choices: vec![],
        others: None,
    };
    let error = client.act(ActOp::MergeApply(asked.clone())).await;
    let undecided = PackageRefused::Undecided { conflicts: 1 };
    assert_eq!(
        error.unwrap_err().kind,
        ErrorKind::PackageRefused(undecided)
    );
    asked.choices.push(MergeChoice {
        record: conflict.record.clone(),
        take: MergeSide::Ours,
    });
    let done = client.act(ActOp::MergeApply(asked)).await;
    let Ok(ActData::MergeApply(merged)) = done else {
        panic!("应当合成了：{done:?}");
    };
    assert!(merged.restarting && Path::new(&merged.replaced).exists());

    let mut client = restarted(client, &here).await;
    assert_eq!(
        texts(&mut client).await,
        owned(&[
            ("山路", "只有这边改，山路的字"),
            ("渡口", "这边改的，渡口的字"),
            ("秋夜", "那边改的，秋夜的字"),
        ])
    );
    client.close().await;

    let strings = |book, sql: &str| -> Vec<(String, String)> {
        in_book(&here, book, |book| {
            let reader = book.read().unwrap();
            let mut query = reader.prepare(sql).unwrap();
            let rows = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)));
            rows.unwrap().collect::<Result<_, _>>().unwrap()
        })
    };
    let versions = "SELECT version.name, body.text FROM versions AS version
         JOIN version_chapters AS chapter ON chapter.version = version.id
         JOIN chapter_list_items AS item ON item.list = chapter.list
         JOIN paragraph_contents AS body ON body.hash = item.content
         WHERE version.kind = 'milestone'";
    assert_eq!(
        strings(ids[1], versions),
        owned(&[(
            "合并备份时没有选上的正文（备份包里的）",
            "那边也改，渡口的字"
        )])
    );
    let to_place = "SELECT quote, body FROM marks WHERE placed = 0";
    assert_eq!(strings(ids[0], to_place), owned(&[("秋夜", "那边的批注")]));
}

/// 用不着的来历只在备份真的写好以后才清：有书坏了、还没有写的那一次不清。
#[tokio::test]
async fn old_history_is_cleaned_only_after_a_backup_is_written() {
    let dir = ai7_tests::new_data_dir();
    let books = seed(&dir, &[("秋夜", "秋夜的字"), ("坏书", "坏了的字")]);
    let file = |book: BookId| dir.join("books").join(format!("{book}.sqlite"));
    let rows = || {
        let book = rusqlite::Connection::open(file(books[0])).unwrap();
        let count = "SELECT count(*) FROM record_history";
        book.query_row(count, [], |row| row.get::<_, u32>(0))
            .unwrap()
    };
    let to = ai7_tests::new_data_dir().join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    for _ in 0..5 {
        client.edit("秋夜", "改").await;
    }
    client.close().await;
    fs::write(file(books[1]), "坏了".repeat(3000)).unwrap();

    let before = rows();
    let mut client = Client::open(options(&dir)).await;
    let asked = client.act(backup_to(&to, false)).await;
    let Ok(ActData::BackupWrite(BackupResult::Damaged { .. })) = asked else {
        panic!("应当先问：{asked:?}");
    };
    assert_eq!(rows(), before);
    client.act(backup_to(&to, true)).await.unwrap();
    client.close().await;
    assert!(rows() < before, "{before} 条没有少");
}

/// 名字太长写不成，说的是名字太长，不说成磁盘满了、库坏了。
#[tokio::test]
async fn a_backup_name_too_long_is_said_so() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("秋夜", "秋夜的字")]);
    let out = ai7_tests::new_data_dir();
    fs::create_dir_all(&out).unwrap();
    let mut client = Client::open(options(&dir)).await;
    let long = out.join(format!("{}.zip", "长".repeat(260)));
    let error = client.act(backup_to(&long, false)).await.unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::PackageRefused(PackageRefused::PathTooLong)
    );
    assert_eq!(fs::read_dir(&out).unwrap().count(), 0);
    // 打不开的包说是包坏了，不说成现在的库。
    let junk = out.join("不是包.zip");
    fs::write(&junk, "随便什么").unwrap();
    let error = open(&mut client, &junk).await.unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::StorageFailed(StorageFailed::PackageDamaged)
    );
    client.close().await;
}
