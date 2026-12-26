//! 编辑在标记栏上做的事：接受的改稿和处置同在一次写入里，一组一起办，撤得回。

use ai7_manuscript::{
    edit,
    paragraphs::{self, Paragraph},
    versions::{self, VersionKind},
};
use ai7_marks::{Filter, Source, State, editor, get, wire};
use ai7_protocol::{
    error::*,
    ids::*,
    message::{Area, DataVersion, WriteReceipt},
    ops::{
        manuscript::{
            Anchor, Anchored, CommitEdit, EditChange, Part, ReadEditHistory, ReadTextChanges,
            TextChange, TextChanges, UndoEdit,
        },
        marks::*,
    },
    page::Cursor,
    position::Position,
};

use super::super::manuscript::{Fixture, send, stale};

/// 一本自拟的书，加上照服务的样子做每件事的几个办法。
pub struct Desk(pub Fixture);

/// 稿件和全部标记现在的样子。
#[derive(Debug, Clone, PartialEq)]
pub struct Everything {
    pub paragraphs: Vec<Paragraph>,
    pub marks: Vec<Option<ai7_marks::Mark>>,
}

pub fn at(paragraph: &Paragraph, start: u32, end: u32) -> Position {
    Position {
        paragraph: paragraph.id,
        start,
        end,
    }
}

pub fn suggestion(position: Position, replacement: &str) -> NewMark {
    NewMark {
        id: MarkId::random(),
        kind: MarkKind::Suggestion,
        position,
        replacement: Some(replacement.into()),
        body: None,
    }
}

pub fn comment(position: Position) -> NewMark {
    NewMark {
        id: MarkId::random(),
        kind: MarkKind::Comment,
        position,
        replacement: None,
        body: Some("这里再想想".into()),
    }
}

pub fn decide(mark: MarkId, state: MarkState) -> MarkChange {
    MarkChange::Decide {
        decision: DecisionId::random(),
        mark,
        state,
        reason: None,
        applied: None,
    }
}

impl Desk {
    pub fn new(paragraphs: &[Paragraph]) -> Self {
        Self(Fixture::new(paragraphs))
    }

    pub fn version(&self, area: Area) -> DataVersion {
        let reader = self.0.book.read().unwrap();
        ai7_store::queue::version(&reader, None, area).unwrap()
    }

    pub fn add_as(
        &self,
        bundle: Option<BundleId>,
        marks: Vec<NewMark>,
    ) -> Result<WriteReceipt, ServiceError> {
        let add = AddMarks {
            manuscript: self.0.manuscript,
            text: self.version(Area::Text),
            intent: IntentId::random(),
            bundle,
            marks,
        };
        let params = serde_json::to_value(&add).unwrap();
        send(&self.0.book, WriteId::random(), params, move |write| {
            editor::add(write, &add)
        })
    }

    pub fn add(&self, marks: Vec<NewMark>) {
        self.add_as(None, marks).unwrap();
    }

    /// 依据现在版本的一次处置。
    pub fn request(&self, changes: Vec<MarkChange>) -> ChangeMarks {
        ChangeMarks {
            manuscript: self.0.manuscript,
            base: self.version(Area::Marks),
            text: self.version(Area::Text),
            intent: IntentId::random(),
            changes,
        }
    }

    pub fn submit(
        &self,
        write_id: WriteId,
        request: &ChangeMarks,
    ) -> Result<WriteReceipt, ServiceError> {
        let params = serde_json::to_value(request).unwrap();
        let request = request.clone();
        send(&self.0.book, write_id, params, move |write| {
            editor::change(write, &request)
        })
    }

    pub fn change(&self, changes: Vec<MarkChange>) -> Result<WriteReceipt, ServiceError> {
        self.submit(WriteId::random(), &self.request(changes))
    }

    /// 打字、拆并段：和服务一样，改字、挪标记、记日志在一次写入里。
    pub fn commit(&self, changes: Vec<EditChange>) -> Result<WriteReceipt, ServiceError> {
        let edit = CommitEdit {
            manuscript: self.0.manuscript,
            base: self.version(Area::Text),
            intent: IntentId::random(),
            changes,
        };
        let params = serde_json::to_value(&edit).unwrap();
        send(&self.0.book, WriteId::random(), params, move |write| {
            let edited = edit::commit_edit(write, &edit)?;
            let moved = ai7_marks::follow(write, &edited)?;
            edit::log(write, &edited, &moved)
        })
    }

    pub fn typed(&self, paragraph: &Paragraph, start: u32, end: u32, text: &str) {
        self.commit(vec![EditChange::Text(TextChange {
            paragraph: paragraph.id,
            start,
            end,
            text: text.into(),
            before_anchors: false,
        })])
        .unwrap();
    }

    pub fn history(&self) -> (Option<IntentId>, Option<IntentId>, DataVersion) {
        let mut reader = self.0.book.read().unwrap();
        let read = ReadEditHistory {
            manuscript: self.0.manuscript,
        };
        let (history, version) = edit::history(&mut reader, &read).unwrap();
        let intent = |step: Option<ai7_protocol::ops::manuscript::EditStep>| step.map(|s| s.intent);
        (intent(history.undo), intent(history.redo), version)
    }

    fn take_back(&self, undoes: IntentId) {
        let asked = UndoEdit {
            manuscript: self.0.manuscript,
            base: self.history().2,
            intent: IntentId::random(),
            undoes,
        };
        let params = serde_json::to_value(&asked).unwrap();
        send(&self.0.book, WriteId::random(), params, move |write| {
            let (edited, back) = edit::undo(write, &asked, ai7_marks::snapshot)?;
            let mut moved = ai7_marks::follow(write, &edited)?;
            moved.extend(ai7_marks::put_back(write, edited.manuscript, &back)?);
            edit::log(write, &edited, &moved)
        })
        .unwrap();
    }

    pub fn undo(&self) {
        self.take_back(self.history().0.expect("有可撤的"));
    }

    pub fn redo(&self) {
        self.take_back(self.history().1.expect("有可重做的"));
    }

    pub fn paragraphs(&self) -> Vec<Paragraph> {
        let mut reader = self.0.book.read().unwrap();
        [Part::Body, Part::Footnote]
            .into_iter()
            .flat_map(|part| {
                let manuscript = self.0.manuscript;
                let (page, _) = paragraphs::page(&mut reader, manuscript, part, None).unwrap();
                assert_eq!(page.next, None);
                page.items
            })
            .collect()
    }

    pub fn text(&self, paragraph: &Paragraph) -> Paragraph {
        let all = self.paragraphs();
        all.into_iter().find(|one| one.id == paragraph.id).unwrap()
    }

    pub fn mark(&self, mark: MarkId) -> ai7_marks::Mark {
        get(&self.0.book.read().unwrap(), mark).unwrap()
    }

    pub fn everything(&self, marks: &[MarkId]) -> Everything {
        let reader = self.0.book.read().unwrap();
        Everything {
            marks: marks.iter().map(|&mark| get(&reader, mark).ok()).collect(),
            paragraphs: {
                drop(reader);
                self.paragraphs()
            },
        }
    }

    /// 按页读完。
    pub fn list(&self, which: WhichMarks) -> Vec<Mark> {
        let mut reader = self.0.book.read().unwrap();
        let (mut all, mut after): (Vec<Mark>, Option<Cursor>) = (Vec::new(), None);
        loop {
            let read = ReadMarks {
                manuscript: self.0.manuscript,
                which: which.clone(),
                after,
            };
            let (page, _) = wire::page(&mut reader, &read).unwrap();
            assert_eq!(page.unreadable, Vec::<String>::new());
            all.extend(page.items);
            after = page.next;
            if after.is_none() {
                return all;
            }
        }
    }

    pub fn ids(&self, which: WhichMarks) -> Vec<MarkId> {
        self.list(which).iter().map(|one| one.id).collect()
    }

    pub fn counts(&self) -> MarkCounts {
        let mut reader = self.0.book.read().unwrap();
        let read = ReadMarkCounts {
            manuscript: self.0.manuscript,
        };
        wire::counts(&mut reader, &read).unwrap().0
    }

    /// 留下的各版：怎么来的，和当时各段的字。新的在前。
    fn versions(&self) -> Vec<(VersionKind, Vec<String>)> {
        let mut reader = self.0.book.read().unwrap();
        let (page, _) = versions::page(&mut reader, self.0.manuscript, None).unwrap();
        let words = |one: versions::Version| {
            let content = versions::content(&reader, one.info.id, None).unwrap();
            let words = content.items.into_iter().map(|one| one.text);
            (one.info.kind, words.collect())
        };
        page.items.into_iter().map(words).collect()
    }

    fn next(&self, from: Position, backwards: bool, filter: MarkFilter) -> Option<MarkId> {
        let mut reader = self.0.book.read().unwrap();
        let read = ReadNextMark {
            manuscript: self.0.manuscript,
            filter,
            from,
            backwards,
        };
        let (found, _) = wire::next(&mut reader, &read).unwrap();
        found.map(|one| one.id)
    }
}

impl Desk {
    /// 从 `since` 那一版起，服务说改过的段：号和现在的文字。说不清就 panic。
    fn changed_since(&self, since: DataVersion) -> Vec<(ParagraphId, String)> {
        let read = ReadTextChanges {
            manuscript: self.0.manuscript,
            since,
        };
        let mut reader = self.0.book.read().unwrap();
        let (changes, _) = edit::changes(&mut reader, &read).unwrap();
        let TextChanges::Some { changed, .. } = changes else {
            panic!("说不清改了哪几段");
        };
        let mut all: Vec<_> = changed
            .into_iter()
            .map(|one| (one.paragraph.id, one.paragraph.text))
            .collect();
        all.sort_by_key(|(id, _)| id.to_string());
        all
    }

    /// 稿面上拿着 `before`，照服务说的换，应当就是现在的库：不一样的段一个不漏。
    fn reports_all_since(&self, since: DataVersion, before: &[Paragraph]) {
        let mut differ: Vec<_> = self
            .paragraphs()
            .into_iter()
            .filter(|now| !before.iter().any(|old| old == now))
            .map(|now| (now.id, now.text))
            .collect();
        differ.sort_by_key(|(id, _)| id.to_string());
        let told = self.changed_since(since);
        for one in &differ {
            assert!(told.contains(one), "漏报了 {one:?}，只报了 {told:?}");
        }
    }
}

pub fn everything_state() -> MarkFilter {
    MarkFilter::default()
}

#[test]
fn accepting_changes_the_words_in_the_same_write_and_only_once() {
    let all = ["秋夜的后园", "两株枣树", "一片雪"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let one = suggestion(at(&all[0], 3, 5), "院子");
    desk.add(vec![one.clone()]);
    let untouched: Vec<_> = desk.paragraphs()[1..]
        .iter()
        .map(Paragraph::content_hash)
        .collect();

    let request = desk.request(vec![decide(one.id, MarkState::Accepted)]);
    let write_id = WriteId::random();
    let first = desk.submit(write_id, &request).unwrap();
    let areas: Vec<_> = first.changed.iter().map(|one| one.area).collect();
    assert_eq!(areas.len(), 2);
    assert!(areas.contains(&Area::Text) && areas.contains(&Area::Marks));
    // 断线重发：同一个写号，不再做一遍。
    assert_eq!(desk.submit(write_id, &request).unwrap(), first);
    assert_eq!(desk.text(&all[0]).text, "秋夜的院子");
    let mark = desk.mark(one.id);
    assert_eq!((mark.state, mark.quote.as_str()), (State::Accepted, "后园"));
    let now: Vec<_> = desk.paragraphs()[1..]
        .iter()
        .map(Paragraph::content_hash)
        .collect();
    assert_eq!(now, untouched, "没选中的原文一个字不动");
    // 处置完的，原文换掉是正常的，不算待重定位。
    assert_eq!(desk.counts().unplaced, 0);
    assert_eq!(desk.ids(WhichMarks::Unplaced), []);

    // 点两次：第二次依据过期；就算拿新版本再来，也不再写。
    let stale_twice = desk.submit(WriteId::random(), &request).unwrap_err();
    assert!(matches!(stale_twice.kind, ErrorKind::EditStale(_)));
    let again = desk.change(vec![decide(one.id, MarkState::Accepted)]);
    let nothing = ErrorKind::EditInvalid(EditInvalid::NoChanges);
    assert_eq!(again.unwrap_err().kind, nothing);
    // 写进稿件的建议要用撤销退回，不能只改记录。
    for state in [MarkState::Open, MarkState::Rejected] {
        assert!(desk.change(vec![decide(one.id, state)]).is_err());
    }
    assert_eq!(desk.text(&all[0]).text, "秋夜的院子");
}

#[test]
fn what_cannot_be_applied_is_refused_with_everything_else() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let good = suggestion(at(&all[0], 0, 2), "冬夜");
    let lost = suggestion(at(&all[1], 2, 4), "槐树");
    let remark = comment(at(&all[1], 0, 2));
    let ids = [good.id, lost.id, remark.id];
    desk.add(vec![good.clone(), lost.clone(), remark.clone()]);
    let old = desk.request(vec![decide(good.id, MarkState::Accepted)]);
    desk.typed(&all[1], 2, 3, "桃");
    // 提交以前正文变了：整单不收。
    let late = desk.submit(WriteId::random(), &old).unwrap_err().kind;
    assert!(matches!(late, ErrorKind::EditStale(_)), "{late:?}");
    let marks_late = ChangeMarks {
        text: desk.version(Area::Text),
        ..old
    };
    let marks_late = desk
        .submit(WriteId::random(), &marks_late)
        .unwrap_err()
        .kind;
    assert!(matches!(marks_late, ErrorKind::EditStale(_)));

    let before = desk.everything(&ids);
    let accept = |mark| decide(mark, MarkState::Accepted);
    let unplaced = ErrorKind::MarkRefused(MarkRefused::Unplaced);
    let refused = desk.change(vec![accept(good.id), accept(lost.id)]);
    assert_eq!(refused.unwrap_err().kind, unplaced);
    let not_one = ErrorKind::MarkRefused(MarkRefused::NotASuggestion);
    let refused = desk.change(vec![accept(good.id), accept(remark.id)]);
    assert_eq!(refused.unwrap_err().kind, not_one);
    let refused = desk.change(vec![accept(good.id), accept(MarkId::random())]);
    let missing = ErrorKind::NotFound(NotFound::Mark);
    assert_eq!(refused.unwrap_err().kind, missing);
    assert_eq!(desk.everything(&ids), before, "一个字、一条记录都没有写");
}

#[test]
fn an_edited_acceptance_writes_the_editors_words() {
    let all = [Paragraph::body("秋夜的后园")];
    let desk = Desk::new(&all);
    let one = suggestion(at(&all[0], 3, 5), "院子");
    desk.add(vec![one.clone()]);
    desk.change(vec![MarkChange::Decide {
        decision: DecisionId::random(),
        mark: one.id,
        state: MarkState::Accepted,
        reason: Some("更顺".into()),
        applied: Some("小院".into()),
    }])
    .unwrap();
    assert_eq!(desk.text(&all[0]).text, "秋夜的小院");
    let mut reader = desk.0.book.read().unwrap();
    let thread = ReadMarkThread {
        manuscript: desk.0.manuscript,
        mark: one.id,
        after: None,
    };
    let (history, _) = wire::decisions(&mut reader, &thread).unwrap();
    let said: Vec<_> = history
        .items
        .iter()
        .map(|one| (one.state, one.reason.as_deref(), one.applied.as_deref()))
        .collect();
    assert_eq!(said, [(MarkState::Accepted, Some("更顺"), Some("小院"))]);
}

/// 插入类建议正好在注号处：字落在注号后面，和光标默认停的那一边、标记画的位置一致。
#[test]
fn an_insertion_at_a_note_goes_after_the_number() {
    let mut body = Paragraph::body("秋夜后园");
    let note = ParagraphId::random();
    body.set_anchors(&[Anchor {
        at: 2,
        what: Anchored::Note { note },
    }])
    .unwrap();
    let desk = Desk::new(std::slice::from_ref(&body));
    let insert = suggestion(at(&body, 2, 2), "的");
    let replace = suggestion(at(&body, 0, 2), "冬晚");
    desk.add(vec![insert.clone(), replace.clone()]);
    let before = desk.everything(&[insert.id, replace.id]);
    desk.change(vec![decide(insert.id, MarkState::Accepted)])
        .unwrap();
    let now = desk.text(&body);
    assert_eq!(now.text, "秋夜的后园");
    assert_eq!(now.anchors().unwrap()[0].at, 2, "注号还在原处，字在它后面");
    // 换掉注号前面的词，注号仍在新词后面。
    desk.change(vec![decide(replace.id, MarkState::Accepted)])
        .unwrap();
    let now = desk.text(&body);
    assert_eq!(now.text, "冬晚的后园");
    assert_eq!(now.anchors().unwrap()[0].at, 2);
    desk.undo();
    desk.undo();
    assert_eq!(desk.everything(&[insert.id, replace.id]), before);
}

#[test]
fn a_bundle_is_handled_as_one() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let parts = [comment(at(&all[0], 3, 5)), comment(at(&all[1], 0, 4))];
    let ids = parts.each_ref().map(|one| one.id);
    desk.add_as(Some(BundleId::random()), parts.to_vec())
        .unwrap();
    let states = || ids.map(|id| desk.mark(id).state);
    let listed = desk.list(WhichMarks::Matching {
        filter: everything_state(),
    });
    let bundles: Vec<_> = listed
        .iter()
        .map(|one| {
            one.bundle
                .as_ref()
                .map(|bundle| (bundle.place, bundle.size))
        })
        .collect();
    assert_eq!(bundles, [Some((Some(1), 2)), Some((Some(2), 2))]);

    // 处置其中一条就是处置整组；回复记在头一条上，从哪一条读都看得到。
    desk.change(vec![decide(ids[1], MarkState::Resolved)])
        .unwrap();
    assert_eq!(states(), [State::Resolved; 2]);
    let reply = MarkChange::Reply {
        reply: ReplyId::random(),
        mark: ids[1],
        body: "好".into(),
    };
    desk.change(vec![reply]).unwrap();
    let listed = desk.list(WhichMarks::Matching {
        filter: everything_state(),
    });
    let replies: Vec<_> = listed.iter().map(|one| one.replies).collect();
    assert_eq!(replies, [1, 1]);
    let mut reader = desk.0.book.read().unwrap();
    let thread = ReadMarkThread {
        manuscript: desk.0.manuscript,
        mark: ids[1],
        after: None,
    };
    let (found, _) = wire::replies(&mut reader, &thread).unwrap();
    assert_eq!(found.items[0].body, "好");
    drop(reader);

    // 删一条是删整组，撤销两条一起回来。
    desk.change(vec![MarkChange::Remove { mark: ids[0] }])
        .unwrap();
    assert_eq!(
        desk.ids(WhichMarks::Matching {
            filter: everything_state()
        }),
        []
    );
    desk.undo();
    assert_eq!(states(), [State::Resolved; 2]);
    desk.undo();
    assert_eq!(states(), [State::Open; 2]);
    // 跨段批注转不成一条修改建议：改法分不到两段上。
    let rewrite = MarkChange::Rewrite {
        mark: ids[0],
        kind: MarkKind::Suggestion,
        replacement: Some("改".into()),
        body: None,
    };
    assert!(desk.change(vec![rewrite]).is_err());
}

/// 同一组建议：有一处对不上，整组都不接受。
#[test]
fn a_bundle_of_suggestions_is_all_or_nothing() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let parts = [
        suggestion(at(&all[0], 0, 2), "冬夜"),
        suggestion(at(&all[1], 2, 4), "槐树"),
    ];
    let ids = parts.each_ref().map(|one| one.id);
    desk.add_as(Some(BundleId::random()), parts.to_vec())
        .unwrap();
    let whole = desk.everything(&ids);
    desk.change(vec![decide(ids[0], MarkState::Accepted)])
        .unwrap();
    assert_eq!(desk.text(&all[0]).text, "冬夜的后园");
    assert_eq!(desk.text(&all[1]).text, "两株槐树");
    assert_eq!(ids.map(|id| desk.mark(id).state), [State::Accepted; 2]);
    desk.undo();
    assert_eq!(desk.everything(&ids), whole);
    desk.typed(&all[1], 2, 3, "桃");
    let before = desk.everything(&ids);
    let refused = desk.change(vec![decide(ids[0], MarkState::Accepted)]);
    let unplaced = ErrorKind::MarkRefused(MarkRefused::Unplaced);
    assert_eq!(refused.unwrap_err().kind, unplaced);
    assert_eq!(desk.everything(&ids), before);
}

#[test]
fn a_batch_is_one_step_and_comes_back_whole() {
    let mut first = Paragraph::body("秋夜的后园里有树");
    first
        .set_anchors(&[Anchor {
            at: 5,
            what: Anchored::Note {
                note: ParagraphId::random(),
            },
        }])
        .unwrap();
    let all = [first, Paragraph::body("两株枣树")];
    let desk = Desk::new(&all);
    let marks = [
        suggestion(at(&all[0], 0, 2), "深秋的夜"),
        suggestion(at(&all[0], 3, 5), "园"),
        suggestion(at(&all[0], 7, 8), "枣树"),
        suggestion(at(&all[1], 0, 2), "二棵"),
        // 改同一处的另一条。
        suggestion(at(&all[0], 4, 5), "圃"),
        comment(at(&all[0], 5, 7)),
    ];
    let ids = marks.each_ref().map(|one| one.id);
    desk.add(marks.to_vec());
    let before = desk.everything(&ids);
    let steps = desk.history();
    let accept = |mark| decide(mark, MarkState::Accepted);

    // 互相盖住的两条一起接受：整批不做。
    let refused = desk.change(vec![accept(ids[1]), accept(ids[4])]);
    assert!(refused.is_err());
    assert_eq!(desk.everything(&ids), before);

    desk.change(ids[..4].iter().map(|&mark| accept(mark)).collect())
        .unwrap();
    assert_eq!(desk.text(&all[0]).text, "深秋的夜的园里有枣树");
    assert_eq!(desk.text(&all[1]).text, "二棵枣树");
    assert_eq!(desk.mark(ids[4]).conflict, Some(ids[1]));
    assert_eq!(desk.ids(WhichMarks::Conflicts), [ids[4]]);
    let after = desk.everything(&ids);
    let comment = desk.mark(ids[5]);
    assert!(comment.placed, "没碰到的批注跟着走");

    desk.undo();
    assert_eq!(desk.everything(&ids), before, "一步撤销，全部原样");
    assert_eq!(desk.history().0, steps.0, "整批只算一步");
    desk.redo();
    assert_eq!(desk.everything(&ids), after);
}

/// 一次接受几条的，先留一版改以前的样子，和处置在同一次写入里。一条的、只是拒绝的不留；整批没做成的，
/// 一版也不多。
#[test]
fn a_batch_first_keeps_the_manuscript_as_it_was() {
    let texts = ["秋夜的后园", "两株枣树", "一片雪"];
    let all = texts.map(Paragraph::body);
    let desk = Desk::new(&all);
    let [one, two, three, four] = [(0, 0, 2), (0, 3, 5), (1, 0, 2), (2, 0, 2)]
        .map(|(nth, start, end)| suggestion(at(&all[nth], start, end), "改"));
    for mark in [&one, &two] {
        desk.add(vec![mark.clone()]);
    }
    desk.add_as(Some(BundleId::random()), vec![three.clone(), four.clone()])
        .unwrap();
    let remark = comment(at(&all[0], 2, 3));
    desk.add(vec![remark.clone()]);
    let accept = |mark: &NewMark| decide(mark.id, MarkState::Accepted);

    // 有一条做不了：什么也不留下。
    let refused = desk.change(vec![accept(&one), accept(&two), accept(&remark)]);
    assert!(refused.is_err());
    assert_eq!(desk.versions(), []);

    let [rejected, resolved] = [
        decide(one.id, MarkState::Rejected),
        decide(remark.id, MarkState::Resolved),
    ];
    desk.change(vec![rejected, resolved]).unwrap();
    desk.change(vec![accept(&two)]).unwrap();
    assert_eq!(desk.versions(), [], "没有成批接受，不留");
    // 已经接受过的不算在这一批里。
    let done = desk.change(vec![accept(&two), decide(remark.id, MarkState::Open)]);
    done.unwrap();
    assert_eq!(desk.versions(), []);

    // 一组只点一下，改的也是几处。
    let before = ["秋夜的改", "两株枣树", "一片雪"].map(String::from);
    let receipt = desk.change(vec![accept(&three)]).unwrap();
    assert!(receipt.changed.iter().any(|one| one.area == Area::Versions));
    assert_eq!(desk.text(&all[1]).text, "改枣树");
    let kept = [(VersionKind::BeforeAccept, before.to_vec())];
    assert_eq!(desk.versions(), kept);
    // 撤销退回字和处置，留下的那一版还在。
    desk.undo();
    assert_eq!(desk.text(&all[1]).text, "两株枣树");
    assert_eq!(desk.versions(), kept);
}

/// 同一条标记有两种读法。给稿面和标记栏的（`wire`）报附近看得见的地方，只能拿来摆；导出和合并用
/// 库内的读法（`get`、`page`），拿到的是它真正记着的那一段、那几个字，拿附近的去导出就挂错了地方。
#[test]
fn the_screen_reads_a_nearby_place_and_export_reads_the_real_one() {
    let all = ["头一段", "第二段", "第三段"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let one = comment(at(&all[1], 1, 3));
    let kept = comment(at(&all[2], 0, 2));
    desk.add(vec![one.clone(), kept.clone()]);
    desk.commit(vec![EditChange::Remove {
        paragraph: all[1].id,
    }])
    .unwrap();

    let shown = desk.list(WhichMarks::Unplaced);
    assert_eq!(shown[0].position, at(&all[0], 3, 3), "前面那一段的末尾");
    let mut reader = desk.0.book.read().unwrap();
    let unplaced = Filter::Unplaced;
    let (real, _) = ai7_marks::page(&mut reader, desk.0.manuscript, unplaced, None).unwrap();
    drop(reader);
    assert_eq!(real.items[0], desk.mark(one.id));
    let real = &real.items[0];
    let place = (real.position, real.quote.as_str(), real.placed);
    assert_eq!(place, (at(&all[1], 1, 3), "二段", false));

    // 没有删掉的，两种读法是同一处。
    let all_shown = desk.list(WhichMarks::Matching {
        filter: everything_state(),
    });
    let shown = all_shown.iter().find(|one| one.id == kept.id).unwrap();
    assert_eq!(shown.position, desk.mark(kept.id).position);
}

#[test]
fn done_marks_are_not_counted_as_waiting_to_be_placed() {
    let all = [Paragraph::body("秋夜的后园里有树")];
    let desk = Desk::new(&all);
    let [kept, done, open] = [(0, 2), (3, 5), (7, 8)].map(|(a, b)| comment(at(&all[0], a, b)));
    desk.add(vec![kept.clone(), done.clone(), open.clone()]);
    desk.change(vec![decide(done.id, MarkState::Resolved)])
        .unwrap();
    desk.typed(&all[0], 3, 4, "前");
    desk.typed(&all[0], 7, 8, "草");
    assert_eq!(desk.ids(WhichMarks::Unplaced), [open.id]);
    assert_eq!(desk.counts().unplaced, 1);
    // 重新打开以后，原文还是不在，这才算。
    desk.change(vec![decide(done.id, MarkState::Open)]).unwrap();
    assert_eq!(desk.counts().unplaced, 2);
    let mut expected = vec![done.id, open.id];
    expected.sort();
    assert_eq!(desk.ids(WhichMarks::Unplaced), expected);
}

/// 段没了，旁边有一模一样的一段：不挪过去，列为待重定位。
#[test]
fn a_mark_never_picks_a_look_alike_paragraph() {
    let all = ["秋夜的后园里有树", "秋夜的后园里有树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let one = suggestion(at(&all[1], 3, 5), "院子");
    desk.add(vec![one.clone()]);
    desk.commit(vec![EditChange::Remove {
        paragraph: all[1].id,
    }])
    .unwrap();
    let mark = desk.mark(one.id);
    assert_eq!((mark.placed, mark.position), (false, at(&all[1], 3, 5)));
    assert_eq!(desk.ids(WhichMarks::Unplaced), [one.id]);
    let listed = desk.ids(WhichMarks::Matching {
        filter: everything_state(),
    });
    assert_eq!(listed, [one.id], "段停用了，条件列表里也还有它");
}

#[test]
fn the_editor_adds_marks_as_one_step() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let parts = [comment(at(&all[0], 3, 5)), comment(at(&all[1], 0, 2))];
    let ids = parts.each_ref().map(|one| one.id);
    let empty = desk.everything(&ids);
    desk.add_as(Some(BundleId::random()), parts.to_vec())
        .unwrap();
    assert_eq!(desk.mark(ids[0]).source, Source::Editor);
    let added = desk.everything(&ids);
    desk.undo();
    assert_eq!(desk.everything(&ids), empty);
    desk.redo();
    assert_eq!(desk.everything(&ids), added);
}

/// 条件列表按在稿件里的先后，跨页不重不漏；“下一条”往前往后都找得到。
#[test]
fn lists_follow_the_manuscript_and_match_the_counts() {
    let all: Vec<_> = (0..30)
        .map(|_| Paragraph::body("秋夜的后园里有两株枣树"))
        .collect();
    let desk = Desk::new(&all);
    let marks: Vec<_> = all
        .iter()
        .flat_map(|one| (0..10).map(move |nth| comment(at(one, nth, nth + 1))))
        .collect();
    let mut backwards = marks.clone();
    backwards.reverse();
    desk.add(backwards);
    let filter = MarkFilter {
        states: vec![MarkState::Open],
        kinds: vec![MarkKind::Comment],
        origins: vec![MarkOrigin::Editor],
    };
    let which = WhichMarks::Matching {
        filter: filter.clone(),
    };
    let ids: Vec<_> = marks.iter().map(|one| one.id).collect();
    assert_eq!(desk.ids(which.clone()), ids);
    let counted: u32 = desk.counts().marks.iter().map(|one| one.count).sum();
    assert_eq!(counted as usize, ids.len());
    let nobody = WhichMarks::Matching {
        filter: MarkFilter {
            origins: vec![MarkOrigin::Model],
            ..filter.clone()
        },
    };
    assert_eq!(desk.ids(nobody), []);

    let from = at(&all[3], 9, 9);
    assert_eq!(desk.next(from, false, filter.clone()), Some(ids[40]));
    let from = at(&all[3], 0, 0);
    assert_eq!(desk.next(from, true, filter.clone()), Some(ids[29]));
    assert_eq!(desk.next(at(&all[29], 9, 9), false, filter.clone()), None);
    assert_eq!(desk.next(at(&all[0], 0, 0), true, filter), None);
}

/// 恢复旧版退回来的：从最近一次还没返回、之后又没有再处置过的恢复算出来。
#[test]
fn a_returned_mark_says_why_until_it_is_handled_again() {
    let all = [Paragraph::body("秋夜的后园")];
    let desk = Desk::new(&all);
    let one = suggestion(at(&all[0], 3, 5), "院子");
    desk.add(vec![one.clone()]);
    let returned = || {
        let listed = desk.list(WhichMarks::Matching {
            filter: everything_state(),
        });
        listed[0].returned
    };
    assert_eq!(returned(), None);
    let kept = VersionId::random();
    let restore = RestoreId::random();
    let (manuscript, mark) = (desk.0.manuscript, one.id);
    desk.0.sql(&format!(
        "INSERT INTO restores (id, manuscript, kind, target, kept, text_version, marks_version,
                               last_decision)
         VALUES ('{restore}', '{manuscript}', 'restore', '{kept}', '{kept}', 1, 1,
                 (SELECT coalesce(max(seq), 0) FROM mark_decisions));
         INSERT INTO restore_marks (restore, mark, effect, before, after)
         VALUES ('{restore}', '{mark}', 'reopened', '{{}}', '{{}}');"
    ));
    let why = Some(MarkReturned {
        why: ReturnedWhy::Accepted,
        kept,
    });
    assert_eq!(returned(), why);
    desk.change(vec![decide(one.id, MarkState::Rejected)])
        .unwrap();
    assert_eq!(returned(), None, "又处置过了");
    // 撤销以后，那次处置不算数。
    desk.undo();
    assert_eq!(returned(), why);
    let back = RestoreId::random();
    desk.0.sql(&format!(
        "INSERT INTO restores (id, manuscript, kind, target, kept, returns, text_version,
                               marks_version, last_decision)
         VALUES ('{back}', '{manuscript}', 'return', '{kept}', '{kept}', '{restore}', 1, 1, 0);"
    ));
    assert_eq!(returned(), None, "从那次恢复返回了");
}

/// 只回复：记下来，但撤销历史里没有这一步。
#[test]
fn a_reply_is_not_something_to_undo() {
    let all = [Paragraph::body("秋夜")];
    let desk = Desk::new(&all);
    let one = comment(at(&all[0], 0, 2));
    desk.add(vec![one.clone()]);
    let step = desk.history().0;
    let reply = MarkChange::Reply {
        reply: ReplyId::random(),
        mark: one.id,
        body: "好".into(),
    };
    desk.change(vec![reply]).unwrap();
    assert_eq!(desk.history().0, step);
}

#[test]
fn a_late_version_is_reported_by_its_partition() {
    let all = [Paragraph::body("秋夜")];
    let desk = Desk::new(&all);
    let one = comment(at(&all[0], 0, 2));
    desk.add(vec![one.clone()]);
    let request = ChangeMarks {
        base: DataVersion(0),
        ..desk.request(vec![decide(one.id, MarkState::Resolved)])
    };
    let late = desk.submit(WriteId::random(), &request).unwrap_err();
    assert_eq!(late.kind, stale(Area::Marks, 0, 1));
}

/// 一次写入改了几段，正文只涨一版：问“改了哪几段”要一段不少。少一段，稿面上留着旧字，
/// 接着打字就改到库里别的字上。
#[test]
fn a_write_that_touched_several_paragraphs_reports_all_of_them() {
    let all = ["信看了半天", "又看了半天", "再看半天", "不相干", "半天"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let marks = [0, 1, 2].map(|nth| suggestion(at(&all[nth], 0, 1), "旧信"));
    desk.add(marks.to_vec());
    let group = [(0, 2), (4, 0)].map(|(nth, at_)| suggestion(at(&all[nth], at_, at_ + 1), "很久"));
    desk.add_as(Some(BundleId::random()), group.to_vec())
        .unwrap();

    let start = (desk.version(Area::Text), desk.paragraphs());
    desk.change(
        marks
            .iter()
            .map(|one| decide(one.id, MarkState::Accepted))
            .collect(),
    )
    .unwrap();
    desk.reports_all_since(start.0, &start.1);
    assert_eq!(desk.changed_since(start.0).len(), 3);

    let grouped = (desk.version(Area::Text), desk.paragraphs());
    desk.change(vec![decide(group[0].id, MarkState::Accepted)])
        .unwrap();
    desk.reports_all_since(grouped.0, &grouped.1);
    assert_eq!(desk.changed_since(grouped.0).len(), 2);
    // 隔了几次写入的也一样。
    desk.reports_all_since(start.0, &start.1);

    let before_undo = (desk.version(Area::Text), desk.paragraphs());
    desk.undo();
    desk.reports_all_since(before_undo.0, &before_undo.1);
    desk.undo();
    desk.reports_all_since(before_undo.0, &before_undo.1);
    desk.redo();
    desk.reports_all_since(before_undo.0, &before_undo.1);
    desk.reports_all_since(start.0, &start.1);
}

/// 整段删掉的标记读出来时报在原处前面那一段的末尾：看那一段时带得出来，往下走也过得去。
#[test]
fn a_mark_on_a_removed_paragraph_is_read_where_it_was() {
    let all = ["头一段", "第二段", "第三段", "第四段", "第五段", "第六段"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let marks = [0, 1, 2, 4].map(|nth| comment(at(&all[nth], 0, 2)));
    desk.add(marks.to_vec());
    let [head, second, third, fifth] = marks.each_ref().map(|one| one.id);
    let remove = |nth: usize| EditChange::Remove {
        paragraph: all[nth].id,
    };
    desk.commit(vec![remove(1), remove(2)]).unwrap();

    let on = |nth: usize| {
        desk.list(WhichMarks::Paragraphs {
            paragraphs: vec![all[nth].id],
        })
    };
    let found = on(0);
    assert_eq!(
        found.iter().map(|one| one.id).collect::<Vec<_>>(),
        [head, second, third]
    );
    for gone in &found[1..] {
        assert_eq!(gone.position, at(&all[0], 3, 3));
        assert!(!gone.placed);
        let quote = if gone.id == second {
            "第二"
        } else {
            "第三"
        };
        assert_eq!(gone.quote, quote);
    }
    assert_eq!(on(3), []);
    // 库里记的没有动，撤销照原样回来。
    assert_eq!(desk.mark(second).position.paragraph, all[1].id);

    let any = everything_state();
    let after = desk.next(found[2].position, false, any.clone());
    assert_eq!(after, Some(fifth));
    let back = desk.next(at(&all[4], 0, 2), true, any.clone());
    assert!(back == Some(second) || back == Some(third));
    assert_eq!(desk.next(found[0].position, false, any), Some(second));

    // 第一段也删掉：报在后面那一段的开头。
    desk.commit(vec![remove(0)]).unwrap();
    let found = on(3);
    assert_eq!(found.len(), 3);
    assert!(found.iter().all(|one| one.position == at(&all[3], 0, 0)));

    desk.undo();
    desk.undo();
    assert_eq!(desk.mark(second).position, at(&all[1], 0, 2));
    assert!(desk.mark(second).placed);
}

/// 一批几千条：每条的耗时不随这一批有多少条变。按平方变慢的话，8 倍的条数要 64 倍的时间。
#[test]
fn accepting_a_large_batch_takes_time_in_line_with_its_size() {
    let took = |count: usize| {
        let all: Vec<_> = (0..count)
            .map(|_| Paragraph::body("秋夜的后园里有树"))
            .collect();
        let desk = Desk::new(&all);
        let marks: Vec<_> = all
            .iter()
            .map(|one| suggestion(at(one, 3, 5), "院子"))
            .collect();
        desk.add(marks.clone());
        let request = desk.request(
            marks
                .iter()
                .map(|one| decide(one.id, MarkState::Accepted))
                .collect(),
        );
        let start = std::time::Instant::now();
        desk.submit(WriteId::random(), &request).unwrap();
        start.elapsed()
    };
    let small = took(250).min(took(250));
    let large = took(2000).min(took(2000));
    let ratio = large.as_secs_f64() / small.as_secs_f64();
    println!("250 条 {small:?}，2000 条 {large:?}，比值 {ratio:.1}");
    assert!(ratio < 16.0, "比值 {ratio:.1}");
}
