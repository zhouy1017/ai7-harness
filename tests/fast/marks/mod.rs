//! 标记的读写：位置和原文由稿件说了算，对不上就待重定位，不猜、不丢。

mod handling;
mod random;
mod refusals;
mod resent;

use ai7_manuscript::{
    edit,
    paragraphs::{Paragraph, ParagraphChange},
};
use ai7_marks::*;
use ai7_protocol::{
    error::*,
    ids::*,
    message::{Area, DataVersion, WriteReceipt},
    ops::manuscript::{CommitEdit, EditChange, TextChange},
    position::Position,
};
use rusqlite::Connection;
use serde_json::Value;

use super::manuscript::{Fixture, send, stale, submit};

fn at(paragraph: &Paragraph, start: u32, end: u32) -> Position {
    Position {
        paragraph: paragraph.id,
        start,
        end,
    }
}

fn new(anchor: Anchor) -> NewMark {
    NewMark {
        id: MarkId::random(),
        kind: Kind::Comment,
        anchor,
        replacement: None,
        body: Some("这里再想想".into()),
        finding: None,
        round: None,
        source: Source::Editor,
        created_at: None,
    }
}

fn comment(paragraph: &Paragraph, start: u32, end: u32) -> NewMark {
    new(Anchor::At(at(paragraph, start, end)))
}

impl Fixture {
    fn add(&self, text: u64, marks: Vec<NewMark>) -> Result<WriteReceipt, ServiceError> {
        let add = AddMarks {
            manuscript: self.manuscript,
            text: DataVersion(text),
            marks,
        };
        submit!(&self.book, WriteId::random(), add, ai7_marks::add)
    }

    fn change_marks(
        &self,
        base: u64,
        changes: Vec<MarkChange>,
    ) -> Result<WriteReceipt, ServiceError> {
        let change = ChangeMarks {
            manuscript: self.manuscript,
            base: DataVersion(base),
            changes,
        };
        submit!(&self.book, WriteId::random(), change, ai7_marks::change)
    }

    fn mark(&self, mark: MarkId) -> Mark {
        get(&self.book.read().unwrap(), mark).unwrap()
    }

    fn list(&self, filter: Filter<'_>) -> Vec<MarkId> {
        let mut reader = self.book.read().unwrap();
        let (page, _) = page(&mut reader, self.manuscript, filter, None).unwrap();
        assert_eq!((page.unreadable, page.next), (vec![], None));
        page.items.iter().map(|one| one.id).collect()
    }

    fn unplaced(&self) -> (Vec<MarkId>, u32) {
        let mut reader = self.book.read().unwrap();
        let (counts, _) = counts(&mut reader, self.manuscript).unwrap();
        drop(reader);
        (self.list(Filter::Unplaced), counts.unplaced)
    }

    fn rewrite(&self, base: u64, paragraph: &Paragraph, text: &str) {
        let changed = Paragraph {
            text: text.into(),
            ..paragraph.clone()
        };
        self.change(base, vec![ParagraphChange::Replace(changed)])
            .unwrap();
    }
}

#[test]
fn a_mark_keeps_the_place_and_the_real_words() {
    let paragraph = Paragraph::body("𠮷田说：e\u{301}“不去。”");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let suggestion = NewMark {
        kind: Kind::Suggestion,
        replacement: Some("不走".into()),
        finding: Some(FindingId::random()),
        source: Source::Model {
            name: "某模型".into(),
            tier: Some(Tier::High),
        },
        created_at: Some(1_700_000_000),
        ..comment(&paragraph, 8, 10)
    };
    // 落在组合字符中间的，扩到完整的字。
    let inside = comment(&paragraph, 5, 6);
    let receipt = fixture
        .add(1, vec![suggestion.clone(), inside.clone()])
        .unwrap();
    let changed = &receipt.changed[0];
    assert_eq!(
        (changed.area, changed.version),
        (Area::Marks, DataVersion(1))
    );
    let expected = Mark {
        id: suggestion.id,
        kind: Kind::Suggestion,
        position: at(&paragraph, 8, 10),
        placed: true,
        conflict: None,
        quote: "不去".into(),
        replacement: suggestion.replacement,
        body: suggestion.body,
        state: State::Open,
        finding: suggestion.finding,
        round: None,
        source: suggestion.source,
        bundle: None,
        created_at: 1_700_000_000,
    };
    assert_eq!(fixture.mark(suggestion.id), expected);
    let inside = fixture.mark(inside.id);
    assert_eq!(inside.position, at(&paragraph, 5, 7));
    assert_eq!(inside.quote, "e\u{301}");
}

#[test]
fn a_place_that_does_not_exist_is_refused_with_everything_else() {
    let paragraph = Paragraph::body("𠮷田");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let bad = |problem| ErrorKind::PositionInvalid(PositionInvalid::BadRange { problem });
    let refused = ErrorKind::MarkRefused(MarkRefused::NotASuggestion);
    for (mark, expected) in [
        (
            comment(&paragraph, 1, 3),
            bad(PositionProblem::SplitsSurrogate),
        ),
        (comment(&paragraph, 2, 9), bad(PositionProblem::OutOfBounds)),
        (comment(&paragraph, 3, 2), bad(PositionProblem::Reversed)),
        (
            comment(&Paragraph::body("别处"), 0, 1),
            ErrorKind::PositionInvalid(PositionInvalid::NoSuchParagraph),
        ),
        (
            NewMark {
                replacement: Some("批注不能带改法".into()),
                ..comment(&paragraph, 0, 2)
            },
            refused.clone(),
        ),
        (
            NewMark {
                kind: Kind::Suggestion,
                ..comment(&paragraph, 0, 2)
            },
            refused,
        ),
    ] {
        let good = comment(&paragraph, 0, 2);
        let error = fixture.add(1, vec![good, mark]).unwrap_err();
        assert_eq!(error.kind, expected);
    }
    assert_eq!(fixture.list(Filter::On(&[paragraph.id])), []);
}

/// 稿件改了：没碰到的照常；原文对不上的，读出来就说待重定位，记下以后清单和计数里也有。
#[test]
fn a_mark_whose_words_are_gone_says_so_and_is_never_guessed() {
    let all = ["秋夜的后园", "两株枣树", "雪"].map(Paragraph::body);
    let fixture = Fixture::new(&all);
    let marks = [
        comment(&all[0], 3, 5),
        comment(&all[1], 2, 4),
        comment(&all[2], 0, 1),
    ];
    let ids = [marks[0].id, marks[1].id, marks[2].id];
    fixture.add(1, marks.to_vec()).unwrap();

    // 第一段前面加了字，后园挪了位置；第二段标记后面加字，没碰到；第三段删掉。
    fixture.rewrite(1, &all[0], "很冷的秋夜的后园");
    fixture.rewrite(2, &all[1], "两株枣树。");
    fixture
        .change(3, vec![ParagraphChange::Remove(all[2].id)])
        .unwrap();
    let placed = || ids.map(|id| fixture.mark(id).placed);
    assert_eq!(placed(), [false, true, false]);
    let lost = fixture.mark(ids[0]);
    assert_eq!(
        (lost.quote.as_str(), lost.position),
        ("后园", at(&all[0], 3, 5))
    );

    let (manuscript, touched) = (fixture.manuscript, all.each_ref().map(|one| one.id));
    let found = fixture
        .book
        .run(move |write| recheck(write, manuscript, &touched))
        .unwrap();
    assert_eq!(found, 2);
    let mut expected = vec![ids[0], ids[2]];
    expected.sort();
    assert_eq!(fixture.unplaced(), (expected, 2));

    // 编辑重新定位以后，原文是新位置上的。依据的稿件版本过期就不收。
    let place = |text| {
        vec![MarkChange::Place {
            mark: ids[0],
            position: at(&all[0], 6, 8),
            text: DataVersion(text),
        }]
    };
    assert_eq!(
        fixture.change_marks(2, place(1)).unwrap_err().kind,
        stale(Area::Text, 1, 4)
    );
    fixture.change_marks(2, place(4)).unwrap();
    let found = fixture.mark(ids[0]);
    assert!(found.placed);
    assert_eq!(found.quote, "后园");
    assert_eq!(fixture.unplaced(), (vec![ids[2]], 1));
}

/// 改稿和挪标记在同一次写入里：没碰到的跟着走，碰到的说待重定位；记下的前后样子足够整步退回去。
#[test]
fn marks_follow_an_edit_and_can_be_put_back() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let fixture = Fixture::new(&all);
    let marks = [
        comment(&all[0], 0, 2),
        comment(&all[0], 3, 5),
        comment(&all[1], 0, 2),
    ];
    let ids = marks.each_ref().map(|one| one.id);
    fixture.add(1, marks.to_vec()).unwrap();
    let before = ids.map(|id| fixture.mark(id));

    let change = |start, end, text: &str| {
        EditChange::Text(TextChange {
            paragraph: all[0].id,
            start,
            end,
            text: text.into(),
            before_anchors: false,
        })
    };
    let edit = CommitEdit {
        manuscript: fixture.manuscript,
        base: DataVersion(1),
        intent: IntentId::random(),
        // 前面加字，再改掉第一条标着的字。
        changes: vec![change(0, 0, "很冷的"), change(3, 4, "春")],
    };
    let (keep, kept) = std::sync::mpsc::channel();
    let intent = edit.intent.to_string();
    let params = serde_json::to_value(&edit).unwrap();
    let receipt = send(&fixture.book, WriteId::random(), params, move |write| {
        let edited = edit::commit_edit(write, &edit)?;
        let steps = follow(write, &edited)?;
        edit::log(write, &edited, &steps)?;
        keep.send(steps).unwrap();
        Ok(())
    })
    .unwrap();
    let areas: Vec<_> = receipt.changed.iter().map(|one| one.area).collect();
    assert_eq!(areas, [Area::Text, Area::Marks]);
    let steps = kept.recv().unwrap();
    assert_eq!(steps.len(), 2);
    let after = ids.map(|id| fixture.mark(id));
    assert_eq!((after[0].placed, after[0].quote.as_str()), (false, "秋夜"));
    assert_eq!(after[1].position, at(&all[0], 6, 8));
    assert!(after[1].placed);
    assert_eq!(after[2], before[2]);

    // 日志里是一步，字和标记都在。
    let logged: Vec<(String, String)> = {
        let reader = fixture.book.read().unwrap();
        let mut query = reader
            .prepare(
                "SELECT e.intent, s.kind FROM edits AS e JOIN edit_steps AS s ON s.edit = e.seq
                 ORDER BY s.step",
            )
            .unwrap();
        let rows = query.query_map([], |row| Ok((row.get(0)?, row.get(1)?)));
        rows.unwrap().map(Result::unwrap).collect()
    };
    let kinds: Vec<_> = logged.iter().map(|one| one.1.as_str()).collect();
    assert_eq!(kinds, ["text", "text", "mark", "mark"]);
    assert!(logged.iter().all(|one| one.0 == intent));

    fixture.rewrite(2, &all[0], "秋夜的后园");
    let manuscript = fixture.manuscript;
    let again = fixture
        .book
        .run(move |write| put_back(write, manuscript, &steps))
        .unwrap();
    assert_eq!(ids.map(|id| fixture.mark(id)), before);
    // 再退一次就是重做。
    fixture.rewrite(3, &all[0], "很冷的春夜的后园");
    fixture
        .book
        .run(move |write| put_back(write, manuscript, &again))
        .unwrap();
    assert_eq!(ids.map(|id| fixture.mark(id)), after);
}

/// 一条批注跨两段：每段各挂一条，记着是同一条的第几部分。旧库带来的组也认得。
#[test]
fn marks_that_belong_together_say_so() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let fixture = Fixture::new(&all);
    let marks = [
        comment(&all[0], 3, 5),
        comment(&all[1], 0, 4),
        comment(&all[1], 1, 2),
    ];
    let ids = marks.each_ref().map(|one| one.id);
    fixture.add(1, marks.to_vec()).unwrap();
    let (manuscript, id) = (fixture.manuscript, BundleId::random());
    let together = [(ids[0], Some(1)), (ids[1], Some(2))];
    fixture
        .book
        .run(move |write| bundle(write, manuscript, id, &together))
        .unwrap();
    let old = BundleId::random();
    fixture.sql(&format!(
        "UPDATE marks SET source = json_set(source, '$.legacy', json('{{\"group\":{{\"id\":\"{old}\"}}}}'))
         WHERE id = '{}'",
        ids[2]
    ));
    let found = ids.map(|id| fixture.mark(id).bundle);
    let part = |id, place| Some(Bundle { id, place });
    assert_eq!(
        found,
        [part(id, Some(1)), part(id, Some(2)), part(old, None)]
    );
    assert_eq!(fixture.mark(ids[0]).source, Source::Editor);
}

/// 旧库带来的标记自带原文：对得上的放好，对不上的、段已经不在的，收下待重定位。
#[test]
fn remembered_marks_are_checked_and_none_is_lost() {
    let paragraph = Paragraph::body("秋夜的后园");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let elsewhere = Paragraph::body("早就删掉了");
    let remembered = |paragraph: &Paragraph, start, end, quote: &str| {
        new(Anchor::Remembered {
            position: at(paragraph, start, end),
            quote: quote.into(),
        })
    };
    let marks = [
        remembered(&paragraph, 0, 2, "秋夜"),
        remembered(&paragraph, 0, 2, "春夜"),
        remembered(&paragraph, 90, 92, "后园"),
        remembered(&elsewhere, 0, 2, "早就"),
    ];
    fixture.add(1, marks.to_vec()).unwrap();
    let found = marks.map(|one| fixture.mark(one.id));
    assert_eq!(
        found.clone().map(|one| one.placed),
        [true, false, false, false]
    );
    assert_eq!(
        found.map(|one| one.quote),
        ["秋夜", "春夜", "后园", "早就"].map(String::from)
    );
    assert_eq!(fixture.unplaced().1, 3);
}

/// 接受时写进稿件的是哪几个字，跟着标记记一份：编辑没有改过的是建议自己的字。别的处置去掉它，来历不动。
#[test]
fn the_words_an_acceptance_writes_stay_on_the_mark() {
    let paragraph = Paragraph::body("秋夜的后园");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let mark = NewMark {
        kind: Kind::Suggestion,
        replacement: Some("院子".into()),
        ..comment(&paragraph, 3, 5)
    };
    fixture.add(1, vec![mark.clone()]).unwrap();
    let source = || -> Value {
        let reader = fixture.book.read().unwrap();
        let source: String = reader
            .query_row("SELECT source FROM marks", [], |row| row.get(0))
            .unwrap();
        serde_json::from_str(&source).unwrap()
    };
    let plain = source();
    let states = [
        (State::Accepted, None, Some("院子")),
        (State::Accepted, Some("小院"), Some("小院")),
        (State::Rejected, None, None),
        (State::Accepted, Some(""), Some("")),
        (State::Open, None, None),
    ];
    for (nth, (state, applied, words)) in states.into_iter().enumerate() {
        let decision = MarkChange::Decide(Decision {
            id: DecisionId::random(),
            mark: mark.id,
            state,
            reason: None,
            applied: applied.map(str::to_owned),
            at: None,
        });
        fixture
            .change_marks(nth as u64 + 1, vec![decision])
            .unwrap();
        let mut now = source();
        let kept = now.as_object_mut().unwrap().remove("words");
        assert_eq!(kept, words.map(Value::from), "{state:?} {applied:?}");
        assert_eq!(now, plain);
    }
}

#[test]
fn a_late_change_is_a_conflict_and_changes_nothing() {
    let paragraph = Paragraph::body("秋夜");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let mark = comment(&paragraph, 0, 2);
    fixture.add(1, vec![mark.clone()]).unwrap();
    let decide = |state, reason: &str| {
        MarkChange::Decide(Decision {
            id: DecisionId::random(),
            mark: mark.id,
            state,
            reason: Some(reason.into()),
            applied: None,
            at: None,
        })
    };
    let receipt = fixture
        .change_marks(1, vec![decide(State::Resolved, "看过了")])
        .unwrap();
    assert_eq!(receipt.changed[0].version, DataVersion(2));
    let late = fixture.change_marks(1, vec![decide(State::Rejected, "盖掉")]);
    assert_eq!(late.unwrap_err().kind, stale(Area::Marks, 1, 2));
    // 稿件改过，按旧稿给的位置也不收。
    fixture.rewrite(1, &paragraph, "春夜");
    let old = fixture.add(1, vec![comment(&paragraph, 0, 1)]);
    assert_eq!(old.unwrap_err().kind, stale(Area::Text, 1, 2));
    // 一条不在，同一次里的都不写。
    let nobody = MarkChange::Remove(MarkId::random());
    let missing = ErrorKind::NotFound(NotFound::Mark);
    let refused = fixture.change_marks(2, vec![decide(State::Open, "重开"), nobody]);
    assert_eq!(refused.unwrap_err().kind, missing);
    let read = get(&fixture.book.read().unwrap(), MarkId::random());
    assert_eq!(read.unwrap_err().kind, missing);
    assert_eq!(fixture.mark(mark.id).state, State::Resolved);
    let reader = fixture.book.read().unwrap();
    let history = decisions(&reader, mark.id, None).unwrap().items;
    let reasons: Vec<_> = history.iter().map(|one| one.reason.as_deref()).collect();
    assert_eq!(reasons, [Some("看过了")]);
}

#[test]
fn a_comment_can_be_answered_turned_into_a_suggestion_and_removed() {
    let paragraph = Paragraph::body("秋夜");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let mark = comment(&paragraph, 0, 2);
    fixture.add(1, vec![mark.clone()]).unwrap();
    let reply = Reply {
        id: ReplyId::random().to_string(),
        mark: mark.id,
        author: "自拟作者".into(),
        body: "改成春夜吧".into(),
        at: Some(1_700_000_000),
    };
    let rewrite = MarkChange::Rewrite {
        mark: mark.id,
        kind: Kind::Suggestion,
        replacement: Some("春夜".into()),
        body: None,
    };
    fixture
        .change_marks(1, vec![MarkChange::Reply(reply.clone()), rewrite])
        .unwrap();
    let now = fixture.mark(mark.id);
    assert_eq!((now.kind, now.body), (Kind::Suggestion, None));
    assert_eq!(now.replacement.as_deref(), Some("春夜"));
    let suggestions = Filter::Of(State::Open, Kind::Suggestion);
    assert_eq!(fixture.list(suggestions), [mark.id]);

    fixture
        .change_marks(2, vec![MarkChange::Remove(mark.id)])
        .unwrap();
    assert_eq!(fixture.list(suggestions), []);
    let reader = fixture.book.read().unwrap();
    assert_eq!(replies(&reader, mark.id, None).unwrap().items, [reply]);
}

/// 一个窗口里的标记按稿件先后分页，跨段、同一位置的都不重不漏。
#[test]
fn a_window_is_read_page_by_page_in_reading_order() {
    let all: Vec<_> = (0..30)
        .map(|_| Paragraph::body("秋夜的后园里有两株枣树"))
        .collect();
    let fixture = Fixture::new(&all);
    let marks: Vec<_> = all
        .iter()
        .flat_map(|one| (0..15).map(move |nth| comment(one, nth / 3, nth / 3 + 1)))
        .collect();
    let mut backwards = marks.clone();
    backwards.reverse();
    fixture.add(1, backwards).unwrap();
    // 窗口外的不给。
    let window: Vec<_> = all[..29].iter().map(|one| one.id).collect();
    let mut reader = fixture.book.read().unwrap();
    let (mut got, mut after, mut sizes) = (Vec::new(), None, Vec::new());
    loop {
        let filter = Filter::On(&window);
        let (page, _) = page(&mut reader, fixture.manuscript, filter, after.as_ref()).unwrap();
        sizes.push(page.items.len());
        got.extend(page.items);
        after = page.next;
        if after.is_none() {
            break;
        }
    }
    assert_eq!(sizes, [200, 200, 35]);
    let places: Vec<_> = got
        .iter()
        .map(|one| {
            let nth = window.iter().position(|id| *id == one.position.paragraph);
            (nth, one.position.start, one.id)
        })
        .collect();
    assert!(places.is_sorted());
    let mut ids: Vec<_> = got.iter().map(|one| one.id).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 435);

    let (counts, _) = counts(&mut reader, fixture.manuscript).unwrap();
    assert_eq!(
        counts.marks,
        [(State::Open, Kind::Comment, Some(Origin::Editor), 450)]
    );
}

/// 坏一条只少一条；只拿走这一个书库，标记的来源照样看得懂。
#[test]
fn a_mark_needs_no_other_store_and_a_broken_one_hides_only_itself() {
    let paragraph = Paragraph::body("秋夜");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let source = Source::Author {
        name: "自拟作者".into(),
    };
    let good = NewMark {
        source: source.clone(),
        ..comment(&paragraph, 0, 2)
    };
    let mut broken: Vec<_> = (0..3).map(|_| comment(&paragraph, 1, 2)).collect();
    broken.sort_by_key(|one| one.id);
    let mut all = broken.clone();
    all.push(good.clone());
    fixture.add(1, all).unwrap();
    fixture.sql(&format!(
        "UPDATE marks SET source = '不是 JSON' WHERE id = '{}';
         UPDATE marks SET state = '没见过' WHERE id = '{}';
         UPDATE marks SET format = 2 WHERE id = '{}';",
        broken[0].id, broken[1].id, broken[2].id
    ));
    fixture.shelf.close(|_| Ok(())).unwrap();
    let alone = fixture.path.join("只拿走这一个.sqlite");
    let store = fixture.path.join(format!("books/{}.sqlite", fixture.id));
    std::fs::copy(store, &alone).unwrap();
    let mut book = Connection::open(alone).unwrap();
    let window = [paragraph.id];
    let filter = Filter::On(&window);
    let (page, _) = page(&mut book, fixture.manuscript, filter, None).unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(
        (page.items[0].id, &page.items[0].source),
        (good.id, &source)
    );
    let expected: Vec<_> = broken.iter().map(|one| one.id.to_string()).collect();
    assert_eq!(page.unreadable, expected);
}

/// 两条建议改同一处，接受一条，另一条说得出和谁冲突；撤销接受就不冲突了，重新定位也是。
#[test]
fn the_other_suggestion_for_the_same_words_is_in_conflict() {
    let paragraph = Paragraph::body("秋夜的后园里有两株树");
    let fixture = Fixture::new(std::slice::from_ref(&paragraph));
    let suggest = |start, end| NewMark {
        kind: Kind::Suggestion,
        replacement: Some("改".into()),
        ..comment(&paragraph, start, end)
    };
    let (taken, rival, far) = (suggest(0, 2), suggest(1, 3), suggest(8, 10));
    let (remark, refused) = (comment(&paragraph, 0, 2), suggest(0, 1));
    let [taken_id, rival_id, far_id, remark_id, refused_id] =
        [&taken, &rival, &far, &remark, &refused].map(|one| one.id);
    fixture
        .add(1, vec![taken, rival, far, remark, refused])
        .unwrap();
    let decide = |mark, state| {
        MarkChange::Decide(Decision {
            id: DecisionId::random(),
            mark,
            state,
            reason: None,
            applied: None,
            at: None,
        })
    };
    let reject = decide(refused_id, State::Rejected);
    fixture.change_marks(1, vec![reject]).unwrap();

    let edit = CommitEdit {
        manuscript: fixture.manuscript,
        base: DataVersion(1),
        intent: IntentId::random(),
        changes: vec![EditChange::Text(TextChange {
            paragraph: paragraph.id,
            start: 0,
            end: 2,
            text: "冬天".into(),
            before_anchors: false,
        })],
    };
    let steps = fixture
        .book
        .run(move |write| {
            let edited = edit::commit_edit(write, &edit)?;
            let moved = follow(write, &edited)?;
            clash(write, taken_id, moved)
        })
        .unwrap();
    let state = |id| {
        let mark = fixture.mark(id);
        (mark.placed, mark.conflict)
    };
    assert_eq!(state(rival_id), (false, Some(taken_id)));
    assert_eq!(state(far_id), (true, None));
    assert_eq!(state(remark_id), (false, None), "批注是待重定位");
    assert_eq!(state(refused_id), (false, None), "处置过的不再冲突");
    assert_eq!(state(taken_id).1, None);
    assert_eq!(fixture.mark(rival_id).source, Source::Editor);
    let listed = |fixture: &Fixture| {
        let (counts, _) = counts(&mut fixture.book.read().unwrap(), fixture.manuscript).unwrap();
        let unplaced = fixture.unplaced();
        assert_eq!(unplaced.0.len(), unplaced.1 as usize);
        assert!(!unplaced.0.contains(&rival_id));
        (fixture.list(Filter::Conflicts), counts.conflicts)
    };
    assert_eq!(listed(&fixture), (vec![rival_id], 1));
    // 记进日志的“之后”就是现在的样子，撤销以后还能重做回来。
    let logged = steps.iter().find(|step| step.mark == rival_id).unwrap();
    let after = logged.after.as_ref().unwrap()["source"].as_str().unwrap();
    assert!(after.contains(&taken_id.to_string()), "{after}");

    let manuscript = fixture.manuscript;
    let undone = fixture
        .book
        .run(move |write| put_back(write, manuscript, &steps))
        .unwrap();
    assert_eq!(fixture.mark(rival_id).conflict, None);
    assert_eq!(listed(&fixture), (vec![], 0));
    fixture
        .book
        .run(move |write| put_back(write, manuscript, &undone))
        .unwrap();
    assert_eq!(state(rival_id), (false, Some(taken_id)));

    let version = |area| {
        let reader = fixture.book.read().unwrap();
        ai7_store::queue::version(&reader, None, area).unwrap()
    };
    let place = MarkChange::Place {
        mark: rival_id,
        position: at(&paragraph, 0, 2),
        text: version(Area::Text),
    };
    fixture
        .change_marks(version(Area::Marks).0, vec![place])
        .unwrap();
    assert_eq!(state(rival_id), (true, None));
    assert_eq!(listed(&fixture), (vec![], 0));
}
