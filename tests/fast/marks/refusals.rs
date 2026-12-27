//! 做不了的处置：说清楚做不了，不说成“没存进去、可以原样重试”。说成那样，前端会一直等着这一步，
//! 后面打的字一个也存不进。

use ai7_manuscript::{
    paragraphs::Paragraph,
    versions::{self, NewVersion, VersionInfo, VersionKind},
};
use ai7_marks::State;
use ai7_protocol::{
    error::*,
    ids::*,
    message::Area,
    ops::{
        manuscript::TableCell,
        marks::*,
        versions::{ReadRestorePreview, RestoreVersion},
    },
};
use serde_json::Map;

use super::{
    super::manuscript::send,
    handling::{Desk, at, comment, decide, suggestion},
};

fn applying(mark: MarkId, text: &str) -> MarkChange {
    MarkChange::Decide {
        decision: DecisionId::random(),
        mark,
        state: MarkState::Accepted,
        reason: None,
        applied: Some(text.into()),
    }
}

fn rewrite(mark: MarkId, kind: MarkKind, replacement: Option<&str>) -> MarkChange {
    MarkChange::Rewrite {
        mark,
        kind,
        replacement: replacement.map(Into::into),
        body: None,
    }
}

fn reply(reply: ReplyId, mark: MarkId, body: &str) -> MarkChange {
    let body = body.into();
    MarkChange::Reply { reply, mark, body }
}

/// 每一种做不了的都交一遍。原样再交也做不了，所以没有一种可以重试；也没有一种留下一点痕迹。
#[test]
fn what_can_never_be_done_is_not_worth_another_try() {
    let mut cell = Paragraph::body("表里的字");
    cell.set_cell(Some(&TableCell {
        table: 0,
        rows: 1,
        columns: 1,
        row: 0,
        column: 0,
        row_span: 1,
        column_span: 1,
    }))
    .unwrap();
    let all = [
        Paragraph::body("秋夜的后园里有树"),
        Paragraph::body("两株枣树"),
        cell,
    ];
    let desk = Desk::new(&all);
    let one = suggestion(at(&all[0], 0, 2), "冬夜");
    let done = suggestion(at(&all[0], 3, 5), "院子");
    let lost = suggestion(at(&all[1], 2, 4), "槐树");
    let in_table = suggestion(at(&all[2], 0, 2), "格里");
    let remark = comment(at(&all[0], 5, 6));
    for mark in [&one, &done, &lost, &in_table, &remark] {
        desk.add(vec![mark.clone()]);
    }
    let parts = [comment(at(&all[0], 7, 8)), comment(at(&all[1], 0, 1))];
    let pair = [
        suggestion(at(&all[0], 6, 7), "没"),
        suggestion(at(&all[1], 1, 2), "棵"),
    ];
    for group in [&parts, &pair] {
        desk.add_as(Some(BundleId::random()), group.to_vec())
            .unwrap();
    }
    let (said, decided) = (ReplyId::random(), DecisionId::random());
    desk.change(vec![reply(said, remark.id, "好")]).unwrap();
    let deciding = |decision, mark, state| MarkChange::Decide {
        decision,
        mark,
        state,
        reason: None,
        applied: None,
    };
    desk.change(vec![deciding(decided, done.id, MarkState::Accepted)])
        .unwrap();
    desk.typed(&all[1], 2, 3, "桃");

    let mut ids: Vec<_> = [&one, &done, &lost, &in_table, &remark]
        .map(|one| one.id)
        .into();
    ids.extend(parts.iter().chain(&pair).map(|one| one.id));
    let rows = || -> i64 {
        let reader = desk.0.book.read().unwrap();
        let sql = "SELECT (SELECT count(*) FROM marks) + (SELECT count(*) FROM mark_decisions)
                        + (SELECT count(*) FROM mark_replies) + (SELECT count(*) FROM versions)
                        + (SELECT count(*) FROM edits)";
        reader.query_row(sql, [], |row| row.get(0)).unwrap()
    };
    let before = (desk.everything(&ids), rows());

    let used = ErrorKind::WriteIdReused(WriteIdReused::DifferentParams);
    let hidden = ErrorKind::MarkRefused(MarkRefused::HiddenText);
    let not_one = ErrorKind::MarkRefused(MarkRefused::NotASuggestion);
    let nothing = ErrorKind::EditInvalid(EditInvalid::NoChanges);
    let missing = ErrorKind::NotFound(NotFound::Mark);
    let marks = desk.version(Area::Marks);
    let changed = ErrorKind::EditStale(EditStale::of(Area::Marks, marks, marks));

    let (accept, reject) = (MarkState::Accepted, MarkState::Rejected);
    let nobody = MarkId::random();
    let (twice, again) = (ReplyId::random(), DecisionId::random());
    let mut changes = vec![
        ("什么也没有", vec![], nothing.clone()),
        (
            "同一条两种处置",
            vec![decide(one.id, accept), decide(one.id, reject)],
            changed.clone(),
        ),
        (
            "同一组两种处置",
            vec![decide(pair[0].id, reject), decide(pair[1].id, accept)],
            changed.clone(),
        ),
        (
            "接受过的再接受",
            vec![decide(done.id, accept)],
            nothing.clone(),
        ),
        (
            "接受过的拒绝",
            vec![decide(done.id, reject)],
            changed.clone(),
        ),
        (
            "接受过的重新打开",
            vec![decide(done.id, MarkState::Open)],
            changed.clone(),
        ),
        (
            "接受过的改写",
            vec![rewrite(done.id, MarkKind::Suggestion, Some("小院"))],
            changed.clone(),
        ),
        (
            "接受过的重新定位",
            vec![MarkChange::Place {
                mark: done.id,
                position: at(&all[0], 0, 2),
            }],
            changed.clone(),
        ),
        ("接受批注", vec![decide(remark.id, accept)], not_one.clone()),
        (
            "建议说成办完",
            vec![decide(one.id, MarkState::Resolved)],
            not_one.clone(),
        ),
        (
            "接受定位不上的",
            vec![decide(lost.id, accept)],
            ErrorKind::MarkRefused(MarkRefused::Unplaced),
        ),
        (
            "接受表格里的",
            vec![decide(in_table.id, accept)],
            ErrorKind::EditInvalid(EditInvalid::ReadOnly),
        ),
        ("没有这一条", vec![decide(nobody, reject)], missing.clone()),
        (
            "处置的号用过了",
            vec![deciding(decided, one.id, reject)],
            used.clone(),
        ),
        (
            "两条处置一个号",
            vec![
                deciding(again, one.id, reject),
                deciding(again, lost.id, reject),
            ],
            used.clone(),
        ),
        (
            "成组的批注转成建议",
            vec![rewrite(parts[0].id, MarkKind::Suggestion, Some("改"))],
            not_one.clone(),
        ),
        (
            "建议没有改法",
            vec![rewrite(one.id, MarkKind::Suggestion, None)],
            not_one.clone(),
        ),
        (
            "批注带着改法",
            vec![rewrite(remark.id, MarkKind::Comment, Some("改"))],
            not_one.clone(),
        ),
        (
            "定位到段外",
            vec![MarkChange::Place {
                mark: lost.id,
                position: at(&all[1], 2, 9),
            }],
            ErrorKind::PositionInvalid(PositionInvalid::BadRange {
                problem: PositionProblem::OutOfBounds,
            }),
        ),
        (
            "回复是空的",
            vec![reply(ReplyId::random(), remark.id, " ")],
            nothing.clone(),
        ),
        (
            "回复给没有的",
            vec![reply(ReplyId::random(), nobody, "好")],
            missing.clone(),
        ),
        (
            "回复的号用过了",
            vec![reply(said, remark.id, "不好")],
            used.clone(),
        ),
        (
            "两句回复一个号",
            vec![reply(twice, remark.id, "好"), reply(twice, one.id, "好")],
            used.clone(),
        ),
        (
            "删掉没有的",
            vec![MarkChange::Remove { mark: nobody }],
            missing,
        ),
    ];
    for line in ["冬\n夜", "冬\r夜", "冬\u{2028}夜", "冬\u{2029}夜"] {
        changes.push((
            "改过再接受带换行",
            vec![applying(one.id, line)],
            hidden.clone(),
        ));
        let rewritten = rewrite(remark.id, MarkKind::Suggestion, Some(line));
        changes.push(("改写带换行", vec![rewritten], hidden.clone()));
    }
    for (what, asked, expected) in changes {
        // 前面夹着一条办得成的，也一起退回。
        let mut mixed = asked.clone();
        mixed.insert(0, decide(parts[0].id, MarkState::Resolved));
        let requests = [asked, mixed];
        let tried = if expected == nothing { 1 } else { 2 };
        for request in requests.into_iter().take(tried) {
            let error = desk.change(request).expect_err(what);
            let got = (error.kind, error.retryable);
            assert_eq!(got, (expected.clone(), false), "{what}");
            assert_eq!((desk.everything(&ids), rows()), before, "{what}");
        }
    }

    let new = comment(at(&all[0], 0, 2));
    let mut added = vec![
        ("什么也没有", vec![], nothing),
        ("两条一个号", vec![new.clone(), new.clone()], used.clone()),
        (
            "建议没有改法",
            vec![NewMark {
                kind: MarkKind::Suggestion,
                ..new.clone()
            }],
            not_one.clone(),
        ),
        (
            "批注带着改法",
            vec![NewMark {
                replacement: Some("改".into()),
                ..new.clone()
            }],
            not_one,
        ),
        (
            "没有这一段",
            vec![comment(at(&Paragraph::body("别处"), 0, 1))],
            ErrorKind::PositionInvalid(PositionInvalid::NoSuchParagraph),
        ),
    ];
    for line in ["冬\n夜", "冬\r夜", "冬\u{2028}夜", "冬\u{2029}夜"] {
        let mark = suggestion(at(&all[0], 0, 2), line);
        added.push(("建议带换行", vec![mark], hidden.clone()));
    }
    for (what, marks, expected) in added {
        let error = desk.add_as(None, marks).unwrap_err();
        assert_eq!(
            (error.kind, error.retryable),
            (expected, false),
            "加：{what}"
        );
        assert_eq!((desk.everything(&ids), rows()), before, "加：{what}");
    }
}

impl Desk {
    /// 留一版现在的字，不记标记，和旧版软件带来的版本一样。
    fn save_words(&self, all: &[Paragraph]) -> VersionId {
        let new = NewVersion {
            manuscript: self.0.manuscript,
            base: self.version(Area::Versions),
            info: VersionInfo {
                id: VersionId::random(),
                kind: VersionKind::Milestone,
                name: "甲".into(),
                note: None,
                previous: None,
                round: None,
                detail: Map::new(),
            },
            content: versions::Content::Given(all.iter().map(|one| self.text(one)).collect()),
            created_at: None,
        };
        let params = serde_json::to_value(&new).unwrap();
        let id = new.info.id;
        send(&self.0.book, WriteId::random(), params, move |write| {
            versions::save(write, &new)
        })
        .unwrap();
        id
    }

    /// 恢复到那一版，和服务一样依次做完。
    fn restore(&self, version: VersionId) {
        let manuscript = self.0.manuscript;
        let asked = ReadRestorePreview {
            manuscript,
            version,
        };
        let mut reader = self.0.book.read().unwrap();
        let basis = versions::restore_preview(&mut reader, &asked)
            .unwrap()
            .basis;
        drop(reader);
        let asked = RestoreVersion {
            manuscript,
            restore: RestoreId::random(),
            version,
            basis,
        };
        let params = serde_json::to_value(&asked).unwrap();
        send(&self.0.book, WriteId::random(), params, move |write| {
            let change = versions::restore(write, &asked)?;
            let marks = ai7_marks::put_back(write, change.manuscript(), change.marks())?;
            ai7_marks::recheck(write, change.manuscript(), change.paragraphs())?;
            versions::finish(write, change, &marks, ai7_marks::snapshot)
        })
        .unwrap();
    }
}

/// 整组接受以后，恢复到没有记过标记的一版，只退回了一部分：退回的又开着，没退回的还写在稿件里。拒绝开着的，写在稿件里的不动，
/// 一次办成；整组接受不了，也不能只接受剩下的半组。
#[test]
fn half_a_group_left_open_by_a_restore_can_be_rejected() {
    let all = ["秋夜的后园", "两株枣树", "一片雪"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let parts = [
        suggestion(at(&all[0], 0, 2), "冬夜"),
        suggestion(at(&all[1], 2, 4), "槐树"),
        suggestion(at(&all[2], 2, 3), "霜"),
    ];
    let ids = parts.each_ref().map(|one| one.id);
    desk.add_as(Some(BundleId::random()), parts.to_vec())
        .unwrap();
    desk.change(vec![decide(ids[0], MarkState::Accepted)])
        .unwrap();
    // 留的那一版里，后两处是改以前的字。
    desk.typed(&all[1], 2, 4, "枣树");
    desk.typed(&all[2], 2, 3, "雪");
    let kept = desk.save_words(&all);
    desk.typed(&all[1], 2, 4, "槐树");
    desk.typed(&all[2], 2, 3, "霜");
    desk.restore(kept);
    let states = || ids.map(|id| desk.mark(id).state);
    let words = || all.each_ref().map(|one| desk.text(one).text);
    let half = [State::Accepted, State::Open, State::Open];
    assert_eq!(states(), half);
    // 这一组里写进稿件的有几条，每一条上都说。
    let written = || {
        let filter = MarkFilter::default();
        let all = desk.list(WhichMarks::Matching { filter });
        let bundles = all.into_iter().map(|one| one.bundle.unwrap());
        let counts: Vec<_> = bundles.map(|one| (one.size, one.written)).collect();
        counts
    };
    assert_eq!(written(), [(3, 1); 3]);
    let restored = ["冬夜的后园", "两株枣树", "一片雪"].map(String::from);
    assert_eq!(words(), restored);

    let everything = desk.everything(&ids);
    let refused = |changes| {
        let error = desk.change(changes).unwrap_err();
        let now = desk.version(Area::Marks);
        let changed = ErrorKind::EditStale(EditStale::of(Area::Marks, now, now));
        assert_eq!((error.kind, error.retryable), (changed, false));
        assert_eq!(desk.everything(&ids), everything);
    };
    refused(vec![decide(ids[1], MarkState::Accepted)]);
    refused(vec![
        decide(ids[1], MarkState::Accepted),
        decide(ids[2], MarkState::Accepted),
    ]);
    // 点名要动写进稿件的那一条，还是要靠撤销。
    refused(vec![
        decide(ids[1], MarkState::Rejected),
        decide(ids[0], MarkState::Rejected),
    ]);

    // 点其中一条和成批拒绝都一样：开着的一起办掉，算一步。
    let batch = vec![
        decide(ids[1], MarkState::Rejected),
        decide(ids[2], MarkState::Rejected),
    ];
    let rejected = [State::Accepted, State::Rejected, State::Rejected];
    for changes in [batch, vec![decide(ids[2], MarkState::Rejected)]] {
        desk.change(changes).unwrap();
        assert_eq!((states(), words()), (rejected, restored.clone()));
        desk.undo();
        assert_eq!(desk.everything(&ids), everything);
    }
    desk.redo();
    assert_eq!(states(), rejected);
    // 拒绝过的重新打开，写进稿件的也不动。
    desk.change(vec![decide(ids[1], MarkState::Open)]).unwrap();
    assert_eq!((states(), words()), (half, restored));
    assert_eq!(written(), [(3, 1); 3]);
}

/// 一组批注没有写进稿件这回事，处理完了也不算；一组建议整组接受，就全写进去了。
#[test]
fn only_applied_suggestions_count_as_written() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let talk = [comment(at(&all[0], 0, 2)), comment(at(&all[1], 0, 2))];
    let pair = [
        suggestion(at(&all[0], 3, 5), "院子"),
        suggestion(at(&all[1], 2, 4), "槐树"),
    ];
    let written = |mark: MarkId| {
        let filter = MarkFilter::default();
        let all = desk.list(WhichMarks::Matching { filter });
        let one = all.into_iter().find(|one| one.id == mark).unwrap();
        one.bundle.unwrap().written
    };
    for (group, state, wanted) in [
        (&talk, MarkState::Resolved, 0),
        (&pair, MarkState::Accepted, 2),
    ] {
        desk.add_as(Some(BundleId::random()), group.to_vec())
            .unwrap();
        assert_eq!(written(group[1].id), 0);
        desk.change(vec![decide(group[0].id, state)]).unwrap();
        assert_eq!(written(group[1].id), wanted);
    }
}

/// 原文或者改法里本来就有换行的，框里看得见它，改一改再接受、改写都照样收，一个换行也不丢；本来没有的照旧
/// 不收。稿件里不认的那几种换行写法，哪一条上都不收。
#[test]
fn line_breaks_that_were_there_can_stay() {
    let all = ["枕上\n听雨", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let quoted = suggestion(at(&all[0], 0, 5), "枕上听雨");
    desk.add(vec![quoted.clone()]);
    // 旧库带来的改法里有换行。
    let old = MarkId::random();
    let new = ai7_marks::NewMark {
        id: old,
        kind: MarkKind::Suggestion,
        anchor: ai7_marks::Anchor::At(at(&all[1], 0, 2)),
        replacement: Some("一株\n又一株".into()),
        body: None,
        finding: None,
        round: None,
        source: MarkSource::Editor,
        created_at: None,
    };
    let manuscript = desk.0.manuscript;
    desk.0
        .book
        .run(move |write| {
            let add = ai7_marks::AddMarks {
                manuscript,
                text: ai7_store::queue::version(write, None, Area::Text)?,
                marks: vec![new.clone()],
            };
            ai7_marks::add(write, &add)
        })
        .unwrap();
    let hidden = ErrorKind::MarkRefused(MarkRefused::HiddenText);
    for mark in [quoted.id, old] {
        for text in ["一\r二", "一\u{2028}二", "一\u{2029}二"] {
            for change in [
                applying(mark, text),
                rewrite(mark, MarkKind::Suggestion, Some(text)),
            ] {
                assert_eq!(desk.change(vec![change]).unwrap_err().kind, hidden);
            }
        }
    }
    // 只改说明，改法原样交回来。
    desk.change(vec![MarkChange::Rewrite {
        mark: old,
        kind: MarkKind::Suggestion,
        replacement: Some("一株\n又一株".into()),
        body: Some("加一句说明".into()),
    }])
    .unwrap();
    let said = rewrite(old, MarkKind::Suggestion, Some("一株，\n又一株"));
    desk.change(vec![said]).unwrap();
    desk.change(vec![decide(old, MarkState::Accepted)]).unwrap();
    assert_eq!(desk.text(&all[1]).text, "一株，\n又一株枣树");
    desk.change(vec![applying(quoted.id, "枕上\n听一夜雨")])
        .unwrap();
    assert_eq!(desk.text(&all[0]).text, "枕上\n听一夜雨");
}

/// 拒绝过的和开着的混在一组，也不能整组接受：拒绝过的那几个字不能跟着写进稿件。
#[test]
fn a_group_with_a_rejected_part_is_not_accepted() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let parts = [
        suggestion(at(&all[0], 0, 2), "冬夜"),
        suggestion(at(&all[1], 2, 4), "槐树"),
    ];
    let ids = parts.each_ref().map(|one| one.id);
    // 一条先单独拒绝掉，再连成一组：旧库里可能有这样的。
    for one in &parts {
        desk.add(vec![one.clone()]);
    }
    desk.change(vec![decide(ids[0], MarkState::Rejected)])
        .unwrap();
    let (manuscript, bundle) = (desk.0.manuscript, BundleId::random());
    desk.0
        .book
        .run(move |write| ai7_marks::bundle(write, manuscript, bundle, &ids.map(|id| (id, None))))
        .unwrap();
    let before = desk.everything(&ids);
    let error = desk
        .change(vec![decide(ids[1], MarkState::Accepted)])
        .unwrap_err();
    assert!(matches!(error.kind, ErrorKind::EditStale(_)) && !error.retryable);
    assert_eq!(desk.everything(&ids), before);
    desk.change(vec![decide(ids[1], MarkState::Rejected)])
        .unwrap();
    assert_eq!(ids.map(|id| desk.mark(id).state), [State::Rejected; 2]);
}

/// 改同一处的另一条坏了，读不出来：接受这一条照常，不能因为记不下“和它冲突”就一直说没存进去。
#[test]
fn a_broken_rival_does_not_stand_in_the_way() {
    let all = [Paragraph::body("秋夜的后园")];
    let desk = Desk::new(&all);
    let marks = ["冬夜", "春夜"].map(|to| suggestion(at(&all[0], 0, 2), to));
    desk.add(marks.to_vec());
    desk.0.sql(&format!(
        "UPDATE marks SET source = '不是 JSON' WHERE id = '{}'",
        marks[1].id
    ));
    desk.change(vec![decide(marks[0].id, MarkState::Accepted)])
        .unwrap();
    assert_eq!(desk.text(&all[0]).text, "冬夜的后园");
    desk.typed(&all[0], 0, 0, "又是");
    // 点到坏的那一条：读不出来，也不是再试一次就行。
    let error = desk
        .change(vec![decide(marks[1].id, MarkState::Rejected)])
        .unwrap_err();
    let unreadable = ErrorKind::StorageFailed(StorageFailed::Unreadable);
    assert_eq!((error.kind, error.retryable), (unreadable, false));
}
