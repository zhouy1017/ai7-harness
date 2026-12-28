//! 标记：加、处置、批量、重发。

use std::{fs, path::PathBuf};

use ai7_docx::{export::ExportOptions, import::RevisionChoice};
use ai7_manuscript::paragraphs::Paragraph;
use ai7_marks::{FromWord, Hidden};
use ai7_protocol::{
    error::{ErrorKind, MarkRefused, ServiceError, WriteIdReused},
    ids::*,
    message::{
        Area, Call, DataVersion, EventBody, FileAccess, ServerMessage, ServiceEvent, WriteReceipt,
    },
    ops::{
        ActData, ActOp, ReadData, ReadOp, WriteOp,
        export::{ExportWord, PreviewExport},
        import::HiddenWhy,
        manuscript::{
            Anchor, Anchored, CommitEdit, EditChange, Half, Part, ReadParagraphs, TextChange,
        },
        marks::*,
    },
    page::Page,
    position::Position,
};
use ai7_store::{not_written, queue::Write};
use rusqlite::Connection;

use super::support::{Client, choose, options};
use crate::{
    manuscript::Fixture,
    word_export::{
        Book,
        library::stock,
        make::{docx, para, run},
        reader::{parse, unzip},
    },
};

#[tokio::test]
async fn a_missing_manuscript_is_said_so() {
    let (manuscript, mark) = (ManuscriptId::random(), MarkId::random());
    let thread = ReadMarkThread {
        manuscript,
        mark,
        after: None,
    };
    let reads = vec![
        ReadOp::Marks(ReadMarks {
            manuscript,
            which: WhichMarks::Unplaced,
            after: None,
        }),
        ReadOp::NextMark(ReadNextMark {
            manuscript,
            filter: MarkFilter::default(),
            from: Position {
                paragraph: ParagraphId::random(),
                start: 0,
                end: 0,
            },
            backwards: false,
        }),
        ReadOp::MarkCounts(ReadMarkCounts { manuscript }),
        ReadOp::MarkDecisions(thread.clone()),
        ReadOp::MarkReplies(thread),
    ];
    let (text, intent) = (DataVersion(1), IntentId::random());
    let writes = vec![
        WriteOp::AddMarks(AddMarks {
            manuscript,
            text,
            intent,
            bundle: None,
            marks: Vec::new(),
        }),
        WriteOp::ChangeMarks(ChangeMarks {
            manuscript,
            base: DataVersion(0),
            text,
            intent,
            changes: vec![MarkChange::Remove { mark }],
        }),
    ];
    super::support::no_such_manuscript(reads, writes).await;
}

/// 一本自拟的书，服务开着。
struct Desk {
    dir: PathBuf,
    book: BookId,
    manuscript: ManuscriptId,
    paragraphs: Vec<ParagraphId>,
    client: Client,
}

impl Desk {
    async fn open(texts: &[&str]) -> Self {
        Self::with(texts, |_, _, _| Ok(())).await
    }

    /// 服务开起来以前，在书里先放好 `more`。
    async fn with(
        texts: &[&str],
        more: impl FnOnce(&mut Write<'_>, ManuscriptId, &[ParagraphId]) -> Result<(), ServiceError>,
    ) -> Self {
        let all: Vec<_> = texts.iter().map(|text| Paragraph::body(*text)).collect();
        let paragraphs: Vec<_> = all.iter().map(|one| one.id).collect();
        let ids = paragraphs.clone();
        let fixture = Fixture::with(&all, |write, manuscript| more(write, manuscript, &ids));
        fixture.shelf.close(|_| Ok(())).unwrap();
        let (dir, book, manuscript) = (fixture.path.clone(), fixture.id, fixture.manuscript);
        drop(fixture);
        Self {
            client: Client::open(options(&dir)).await,
            dir,
            book,
            manuscript,
            paragraphs,
        }
    }

    /// 服务没了，再开一个。
    async fn reopen(self) -> Self {
        self.client.close().await;
        Self {
            client: Client::open(options(&self.dir)).await,
            ..self
        }
    }

    fn at(&self, nth: usize, start: u32, end: u32) -> Position {
        Position {
            paragraph: self.paragraphs[nth],
            start,
            end,
        }
    }

    /// 绕过服务，直接看库里的一个数或一句话。
    fn kept<T: rusqlite::types::FromSql>(&self, sql: &str) -> T {
        let path = self.dir.join(format!("books/{}.sqlite", self.book));
        let book = Connection::open(path).unwrap();
        book.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    /// 稿面上各段的字，和正文的版本。库里的和读出来的对不上就 panic。
    async fn words(&mut self) -> (Vec<String>, DataVersion) {
        let read = ReadOp::Paragraphs(ReadParagraphs {
            manuscript: self.manuscript,
            part: Part::Body,
            skip: 0,
        });
        let Ok((ReadData::Paragraphs(page), version)) = self.client.read_at(read).await else {
            panic!("应当读到段落");
        };
        let words: Vec<_> = page.paragraphs.into_iter().map(|one| one.text).collect();
        let stored: String = self.kept(
            "SELECT json_group_array(text) FROM
                 (SELECT text FROM paragraphs WHERE part = 'body' ORDER BY place)",
        );
        assert_eq!(serde_json::to_string(&words).unwrap(), stored);
        (words, version)
    }

    async fn counts(&mut self) -> (MarkCounts, DataVersion) {
        let read = ReadOp::MarkCounts(ReadMarkCounts {
            manuscript: self.manuscript,
        });
        let Ok((ReadData::MarkCounts(counts), version)) = self.client.read_at(read).await else {
            panic!("应当读到计数");
        };
        (counts, version)
    }

    async fn page(&mut self, which: WhichMarks) -> Page<Mark> {
        let read = ReadOp::Marks(ReadMarks {
            manuscript: self.manuscript,
            which,
            after: None,
        });
        let Ok(ReadData::Marks(page)) = self.client.read(read).await else {
            panic!("应当读到标记");
        };
        assert_eq!(page.unreadable, Vec::<String>::new());
        page
    }

    async fn all(&mut self) -> Vec<Mark> {
        let filter = MarkFilter::default();
        self.page(WhichMarks::Matching { filter }).await.items
    }

    async fn adding(&mut self, marks: Vec<NewMark>) -> WriteOp {
        WriteOp::AddMarks(AddMarks {
            manuscript: self.manuscript,
            text: self.words().await.1,
            intent: IntentId::random(),
            bundle: (marks.len() > 1).then(BundleId::random),
            marks,
        })
    }

    async fn add(&mut self, marks: Vec<NewMark>) -> Result<WriteReceipt, ServiceError> {
        let op = self.adding(marks).await;
        self.client.write(WriteId::random(), op).await
    }

    async fn changing(&mut self, changes: Vec<MarkChange>) -> WriteOp {
        WriteOp::ChangeMarks(ChangeMarks {
            manuscript: self.manuscript,
            base: self.counts().await.1,
            text: self.words().await.1,
            intent: IntentId::random(),
            changes,
        })
    }

    async fn change(&mut self, changes: Vec<MarkChange>) -> Result<WriteReceipt, ServiceError> {
        let op = self.changing(changes).await;
        self.client.write(WriteId::random(), op).await
    }

    /// 在这一段开头打几个字。`base` 是上一次写入交回的版本：不重读，和稿面上接着打一样。
    async fn type_on(&mut self, nth: usize, text: &str, base: DataVersion) -> DataVersion {
        let op = WriteOp::CommitEdit(CommitEdit {
            manuscript: self.manuscript,
            base,
            intent: IntentId::random(),
            changes: vec![EditChange::Text(TextChange {
                paragraph: self.paragraphs[nth],
                start: 0,
                end: 0,
                text: text.into(),
                before_anchors: false,
            })],
        });
        let receipt = self.client.write(WriteId::random(), op).await.unwrap();
        version_of(&receipt, Area::Text).unwrap()
    }

    async fn typed(&mut self, nth: usize, text: &str) {
        let (_, base) = self.words().await;
        self.type_on(nth, text, base).await;
    }
}

fn version_of(receipt: &WriteReceipt, area: Area) -> Option<DataVersion> {
    let found = receipt.changed.iter().find(|one| one.area == area);
    found.map(|one| one.version)
}

fn comment(position: Position, body: &str) -> NewMark {
    NewMark {
        id: MarkId::random(),
        kind: MarkKind::Comment,
        position,
        replacement: None,
        body: Some(body.into()),
    }
}

fn suggestion(position: Position, replacement: &str) -> NewMark {
    NewMark {
        id: MarkId::random(),
        kind: MarkKind::Suggestion,
        position,
        replacement: Some(replacement.into()),
        body: None,
    }
}

fn decide(mark: MarkId, state: MarkState) -> MarkChange {
    MarkChange::Decide {
        decision: DecisionId::random(),
        mark,
        state,
        reason: Some("更顺".into()),
        applied: None,
    }
}

fn rewrite(mark: MarkId, replacement: &str) -> MarkChange {
    MarkChange::Rewrite {
        mark,
        kind: MarkKind::Suggestion,
        replacement: Some(replacement.into()),
        body: None,
    }
}

fn reply(reply: ReplyId, mark: MarkId, body: &str) -> MarkChange {
    let body = body.into();
    MarkChange::Reply { reply, mark, body }
}

/// 加、列、数、找下一条、处置、回复，都隔着服务走一遍；写完的通知一个分区一条。
#[tokio::test]
async fn marks_are_added_read_and_handled() {
    let mut desk = Desk::open(&["秋夜的后园", "两株枣树"]).await;
    let one = suggestion(desk.at(0, 3, 5), "院子");
    let two = comment(desk.at(1, 0, 2), "几株？");
    desk.add(vec![one.clone()]).await.unwrap();
    let added = desk.add(vec![two.clone()]).await.unwrap();
    let marks_at = version_of(&added, Area::Marks);
    assert_eq!((added.changed.len(), marks_at), (1, Some(DataVersion(2))));

    let all = desk.all().await;
    let ids: Vec<_> = all.iter().map(|mark| mark.id).collect();
    assert_eq!(ids, [one.id, two.id]);
    assert_eq!((all[0].quote.as_str(), all[0].placed), ("后园", true));
    let on = WhichMarks::Paragraphs {
        paragraphs: vec![desk.paragraphs[1]],
    };
    assert_eq!(desk.page(on).await.items, all[1..]);
    let (counts, version) = desk.counts().await;
    assert_eq!(counts.marks.iter().map(|one| one.count).sum::<u32>(), 2);
    assert_eq!(Some(version), marks_at);
    let next = ReadOp::NextMark(ReadNextMark {
        manuscript: desk.manuscript,
        filter: MarkFilter::default(),
        from: one.position,
        backwards: false,
    });
    let Ok(ReadData::NextMark(Some(found))) = desk.client.read(next).await else {
        panic!("后面还有一条");
    };
    assert_eq!(found.id, two.id);

    let said = ReplyId::random();
    desk.change(vec![reply(said, two.id, "两株")])
        .await
        .unwrap();
    let accepted = desk.change(vec![decide(one.id, MarkState::Accepted)]);
    let accepted = accepted.await.unwrap();
    assert_eq!(desk.words().await.0, ["秋夜的院子", "两株枣树"]);

    let thread = |mark| ReadMarkThread {
        manuscript: desk.manuscript,
        mark,
        after: None,
    };
    let (decisions, replies) = (thread(one.id), thread(two.id));
    let read = desk.client.read(ReadOp::MarkDecisions(decisions)).await;
    let Ok(ReadData::MarkDecisions(decisions)) = read else {
        panic!("应当读到处置记录");
    };
    let decision = &decisions.items[0];
    let expected = (MarkState::Accepted, Some("更顺"));
    assert_eq!((decision.state, decision.reason.as_deref()), expected);
    let read = desk.client.read(ReadOp::MarkReplies(replies)).await;
    let Ok(ReadData::MarkReplies(replies)) = read else {
        panic!("应当读到回复");
    };
    assert_eq!(
        (replies.items[0].id, replies.items[0].body.as_str()),
        (said, "两株")
    );

    // 接受改了稿件：正文和标记各通知一次，都是回执里的版本。
    let told: Vec<_> = desk
        .client
        .close()
        .await
        .into_iter()
        .filter_map(|message| match message {
            ServerMessage::Event(ServiceEvent {
                body: EventBody::DataChanged(changed),
                ..
            }) if accepted.changed.contains(&changed) => Some(changed),
            _ => None,
        })
        .collect();
    let mut areas: Vec<_> = told.iter().map(|one| one.area).collect();
    areas.sort_by_key(|area| format!("{area:?}"));
    assert_eq!(areas, [Area::Marks, Area::Text]);
}

const VERSIONS: &str = "SELECT count(*) FROM versions";

/// 一批接受以前先留一版，和处置要么都在，要么都不在；以后接着打的字落在对的地方。
#[tokio::test]
async fn a_batch_keeps_a_version_and_typing_goes_on() {
    let mut desk = Desk::open(&["秋夜的后园", "两株枣树", "一片雪"]).await;
    let marks = [
        suggestion(desk.at(0, 3, 5), "小小的院子"),
        suggestion(desk.at(1, 0, 2), "二棵"),
        suggestion(desk.at(2, 2, 3), "霜"),
    ];
    for one in &marks {
        desk.add(vec![one.clone()]).await.unwrap();
    }
    let accept = |nth: usize| decide(marks[nth].id, MarkState::Accepted);
    // 有一条的字刚被改掉，整批不做，也不留下一版。
    desk.typed(1, "那").await;
    let (_, base) = desk.words().await;
    let cut = WriteOp::CommitEdit(CommitEdit {
        manuscript: desk.manuscript,
        base,
        intent: IntentId::random(),
        changes: vec![EditChange::Text(TextChange {
            paragraph: desk.paragraphs[2],
            start: 2,
            end: 3,
            text: "云".into(),
            before_anchors: false,
        })],
    });
    desk.client.write(WriteId::random(), cut).await.unwrap();
    let before = desk.words().await;
    let refused = desk.change(vec![accept(0), accept(1), accept(2)]).await;
    assert!(matches!(
        refused.unwrap_err().kind,
        ErrorKind::MarkRefused(MarkRefused::Unplaced)
    ));
    assert_eq!(desk.words().await, before);
    assert_eq!(desk.kept::<i64>(VERSIONS), 0);

    let op = desk.changing(vec![accept(0), accept(1)]).await;
    let write_id = WriteId::random();
    let done = desk.client.write(write_id, op.clone()).await.unwrap();
    for area in [Area::Text, Area::Marks, Area::Versions] {
        assert!(version_of(&done, area).is_some(), "{area:?} 的通知没有发");
    }
    // 断线以后原样再问一次，还是那一份回执，不再留一版。
    assert_eq!(desk.client.write(write_id, op).await.unwrap(), done);
    let kinds: String = desk.kept("SELECT json_group_array(kind) FROM versions");
    assert_eq!(kinds, r#"["before_accept"]"#);
    let kept: String = desk.kept(
        "SELECT json_group_array(text) FROM (
             SELECT body.text FROM version_chapters AS chapter
             JOIN chapter_list_items AS item ON item.list = chapter.list
             JOIN paragraph_contents AS body ON body.hash = item.content
             ORDER BY chapter.place, item.place)",
    );
    assert_eq!(kept, serde_json::to_string(&before.0).unwrap());

    // 不重读，拿回执里的版本接着打。
    let base = version_of(&done, Area::Text).unwrap();
    let base = desk.type_on(0, "很冷的", base).await;
    desk.type_on(1, "还有", base).await;
    let words = ["很冷的秋夜的小小的院子", "还有那二棵枣树", "一片云"];
    assert_eq!(desk.words().await.0, words);
    desk.client.close().await;
}

/// 旧版带来、没有复审过的建议不在平常的列表里，要从它们自己那份读到，才接受得了。
#[tokio::test]
async fn an_unreviewed_suggestion_is_listed_on_its_own_and_accepted() {
    let mark = MarkId::random();
    let mut desk = Desk::with(&["秋夜的后园"], |write, manuscript, paragraphs| {
        old_suggestion(write, manuscript, paragraphs[0], mark)?;
        let sql = "UPDATE marks SET source = json_set(source, '$.unreviewed', json('true'))";
        write.execute(sql, []).map(drop).map_err(not_written)
    })
    .await;
    assert_eq!(desk.all().await, []);
    assert_eq!(desk.counts().await.0.unreviewed, 1);
    let found = desk.page(WhichMarks::Unreviewed).await.items;
    assert_eq!((found.len(), found[0].id), (1, mark));
    desk.change(vec![decide(found[0].id, MarkState::Accepted)])
        .await
        .unwrap();
    assert_eq!(desk.words().await.0, ["秋夜的院子"]);
    assert_eq!(desk.page(WhichMarks::Unreviewed).await.items, []);
    assert_eq!(desk.all().await[0].state, MarkState::Accepted);
    desk.client.close().await;
}

/// 导入带来的一条建议：“后园”改成“院子”。
fn old_suggestion(
    write: &mut Write<'_>,
    manuscript: ManuscriptId,
    paragraph: ParagraphId,
    id: MarkId,
) -> Result<(), ServiceError> {
    let new = ai7_marks::NewMark {
        id,
        kind: MarkKind::Suggestion,
        anchor: ai7_marks::Anchor::At(Position {
            paragraph,
            start: 3,
            end: 5,
        }),
        replacement: Some("院子".into()),
        body: None,
        finding: None,
        round: None,
        source: MarkSource::Author {
            name: "作者甲".into(),
        },
        created_at: Some(7),
    };
    let marks = ai7_marks::AddMarks {
        manuscript,
        text: ai7_store::queue::version(write, None, Area::Text)?,
        marks: vec![new],
    };
    ai7_marks::add(write, &marks)
}

/// 写了，没等到回音服务就没了；编辑再交一次，写号是新的，批注和回复的号还是原来的。库里只有一条，
/// 后面的字照样存得进。
#[tokio::test]
async fn what_is_sent_again_after_a_break_is_kept_once() {
    let mut desk = Desk::open(&["秋夜的后园", "两株枣树"]).await;
    let parts = vec![
        comment(desk.at(0, 3, 5), "这里再想想"),
        comment(desk.at(1, 0, 2), "这里再想想"),
    ];
    let op = desk.adding(parts.clone()).await;
    let call = Call::Write {
        op,
        write_id: WriteId::random(),
    };
    desk.client.call(call).await;
    let mut desk = desk.reopen().await;
    let kept = desk.all().await;
    assert_eq!(kept.len(), 2, "头一次其实写下了");

    // 又打了几个字才再交：一次照原来的位置，一次照现在的位置。
    desk.typed(0, "很冷的").await;
    let now = desk.all().await;
    let mut moved = parts.clone();
    moved[0].position = now[0].position;
    assert_ne!(moved[0].position, parts[0].position);
    for again in [parts.clone(), moved] {
        let receipt = desk.add(again).await.unwrap();
        assert_eq!(receipt.changed, [], "什么也没有变");
        assert_eq!(desk.all().await, now);
    }
    assert_eq!(desk.kept::<i64>("SELECT count(*) FROM marks"), 2);

    let said = ReplyId::random();
    let op = desk.changing(vec![reply(said, parts[1].id, "好")]).await;
    let call = Call::Write {
        op,
        write_id: WriteId::random(),
    };
    desk.client.call(call).await;
    let mut desk = desk.reopen().await;
    let again = desk.change(vec![reply(said, parts[1].id, "好")]).await;
    assert_eq!(again.unwrap().changed, []);
    assert_eq!(desk.kept::<i64>("SELECT count(*) FROM mark_replies"), 1);
    assert_eq!(desk.all().await[0].replies, 1);

    desk.typed(1, "还有").await;
    assert_eq!(desk.words().await.0, ["很冷的秋夜的后园", "还有两株枣树"]);
    desk.client.close().await;
}

/// 同一个号、别的内容：不收，说清楚是号用过了，不说成磁盘的事。原来的还在，后面的字存得进。
#[tokio::test]
async fn the_same_id_with_other_words_is_refused_without_blocking_the_next_save() {
    let mut desk = Desk::open(&["秋夜的后园"]).await;
    let one = comment(desk.at(0, 3, 5), "这里再想想");
    desk.add(vec![one.clone()]).await.unwrap();
    let said = ReplyId::random();
    desk.change(vec![reply(said, one.id, "好")]).await.unwrap();
    let before = desk.all().await;

    let other = NewMark {
        body: Some("换了一句".into()),
        ..one.clone()
    };
    let refused = [
        desk.add(vec![other]).await.unwrap_err(),
        desk.change(vec![reply(said, one.id, "不好")])
            .await
            .unwrap_err(),
    ];
    for error in refused {
        let used = ErrorKind::WriteIdReused(WriteIdReused::DifferentParams);
        assert_eq!((error.kind, error.retryable), (used, false));
    }
    assert_eq!(desk.all().await, before);
    let body: String = desk.kept("SELECT body FROM mark_replies");
    assert_eq!(body, "好");
    desk.typed(0, "很冷的").await;
    assert_eq!(desk.words().await.0, ["很冷的秋夜的后园"]);
    desk.client.close().await;
}

/// 有看不见的字的建议转成批注，再转回来：字一样，看不见的几处跟着回来，仍接受不了；字不一样的不收，编辑看不出
/// 里面有几个原来看不见。
#[tokio::test]
async fn hidden_words_are_remembered_through_a_comment() {
    let mark = MarkId::random();
    let mut desk = Desk::with(&["秋夜的后园"], |write, manuscript, paragraphs| {
        old_suggestion(write, manuscript, paragraphs[0], mark)?;
        let hidden = vec![Hidden {
            start: 0,
            end: 1,
            why: HiddenWhy::Hidden,
        }];
        let from = FromWord {
            imported: None,
            hidden,
        };
        ai7_marks::set_from_word(write, manuscript, &[(mark, from)])
    })
    .await;
    let refused = ErrorKind::MarkRefused(MarkRefused::HiddenText);
    let before = desk.all().await;
    assert!(before[0].hidden.is_some());
    let remark = MarkChange::Rewrite {
        mark,
        kind: MarkKind::Comment,
        replacement: None,
        body: Some("这里要不要改".into()),
    };
    desk.change(vec![remark]).await.unwrap();
    let comment = desk.all().await;
    assert_eq!(
        (&comment[0].replacement, &comment[0].hidden),
        (&None, &None)
    );
    for words in ["院子。", "院", ""] {
        let error = desk.change(vec![rewrite(mark, words)]).await.unwrap_err();
        assert_eq!((error.kind, error.retryable), (refused.clone(), false));
    }
    assert_eq!(desk.all().await, comment);
    desk.change(vec![rewrite(mark, "院子")]).await.unwrap();
    assert_eq!(desk.all().await, before);
    let accepted = desk.change(vec![decide(mark, MarkState::Accepted)]).await;
    assert_eq!(accepted.unwrap_err().kind, refused);
    assert_eq!(desk.words().await.0, ["秋夜的后园"]);
    desk.client.close().await;
}

/// 换上去的字里有原来就看不见的：接受了它们会露出来，所以不接受，一个字、一条记录也不写。
/// 改过再接受、先改写再接受都一样：没动到的那几个字还在里面，编辑不知道它们原来看不见。
#[tokio::test]
async fn hidden_words_never_turn_into_plain_ones() {
    let mark = MarkId::random();
    let mut desk = Desk::with(&["秋夜的后园"], |write, manuscript, paragraphs| {
        old_suggestion(write, manuscript, paragraphs[0], mark)?;
        let hidden = Hidden {
            start: 1,
            end: 2,
            why: HiddenWhy::SameColour,
        };
        let from = FromWord {
            imported: None,
            hidden: vec![hidden],
        };
        ai7_marks::set_from_word(write, manuscript, &[(mark, from)])
    })
    .await;
    let plain = suggestion(desk.at(0, 0, 2), "冬夜");
    desk.add(vec![plain.clone()]).await.unwrap();
    let before = (desk.words().await, desk.all().await);
    // 接受以前就说得出是哪几个字、怎么藏的；没有的那一项不带。
    let told: Vec<_> = before.1.iter().map(|one| one.hidden.clone()).collect();
    let words = HiddenWords {
        start: 1,
        end: 2,
        why: HiddenWhy::SameColour,
    };
    assert_eq!(told, [None, Some(vec![words])]);
    assert!(
        !serde_json::to_string(&before.1[0])
            .unwrap()
            .contains("hidden")
    );
    let hidden = ErrorKind::MarkRefused(MarkRefused::HiddenText);
    let applying = |text: &str| MarkChange::Decide {
        decision: DecisionId::random(),
        mark,
        state: MarkState::Accepted,
        reason: None,
        applied: Some(text.into()),
    };
    let accept = |mark| decide(mark, MarkState::Accepted);
    for changes in [
        vec![accept(mark)],
        vec![applying("院子")],
        vec![applying("院子。")],
        vec![applying("大院子")],
        vec![accept(plain.id), accept(mark)],
        vec![accept(plain.id), applying("大院子")],
        vec![rewrite(mark, "院子。"), accept(mark)],
        vec![rewrite(mark, "院子。")],
    ] {
        let what = format!("{changes:?}");
        let error = desk.change(changes).await.expect_err(&what);
        assert_eq!((error.kind, error.retryable), (hidden.clone(), false));
    }
    assert_eq!((desk.words().await, desk.all().await), before);
    let rows = "SELECT (SELECT count(*) FROM mark_decisions) + (SELECT count(*) FROM versions)";
    assert_eq!(desk.kept::<i64>(rows), 0);

    // 照提示说的做：自己在稿件里改，再把它拒绝掉。
    desk.typed(0, "很冷的").await;
    desk.change(vec![decide(mark, MarkState::Rejected)])
        .await
        .unwrap();
    assert_eq!(desk.words().await.0, ["很冷的秋夜的后园"]);
    desk.client.close().await;
}

/// 这份 Word 里每一段的字，和是不是设成了隐藏。挨着的、一样的接成一截。
fn hidden_or_not(word: &[u8]) -> Vec<Vec<(String, bool)>> {
    let body = parse(&unzip(word)["word/document.xml"]);
    let paragraph = |one: &crate::word_export::reader::Node| {
        let mut pieces: Vec<(String, bool)> = Vec::new();
        for run in one.every("w:r") {
            let text: String = run.every("w:t").iter().map(|one| &*one.text).collect();
            let hidden = !run.every("w:vanish").is_empty();
            match pieces.last_mut() {
                Some(last) if last.1 == hidden => last.0 += &text,
                _ => pieces.push((text, hidden)),
            }
        }
        pieces
    };
    body.every("w:p").into_iter().map(paragraph).collect()
}

/// 藏着的字从中间拆成两段，再并回去：稿面上一直标着，导出来也一直藏着，一个字也没有悄悄变成看得见的。
#[tokio::test]
async fn hidden_words_cut_in_two_stay_hidden_in_word() {
    let secret = "<w:r><w:rPr><w:vanish/></w:rPr><w:t>不可外传</w:t></w:r>";
    let body = para(&format!("{}{secret}{}", run("看得见"), run("末了。")));
    let mut book = Book::open(docx(&body, &[]), RevisionChoice::IntoText);
    let why = HiddenWhy::Hidden;
    book.paragraphs[0].anchors = vec![Anchor {
        at: 3,
        what: Anchored::Hidden { end: 7, why },
    }];
    let library = stock(&book);
    let (front, rear) = (book.paragraphs[0].id, ParagraphId::random());
    let split = EditChange::Split {
        paragraph: front,
        at: 5,
        new: rear,
        kept: Half::Front,
        before_anchors: false,
    };
    let merge = EditChange::Merge {
        front,
        rear,
        kept: Half::Front,
    };
    let two: &[&[_]] = &[
        &[("看得见", false), ("不可", true)],
        &[("外传", true), ("末了。", false)],
    ];
    let one: &[&[_]] = &[&[("看得见", false), ("不可外传", true), ("末了。", false)]];
    let steps = [
        ("拆开", split, two, vec![(3, 5), (0, 2)]),
        ("并回去", merge, one, vec![(3, 7)]),
    ];
    let mut client = Client::open(options(&library.dir)).await;
    let paragraphs = || {
        ReadOp::Paragraphs(ReadParagraphs {
            manuscript: library.manuscript,
            part: Part::Body,
            skip: 0,
        })
    };
    for (what, edit, words, places) in steps {
        let (_, base) = client.read_at(paragraphs()).await.unwrap();
        let edit = WriteOp::CommitEdit(CommitEdit {
            manuscript: library.manuscript,
            base,
            intent: IntentId::random(),
            changes: vec![edit],
        });
        client.write(WriteId::random(), edit).await.unwrap();
        let Ok(ReadData::Paragraphs(page)) = client.read(paragraphs()).await else {
            panic!("应当读到段落");
        };
        let anchors = page.paragraphs.iter().flat_map(|one| &one.anchors);
        let marked: Vec<_> = anchors
            .filter_map(|one| match one.what {
                Anchored::Hidden { end, why } => Some(((one.at, end), why)),
                _ => None,
            })
            .collect();
        let expected: Vec<_> = places.into_iter().map(|at| (at, why)).collect();
        assert_eq!(marked, expected, "{what}");

        for (nth, options) in [ExportOptions::CLEAN, ExportOptions::default()]
            .into_iter()
            .enumerate()
        {
            let look = ActOp::ExportPreview(PreviewExport {
                manuscript: library.manuscript,
                version: None,
                options,
            });
            let Ok(ActData::ExportPreview(seen)) = client.act(look).await else {
                panic!("应当先看得到");
            };
            let to = library.out.join(format!("{what}{nth}.docx"));
            let export = ActOp::ExportWord(ExportWord {
                export: ExportId::random(),
                manuscript: library.manuscript,
                version: None,
                to: choose(&mut client, &to, FileAccess::Write).await,
                options,
                seen: seen.number,
                utc_offset: 0,
            });
            client.act(export).await.unwrap();
            let found = hidden_or_not(&fs::read(&to).unwrap());
            let found: Vec<Vec<_>> = found
                .iter()
                .map(|one| {
                    one.iter()
                        .map(|(text, hidden)| (&**text, *hidden))
                        .collect()
                })
                .collect();
            assert_eq!(found, words, "{what}，第 {nth} 种导出");
        }
    }
    client.close().await;
}
