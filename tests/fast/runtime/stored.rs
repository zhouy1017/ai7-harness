//! 应答存成结果：谁都能取来存，存下的说得出读过什么、带着什么标签。

use std::collections::BTreeSet;

use ai7_protocol::{
    ids::{AsideId, AttemptId, DocumentId, FindingId, MarkId, RuleId},
    work::{
        inputs::{Input, ResultRef, Seen, Weight},
        order::{Work, WorkOrder},
        status::{Denial, SendOutcome},
        terms::{Channel, Operator, Tag, Tags},
    },
};
use ai7_runtime::{
    gate::{Tool, text_digest},
    guard::{Answered, Piece},
};

use super::desk::{Desk, denied, receipt, through};

const LINE: &str = "甲模型";

#[track_caller]
fn collects<T: std::fmt::Debug>(answered: Answered<T>, from: AttemptId) {
    assert!(
        matches!(answered, Answered::Collect { attempt } if attempt == from),
        "{answered:?}"
    );
}

/// 带着只作参考的本章底账来问，一条一条的。
fn with_notes(mut piece: Piece, notes: &[&str]) -> Piece {
    let note = |(at, words): (usize, &&str)| Input {
        read: Seen::Fact {
            fact: format!("底账/{at}"),
            digest: text_digest(words),
        },
        weight: Weight::Reference,
    };
    piece.read = notes.iter().enumerate().map(note).collect();
    piece
}

const NOTES: &str = "SELECT input || ' ' || lower(hex(digest)) || ' ' || weight FROM result_inputs
    WHERE input_kind = 'fact' ORDER BY input";

/// 存下以后，再来问直接用它，一次也没有多发。
#[track_caller]
fn kept_and_used(desk: &Desk, piece: &Piece, line: &ai7_runtime::guard::Through, sent: AttemptId) {
    desk.keep(piece, sent, None);
    let reused = desk.register(piece, line);
    assert!(
        matches!(&reused, Answered::Reuse { artifact, .. } if *artifact == sent.to_string()),
        "{reused:?}"
    );
    assert_eq!(desk.count("SELECT count(*) FROM attempts"), 1);
}

/// 订着回执的另一单：发的那个任务取消了，它带的底账又是新的，照样取得来、存得成，不再发一遍。
#[test]
fn another_order_keeps_the_answer_it_waited_for() {
    let desk = Desk::new();
    let (first, second) = (desk.open(1), desk.open(1));
    let sent = desk
        .send(&with_notes(desk.whole(&first), &["旧账"]), &through(LINE))
        .attempt();
    let (piece, line) = (
        with_notes(desk.whole(&second), &["新账"]),
        through("乙模型"),
    );
    let waits = desk.register(&piece, &line);
    assert!(matches!(waits, Answered::Wait { attempt } if attempt == sent));
    desk.sql(&format!(
        "UPDATE tasks SET state = 'cancelled', page = 'finished' WHERE id = '{}'",
        first.task
    ));
    desk.receive(sent, receipt(SendOutcome::Completed));
    collects(desk.register(&piece, &line), sent);
    kept_and_used(&desk, &piece, &line, sent);
    // 读过的是旧账。手里只有新账，不写成读过它。
    let old = text_digest("旧账");
    assert_eq!(desk.all(NOTES), [format!("底账/0 {old} reference")]);
    assert_eq!(desk.all("SELECT model FROM artifacts"), [LINE]);
    let Answered::Reuse { differs, .. } = desk.register(&piece, &line) else {
        panic!("刚用过");
    };
    assert_eq!(differs, [piece.read[0].read.clone()]);
}

/// 回执存下以后重启，底账更新过：还是取来存下。
#[test]
fn an_answer_is_kept_after_a_restart_with_newer_notes() {
    let mut desk = Desk::new();
    let line = through(LINE);
    let order = desk.open(1);
    let sent = desk
        .send(
            &with_notes(desk.whole(&order), &["旧账", "没有变的"]),
            &line,
        )
        .attempt();
    desk.receive(sent, receipt(SendOutcome::Completed));
    desk.restart();
    let piece = with_notes(desk.whole(&order), &["新账", "没有变的"]);
    collects(desk.register(&piece, &line), sent);
    kept_and_used(&desk, &piece, &line, sent);
    // 记的是那时候真的发出去的两条，不是现在手里的。
    let (old, same) = (text_digest("旧账"), text_digest("没有变的"));
    let notes = [
        format!("底账/0 {old} reference"),
        format!("底账/1 {same} reference"),
    ];
    assert_eq!(desk.all(NOTES), notes);
}

/// 只换了模型：用自己的键就存得成，记着的还是答它的那个模型。
#[test]
fn an_answer_is_kept_by_a_step_that_changed_models() {
    let mut desk = Desk::new();
    let order = desk.open(1);
    let sent = desk.send(&desk.whole(&order), &through(LINE)).attempt();
    desk.receive(sent, receipt(SendOutcome::Completed));
    desk.restart();
    let (piece, line) = (desk.whole(&order), through("乙模型"));
    collects(desk.register(&piece, &line), sent);
    kept_and_used(&desk, &piece, &line, sent);
    assert_eq!(desk.all("SELECT model FROM artifacts"), [LINE]);
}

/// 进过这一步的材料带什么标签，存下的那一份一张不少，另记成转述。
#[test]
fn what_is_kept_carries_every_tag_that_went_in() {
    let desk = Desk::new();
    let order = desk.open_as(1, |order| {
        order.work = Work::DerivedDocument {};
        let step = order.steps.iter_mut().find(|one| one.id == "find").unwrap();
        step.op = Operator::LlmRunSkill;
    });
    let mut piece = desk.whole(&order);
    piece.seen = vec![
        Tags::of([Tag::ManuscriptExact, Tag::ExternalSafe]),
        Tags::of([Tag::Untrusted, Tag::NoSpoiler]),
        Tags::of([Tag::InternalOnly, Tag::TasteExperience]),
    ];
    desk.done(&piece, &through(LINE));
    let tags: Tags =
        serde_json::from_str(&desk.all("SELECT tags FROM artifacts").concat()).unwrap();
    let all = [
        Tag::Untrusted,
        Tag::NoSpoiler,
        Tag::InternalOnly,
        Tag::TasteExperience,
        Tag::DerivedSummary,
    ];
    assert_eq!(tags, Tags::of(all));
}

/// 写对外的文章，问的是同一件事。底账给谁都只作参考。
fn article(desk: &Desk) -> WorkOrder {
    desk.open_as(1, |order| {
        order.work = Work::DerivedDocument {};
        let step = order.steps.iter_mut().find(|one| one.id == "find").unwrap();
        step.op = Operator::LlmRunSkill;
    })
}

/// 存的人不是发的人，手里没有那一次带过的材料：标签照发出去的那一次算，一张不少，也不多出“能给外面看”。
#[test]
fn whoever_keeps_it_the_tags_of_what_was_sent_stay() {
    for restarted in [false, true] {
        let mut desk = Desk::new();
        let line = through(LINE);
        let safe = Tags::of([Tag::ManuscriptExact, Tag::ExternalSafe]);
        let first = article(&desk);
        let mut sending = with_notes(desk.whole(&first), &["旧账"]);
        sending.seen = vec![
            safe.clone(),
            Tags::of([Tag::Untrusted, Tag::NoSpoiler, Tag::InternalOnly]),
        ];
        let sent = desk.send(&sending, &line).attempt();
        // 另一单没有带底账；或者重启以后，底账换成了干净的一份。
        let taking = if restarted {
            desk.receive(sent, receipt(SendOutcome::Completed));
            desk.restart();
            let mut piece = with_notes(desk.whole(&first), &["新账"]);
            piece.seen = vec![safe.clone(), safe.clone()];
            piece
        } else {
            let mut piece = desk.whole(&article(&desk));
            piece.seen = vec![safe.clone()];
            let waits = desk.register(&piece, &line);
            assert!(matches!(waits, Answered::Wait { attempt } if attempt == sent));
            desk.receive(sent, receipt(SendOutcome::Completed));
            piece
        };
        collects(desk.register(&taking, &line), sent);
        desk.keep(&taking, sent, None);
        let tags: Tags =
            serde_json::from_str(&desk.all("SELECT tags FROM artifacts").concat()).unwrap();
        let all = [
            Tag::Untrusted,
            Tag::NoSpoiler,
            Tag::InternalOnly,
            Tag::DerivedSummary,
        ];
        assert_eq!(tags, Tags::of(all), "{restarted}");

        // 拿着它做下一步：进不了给作者的、对外的去向，也不给外发和写库的工具。
        let next = |channel, tool: Option<Tool>| {
            let mut piece = desk.window(&article(&desk), 0, 0, 0);
            piece.order.channel = channel;
            piece.seen = vec![tags.clone()];
            piece.tools = tool.into_iter().collect();
            denied(desk.look(&piece, &line))
        };
        for channel in [Channel::Author, Channel::External] {
            assert_eq!(next(channel, None), Denial::ChannelBlocked);
        }
        for tool in [Tool::SendOut, Tool::Write] {
            assert_eq!(next(Channel::Internal, Some(tool)), Denial::UntrustedInput);
        }
    }
}

/// 存的人手里那几份带着、发的时候没有标的，也算上：只多不少。
#[test]
fn what_the_keeper_knows_is_added_to_the_tags() {
    let desk = Desk::new();
    let line = through(LINE);
    let mut piece = desk.whole(&article(&desk));
    piece.seen = vec![Tags::of([Tag::ManuscriptExact, Tag::ExternalSafe])];
    let sent = desk.send(&piece, &line).attempt();
    desk.receive(sent, receipt(SendOutcome::Completed));
    piece.seen = vec![Tags::of([Tag::ManuscriptExact, Tag::NoSpoiler])];
    desk.keep(&piece, sent, None);
    let tags = desk.all("SELECT tags FROM artifacts").concat();
    let tags: Tags = serde_json::from_str(&tags).unwrap();
    assert_eq!(tags, Tags::of([Tag::NoSpoiler, Tag::DerivedSummary]));
}

/// 读过的每一样，写的都是找得回它的那个号：旧结论受不受影响，就靠它反查。
#[test]
fn every_input_is_filed_under_its_own_number() {
    let desk = Desk::new();
    let document = DocumentId::random();
    let other = DocumentId::random();
    desk.sql(&format!(
        "INSERT INTO documents (id, kind, channel) VALUES ('{document}', 'author_report', 'internal');
         INSERT INTO document_versions (id, document, made_by, title, digest, content) VALUES
            ('报告第一版', '{document}', 'ai7', '报告', x'01', '[]'),
            ('报告第二版', '{document}', 'ai7', '报告', x'02', '[]'),
            ('报告第三版', '{document}', 'ai7', '报告', x'03', '[]')"
    ));
    let digest = text_digest("那时候的内容");
    let (rule, mark) = (RuleId::random(), MarkId::random());
    let (finding, aside) = (FindingId::random(), AsideId::random());
    let result = |result| Seen::Result { result, digest };
    let read = [
        (Seen::Rule { rule, digest }, "rule", rule.to_string()),
        (
            Seen::Exemption { mark, digest },
            "exemption",
            mark.to_string(),
        ),
        (Seen::Brief { digest }, "brief", "brief".into()),
        (
            Seen::Claim {
                claim: "同号".into(),
                digest,
            },
            "claim",
            "同号".into(),
        ),
        (
            Seen::Excerpt {
                excerpt: "同号".into(),
                digest,
            },
            "excerpt",
            "同号".into(),
        ),
        (
            Seen::Material {
                material: "同号".into(),
                digest,
            },
            "material",
            "同号".into(),
        ),
        (
            Seen::Habit {
                habit: "同号".into(),
                digest,
            },
            "habit",
            "同号".into(),
        ),
        (
            Seen::Feedback {
                event: "同号".into(),
                digest,
            },
            "feedback",
            "同号".into(),
        ),
        (
            result(ResultRef::Entry {
                document,
                entry: "一条".into(),
            }),
            "result",
            format!("entry/{document}/一条"),
        ),
        (
            result(ResultRef::Entry {
                document: other,
                entry: "一条".into(),
            }),
            "result",
            format!("entry/{other}/一条"),
        ),
        (
            Seen::ChapterList { digest },
            "chapter_list",
            "chapter_list".into(),
        ),
        (
            Seen::Fact {
                fact: "条目/2".into(),
                digest,
            },
            "fact",
            "条目/2".into(),
        ),
        (
            Seen::Person {
                name: "林舟".into(),
                digest,
            },
            "person",
            "林舟".into(),
        ),
        (
            Seen::Word {
                word: "怀表".into(),
                digest,
            },
            "word",
            "怀表".into(),
        ),
        (
            Seen::NotFound {
                word: "手表".into(),
            },
            "not_found",
            "手表".into(),
        ),
        (
            result(ResultRef::Artifact {
                artifact: "一份".into(),
            }),
            "result",
            "artifact/一份".into(),
        ),
        (
            result(ResultRef::Finding { finding }),
            "result",
            format!("finding/{finding}"),
        ),
        (
            result(ResultRef::Archive {
                entry: "一条".into(),
            }),
            "result",
            "archive/一条".into(),
        ),
        (
            result(ResultRef::Conflict {
                conflict: "一处".into(),
            }),
            "result",
            "conflict/一处".into(),
        ),
        (
            result(ResultRef::Aside { aside }),
            "result",
            format!("aside/{aside}"),
        ),
        (
            result(ResultRef::Document {
                document,
                version: 2,
            }),
            "result",
            "document/报告第二版".into(),
        ),
    ];
    let order = desk.open_as(1, |order| order.asked = Some("怀表去哪儿了？".into()));
    let mut piece = desk.window(&order, 0, 3, 3);
    let decisive = |(read, ..): &(Seen, &str, String)| Input {
        read: read.clone(),
        weight: Weight::Decisive,
    };
    piece.read = read.iter().map(decisive).collect();
    desk.done(&piece, &through(LINE));
    let mut wanted: BTreeSet<String> = read
        .iter()
        .map(|(_, kind, input)| format!("{kind} {input}"))
        .collect();
    // 正文、标准和编辑的原话，由轻门补上。
    wanted.extend([
        format!("paragraph {}", piece.draft[3].id),
        "standard standard".into(),
        "request request".into(),
    ]);
    let filed = desk.all("SELECT input_kind || ' ' || input FROM result_inputs");
    assert_eq!(filed.into_iter().collect::<BTreeSet<_>>(), wanted);
    let empty = "SELECT input_kind FROM result_inputs WHERE digest IS NULL";
    assert_eq!(desk.all(empty), ["not_found"]);
}
