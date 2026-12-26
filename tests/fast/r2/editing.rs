//! 改稿：撤销、整书替换、查找、目录、改动记录、看图。

use std::{
    fs,
    io::Write as _,
    path::{Path, PathBuf},
    sync::Arc,
};

use ai7_manuscript::{
    books::{self, BookInfo, NewBook},
    paragraphs::Paragraph,
    versions::{
        Content,
        rounds::{self, NewRound, RoundInfo, Source},
    },
};
use ai7_protocol::{
    error::{EditStale, ErrorKind, ServiceError, StorageFailed},
    ids::*,
    message::*,
    ops::{ReadData, ReadOp, WriteOp, manuscript::*, versions::VersionKind},
    position::Position,
};
use ai7_store::{
    queue::{DataDir, Write, version},
    shelf::Shelf,
};
use rusqlite::Connection;
use serde_json::Map;
use sha2::{Digest, Sha256};

use super::support::{Client, options};

/// 服务开起来以前放好的一本自拟的书。
pub(super) struct Seeded {
    pub dir: PathBuf,
    pub book: BookId,
    pub manuscript: ManuscriptId,
}

impl Seeded {
    /// 稿件写好以后，在同一个事务里再做 `more`：放标记、存版本、收稿次。
    pub fn new(
        paragraphs: &[Paragraph],
        more: impl FnOnce(&mut Write<'_>, ManuscriptId) -> Result<(), ServiceError>,
    ) -> Self {
        Self::from_word(paragraphs, None, more)
    }

    fn from_word(
        paragraphs: &[Paragraph],
        original: Option<&Path>,
        more: impl FnOnce(&mut Write<'_>, ManuscriptId) -> Result<(), ServiceError>,
    ) -> Self {
        let dir = ai7_tests::new_data_dir();
        let shelf = Shelf::open(Arc::new(DataDir::lock(&dir).unwrap()), |_| Ok(()));
        let (book, manuscript) = (BookId::random(), ManuscriptId::random());
        let new = NewBook {
            info: BookInfo {
                id: book,
                title: "自拟".into(),
                number: None,
                series: None,
                volume: None,
                stage: None,
            },
            manuscript,
            paragraphs,
            original,
        };
        books::create_with(&shelf, &new, |write| more(write, manuscript)).unwrap();
        shelf.close(|_| Ok(())).unwrap();
        Self {
            dir,
            book,
            manuscript,
        }
    }

    pub async fn open(&self) -> Client {
        Client::open(options(&self.dir)).await
    }

    fn database(&self) -> Connection {
        let name = format!("{}.sqlite", self.book);
        Connection::open(self.dir.join("books").join(name)).unwrap()
    }

    /// 不经过产品，直接在这本书的库里做几句。服务要先关着。
    pub fn sql(&self, sql: &str) {
        self.database().execute_batch(sql).unwrap();
    }

    /// 这几张表里的全部内容，一格不落。两次一样，就是什么也没有写。
    pub fn everything(&self) -> Vec<String> {
        const TABLES: [&str; 16] = [
            "partition_versions",
            "writes",
            "record_history",
            "tombstones",
            "paragraphs",
            "retired_paragraphs",
            "chapters",
            "seams",
            "marks",
            "mark_decisions",
            "edits",
            "edit_steps",
            "versions",
            "rounds",
            "restores",
            "restore_marks",
        ];
        let database = self.database();
        let mut all = Vec::new();
        for table in TABLES {
            let mut query = database.prepare(&format!("SELECT * FROM {table}")).unwrap();
            let columns = query.column_count();
            let mut rows = query.query([]).unwrap();
            while let Some(row) = rows.next().unwrap() {
                let cells: Vec<_> = (0..columns).map(|at| row.get_ref(at).unwrap()).collect();
                all.push(format!("{table} {cells:?}"));
            }
        }
        all
    }

    /// 各段的文字，和每条标记停在哪里、对不对得上。
    pub fn page(&self) -> (Vec<String>, Vec<String>) {
        let database = self.database();
        let all = |sql: &str| {
            let mut query = database.prepare(sql).unwrap();
            let rows = query.query_map([], |row| row.get(0)).unwrap();
            rows.collect::<Result<Vec<String>, _>>().unwrap()
        };
        (
            all("SELECT text FROM paragraphs ORDER BY part, place"),
            all(
                "SELECT quote || ' ' || range_start || '-' || range_end || ' ' || placed || ' ' || state
                 FROM marks ORDER BY paragraph, range_start, quote",
            ),
        )
    }

    /// 在每一个断点上各断一次：做到那里就写不下去。每一次都什么也没有写下，也不通知谁；
    /// 断点拿掉以后，拿同一个写号再来，这一次写得成。
    pub async fn broken_at(&self, points: &[&str], op: WriteOp) {
        let write_id = WriteId::random();
        let before = self.everything();
        for point in points {
            self.sql(&format!(
                "CREATE TRIGGER broken {point} BEGIN SELECT RAISE(ABORT, '断在这里'); END;"
            ));
            let mut client = self.open().await;
            let error = client.write(write_id, op.clone()).await.unwrap_err();
            let failed = ErrorKind::StorageFailed(StorageFailed::NothingWritten);
            assert_eq!(error.kind, failed, "{point}");
            assert_eq!(told(&client.close().await), [], "{point}");
            self.sql("DROP TRIGGER broken");
            assert_eq!(self.everything(), before, "{point}");
        }
        let mut client = self.open().await;
        client.write(write_id, op).await.unwrap();
        client.close().await;
        assert_ne!(self.everything(), before);
    }
}

/// 通知里说这本书变了的分区。书目上的字数另有通知，不在这里看。
pub(super) fn told(messages: &[ServerMessage]) -> Vec<Area> {
    let changed = messages.iter().filter_map(|message| match message {
        ServerMessage::Event(ServiceEvent {
            body: EventBody::DataChanged(one),
            ..
        }) if one.book.is_some() => Some(one.area),
        _ => None,
    });
    changed.collect()
}

pub(super) fn areas(receipt: &WriteReceipt) -> Vec<Area> {
    receipt.changed.iter().map(|one| one.area).collect()
}

/// 加一条批注，框住 `paragraph` 里的 `quote`。
pub(super) fn comment(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    paragraph: &Paragraph,
    quote: &str,
) -> Result<MarkId, ServiceError> {
    let start = ai7_text::utf16_len(&paragraph.text[..paragraph.text.find(quote).unwrap()]);
    let mark = ai7_marks::NewMark {
        id: MarkId::random(),
        kind: ai7_marks::Kind::Comment,
        anchor: ai7_marks::Anchor::At(Position {
            paragraph: paragraph.id,
            start,
            end: start + ai7_text::utf16_len(quote),
        }),
        replacement: None,
        body: Some("自拟的意见".into()),
        finding: None,
        round: None,
        source: ai7_marks::Source::Editor,
        created_at: None,
    };
    let id = mark.id;
    let add = ai7_marks::AddMarks {
        manuscript,
        text: version(write, None, Area::Text)?,
        marks: vec![mark],
    };
    ai7_marks::add(write, &add).map(|()| id)
}

fn body(texts: &[&str]) -> Vec<Paragraph> {
    texts.iter().map(|text| Paragraph::body(*text)).collect()
}

/// 把一段里的 `old` 换成 `new`。
fn retype(paragraph: &Paragraph, old: &str, new: &str) -> EditChange {
    let start = ai7_text::utf16_len(&paragraph.text[..paragraph.text.find(old).unwrap()]);
    EditChange::Text(TextChange {
        paragraph: paragraph.id,
        start,
        end: start + ai7_text::utf16_len(old),
        text: new.into(),
        before_anchors: false,
    })
}

async fn history(client: &mut Client, manuscript: ManuscriptId) -> (EditHistory, DataVersion) {
    let read = ReadOp::EditHistory(ReadEditHistory { manuscript });
    match client.read_at(read).await.unwrap() {
        (ReadData::EditHistory(found), version) => (found, version),
        other => panic!("{other:?}"),
    }
}

/// 照刚读到的历史，撤销（或者重做）最近的一步。
async fn step_back(client: &mut Client, manuscript: ManuscriptId, redo: bool) -> WriteReceipt {
    let (history, base) = history(client, manuscript).await;
    let step = if redo { history.redo } else { history.undo };
    let op = WriteOp::Undo(UndoEdit {
        manuscript,
        base,
        intent: IntentId::random(),
        undoes: step.unwrap().intent,
    });
    client.write(WriteId::random(), op).await.unwrap()
}

async fn commit(
    client: &mut Client,
    manuscript: ManuscriptId,
    base: DataVersion,
    changes: Vec<EditChange>,
) -> WriteReceipt {
    let op = WriteOp::CommitEdit(CommitEdit {
        manuscript,
        base,
        intent: IntentId::random(),
        changes,
    });
    client.write(WriteId::random(), op).await.unwrap()
}

#[tokio::test]
async fn a_missing_manuscript_is_said_so() {
    let manuscript = ManuscriptId::random();
    let (base, intent, after) = (DataVersion(1), IntentId::random(), None);
    let find = FindText {
        text: "秋".into(),
        match_case: false,
    };
    let reads = vec![
        ReadOp::Paragraphs(ReadParagraphs {
            manuscript,
            part: Part::Body,
            skip: 0,
        }),
        ReadOp::TextChanges(ReadTextChanges {
            manuscript,
            since: base,
        }),
        ReadOp::Outline(ReadOutline {
            manuscript,
            after: None,
        }),
        ReadOp::Find(FindInManuscript {
            manuscript,
            find: find.clone(),
            after,
        }),
        ReadOp::EditHistory(ReadEditHistory { manuscript }),
        ReadOp::Image(ReadImage {
            manuscript,
            original: SourceId::random(),
            part: Part::Body,
            source: "rId1".into(),
        }),
    ];
    let writes = vec![
        WriteOp::CommitEdit(CommitEdit {
            manuscript,
            base,
            intent,
            changes: Vec::new(),
        }),
        WriteOp::Undo(UndoEdit {
            manuscript,
            base,
            intent,
            undoes: IntentId::random(),
        }),
        WriteOp::ReplaceAll(ReplaceAll {
            manuscript,
            base,
            intent,
            find,
            with: "春".into(),
        }),
    ];
    super::support::no_such_manuscript(reads, writes).await;
}

/// 撤销把字和标记一起放回去，正文和标记都通知到；关掉再开，接着重做、再撤销都行。
#[tokio::test]
async fn an_undo_brings_the_words_and_the_marks_back() {
    let all = body(&["第一章", "他在秋夜里走着。", "她没有回头。"]);
    let seeded = Seeded::new(&all, |write, manuscript| {
        comment(write, manuscript, &all[1], "秋夜")?;
        comment(write, manuscript, &all[1], "走着").map(drop)
    });
    let manuscript = seeded.manuscript;
    let before = seeded.page();
    let mut client = seeded.open().await;
    let (_, _, base) = client.open_book("自拟").await;
    let change = retype(&all[1], "秋夜里", "");
    let receipt = commit(&mut client, manuscript, base, vec![change]).await;
    assert_eq!(areas(&receipt), [Area::Text, Area::Marks]);
    let edited = seeded.page();
    assert_eq!(edited.0[1], "他在走着。");
    assert_eq!(edited.1, ["秋夜 2-4 0 open", "走着 2-4 1 open"]);

    let receipt = step_back(&mut client, manuscript, false).await;
    assert_eq!(areas(&receipt), [Area::Text, Area::Marks]);
    assert_eq!(seeded.page(), before);
    // 编辑器靠这一问只换动过的那一段。
    let read = ReadOp::TextChanges(ReadTextChanges {
        manuscript,
        since: base,
    });
    let ReadData::TextChanges(TextChanges::Some { removed, changed }) =
        client.read(read).await.unwrap()
    else {
        panic!("应当说得清动过哪几段");
    };
    let changed: Vec<_> = changed.iter().map(|one| one.paragraph.id).collect();
    assert_eq!((removed, changed), (vec![], vec![all[1].id]));
    use Area::{Marks, Text};
    assert_eq!(told(&client.close().await), [Text, Marks, Text, Marks]);

    let mut client = seeded.open().await;
    let (now, _) = history(&mut client, manuscript).await;
    assert_eq!((now.undo, now.redo.is_some()), (None, true));
    step_back(&mut client, manuscript, true).await;
    assert_eq!(seeded.page(), edited);
    step_back(&mut client, manuscript, false).await;
    client.close().await;
    assert_eq!(seeded.page(), before);
}

/// 点了一下撤销，应答丢了又交了一次：只撤一步。照旧的历史来撤的不收，不会撤掉编辑没打算撤的那一步。
#[tokio::test]
async fn an_undo_sent_twice_takes_back_one_step() {
    let all = body(&["一。", "二。"]);
    let seeded = Seeded::new(&all, |_, _| Ok(()));
    let manuscript = seeded.manuscript;
    let mut client = seeded.open().await;
    let (_, _, base) = client.open_book("自拟").await;
    commit(
        &mut client,
        manuscript,
        base,
        vec![retype(&all[0], "一", "甲")],
    )
    .await;
    let (stale, stale_base) = history(&mut client, manuscript).await;
    let next = DataVersion(base.0 + 1);
    commit(
        &mut client,
        manuscript,
        next,
        vec![retype(&all[1], "二", "乙")],
    )
    .await;

    let undo = |step: Option<EditStep>, base| {
        WriteOp::Undo(UndoEdit {
            manuscript,
            base,
            intent: IntentId::random(),
            undoes: step.unwrap().intent,
        })
    };
    let before = seeded.everything();
    let refused = client
        .write(WriteId::random(), undo(stale.undo, stale_base))
        .await
        .unwrap_err();
    assert!(
        matches!(
            refused.kind,
            ErrorKind::EditStale(EditStale::HistoryChanged { .. })
        ),
        "{refused:?}"
    );
    assert_eq!(seeded.everything(), before);

    let (now, base) = history(&mut client, manuscript).await;
    let (write_id, op) = (WriteId::random(), undo(now.undo, base));
    let receipt = client.write(write_id, op.clone()).await.unwrap();
    client.close().await;
    let mut client = seeded.open().await;
    assert_eq!(client.write(write_id, op).await.unwrap(), receipt);
    client.close().await;
    assert_eq!(seeded.page().0, ["甲。", "二。"]);
}

/// 整书替换换的就是查到的那几处，算一步，换以前自动留一版；撤销以后一处不差，再开也是。
#[tokio::test]
async fn replacing_everywhere_is_one_step_and_keeps_a_version() {
    let all = body(&["春天", "春风又绿江南岸，春雨。", "没有的一段。"]);
    let seeded = Seeded::new(&all, |write, manuscript| {
        comment(write, manuscript, &all[1], "春雨").map(drop)
    });
    let manuscript = seeded.manuscript;
    let before = seeded.page();
    let find = FindText {
        text: "春".into(),
        match_case: false,
    };
    let mut client = seeded.open().await;
    let search = ReadOp::Find(FindInManuscript {
        manuscript,
        find: find.clone(),
        after: None,
    });
    let (ReadData::Find(found), base) = client.read_at(search.clone()).await.unwrap() else {
        panic!("应当查得到");
    };
    let spots = found.page.items.iter().map(|one| one.position);
    let spots: Vec<_> = spots.map(|one| (one.paragraph, one.start)).collect();
    assert_eq!(found.total, 3);
    assert_eq!(spots, [(all[0].id, 0), (all[1].id, 0), (all[1].id, 8)]);

    let op = WriteOp::ReplaceAll(ReplaceAll {
        manuscript,
        base,
        intent: IntentId::random(),
        find,
        with: "初春".into(),
    });
    let receipt = client.write(WriteId::random(), op).await.unwrap();
    let mut changed = areas(&receipt);
    changed.sort_by_key(|area| format!("{area:?}"));
    assert_eq!(changed, [Area::Marks, Area::Text, Area::Versions]);
    let replaced = seeded.page();
    let texts = ["初春天", "初春风又绿江南岸，初春雨。", "没有的一段。"];
    assert_eq!(replaced.0, texts);
    let (now, _) = history(&mut client, manuscript).await;
    assert_eq!(now.undo.unwrap().kind, EditKind::ReplaceAll);
    let list = ReadOp::Versions(ai7_protocol::ops::versions::ReadVersions {
        manuscript,
        round: None,
        after: None,
    });
    let ReadData::Versions(kept) = client.read(list).await.unwrap() else {
        panic!("应当读到版本");
    };
    let kept: Vec<_> = kept.items.iter().map(|one| one.kind).collect();
    assert_eq!(kept, [VersionKind::BeforeReplace]);

    step_back(&mut client, manuscript, false).await;
    client.close().await;
    assert_eq!(seeded.page(), before);
    let mut client = seeded.open().await;
    let ReadData::Find(found) = client.read(search).await.unwrap() else {
        panic!("应当查得到");
    };
    assert_eq!(found.total, 3);
    step_back(&mut client, manuscript, true).await;
    client.close().await;
    assert_eq!(seeded.page(), replaced);
}

/// 改字、撤销、整书替换，做到一半写不下去：正文、标记和日志都没有变，每个断点都是。
#[tokio::test]
async fn a_write_broken_halfway_leaves_nothing_behind() {
    let all = body(&["第一章", "他在秋夜里走着，秋夜。"]);
    let seeded = || {
        Seeded::new(&all, |write, manuscript| {
            comment(write, manuscript, &all[1], "秋夜")?;
            comment(write, manuscript, &all[1], "走着").map(drop)
        })
    };
    // 先后是：正文、标记、日志，最后是日志里动过标记的那几行。
    const POINTS: [&str; 4] = [
        "BEFORE UPDATE ON paragraphs",
        "BEFORE UPDATE ON marks",
        "BEFORE INSERT ON edits",
        "BEFORE INSERT ON edit_steps WHEN NEW.kind = 'mark'",
    ];
    let edited = seeded();
    let mut client = edited.open().await;
    let (_, _, base) = client.open_book("自拟").await;
    client.close().await;
    let op = WriteOp::CommitEdit(CommitEdit {
        manuscript: edited.manuscript,
        base,
        intent: IntentId::random(),
        changes: vec![retype(&all[1], "秋夜里", "")],
    });
    edited.broken_at(&POINTS, op).await;

    let mut client = edited.open().await;
    let (now, base) = history(&mut client, edited.manuscript).await;
    client.close().await;
    let op = WriteOp::Undo(UndoEdit {
        manuscript: edited.manuscript,
        base,
        intent: IntentId::random(),
        undoes: now.undo.unwrap().intent,
    });
    edited.broken_at(&POINTS, op).await;

    let replaced = seeded();
    let mut client = replaced.open().await;
    let (_, _, base) = client.open_book("自拟").await;
    client.close().await;
    let op = WriteOp::ReplaceAll(ReplaceAll {
        manuscript: replaced.manuscript,
        base,
        intent: IntentId::random(),
        find: FindText {
            text: "秋夜".into(),
            match_case: false,
        },
        with: "冬".into(),
    });
    // 换以前留的那一版也一起退回。
    replaced.broken_at(&POINTS, op).await;
}

/// 目录跟着稿件走，版本号是正文的：前端手里那一份什么时候旧了，说得准。
#[tokio::test]
async fn the_outline_follows_the_text() {
    let mut all = body(&["第一章", "正文。", "第二章", "正文。"]);
    for nth in [0, 2] {
        all[nth].level = 1;
    }
    let seeded = Seeded::new(&all, |_, _| Ok(()));
    let manuscript = seeded.manuscript;
    let mut client = seeded.open().await;
    let (_, _, base) = client.open_book("自拟").await;
    let outline = ReadOp::Outline(ReadOutline {
        manuscript,
        after: None,
    });
    let mut seen = Vec::new();
    for base in [base, DataVersion(base.0 + 1)] {
        let (ReadData::Outline(found), at) = client.read_at(outline.clone()).await.unwrap() else {
            panic!("应当读到目录");
        };
        assert_eq!(at, base);
        let titles = found.items.into_iter().map(|one| (one.title, one.number));
        seen.push(titles.collect::<Vec<_>>());
        if seen.len() == 1 {
            let change = retype(&all[2], "第二章", "尾声");
            commit(&mut client, manuscript, base, vec![change]).await;
        }
    }
    client.close().await;
    let named = |second: &str| vec![("第一章".to_owned(), 0), (second.to_owned(), 2)];
    assert_eq!(seen, [named("第二章"), named("尾声")]);
}

/// 只有一张图的 Word 文件。图是几个字节的样子，内容不要紧。
fn word_with_a_picture(path: &Path, picture: &[u8]) {
    const RELS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let rels = |kind: &str, id: &str, target: &str| {
        format!(
            "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
             <Relationship Id=\"{id}\" Type=\"{RELS}/{kind}\" Target=\"{target}\"/></Relationships>"
        )
    };
    let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
    let mut put = |name: &str, bytes: &[u8]| {
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file(name, options).unwrap();
        zip.write_all(bytes).unwrap();
    };
    let main = rels("officeDocument", "rId1", "word/document.xml");
    put("_rels/.rels", main.as_bytes());
    put("word/document.xml", b"<w:document/>");
    let image = rels("image", "rId7", "media/image1.png");
    put("word/_rels/document.xml.rels", image.as_bytes());
    put("word/media/image1.png", picture);
    zip.finish().unwrap();
}

/// 图从收下的原件里取，转换过的取转换出来那一份。取不到的说为什么，稿件照样开着。
#[tokio::test]
async fn a_picture_comes_from_the_kept_word_file() {
    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 1, 2, 3];
    let word = ai7_tests::new_data_dir().join("自拟.docx");
    word_with_a_picture(&word, PNG);
    let hash = Sha256::digest(fs::read(&word).unwrap()).into();
    let nowhere = [7; 32];
    let sources = [
        (hash, None),
        // 旧版 .doc：原件读不了，读的是转换出来的。
        (nowhere, Some(hash)),
        // 原件不在了。
        (nowhere, None),
    ]
    .map(|(original, converted)| Source {
        id: SourceId::random(),
        original,
        converted,
        name: "自拟.docx".into(),
        detail: Map::new(),
        parser: None,
    });
    let all = body(&["有图的一段。"]);
    let seeded = Seeded::from_word(&all, Some(&word), |write, manuscript| {
        for source in &sources {
            let round = NewRound {
                manuscript,
                base: version(write, None, Area::Versions)?,
                info: RoundInfo {
                    id: RoundId::random(),
                    name: None,
                    source: Some(source.clone()),
                    version: VersionId::random(),
                    report: Map::new(),
                },
                number: None,
                content: Content::Current {
                    text: version(write, None, Area::Text)?,
                },
                received_at: None,
                origins: vec![],
            };
            rounds::add(write, &round)?;
        }
        Ok(())
    });
    let mut client = seeded.open().await;
    let shown = OriginalImage::of(ImageType::Png, PNG);
    let missing = OriginalImage::NotShown {
        why: NotShownWhy::Missing,
    };
    let known = |nth: usize| sources[nth].id;
    for (original, source, expected) in [
        (known(0), "rId7", &shown),
        (known(1), "rId7", &shown),
        (known(0), "rId8", &missing),
        (known(2), "rId7", &missing),
        (SourceId::random(), "rId7", &missing),
    ] {
        let read = ReadOp::Image(ReadImage {
            manuscript: seeded.manuscript,
            original,
            part: Part::Body,
            source: source.into(),
        });
        let (found, version) = client.read_at(read).await.unwrap();
        assert_eq!(found, ReadData::Image(expected.clone()));
        assert_eq!(version, DataVersion(0));
    }
    client.close().await;
}
