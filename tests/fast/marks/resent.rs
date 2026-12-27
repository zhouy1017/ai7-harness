//! 同一条批注、同一句回复又交来一次：只留一条，不挡住后面的，也不当成别的。

use ai7_manuscript::paragraphs::Paragraph;
use ai7_marks::{FromWord, Hidden, State, set_from_word};
use ai7_protocol::{
    error::*,
    ids::*,
    message::{Area, DataVersion, WriteReceipt},
    ops::{
        import::HiddenWhy,
        manuscript::{EditChange, Half},
        marks::*,
    },
};

use super::{
    super::manuscript::send,
    handling::{Desk, at, comment, decide, suggestion},
};

const USED: ErrorKind = ErrorKind::WriteIdReused(WriteIdReused::DifferentParams);

impl Desk {
    /// 用新的写号，照 `text` 那一版的位置再加一次。
    fn add_again(
        &self,
        text: DataVersion,
        marks: &[&NewMark],
    ) -> Result<WriteReceipt, ServiceError> {
        let add = AddMarks {
            manuscript: self.0.manuscript,
            text,
            intent: IntentId::random(),
            bundle: (marks.len() > 1).then(BundleId::random),
            marks: marks.iter().map(|&one| one.clone()).collect(),
        };
        let params = serde_json::to_value(&add).unwrap();
        send(&self.0.book, WriteId::random(), params, move |write| {
            ai7_marks::editor::add(write, &add)
        })
    }

    /// 再交一次，什么也没有变。
    fn already_there(&self, text: DataVersion, marks: &[&NewMark]) {
        let ids: Vec<_> = marks.iter().map(|one| one.id).collect();
        let before = (self.everything(&ids), self.history());
        let receipt = self.add_again(text, marks).unwrap();
        assert_eq!(receipt.changed, []);
        assert_eq!((self.everything(&ids), self.history()), before);
    }
}

/// 收下以后稿件改过、标记挪过、改写过、处置过的，再交原来那一份，仍是同一条；后来的改动不倒回去。
#[test]
fn a_mark_sent_again_is_the_one_already_kept() {
    let all = ["秋夜的后园里有e\u{301}树", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let one = suggestion(at(&all[0], 3, 5), "院子");
    // 选到了组合字符的中间，收下时扩成了整个字。
    let inside = comment(at(&all[0], 8, 9));
    let first = desk.version(Area::Text);
    desk.add(vec![one.clone()]);
    desk.add(vec![inside.clone()]);
    assert_eq!(desk.mark(inside.id).position, at(&all[0], 7, 9));
    desk.already_there(first, &[&one]);
    desk.already_there(first, &[&inside]);

    desk.typed(&all[0], 0, 0, "很冷的");
    desk.already_there(first, &[&one]);
    let followed = NewMark {
        position: desk.mark(one.id).position,
        ..one.clone()
    };
    assert_ne!(followed.position, one.position);
    desk.already_there(desk.version(Area::Text), &[&followed]);

    desk.change(vec![MarkChange::Rewrite {
        mark: one.id,
        kind: MarkKind::Suggestion,
        replacement: Some("小院".into()),
        body: Some("改口了".into()),
    }])
    .unwrap();
    desk.already_there(first, &[&one]);
    desk.change(vec![decide(one.id, MarkState::Rejected)])
        .unwrap();
    desk.already_there(first, &[&one]);
    let place = MarkChange::Place {
        mark: inside.id,
        position: at(&all[1], 0, 2),
    };
    desk.change(vec![place]).unwrap();
    desk.already_there(first, &[&inside]);
}

/// 号对得上，种类、字、位置有一样对不上，就不是同一条。
#[test]
fn the_same_id_with_anything_else_is_refused() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let one = comment(at(&all[0], 3, 5));
    desk.add(vec![one.clone()]);
    let before = (desk.everything(&[one.id]), desk.history());
    let others = [
        NewMark {
            body: Some("换了一句".into()),
            ..one.clone()
        },
        NewMark {
            body: None,
            ..one.clone()
        },
        NewMark {
            kind: MarkKind::Note,
            ..one.clone()
        },
        NewMark {
            position: at(&all[1], 0, 2),
            ..one.clone()
        },
        NewMark {
            position: at(&all[0], 3, 4),
            ..one.clone()
        },
    ];
    for other in &others {
        let error = desk
            .add_again(desk.version(Area::Text), &[other])
            .unwrap_err();
        assert_eq!((error.kind, error.retryable), (USED, false), "{other:?}");
        assert_eq!((desk.everything(&[one.id]), desk.history()), before);
    }
}

/// 跨几段的一条批注，要么各部分都收下过，要么一部分也不收：少一部分，一条批注就成了两条。
#[test]
fn parts_of_one_comment_are_kept_together() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let parts = [comment(at(&all[0], 3, 5)), comment(at(&all[1], 0, 2))];
    desk.add_as(Some(BundleId::random()), parts.to_vec())
        .unwrap();
    let text = desk.version(Area::Text);
    desk.already_there(text, &[&parts[0], &parts[1]]);
    let new = comment(at(&all[1], 0, 2));
    let error = desk.add_again(text, &[&parts[0], &new]).unwrap_err();
    assert_eq!(error.kind, USED);
    let missing = desk.everything(&[new.id]).marks;
    assert_eq!(missing, [None]);
}

/// 收下以后又撤掉、删掉的，编辑再交就是还要：照样加上，字不丢。
#[test]
fn a_mark_taken_away_can_be_added_again() {
    let all = [Paragraph::body("秋夜的后园")];
    let desk = Desk::new(&all);
    let one = comment(at(&all[0], 3, 5));
    let remove = MarkChange::Remove { mark: one.id };
    desk.add(vec![one.clone()]);
    desk.undo();
    desk.add(vec![one.clone()]);
    assert_eq!(desk.mark(one.id).body, one.body);
    desk.change(vec![remove]).unwrap();
    let other = NewMark {
        body: Some("换了一句".into()),
        ..one.clone()
    };
    desk.add(vec![other.clone()]);
    assert_eq!(desk.mark(one.id).body, other.body);
    desk.already_there(desk.version(Area::Text), &[&other]);
}

#[test]
fn a_reply_sent_again_is_kept_once() {
    let all = ["秋夜的后园", "两株枣树"].map(Paragraph::body);
    let desk = Desk::new(&all);
    let parts = [comment(at(&all[0], 3, 5)), comment(at(&all[1], 0, 2))];
    desk.add_as(Some(BundleId::random()), parts.to_vec())
        .unwrap();
    let alone = comment(at(&all[0], 0, 2));
    desk.add(vec![alone.clone()]);
    let said = ReplyId::random();
    let reply = |mark: MarkId, body: &str| MarkChange::Reply {
        reply: said,
        mark,
        body: body.into(),
    };
    let replies = || {
        let filter = MarkFilter::default();
        let all = desk.list(WhichMarks::Matching { filter });
        let of = |id| all.iter().find(|one| one.id == id).unwrap().replies;
        [of(parts[0].id), of(alone.id)]
    };
    let old = desk.request(vec![reply(parts[1].id, "好")]);
    desk.submit(WriteId::random(), &old).unwrap();
    // 依据的版本已经旧了，也认得出是收下过的；从这一组的哪一条交来都一样。
    let receipt = desk.submit(WriteId::random(), &old).unwrap();
    assert_eq!(receipt.changed, []);
    let receipt = desk.change(vec![reply(parts[0].id, "好")]).unwrap();
    assert_eq!(receipt.changed, []);
    for other in [reply(parts[1].id, "不好"), reply(alone.id, "好")] {
        let error = desk.change(vec![other]).unwrap_err();
        assert_eq!((error.kind, error.retryable), (USED, false));
    }
    assert_eq!(replies(), [1, 0]);

    // 和别的事一起交来的，只做还没做的。
    desk.change(vec![
        reply(parts[0].id, "好"),
        decide(alone.id, MarkState::Resolved),
    ])
    .unwrap();
    assert_eq!(replies(), [1, 0]);
    assert_eq!(desk.mark(alone.id).state, State::Resolved);
}

/// 换上去的字里有原来就看不见的：不接受，换上去的字也不改写。拒绝、改说明、转成批注都没有妨碍。
#[test]
fn a_suggestion_with_hidden_words_is_never_written_in() {
    let all = [Paragraph::body("秋夜的后园")];
    let desk = Desk::new(&all);
    let one = suggestion(at(&all[0], 3, 5), "旧院子");
    desk.add(vec![one.clone()]);
    let hidden = Hidden {
        start: 0,
        end: 1,
        why: HiddenWhy::Hidden,
    };
    let from = FromWord {
        imported: None,
        hidden: vec![hidden],
    };
    let (manuscript, marks) = (desk.0.manuscript, vec![(one.id, from)]);
    desk.0
        .book
        .run(move |write| set_from_word(write, manuscript, &marks))
        .unwrap();
    let before = (desk.everything(&[one.id]), desk.history());
    let rewrite = |kind, replacement: Option<&str>| MarkChange::Rewrite {
        mark: one.id,
        kind,
        replacement: replacement.map(Into::into),
        body: Some("更顺".into()),
    };
    let refused = |change| {
        let hidden = ErrorKind::MarkRefused(MarkRefused::HiddenText);
        assert_eq!(desk.change(vec![change]).unwrap_err().kind, hidden);
    };
    refused(decide(one.id, MarkState::Accepted));
    refused(rewrite(MarkKind::Suggestion, Some("旧院子。")));
    assert_eq!((desk.everything(&[one.id]), desk.history()), before);

    desk.change(vec![decide(one.id, MarkState::Rejected)])
        .unwrap();
    desk.change(vec![decide(one.id, MarkState::Open)]).unwrap();
    desk.change(vec![rewrite(MarkKind::Suggestion, Some("旧院子"))])
        .unwrap();
    refused(decide(one.id, MarkState::Accepted));

    // 转成批注，那几个字还记着：转回来只能还是原来的字，看不见的跟着回来。撤销转批注也一样。
    let suggested = desk.everything(&[one.id]);
    for back in [true, false] {
        desk.change(vec![rewrite(MarkKind::Comment, None)]).unwrap();
        refused(rewrite(MarkKind::Suggestion, Some("院子")));
        if back {
            desk.change(vec![rewrite(MarkKind::Suggestion, Some("旧院子"))])
                .unwrap();
        } else {
            desk.undo();
        }
        assert_eq!(desk.everything(&[one.id]), suggested);
        refused(decide(one.id, MarkState::Accepted));
        refused(rewrite(MarkKind::Suggestion, Some("院子")));
    }
    assert_eq!(desk.text(&all[0]).text, "秋夜的后园");
}

/// 段拆开以后标记换到了新的段上，再交原来那一份，仍认得出。
#[test]
fn a_mark_that_moved_to_another_paragraph_is_still_the_same() {
    let all = [Paragraph::body("秋夜的后园")];
    let desk = Desk::new(&all);
    let one = comment(at(&all[0], 3, 5));
    let first = desk.version(Area::Text);
    desk.add(vec![one.clone()]);
    desk.commit(vec![EditChange::Split {
        paragraph: all[0].id,
        at: 3,
        new: ParagraphId::random(),
        kept: Half::Front,
        before_anchors: false,
    }])
    .unwrap();
    assert_ne!(desk.mark(one.id).position.paragraph, all[0].id);
    desk.already_there(first, &[&one]);
}
