//! 不经过窗口，直接问服务：放进一本样书，或者读出库里存着的文字。
//!
//! 用的是另外编的开发版服务，不是包里那一份，所以正式包里不必留放样书的入口。

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use ai7_desktop::{
    limits::Limits,
    shell::{Launch, Shell},
};
use ai7_protocol::{
    error::{ErrorKind, LegacyImport},
    frame::{FrameDecoder, encode},
    ids::{BookId, ImportId, ManuscriptId, RequestId},
    message::*,
    ops::{
        ActData, ActOp, ReadData, ReadOp, import::*, legacy::LegacyFolder, library::ReadBooks,
        manuscript::*,
    },
};
use tokio::{
    runtime::Runtime,
    sync::mpsc,
    time::{sleep, timeout},
};

use crate::desk::{Done, text};

/// 往已经有书的库里再导几本，和编辑选文件导入是同一条路。软件要先关着。
pub fn add(service: &Path, data: &Path, books: &[PathBuf]) -> Done {
    talk(service, data, None, async |shell, frames| {
        in_turn(books, async |book| {
            let file = shell
                .grant(book, FileAccess::Read)
                .map_err(|error| format!("交不了文件：{error:?}"))?
                .token;
            let import = ImportId::random();
            let open = ActOp::ImportOpen(OpenImport { import, file });
            act(shell, frames, open).await?;
            let title = book.file_stem().unwrap_or_default().to_string_lossy();
            let confirm = ActOp::ImportConfirm(ConfirmImport {
                import,
                into: ImportInto::NewBook {
                    book: BookId::random(),
                    manuscript: ManuscriptId::random(),
                    title: title.into_owned(),
                },
                revisions: RevisionChoice::AsMarks,
            });
            act(shell, frames, confirm).await?;
            Ok(())
        })
        .await
    })
}

/// 书库按整秒记“最近处理过”，同一秒的几本按随机编号排。
const APART: Duration = Duration::from_millis(1100);

/// 一本一本地办。每本前面停过一秒，后放的就一定排在库里已有的书前面。
async fn in_turn<T>(books: &[T], mut one: impl AsyncFnMut(&T) -> Done) -> Done {
    for book in books {
        sleep(APART).await;
        one(book).await?;
    }
    Ok(())
}

/// 在空目录里建一个库，放进这本样书。返回全部段落。
pub fn seed(service: &Path, data: &Path, book: &Path) -> Done<Vec<String>> {
    fs::create_dir_all(data).map_err(text)?;
    talk(service, data, Some(book), all_paragraphs)
}

/// 服务看这个旧版文件夹，看不成时给编辑的原话；看得成就没有。软件要先退出。
pub fn why_not_old(service: &Path, data: &Path, folder: &str) -> Done<Option<String>> {
    talk(service, data, None, async |shell, frames| {
        let folder = folder.to_owned();
        let op = ActOp::LegacyPreview(LegacyFolder { folder });
        match call(shell, frames, Call::Act { op, known: None }).await? {
            Outcome::Done { .. } => Ok(None),
            Outcome::Failed { error } => match error.kind {
                ErrorKind::LegacyImport(LegacyImport::Stopped { why, .. }) => Ok(Some(why)),
                other => Err(format!("服务看不了这个文件夹：{other:?}")),
            },
            other => Err(format!("问旧版文件夹得到了别的：{other:?}")),
        }
    })
}

/// 库里存着的全部段落。软件要先退出，它占着库。
pub fn read(service: &Path, data: &Path) -> Done<Vec<String>> {
    talk(service, data, None, all_paragraphs)
}

fn talk<T>(
    service: &Path,
    data: &Path,
    book: Option<&Path>,
    work: impl AsyncFnOnce(&Shell, &mut Frames) -> Done<T>,
) -> Done<T> {
    let mut args = vec!["--data-dir".into(), data.into()];
    if let Some(book) = book {
        args.extend(["--sample-book".into(), book.into()]);
    }
    let shell = Shell::new(
        Launch {
            program: service.into(),
            args,
            log: data.join("driver-log.txt"),
        },
        Limits::default(),
    );
    Runtime::new().map_err(text)?.block_on(async {
        let (to_us, mut frames) = mpsc::unbounded_channel();
        let sink = move |frame| {
            let _ = to_us.send(frame);
        };
        shell
            .connect(Arc::new(sink))
            .await
            .map_err(|error| format!("问不了服务：{error:?}"))?;
        let found = work(&shell, &mut frames).await;
        shell.close().await;
        found
    })
}

type Frames = mpsc::UnboundedReceiver<Vec<u8>>;

async fn all_paragraphs(shell: &Shell, frames: &mut Frames) -> Done<Vec<String>> {
    let books = ReadOp::Books(ReadBooks::default());
    let ReadData::Books(list) = ask(shell, frames, books).await? else {
        return Err("应当是书目".into());
    };
    let manuscript = list.items.first().ok_or("库里没有稿件")?.manuscript;
    let mut found = Vec::new();
    loop {
        let skip = found.len() as u32;
        let op = ReadOp::Paragraphs(ReadParagraphs {
            manuscript,
            part: Part::Body,
            skip,
        });
        let ReadData::Paragraphs(page) = ask(shell, frames, op).await? else {
            return Err("应当是段落".into());
        };
        found.extend(page.paragraphs.into_iter().map(|one| one.text));
        if found.len() >= page.total as usize {
            return Ok(found);
        }
    }
}

async fn ask(shell: &Shell, frames: &mut Frames, op: ReadOp) -> Done<ReadData> {
    match call(shell, frames, Call::Read { op, known: None }).await? {
        Outcome::Read { data, .. } => Ok(data),
        other => Err(format!("读不出来：{other:?}")),
    }
}

async fn act(shell: &Shell, frames: &mut Frames, op: ActOp) -> Done<ActData> {
    match call(shell, frames, Call::Act { op, known: None }).await? {
        Outcome::Done { data } => Ok(data),
        other => Err(format!("没有办成：{other:?}")),
    }
}

async fn call(shell: &Shell, frames: &mut Frames, call: Call) -> Done<Outcome> {
    let id = RequestId::random();
    let request = ClientMessage::Request(ServiceRequest {
        id,
        timeout_ms: 60_000,
        call,
    });
    let frame = encode(&request).map_err(|error| format!("{error:?}"))?;
    shell.send(&frame).map_err(|error| format!("{error:?}"))?;
    loop {
        // 开发版服务读百万字的稿子要好一会儿。
        let frame = timeout(Duration::from_secs(600), frames.recv()).await;
        let frame = frame.map_err(text)?.ok_or("服务断开了")?;
        let mut decoder = FrameDecoder::default();
        decoder.push(&frame);
        match decoder.next_message() {
            Ok(Some(ServerMessage::Response(response))) if response.id == id => {
                return Ok(response.outcome);
            }
            Ok(Some(_)) => {}
            _ => return Err("服务断开了".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    fn second() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    #[test]
    fn each_book_is_added_in_a_later_second_than_every_book_before_it() {
        let mut seen = vec![second()];
        let added = in_turn(&["甲", "乙", "丙"], async |_| {
            seen.push(second());
            Ok(())
        });
        Runtime::new().unwrap().block_on(added).unwrap();
        assert_eq!(seen.len(), 4);
        assert!(seen.windows(2).all(|two| two[0] < two[1]), "{seen:?}");
    }
}
