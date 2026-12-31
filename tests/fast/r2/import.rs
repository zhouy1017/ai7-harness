//! Word 导入：选文件、预览、调整、确认进库。
//!
//! 存得对不对，不只看库里的几行：照导出要用的样子从库里读出来，再写回 Word，和原件对。

use std::{
    collections::HashMap,
    fs,
    io::Write as _,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use ai7_docx::{
    export::{self, ExportOptions, Which},
    import as word,
    model::{self, Laid, PARSER},
};
use ai7_manuscript::{exports, paragraphs::Paragraph, record, versions::rounds};
use ai7_marks::{Filter, ImportedKind};
use ai7_protocol::{
    error::{Cancelled, EditInvalid, ErrorKind, ImportRefused, NotFound, ServiceError},
    ids::*,
    message::{
        Area, CancelTarget, DataVersion, EventBody, FileAccess, ServerMessage, ServiceEvent,
    },
    operation::{OperationEnd, OperationKind, OperationStatus},
    ops::{
        ActData, ActOp, ReadData, ReadOp, WriteOp,
        backup::BackupScope,
        import::*,
        library::{BookInfo, BookShelf, BookSummary, CreateBook, ReadBook, ReadBooks},
        manuscript::{Anchor, Anchored, CommitEdit, EditChange, Part, TextChange},
        marks::{MarkFilter, MarkKind, MarkSource, MarkState},
        versions::{ReadRestorePreview, RestoreVersion},
    },
};
use ai7_store::{backup::Scope, queue::DataDir, shelf::Shelf};
use rusqlite::{Connection, OpenFlags, params};
use sha2::{Digest as _, Sha256};

use super::{
    recovery::back_up,
    support::{Client, choose, no_such_manuscript, only_a_chosen_file, options, seed, status},
};
use crate::{
    restore::Machine,
    word_export::{AT, Book as Exporter, said},
};

const NOTHING: ErrorKind = ErrorKind::Cancelled(Cancelled::NothingWritten);

fn fixture(name: &str) -> PathBuf {
    ai7_tests::fixture(name)
}

/// 只有正文的小 Word 文件，文字自拟。包是完整的，导得回去。
fn docx(path: &Path, body: &str) -> PathBuf {
    let package = "http://schemas.openxmlformats.org/package/2006";
    let word = "application/vnd.openxmlformats-officedocument.wordprocessingml";
    let relationships = |inner: &str| {
        format!("<Relationships xmlns=\"{package}/relationships\">{inner}</Relationships>")
    };
    let parts = [
        (
            "[Content_Types].xml",
            format!(
                "<Types xmlns=\"{package}/content-types\">\
                 <Default Extension=\"rels\" \
                 ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
                 <Override PartName=\"/word/document.xml\" \
                 ContentType=\"{word}.document.main+xml\"/></Types>"
            ),
        ),
        (
            "_rels/.rels",
            relationships(
                "<Relationship Id=\"rId1\" Target=\"word/document.xml\" \
                 Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\"/>",
            ),
        ),
        ("word/_rels/document.xml.rels", relationships("")),
        (
            "word/document.xml",
            format!(
                "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">\
                 <w:body>{body}</w:body></w:document>"
            ),
        ),
    ];
    let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for (name, text) in parts {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    path.to_owned()
}

fn plain(text: &str) -> String {
    format!("<w:p><w:r><w:t>{text}</w:t></w:r></w:p>")
}

/// 选好一个文件，读进来。
async fn open(client: &mut Client, path: &Path) -> Result<ImportPreview, ServiceError> {
    let file = choose(client, path, FileAccess::Read).await;
    let import = ImportId::random();
    let done = client
        .act(ActOp::ImportOpen(OpenImport { import, file }))
        .await?;
    let ActData::ImportOpen(preview) = done else {
        panic!("应当是预览");
    };
    assert_eq!(preview.import, import);
    Ok(preview)
}

/// 确认成一本新书，书号稿号现定。
fn new_book(import: ImportId, title: &str, revisions: RevisionChoice) -> ConfirmImport {
    ConfirmImport {
        import,
        into: ImportInto::NewBook {
            book: BookId::random(),
            manuscript: ManuscriptId::random(),
            title: title.into(),
        },
        revisions,
    }
}

async fn confirm(
    client: &mut Client,
    asked: &ConfirmImport,
) -> Result<ImportReceipt, ServiceError> {
    match client.act(ActOp::ImportConfirm(asked.clone())).await? {
        ActData::ImportConfirm(receipt) => Ok(receipt),
        _ => panic!("应当是回执"),
    }
}

async fn chapters(client: &mut Client, import: ImportId) -> Result<Vec<ImportChapter>, ErrorKind> {
    let mut all = Vec::new();
    let mut after = None;
    loop {
        let op = ReadOp::ImportChapters(ReadImport { import, after });
        match client.read(op).await {
            Ok(ReadData::ImportChapters(page)) => {
                all.extend(page.items);
                after = page.next;
            }
            Ok(_) => panic!("应当是章节"),
            Err(error) => return Err(error.kind),
        }
        if after.is_none() {
            return Ok(all);
        }
    }
}

async fn listed(client: &mut Client) -> Vec<BookSummary> {
    let mut all = Vec::new();
    for shelf in [BookShelf::InUse, BookShelf::Removed] {
        let ask = ReadBooks {
            shelf,
            ..ReadBooks::default()
        };
        let Ok(ReadData::Books(page)) = client.read(ReadOp::Books(ask)).await else {
            panic!("应当读到书目");
        };
        all.extend(page.items);
    }
    all
}

fn files(folder: &Path) -> Vec<PathBuf> {
    let Ok(all) = fs::read_dir(folder) else {
        return Vec::new();
    };
    all.map(|one| one.unwrap().path()).collect()
}

/// 数据目录里没有落下的半成品：没有书库、没有原件，也没有写到一半的文件。
fn assert_nothing_left(dir: &Path) {
    let mut left = files(&dir.join("books"));
    left.extend(files(&dir.join("originals")));
    let half = files(dir)
        .into_iter()
        .filter(|one| one.extension().is_some_and(|end| end == "part"));
    left.extend(half);
    assert_eq!(left, Vec::<PathBuf>::new());
}

fn sum(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// 存下的那一份原件。
fn kept(dir: &Path, hash: &[u8]) -> Vec<u8> {
    let name: String = hash.iter().map(|byte| format!("{byte:02x}")).collect();
    fs::read(dir.join("originals").join(name)).unwrap()
}

/// 一本书的库，只读。
fn store(dir: &Path, book: BookId) -> Connection {
    let path = dir.join("books").join(format!("{book}.sqlite"));
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap()
}

/// 从库里读出来的一本书，正是导出要用的那些。
struct Stored {
    source: rounds::Source,
    paragraphs: Vec<Paragraph>,
    origins: Vec<export::Origin>,
    marks: Vec<export::Mark>,
}

impl Stored {
    fn read(dir: &Path, receipt: &ImportReceipt) -> Self {
        let mut book = store(dir, receipt.book);
        let (found, _) = rounds::page(&mut book, receipt.manuscript, None).unwrap();
        let [round] = &found.items[..] else {
            panic!("应当只有一稿");
        };
        assert_eq!((round.info.id, round.number), (receipt.round, 1));
        let paragraphs: Vec<Paragraph> = book
            .prepare(
                "SELECT p.id, p.part, p.level, p.text, p.attrs, c.id, c.title
                 FROM paragraphs AS p LEFT JOIN chapters AS c ON c.opens = p.id
                 ORDER BY CASE p.part WHEN 'body' THEN 0 WHEN 'footnote' THEN 1 ELSE 2 END, p.place",
            )
            .unwrap()
            .query_map([], |row| {
                let text = |at: usize| row.get::<_, String>(at);
                Ok(Paragraph {
                    id: text(0)?.parse().unwrap(),
                    part: record::named(&text(1)?).unwrap(),
                    level: row.get(2)?,
                    text: text(3)?,
                    attrs: text(4)?,
                    chapter: match row.get::<_, Option<String>>(5)? {
                        Some(id) => Some(ai7_protocol::ops::manuscript::Chapter {
                            id: id.parse().unwrap(),
                            title: row.get(6)?,
                        }),
                        None => None,
                    },
                })
            })
            .unwrap()
            .map(Result::unwrap)
            .collect();
        let mut origins = Vec::new();
        let mut after = None;
        loop {
            let page = rounds::origins(&book, receipt.round, after.as_ref()).unwrap();
            origins.extend(page.items.into_iter().map(|(one, _)| export::Origin {
                part: record::named(&one.part).unwrap(),
                number: one.number,
                piece: one.piece,
                starts_at: one.starts_at,
                paragraph: one.paragraph,
            }));
            after = page.next;
            if after.is_none() {
                break;
            }
        }
        let every = MarkFilter::default();
        let (page, _) = ai7_marks::page(
            &mut book,
            receipt.manuscript,
            Filter::Matching(&every),
            None,
        )
        .unwrap();
        assert!(page.unreadable.is_empty() && page.next.is_none());
        let marks = page.items.into_iter().map(|one| {
            let from = ai7_marks::from_word(&book, one.id).unwrap();
            let replies = ai7_marks::replies(&book, one.id, None).unwrap().items;
            assert_eq!(one.round, Some(receipt.round));
            export::Mark {
                id: one.id,
                kind: one.kind,
                state: one.state,
                paragraph: one.position.paragraph,
                placed: one.placed,
                start: one.position.start,
                end: one.position.end,
                replacement: one.replacement,
                body: one.body,
                source: one.source,
                imported: from.imported.map(|one| export::Imported {
                    which: match one.kind {
                        ImportedKind::Suggestion => Which::Suggestion(one.number),
                        ImportedKind::Comment => Which::Comment(one.number),
                    },
                    digest: one.digest.0,
                }),
                at: one.created_at,
                group: one.bundle.map(|bundle| bundle.id),
                replies: replies
                    .into_iter()
                    .map(|one| export::Reply {
                        id: one.id.parse().unwrap(),
                        author: one.author,
                        body: one.body,
                        at: one.at.unwrap(),
                    })
                    .collect(),
            }
        });
        Self {
            source: round.info.source.clone().unwrap(),
            marks: marks.collect(),
            paragraphs,
            origins,
        }
    }

    /// 没有动过就写回 Word。锚点、来处、标记的导入编号有一样存错，这里就导不出来。
    fn export(&self, dir: &Path) -> export::Built {
        let read = self.source.converted.unwrap_or(self.source.original);
        let original = kept(dir, &read);
        let paragraphs: Vec<_> = self
            .paragraphs
            .iter()
            .map(|one| export::Paragraph {
                id: one.id,
                part: one.part,
                level: one.level,
                text: one.text.clone(),
                anchors: one.anchors().unwrap(),
                cell: one.cell().unwrap(),
            })
            .collect();
        let request = export::Request {
            original: &original,
            source: self.source.id,
            parser: self.source.parser.unwrap(),
            choice: self.source.revisions().unwrap().unwrap(),
            paragraphs: &paragraphs,
            origins: &self.origins,
            marks: &self.marks,
            options: ExportOptions::default(),
            at: AT,
            offset: 28_800,
        };
        export::build(&request, &|| false).unwrap_or_else(|failed| match failed {
            // 出错的说明里只有哪一段、哪一样，没有稿件文字。
            export::Failed::Blocked(blocked) => panic!("写不回去：{:?}", blocked.why),
            export::Failed::Refused { why, detail } => panic!("写不回去：{why:?} {detail}"),
            export::Failed::Cancelled => panic!("没有叫停"),
        })
    }

    /// 每一段的层级、格子和锚点，都和原件 `file` 直接读出来的一样。写回 Word 时用不着的，
    /// 存丢了、存错了，导出看不出来，所以单独对。
    fn assert_as_read(&self, file: &[u8]) {
        let preview = word::open("稿.docx", file).unwrap();
        let document = preview.document();
        let read = preview.manuscript(self.source.revisions().unwrap().unwrap());
        let note_of = |laid: &Laid| document.paragraphs[laid.from[0]].note.as_ref();
        assert_eq!(self.paragraphs.len(), read.paragraphs.len());
        for (nth, (stored, laid)) in self.paragraphs.iter().zip(&read.paragraphs).enumerate() {
            assert!(stored.text == laid.text, "第 {nth} 段的字不一样");
            assert_eq!(
                (stored.part, stored.level, stored.cell().unwrap()),
                (laid.part, laid.level, laid.cell),
                "第 {nth} 段"
            );
            // 这几份原件里的域都在一段里头，也没有套着的；别的样子另有用例。
            let mut ends = laid.anchors.iter().filter_map(|(at, one)| match one {
                model::Anchor::FieldEnd => Some(*at),
                _ => None,
            });
            let mut anchors = Vec::new();
            for (at, one) in &laid.anchors {
                let mut add = |what| anchors.push(Anchor { at: *at, what });
                let comment = |at: &usize| document.comments[*at].id.clone();
                match one {
                    model::Anchor::Note { part, id } => {
                        let is_it = |one: &Laid| one.part == *part && note_of(one) == Some(id);
                        let at = read.paragraphs.iter().position(is_it).unwrap();
                        let note = self.paragraphs[at].id;
                        add(Anchored::Note { note });
                    }
                    model::Anchor::Image { source } => add(Anchored::Image {
                        source: source.clone(),
                        original: self.source.id,
                        nth: None,
                    }),
                    model::Anchor::FieldStart => add(Anchored::Field {
                        end: ends.next().unwrap(),
                    }),
                    model::Anchor::FieldEnd => {}
                    model::Anchor::BookmarkStart { source } => add(Anchored::BookmarkStart {
                        source: source.clone(),
                    }),
                    model::Anchor::BookmarkEnd { source } => add(Anchored::BookmarkEnd {
                        source: source.clone(),
                    }),
                    model::Anchor::CommentStart(one) => add(Anchored::CommentStart {
                        source: comment(one),
                    }),
                    model::Anchor::CommentEnd(one) => add(Anchored::CommentEnd {
                        source: comment(one),
                    }),
                    model::Anchor::CommentPoint(one) => {
                        add(Anchored::CommentStart {
                            source: comment(one),
                        });
                        add(Anchored::CommentEnd {
                            source: comment(one),
                        });
                    }
                    model::Anchor::Other { source } => add(Anchored::Other {
                        source: source.clone(),
                        original: None,
                        nth: None,
                    }),
                }
            }
            assert_eq!(ends.next(), None);
            let hidden = read.hidden.iter().filter(|one| one.paragraph == nth);
            anchors.extend(hidden.map(|one| Anchor {
                at: one.start,
                what: Anchored::Hidden {
                    end: one.end,
                    why: one.why,
                },
            }));
            anchors.sort_by_key(|one| one.at);
            assert_eq!(stored.anchors().unwrap(), anchors, "第 {nth} 段");
        }
    }

    /// 头一段是这几个字的。
    fn paragraph(&self, text: &str) -> &Paragraph {
        let found = self.paragraphs.iter().find(|one| one.text == text);
        found.unwrap_or_else(|| panic!("没有这一段：{text}"))
    }

    fn body(&self) -> Vec<&str> {
        let body = self.paragraphs.iter().filter(|one| one.part == Part::Body);
        body.map(|one| one.text.as_str()).collect()
    }

    fn anchored(&self) -> Vec<(&Paragraph, Anchored)> {
        let each = self.paragraphs.iter().flat_map(|one| {
            one.anchors()
                .unwrap()
                .into_iter()
                .map(move |a| (one, a.what))
        });
        each.collect()
    }
}

/// 没有动过的稿子该写回成什么样。移动和并段成不了建议，导出时重写，所以不能直接拿原件比：
/// 照导出自己的用例那样，不经过库再写一份来比。
fn untouched(original: Vec<u8>, choice: RevisionChoice) -> Vec<u8> {
    let book = Exporter::open(original, choice);
    book.export(ExportOptions::default()).bytes
}

/// 两份 Word 里的字、修订和批注一样不一样，照重新读一遍的说。不带稿件文字地说出差在哪一样。
fn assert_same_word(one: &[u8], two: &[u8]) {
    let [one, two] = [one, two].map(|bytes| word::open("稿.docx", bytes).unwrap());
    for choice in [RevisionChoice::IntoText, RevisionChoice::AsMarks] {
        let [one, two] = [&one, &two].map(|preview| preview.manuscript(choice));
        let texts = |all: &word::Manuscript| -> Vec<(Part, String)> {
            let each = all.paragraphs.iter();
            each.map(|one| (one.part, one.text.clone())).collect()
        };
        assert!(texts(&one) == texts(&two), "正文不一样");
        assert!(one.suggestions == two.suggestions, "修订不一样");
        // 导出时新写的（末尾带短号）记着写它的时间，对照的那一份用的是假时间，另有用例看时间。
        let comments = |all: word::Manuscript| -> Vec<word::Annotation> {
            let each = all.comments.into_iter();
            each.map(|one| match one.body.ends_with('〕') {
                true => word::Annotation { at: None, ..one },
                false => one,
            })
            .collect()
        };
        assert!(comments(one) == comments(two), "批注不一样");
    }
}

#[tokio::test]
async fn only_a_file_chosen_for_reading_is_opened() {
    let open = |file| {
        ActOp::ImportOpen(OpenImport {
            import: ImportId::random(),
            file,
        })
    };
    only_a_chosen_file(FileAccess::Read, open).await;
}

#[tokio::test]
async fn a_receipt_of_a_missing_manuscript_is_said_so() {
    let receipt = ReadOp::ImportReceipt(ReadImportReceipt {
        manuscript: ManuscriptId::random(),
        round: RoundId::random(),
    });
    no_such_manuscript(vec![receipt], vec![]).await;
}

/// 放弃一个已经不在的导入，如服务重启过：也算放弃好了。
#[tokio::test]
async fn giving_up_an_import_that_is_gone_is_fine() {
    let mut client = Client::open(options(&ai7_tests::new_data_dir())).await;
    let import = ImportId::random();
    let done = client.act(ActOp::ImportClose(CloseImport { import })).await;
    assert_eq!(done, Ok(ActData::ImportClose));
    client.close().await;
}

/// 带修订、批注、脚注、图、表的一份稿子，从选文件到进库，再照库里的写回 Word。
#[tokio::test]
async fn a_revised_manuscript_goes_in_whole() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = fixture("word/revised.docx");
    let original = fs::read(&path).unwrap();

    let file = choose(&mut client, &path, FileAccess::Read).await;
    let import = ImportId::random();
    let asked = client
        .send_act(ActOp::ImportOpen(OpenImport { import, file }))
        .await;
    // 先说开始了，做完才答复。
    let begun = client.operation(OperationKind::ImportOpen).await;
    assert_eq!(*begun.status(), OperationStatus::Running);
    let Ok(ActData::ImportOpen(preview)) = client.done(asked).await else {
        panic!("应当读得出来");
    };
    assert_eq!(
        client.ended(OperationKind::ImportOpen).await,
        OperationEnd::Succeeded
    );
    assert_eq!(preview.file_name, "revised.docx");
    assert_eq!((preview.comments, preview.own_comments), (4, 0));
    assert!(preview.revisions > 0 && !preview.converted);
    // 确认以前什么都没有存。
    assert!(listed(&mut client).await.is_empty());
    assert_nothing_left(&dir);
    // 用过的令牌作废了。
    let again = client
        .act(ActOp::ImportOpen(OpenImport { import, file }))
        .await;
    assert_eq!(again.unwrap_err().kind, ErrorKind::NotFound(NotFound::File));

    let asked = new_book(import, " 潮信 ", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    let ImportInto::NewBook {
        book, manuscript, ..
    } = asked.into
    else {
        unreachable!()
    };
    assert_eq!((receipt.book, receipt.manuscript), (book, manuscript));
    assert_eq!(receipt.items, preview.items);
    assert_eq!(receipt.chapters, preview.chapters);

    // 书名旁马上就有第几稿，不用等编辑离开这本书。
    let [found] = &listed(&mut client).await[..] else {
        panic!("应当只有一本书");
    };
    assert_eq!((found.id, &found.info.title[..]), (book, "潮信"));
    assert_eq!(found.round, Some(1));
    assert_eq!(found.paragraphs, Some(receipt.paragraphs));
    // 回执以后还能看。
    let ask = ReadOp::ImportReceipt(ReadImportReceipt {
        manuscript,
        round: receipt.round,
    });
    assert_eq!(
        client.read(ask).await,
        Ok(ReadData::ImportReceipt(receipt.clone()))
    );
    // 导完了，预览就不在了。
    let gone = ErrorKind::NotFound(NotFound::Import);
    assert_eq!(chapters(&mut client, import).await, Err(gone));
    let rest = client.close().await;
    let catalog = rest.iter().any(|message| {
        matches!(message, ServerMessage::Event(ServiceEvent {
            body: EventBody::DataChanged(changed), ..
        }) if changed.area == Area::Catalog)
    });
    assert!(catalog, "书目变了要说一声");

    let stored = Stored::read(&dir, &receipt);
    assert_eq!(stored.source.name, "revised.docx");
    assert_eq!(stored.source.original, sum(&original));
    assert_eq!(kept(&dir, &stored.source.original), original);
    assert_eq!(stored.source.converted, None);
    assert_eq!(stored.source.parser, Some(PARSER));
    assert_eq!(
        stored.source.revisions().unwrap(),
        Some(RevisionChoice::AsMarks)
    );
    assert_eq!(stored.origins.len(), stored.paragraphs.len());
    stored.assert_as_read(&original);
    let level = |text| stored.paragraph(text).level;
    assert_eq!(
        ["第一章　码头", "第一节　归航", "雾散得很慢。"].map(level),
        [1, 2, 0]
    );
    let cell = stored.paragraph("六点").cell().unwrap().unwrap();
    assert_eq!((cell.row, cell.column), (1, 1));

    // 注号指着注文那一段，图认得出在哪一份原件里。
    let anchored = stored.anchored();
    let notes: Vec<_> = anchored
        .iter()
        .filter_map(|(_, what)| match what {
            Anchored::Note { note } => stored.paragraphs.iter().find(|one| one.id == *note),
            _ => None,
        })
        .map(|one| one.part)
        .collect();
    assert!(notes.contains(&Part::Footnote) && notes.contains(&Part::Endnote));
    assert!(anchored.iter().any(|(_, what)| matches!(what,
        Anchored::Image { original, .. } if *original == stored.source.id)));
    // 域只盖着它显示的那个页码，书签只盖着那两个字。
    let page = stored.paragraph("见码头一节，或查港务公告；本页第1页。");
    let covered = |what: &dyn Fn(&Anchored) -> bool| {
        let anchors = page.anchors().unwrap();
        anchors.into_iter().find(|one| what(&one.what)).unwrap()
    };
    let field = covered(&|one| matches!(one, Anchored::Field { .. }));
    assert_eq!((field.at, field.what), (16, Anchored::Field { end: 17 }));
    let start = covered(&|one| matches!(one, Anchored::BookmarkStart { .. }));
    let end = covered(&|one| matches!(one, Anchored::BookmarkEnd { .. }));
    assert_eq!((start.at, end.at), (1, 3));

    // 标记都是作者的，数目和回执一致：跨段的一条连成一组，算一条；回复也算，和预览里一样。
    // 成不了建议的修订另写成批注，所以比预览里的多。
    let suggestions = |one: &&export::Mark| one.kind == MarkKind::Suggestion;
    let count = stored.marks.iter().filter(suggestions).count() as u32;
    assert_eq!(receipt.suggestions, count);
    let replies: usize = stored.marks.iter().map(|one| one.replies.len()).sum();
    let comments = stored.marks.len() as u32 - count - 1 + replies as u32;
    assert_eq!(receipt.comments, comments);
    assert!(comments > preview.comments);
    assert!(stored.marks.iter().all(|one| one.placed
        && matches!(one.source, MarkSource::Author { .. })
        && one.imported.is_some()));
    let mut groups: HashMap<BundleId, usize> = HashMap::new();
    for one in stored.marks.iter().filter_map(|one| one.group) {
        *groups.entry(one).or_default() += 1;
    }
    assert_eq!(groups.into_values().collect::<Vec<_>>(), [2]);
    let parts: Vec<(u32, String)> = store(&dir, book)
        .prepare(
            "SELECT m.source ->> '$.bundle.place', p.text
             FROM marks AS m JOIN paragraphs AS p ON p.id = m.paragraph
             WHERE m.source ->> '$.bundle' IS NOT NULL ORDER BY p.place",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(
        parts,
        [
            (1, "第一条船靠岸了。".into()),
            (2, "第二条船还在雾里。".into())
        ]
    );
    assert!(stored.marks.iter().any(|one| !one.replies.is_empty()));
    assert!(
        stored
            .marks
            .iter()
            .any(|one| one.state == MarkState::Resolved)
    );

    let built = stored.export(&dir);
    assert!(built.left_out.is_empty() && built.lost.is_empty());
    assert_same_word(&built.bytes, &untouched(original, RevisionChoice::AsMarks));
}

/// 收稿那一版先存、标记后写，写完要补记进去：条数、位置、处置、原文和进库的一样，记在各自那一章。
/// 恢复到收稿时照它放回去。没有标记的稿子也算记过，和早先没有记的分得开。
#[tokio::test]
async fn the_received_version_records_its_marks() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = fixture("word/revised.docx");
    let mut books = Vec::new();
    for choice in [RevisionChoice::AsMarks, RevisionChoice::IntoText] {
        let preview = open(&mut client, &path).await.unwrap();
        let asked = new_book(preview.import, "记", choice);
        books.push(confirm(&mut client, &asked).await.unwrap().book);
    }
    client.close().await;
    let [with, without] = [0, 1].map(|nth| store(&dir, books[nth]));
    let one = |book: &Connection, sql: &str| -> i64 {
        let read = book.query_row(sql, [], |row| row.get(0));
        read.unwrap_or_else(|error| panic!("{error}\n{sql}"))
    };
    let recorded = "version_chapters AS c, json_each(c.marks) AS r";
    let marks = one(&with, "SELECT count(*) FROM marks");
    assert!(marks > 5);
    assert_eq!(
        one(&with, &format!("SELECT count(*) FROM {recorded}")),
        marks
    );
    let same = format!(
        "SELECT count(*) FROM marks AS m JOIN {recorded} ON r.value ->> '$.mark' = m.id
         WHERE r.value ->> '$.at.paragraph' = m.paragraph
           AND r.value ->> '$.at.start' = m.range_start AND r.value ->> '$.at.end' = m.range_end
           AND r.value ->> '$.state' = m.state AND r.value ->> '$.quote' = m.quote
           AND (c.place = (SELECT max(place) FROM version_chapters)
                OR m.paragraph IN (SELECT paragraph FROM chapter_list_items WHERE list = c.list))"
    );
    assert_eq!(one(&with, &same), marks);
    let empty = "SELECT count(*) = sum(marks = '[]') FROM version_chapters";
    assert_eq!(one(&without, empty), 1);
}

/// 作者加的字原来在哪两个字中间，收稿时记下了：编辑把那一片整个改写过，恢复到收稿仍放回原处，照样能接受。
#[tokio::test]
async fn restoring_the_received_version_puts_an_insertion_back() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let file = docx(
        &dir.join("加字.docx"),
        "<w:p><w:r><w:t>他来</w:t></w:r>\
         <w:ins w:id=\"1\" w:author=\"甲\"><w:r><w:t>了</w:t></w:r></w:ins>\
         <w:r><w:t>。海上起了雾，船没有回来。</w:t></w:r></w:p>",
    );
    let preview = open(&mut client, &file).await.unwrap();
    let asked = new_book(preview.import, "加字", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    let manuscript = receipt.manuscript;
    let look = || -> (String, u32, bool, String) {
        let sql = "SELECT p.text, m.range_start, m.placed AND m.range_start = m.range_end, m.state
                   FROM marks AS m JOIN paragraphs AS p ON p.id = m.paragraph";
        store(&dir, receipt.book)
            .query_row(sql, [], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .unwrap()
    };
    let received = look();
    assert_eq!(received.0, "他来。海上起了雾，船没有回来。");
    assert_eq!((received.1, received.2, &received.3[..]), (2, true, "open"));

    let (paragraph, version, text): (String, String, i64) = store(&dir, receipt.book)
        .query_row(
            "SELECT (SELECT paragraph FROM marks), (SELECT id FROM versions),
                    (SELECT version FROM partition_versions WHERE area = 'text')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    let edit = WriteOp::CommitEdit(CommitEdit {
        manuscript,
        base: DataVersion(text as u64),
        intent: IntentId::random(),
        changes: vec![EditChange::Text(TextChange {
            paragraph: paragraph.parse().unwrap(),
            start: 1,
            end: 5,
            text: "走近了，岸边".into(),
            before_anchors: false,
        })],
    });
    client.write(WriteId::random(), edit).await.unwrap();
    assert!(!look().2, "加字的地方改写掉了，位置待确认");

    let version = version.parse().unwrap();
    let ask = ReadRestorePreview {
        manuscript,
        version,
    };
    let Ok(ReadData::RestorePreview(preview)) = client.read(ReadOp::RestorePreview(ask)).await
    else {
        panic!("应当看得到恢复会怎样");
    };
    assert_eq!((preview.paragraphs, preview.unplaced), (1, 0));
    let restore = WriteOp::RestoreVersion(RestoreVersion {
        manuscript,
        restore: RestoreId::random(),
        version,
        basis: preview.basis,
    });
    client.write(WriteId::random(), restore).await.unwrap();
    assert_eq!(look(), received);
    client.close().await;
}

/// 批注上的时间和 Word 里看到的一样：Word 把当地时间写成带 `Z` 的。
#[tokio::test]
async fn times_are_shown_as_in_word() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let file = docx(
        &dir.join("时间.docx"),
        "<w:p><w:r><w:t>潮水</w:t></w:r>\
         <w:ins w:id=\"1\" w:author=\"甲\" w:date=\"2026-11-02T08:09:10Z\"><w:r><w:t>涨了</w:t></w:r></w:ins>\
         <w:ins w:id=\"2\" w:author=\"乙\"><w:r><w:t>又退</w:t></w:r></w:ins></w:p>",
    );
    let preview = open(&mut client, &file).await.unwrap();
    let asked = new_book(preview.import, "时间", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    client.close().await;
    let times: Vec<(String, bool)> = store(&dir, receipt.book)
        .prepare(
            "SELECT datetime(created_at, 'unixepoch', 'localtime'),
                    abs(created_at - unixepoch()) < 3600
             FROM marks ORDER BY json_extract(source, '$.imported.number')",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(times[0].0, "2026-11-02 08:09:10");
    // 没有写时间的，算导入的时候。
    assert!(times[1].1);
}

/// 并入正文的：没有标记，净稿的字；原件里没有修订的，读法也照记。
#[tokio::test]
async fn revisions_go_into_the_text_when_asked_and_the_choice_is_always_kept() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let mut receipts = Vec::new();
    for name in ["revised.docx", "chapters.docx"] {
        let path = fixture(&format!("word/{name}"));
        let preview = open(&mut client, &path).await.unwrap();
        let asked = new_book(preview.import, name, RevisionChoice::IntoText);
        receipts.push(confirm(&mut client, &asked).await.unwrap());
    }
    client.close().await;
    let expected: serde_json::Value =
        serde_json::from_slice(&fs::read(fixture("word/expected.json")).unwrap()).unwrap();
    for (receipt, name) in receipts.iter().zip(["revised.docx", "chapters.docx"]) {
        assert_eq!((receipt.suggestions, receipt.comments), (0, 0));
        let stored = Stored::read(&dir, receipt);
        assert!(stored.marks.is_empty());
        let detail: String = store(&dir, receipt.book)
            .query_row("SELECT detail FROM sources", [], |row| row.get(0))
            .unwrap();
        let detail: serde_json::Value = serde_json::from_str(&detail).unwrap();
        assert_eq!(detail["revisions"], "into_text", "{name}");
        let texts: Vec<_> = stored
            .body()
            .into_iter()
            .filter(|text| !text.is_empty())
            .collect();
        if let Some(clean) = expected["files"][name]["clean"].as_array() {
            let clean: Vec<_> = clean.iter().map(|one| one.as_str().unwrap()).collect();
            assert!(texts == clean, "{name} 的净稿不对");
        }
        let original = fs::read(fixture(&format!("word/{name}"))).unwrap();
        stored.assert_as_read(&original);
        assert_same_word(&stored.export(&dir).bytes, &original);
    }
}

/// 旧版 .doc：作者交来的和转换出来的两份都留，核对用转换出来的那一份。
#[tokio::test]
async fn an_old_doc_keeps_both_files() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = fixture("word-doc/sample.doc");
    let preview = open(&mut client, &path).await.unwrap();
    assert!(preview.converted);
    let asked = new_book(preview.import, "旧稿", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    client.close().await;

    let original = fs::read(&path).unwrap();
    let converted = word::open("sample.doc", &original).unwrap();
    let converted = converted.converted().unwrap();
    let stored = Stored::read(&dir, &receipt);
    assert_eq!(stored.source.original, sum(&original));
    assert_eq!(stored.source.converted, Some(sum(converted)));
    assert_eq!(kept(&dir, &sum(&original)), original);
    assert_eq!(kept(&dir, &sum(converted)), converted);
    // 这两份记在这本书名下，除了它们没有别的。
    let mut uses: Vec<[u8; 32]> = Connection::open(dir.join("library.sqlite"))
        .unwrap()
        .prepare("SELECT original FROM original_uses WHERE book = ?1")
        .unwrap()
        .query_map([receipt.book.to_string()], |row| row.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    let mut both = vec![sum(&original), sum(converted)];
    uses.sort();
    both.sort();
    assert_eq!(uses, both);
    assert_eq!(files(&dir.join("originals")).len(), 2);
    assert!(
        !files(&dir)
            .iter()
            .any(|one| one.extension().is_some_and(|end| end == "part"))
    );
    stored.assert_as_read(converted);
    assert_same_word(&stored.export(&dir).bytes, converted);
}

/// 域可以跨段，也可以一个套一个，如目录：各段各盖各的字，里外不混。
#[tokio::test]
async fn fields_cover_their_own_words() {
    let run = |text: &str| format!("<w:r><w:t>{text}</w:t></w:r>");
    let begin = "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r>\
                 <w:r><w:instrText> PAGE </w:instrText></w:r>\
                 <w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>";
    let end = "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>";
    let body = [
        run("目录") + begin + &run("出海") + begin + &run("一") + end,
        run("归航") + begin + &run("二") + end + &run("页") + end + &run("完"),
    ];
    let body: String = body.map(|one| format!("<w:p>{one}</w:p>")).concat();
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = docx(&dir.join("目录.docx"), &body);
    let preview = open(&mut client, &path).await.unwrap();
    let asked = new_book(preview.import, "目录", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    client.close().await;
    let stored = Stored::read(&dir, &receipt);
    assert_eq!(stored.body(), ["目录出海一", "归航二页完"]);
    let fields = stored.paragraphs.iter().map(|one| {
        let mut all: Vec<(u32, u32)> = one
            .anchors()
            .unwrap()
            .into_iter()
            .map(|one| match one.what {
                Anchored::Field { end } => (one.at, end),
                _ => panic!("只该有域"),
            })
            .collect();
        all.sort();
        all
    });
    assert_eq!(
        fields.collect::<Vec<_>>(),
        [vec![(2, 5), (4, 5)], vec![(0, 4), (2, 3)]]
    );
}

/// 看不见的字：预览里列着，进库以后标着，建议里藏的也记着。
#[tokio::test]
async fn hidden_words_are_listed_and_stay_marked() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let file = docx(
        &dir.join("藏.docx"),
        "<w:p><w:r><w:t>𠮷看得见</w:t></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:t>藏起来</w:t></w:r>\
         <w:r><w:t>。</w:t></w:r>\
         <w:ins w:id=\"2\" w:author=\"乙\"><w:r><w:t>新</w:t></w:r>\
         <w:r><w:rPr><w:sz w:val=\"2\"/></w:rPr><w:t>小字</w:t></w:r></w:ins></w:p>",
    );
    let preview = open(&mut client, &file).await.unwrap();
    let ask = ReadOp::ImportIssues(ReadImport {
        import: preview.import,
        after: None,
    });
    let Ok(ReadData::ImportIssues(issues)) = client.read(ask).await else {
        panic!("应当读到要看的地方");
    };
    let hidden: Vec<_> = issues
        .items
        .iter()
        .filter_map(|one| match one.kind {
            ImportIssueKind::HiddenText { why } => Some((why, one.excerpt.as_str())),
            _ => None,
        })
        .collect();
    assert_eq!(
        hidden,
        [(HiddenWhy::Hidden, "藏起来"), (HiddenWhy::TooSmall, "小字")]
    );
    let asked = new_book(preview.import, "藏", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    client.close().await;

    let stored = Stored::read(&dir, &receipt);
    let paragraph = &stored.paragraphs[0];
    assert_eq!(paragraph.text, "𠮷看得见藏起来。");
    let anchors = paragraph.anchors().unwrap();
    let hidden = Anchored::Hidden {
        end: 8,
        why: HiddenWhy::Hidden,
    };
    assert!(
        anchors
            .iter()
            .any(|one| (one.at, &one.what) == (5, &hidden))
    );
    let from = ai7_marks::from_word(&store(&dir, receipt.book), stored.marks[0].id).unwrap();
    let small = ai7_marks::Hidden {
        start: 1,
        end: 3,
        why: HiddenWhy::TooSmall,
    };
    assert_eq!(from.hidden, [small]);
}

/// 作者只动了一个字里的一截：看不见的连接符、异体字选择符、声调、组合表情里的一个人。
/// 书库里的标记只圈整个的字，这个字里没动的几截不能跟着没了：建议都采纳，和写回 Word 以后
/// 修订全部接受，字都和原件里的一样。
#[tokio::test]
async fn a_change_inside_one_letter_keeps_the_rest_of_it() {
    let run = |text: &str| format!("<w:r><w:t>{text}</w:t></w:r>");
    let cut = |text: &str| {
        format!(
            "<w:del w:author=\"甲\" w:date=\"2026-11-02T08:09:10Z\"><w:r>\
             <w:delText>{text}</w:delText></w:r></w:del>"
        )
    };
    let add = |inner: String| {
        format!("<w:ins w:author=\"甲\" w:date=\"2026-11-02T08:09:10Z\">{inner}</w:ins>")
    };
    let small = "<w:r><w:rPr><w:sz w:val=\"2\"/></w:rPr><w:t>小字</w:t></w:r>";
    let concealed = |text: &str| format!("<w:r><w:rPr><w:vanish/></w:rPr><w:t>{text}</w:t></w:r>");
    let cases = [
        (
            run("网上抄来的字") + &cut("\u{200d}") + &run("后面有看不见的。"),
            "网上抄来的字后面有看不见的。",
        ),
        (
            run("古书里的葛") + &cut("\u{e0100}") + &run("字写法不同。"),
            "古书里的葛字写法不同。",
        ),
        (
            run("抄来的字") + &cut("\u{200c}") + &add(run("，")) + &run("后面。"),
            "抄来的字，后面。",
        ),
        (run("读作a") + &cut("\u{301}") + &run("。"), "读作a。"),
        (run("见表①") + &cut("\u{fe0f}") + &run("。"), "见表①。"),
        (
            run("一家👨\u{200d}") + &cut("👩\u{200d}") + &run("👧。"),
            "一家👨\u{200d}👧。",
        ),
        // 前面的一截换掉，后面的留着；中间加字的，两边都留着。
        (
            run("拼成") + &cut("a") + &add(run("e")) + &run("\u{325}。"),
            "拼成e\u{325}。",
        ),
        (
            run("断在字") + &add(run("，")) + &run("\u{200d}中间。"),
            "断在字，\u{200d}中间。",
        ),
        // 同一个字里动了两处。
        (
            run("他们👨")
                + &cut("\u{200d}👩")
                + &run("\u{200d}👧")
                + &cut("\u{200d}👦")
                + &run("。"),
            "他们👨\u{200d}👧。",
        ),
        // 加在看不见的几个字中间，那几个字没有动。
        (
            concealed("看不") + &add(run("新")) + &concealed("见") + &run("。"),
            "看不新见。",
        ),
        // 带进来的一截和新加的字里都有看不见的。
        (
            concealed("藏") + &cut("\u{200d}") + &add(small.into()) + &run("。"),
            "藏小字。",
        ),
    ];
    let accepted = cases.each_ref().map(|one| one.1);
    let body: String = cases.map(|one| format!("<w:p>{}</w:p>", one.0)).concat();

    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = docx(&dir.join("半个字.docx"), &body);
    let preview = open(&mut client, &path).await.unwrap();
    let asked = new_book(preview.import, "半个字", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    client.close().await;

    let stored = Stored::read(&dir, &receipt);
    assert_eq!(receipt.suggestions, accepted.len() as u32);
    assert_eq!(stored.marks.len(), accepted.len());
    let taken = stored.paragraphs.iter().map(|one| {
        let mut words: Vec<u16> = one.text.encode_utf16().collect();
        for mark in stored.marks.iter().filter(|mark| mark.paragraph == one.id) {
            let new = mark.replacement.as_ref().unwrap().encode_utf16();
            words.splice(mark.start as usize..mark.end as usize, new);
        }
        String::from_utf16(&words).unwrap()
    });
    assert_eq!(taken.collect::<Vec<_>>(), accepted);

    let built = stored.export(&dir);
    assert!(built.left_out.is_empty() && built.lost.is_empty());
    let [before, after] = [&fs::read(&path).unwrap(), &built.bytes]
        .map(|bytes| word::open("稿.docx", bytes).unwrap());
    for choice in [RevisionChoice::IntoText, RevisionChoice::AsMarks] {
        let [before, after] = [&before, &after].map(|one| {
            let mut one = one.manuscript(choice);
            let all = one.paragraphs.into_iter().map(|one| one.text);
            // 补成整个字、几处并成一条的，藏着的字也还是那几个。零宽的不是格式，从哪里起跟着文件里怎么
            // 分截走。
            one.hidden.retain(|one| one.why != HiddenWhy::ZeroWidth);
            (all.collect::<Vec<_>>(), one.hidden)
        });
        assert_eq!(before, after);
    }
    let texts = after.manuscript(RevisionChoice::IntoText).paragraphs;
    let texts: Vec<_> = texts.iter().map(|one| one.text.as_str()).collect();
    assert_eq!(texts, accepted);
    // 还是作者改的，不算到编辑头上。
    let theirs = after.manuscript(RevisionChoice::AsMarks).suggestions;
    assert!(theirs.iter().all(|one| one.author == "甲"));

    // 圈进来的一截原来看不见的，换上去还记着看不见。
    let hidden = stored.marks.iter().flat_map(|one| {
        let from = ai7_marks::from_word(&store(&dir, receipt.book), one.id).unwrap();
        from.hidden
    });
    let hidden: Vec<_> = hidden.map(|one| (one.start, one.end, one.why)).collect();
    assert_eq!(
        hidden,
        [
            (2, 3, HiddenWhy::ZeroWidth),
            (0, 1, HiddenWhy::Hidden),
            (1, 3, HiddenWhy::TooSmall)
        ]
    );
}

/// 只有自动编号、没有字的章标题：存成空字的段，章名是那个编号。编辑改的章名也存下来。
#[tokio::test]
async fn adjusted_chapters_are_what_gets_stored() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = fixture("word/chapters.docx");
    let preview = open(&mut client, &path).await.unwrap();
    let import = preview.import;
    let before = chapters(&mut client, import).await.unwrap();
    assert_eq!(before.len() as u32, preview.chapters);
    let adjust = |changes| ActOp::ImportAdjust(AdjustImport { import, changes });
    // 有一处不对，整批都不做。
    let wrong = vec![
        ImportChange::OneChapter,
        ImportChange::Open {
            paragraph: preview.paragraphs,
        },
    ];
    let error = client.act(adjust(wrong)).await.unwrap_err();
    assert_eq!(
        error.kind,
        ErrorKind::EditInvalid(EditInvalid::NoSuchParagraph)
    );
    assert_eq!(chapters(&mut client, import).await.unwrap(), before);

    let ask = ReadOp::ImportText(ReadImportText { import, skip: 0 });
    let (_, seen) = client.read_at(ask.clone()).await.unwrap();
    let changes = vec![
        ImportChange::Join {
            paragraph: before[1].paragraph,
        },
        ImportChange::Rename {
            paragraph: before[0].paragraph,
            title: "启程".into(),
        },
    ];
    let Ok(ActData::ImportAdjust(after)) = client.act(adjust(changes)).await else {
        panic!("应当改得成");
    };
    assert_eq!(after.chapters, preview.chapters - 1);
    // 页面靠版本号认出要重新取。
    let (_, now) = client.read_at(ask).await.unwrap();
    assert_ne!(seen, now);
    let shown = chapters(&mut client, import).await.unwrap();
    assert_eq!(shown[0].title, "启程");

    let asked = new_book(import, "几章", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    assert_eq!(receipt.chapters, after.chapters);
    client.close().await;
    let stored = Stored::read(&dir, &receipt);
    let body = stored
        .paragraphs
        .iter()
        .filter(|one| one.part == Part::Body);
    let opened: Vec<(u32, String)> = body
        .enumerate()
        .filter_map(|(at, one)| {
            let chapter = one.chapter.as_ref()?;
            let title = chapter.title.clone().unwrap_or_else(|| one.text.clone());
            Some((at as u32, title))
        })
        .collect();
    let shown: Vec<_> = shown
        .into_iter()
        .map(|one| (one.paragraph, one.title))
        .collect();
    assert_eq!(opened, shown);
}

/// 章标题只有自动编号：Word 里显示“第一章”，文件里一个字也没有。
#[tokio::test]
async fn a_heading_with_only_a_number_is_kept_as_an_empty_paragraph() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = dir.join("编号.docx");
    let w = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"";
    let office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let heading = "<w:p><w:pPr><w:numPr><w:ilvl w:val=\"0\"/><w:numId w:val=\"1\"/></w:numPr>\
                   <w:outlineLvl w:val=\"0\"/></w:pPr></w:p>";
    let parts = [
        (
            "word/document.xml",
            format!(
                "<w:document {w}><w:body>{heading}{}{heading}{}</w:body></w:document>",
                plain("船出了港。"),
                plain("风从东南来。")
            ),
        ),
        (
            "word/numbering.xml",
            format!(
                "<w:numbering {w}><w:abstractNum w:abstractNumId=\"0\"><w:lvl w:ilvl=\"0\">\
                 <w:start w:val=\"1\"/><w:numFmt w:val=\"chineseCounting\"/>\
                 <w:lvlText w:val=\"第%1章\"/></w:lvl></w:abstractNum>\
                 <w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num></w:numbering>"
            ),
        ),
        (
            "word/_rels/document.xml.rels",
            format!(
                "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
                 <Relationship Id=\"rId1\" Type=\"{office}/numbering\" Target=\"numbering.xml\"/>\
                 </Relationships>"
            ),
        ),
    ];
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    for (name, text) in parts {
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap();

    let preview = open(&mut client, &path).await.unwrap();
    let asked = new_book(preview.import, "编号", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    client.close().await;
    let stored = Stored::read(&dir, &receipt);
    assert_eq!(stored.body(), ["", "船出了港。", "", "风从东南来。"]);
    let titles: Vec<_> = stored
        .paragraphs
        .iter()
        .filter_map(|one| one.chapter.as_ref()?.title.as_deref())
        .collect();
    assert_eq!(titles, ["第一章", "第二章"]);
}

/// 连点两下、没等到回话再来一次、关掉再开以后又来一次：都只有一本书，说的是同一份回执。
#[tokio::test]
async fn confirming_again_never_makes_a_second_book() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = fixture("word/revised.docx");
    let preview = open(&mut client, &path).await.unwrap();
    let asked = new_book(preview.import, "连点", RevisionChoice::AsMarks);
    let op = ActOp::ImportConfirm(asked.clone());
    let (one, two) = (
        client.send_act(op.clone()).await,
        client.send_act(op.clone()).await,
    );
    let one = client.done(one).await.unwrap();
    assert_eq!(client.done(two).await.unwrap(), one);
    assert_eq!(client.act(op.clone()).await.unwrap(), one);

    // 同一份导入换一对书号再确认：那一份已经导完了。
    let other = new_book(preview.import, "连点", RevisionChoice::AsMarks);
    assert_eq!(
        confirm(&mut client, &other).await.unwrap_err().kind,
        ErrorKind::NotFound(NotFound::Import)
    );
    // 别的导入拿着用过的书号来：不收，也不动那本书。
    let preview = open(&mut client, &path).await.unwrap();
    let reused = ConfirmImport {
        import: preview.import,
        ..asked.clone()
    };
    assert!(confirm(&mut client, &reused).await.is_err());
    assert_eq!(listed(&mut client).await.len(), 1);
    client.close().await;

    let mut client = Client::open(options(&dir)).await;
    assert_eq!(client.act(op).await.unwrap(), one);
    assert_eq!(listed(&mut client).await.len(), 1);
    client.close().await;
}

/// 导进一本已经建好的空书；不是空的不收，原来的一个字也不动。
#[tokio::test]
async fn an_empty_book_takes_one_manuscript_and_no_more() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let (book, manuscript) = (BookId::random(), ManuscriptId::random());
    let info = BookInfo {
        title: "先建的书".into(),
        number: Some("甲-7".into()),
        series: None,
        volume: None,
        stage: None,
    };
    let create = ActOp::CreateBook(CreateBook {
        book,
        manuscript,
        info: info.clone(),
        people: vec![],
    });
    client.act(create).await.unwrap();
    let into = |import| ConfirmImport {
        import,
        into: ImportInto::EmptyBook { manuscript },
        revisions: RevisionChoice::AsMarks,
    };
    let path = fixture("word/revised.docx");
    let first = open(&mut client, &path).await.unwrap();
    let asked = into(first.import);
    let op = ActOp::ImportConfirm(asked.clone());
    let (one, two) = (
        client.send_act(op.clone()).await,
        client.send_act(op.clone()).await,
    );
    let one = client.done(one).await.unwrap();
    assert_eq!(client.done(two).await.unwrap(), one);
    let ActData::ImportConfirm(receipt) = one else {
        panic!("应当是回执");
    };
    assert_eq!((receipt.book, receipt.manuscript), (book, manuscript));
    let [found] = &listed(&mut client).await[..] else {
        panic!("应当只有一本书");
    };
    assert_eq!((&found.info, found.round), (&info, Some(1)));
    assert_eq!(found.paragraphs, Some(receipt.paragraphs));

    // 再来一份：说得清是书不对，不是文件不对。读好的那一份还在，可以换一本书。
    let path = docx(&dir.join("另一份.docx"), &plain("另一份稿子。"));
    let second = open(&mut client, &path).await.unwrap();
    let refused = confirm(&mut client, &into(second.import))
        .await
        .unwrap_err();
    assert_eq!(
        refused.kind,
        ErrorKind::ImportRefused(ImportRefused::BookNotEmpty)
    );
    assert!(chapters(&mut client, second.import).await.is_ok());
    let asked = new_book(second.import, "换一本", RevisionChoice::AsMarks);
    confirm(&mut client, &asked).await.unwrap();

    let rest = client.close().await;
    for area in [Area::Text, Area::Versions, Area::Marks] {
        let told = rest.iter().any(|message| {
            matches!(message, ServerMessage::Event(ServiceEvent {
                body: EventBody::DataChanged(changed), ..
            }) if (changed.book, changed.area) == (Some(book), area))
        });
        assert!(told, "这本书的 {area:?} 变了要说一声");
    }
    let stored = Stored::read(&dir, &receipt);
    assert_same_word(
        &stored.export(&dir).bytes,
        &untouched(
            fs::read(fixture("word/revised.docx")).unwrap(),
            RevisionChoice::AsMarks,
        ),
    );
}

/// 编辑自己写过字的书不是空的。
#[tokio::test]
async fn a_book_with_words_in_it_is_not_overwritten() {
    let dir = ai7_tests::new_data_dir();
    seed(&dir, &[("自拟", "秋夜")]);
    let mut client = Client::open(options(&dir)).await;
    let (book, before, _) = client.open_book("自拟").await;
    let preview = open(&mut client, &fixture("word/chapters.docx"))
        .await
        .unwrap();
    let asked = ConfirmImport {
        import: preview.import,
        into: ImportInto::EmptyBook {
            manuscript: book.manuscript,
        },
        revisions: RevisionChoice::AsMarks,
    };
    assert_eq!(
        confirm(&mut client, &asked).await.unwrap_err().kind,
        ErrorKind::ImportRefused(ImportRefused::BookNotEmpty)
    );
    let missing = ConfirmImport {
        into: ImportInto::EmptyBook {
            manuscript: ManuscriptId::random(),
        },
        ..asked
    };
    assert_eq!(
        confirm(&mut client, &missing).await.unwrap_err().kind,
        ErrorKind::NotFound(NotFound::Manuscript)
    );
    let (_, after, _) = client.open_book("自拟").await;
    assert_eq!(before.paragraphs, after.paragraphs);
    client.close().await;
    assert!(files(&dir.join("originals")).is_empty());
}

/// 换一份文件，旧的那次由服务自己清掉；放弃的也不在了。
#[tokio::test]
async fn only_the_last_opened_file_is_kept() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let gone = || Err(ErrorKind::NotFound(NotFound::Import));
    let first = open(&mut client, &fixture("word/chapters.docx"))
        .await
        .unwrap();
    let second = open(&mut client, &fixture("word/revised.docx"))
        .await
        .unwrap();
    assert_eq!(chapters(&mut client, first.import).await, gone());
    // 晚到的“放弃上一份”不碰现在这一份。
    let close = |import| ActOp::ImportClose(CloseImport { import });
    client.act(close(first.import)).await.unwrap();
    assert!(chapters(&mut client, second.import).await.is_ok());
    client.act(close(second.import)).await.unwrap();
    assert_eq!(chapters(&mut client, second.import).await, gone());
    let asked = new_book(second.import, "放弃了的", RevisionChoice::AsMarks);
    assert_eq!(
        confirm(&mut client, &asked).await.unwrap_err().kind,
        ErrorKind::NotFound(NotFound::Import)
    );
    let adjust = ActOp::ImportAdjust(AdjustImport {
        import: second.import,
        changes: vec![ImportChange::OneChapter],
    });
    assert_eq!(
        client.act(adjust).await.unwrap_err().kind,
        ErrorKind::NotFound(NotFound::Import)
    );
    assert!(listed(&mut client).await.is_empty());
    client.close().await;
    assert_nothing_left(&dir);
}

/// 读不了的各说各的原因，令牌还在；文件不见了的，请编辑重新选。
#[tokio::test]
async fn a_file_that_cannot_be_read_says_why() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    for (name, why) in [
        ("word/damaged.docx", ImportRefused::Damaged),
        ("word/encrypted.docx", ImportRefused::Encrypted),
        ("word/macro.docx", ImportRefused::HasMacros),
        ("word/expected.json", ImportRefused::NotWord),
    ] {
        let error = open(&mut client, &fixture(name)).await.unwrap_err();
        assert_eq!(error.kind, ErrorKind::ImportRefused(why), "{name}");
    }
    let moved = dir.join("挪走了.docx");
    let error = open(&mut client, &moved).await.unwrap_err();
    assert_eq!(error.kind, ErrorKind::NotFound(NotFound::File));
    // 只给系统的错误号，没有路径。
    let detail = error.detail.unwrap_or_default();
    assert!(detail.starts_with("os "), "{detail}");
    client.close().await;
}

/// 读到一半不导了：读完就丢，令牌还能再用，库里什么都没有。
#[tokio::test]
async fn an_opening_that_was_stopped_leaves_nothing() {
    let dir = ai7_tests::new_data_dir();
    let mut slow = options(&dir);
    slow.trial.slow_steps = Some(Duration::from_millis(400));
    let mut client = Client::open(slow).await;
    let file = choose(
        &mut client,
        &fixture("word/chapters.docx"),
        FileAccess::Read,
    )
    .await;
    let import = ImportId::random();
    let op = ActOp::ImportOpen(OpenImport { import, file });
    let asked = client.send_act(op.clone()).await;
    client.operation(OperationKind::ImportOpen).await;
    client.cancel(CancelTarget::Request(asked)).await;
    assert_eq!(client.done(asked).await.unwrap_err().kind, NOTHING);
    let gone = Err(ErrorKind::NotFound(NotFound::Import));
    assert_eq!(chapters(&mut client, import).await, gone);

    // 页面先说放弃、没有叫停的，读完也不留。
    let asked = client.send_act(op.clone()).await;
    client.operation(OperationKind::ImportOpen).await;
    let close = ActOp::ImportClose(CloseImport { import });
    client.act(close).await.unwrap();
    assert_eq!(client.done(asked).await.unwrap_err().kind, NOTHING);
    assert_eq!(chapters(&mut client, import).await, gone);

    assert!(client.act(op).await.is_ok());
    assert!(chapters(&mut client, import).await.is_ok());
    client.close().await;
    assert_nothing_left(&dir);
}

/// 确认时在每一步叫停：都没有半本书，再确认一次还是那本书。
#[tokio::test]
async fn stopping_at_any_step_leaves_no_half_book() {
    let dir = ai7_tests::new_data_dir();
    let mut slow = options(&dir);
    slow.trial.slow_steps = Some(Duration::from_millis(150));
    let mut client = Client::open(slow).await;
    let path = fixture("word-doc/sample.doc");
    let preview = open(&mut client, &path).await.unwrap();
    let asked = new_book(preview.import, "叫停", RevisionChoice::AsMarks);
    let op = ActOp::ImportConfirm(asked.clone());
    let mut stopped = 0;
    loop {
        let sent = client.send_act(op.clone()).await;
        let mut ended = false;
        loop {
            let now = client.operation(OperationKind::ImportConfirm).await;
            ended |= matches!(now.status(), OperationStatus::Ended { .. });
            if ended || now.progress().done > stopped {
                break;
            }
        }
        if ended {
            // 走完了全部的步子，这一次没有停。
            client.done(sent).await.unwrap();
            break;
        }
        client.cancel(CancelTarget::Request(sent)).await;
        assert_eq!(client.done(sent).await.unwrap_err().kind, NOTHING);
        client.ended(OperationKind::ImportConfirm).await;
        assert!(listed(&mut client).await.is_empty(), "第 {stopped} 步");
        assert_nothing_left(&dir);
        stopped += 1;
    }
    assert!(stopped >= 4, "应当有好几步可以停，只有 {stopped} 步");
    assert_eq!(listed(&mut client).await.len(), 1);
    client.close().await;
}

/// 在本社库上动手脚：到了那一步就写不成。
fn fail(dir: &Path, trigger: &str) -> Connection {
    let library = Connection::open(dir.join("library.sqlite")).unwrap();
    library.execute_batch(trigger).unwrap();
    library
}

/// 断在每一步之间，书目里都没有半本书；毛病去掉以后同一次确认办得成。
#[tokio::test]
async fn a_failure_between_any_two_steps_leaves_no_half_book() {
    const REFUSE: &str = "BEGIN SELECT RAISE(ABORT, 'x'); END;";
    let register = format!("CREATE TRIGGER broken BEFORE INSERT ON books {REFUSE}");
    let first = format!("CREATE TRIGGER broken BEFORE INSERT ON original_uses {REFUSE}");
    // 头一份原件登记好、放好了，第二份登记不上。
    let second = format!(
        "CREATE TRIGGER broken BEFORE INSERT ON original_uses
         WHEN (SELECT count(*) FROM original_uses) > 0 {REFUSE}"
    );
    // 什么都放好了，只差在书目里露面。
    let last = format!("CREATE TRIGGER broken BEFORE UPDATE OF state ON books {REFUSE}");
    for broken in [&register, &first, &second, &last] {
        let dir = ai7_tests::new_data_dir();
        let mut client = Client::open(options(&dir)).await;
        let path = fixture("word-doc/sample.doc");
        let preview = open(&mut client, &path).await.unwrap();
        let asked = new_book(preview.import, "断", RevisionChoice::AsMarks);
        let library = fail(&dir, broken);
        assert!(confirm(&mut client, &asked).await.is_err());
        assert!(listed(&mut client).await.is_empty());
        assert_nothing_left(&dir);
        library.execute_batch("DROP TRIGGER broken").unwrap();
        drop(library);
        confirm(&mut client, &asked).await.unwrap();
        assert_eq!(listed(&mut client).await.len(), 1);
        client.close().await;
        let mut client = Client::open(options(&dir)).await;
        assert_eq!(listed(&mut client).await.len(), 1);
        client.close().await;
    }
}

/// 文件放不下去：原件没有地方放，书库换不成正式的名字。
#[tokio::test]
async fn a_file_that_cannot_be_placed_leaves_no_half_book() {
    for place in ["originals", "books"] {
        let dir = ai7_tests::new_data_dir();
        let mut client = Client::open(options(&dir)).await;
        let path = fixture("word/chapters.docx");
        let preview = open(&mut client, &path).await.unwrap();
        let asked = new_book(preview.import, "断", RevisionChoice::AsMarks);
        // 该是文件夹的地方放着一个文件。
        fs::write(dir.join(place), "").unwrap();
        assert!(confirm(&mut client, &asked).await.is_err());
        assert!(listed(&mut client).await.is_empty());
        client.close().await;

        fs::remove_file(dir.join(place)).unwrap();
        let mut client = Client::open(options(&dir)).await;
        assert!(listed(&mut client).await.is_empty());
        client.close().await;
        assert_nothing_left(&dir);
    }
}

/// 什么都放好了，只差在书目里露面：这时断了，书目里没有它；再开起来接着办完，是完整的一本。
#[tokio::test]
async fn a_book_cut_off_before_it_shows_is_finished_on_the_next_start() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let path = fixture("word/revised.docx");
    let preview = open(&mut client, &path).await.unwrap();
    let asked = new_book(preview.import, "断", RevisionChoice::AsMarks);
    // 改的时候没有事，提交的时候才断，写没写成说不准，和正好在那里被杀一样。
    let library = fail(
        &dir,
        "CREATE TABLE there (id PRIMARY KEY);
         CREATE TABLE here (id REFERENCES there DEFERRABLE INITIALLY DEFERRED);
         CREATE TRIGGER broken AFTER UPDATE OF state ON books
         BEGIN INSERT INTO here VALUES (1); END;",
    );
    let error = confirm(&mut client, &asked).await.unwrap_err();
    assert!(
        matches!(error.kind, ErrorKind::OutcomeUnknown(_)),
        "{error:?}"
    );
    assert!(listed(&mut client).await.is_empty());
    client.close().await;
    library.execute_batch("DROP TRIGGER broken").unwrap();
    drop(library);

    let mut client = Client::open(options(&dir)).await;
    let receipt = confirm(&mut client, &asked).await.unwrap();
    let [found] = &listed(&mut client).await[..] else {
        panic!("应当只有一本书");
    };
    assert_eq!((found.id, found.round), (receipt.book, Some(1)));
    client.close().await;
    let stored = Stored::read(&dir, &receipt);
    assert_same_word(
        &stored.export(&dir).bytes,
        &untouched(fs::read(&path).unwrap(), RevisionChoice::AsMarks),
    );
}

/// 导进空书时断在书库里：这本书还是空的，再来一次就成。
#[tokio::test]
async fn an_empty_book_stays_empty_when_the_import_fails() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let (book, manuscript) = (BookId::random(), ManuscriptId::random());
    let create = ActOp::CreateBook(CreateBook {
        book,
        manuscript,
        info: BookInfo {
            title: "空的".into(),
            number: None,
            series: None,
            volume: None,
            stage: None,
        },
        people: vec![],
    });
    client.act(create).await.unwrap();
    let path = fixture("word/revised.docx");
    let preview = open(&mut client, &path).await.unwrap();
    let asked = ConfirmImport {
        import: preview.import,
        into: ImportInto::EmptyBook { manuscript },
        revisions: RevisionChoice::AsMarks,
    };
    // 段落和稿次都写了，断在最后写标记的时候。
    let store = Connection::open(dir.join("books").join(format!("{book}.sqlite"))).unwrap();
    store
        .execute_batch(
            "CREATE TRIGGER broken BEFORE INSERT ON mark_replies
             BEGIN SELECT RAISE(ABORT, 'x'); END;",
        )
        .unwrap();
    assert!(confirm(&mut client, &asked).await.is_err());
    let empty: bool = store
        .query_row(
            "SELECT NOT EXISTS (SELECT 1 FROM paragraphs) AND NOT EXISTS (SELECT 1 FROM rounds)
                    AND NOT EXISTS (SELECT 1 FROM marks)",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(empty);
    store.execute_batch("DROP TRIGGER broken").unwrap();
    drop(store);
    confirm(&mut client, &asked).await.unwrap();
    let read = ReadOp::Book(ReadBook { book });
    let Ok(ReadData::Book(found)) = client.read(read).await else {
        panic!("应当读到这本书");
    };
    assert_eq!(found.summary.round, Some(1));
    client.close().await;
}

/// 往一本书的导出账里记上带出去的批注。
fn note_exported(shelf: &Shelf, book: BookId, comments: Vec<exports::Comment>) {
    let store = shelf.book(book);
    let (manuscript, paragraph): (String, String) = store
        .read()
        .unwrap()
        .query_row("SELECT manuscript, id FROM paragraphs", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .unwrap();
    let export = exports::Export {
        id: ExportId::random(),
        manuscript: manuscript.parse().unwrap(),
        round: None,
        version: None,
        options: ExportOptions::default(),
        number: ExportId::random().to_string(),
        at: None,
    };
    let entries: Vec<_> = comments
        .into_iter()
        .map(|comment| exports::Entry {
            mark: Some(MarkId::random()),
            reply: None,
            paragraph: paragraph.parse().unwrap(),
            comment: Some(comment),
            quote: String::new(),
            before: String::new(),
            after: String::new(),
            removed: None,
            inserted: None,
        })
        .collect();
    store
        .run(move |write| exports::record(write, &export, &entries))
        .unwrap();
}

/// 本机导出去的批注再导进来：认得出来，不变成作者的；作者在下面回的话还在。
#[tokio::test]
async fn comments_exported_from_here_are_not_the_authors() {
    let dir = ai7_tests::new_data_dir();
    let books = seed(&dir, &[("自拟", "秋夜"), ("另一本", "春晨")]);
    let original = fs::read(fixture("word/chapters.docx")).unwrap();
    let mut book = Exporter::open(original, RevisionChoice::IntoText);
    let at = book
        .paragraphs
        .iter()
        .position(|one| one.level == 0 && one.text.chars().count() > 4)
        .unwrap();
    let words: String = book.paragraphs[at].text.chars().take(4).collect();
    book.comment(at, &words, "请核实");
    book.marks.last_mut().unwrap().replies.push(export::Reply {
        id: ReplyId::random(),
        author: "某作者".into(),
        body: "查过了".into(),
        at: AT,
    });
    let built = book.export(ExportOptions::default());
    let file = dir.join("导出.docx");
    fs::write(&file, &built.bytes).unwrap();

    let sent = built.ledger.iter().filter_map(|row| row.comment.as_ref());
    let sent: Vec<_> = sent
        .map(|one| exports::Comment {
            number: one.number,
            para_id: one.hex(),
            durable_id: one.hex(),
            code: one.code.clone(),
            signed_by: one.signed_by.clone(),
            signed_at: one.signed_at,
            digest: one.digest.clone(),
        })
        .collect();
    assert_eq!(sent.len(), 2);
    // 别的书也导出过一模一样的两句，编号和署名不同：先翻到它们，也还要接着找。
    let twins: Vec<_> = sent
        .iter()
        .map(|one| exports::Comment {
            number: one.number ^ 0x5555,
            para_id: format!("{:08X}", one.number ^ 0x5555),
            durable_id: format!("{:08X}", one.number ^ 0x5555),
            signed_by: "别的编辑".into(),
            ..one.clone()
        })
        .collect();
    // 那句回复不记在账里，当是作者拿到以后写的。
    let body = export::comment_digest("请核实〔1〕");
    let mine = sent.into_iter().filter(|one| one.digest == body).collect();
    {
        let held = Arc::new(DataDir::lock(&dir).unwrap());
        let shelf = Shelf::open(held, |_| Ok(()));
        note_exported(&shelf, books[0], mine);
        note_exported(&shelf, books[1], twins);
        shelf.close(|_| Ok(())).unwrap();
    }
    Connection::open(dir.join("library.sqlite"))
        .unwrap()
        .execute(
            "UPDATE books SET touched_at = touched_at + 1000 WHERE id = ?1",
            [books[1].to_string()],
        )
        .unwrap();

    let mut client = Client::open(options(&dir)).await;
    assert_eq!(listed(&mut client).await[0].id, books[1]);
    let preview = open(&mut client, &file).await.unwrap();
    assert_eq!((preview.comments, preview.own_comments), (2, 1));
    let asked = new_book(preview.import, "导回来", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    assert_eq!(receipt.comments, 2);
    client.close().await;
    let stored = Stored::read(&dir, &receipt);
    let [mark] = &stored.marks[..] else {
        panic!("应当只有一条批注");
    };
    assert_eq!(mark.source, MarkSource::Editor);
    assert!(mark.imported.is_none());
    // 末尾那个短号是写文件时加的，不是批注里的话。
    assert_eq!(mark.body.as_deref(), Some("请核实"));
    let [reply] = &mark.replies[..] else {
        panic!("回复应当还在");
    };
    assert_eq!(reply.author, "某作者");
    assert!(reply.body.starts_with("查过了"));
    // 再导出去还是一条批注一条回复，不会一份原来的、一份新的。
    let built = stored.export(&dir);
    let again = word::open("再导.docx", &built.bytes).unwrap();
    assert_eq!(again.document().comments.len(), 2);
}

/// 一本书导出过这几条批注。
fn note_sent(dir: &Path, book: BookId, ledger: Vec<word::Exported>) {
    let sent = ledger.into_iter().map(|one| exports::Comment {
        number: one.number.unwrap(),
        para_id: one.para_id.unwrap(),
        durable_id: one.durable_id.unwrap(),
        code: String::new(),
        signed_by: one.signed_by.unwrap(),
        signed_at: AT,
        digest: one.digest,
    });
    let held = Arc::new(DataDir::lock(dir).unwrap());
    let shelf = Shelf::open(held, |_| Ok(()));
    note_exported(&shelf, book, sent.collect());
    shelf.close(|_| Ok(())).unwrap();
}

/// 一时读不成（读写出错、库正忙），不能当成没有来源悄悄收下：报错，再试一次就成。别的书里都查到了的，不耽误；
/// 整本书打不开的，照旧收，查不到来源的照作者的原话。
#[tokio::test]
async fn a_failed_look_into_the_ledger_is_not_taken_for_no_source() {
    // 出错的那一本先查到、后查到都一样；别的连接正写着（读的要等）和整个独占着（连读也不让）两种占法都一样。
    for (bad, good, alone) in [(0, 1, false), (1, 0, false), (0, 1, true)] {
        let dir = ai7_tests::new_data_dir();
        look_into(&dir, bad, good, alone).await;
    }
}

/// 两本书里，`bad` 那本的账一时读不成，`good` 那本查得到。
async fn look_into(dir: &Path, bad: usize, good: usize, alone: bool) {
    let books = seed(dir, &[("自拟", "秋夜"), ("另一本", "春晨")]);
    let (bytes, ledger) = said::returned();
    let file = dir.join("收回来.docx");
    fs::write(&file, &bytes).unwrap();
    note_sent(dir, books[bad], ledger.clone());
    let mut client = Client::open(options(dir)).await;
    let busy = Busy::hold(dir, books[bad], alone);
    let error = open(&mut client, &file).await.unwrap_err();
    // 给编辑看的话是“再试一次”，不是“从备份恢复”，也不是“等的时间太长”：这一次没读成。详情里只有书的号，
    // 没有书名。
    let interrupted = ErrorKind::StorageFailed(ai7_protocol::error::StorageFailed::ReadInterrupted);
    assert_eq!(error.kind, interrupted, "{error:?}");
    assert!(error.retryable);
    let detail = error.detail.clone().unwrap_or_default();
    assert!(
        !detail.contains("自拟") && !detail.contains("另一本"),
        "{detail}"
    );
    busy.let_go();
    let preview = open(&mut client, &file).await.unwrap();
    assert_eq!((preview.comments, preview.own_comments), (3, 3));
    client.close().await;

    // 另一本书里也有同样的账，查得到。
    note_sent(dir, books[good], ledger);
    let mut client = Client::open(options(dir)).await;
    let busy = Busy::hold(dir, books[bad], alone);
    let preview = open(&mut client, &file).await.unwrap();
    assert_eq!((preview.comments, preview.own_comments), (3, 3));
    busy.let_go();
    client.close().await;

    // 两本都打不开。
    for book in books {
        let path = dir.join("books").join(format!("{book}.sqlite"));
        fs::write(path, "坏了".repeat(4096)).unwrap();
    }
    let mut client = Client::open(options(dir)).await;
    let preview = open(&mut client, &file).await.unwrap();
    assert_eq!((preview.comments, preview.own_comments), (3, 0));
    client.close().await;
}

/// 读不出来的导出记录跟着打开的那一份预览说给编辑：两本书各坏了几行都算上，同一行不重复；至多列二百条，实际
/// 几条照实说；位置读不出来的那一条没有“第几条”。调过章节以后重算的那一份里还在。收稿以后不写进新书的库里，
/// 回执里也没有：单独带走这本书的人看不到别的书名。
#[tokio::test]
async fn unread_export_rows_stay_with_the_preview_they_were_found_for() {
    for count in [UNREAD_SOURCES_SHOWN - 1, UNREAD_SOURCES_SHOWN] {
        let dir = ai7_tests::new_data_dir();
        let books = seed(&dir, &[("自拟", "秋夜"), ("另一本", "春晨")]);
        let word = "<w:p><w:r><w:t>海上有灯塔</w:t></w:r></w:p>";
        let original = docx(&dir.join("原稿.docx"), word);
        let mut book = Exporter::open(fs::read(original).unwrap(), RevisionChoice::AsMarks);
        // 末尾带号、哪本账里都查不到的一条：每本书的账都得翻到底。
        book.comment(0, "灯塔", "自己记的〔7〕");
        let built = book.export(ExportOptions::default());
        let file = dir.join("收回来.docx");
        fs::write(&file, &built.bytes).unwrap();
        // 头一本书里坏 `count` 行，第二本书里坏一行，连第几条也读不出来。
        let row = |nth: usize| word::Exported {
            number: Some(nth as u32 + 100),
            para_id: Some(format!("{nth:08X}")),
            durable_id: Some(format!("{nth:08X}")),
            signed_by: Some("编辑".into()),
            digest: vec![nth as u8, (nth >> 8) as u8],
        };
        note_sent(&dir, books[0], (0..count).map(row).collect());
        note_sent(&dir, books[1], vec![row(999)]);
        let held = Arc::new(DataDir::lock(&dir).unwrap());
        let shelf = Shelf::open(held, |_| Ok(()));
        for (book, spoil) in [
            (books[0], "UPDATE export_entries SET paragraph = '坏了'"),
            // 位置成了负数，读不成“第几条”。
            (
                books[1],
                "UPDATE export_entries SET paragraph = '坏了', place = -5",
            ),
        ] {
            shelf
                .book(book)
                .run(move |write| {
                    write
                        .execute("DROP TRIGGER export_entries_keep", [])
                        .unwrap();
                    assert!(write.execute(spoil, []).unwrap() > 0);
                    Ok(())
                })
                .unwrap();
        }
        shelf.close(|_| Ok(())).unwrap();
        drop(shelf);

        let mut client = Client::open(options(&dir)).await;
        let preview = open(&mut client, &file).await.unwrap();
        assert_eq!((preview.comments, preview.own_comments), (1, 0));
        let unread = preview
            .unread_sources
            .clone()
            .expect("坏了的行没有告诉编辑");
        assert_eq!(unread.total as usize, count + 1);
        assert_eq!(unread.first.len(), (count + 1).min(UNREAD_SOURCES_SHOWN));
        // 头一本书的各行：第几条照原来的位置数，从 1 起，不重复。
        let first: Vec<_> = unread
            .first
            .iter()
            .filter(|one| one.book == books[0])
            .collect();
        let places: Vec<_> = first.iter().map(|one| one.entry).collect();
        let wanted: Vec<_> = (1..=first.len() as u32).map(Some).collect();
        assert_eq!(places, wanted);
        assert!(
            first
                .iter()
                .all(|one| one.title == "自拟" && one.why == UnreadSourceWhy::Entry)
        );
        // 第二本书的那一行：列得下的一定在，位置读不出来。
        let other: Vec<_> = unread
            .first
            .iter()
            .filter(|one| one.book == books[1])
            .collect();
        assert_eq!(first.len() + other.len(), unread.first.len());
        assert!(other.len() == 1 || count + 1 > UNREAD_SOURCES_SHOWN && other.is_empty());
        for one in other {
            assert_eq!((&*one.title, one.entry), ("另一本", None));
        }
        // 调过章节，重算的那一份里还在。
        let import = preview.import;
        let adjust = ActOp::ImportAdjust(AdjustImport {
            import,
            changes: vec![ImportChange::OneChapter],
        });
        let Ok(ActData::ImportAdjust(after)) = client.act(adjust).await else {
            panic!("应当改得成");
        };
        assert_eq!(after.unread_sources, Some(unread));
        // 收下以后：新书的库里、回执里都没有别的书名。
        let asked = new_book(import, "收回来", RevisionChoice::AsMarks);
        let receipt = confirm(&mut client, &asked).await.unwrap();
        client.close().await;
        let said = serde_json::to_string(&receipt).unwrap();
        assert!(!said.contains("自拟") && !said.contains("另一本"), "{said}");
        let ImportInto::NewBook { book, .. } = asked.into else {
            panic!("应当是新书");
        };
        for name in ["sqlite", "sqlite-wal"] {
            let path = dir.join("books").join(format!("{book}.{name}"));
            let stored = fs::read(path).unwrap_or_default();
            for title in ["自拟", "另一本"] {
                let found = stored
                    .windows(title.len())
                    .any(|one| one == title.as_bytes());
                assert!(!found, "新书的库里写着别的书名“{title}”");
            }
        }
    }
}

/// 一本书正被别的连接占着写，一时打不开、读不成：是真的忙，Windows 和 Mac 上都一样。放开就好了。
/// 已经打开的书造不出这种忙（库用的是预写日志，读的不等写的；独占的锁又拿不到），所以趁服务还没有打开它的时候占。
struct Busy {
    writer: Connection,
}

impl Busy {
    /// `alone`：整个独占着，别的连接连读也不行；不然只是占着写。
    fn hold(dir: &Path, book: BookId, alone: bool) -> Self {
        let path = dir.join("books").join(format!("{book}.sqlite"));
        let writer = Connection::open(path).unwrap();
        let begin = match alone {
            true => "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE",
            false => "BEGIN IMMEDIATE",
        };
        writer.execute_batch(begin).unwrap();
        Self { writer }
    }

    fn let_go(self) {
        self.writer.execute_batch("ROLLBACK").unwrap();
    }
}

/// 导入时加的说明，编辑也写得出一样的话。
const NOTE: &str = "作者把这一段和下一段合并了。";

/// 同一本书里两条一样的话，先一条是作者改稿的说明，后一条是编辑写的；另有一条作者自己写的，末尾碰巧带号，
/// 哪本账里都没有。先一条的账或者标记坏了：只有它查不到归属，后一条照样认回编辑，带号的那条也不挡着收稿。
#[tokio::test]
async fn one_broken_row_does_not_take_the_rest_of_the_book_with_it() {
    let editor = MarkSource::Editor;
    for broken in ["", "账", "账的编号", "标记", "标记的来源"] {
        let dir = ai7_tests::new_data_dir();
        let books = seed(&dir, &[("自拟", "秋夜")]);
        let word = ["海上有灯塔", "潮水退了", "天快亮了"]
            .map(|one| format!("<w:p><w:r><w:t>{one}</w:t></w:r></w:p>"));
        let original = docx(&dir.join("原稿.docx"), &word.concat());
        let mut book = Exporter::open(fs::read(original).unwrap(), RevisionChoice::AsMarks);
        book.comment(0, "灯塔", NOTE);
        book.comment(1, "潮水", NOTE);
        book.comment(2, "天", "自己记的〔7〕");
        let built = book.export(ExportOptions::default());
        let file = dir.join("收回来.docx");
        fs::write(&file, &built.bytes).unwrap();
        let sent = built.ledger.iter().filter_map(|row| row.comment.as_ref());
        let sent: Vec<_> = sent.collect();
        let name = sent[0].signed_by.clone();
        let author = MarkSource::Author { name };
        let known = [&sent[0], &sent[1]].map(|one| word::Exported {
            number: Some(one.number),
            para_id: Some(one.hex()),
            durable_id: Some(one.hex()),
            signed_by: Some(one.signed_by.clone()),
            digest: one.digest.clone(),
        });
        note_sent(&dir, books[0], known.to_vec());

        let held = Arc::new(DataDir::lock(&dir).unwrap());
        let shelf = Shelf::open(held, |_| Ok(()));
        let numbers = [sent[0].number, sent[1].number];
        let sources = [&author, &editor].map(|one| serde_json::to_string(one).unwrap());
        shelf
            .book(books[0])
            .run(move |write| {
                for (number, source) in numbers.iter().zip(&sources) {
                    let put = "INSERT INTO marks (id, manuscript, kind, paragraph, range_start, range_end, quote, body, source)
                               SELECT e.mark, p.manuscript, 'comment', p.id, 0, 0, '', '', ?2
                               FROM export_entries AS e, paragraphs AS p WHERE e.comment_number = ?1";
                    assert_eq!(write.execute(put, params![number, source]).unwrap(), 1);
                }
                let free = "DROP TRIGGER export_entries_keep";
                write.execute(free, []).unwrap();
                let mark = "(SELECT mark FROM export_entries WHERE comment_number = ?1)";
                let spoil = match broken {
                    "账" => "UPDATE export_entries SET paragraph = '坏了' WHERE comment_number = ?1".into(),
                    "账的编号" => "UPDATE export_entries SET para_id = NULL WHERE comment_number = ?1".into(),
                    "标记" => format!("UPDATE marks SET format = 9999 WHERE id = {mark}"),
                    "标记的来源" => format!("UPDATE marks SET source = '坏了' WHERE id = {mark}"),
                    _ => return Ok(()),
                };
                assert_eq!(write.execute(&spoil, [numbers[0]]).unwrap(), 1);
                Ok(())
            })
            .unwrap();
        shelf.close(|_| Ok(())).unwrap();
        drop(shelf);

        let mut client = Client::open(options(&dir)).await;
        let preview = open(&mut client, &file).await.unwrap();
        let lost = broken.starts_with("账");
        let own = if lost { 1 } else { 2 };
        assert_eq!(
            (preview.comments, preview.own_comments),
            (3, own),
            "{broken}"
        );
        // 读不出来的那一行告诉编辑：哪本书、哪一次导出的第几条、是账坏还是标记坏。旁边好的一行不算，没有坏的就没有
        // 这一项。
        match (broken, &preview.unread_sources) {
            ("", unread) => assert_eq!(*unread, None),
            (_, Some(unread)) => {
                assert_eq!((unread.total, unread.first.len()), (1, 1), "{broken}");
                let one = &unread.first[0];
                let why = match lost {
                    true => UnreadSourceWhy::Entry,
                    false => UnreadSourceWhy::Mark,
                };
                assert_eq!(
                    (one.book, &*one.title, one.entry, one.why),
                    (books[0], "自拟", Some(1), why),
                    "{broken}"
                );
                assert!(one.number.is_some(), "{broken}");
            }
            (_, None) => panic!("{broken}：坏了的那一行没有告诉编辑"),
        }
        let asked = new_book(preview.import, "收回来", RevisionChoice::AsMarks);
        let receipt = confirm(&mut client, &asked).await.unwrap();
        client.close().await;
        let stored = Stored::read(&dir, &receipt);
        let found = stored
            .marks
            .iter()
            .map(|one| (one.body.clone().unwrap(), &one.source));
        // 账里查不到的照作者的原话收，末尾的号也留着。
        let first = if lost {
            format!("{NOTE}〔1〕")
        } else {
            NOTE.into()
        };
        let wanted = [
            (first, &author),
            (NOTE.into(), &editor),
            ("自己记的〔7〕〔3〕".into(), &author),
        ];
        assert_eq!(found.collect::<Vec<_>>(), wanted, "{broken}");
    }
}

/// 同一份收回来的稿子收进两本书：批注和回复各编各的号，不会撞；从哪一本导出去，都还认得哪几个字原来藏着，
/// 改写过的整条藏着。
#[tokio::test]
async fn one_file_taken_in_twice_keeps_its_hidden_words_in_both_books() {
    let dir = ai7_tests::new_data_dir();
    let books = seed(&dir, &[("自拟", "秋夜")]);
    let (bytes, ledger) = said::returned();
    let file = dir.join("收回来.docx");
    fs::write(&file, &bytes).unwrap();
    note_sent(&dir, books[0], ledger);

    let mut client = Client::open(options(&dir)).await;
    let mut taken = Vec::new();
    for title in ["头一本", "第二本"] {
        let preview = open(&mut client, &file).await.unwrap();
        assert_eq!((preview.comments, preview.own_comments), (3, 3));
        let asked = new_book(preview.import, title, RevisionChoice::AsMarks);
        taken.push(confirm(&mut client, &asked).await.unwrap());
    }
    client.close().await;

    let mut ids = Vec::new();
    for receipt in &taken {
        let mut stored = Stored::read(&dir, receipt);
        assert!(stored.marks[0].imported.is_none());
        ids.push(stored.marks[0].id.to_string());
        ids.extend(stored.marks[0].replies.iter().map(|one| one.id.to_string()));
        assert_eq!(said::heard(&stored.export(&dir).bytes), said::RETURNED);
        stored.marks[0].body = Some("密语".into());
        let now = said::heard(&stored.export(&dir).bytes);
        assert_eq!(now, ["[密][语]", said::RETURNED[1], said::RETURNED[2]]);
    }
    assert_eq!(ids.len(), 6);
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 6);
}

/// 一台上收的稿子，合并到还没有收稿的另一台：批注和回复的号都不变，还认得哪几个字原来藏着。
#[tokio::test]
async fn a_manuscript_merged_into_another_library_keeps_its_hidden_words() {
    let dir = ai7_tests::new_data_dir();
    let books = seed(&dir, &[("自拟", "秋夜")]);
    let (bytes, ledger) = said::returned();
    let file = dir.join("收回来.docx");
    fs::write(&file, &bytes).unwrap();
    note_sent(&dir, books[0], ledger);
    let manuscript = ManuscriptId::random();
    let create = ActOp::CreateBook(CreateBook {
        book: BookId::random(),
        manuscript,
        info: BookInfo {
            title: "先建的书".into(),
            number: None,
            series: None,
            volume: None,
            stage: None,
        },
        people: vec![],
    });
    let package = ai7_tests::new_data_dir().join("整库.zip");
    let mut client = Client::open(options(&dir)).await;
    client.act(create).await.unwrap();
    back_up(&mut client, &package).await;
    client.close().await;

    let (mut here, mut there) = (Machine::empty(), Machine::empty());
    for one in [&mut here, &mut there] {
        one.restore(&package, BackupScope::Library).unwrap();
        one.close();
    }
    let mut client = Client::open(options(&there.dir)).await;
    let preview = open(&mut client, &file).await.unwrap();
    let asked = ConfirmImport {
        import: preview.import,
        into: ImportInto::EmptyBook { manuscript },
        revisions: RevisionChoice::AsMarks,
    };
    let receipt = confirm(&mut client, &asked).await.unwrap();
    client.close().await;
    let ids = |dir: &Path| {
        let mark = Stored::read(dir, &receipt).marks.remove(0);
        let replies: Vec<ReplyId> = mark.replies.iter().map(|one| one.id).collect();
        (mark.id, replies)
    };
    let before = ids(&there.dir);

    here.start();
    there.start();
    here.merge(&there.backup(Scope::Library), None);
    here.close();
    there.close();
    assert_eq!(ids(&here.dir), before);
    let mut stored = Stored::read(&here.dir, &receipt);
    assert_eq!(said::heard(&stored.export(&here.dir).bytes), said::RETURNED);
    stored.marks[0].body = Some("密语".into());
    let now = said::heard(&stored.export(&here.dir).bytes);
    assert_eq!(now, ["[密][语]", said::RETURNED[1], said::RETURNED[2]]);
}

/// 一段字也没有的文件也导得进来。
#[tokio::test]
async fn an_empty_document_goes_in() {
    let dir = ai7_tests::new_data_dir();
    let mut client = Client::open(options(&dir)).await;
    let preview = open(&mut client, &docx(&dir.join("空.docx"), ""))
        .await
        .unwrap();
    assert_eq!((preview.chapters, preview.paragraphs), (0, 0));
    let asked = new_book(preview.import, "空", RevisionChoice::AsMarks);
    let receipt = confirm(&mut client, &asked).await.unwrap();
    assert_eq!((receipt.paragraphs, receipt.characters), (0, 0));
    assert_eq!(listed(&mut client).await.len(), 1);
    assert!(status(&mut client).await.operations.len() >= 2);
    client.close().await;
}
