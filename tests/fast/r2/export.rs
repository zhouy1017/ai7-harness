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
    model::PARSER,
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
        import::{self, ConfirmImport, HiddenWhy, ImportInto, ImportReceipt, OpenImport},
        manuscript::{Anchor, Anchored, CommitEdit, EditChange, TextChange},
        marks::{MarkChange, MarkKind, MarkSource, MarkState, NewMark},
    },
    position::Position,
};

use super::support::{Client, choose, options};
use crate::word_export::{
    AT, Book,
    library::{Desk, Library, stock, stock_with},
    make::{docx, para, plain, run, zipped},
    reader::{self, View},
    said, sample,
};

const BODY: &str = "word/document.xml";

/// 东八区，和 [`Book`] 自己做的时候一样。
const OFFSET: i32 = 28_800;

const DATE: &str = "w:date=\"2026-01-01T00:00:00Z\"";

const W14: &str = "xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\"";
const W15: &str = "xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\"";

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
        id: ReplyId::random(),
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

/// 原件里本来就藏着的字，导出时照原件写回，一个字节也不多动；导出号认得出标没标、为什么标。
/// 稿面标的和原件不一样的，照稿面写。
#[test]
fn hidden_words_go_back_as_they_were() {
    let looks = [
        ("<w:vanish/>", HiddenWhy::Hidden),
        ("<w:color w:val=\"FFFFFF\"/>", HiddenWhy::SameColour),
        ("<w:sz w:val=\"2\"/>", HiddenWhy::TooSmall),
    ];
    let mut numbers = Vec::new();
    for (look, why) in looks {
        let odd = format!("<w:r><w:rPr>{look}</w:rPr><w:t>别外传</w:t></w:r>");
        let body = para(&format!("{odd}{}", run("看得见的字。"))) + &plain("下一段。");
        let mut book = Book::open(docx(&body, &[]), IntoText);
        let hidden = |end, why| Anchor {
            at: 0,
            what: Anchored::Hidden { end, why },
        };
        assert_eq!(book.paragraphs[0].anchors, [hidden(3, why)]);
        let kept = book.export(ExportOptions::CLEAN);
        let part = |bytes: &[u8]| reader::unzip(bytes).remove(BODY).unwrap();
        assert_eq!(part(&kept.bytes), part(&book.original));
        numbers.push(kept.number);
        // 夹着看不见的字符，不是藏字：和没标一样写，号不同。
        for anchors in [
            vec![],
            vec![hidden(3, HiddenWhy::ZeroWidth)],
            vec![hidden(2, why)],
        ] {
            let count = anchors.iter().filter(|one| **one == hidden(2, why)).count() * 2;
            book.paragraphs[0].anchors = anchors;
            let built = book.export(ExportOptions::CLEAN);
            let words = |bytes: &[u8]| reader::read(bytes, BODY, View::Accept);
            assert_eq!(words(&built.bytes), words(&book.original));
            let sight = reader::dressed(&built.bytes, View::Accept).remove(0);
            let hidden = sight.iter().take_while(|one| one.sight != '见').count();
            assert_eq!(hidden, count, "{why:?}");
            numbers.push(built.number);
        }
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

/// 收回来的自己的批注，经过服务导出去：没改过的照原件藏着，改写过的整条藏着、说一声，编辑新写的看得见。
#[tokio::test]
async fn our_own_comments_keep_their_hidden_words_through_the_service() {
    let (bytes, ledger) = said::returned();
    for rewritten in [false, true] {
        let mut book = Book::back(bytes.clone(), AsMarks, &ledger);
        if rewritten {
            book.marks[0].body = Some("密语".into());
        }
        book.comment(1, "末段", "密语");
        let library = stock(&book);
        let to = library.out.join("稿.docx");
        let mut client = Client::open(options(&library.dir)).await;
        let any = ExportOptions::default();
        let found = preview(&mut client, &library, None, any).await.unwrap();
        assert_eq!(found.lost.len(), usize::from(rewritten));
        export(&mut client, &library, any, &to).await;
        client.close().await;
        let mut wanted = vec!["密语", said::RETURNED[1], said::RETURNED[2]];
        wanted.push(match rewritten {
            true => "[密][语]",
            false => said::RETURNED[0],
        });
        let mut all = said::heard(&fs::read(&to).unwrap());
        all.sort();
        wanted.sort();
        assert_eq!(all, wanted);
    }
}

/// 预览里两组清单（没有照原样带出去的、跟着没有了的）都不引藏着的字：位置放得准的说有几个，放不准的不引。
/// 导现稿和导旧版都一样。
#[tokio::test]
async fn the_preview_never_quotes_hidden_words() {
    let hidden = "<w:r><w:rPr><w:vanish/></w:rPr><w:t>密语</w:t></w:r>";
    let ranged = format!(
        "<w:commentRangeStart w:id=\"1\"/>{}<w:commentRangeEnd w:id=\"1\"/>\
         <w:r><w:commentReference w:id=\"1\"/></w:r>",
        run("岸上")
    );
    let body = [
        para(&(hidden.to_string() + &run("海上有灯塔。"))),
        para(&(hidden.to_string() + &run("潮水来了。"))),
        para(&(ranged + &run("有人点灯。"))),
        plain("末段。"),
    ];
    let comment = format!(
        "<w:comment w:id=\"1\" w:author=\"甲\" {DATE}>{}</w:comment>",
        para(&(run("看得见") + hidden))
    );
    let file = docx(&body.concat(), &[("comments", &comment)]);
    // 不留改动的痕迹，圈着的字删光了的批注才跟着没有。
    let any = ExportOptions {
        show_edits: false,
        ..ExportOptions::default()
    };
    let silent = |found: &ExportPreview| {
        let quotes = found.left_out.iter().map(|one| &one.quote);
        for one in quotes.chain(found.lost.iter().map(|one| &one.body)) {
            assert!(!one.contains(['密', '语']), "{one}");
        }
    };
    // 两条重叠的建议；选区从藏着的字起头的批注，那一段后来删掉了；作者的批注圈着的字也删光了。
    let mut book = Book::open(file.clone(), IntoText);
    book.suggest(0, "语海上有", "海里有");
    book.suggest(0, "密语海", "江");
    book.comment(1, "密语潮水", "查一查");
    book.replace(2, "岸上", "");
    let library = stock(&book);
    let paragraph = book.paragraphs[1].id;
    let gone = vec![EditChange::Remove { paragraph }];
    library.within(|desk| desk.edit(gone).unwrap());
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, &library, None, any).await.unwrap();
    client.close().await;
    silent(&found);
    assert_eq!((found.left_out.len(), found.lost.len()), (2, 1));
    let quote = |why| {
        let one = found.left_out.iter().find(|one| one.why == why);
        &*one.unwrap().quote
    };
    let quoted = [quote(LeftOutWhy::AsComment), quote(LeftOutWhy::NoPlace)];
    assert!(quoted[0].contains("个字在原稿里是藏着的"), "{quoted:?}");
    assert!(quoted[1].contains("没有写出来"), "{quoted:?}");
    assert_eq!(
        found.lost[0].body,
        "看得见（这里有 2 个字在原稿里是藏着的，没有写出来）"
    );

    // 导旧版：后来批在新加的字和藏着的字上的，那一版里说不清在哪里。
    let book = Book::open(file, IntoText);
    let library = stock(&book);
    let old = library.save_version("初读");
    let mut client = Client::open(options(&library.dir)).await;
    client.edit(library.title, "夜里").await;
    client.close().await;
    library.comment(book.paragraphs[0].id, 0..4, "何时？");
    let mut client = Client::open(options(&library.dir)).await;
    let found = preview(&mut client, &library, Some(old), any)
        .await
        .unwrap();
    client.close().await;
    silent(&found);
    for one in &found.left_out {
        assert!(one.quote.contains("没有写出来"), "{}", one.quote);
    }
    assert_eq!(found.left_out.len(), 1);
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
    library.within(|desk| {
        let reader = desk.store.read().unwrap();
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

/// 照界面上的几步，把一份 Word 收成一本新书。
async fn take_in(
    dir: PathBuf,
    out: PathBuf,
    from: &Path,
    title: &'static str,
) -> (Library, ImportReceipt) {
    let mut client = Client::open(options(&dir)).await;
    let import = ImportId::random();
    let file = choose(&mut client, from, FileAccess::Read).await;
    let open = ActOp::ImportOpen(OpenImport { import, file });
    client.act(open).await.unwrap();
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
    let library = Library {
        dir,
        out,
        manuscript: receipt.manuscript,
        book: receipt.book,
        round: receipt.round,
        received: VersionId::random(),
        title,
    };
    (library, receipt)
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
    let (library, receipt) = take_in(dir, out, &from, "半个字").await;
    assert_eq!(receipt.suggestions, 3);
    let marks = library.within(Desk::marks);
    // 采纳以后认不认得出，`word_export::stuck` 里照这几条试过；补法变了，那边要跟着改。
    let mut marks: Vec<_> = marks
        .iter()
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

/// 导出去、收回来，来回三遍：批注和回复一条不多，末尾的短号至多一个，写着的话还是原来的。
#[tokio::test]
async fn comments_do_not_grow_when_they_go_round() {
    /// 末尾的短号去掉一个。
    fn bare(text: &str) -> &str {
        let code = text
            .strip_suffix('〕')
            .and_then(|text| text.rsplit_once('〔'));
        code.map_or(text, |one| one.0)
    }
    let mut book = edited();
    let theirs = book.marks.iter_mut();
    let theirs = theirs.filter(|one| one.kind == MarkKind::Comment);
    let theirs: Vec<_> = theirs.take(1).collect();
    for one in theirs {
        one.replies = vec![reply("乙", "三丈。", 7), reply("乙", "三丈。", 8)];
    }
    let mut library = stock(&book);
    let mut first = None;
    for (nth, title) in ["第一遍", "第二遍", "第三遍"].into_iter().enumerate() {
        let to = library.out.join(format!("{title}.docx"));
        let mut client = Client::open(options(&library.dir)).await;
        export(&mut client, &library, ExportOptions::default(), &to).await;
        client.close().await;
        let part = reader::unzip(&fs::read(&to).unwrap()).remove("word/comments.xml");
        let part = reader::parse(&part.unwrap());
        let sent = part.kids.iter().map(|one| {
            let words = one.every("w:t").into_iter().map(|one| &*one.text);
            let words = bare(&words.collect::<String>()).to_owned();
            assert_eq!(bare(&words), words, "第 {nth} 遍有两个短号");
            words
        });
        let mut sent: Vec<_> = sent.collect();
        sent.sort();
        // 作者的一条、编辑的一条，下面各有两句回复，还有一条是建议的说明。
        assert_eq!(sent.len(), 7);
        assert_eq!(*first.get_or_insert_with(|| sent.clone()), sent);
        (library, _) = take_in(library.dir, library.out, &to, title).await;
        let kept = library.within(|desk| {
            let reader = desk.store.read().unwrap();
            let own = desk
                .marks()
                .into_iter()
                .filter(|one| one.kind == MarkKind::Comment && one.source == MarkSource::Editor);
            let own = own.map(|one| {
                let replies = ai7_marks::replies(&reader, one.id, None).unwrap().items;
                let replies = replies.into_iter().map(|one| one.body);
                (one.body.unwrap(), replies.collect::<Vec<_>>())
            });
            own.collect::<Vec<_>>()
        });
        let answered = (
            "几点？".into(),
            vec!["天黑以后。".into(), "写明白些。".into()],
        );
        assert!(kept.contains(&answered), "{kept:?}");
    }
}

/// 真的收回来三遍：作者批注下面由编辑写的回复，书库里不带短号，写出去至多一个，编辑改写过作者那句话的
/// 也一样；导入时加的说明写成了批注，收回来还是作者的说明，不变成编辑说的话。
#[tokio::test]
async fn replies_and_notes_keep_who_said_them_when_they_go_round() {
    const NOTE: &str = "作者把这一段和下一段合并了。";
    let codes = |text: &str| text.matches('〔').count();
    let deleted = format!("<w:del w:id=\"90\" w:author=\"甲\" {DATE}/>");
    let around = |id: u32, text: &str| {
        let run = run(text);
        format!(
            "<w:commentRangeStart w:id=\"{id}\"/>{run}<w:commentRangeEnd w:id=\"{id}\"/>\
             <w:r><w:commentReference w:id=\"{id}\"/></w:r>"
        )
    };
    let body = para(&format!(
        "<w:pPr><w:rPr>{deleted}</w:rPr></w:pPr>{}",
        around(0, "光绪年间")
    )) + &para(&around(1, "建的灯塔"))
        + &plain("末段。");
    let comments = [(0, "多高？"), (1, "几层？")].map(|(id, body)| {
        let body = plain(body);
        format!("<w:comment w:id=\"{id}\" w:author=\"甲\">{body}</w:comment>")
    });
    let original = docx(&body, &[("comments", &comments.concat())]);

    let (dir, out) = (ai7_tests::new_data_dir(), ai7_tests::new_data_dir());
    let from = out.join("原稿.docx");
    fs::write(&from, &original).unwrap();
    let (mut library, _) = take_in(dir, out, &from, "原稿").await;
    library.within(|desk| {
        let marks = desk.marks();
        let id = |body: &str| {
            let mut all = marks.iter();
            let found = all.find(|one| one.body.as_deref() == Some(body));
            found.unwrap().id
        };
        let reply = |mark: MarkId| MarkChange::Reply {
            reply: ReplyId::random(),
            mark,
            body: "查过了。".into(),
        };
        let rewrite = MarkChange::Rewrite {
            mark: id("几层？"),
            kind: MarkKind::Comment,
            replacement: None,
            body: Some("塔有几层？".into()),
        };
        let all = vec![reply(id("多高？")), reply(id("几层？")), rewrite];
        desk.change(all).unwrap();
    });
    for title in ["第一遍", "第二遍", "第三遍"] {
        let to = library.out.join(format!("{title}.docx"));
        let mut client = Client::open(options(&library.dir)).await;
        export(&mut client, &library, ExportOptions::default(), &to).await;
        client.close().await;
        let part = reader::unzip(&fs::read(&to).unwrap()).remove("word/comments.xml");
        let part = reader::parse(&part.unwrap());
        let sent = part.every("w:comment").into_iter().map(|one| {
            let words = one.every("w:t").into_iter().map(|one| &*one.text);
            words.collect::<String>()
        });
        let sent: Vec<String> = sent.collect();
        // 两条批注、两句回复、一条说明。
        assert_eq!(sent.len(), 5, "{title}：{sent:?}");
        assert!(sent.iter().all(|one| codes(one) <= 1), "{title}：{sent:?}");
        (library, _) = take_in(library.dir, library.out, &to, title).await;
        library.within(|desk| {
            let reader = desk.store.read().unwrap();
            for mark in desk.marks() {
                let body = mark.body.clone().unwrap_or_default();
                assert_eq!(codes(&body), 0, "{title}：{body}");
                let replies = ai7_marks::replies(&reader, mark.id, None).unwrap().items;
                let replies: Vec<_> = replies.iter().map(|one| &*one.body).collect();
                if body == NOTE {
                    let author = MarkSource::Author { name: "甲".into() };
                    assert_eq!(mark.source, author, "{title}");
                    assert!(replies.is_empty());
                } else {
                    assert_eq!(replies, ["查过了。"], "{title}：{body}");
                }
            }
            let notes = desk.marks().into_iter();
            let notes = notes.filter(|one| one.body.as_deref() == Some(NOTE));
            assert_eq!(notes.count(), 1, "{title}");
        });
    }
}

/// 导入时按作者的修订加的说明，一共这七种说法。
const TOLD: [&str; 7] = [
    "作者把这几个字移到了别处。",
    "作者把这一段和下一段合并了。",
    "作者删掉了这一段。",
    "作者从这里另起了一段。",
    "作者删掉了这个只有编号的标题。",
    "作者新加了这个只有编号的标题。",
    "作者把这几个字移到了“岸上有人点灯。”那一段。",
];

/// 作者的修订，导入时七种说明各说一条。
fn told_seven_ways() -> String {
    let who = |id: u32| format!("w:id=\"{id}\" w:author=\"甲\" {DATE}");
    let moved = |kind: &str, id: u32, name: &str, text: &str| {
        format!(
            "<w:move{kind}RangeStart w:id=\"{id}\" w:name=\"{name}\" w:author=\"甲\" {DATE}/>\
             <w:move{kind} {}>{}</w:move{kind}><w:move{kind}RangeEnd w:id=\"{id}\"/>",
            who(id + 1),
            run(text)
        )
    };
    let marked = |more: &str, kind: &str, id: u32, inner: &str| {
        let mark = format!("<w:{kind} {}/>", who(id));
        para(&format!(
            "<w:pPr>{more}<w:rPr>{mark}</w:rPr></w:pPr>{inner}"
        ))
    };
    let numbered = "<w:numPr><w:numId w:val=\"1\"/></w:numPr>";
    let gone = format!(
        "<w:del {}><w:r><w:delText>这一段不要了。</w:delText></w:r></w:del>",
        who(30)
    );
    [
        // 移到的地方前面一个原来的字也没有，说不出是哪一段。
        para(&moved("To", 10, "a", "从前，")),
        marked("", "del", 20, &run("光绪年间建的灯塔，")),
        plain("后来倒了。"),
        marked("", "del", 31, &gone),
        marked("", "ins", 40, &run("塔很高，")),
        plain("海很宽。"),
        marked(numbered, "del", 50, ""),
        plain("两个编号中间。"),
        marked(numbered, "ins", 60, ""),
        para(&(moved("From", 12, "a", "从前，") + &run("有一座岛。"))),
        para(&(moved("From", 70, "b", "夜里") + &run("船来了。"))),
        para(&(run("岸上有人点灯。") + &moved("To", 72, "b", "夜里"))),
    ]
    .concat()
}

/// 一条批注：在哪一段上，话，来源，和各条回复的名字、话。
type Said = (String, String, MarkSource, Vec<(String, String)>);

/// 库里的每一条批注：在哪一段上，说的话，是谁说的，下面的回复。
fn who_said_what(library: &Library) -> Vec<Said> {
    library.within(|desk| {
        let reader = desk.store.read().unwrap();
        let now = desk.paragraphs();
        let comments = desk.marks().into_iter();
        let comments = comments.filter(|one| one.kind == MarkKind::Comment);
        let mut all: Vec<_> = comments
            .map(|mark| {
                let on = now.iter().find(|one| one.id == mark.position.paragraph);
                let replies = ai7_marks::replies(&reader, mark.id, None).unwrap().items;
                let replies = replies.into_iter().map(|one| (one.author, one.body));
                let on = on.unwrap().text.clone();
                (on, mark.body.unwrap(), mark.source, replies.collect())
            })
            .collect();
        all.sort_by_key(|one| format!("{one:?}"));
        all
    })
}

/// 同一份稿子里，七种说明各有三条：真的说明，编辑写的一字不差的话，作者自己写的一字不差的话。导出去、收回来、
/// 再导出去，三遍：谁说的还是谁说的，话和下面的回复都不变。编辑写的有一条就圈在真说明圈着的那几个字上。
#[tokio::test]
async fn a_comment_worded_like_a_note_stays_with_whoever_wrote_it() {
    let (mut body, mut comments) = (told_seven_ways(), String::new());
    for (id, said) in TOLD.into_iter().enumerate() {
        body += &para(&format!(
            "<w:commentRangeStart w:id=\"{id}\"/>{}<w:commentRangeEnd w:id=\"{id}\"/>\
             <w:r><w:commentReference w:id=\"{id}\"/></w:r>",
            run(&format!("作者批第{id}处。"))
        ));
        comments += &format!(
            "<w:comment w:id=\"{id}\" w:author=\"甲\" {DATE}>{}</w:comment>",
            plain(said)
        );
        body += &plain(&format!("编辑批第{id}处。"));
    }
    body += &plain("末段。");
    let list = "<w:abstractNum w:abstractNumId=\"0\"><w:lvl w:ilvl=\"0\"><w:start w:val=\"1\"/>\
                <w:numFmt w:val=\"chineseCounting\"/><w:lvlText w:val=\"第%1章\"/></w:lvl></w:abstractNum>\
                <w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num>";
    let original = docx(&body, &[("comments", &comments), ("numbering", list)]);
    let (dir, out) = (ai7_tests::new_data_dir(), ai7_tests::new_data_dir());
    let from = out.join("原稿.docx");
    fs::write(&from, &original).unwrap();
    let (mut library, _) = take_in(dir, out, &from, "原稿").await;
    let author = MarkSource::Author { name: "甲".into() };
    let mut notes: Vec<_> = who_said_what(&library)
        .into_iter()
        .filter(|one| !one.0.starts_with("作者批"))
        .map(|one| (one.1, one.2))
        .collect();
    notes.sort_by_key(|one| TOLD.iter().position(|said| *said == one.0));
    let real = TOLD.map(|said| (said.to_string(), author.clone()));
    assert_eq!(notes, real);

    library.within(|desk| {
        let paragraphs = desk.paragraphs();
        let at = |text: &str| paragraphs.iter().find(|one| one.text == text).unwrap();
        let mut new = Vec::new();
        for (nth, said) in TOLD.into_iter().enumerate() {
            let text = format!("编辑批第{nth}处。");
            let end = Book::units(&text);
            new.push((at(&text).id, 0, end, said));
        }
        let marks = desk.marks();
        let gone = |one: &&ai7_marks::Mark| {
            one.body.as_deref() == Some(TOLD[2]) && one.position.end - one.position.start == 7
        };
        let gone = &marks.iter().find(gone).unwrap().position;
        new.push((gone.paragraph, gone.start, gone.end, TOLD[2]));
        for (paragraph, start, end, body) in new {
            let new = NewMark {
                id: MarkId::random(),
                kind: MarkKind::Comment,
                position: Position {
                    paragraph,
                    start,
                    end,
                },
                replacement: None,
                body: Some(body.into()),
            };
            desk.add(vec![new], None);
        }
        // 每条下面回一句，说明也就得写成批注带出去。
        let comments = desk.marks().into_iter();
        let comments = comments.filter(|one| one.kind == MarkKind::Comment);
        let replies = comments.enumerate().map(|(nth, one)| MarkChange::Reply {
            reply: ReplyId::random(),
            mark: one.id,
            body: format!("回第{nth}条。"),
        });
        desk.change(replies.collect()).unwrap();
    });
    let first = who_said_what(&library);
    let by_editor = |one: &(String, String, MarkSource, _)| one.2 == MarkSource::Editor;
    assert_eq!(first.len(), 22);
    assert_eq!(first.iter().filter(|one| by_editor(one)).count(), 8);
    for title in ["第一遍", "第二遍", "第三遍"] {
        let to = library.out.join(format!("{title}.docx"));
        let mut client = Client::open(options(&library.dir)).await;
        export(&mut client, &library, ExportOptions::default(), &to).await;
        client.close().await;
        (library, _) = take_in(library.dir, library.out, &to, title).await;
        let (told_again, kept): (Vec<_>, Vec<_>) = who_said_what(&library)
            .into_iter()
            .partition(|one| one.3.is_empty());
        assert_eq!(kept, first, "{title}");
        // 修订还在的，导入时照样再说一遍：还是作者的，就是那七条里的。
        for one in told_again {
            assert!(
                real.contains(&(one.1.clone(), one.2.clone())),
                "{title}：{one:?}"
            );
        }
    }
}

/// 查不到是谁写的：编辑写的话和说明一字不差，导出去以后那条批注在库里删掉了，收回来照旧当成说明。
#[tokio::test]
async fn a_comment_worded_like_a_note_with_no_one_left_to_ask_is_a_note() {
    let library = stock(&Book::open(
        docx(&(plain("海上有灯塔。") + &plain("末段。")), &[]),
        AsMarks,
    ));
    let paragraph = library.within(|desk| desk.paragraphs()[0].id);
    let mark = library.comment(paragraph, 0..2, TOLD[2]);
    let to = library.out.join("稿.docx");
    let mut client = Client::open(options(&library.dir)).await;
    export(&mut client, &library, ExportOptions::default(), &to).await;
    client.close().await;
    for gone in [false, true] {
        if gone {
            let remove = vec![MarkChange::Remove { mark }];
            library.within(|desk| desk.change(remove).unwrap());
        }
        let copy = library.copy();
        let (back, _) = take_in(copy.dir, copy.out, &to, "收回来").await;
        let [(_, body, source, _)] = &who_said_what(&back)[..] else {
            panic!("应当只有一条批注");
        };
        assert_eq!(body, TOLD[2]);
        let author = MarkSource::Author {
            name: "编辑".into(),
        };
        let wanted = if gone { author } else { MarkSource::Editor };
        assert_eq!(*source, wanted);
    }
}

/// 批注末尾像短号的：真是从这里导出去、收稿时剥过的，才算短号。作者自己写的，号里藏着字的、号前面藏着字的，
/// 编辑在书库里删掉那个尾巴，写出去整条藏着、列一次。作者的回复不能改，主批注改写了它也要另写：照原来的样子
/// 藏着。收回来的自己的批注，一字没改的逐字照原件，改过的整条藏着。
#[tokio::test]
async fn only_a_code_taken_off_at_import_counts_as_one() {
    let veil = |text: &str| format!("<w:r><w:rPr><w:vanish/></w:rPr><w:t>{text}</w:t></w:r>");
    let cases = [
        (run("1") + &veil("〔1〕"), "1[〔][1][〕]", "1", "[1]"),
        (
            run("甲") + &veil("乙") + &run("〔1〕"),
            "甲[乙]〔1〕",
            "甲乙",
            "[甲][乙]",
        ),
    ];
    for (said, as_it_was, body, hidden) in cases {
        for in_reply in [false, true] {
            // 一条批注一条回复，其中一条的末尾像短号。
            let head = if in_reply {
                run("多高？")
            } else {
                said.clone()
            };
            let answer = if in_reply {
                said.clone()
            } else {
                run("三丈。")
            };
            let comments: String = [(0, "00000001", head), (1, "00000002", answer)]
                .map(|(id, para, inner)| {
                    format!(
                        "<w:comment w:id=\"{id}\" w:author=\"甲\" {DATE}>\
                         <w:p {W14} w14:paraId=\"{para}\">{inner}</w:p></w:comment>"
                    )
                })
                .concat();
            let threads = format!(
                "<w15:commentEx {W15} w15:paraId=\"00000001\" w15:done=\"0\"/>\
                 <w15:commentEx {W15} w15:paraId=\"00000002\" w15:paraIdParent=\"00000001\" w15:done=\"0\"/>"
            );
            let ring = |kind: &str| {
                [0, 1].map(|id| match kind {
                    "Reference" => {
                        format!("<w:r><w:commentReference w:id=\"{id}\"/></w:r>")
                    }
                    _ => format!("<w:commentRange{kind} w:id=\"{id}\"/>"),
                })
            };
            let body_of = para(
                &[
                    ring("Start").concat(),
                    run("灯塔"),
                    ring("End").concat(),
                    ring("Reference").concat(),
                ]
                .concat(),
            ) + &plain("末段。");
            let original = docx(
                &body_of,
                &[("comments", &comments), ("commentsExtended", &threads)],
            );
            let (dir, out) = (ai7_tests::new_data_dir(), ai7_tests::new_data_dir());
            let from = out.join("原稿.docx");
            fs::write(&from, &original).unwrap();
            let (library, _) = take_in(dir, out, &from, "原稿").await;
            library.within(|desk| {
                let marks = desk.marks();
                let [mark] = &marks[..] else {
                    panic!("应当只有一条批注");
                };
                let body = if in_reply { "塔有多高？" } else { body };
                let rewrite = MarkChange::Rewrite {
                    mark: mark.id,
                    kind: MarkKind::Comment,
                    replacement: None,
                    body: Some(body.into()),
                };
                desk.change(vec![rewrite]).unwrap();
            });
            let to = library.out.join("改过.docx");
            let mut client = Client::open(options(&library.dir)).await;
            let any = ExportOptions::default();
            let found = preview(&mut client, &library, None, any).await.unwrap();
            export(&mut client, &library, any, &to).await;
            client.close().await;
            let wanted = match in_reply {
                true => ["塔有多高？〔1〕".to_string(), format!("{as_it_was}〔2〕")],
                false => [format!("{hidden}〔1〕"), "三丈。〔2〕".into()],
            };
            assert_eq!(said::raw(&fs::read(&to).unwrap()), wanted);
            assert_eq!(found.lost.len(), usize::from(!in_reply), "{:?}", found.lost);
        }
    }

    // 真的短号：导出去、别人在 Word 里藏了几个字、收回来。
    let mut book = source(AsMarks);
    book.comment(2, "点灯", "密语〔7〕").replies = vec![reply("编辑", "暗号〔8〕", 5)];
    let first = stock(&book);
    let sent = first.out.join("头一遍.docx");
    let mut client = Client::open(options(&first.dir)).await;
    export(&mut client, &first, ExportOptions::default(), &sent).await;
    client.close().await;
    let mut parts = reader::unzip(&fs::read(&sent).unwrap());
    let part = String::from_utf8(parts["word/comments.xml"].clone()).unwrap();
    let mut part = part;
    for word in ["密", "暗"] {
        let open = "<w:t xml:space=\"preserve\">";
        let hidden = format!("</w:t></w:r>{}<w:r>{open}", veil(word));
        assert!(part.contains(word));
        part = part.replacen(word, &hidden, 1);
    }
    parts.insert("word/comments.xml".into(), part.into_bytes());
    fs::write(&sent, zipped(&parts)).unwrap();
    let before = said::raw(&fs::read(&sent).unwrap());
    for rewritten in [false, true] {
        let copy = first.copy();
        let (back, _) = take_in(copy.dir, copy.out, &sent, "收回来").await;
        let mark = back.within(|desk| {
            let mut marks = desk.marks().into_iter();
            let mark = marks.find(|one| one.source == MarkSource::Editor).unwrap();
            assert_eq!(mark.body.as_deref(), Some("密语〔7〕"));
            let change = MarkChange::Rewrite {
                mark: mark.id,
                kind: MarkKind::Comment,
                replacement: None,
                body: Some("密语".into()),
            };
            if rewritten {
                desk.change(vec![change]).unwrap();
            }
            mark.id
        });
        let to = back.out.join(format!("第二遍{rewritten}.docx"));
        let mut client = Client::open(options(&back.dir)).await;
        let any = ExportOptions::default();
        let found = preview(&mut client, &back, None, any).await.unwrap();
        export(&mut client, &back, any, &to).await;
        client.close().await;
        let all = said::raw(&fs::read(&to).unwrap());
        assert_eq!(found.lost.len(), usize::from(rewritten), "{mark:?}");
        if !rewritten {
            assert_eq!(all, before);
            continue;
        }
        assert!(
            all.iter().any(|one| one.starts_with("[密][语]〔")),
            "{all:?}"
        );
        assert!(
            all.iter().any(|one| one.starts_with("[暗]号〔8〕〔")),
            "{all:?}"
        );
    }
}

/// 没经过这里导出去的稿子，作者自己写的批注碰巧和我们的说明一样、末尾也带着短号：一个字不少地收下，还是
/// 作者的批注。编辑只删掉末尾的号，写出去就是删掉了的。
#[tokio::test]
async fn an_authors_comment_that_reads_like_a_note_is_taken_in_whole() {
    const SAID: &str = "作者删掉了这一段。〔12〕";
    let body = para(&format!(
        "<w:commentRangeStart w:id=\"0\"/>{}<w:commentRangeEnd w:id=\"0\"/>\
         <w:r><w:commentReference w:id=\"0\"/></w:r>",
        run("光绪年间")
    ));
    let comment = format!(
        "<w:comment w:id=\"0\" w:author=\"甲\">{}</w:comment>",
        plain(SAID)
    );
    let original = docx(&body, &[("comments", &comment)]);
    let (dir, out) = (ai7_tests::new_data_dir(), ai7_tests::new_data_dir());
    let from = out.join("原稿.docx");
    fs::write(&from, &original).unwrap();
    let (library, _) = take_in(dir, out, &from, "原稿").await;
    library.within(|desk| {
        let [mark] = &desk.marks()[..] else {
            panic!("应当只有一条批注");
        };
        assert_eq!(mark.body.as_deref(), Some(SAID));
        assert_eq!(mark.source, MarkSource::Author { name: "甲".into() });
        let rewrite = MarkChange::Rewrite {
            mark: mark.id,
            kind: MarkKind::Comment,
            replacement: None,
            body: Some("作者删掉了这一段。".into()),
        };
        desk.change(vec![rewrite]).unwrap();
    });
    let to = library.out.join("改过.docx");
    let mut client = Client::open(options(&library.dir)).await;
    export(&mut client, &library, ExportOptions::default(), &to).await;
    client.close().await;
    let part = reader::unzip(&fs::read(&to).unwrap()).remove("word/comments.xml");
    let part = reader::parse(&part.unwrap());
    let [one] = &part.every("w:comment")[..] else {
        panic!("应当还是一条批注");
    };
    let words = one.every("w:t").into_iter().map(|one| &*one.text);
    let words: String = words.collect();
    assert!(words.starts_with("作者删掉了这一段。"), "{words}");
    assert!(!words.contains("〔12〕"), "{words}");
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
        // 别的一版读法读出来的：没有记过是第几版的，和早先几版的。早先的不照来源号给批注编号，认不出原件里藏着字的
        // 是哪一条。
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
    assert_eq!(PARSER, 4);
    cases.extend((1..PARSER).map(|parser| {
        let library = stock_with(&book, None, |round| {
            round.info.source.as_mut().unwrap().parser = Some(parser);
        });
        (library, ExportFailed::OldReading)
    }));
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

fn suggestions(book: &Book) -> Vec<MarkId> {
    let all = book.marks.iter();
    let all = all.filter(|one| one.kind == MarkKind::Suggestion);
    all.map(|one| one.id).collect()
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

/// 接受以后存的一版，后来又恢复到接受以前，建议都转回了待处置。导出那一版时字已经改过了：照存版时记下的算
/// 接受过，不再写一遍，也没有要说的。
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
    let suggested = suggestions(&book);
    assert_eq!(suggested.len(), 6);
    let library = stock(&book);
    for one in &suggested {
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
    let (before, _, first) = export_old(&library, changed, "恢复以前.docx").await;
    assert_eq!((ids(&before), before.suggestions), (vec![], 0));
    assert_eq!(texts(&first, View::Accept), expected);
    library.restore(library.received);
    let (found, _, to) = export_old(&library, changed, "恢复以后.docx").await;
    assert_eq!(found, before);
    assert_eq!(texts(&to, View::Accept), expected);
}

/// 接受以后编辑又把那几个字改了样。那一版记过标记的，照记录写回原处；没有记过、又认不出原处的列出来，
/// 不能一声不吭，也不能硬挂。
#[tokio::test]
async fn an_accepted_suggestion_that_cannot_be_found_is_listed() {
    let mut book = source(AsMarks);
    book.suggest(2, "点灯", "点着灯");
    // 在“有”后面加一个逗号。
    let lost = book.suggest(2, "人", "，");
    lost.end = lost.start;
    let lost = lost.id;
    let library = stock(&book);
    for one in suggestions(&book) {
        library.decide(one, MarkState::Accepted);
    }
    library.retype(book.paragraphs[1].id, "又退了", "不久退去");
    library.retype(book.paragraphs[2].id, "点着灯", "点着火");
    library.retype(book.paragraphs[2].id, "有，人", "没见");
    let (found, done, to) = export_old(&library, library.received, "记过.docx").await;
    assert_eq!((ids(&found), done.suggestions), (vec![], 3));
    let text = [
        "灯塔很高。",
        "潮水来了，又退了。",
        "岸上有，人点着灯。",
        "末段。",
    ];
    assert_eq!(texts(&to, View::Accept), text);

    library.within(|desk| desk.forget(library.received));
    let (found, done, to) = export_old(&library, library.received, "没有记过.docx").await;
    assert_eq!(ids(&found), [(lost, LeftOutWhy::NoPlace)]);
    assert_eq!((found.unplaced, done.suggestions), (1, 2));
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

/// 导出旧的一版，等于先恢复到那一版再导现稿（FR-MS-071）。
mod older {
    use std::collections::{BTreeMap, HashMap};

    use ai7_protocol::{
        error::EditInvalid,
        ids::{DecisionId, ParagraphId},
        ops::{
            manuscript::{Half, NewParagraph, Part},
            marks::{MarkChange, NewMark},
            restore::MergeSide,
        },
        position::Position,
    };

    use super::*;

    /// 导出来的一份：看到的、账上的、文件里各部件写着的。
    ///
    /// 导出的时间抹掉，两次导出不在同一秒。导出号和从它算出来的批注号换成第几条：编辑改过再接受的，直接导
    /// 那一版时交的是改上去的那几个字，现稿交的是建议的改法，号因此不同，写出来的一样。
    #[derive(Debug, Clone, PartialEq)]
    struct Out {
        found: ExportPreview,
        rows: Vec<Entry>,
        parts: BTreeMap<String, String>,
    }

    impl Out {
        fn texts(&self, view: View) -> Vec<String> {
            let body = reader::parse(self.parts[BODY].as_bytes());
            reader::paragraphs(&body, view)
        }

        /// 带出去的是什么，写在哪里。标记的时间不算。
        fn written(&self) -> (&[Entry], &str, Vec<(MarkId, LeftOutWhy)>) {
            (&self.rows, &self.parts[BODY], ids(&self.found))
        }

        /// 正文里每一处修订：前面是哪几个字、加还是删、谁动的、动的什么。
        fn revisions(&self) -> Vec<String> {
            let mut found = Vec::new();
            let body = reader::parse(self.parts[BODY].as_bytes());
            for paragraph in body.every("w:p") {
                let mut before = String::new();
                for one in &paragraph.kids {
                    let words = [one.every("w:t"), one.every("w:delText")].concat();
                    let words: String = words.iter().map(|one| &*one.text).collect();
                    if let "w:ins" | "w:del" = &*one.name {
                        let who = one.attr("w:author").unwrap();
                        found.push(format!("{before}|{} {who} {words}", &one.name[2..]));
                    }
                    before += &words;
                }
            }
            found
        }
    }

    /// 一样一样地导，都带上备注。
    async fn outs(
        library: &Library,
        versions: &[Option<VersionId>],
    ) -> Vec<Result<Out, ErrorKind>> {
        let all = ExportOptions {
            notes: true,
            ..ExportOptions::default()
        };
        let mut client = Client::open(options(&library.dir)).await;
        let mut done = Vec::new();
        for version in versions {
            let found = match preview(&mut client, library, *version, all).await {
                Ok(found) => found,
                Err(error) => {
                    done.push(Err(error.kind));
                    continue;
                }
            };
            let seen = Seen {
                version: *version,
                ..Seen::of(&found, all)
            };
            let to = library.out.join(format!("{}.docx", seen.export));
            word(&mut client, library, &seen, &to).await.unwrap();
            let bytes = fs::read(&to).unwrap();
            fs::remove_file(to).unwrap();
            done.push(Ok((found, seen.export, bytes)));
        }
        client.close().await;
        let clock = rusqlite::Connection::open_in_memory().unwrap();
        let outs = done.into_iter().map(|one| {
            let (mut found, export, bytes) = one?;
            let (kept, mut rows) = library.record(export).unwrap();
            let sql = "SELECT strftime('%Y-%m-%dT%H:%M:%SZ', ?1, 'unixepoch')";
            let local = kept.at.unwrap() + i64::from(OFFSET);
            let at: String = clock.query_row(sql, [local], |row| row.get(0)).unwrap();
            let mut own = vec![
                (at, "导出的时候".to_owned()),
                (std::mem::take(&mut found.number), "导出号".to_owned()),
            ];
            let comments = rows.iter_mut().filter_map(|one| one.comment.as_mut());
            for (nth, one) in comments.enumerate() {
                own.push((one.number.to_string(), format!("第{nth}条")));
                own.push((one.para_id.clone(), format!("第{nth}条的段")));
                (one.number, one.para_id, one.durable_id) = (0, String::new(), String::new());
            }
            let parts = reader::unzip(&bytes).into_iter();
            let parts = parts.map(|(name, bytes)| {
                let text = String::from_utf8_lossy(&bytes).into_owned();
                let own = own.iter();
                (
                    name,
                    own.fold(text, |text, one| text.replace(&one.0, &one.1)),
                )
            });
            Ok(Out {
                found,
                rows,
                parts: parts.collect(),
            })
        });
        outs.collect()
    }

    /// 每一版都走两条路：直接导那一版；抄一份书库，真的恢复到那一版，再导现稿。两份要一模一样：看到的数和
    /// 列出来的、账上的每一行、文件里的每个部件。导不出来的，说的也要是同一个原因。给出直接导的。
    async fn both_ways(
        library: &Library,
        versions: &[VersionId],
        what: &str,
    ) -> Vec<Result<Out, ErrorKind>> {
        // 先放一放，标记上的时间就不会和导出的时间是同一秒，抹的时候才分得开。
        library.within(|desk| desk.wait(1000));
        let mut restored = Vec::new();
        for version in versions {
            let copy = library.copy();
            copy.within(|desk| match desk.restore(*version) {
                // 字已经和那一版一样的，没有什么要恢复。
                Ok(()) | Err(ErrorKind::EditInvalid(EditInvalid::NoChanges)) => {}
                Err(error) => panic!("{what}：恢复不了 {error:?}"),
            });
            restored.append(&mut outs(&copy, &[None]).await);
            fs::remove_dir_all(&copy.dir).unwrap();
        }
        let asked: Vec<_> = versions.iter().copied().map(Some).collect();
        let direct = outs(library, &asked).await;
        for (nth, (direct, restored)) in direct.iter().zip(&restored).enumerate() {
            let what = format!("{what}，第 {nth} 版");
            let (Ok(direct), Ok(restored)) = (direct, restored) else {
                assert_eq!(direct, restored, "{what}");
                continue;
            };
            assert_eq!(direct.found, restored.found, "{what}");
            assert_eq!(direct.rows, restored.rows, "{what}");
            assert!(direct.parts.keys().eq(restored.parts.keys()), "{what}");
            for (name, part) in &direct.parts {
                assert_eq!(part, &restored.parts[name], "{what}：{name}");
            }
        }
        direct
    }

    async fn one_way(library: &Library, version: VersionId, what: &str) -> Out {
        let mut out = both_ways(library, &[version], what).await;
        out.remove(0).unwrap()
    }

    /// 两次动作之间隔几秒。时间只记到秒，同一秒里的先后分不出。
    const GAPS: [i64; 2] = [0, 10];

    /// 只有一段的稿子，作者在里面加过几处字。
    struct Walk {
        library: Library,
        paragraph: ParagraphId,
        marks: Vec<MarkId>,
        gap: i64,
    }

    impl Walk {
        /// 单数的几截是原有的字，双数的是作者加的。
        fn new(gap: i64, pieces: &[&str]) -> Self {
            let pieces = pieces.iter().enumerate().map(|(nth, one)| match nth % 2 {
                0 => run(one),
                _ => format!(
                    "<w:ins w:id=\"{nth}\" w:author=\"甲\" {DATE}>{}</w:ins>",
                    run(one)
                ),
            });
            let body = para(&pieces.collect::<String>());
            let book = Book::open(docx(&body, &[]), AsMarks);
            let walk = Self {
                library: stock(&book),
                paragraph: book.paragraphs[0].id,
                marks: suggestions(&book),
                gap,
            };
            walk.library.within(|desk| desk.wait(gap));
            walk
        }

        /// 全接受，再把几处字改了样。
        fn accept(&self, typed: &[(&str, &str)]) {
            self.library.within(|desk| {
                for mark in &self.marks {
                    desk.decide(*mark, MarkState::Accepted, None).unwrap();
                }
                desk.wait(self.gap);
                for (old, new) in typed {
                    desk.retype(self.paragraph, old, new);
                    desk.wait(self.gap);
                }
            });
        }

        async fn out(&self, version: VersionId) -> Out {
            one_way(&self.library, version, &format!("隔 {}", self.gap)).await
        }
    }

    /// 收稿以后全接受了，又改过字。导收稿那一版，和一点没动的时候导的一样：作者的修订一条不少，
    /// 都在原来加字的地方，署名还是他的，也没有写两遍。
    async fn the_received_version_is_as_it_came(
        pieces: &[&str],
        typed: &[(&str, &str)],
        revisions: &[&str],
    ) {
        for gap in GAPS {
            let walk = Walk::new(gap, pieces);
            let received = walk.library.received;
            let before = walk.out(received).await;
            assert_eq!(before.revisions(), revisions);
            walk.accept(typed);
            let after = walk.out(received).await;
            assert_eq!(after.written(), before.written(), "隔 {gap}");
        }
    }

    /// 一：接受以后把加上的字剪到了句末。
    #[tokio::test]
    async fn words_cut_to_the_end_of_the_sentence_are_written_where_they_were_added() {
        the_received_version_is_as_it_came(
            &["他来", "了", "。海上起了雾，船没有回来。"],
            &[("来了", "来"), ("回来", "回来了")],
            &["他来|ins 甲 了"],
        )
        .await;
    }

    /// 二：加了两个一样的逗号，接受以后头一个改成了顿号。
    #[tokio::test]
    async fn two_equal_insertions_are_written_in_their_own_places() {
        the_received_version_is_as_it_came(
            &["天黑", "，", "灯亮", "，", "人散。"],
            &[("黑，", "黑、")],
            &["天黑|ins 甲 ，", "天黑，灯亮|ins 甲 ，"],
        )
        .await;
    }

    /// 三：接受以后改了紧挨着的标点。
    #[tokio::test]
    async fn a_changed_mark_beside_the_words_does_not_hide_them() {
        the_received_version_is_as_it_came(
            &["潮水来了，", "又退了。"],
            &[("了，又", "了、又")],
            &["潮水来了，|ins 甲 又退了。"],
        )
        .await;
    }

    /// 四：接受以后存一版，又恢复到收稿。建议现在待处置，可是存的那一版里字已经改上去了，不再写一遍。
    #[tokio::test]
    async fn an_accepted_version_is_not_written_twice_after_going_back() {
        for gap in GAPS {
            let walk = Walk::new(gap, &["潮水来了，", "又退了。"]);
            walk.accept(&[]);
            let kept = walk.library.save_version("接受以后");
            let before = walk.out(kept).await;
            walk.library.restore(walk.library.received);
            walk.library.within(|desk| desk.wait(gap));
            let after = walk.out(kept).await;
            assert_eq!(after.written(), before.written(), "隔 {gap}");
            // 只有编辑接受时加上的那一处。
            assert_eq!(after.revisions(), ["潮水来了，|ins 编辑 又退了。"]);
            assert_eq!((after.found.suggestions, ids(&after.found)), (0, vec![]));
        }
    }

    /// 五：接受以后把加上的那几个字改写了。
    #[tokio::test]
    async fn rewritten_words_do_not_hide_what_the_author_added() {
        the_received_version_is_as_it_came(
            &["潮水来了，", "又退了。"],
            &[("又退了", "不久退去")],
            &["潮水来了，|ins 甲 又退了。"],
        )
        .await;
    }

    /// 六：接受和存版落在同一秒里。存的那一版里有这几个字，导的时候不能再写一遍。
    #[tokio::test]
    async fn a_version_kept_in_the_same_second_is_not_written_twice() {
        for gap in GAPS {
            let walk = Walk::new(gap, &["他来", "了", "。"]);
            walk.accept(&[]);
            let kept = walk.library.save_version("接受以后");
            let desk = |desk: &Desk| {
                desk.wait(gap);
                desk.retype(walk.paragraph, "他来", "天黑了，他来");
            };
            walk.library.within(desk);
            let out = walk.out(kept).await;
            assert_eq!(out.texts(View::Accept), ["他来了。"], "隔 {gap}");
            assert_eq!((out.found.suggestions, ids(&out.found)), (0, vec![]));
        }
    }

    /// 导出现稿时自动留的那一版也记下了标记：以后处置过、改过字，再导那一版，还是头一回写出去的那一份。
    #[tokio::test]
    async fn the_version_kept_by_an_export_goes_out_the_same_again() {
        let book = edited();
        let library = stock(&book);
        library.retype(book.paragraphs[1].id, "来了", "退了");
        let first = outs(&library, &[None]).await.remove(0).unwrap();
        let kept = library.within(|desk| {
            let kept = *desk.versions().last().unwrap();
            let sql = "SELECT count(*) = count(marks) FROM version_chapters WHERE version = ?1";
            let reader = desk.store.read().unwrap();
            let recorded = reader.query_row(sql, [kept.to_string()], |row| row.get::<_, bool>(0));
            assert!(recorded.unwrap());
            kept
        });
        assert_ne!(kept, library.received);
        library.within(|desk| {
            for one in desk.marks() {
                if one.kind == MarkKind::Suggestion && one.state == MarkState::Open {
                    desk.decide(one.id, MarkState::Accepted, None).unwrap();
                }
            }
            desk.retype(book.paragraphs[2].id, "点灯", "收网");
        });
        let again = outs(&library, &[Some(kept)]).await.remove(0).unwrap();
        assert_eq!(again, first);
    }

    /// 平时只走这两个种子：故意弄坏位置、处置、原文、先后，两条测试里都有会失败的。改过导出、恢复或者存版的，
    /// 把它换成 `0..1000` 另跑一遍。
    const SEEDS: [u64; 2] = [0, 4];

    /// SplitMix64，同一个种子在哪台机器上都是同一串数。
    struct Dice(u64);

    impl Dice {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mixed = (self.0 ^ (self.0 >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            let mixed = (mixed ^ (mixed >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            mixed ^ (mixed >> 31)
        }

        fn under(&mut self, end: usize) -> usize {
            (self.next() % end.max(1) as u64) as usize
        }

        fn one_in(&mut self, many: usize) -> bool {
            self.under(many) == 0
        }

        fn pick<'a, T>(&mut self, all: &'a [T]) -> Option<&'a T> {
            all.get(self.under(all.len()))
        }

        /// 段和标记的号也照种子来：同一处的两条谁先谁后看的是号，不然重走一遍就不一样了。
        fn id<T: std::str::FromStr<Err: std::fmt::Debug>>(&mut self) -> T {
            let (one, two) = (self.next(), self.next());
            let id = format!(
                "{:08x}-{:04x}-4{:03x}-8{:03x}-{:012x}",
                one >> 32,
                one >> 16 & 0xffff,
                one & 0xfff,
                two >> 52,
                two & 0xffff_ffff_ffff
            );
            id.parse().unwrap()
        }

        /// 自拟的几个字。重复的多，才容易认错地方。
        fn words(&mut self, least: usize, most: usize) -> String {
            const WORDS: [&str; 10] = ["春", "春", "风", "的", "𠮷", "，", "a", "夜", "绿", "灯"];
            let count = least + self.under(most - least + 1);
            (0..count).map(|_| WORDS[self.under(WORDS.len())]).collect()
        }

        /// 字和字之间的一处，按 UTF-16 码元数。
        fn spot(&mut self, text: &str) -> u32 {
            let count = self.under(text.chars().count() + 1);
            let front: String = text.chars().take(count).collect();
            Book::units(&front)
        }

        fn range(&mut self, text: &str) -> (u32, u32) {
            let (one, two) = (self.spot(text), self.spot(text));
            (one.min(two), one.max(two))
        }
    }

    /// 带修订的一份稿子：加的、删的、换掉的字，批注和它的回复，一条脚注，有的还有一张表。
    struct Maker<'a> {
        dice: &'a mut Dice,
        id: u32,
        comments: String,
        threads: String,
    }

    impl Maker<'_> {
        fn revision(&mut self, name: &str) -> String {
            self.id += 1;
            let words = self.dice.words(1, 3);
            let run = match name {
                "ins" => run(&words),
                _ => format!("<w:r><w:delText>{words}</w:delText></w:r>"),
            };
            let who = ["甲", "丙"][self.dice.under(2)];
            let id = self.id;
            format!("<w:{name} w:id=\"{id}\" w:author=\"{who}\" {DATE}>{run}</w:{name}>")
        }

        fn comment(&mut self, answers: Option<u32>) -> [String; 2] {
            self.id += 1;
            let id = self.id;
            let text = run(&format!("原批{id}。"));
            self.comments += &format!(
                "<w:comment w:id=\"{id}\" w:author=\"甲\" {DATE}><w:p \
                 xmlns:w14=\"http://schemas.microsoft.com/office/word/2010/wordml\" \
                 w14:paraId=\"{id:08X}\">{text}</w:p></w:comment>"
            );
            let parent = answers.map(|one| format!(" w15:paraIdParent=\"{one:08X}\""));
            self.threads += &format!(
                "<w15:commentEx xmlns:w15=\"http://schemas.microsoft.com/office/word/2012/wordml\" \
                 w15:paraId=\"{id:08X}\"{} w15:done=\"0\"/>",
                parent.unwrap_or_default()
            );
            [
                format!("<w:commentRangeStart w:id=\"{id}\"/>"),
                format!(
                    "<w:commentRangeEnd w:id=\"{id}\"/>\
                     <w:r><w:commentReference w:id=\"{id}\"/></w:r>"
                ),
            ]
        }

        fn paragraph(&mut self) -> String {
            let mut inner = String::new();
            for _ in 0..1 + self.dice.under(3) {
                let words = run(&self.dice.words(1, 5));
                inner += &match self.dice.under(7) {
                    0 | 1 => words + &self.revision("ins"),
                    2 => words + &self.revision("del"),
                    3 => words + &self.revision("del") + &self.revision("ins"),
                    4 => {
                        let [start, end] = self.comment(None);
                        let parent = self.id;
                        let answer = self.dice.one_in(3).then(|| self.comment(Some(parent)));
                        let [from, to] = answer.unwrap_or_default();
                        format!("{start}{from}{words}{end}{to}")
                    }
                    _ => words,
                };
            }
            para(&inner)
        }

        fn book(&mut self) -> Book {
            let mut body: Vec<_> = (0..4).map(|_| self.paragraph()).collect();
            let words = run(&self.dice.words(2, 6));
            let foot = "<w:r><w:footnoteReference w:id=\"2\"/></w:r>";
            body.push(para(&format!("{words}{foot}{}", self.revision("ins"))));
            let foot = run(&self.dice.words(2, 6)) + &self.revision("ins");
            let foot = para(&format!("<w:r><w:footnoteRef/></w:r>{foot}"));
            let foot = format!("<w:footnote w:id=\"2\">{foot}</w:footnote>");
            if self.dice.one_in(3) {
                let cells = [self.paragraph(), self.paragraph()];
                let cells = cells.map(|one| format!("<w:tc><w:tcPr/>{one}</w:tc>"));
                body.push(format!(
                    "<w:tbl><w:tblPr/><w:tblGrid/><w:tr>{}</w:tr></w:tbl>",
                    cells.concat()
                ));
            }
            body.push(plain("末段。"));
            let parts = [
                ("footnotes", &*foot),
                ("comments", &*self.comments),
                ("commentsExtended", &*self.threads),
            ];
            let choice = if self.dice.one_in(6) {
                IntoText
            } else {
                AsMarks
            };
            let mut book = Book::open(docx(&body.concat(), &parts), choice);
            let ids: HashMap<ParagraphId, ParagraphId> = book
                .paragraphs
                .iter()
                .map(|one| (one.id, self.dice.id()))
                .collect();
            for one in &mut book.paragraphs {
                one.id = ids[&one.id];
                for anchor in &mut one.anchors {
                    if let Anchored::Note { note } = &mut anchor.what {
                        *note = ids[note];
                    }
                }
            }
            for one in &mut book.origins {
                one.paragraph = ids[&one.paragraph];
            }
            for one in &mut book.marks {
                (one.id, one.paragraph) = (self.dice.id(), ids[&one.paragraph]);
            }
            book
        }
    }

    /// 编辑做一件事。挑中的做不了（两段不挨着、已经处置过）就什么也没有发生，和界面上一样。
    fn step(dice: &mut Dice, desk: &Desk) {
        let (all, marks) = (desk.paragraphs(), desk.marks());
        let bodies: Vec<_> = all.iter().filter(|one| one.part == Part::Body).collect();
        let nth = dice.under(bodies.len());
        let (one, any) = (bodies[nth], bodies[dice.under(bodies.len())]);
        let half = [Half::Front, Half::Rear][dice.under(2)];
        let typed = |paragraph, start, end, text| {
            EditChange::Text(TextChange {
                paragraph,
                start,
                end,
                text,
                before_anchors: false,
            })
        };
        let slice = |text: &str, (start, end): (u32, u32)| {
            let units: Vec<u16> = text.encode_utf16().collect();
            String::from_utf16(&units[start as usize..end as usize]).unwrap()
        };
        let edit = |changes| drop(desk.edit(changes));
        let change = |changes| drop(desk.change(changes));
        match dice.under(30) {
            // 多半改在标记的跟前。
            0..=5 => {
                let mark = dice.pick(&marks).map(|one| one.position);
                let here = |at: &Position| all.iter().find(|one| one.id == at.paragraph);
                let near = mark.and_then(|at| Some((at, here(&at)?)));
                let (one, start, end) = match near.filter(|_| !dice.one_in(4)) {
                    Some((at, here)) => {
                        let text: Vec<char> = here.text.chars().collect();
                        let edge = [at.start, at.end][dice.under(2)];
                        let mut units = 0;
                        let before = text.iter().take_while(|one| {
                            units += one.len_utf16() as u32;
                            units <= edge
                        });
                        let from = before.count().saturating_sub(dice.under(3));
                        let to = (from + dice.under(4)).min(text.len());
                        let units = |end: usize| Book::units(&String::from_iter(&text[..end]));
                        (here, units(from), units(to))
                    }
                    None => {
                        let one = &all[dice.under(all.len())];
                        let (start, end) = dice.range(&one.text);
                        (one, start, end)
                    }
                };
                edit(vec![typed(one.id, start, end, dice.words(0, 3))]);
            }
            // 剪下来，粘到另一处。
            6 | 7 => {
                let cut = dice.range(&one.text);
                let words = slice(&one.text, cut);
                edit(vec![typed(one.id, cut.0, cut.1, String::new())]);
                let now = desk.paragraphs();
                let to = now.iter().find(|one| one.id == any.id).unwrap();
                let at = dice.spot(&to.text);
                edit(vec![typed(to.id, at, at, words)]);
            }
            8 => edit(vec![EditChange::Split {
                paragraph: one.id,
                at: dice.spot(&one.text),
                new: dice.id(),
                kept: half,
                before_anchors: false,
            }]),
            9 => edit(vec![EditChange::Merge {
                front: one.id,
                rear: bodies.get(nth + 1).unwrap_or(&one).id,
                kept: half,
            }]),
            10 => edit(vec![EditChange::Insert {
                after: Some(one.id),
                paragraphs: vec![NewParagraph {
                    id: dice.id(),
                    text: dice.words(1, 6),
                    level: 0,
                }],
            }]),
            11 if bodies.len() > 3 => edit(vec![EditChange::Remove { paragraph: one.id }]),
            11 | 12 => edit(vec![EditChange::Move {
                paragraph: one.id,
                after: Some(any.id),
            }]),
            13..=17 => {
                let suggested = marks.iter().filter(|one| one.kind == MarkKind::Suggestion);
                let suggested: Vec<_> = suggested.collect();
                if let Some(mark) = dice.pick(&suggested) {
                    let state = match dice.under(5) {
                        0 => MarkState::Rejected,
                        _ => MarkState::Accepted,
                    };
                    let own = state == MarkState::Accepted && dice.one_in(4);
                    let own = own.then(|| dice.words(1, 3));
                    // 成组的多半一起处置。
                    let group = mark.bundle.map(|one| one.id).filter(|_| !dice.one_in(4));
                    let together = suggested.iter().filter(|one| match group {
                        Some(group) => one.bundle.is_some_and(|one| one.id == group),
                        None => one.id == mark.id,
                    });
                    let decide = |mark: &&ai7_marks::Mark| MarkChange::Decide {
                        decision: DecisionId::random(),
                        mark: mark.id,
                        state,
                        reason: None,
                        applied: own.clone(),
                    };
                    change(together.map(decide).collect());
                }
            }
            18 | 19 => {
                if let Some(mark) = dice.pick(&marks) {
                    let words = dice.words(1, 3);
                    let suggestion = mark.kind == MarkKind::Suggestion;
                    change(vec![match dice.under(4) {
                        0 => MarkChange::Reply {
                            reply: ReplyId::random(),
                            mark: mark.id,
                            body: words,
                        },
                        1 if !suggestion => MarkChange::Decide {
                            decision: DecisionId::random(),
                            mark: mark.id,
                            state: [MarkState::Resolved, MarkState::Open][dice.under(2)],
                            reason: None,
                            applied: None,
                        },
                        2 => MarkChange::Place {
                            mark: mark.id,
                            position: {
                                let (start, end) = dice.range(&any.text);
                                Position {
                                    paragraph: any.id,
                                    start,
                                    end,
                                }
                            },
                        },
                        _ => MarkChange::Rewrite {
                            mark: mark.id,
                            kind: mark.kind,
                            replacement: suggestion.then_some(words),
                            body: mark.body.clone().or_else(|| Some("改过。".into())),
                        },
                    }]);
                }
            }
            20 | 21 => {
                let (start, end) = dice.range(&one.text);
                let position = Position {
                    paragraph: one.id,
                    start,
                    end,
                };
                let mark = |id, kind, position, replacement| NewMark {
                    id,
                    kind,
                    position,
                    replacement,
                    body: Some("为什么。".into()),
                };
                match dice.under(5) {
                    0 | 1 => {
                        let words = Some(dice.words(1, 3));
                        desk.add(
                            vec![mark(dice.id(), MarkKind::Suggestion, position, words)],
                            None,
                        );
                    }
                    2 if nth + 1 < bodies.len() => {
                        // 跨两段的一条批注。
                        let next = Position {
                            paragraph: bodies[nth + 1].id,
                            start: 0,
                            end: dice.spot(&bodies[nth + 1].text),
                        };
                        let both = [position, next];
                        let both = both.map(|at| mark(dice.id(), MarkKind::Comment, at, None));
                        desk.add(both.into(), Some(BundleId::random()));
                    }
                    3 => {
                        // 几处要一起改的建议。
                        let (from, to) = dice.range(&any.text);
                        let other = Position {
                            paragraph: any.id,
                            start: from,
                            end: to,
                        };
                        let both = [position, other];
                        let both = both.map(|at| (dice.id(), at, dice.words(1, 3)));
                        desk.suggest_together(BundleId::random(), &both);
                    }
                    kind => {
                        let kind = [MarkKind::Comment, MarkKind::Note][kind % 2];
                        desk.add(vec![mark(dice.id(), kind, position, None)], None);
                    }
                }
            }
            22..=24 => {
                if desk.undo() && dice.one_in(2) {
                    desk.redo();
                }
            }
            25 | 26 => {
                let kept = desk.save("存的");
                if dice.one_in(5) {
                    desk.forget(kept);
                }
            }
            27 => {
                let version = *dice.pick(&desk.versions()).unwrap();
                let _ = desk.restore(version);
            }
            28 => drop(desk.go_back()),
            _ => desk.note_export(),
        }
        desk.wait([0, 0, 1, 10][dice.under(4)]);
    }

    /// 挑几版两条路都走一遍，收稿那一版总在里面。一条测试反复建的目录只留三十来个，不能都走。
    async fn some_versions(dice: &mut Dice, library: &Library, what: &str) {
        let mut all = library.within(Desk::versions);
        while all.len() > 8 {
            let nth = 1 + dice.under(all.len() - 1);
            all.remove(nth);
        }
        both_ways(library, &all, what).await;
    }

    /// 收带修订的稿以后随便走一阵，每一版直接导出来，都和真恢复到它以后导出来的一样。
    #[tokio::test]
    async fn any_version_goes_out_as_if_it_had_been_restored() {
        for seed in SEEDS {
            let mut dice = Dice(seed);
            let mut maker = Maker {
                dice: &mut dice,
                id: 2,
                comments: String::new(),
                threads: String::new(),
            };
            let library = stock(&maker.book());
            library.within(|desk| {
                for _ in 0..40 {
                    step(&mut dice, desk);
                }
            });
            some_versions(&mut dice, &library, &format!("种子 {seed}")).await;
        }
    }

    /// 两台电脑各走各的，合并以后又走一阵，也一样。
    #[tokio::test]
    async fn versions_of_two_merged_machines_go_out_the_same_way() {
        for seed in SEEDS {
            let mut dice = Dice(!seed);
            let mut maker = Maker {
                dice: &mut dice,
                id: 2,
                comments: String::new(),
                threads: String::new(),
            };
            let library = stock(&maker.book());
            let there = Library {
                dir: ai7_tests::new_data_dir(),
                out: library.out.clone(),
                ..library
            };
            let desk = library.desk();
            for _ in 0..8 {
                step(&mut dice, &desk);
            }
            desk.hand_over(&there.dir);
            let other = there.desk();
            for _ in 0..16 {
                step(&mut dice, &desk);
                step(&mut dice, &other);
            }
            let side = [MergeSide::Ours, MergeSide::Theirs][dice.under(2)];
            desk.merge(&other, side);
            other.close();
            library.within(|desk| {
                for _ in 0..10 {
                    step(&mut dice, desk);
                }
            });
            some_versions(&mut dice, &library, &format!("种子 {seed} 合并")).await;
        }
    }
}
