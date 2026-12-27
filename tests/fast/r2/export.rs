//! 导出 Word：先看带不出去的，再写文件、记账。

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

use ai7_docx::{
    export::{ExportOptions, Reply, build},
    import::RevisionChoice::{self, AsMarks, IntoText},
};
use ai7_manuscript::exports::Entry;
use ai7_protocol::{
    error::{
        BlockedAt, Cancelled, ErrorKind, ExportFailed, NotFound, ServiceError, StorageFailed,
        WriteIdReused,
    },
    ids::{
        BookId, BundleId, ExportId, ImportId, IntentId, ManuscriptId, MarkId, ReplyId, VersionId,
        WriteId,
    },
    message::{Area, CancelTarget, EventBody, FileAccess, ServerMessage},
    operation::OperationKind,
    ops::{
        ActData, ActOp, WriteOp,
        export::{
            ExportPreview, ExportWord, ExportedWord, LeftOutMark, LeftOutWhy, LostComment,
            PreviewExport,
        },
        import::{self, ConfirmImport, HiddenWhy, ImportInto, OpenImport},
        manuscript::{Anchor, Anchored, CommitEdit, EditChange, TextChange},
        marks::{MarkFilter, MarkKind, MarkState},
    },
};

use super::support::{Client, choose, options};
use crate::word_export::{
    AT, Book,
    library::{Library, stock, stock_with},
    make::{docx, para, plain, run},
    reader::{self, View},
    sample,
};

const BODY: &str = "word/document.xml";

/// 东八区，和 [`Book`] 自己做的时候一样。
const OFFSET: i32 = 28_800;

const DATE: &str = "w:date=\"2026-01-01T00:00:00Z\"";

/// 三段：头一段有作者的批注，第二段有作者加的字，第三段空着给编辑批。
fn source(choice: RevisionChoice) -> Book {
    let body = [
        para(&format!(
            "<w:commentRangeStart w:id=\"1\"/>{}<w:commentRangeEnd w:id=\"1\"/>\
             <w:r><w:commentReference w:id=\"1\"/></w:r>{}",
            run("灯塔"),
            run("很高。")
        )),
        para(&format!(
            "{}<w:ins w:id=\"3\" w:author=\"甲\" {DATE}>{}</w:ins>",
            run("潮水来了，"),
            run("又退了。")
        )),
        plain("岸上有人点灯。"),
        plain("末段。"),
    ];
    let comment = format!(
        "<w:comment w:id=\"1\" w:author=\"甲\" {DATE}>{}</w:comment>",
        plain("多高？")
    );
    Book::open(docx(&body.concat(), &[("comments", &comment)]), choice)
}

/// 编辑审到一半的样子：改过字，批注下面有回复，有处置过的建议、备注，和一条没有认准位置的。
fn edited() -> Book {
    let mut book = source(AsMarks);
    book.replace(0, "很高", "极高");
    book.suggest(1, "潮水", "海水").body = Some("和后文统一。".into());
    let comment = book.comment(2, "点灯", "几点？");
    comment.replies = vec![reply("乙", "天黑以后。", 5), reply("甲", "写明白些。", 6)];
    book.suggest(2, "岸上", "堤上").state = MarkState::Rejected;
    book.mark(MarkKind::Note, 3, "末").body = Some("自己看的。".into());
    book.comment(3, "段", "没处挂。").placed = false;
    book
}

/// 标记排成库里交出来的先后。导出号算上先后，直接做的那一份也要这样排。
fn in_order(mut book: Book) -> Book {
    let place = |mark: &ai7_docx::export::Mark| {
        let at = book
            .paragraphs
            .iter()
            .position(|one| one.id == mark.paragraph);
        (at, mark.start, mark.id.to_string())
    };
    let mut marks = book.marks.clone();
    marks.sort_by_key(place);
    book.marks = marks;
    book
}

fn reply(author: &str, body: &str, after: i64) -> Reply {
    Reply {
        author: author.into(),
        body: body.into(),
        at: AT + after,
    }
}

async fn preview(
    client: &mut Client,
    library: &Library,
    version: Option<VersionId>,
    options: ExportOptions,
) -> Result<ExportPreview, ServiceError> {
    let ask = ActOp::ExportPreview(PreviewExport {
        manuscript: library.manuscript,
        version,
        options,
    });
    match client.act(ask).await? {
        ActData::ExportPreview(found) => Ok(found),
        other => panic!("{other:?}"),
    }
}

/// 编辑看过的那一份：哪一次导出、哪一版、带什么、号是多少。
#[derive(Clone)]
struct Seen {
    export: ExportId,
    version: Option<VersionId>,
    options: ExportOptions,
    number: String,
}

impl Seen {
    fn of(preview: &ExportPreview, options: ExportOptions) -> Self {
        Self {
            export: ExportId::random(),
            version: None,
            options,
            number: preview.number.clone(),
        }
    }
}

/// 选好 `to`，叫服务导出。
async fn ask(client: &mut Client, library: &Library, seen: &Seen, to: &Path) -> ActOp {
    ActOp::ExportWord(ExportWord {
        export: seen.export,
        manuscript: library.manuscript,
        version: seen.version,
        to: choose(client, to, FileAccess::Write).await,
        options: seen.options,
        seen: seen.number.clone(),
        utc_offset: OFFSET,
    })
}

fn written(done: Result<ActData, ServiceError>) -> Result<ExportedWord, ServiceError> {
    match done? {
        ActData::ExportWord(done) => Ok(done),
        other => panic!("{other:?}"),
    }
}

async fn word(
    client: &mut Client,
    library: &Library,
    seen: &Seen,
    to: &Path,
) -> Result<ExportedWord, ServiceError> {
    let ask = ask(client, library, seen, to).await;
    written(client.act(ask).await)
}

/// 看一眼，照看到的导出到 `to`。
async fn export(
    client: &mut Client,
    library: &Library,
    options: ExportOptions,
    to: &Path,
) -> (Seen, ExportedWord) {
    let found = preview(client, library, None, options).await.unwrap();
    let seen = Seen::of(&found, options);
    let done = word(client, library, &seen, to).await.unwrap();
    (seen, done)
}

fn refusal<T>(done: Result<T, ServiceError>) -> ErrorKind {
    match done {
        Err(error) => error.kind,
        Ok(_) => panic!("应当拒绝"),
    }
}

fn failed(why: ExportFailed) -> ErrorKind {
    ErrorKind::ExportFailed(why)
}

/// 选来存文件的文件夹里现在有什么。临时文件没收拾干净的也看得见。
fn files(library: &Library) -> Vec<String> {
    let all = fs::read_dir(&library.out).unwrap();
    let mut all: Vec<_> = all
        .map(|one| one.unwrap().file_name().into_string().unwrap())
        .collect();
    all.sort();
    all
}

fn texts(file: &Path, view: View) -> Vec<String> {
    reader::read(&fs::read(file).unwrap(), BODY, view)
}

#[tokio::test]
async fn only_a_place_chosen_for_writing_is_written() {
    let word = |to| {
        ActOp::ExportWord(ExportWord {
            export: ExportId::random(),
            manuscript: ManuscriptId::random(),
            version: None,
            to,
            options: ExportOptions::default(),
            seen: String::new(),
            utc_offset: 0,
        })
    };
    super::support::only_a_chosen_file(FileAccess::Write, word).await;
}

/// 标着隐藏的字，导出时照原件写回，一个字节也不多动；导出号认得出标没标、为什么标。
#[test]
fn hidden_words_go_back_as_they_were() {
    let original = sample("tests/fixtures09/word/chapters.docx");
    let mut book = Book::open(original, IntoText);
    let plain = book.export(ExportOptions::CLEAN);
    let at = book
        .paragraphs
        .iter()
        .position(|one| ai7_text::utf16_len(&one.text) > 4)
        .unwrap();
    let mut numbers = vec![plain.number.clone()];
    let kept = book.paragraphs[at].anchors.clone();
    for (end, why) in [
        (2, HiddenWhy::Hidden),
        (3, HiddenWhy::Hidden),
        (3, HiddenWhy::SameColour),
        (3, HiddenWhy::TooSmall),
        (3, HiddenWhy::ZeroWidth),
    ] {
        let what = Anchored::Hidden { end, why };
        book.paragraphs[at].anchors = kept.clone();
        book.paragraphs[at]
            .anchors
            .insert(0, Anchor { at: 0, what });
        let marked = book.export(ExportOptions::CLEAN);
        assert!(marked.bytes == plain.bytes, "{why:?}");
        numbers.push(marked.number);
    }
    let all = numbers.len();
    numbers.sort();
    numbers.dedup();
    assert_eq!(numbers.len(), all);
}

/// 直接照稿件做出来的那一份是准的：服务从库里取出来再做，一条标记、一句回复也不能少，也不能走样。
#[tokio::test]
async fn what_the_editor_saw_is_what_is_written() {
    let book = in_order(edited());
    let library = stock(&book);
    let to = library.out.join("第一稿 审.docx");
    let both = ExportOptions {
        notes: true,
        ..ExportOptions::default()
    };
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, &library, None, both).await.unwrap();
    let expected = book.export(both);
    assert_eq!(found.number, expected.number);
    assert_eq!((found.suggestions, found.notes), (expected.suggestions, 1));
    assert_eq!(found.comments + found.notes, expected.comments);
    assert_eq!((found.edits, found.unplaced), (expected.edits, 1));
    assert!(found.items.is_empty() && found.lost.is_empty());
    let unplaced = book.marks.iter().find(|one| !one.placed).unwrap();
    let left: Vec<_> = found
        .left_out
        .iter()
        .map(|one| (one.mark, one.why))
        .collect();
    assert_eq!(left, [(unplaced.id, LeftOutWhy::NoPlace)]);
    assert_eq!(found.left_out[0].paragraph, unplaced.paragraph);
    // 只看一眼，什么也没有留下。
    client.close().await;
    assert!(files(&library).is_empty());
    assert_eq!(library.counts(), (0, 1));

    let mut client = Client::open(options(&library.dir)).await;
    let seen = Seen::of(&found, both);
    let done = word(&mut client, &library, &seen, &to).await.unwrap();
    assert_eq!((done.export, &done.number), (seen.export, &found.number));
    assert_eq!(
        (done.suggestions, done.comments, done.edits),
        (expected.suggestions, expected.comments, expected.edits)
    );
    client.close().await;
    let (kept, rows) = library.record(seen.export).unwrap();
    let at = kept.at.unwrap();
    let whole = build(&book.request(both, at), &|| false).unwrap();
    assert!(fs::read(&to).unwrap() == whole.bytes);
    assert_eq!(files(&library), ["第一稿 审.docx"]);
    assert_eq!(
        (kept.round, &kept.number),
        (Some(library.round), &found.number)
    );
    assert_eq!(kept.options, both);
    // 收稿以后没有改过字，收稿时存的那一版就是导出的，不另存。
    assert_eq!(kept.version, Some(library.received));
    assert_eq!(library.counts(), (1, 1));
    assert_eq!(rows.len(), whole.ledger.len());
    for (row, whole) in rows.iter().zip(&whole.ledger) {
        assert_eq!(
            (row.mark, row.paragraph),
            (Some(whole.mark), whole.paragraph)
        );
        assert_eq!((&row.quote, &row.removed), (&whole.quote, &whole.removed));
        let numbers = (
            row.comment.as_ref().map(|one| one.number),
            row.comment.as_ref().map(|one| &one.digest),
        );
        let comment = whole.comment.as_ref();
        let expected = (
            comment.map(|one| one.number),
            comment.map(|one| &one.digest),
        );
        assert_eq!(numbers, expected);
    }
}

/// 注号、图、表格、作者的批注和修订，进过一趟书库，导出来还是直接做的那个样子。
#[tokio::test]
async fn real_files_come_back_through_the_library_the_same() {
    let any = ExportOptions::default();
    for name in ["chapters", "revised", "point-comment", "embedded-object"] {
        for choice in [AsMarks, IntoText] {
            let original = sample(&format!("tests/fixtures09/word/{name}.docx"));
            let book = in_order(Book::open(original, choice));
            let library = stock(&book);
            let to = library.out.join("稿.docx");
            let mut client = Client::open(options(&library.dir)).await;
            let (seen, _) = export(&mut client, &library, any, &to).await;
            client.close().await;
            let at = library.record(seen.export).unwrap().0.at.unwrap();
            let whole = build(&book.request(any, at), &|| false).unwrap();
            assert_eq!(seen.number, whole.number, "{name} {choice:?}");
            assert!(fs::read(&to).unwrap() == whole.bytes, "{name} {choice:?}");
        }
    }
}

/// 库里这条标记下面的回复，照先后。
fn reply_ids(library: &Library, mark: MarkId) -> Vec<ReplyId> {
    library.within(|store| {
        let reader = store.read().unwrap();
        let page = ai7_marks::replies(&reader, mark, None).unwrap();
        page.items
            .iter()
            .map(|one| one.id.parse().unwrap())
            .collect()
    })
}

fn replies_of(rows: &[Entry], mark: MarkId) -> Vec<Option<ReplyId>> {
    let mine = rows
        .iter()
        .filter(|one| one.mark == Some(mark) && one.comment.is_some());
    mine.map(|one| one.reply).collect()
}

/// 账上每一行说得出是哪一条回复：换行、制表、尖括号、拆开写的字母、一模一样的两句，都不能认混。
#[tokio::test]
async fn every_reply_in_the_ledger_is_the_right_one() {
    let mut book = source(AsMarks);
    let own = book.comment(2, "点灯", "几点？");
    let odd = [
        "两行\n第二行",
        "旧式换行\r\n第二行",
        "隔着\t制表",
        "拆开的 e\u{301}",
        "<w:p> & \"引号\"",
        "一样的",
        "一样的",
        "",
    ];
    own.replies = odd.iter().map(|body| reply("乙", body, 9)).collect();
    let own = own.id;
    // 作者自带的批注，编辑新回了两句。
    let theirs = book
        .marks
        .iter_mut()
        .find(|one| one.kind == MarkKind::Comment);
    let theirs = theirs.unwrap();
    theirs.replies = vec![reply("乙", "三丈。", 1), reply("乙", "三丈。", 1)];
    let theirs = theirs.id;
    // 跨两段的一条批注，回复记在头一部分下面。
    let group = BundleId::random();
    for (at, words) in [(2, "岸上"), (3, "末段")] {
        let part = book.comment(at, words, "这两段并起来？");
        part.group = Some(group);
    }
    let head = book.marks.len() - 2;
    book.marks[head].replies = vec![reply("乙", "并。", 2)];
    let (head, tail) = (book.marks[head].id, book.marks[head + 1].id);

    let library = stock(&book);
    let to = library.out.join("稿.docx");
    let mut client = Client::open(options(&library.dir)).await;
    let (seen, _) = export(&mut client, &library, ExportOptions::default(), &to).await;
    client.close().await;

    let (_, rows) = library.record(seen.export).unwrap();
    let ids = |mark| reply_ids(&library, mark).into_iter().map(Some);
    let mut whole = vec![None];
    whole.extend(ids(own));
    assert_eq!(replies_of(&rows, own), whole);
    assert_eq!(replies_of(&rows, theirs), ids(theirs).collect::<Vec<_>>());
    let mut both = replies_of(&rows, head);
    both.extend(replies_of(&rows, tail));
    both.retain(Option::is_some);
    assert_eq!(both, ids(head).collect::<Vec<_>>());
}

/// 导出过一次的书，和导出以前抄下来的那个书库。
struct Exported {
    before: Library,
    after: Library,
    seen: Seen,
    to: PathBuf,
}

async fn exported() -> Exported {
    let after = stock(&edited());
    let before = after.copy();
    let to = after.out.join("稿.docx");
    let mut client = Client::open(options(&after.dir)).await;
    let (seen, _) = export(&mut client, &after, ExportOptions::default(), &to).await;
    client.close().await;
    Exported {
        before,
        after,
        seen,
        to,
    }
}

/// 文件换好了名、账还没有记就断了：编辑重选同一个地方，用原来的号再来，只补账。
#[tokio::test]
async fn a_file_without_its_ledger_gets_the_ledger_and_is_not_written_again() {
    let done = exported().await;
    let bytes = fs::read(&done.to).unwrap();
    let modified = done.to.metadata().unwrap().modified().unwrap();
    let library = &done.before;
    assert!(library.record(done.seen.export).is_none());
    // 隔得久一点再来，免得两回正好在同一秒，看不出认的是不是上面写的时间。
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let mut client = Client::open(options(&library.dir)).await;
    word(&mut client, library, &done.seen, &done.to)
        .await
        .unwrap();
    client.close().await;
    assert!(fs::read(&done.to).unwrap() == bytes);
    assert_eq!(done.to.metadata().unwrap().modified().unwrap(), modified);
    assert_eq!(files(library), ["稿.docx"]);
    let (first, rows) = done.after.record(done.seen.export).unwrap();
    let (kept, again) = library.record(done.seen.export).unwrap();
    // 账上的时间是文件上写着的那一刻，不是补账的时候。
    assert_eq!((kept.at, &kept.number), (first.at, &first.number));
    assert_eq!(again, rows);
    assert_eq!(library.counts(), (1, 1));
}

/// 账记好了，答复没有送到：再来一次什么也不多写。换了一个地方、那里没有文件的，重新写出来。
#[tokio::test]
async fn the_same_export_again_is_one_ledger_and_never_a_missing_file() {
    let Exported {
        after: library,
        seen,
        to,
        ..
    } = exported().await;
    let first = library.record(seen.export);
    let modified = to.metadata().unwrap().modified().unwrap();
    let other = library.out.join("换个地方.docx");
    let mut client = Client::open(options(&library.dir)).await;
    word(&mut client, &library, &seen, &to).await.unwrap();
    assert_eq!(to.metadata().unwrap().modified().unwrap(), modified);
    word(&mut client, &library, &seen, &other).await.unwrap();
    assert_eq!(texts(&other, View::Accept), texts(&to, View::Accept));

    // 同一个号，说的却是另一份：不写，也不改账。
    let clean = preview(&mut client, &library, None, ExportOptions::CLEAN).await;
    let mixed = Seen {
        export: seen.export,
        ..Seen::of(&clean.unwrap(), ExportOptions::CLEAN)
    };
    let third = library.out.join("第三处.docx");
    let error = refusal(word(&mut client, &library, &mixed, &third).await);
    assert_eq!(
        error,
        ErrorKind::WriteIdReused(WriteIdReused::DifferentParams)
    );
    client.close().await;
    assert_eq!(files(&library), ["换个地方.docx", "稿.docx"]);
    assert_eq!(library.record(seen.export), first);
    assert_eq!(library.counts(), (1, 1));
}

/// 看过以后又改了一笔：不写文件，不记账，请编辑重看。
#[tokio::test]
async fn an_edit_since_the_preview_stops_the_export() {
    let library = stock(&edited());
    let to = library.out.join("稿.docx");
    let clean = ExportOptions::CLEAN;
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, &library, None, clean).await.unwrap();
    client.edit(library.title, "夜里").await;
    let seen = Seen::of(&found, clean);
    let error = refusal(word(&mut client, &library, &seen, &to).await);
    assert_eq!(error, failed(ExportFailed::Changed));
    assert!(files(&library).is_empty());
    // 重看一遍就能导，带出去的是改过的字。
    let (seen, _) = export(&mut client, &library, clean, &to).await;
    let heard = client.close().await;
    let text = ["夜里灯塔极高。", "潮水来了，", "岸上有人点灯。", "末段。"];
    assert_eq!(texts(&to, View::Accept), text);
    // 导出的那些字留成了一版，账上说得出是哪一版，版本列表也知道要重读。
    let (kept, _) = library.record(seen.export).unwrap();
    assert!(kept.version.is_some_and(|one| one != library.received));
    assert_eq!(library.counts(), (1, 2));
    let versions = heard.iter().filter(|message| {
        matches!(message, ServerMessage::Event(event) if matches!(&event.body,
            EventBody::DataChanged(changed) if changed.area == Area::Versions))
    });
    assert_eq!(versions.count(), 1);
}

/// 段落读好了、标记还没有读，编辑正好改了一笔：重读一遍，不拿改之前的字配改之后的标记。
#[tokio::test]
async fn an_edit_halfway_through_the_reading_is_read_again() {
    let library = stock(&edited());
    let any = ExportOptions::default();
    let mut slow = options(&library.dir);
    slow.trial.slow_steps = Some(Duration::from_millis(1500));
    let mut client = Client::open(slow).await;
    let whole = preview(&mut client, &library, None, any).await.unwrap();
    client.ended(OperationKind::ExportPreview).await;
    let ask = ActOp::ExportPreview(PreviewExport {
        manuscript: library.manuscript,
        version: None,
        options: any,
    });
    // 改哪里先想好，那边停下来的时候只剩这一笔要写。
    let (_, page, base) = client.open_book(library.title).await;
    let edit = WriteOp::CommitEdit(CommitEdit {
        manuscript: library.manuscript,
        base,
        intent: IntentId::random(),
        changes: vec![EditChange::Text(TextChange {
            paragraph: page.paragraphs[0].id,
            start: 0,
            end: 0,
            text: "夜里".into(),
            before_anchors: false,
        })],
    });
    let id = client.send_act(ask).await;
    client.operation(OperationKind::ExportPreview).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    client.write(WriteId::random(), edit).await.unwrap();
    let ActData::ExportPreview(found) = client.done(id).await.unwrap() else {
        panic!("不是预览");
    };
    let after = preview(&mut client, &library, None, any).await.unwrap();
    client.close().await;
    assert_ne!(whole.number, after.number);
    // 机器太忙、这一笔来晚了的，读到的整个是改之前的，也对。
    assert!(found == after || found == whole, "{found:?}");
}

/// 真的导入一遍再导出：格子里作者只动了半个字的几处，确认导入时补成了整个字；一个字也没有的脚注，
/// 导入没有记。都不能挡住整本，注号也还在。
#[tokio::test]
async fn what_the_import_changed_or_skipped_does_not_stop_a_table() {
    let ins = |id: u32, text: &str| {
        let run = run(text);
        format!("<w:ins w:id=\"{id}\" w:author=\"甲\" {DATE}>{run}</w:ins>")
    };
    let del = |id: u32, text: &str| {
        let run = format!("<w:r><w:delText>{text}</w:delText></w:r>");
        format!("<w:del w:id=\"{id}\" w:author=\"甲\" {DATE}>{run}</w:del>")
    };
    let note = "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
    let cells = [
        run("留👨\u{200d}") + &ins(1, "👩\u{200d}") + &run("👧行。"),
        run("拼成a") + &del(2, "\u{325}") + &run("。") + note,
        run("他们👨") + &del(3, "\u{200d}👩") + &run("\u{200d}👧") + &del(4, "\u{200d}👦"),
    ];
    let cells = cells.map(|one| format!("<w:tc><w:tcPr/>{}</w:tc>", para(&one)));
    let table = format!(
        "<w:tbl><w:tblPr/><w:tblGrid/><w:tr>{}</w:tr></w:tbl>",
        cells.concat()
    );
    let blank = "<w:footnote w:id=\"2\"><w:p><w:r><w:footnoteRef/></w:r></w:p></w:footnote>";
    let body = plain("首段。") + &table + &plain("末段。");
    let original = docx(&body, &[("footnotes", blank)]);

    let (dir, out) = (ai7_tests::new_data_dir(), ai7_tests::new_data_dir());
    let from = out.join("原稿.docx");
    fs::write(&from, &original).unwrap();
    let mut client = Client::open(options(&dir)).await;
    let import = ImportId::random();
    let file = choose(&mut client, &from, FileAccess::Read).await;
    let open = ActOp::ImportOpen(OpenImport { import, file });
    client.act(open).await.unwrap();
    let title = "半个字";
    let confirm = ActOp::ImportConfirm(ConfirmImport {
        import,
        into: ImportInto::NewBook {
            book: BookId::random(),
            manuscript: ManuscriptId::random(),
            title: title.into(),
        },
        revisions: import::RevisionChoice::AsMarks,
    });
    let ActData::ImportConfirm(receipt) = client.act(confirm).await.unwrap() else {
        panic!("应当是回执");
    };
    client.close().await;
    assert_eq!(receipt.suggestions, 3);
    let library = Library {
        dir,
        out,
        manuscript: receipt.manuscript,
        book: receipt.book,
        round: receipt.round,
        received: VersionId::random(),
        title,
    };
    let marks = library.within(|store| {
        let (all, any) = (MarkFilter::default(), &mut store.read().unwrap());
        let filter = ai7_marks::Filter::Matching(&all);
        ai7_marks::page(any, receipt.manuscript, filter, None).unwrap()
    });
    // 采纳以后认不认得出，`word_export::stuck` 里照这几条试过；补法变了，那边要跟着改。
    let marks = marks.0.items.iter();
    let mut marks: Vec<_> = marks
        .map(|one| (&*one.quote, one.replacement.as_deref().unwrap()))
        .collect();
    marks.sort();
    let mut expected = [
        ("👨\u{200d}👧", "👨\u{200d}👩\u{200d}👧"),
        ("a\u{325}", "a"),
        ("👨\u{200d}👩\u{200d}👧\u{200d}👦", "👨\u{200d}👧"),
    ];
    expected.sort();
    assert_eq!(marks, expected);
    let mut client = Client::open(options(&library.dir)).await;
    let to = library.out.join("稿.docx");
    export(&mut client, &library, ExportOptions::default(), &to).await;
    client.close().await;
    let accepted = [
        "首段。",
        "留👨\u{200d}👩\u{200d}👧行。",
        "拼成a。[2]",
        "他们👨\u{200d}👧",
        "末段。",
    ];
    assert_eq!(
        reader::laid(&fs::read(&to).unwrap(), View::Accept),
        accepted
    );
    assert_eq!(
        reader::laid(&fs::read(&to).unwrap(), View::Reject),
        reader::laid(&original, View::Reject)
    );
}

/// 没有原件、旧版带来的、原件丢了的，各说各的，不猜，也不说成内部错误。
#[tokio::test]
async fn a_book_that_cannot_go_back_to_its_original_says_why() {
    let book = edited();
    let any = ExportOptions::default();
    let mut cases = vec![
        (
            stock_with(&book, None, |round| round.info.source = None),
            ExportFailed::NoOriginal,
        ),
        // 没有记过修订是怎么读的。
        (
            stock_with(&book, None, |round| {
                round.info.source.as_mut().unwrap().detail.clear();
            }),
            ExportFailed::OldReading,
        ),
        // 别的一版读法读出来的。
        (
            stock_with(&book, None, |round| {
                round.info.source.as_mut().unwrap().parser = None;
            }),
            ExportFailed::OldReading,
        ),
        // 旧版把文本框也当成段。
        (
            stock_with(&book, None, |round| {
                round.origins.last_mut().unwrap().part = "textbox:2".into();
            }),
            ExportFailed::OldReading,
        ),
    ];
    let gone = stock(&book);
    fs::remove_dir_all(gone.dir.join("originals")).unwrap();
    cases.push((gone, ExportFailed::OriginalMissing));
    for (library, why) in cases {
        let mut client = Client::open(options(&library.dir)).await;
        let error = refusal(preview(&mut client, &library, None, any).await);
        assert_eq!(error, failed(why.clone()));
        let seen = Seen {
            export: ExportId::random(),
            version: None,
            options: any,
            number: String::new(),
        };
        let to = library.out.join("稿.docx");
        let error = refusal(word(&mut client, &library, &seen, &to).await);
        assert_eq!(error, failed(why));
        client.close().await;
        assert!(files(&library).is_empty());
        assert_eq!(library.counts().0, 0);
    }
}

/// 从来没有收过稿的书也一样，说的是没有原件。
#[tokio::test]
async fn a_book_typed_in_has_no_original() {
    let dir = ai7_tests::new_data_dir();
    super::support::seed(&dir, &[("自己打的", "头一段。")]);
    let mut client = Client::open(options(&dir)).await;
    let (book, ..) = client.open_book("自己打的").await;
    let ask = PreviewExport {
        manuscript: book.manuscript,
        version: None,
        options: ExportOptions::default(),
    };
    let error = refusal(client.act(ActOp::ExportPreview(ask)).await);
    client.close().await;
    assert_eq!(error, failed(ExportFailed::NoOriginal));
}

/// 导出旧的一版：字是那一版的，标记照那一版的字重算；说不清在哪里的列出来，不硬挂。
#[tokio::test]
async fn an_old_version_goes_out_as_it_was() {
    let mut book = source(AsMarks);
    let kept = book.comment(0, "很高", "多少米？").id;
    let library = stock(&book);
    let old = library.save_version("初读");
    let any = ExportOptions::default();
    let to = library.out.join("旧.docx");

    let mut client = Client::open(options(&library.dir)).await;
    client.edit(library.title, "夜里").await;
    client.close().await;
    // 后来新加的字上批了一条，那一版里没有这几个字。
    let first = book.paragraphs[0].id;
    let late = library.comment(first, 0..2, "何时？");

    let mut client = Client::open(options(&library.dir)).await;
    let missing = Some(VersionId::random());
    let error = refusal(preview(&mut client, &library, missing, any).await);
    assert_eq!(error, ErrorKind::NotFound(NotFound::Version));

    let found = preview(&mut client, &library, Some(old), any)
        .await
        .unwrap();
    let left: Vec<_> = found
        .left_out
        .iter()
        .map(|one| (one.mark, one.why))
        .collect();
    assert_eq!(left, [(late, LeftOutWhy::NoPlace)]);
    assert_eq!((found.unplaced, &*found.left_out[0].quote), (1, "夜里"));
    let seen = Seen {
        version: Some(old),
        ..Seen::of(&found, any)
    };
    word(&mut client, &library, &seen, &to).await.unwrap();
    client.close().await;
    let text = [
        "灯塔很高。",
        "潮水来了，又退了。",
        "岸上有人点灯。",
        "末段。",
    ];
    assert_eq!(texts(&to, View::Accept), text);
    // 批注还圈着原来那几个字，没有跟着现在的位置往后挪两个字。
    let (record, rows) = library.record(seen.export).unwrap();
    let row = rows.iter().find(|one| one.mark == Some(kept)).unwrap();
    assert_eq!(
        (&*row.quote, &*row.before, &*row.after),
        ("很高", "灯塔", "。")
    );
    let laid = reader::laid(&fs::read(&to).unwrap(), View::Accept);
    let id = row.comment.as_ref().unwrap().number;
    assert!(laid[0].contains(&format!("‹{id}很高{id}›")), "{}", laid[0]);
    // 导的就是存着的那一版，不另存一版。
    assert_eq!(record.version, Some(old));
    assert_eq!(library.counts(), (1, 2));
}

/// 看一眼旧的一版，照看到的导出。
async fn export_old(
    library: &Library,
    version: VersionId,
    name: &str,
) -> (ExportPreview, ExportedWord, PathBuf) {
    let any = ExportOptions::default();
    let to = library.out.join(name);
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, library, Some(version), any).await;
    let found = found.unwrap();
    let seen = Seen {
        version: Some(version),
        ..Seen::of(&found, any)
    };
    let done = word(&mut client, library, &seen, &to).await.unwrap();
    client.close().await;
    (found, done, to)
}

fn ids(found: &ExportPreview) -> Vec<(MarkId, LeftOutWhy)> {
    let all = found.left_out.iter();
    all.map(|one| (one.mark, one.why)).collect()
}

/// 存版以后才接受的，那一版里还是原来的字：照旧作为修订带出去，作者的修订还是他自己的那一处。
/// 拒绝了的不再带。
#[tokio::test]
async fn what_was_accepted_later_is_still_a_suggestion_in_an_old_version() {
    let ins = |id: u32, author: &str, words: &str| {
        let run = run(words);
        format!("<w:ins w:id=\"{id}\" w:author=\"{author}\" {DATE}>{run}</w:ins>")
    };
    let del = format!(
        "<w:del w:id=\"9\" w:author=\"甲\" {DATE}><w:r><w:delText>非常</w:delText></w:r></w:del>"
    );
    let body = [
        para(&format!("{}{del}{}", run("灯塔"), run("高。"))),
        para(&format!(
            "{}{}",
            run("潮水来了，"),
            ins(3, "甲", "又退了。")
        )),
        // 两个人挨着加的字。
        para(&format!(
            "{}{}{}",
            run("雾很大，"),
            ins(4, "甲", "看不清。"),
            ins(5, "乙", "什么也没有。")
        )),
        plain("岸上有人点灯，轻轻的笑，慢慢的走。"),
    ];
    let mut book = Book::open(docx(&body.concat(), &[]), AsMarks);
    book.suggest(3, "岸上", "堤岸上");
    book.suggest(3, "点灯", "");
    book.suggest(3, "的笑", "地笑");
    book.suggest(3, "的走", "地走");
    let own: Vec<_> = book.marks.iter().map(|one| one.id).collect();
    let refused = book.suggest(3, "有人", "没人").id;
    let third = book.paragraphs[3].id;
    let library = stock(&book);
    let old = library.save_version("初读");
    let (_, first, before) = export_old(&library, old, "接受以前.docx").await;
    assert_eq!(first.suggestions, 9);

    // 从后往前接受，前面的字数后来又变了，记着的位置都不准了。
    for one in own.iter().rev() {
        library.decide(*one, MarkState::Accepted);
    }
    library.decide(refused, MarkState::Rejected);
    // 紧挨着的字编辑又改过。
    library.retype(book.paragraphs[1].id, "了，又", "了、又");
    library.retype(third, "堤岸上", "那天夜里，堤岸上");

    let (found, done, after) = export_old(&library, old, "接受以后.docx").await;
    assert_eq!(ids(&found), []);
    assert!(found.lost.is_empty());
    assert_eq!((found.suggestions, done.suggestions), (8, 8));
    let mut accepted = texts(&before, View::Accept);
    accepted[3] = accepted[3].replace("没人", "有人");
    assert_eq!(texts(&after, View::Accept), accepted);
    assert_eq!(
        accepted,
        [
            "灯塔高。",
            "潮水来了，又退了。",
            "雾很大，看不清。什么也没有。",
            "堤岸上有人，轻轻地笑，慢慢地走。"
        ]
    );
    assert_eq!(texts(&after, View::Reject), texts(&before, View::Reject));
    // 作者的几处修订，署名和时间一个字也没有动。
    let theirs = |file: &Path| {
        let body = reader::unzip(&fs::read(file).unwrap()).remove(BODY);
        let xml = String::from_utf8(body.unwrap()).unwrap();
        let marks = xml.split('<').filter(|one| {
            let revision = one.starts_with("w:ins ") || one.starts_with("w:del ");
            revision && (one.contains("甲") || one.contains("乙"))
        });
        marks.map(str::to_owned).collect::<Vec<_>>()
    };
    assert_eq!(theirs(&after).len(), 4);
    assert_eq!(theirs(&after), theirs(&before));
}

/// 接受以后存的一版，后来又恢复到接受以前，建议都转回了待处置。导出那一版时字已经改过了，再写一遍就重了：
/// 不写，列出来。
#[tokio::test]
async fn words_already_changed_in_an_old_version_are_not_written_twice() {
    let mut book = source(AsMarks);
    book.suggest(2, "岸上", "堤岸上");
    book.suggest(3, "末", "最末");
    book.insert(4, "远处有人点灯。");
    book.suggest(4, "", "——远远地");
    book.insert(5, "船上有人灯。");
    book.suggest(5, "灯", "点灯");
    book.insert(6, "他笑了，哈哈。");
    book.suggest(6, "哈哈", "哈哈哈");
    let of = |kind| {
        let mine = book.marks.iter().filter(move |one| one.kind == kind);
        mine.map(|one| one.id).collect::<Vec<_>>()
    };
    let all = of(MarkKind::Suggestion);
    assert_eq!(all.len(), 6);
    let library = stock(&book);
    for one in &all {
        library.decide(*one, MarkState::Accepted);
    }
    let changed = library.save_version("都接受了");
    let expected = [
        "灯塔很高。",
        "潮水来了，又退了。",
        "堤岸上有人点灯。",
        "最末段。",
        "——远远地远处有人点灯。",
        "船上有人点灯。",
        "他笑了，哈哈哈。",
    ];
    // 还接受着的时候导，和那一版一样，没有什么要说的。
    let (found, _, to) = export_old(&library, changed, "恢复以前.docx").await;
    assert_eq!((ids(&found), found.suggestions), (vec![], 0));
    assert_eq!(texts(&to, View::Accept), expected);

    library.restore(library.received);
    let (found, done, to) = export_old(&library, changed, "恢复以后.docx").await;
    assert_eq!(texts(&to, View::Accept), expected);
    assert_eq!((done.suggestions, found.unplaced), (0, 6));
    let mut left = ids(&found);
    left.sort_by_key(|one| one.0);
    let mut all: Vec<_> = all.iter().map(|one| (*one, LeftOutWhy::NoPlace)).collect();
    all.sort_by_key(|one| one.0);
    assert_eq!(left, all);
}

/// 接受以后编辑又把那几个字改了样：在那一版里认得出原处的照样带，认不出的列出来，不能一声不吭。
#[tokio::test]
async fn an_accepted_suggestion_that_cannot_be_found_is_listed() {
    let mut book = source(AsMarks);
    let theirs = book
        .marks
        .iter()
        .find(|one| one.kind == MarkKind::Suggestion);
    let theirs = theirs.unwrap().id;
    let own = book.suggest(2, "点灯", "点着灯").id;
    let library = stock(&book);
    for one in [theirs, own] {
        library.decide(one, MarkState::Accepted);
    }
    library.retype(book.paragraphs[1].id, "又退了", "不久退去");
    library.retype(book.paragraphs[2].id, "点着灯", "举着火");
    let (found, done, to) = export_old(&library, library.received, "收稿.docx").await;
    assert_eq!(ids(&found), [(theirs, LeftOutWhy::NoPlace)]);
    assert_eq!(done.suggestions, 1);
    assert_eq!(texts(&to, View::Accept)[2], "岸上有人点着灯。");
}

/// 选的时候已经有的，编辑在对话框里答应过，盖掉。做的这一会儿里才冒出来的没有问过，不碰，
/// 再试一次也还是没有问过。
#[tokio::test]
async fn only_what_was_there_when_chosen_is_replaced() {
    let library = stock(&edited());
    let clean = ExportOptions::CLEAN;
    let to = library.out.join("稿.docx");
    fs::write(&to, "上个月的稿子").unwrap();
    let mut slow = options(&library.dir);
    slow.trial.slow_steps = Some(Duration::from_millis(1500));
    let mut client = Client::open(slow).await;
    let (seen, _) = export(&mut client, &library, clean, &to).await;
    assert!(texts(&to, View::Accept)[0].starts_with("灯塔极高"));

    let late = library.out.join("别人刚放的.docx");
    let seen = Seen {
        export: ExportId::random(),
        ..seen
    };
    // 前两件事的通知先收掉，下面等的才是这一件。
    client.ended(OperationKind::ExportPreview).await;
    client.ended(OperationKind::ExportWord).await;
    let ask = ask(&mut client, &library, &seen, &late).await;
    let again = ask.clone();
    let id = client.send_act(ask).await;
    client.operation(OperationKind::ExportWord).await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    fs::write(&late, "别人的稿子").unwrap();
    let error = refusal(client.done(id).await);
    assert_eq!(error, failed(ExportFailed::CannotWrite));
    // 没办成的令牌还能用，页面上的“再试一次”拿的就是它。
    let error = refusal(client.act(again).await);
    client.close().await;
    assert_eq!(error, failed(ExportFailed::CannotWrite));
    assert_eq!(fs::read(&late).unwrap(), "别人的稿子".as_bytes());
    assert!(library.record(seen.export).is_none());
    assert_eq!(files(&library), ["别人刚放的.docx", "稿.docx"]);
}

/// 文件写好了、账没有记上，再试一次拿的还是原来的令牌。没有人动过的只补账；编辑已经打开改过的不盖，
/// 哪怕选的时候答应过：答应盖掉的是原来那一份，不是这一份。
#[tokio::test]
async fn a_file_changed_since_the_ledger_failed_is_not_replaced() {
    let library = stock(&edited());
    let any = ExportOptions::default();
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, &library, None, any).await.unwrap();
    let places = ["没动过.docx", "改过.docx", "原来就有.docx"];
    let places = places.map(|name| library.out.join(name));
    fs::write(&places[2], "上个月的稿子").unwrap();
    let mut asks = Vec::new();
    for to in &places {
        let seen = Seen::of(&found, any);
        let ask = ask(&mut client, &library, &seen, to).await;
        asks.push((seen.export, ask));
    }
    let database = rusqlite::Connection::open(library.database()).unwrap();
    let refuse =
        "CREATE TRIGGER no_room BEFORE INSERT ON exports BEGIN SELECT RAISE(ABORT, ''); END";
    database.execute_batch(refuse).unwrap();
    for (_, ask) in &asks {
        let error = refusal(client.act(ask.clone()).await);
        let failed = matches!(
            error,
            ErrorKind::StorageFailed(StorageFailed::NothingWritten)
        );
        assert!(failed, "{error:?}");
    }
    database.execute_batch("DROP TRIGGER no_room").unwrap();
    drop(database);
    let modified = places[0].metadata().unwrap().modified().unwrap();
    let mut changed = Vec::new();
    for to in &places[1..] {
        let mut bytes = fs::read(to).unwrap();
        assert!(bytes.starts_with(b"PK"));
        bytes.extend_from_slice(b"Word");
        fs::write(to, &bytes).unwrap();
        changed.push(bytes);
    }
    let mut done = Vec::new();
    for (_, ask) in &asks {
        done.push(written(client.act(ask.clone()).await).map_err(|error| error.kind));
    }
    client.close().await;
    assert!(done[0].is_ok());
    assert_eq!(places[0].metadata().unwrap().modified().unwrap(), modified);
    for (at, bytes) in changed.iter().enumerate() {
        assert_eq!(done[at + 1], Err(failed(ExportFailed::CannotWrite)));
        assert!(fs::read(&places[at + 1]).unwrap() == *bytes);
    }
    let kept = asks.iter().map(|one| library.record(one.0).is_some());
    assert_eq!(kept.collect::<Vec<_>>(), [true, false, false]);
}

/// 中途停下：没有文件，没有账，选好的地方还能接着用。
#[tokio::test]
async fn a_cancelled_export_leaves_nothing_and_can_be_done_again() {
    let library = stock(&edited());
    let any = ExportOptions::default();
    let to = library.out.join("稿.docx");
    let mut slow = options(&library.dir);
    slow.trial.slow_steps = Some(Duration::from_millis(300));
    let mut client = Client::open(slow).await;
    let found = preview(&mut client, &library, None, any).await.unwrap();
    let seen = Seen::of(&found, any);
    let ask = ask(&mut client, &library, &seen, &to).await;
    let id = client.send_act(ask.clone()).await;
    client.operation(OperationKind::ExportWord).await;
    client.cancel(CancelTarget::Request(id)).await;
    let error = refusal(client.done(id).await);
    assert_eq!(error, ErrorKind::Cancelled(Cancelled::NothingWritten));
    assert!(files(&library).is_empty());
    written(client.act(ask).await).unwrap();
    client.close().await;
    assert_eq!(files(&library), ["稿.docx"]);
    assert_eq!(library.counts(), (1, 1));
}

/// 导不出去的说得清是哪一段、哪一条标记，不留文件，也不留账。
#[tokio::test]
async fn a_refusal_points_at_the_paragraph_or_the_mark() {
    let mut marked = edited();
    let bad = marked.comment(2, "有人", "看不见的\u{b}控制符").id;
    let mut typed = edited();
    typed.replace(2, "点灯", "点\u{b}灯");
    let paragraph = |book: &Book, at: usize| Some(book.paragraphs[at].id);
    let cases = [
        (
            ExportFailed::MarkCharacter(BlockedAt {
                paragraph: paragraph(&marked, 2),
                mark: Some(bad),
            }),
            marked,
        ),
        (
            ExportFailed::Character(BlockedAt {
                paragraph: paragraph(&typed, 2),
                mark: None,
            }),
            typed,
        ),
    ];
    for (why, book) in cases {
        let library = stock(&book);
        let any = ExportOptions::default();
        let mut client = Client::open(options(&library.dir)).await;
        let found = client.act(ActOp::ExportPreview(PreviewExport {
            manuscript: library.manuscript,
            version: None,
            options: any,
        }));
        assert_eq!(refusal(found.await), failed(why.clone()));
        let seen = Seen {
            export: ExportId::random(),
            version: None,
            options: any,
            number: String::new(),
        };
        let to = library.out.join("稿.docx");
        assert_eq!(
            refusal(word(&mut client, &library, &seen, &to).await),
            failed(why)
        );
        client.close().await;
        assert!(files(&library).is_empty());
        assert_eq!(library.counts(), (0, 1));
    }
}

/// 选的地方写不进去：账上什么也没有，换个地方还能导。
#[tokio::test]
async fn what_could_not_be_written_is_not_in_the_ledger() {
    let library = stock(&edited());
    let any = ExportOptions::default();
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, &library, None, any).await.unwrap();
    let seen = Seen::of(&found, any);
    let nowhere = library.out.join("没有这个文件夹").join("稿.docx");
    let error = refusal(word(&mut client, &library, &seen, &nowhere).await);
    assert!(matches!(error, ErrorKind::ExportFailed(_)), "{error:?}");
    client.close().await;
    assert_eq!(library.counts(), (0, 1));
    let mut client = Client::open(options(&library.dir)).await;
    let to = library.out.join("稿.docx");
    word(&mut client, &library, &seen, &to).await.unwrap();
    client.close().await;
    assert_eq!(library.counts(), (1, 1));
}

/// 旧版 .doc 照转换出来的那一份导；转换时丢下的先列给编辑看。
#[tokio::test]
async fn an_old_word_file_says_what_the_conversion_dropped() {
    let doc = sample("tests/fixtures09/word-doc/sample.doc");
    let book = in_order(Book::open(doc.clone(), AsMarks));
    let library = stock_with(&book, Some(&doc), |_| {});
    let to = library.out.join("稿.docx");
    let any = ExportOptions::default();
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, &library, None, any).await.unwrap();
    assert_eq!(found.number, book.export(any).number);
    assert!(!found.items.is_empty());
    let seen = Seen::of(&found, any);
    word(&mut client, &library, &seen, &to).await.unwrap();
    client.close().await;
    reader::sound(&fs::read(&to).unwrap());
    // 本来就是 .docx 的，我们不动的东西原样都在，没有要列的。
    let plain = stock(&Book::open(
        sample("tests/fixtures09/word/revised.docx"),
        AsMarks,
    ));
    let mut client = Client::open(options(&plain.dir)).await;
    let found = preview(&mut client, &plain, None, any).await.unwrap();
    client.close().await;
    assert!(found.items.is_empty());
}

/// 一次预览要装进一条消息里，最多 8 MB。一条带不出去的标记最多占多少，两万条都带不出去也装得下。
#[tokio::test]
async fn a_preview_with_many_marks_left_out_fits_in_one_message() {
    const MANY: usize = 2_000;
    let mut book = source(AsMarks);
    for _ in 0..MANY {
        book.comment(2, "点灯", "几点？").placed = false;
    }
    let library = stock(&book);
    let mut client = Client::open(options(&library.dir)).await;
    let before = client.heard.len();
    let any = ExportOptions::default();
    let found = preview(&mut client, &library, None, any).await.unwrap();
    let size = client.heard.len() - before;
    client.close().await;
    assert_eq!((found.left_out.len(), found.unplaced), (MANY, MANY as u32));
    // 原文只给开头，再长也是这么多。
    let quote = |one: &LeftOutMark| one.quote.chars().count();
    assert!(found.left_out.iter().all(|one| quote(one) == 40));
    let limit = ai7_protocol::frame::MAX_FRAME_BYTES as usize;
    assert!(size / MANY * 20_000 < limit, "{MANY} 条占 {size} 字节");
}

/// 跟着字没有了的批注，写得再长，一次预览也装得下；平常长短的一字不少。
#[tokio::test]
async fn a_preview_with_long_comments_lost_fits_in_one_message() {
    const MANY: usize = 12;
    let (mut words, mut comments) = (String::new(), String::new());
    for id in 1..=MANY {
        words += &format!(
            "<w:commentRangeStart w:id=\"{id}\"/>{}<w:commentRangeEnd w:id=\"{id}\"/>\
             <w:r><w:commentReference w:id=\"{id}\"/></w:r>",
            run("灯")
        );
        let body = match id {
            1 => "够短的。".repeat(200),
            _ => "很长".repeat(150_000),
        };
        let body = plain(&body);
        comments += &format!("<w:comment w:id=\"{id}\" w:author=\"甲\" {DATE}>{body}</w:comment>");
    }
    let body = para(&(words + &run("塔很高。")));
    let mut book = Book::open(docx(&body, &[("comments", &comments)]), IntoText);
    book.replace(0, &"灯".repeat(MANY), "");
    let library = stock(&book);
    let mut client = Client::open(options(&library.dir)).await;
    let before = client.heard.len();
    let any = ExportOptions {
        show_edits: false,
        ..ExportOptions::default()
    };
    let found = preview(&mut client, &library, None, any).await.unwrap();
    let size = client.heard.len() - before;
    client.close().await;
    assert!(size < ai7_protocol::frame::MAX_FRAME_BYTES as usize / 2);
    assert_eq!(found.lost.len(), MANY);
    assert_eq!(found.lost[0].body, "够短的。".repeat(200));
    for one in &found.lost[1..] {
        assert!(one.body.starts_with("很长很长") && one.body.ends_with("长……"));
    }
}

const LOG_DIR: &str = "AI7_EXPORT_LOG";

/// 稿件、批注、署名里都有这几个字，程序自己的话里一个也没有。
const SECRET: &str = "鼋鼍亳麴黥";

/// 子进程：把会说出原文的几种导出各做一遍。平时什么也不做。
#[tokio::test]
async fn child() {
    if env::var_os(LOG_DIR).is_none() {
        return;
    }
    let body = [
        para(&format!(
            "<w:commentRangeStart w:id=\"1\"/>{}<w:commentRangeEnd w:id=\"1\"/>\
             <w:r><w:commentReference w:id=\"1\"/></w:r>{}",
            run("鼋鼍"),
            run("亳麴。")
        )),
        plain("黥鼋鼍。"),
    ];
    let comment = format!(
        "<w:comment w:id=\"1\" w:author=\"麴\" {DATE}>{}</w:comment>",
        plain("亳黥？")
    );
    let docx = docx(&body.concat(), &[("comments", &comment)]);
    // 作者的批注圈着的字删光了，批注跟着没有了，只能把原文说给编辑听。
    let mut book = Book::open(docx, IntoText);
    book.replace(0, "鼋鼍", "");
    book.comment(1, "黥", "鼍亳").placed = false;
    let any = ExportOptions {
        show_edits: false,
        ..ExportOptions::default()
    };
    let library = stock(&book);
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, &library, None, any).await.unwrap();
    let lost = LostComment {
        author: "麴".into(),
        body: "亳黥？".into(),
    };
    assert_eq!(found.lost, [lost]);
    assert!(found.left_out[0].quote.starts_with("早先的字"));
    let to = library.out.join("鼋鼍.docx");
    let mut seen = Seen::of(&found, any);
    word(&mut client, &library, &seen, &to).await.unwrap();
    // 各种没有做成的。
    (seen.export, seen.number) = (ExportId::random(), "鼋鼍".into());
    word(&mut client, &library, &seen, &to).await.unwrap_err();
    client.close().await;
    book.replace(1, "鼋", "鼋\u{b}");
    let library = stock(&book);
    let mut client = Client::open(options(&library.dir)).await;
    preview(&mut client, &library, None, any).await.unwrap_err();
    client.close().await;
    // 照原件的读法对不上时，说得最细。
    let other = stock_with(&book, None, |round| {
        round.origins[0].starts_at = 1;
    });
    let mut client = Client::open(options(&other.dir)).await;
    preview(&mut client, &other, None, any).await.unwrap_err();
    client.close().await;
}

#[test]
fn nothing_of_the_manuscript_is_in_the_log() {
    let (_, module) = module_path!().split_once("::").unwrap();
    let mut command = Command::new(env::current_exe().unwrap());
    command
        .args([&format!("{module}::child"), "--exact", "--nocapture"])
        .env(LOG_DIR, "1")
        .stdin(Stdio::null());
    let ran = command.output().unwrap();
    let log = String::from_utf8(ran.stderr).unwrap();
    assert!(ran.status.success(), "{log}");
    // 日志确实收到了，成的和没成的都有。
    assert_eq!(log.matches("长操作 export.word").count(), 2, "{log}");
    assert_eq!(log.matches("长操作 export.preview").count(), 3, "{log}");
    assert!(log.contains("ExportFailed("), "{log}");
    assert!(!log.contains(|one| SECRET.contains(one)), "{log}");
    assert!(!log.contains("早先"), "{log}");
}
